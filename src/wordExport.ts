import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Math as OfficeMath,
  MathRun,
  MathFraction,
  MathRadical,
  MathSubScript,
  MathSuperScript,
  MathSubSuperScript,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { MathComponent } from 'docx';
import type { Block, InkStroke, Notebook, Page, Section } from './types';
import { getAsset } from './db';
import { resolveAssetBlob } from './assets';
import { tableBlockToDocument } from './tableDocument';
import { getTableStylePreset, readInlineTableStyle } from './tableStyles';
import { listMarkerStyle } from './listFormatting';
import { escapeHtml, safeLinkHref } from './editor';
import { arrowHeadPoints, smoothStrokeSvgPath, strokesBoundingBox } from './inkGeometry';

/** A freeform canvas has no page flow, so Word export linearises it in y order. */
type DocxBlock = Paragraph | Table;

type ParagraphShading = { fill: string };

const BLOCK_BG_FILLS: Record<string, string> = {
  accent: 'DCEBFA',
  note: 'FFF2CC',
  mint: 'E2F0D9',
  warn: 'FCE4D6',
  link: 'DEEBFA',
};

function blockShading(block: Block): ParagraphShading | undefined {
  const fill = block.bg ? BLOCK_BG_FILLS[block.bg] : undefined;
  return fill ? { fill } : undefined;
}

function rgbToHex(color: string): string | null {
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(color);
  if (rgb) {
    return [rgb[1], rgb[2], rgb[3]]
      .map((part) => Number(part).toString(16).padStart(2, '0'))
      .join('');
  }
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.slice(1);
  if (/^#[0-9a-f]{3}$/i.test(color)) {
    return color
      .slice(1)
      .split('')
      .map((c) => c + c)
      .join('');
  }
  return null;
}

interface RunStyle {
  bold?: boolean;
  italics?: boolean;
  underline?: { type: 'single' };
  strike?: boolean;
  color?: string;
  size?: number;
  font?: string;
  shading?: { fill: string };
}

/** Half-points: 1px ≈ 0.75pt ≈ 1.5 half-points. */
const pxToHalfPoints = (px: number) => Math.max(2, Math.round(px * 1.5));

function mathComponents(node: Element): MathComponent[] {
  const children = Array.from(node.children);
  const part = (index: number) => children[index] ? mathComponents(children[index]) : [];
  switch (node.localName.toLowerCase()) {
    case 'mfrac': return [new MathFraction({ numerator: part(0), denominator: part(1) })];
    case 'msqrt': return [new MathRadical({ children: children.flatMap(mathComponents) })];
    case 'mroot': return [new MathRadical({ children: part(0), degree: part(1) })];
    case 'msub': return [new MathSubScript({ children: part(0), subScript: part(1) })];
    case 'msup': return [new MathSuperScript({ children: part(0), superScript: part(1) })];
    case 'msubsup': return [new MathSubSuperScript({ children: part(0), subScript: part(1), superScript: part(2) })];
    default:
      return children.length ? children.flatMap(mathComponents) : [new MathRun(node.textContent ?? '')];
  }
}

async function inlineRuns(node: Node, inherited: RunStyle = {}): Promise<(TextRun | OfficeMath | ImageRun | ExternalHyperlink)[]> {
  const runs: (TextRun | OfficeMath | ImageRun | ExternalHyperlink)[] = [];
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = (child.nodeValue ?? '').replace(/\u200b/g, '');
      if (text.trim()) runs.push(new TextRun({ text, ...inherited }));
      else if (text) runs.push(new TextRun({ text: ' ', ...inherited }));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const el = child as HTMLElement;
    if (el.tagName === 'IMG' && el.dataset.assetId) {
      const imageRun = await imageRunForAsset(el.dataset.assetId, Number(el.getAttribute('width')) || 320);
      if (imageRun) runs.push(imageRun);
      continue;
    }
    if (el.classList.contains('inline-equation')) {
      const math = el.querySelector('math');
      if (math) runs.push(new OfficeMath({ children: mathComponents(math) }));
      continue;
    }
    if (el.classList.contains('todo')) {
      const checked = el.getAttribute('data-checked') === 'true';
      runs.push(new TextRun({ text: checked ? '\u2611 ' : '\u2610 ', ...inherited }));
      continue;
    }
    const style: RunStyle = { ...inherited };
    if (el.tagName === 'STRONG' || el.tagName === 'B') style.bold = true;
    if (el.tagName === 'EM' || el.tagName === 'I') style.italics = true;
    if (el.tagName === 'U') style.underline = { type: 'single' };
    if (el.tagName === 'S' || el.tagName === 'DEL' || el.tagName === 'STRIKE') style.strike = true;
    if (el.tagName === 'CODE' && !el.closest('pre')) {
      style.font = 'Consolas';
      style.shading = { fill: 'EEF2F6' };
    }
    if (el.tagName === 'BR') {
      runs.push(new TextRun({ text: '', ...inherited, break: 1 }));
      continue;
    }
    if (el.tagName === 'IMG') continue;
    const inline = el.style;
    if (inline.color) {
      const hex = rgbToHex(inline.color);
      if (hex) style.color = hex;
    }
    if (inline.fontSize) {
      const px = Number.parseFloat(inline.fontSize);
      if (Number.isFinite(px)) style.size = pxToHalfPoints(px);
    }
    if (el.tagName === 'A') {
      style.underline = { type: 'single' };
      const href = safeLinkHref(el.getAttribute('href'));
      if (href && /^https?:/i.test(href)) {
        const children = (await inlineRuns(el, style)).filter((run): run is TextRun => run instanceof TextRun);
        if (children.length > 0) {
          runs.push(new ExternalHyperlink({ children, link: href }));
          continue;
        }
      }
    }
    runs.push(...await inlineRuns(el, style));
  }
  return runs;
}

const LIST_NUMBERING = {
  decimal: { format: LevelFormat.DECIMAL },
  'lower-alpha': { format: LevelFormat.LOWER_LETTER },
  'upper-alpha': { format: LevelFormat.UPPER_LETTER },
  'lower-roman': { format: LevelFormat.LOWER_ROMAN },
  'upper-roman': { format: LevelFormat.UPPER_ROMAN },
  disc: { format: LevelFormat.BULLET, marker: '\u2022' },
  circle: { format: LevelFormat.BULLET, marker: '\u25cb' },
  square: { format: LevelFormat.BULLET, marker: '\u25aa' },
} satisfies Record<string, { format: string; marker?: string }>;

const LIST_INSTANCE_LIMIT = 20;
const listInstanceCounters = new Map<string, number>();

function listReference(kind: string): string {
  const next = listInstanceCounters.get(kind) ?? 0;
  listInstanceCounters.set(kind, next + 1);
  return `mynote-list-${kind}-${Math.min(next, LIST_INSTANCE_LIMIT - 1)}`;
}

async function listToDocx(listEl: HTMLElement, level: number, shading?: ParagraphShading): Promise<Paragraph[]> {
  const style = listMarkerStyle(listEl);
  const kind = Object.prototype.hasOwnProperty.call(LIST_NUMBERING, style) ? style : listEl.tagName === 'OL' ? 'decimal' : 'disc';
  const paragraphs: Paragraph[] = [];
  for (const child of Array.from(listEl.children)) {
    const li = child as HTMLElement;
    if (li.tagName !== 'LI') continue;
    const directContent = li.cloneNode(true) as HTMLElement;
    directContent.querySelectorAll(':scope > ul, :scope > ol').forEach((nested) => nested.remove());
    paragraphs.push(
      new Paragraph({
        children: await inlineRuns(directContent),
        numbering: { reference: listReference(kind), level: Math.min(level, 8) },
        indent: { left: 360 * level },
        spacing: { after: 60 },
        shading,
      }),
    );
    for (const nested of Array.from(li.querySelectorAll(':scope > ul, :scope > ol'))) {
      paragraphs.push(...await listToDocx(nested as HTMLElement, level + 1, shading));
    }
  }
  return paragraphs;
}

/** Convert inline content as paragraphs, splitting only at real block nodes. */
async function inlineContentToDocx(
  root: HTMLElement,
  alignment?: (typeof AlignmentType)[keyof typeof AlignmentType],
  shading?: ParagraphShading,
  defaults?: { bold?: boolean; color?: string },
): Promise<DocxBlock[]> {
  const output: DocxBlock[] = [];
  let runs: (TextRun | OfficeMath | ImageRun | ExternalHyperlink)[] = [];
  const defaultRunStyle: RunStyle = {
    ...(defaults?.bold ? { bold: true } : {}),
    ...(defaults?.color ? { color: defaults.color } : {}),
  };
  const flush = () => {
    if (runs.length) output.push(new Paragraph({ children: runs, alignment, shading }));
    runs = [];
  };
  const visit = async (node: Node): Promise<void> => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.nodeValue ?? '').replace(/\u200b/g, '');
      if (text) runs.push(new TextRun({ text, ...defaultRunStyle }));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.tagName === 'IMG') {
      const id = el.dataset.assetId;
      if (id) {
        const imageRun = await imageRunForAsset(id, Number(el.getAttribute('width')) || 320);
        if (imageRun) runs.push(imageRun);
      }
      return;
    }
    if (el.tagName === 'TABLE' || el.tagName === 'UL' || el.tagName === 'OL') {
      flush();
       if (el.tagName === 'TABLE') output.push(await tableToDocx(el));
      else output.push(...await listToDocx(el, 0, shading));
      return;
    }
    if (el.classList.contains('inline-equation')) {
      const math = el.querySelector('math');
      if (math) runs.push(new OfficeMath({ children: mathComponents(math) }));
      return;
    }
    if (el.classList.contains('todo')) {
      const checked = el.getAttribute('data-checked') === 'true';
      runs.push(new TextRun({ text: checked ? '\u2611 ' : '\u2610 ', ...defaultRunStyle }));
      return;
    }
    const style: RunStyle = { ...defaultRunStyle };
    if (el.tagName === 'STRONG' || el.tagName === 'B') style.bold = true;
    if (el.tagName === 'EM' || el.tagName === 'I') style.italics = true;
    if (el.tagName === 'U') style.underline = { type: 'single' };
    if (el.tagName === 'S' || el.tagName === 'DEL' || el.tagName === 'STRIKE') style.strike = true;
    if (el.tagName === 'CODE' && !el.closest('pre')) {
      style.font = 'Consolas';
      style.shading = { fill: 'EEF2F6' };
    }
    if (el.tagName === 'BR') { runs.push(new TextRun({ text: '', break: 1 })); return; }
    const inline = el.style;
    if (inline.color) { const hex = rgbToHex(inline.color); if (hex) style.color = hex; }
    if (inline.fontSize) { const px = Number.parseFloat(inline.fontSize); if (Number.isFinite(px)) style.size = pxToHalfPoints(px); }
    if (el.tagName === 'A') style.underline = { type: 'single' };
    // Handle nested inline formatting recursively, carrying inherited styles.
    const walkStyled = async (child: Node, inherited: RunStyle): Promise<void> => {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = (child.nodeValue ?? '').replace(/\u200b/g, '');
        if (text) runs.push(new TextRun({ text, ...inherited }));
        return;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const childEl = child as HTMLElement;
      if (childEl.tagName === 'IMG' || childEl.tagName === 'TABLE' || childEl.tagName === 'UL' || childEl.tagName === 'OL') {
        await visit(childEl);
        return;
      }
      if (childEl.classList.contains('inline-equation')) {
        const math = childEl.querySelector('math');
        if (math) runs.push(new OfficeMath({ children: mathComponents(math) }));
        return;
      }
      const next = { ...inherited };
      if (childEl.tagName === 'STRONG' || childEl.tagName === 'B') next.bold = true;
      if (childEl.tagName === 'EM' || childEl.tagName === 'I') next.italics = true;
      if (childEl.tagName === 'U') next.underline = { type: 'single' };
      if (childEl.tagName === 'S' || childEl.tagName === 'DEL' || childEl.tagName === 'STRIKE') next.strike = true;
      if (childEl.tagName === 'CODE' && !childEl.closest('pre')) {
        next.font = 'Consolas';
        next.shading = { fill: 'EEF2F6' };
      }
      if (childEl.style.color) { const hex = rgbToHex(childEl.style.color); if (hex) next.color = hex; }
      if (childEl.style.fontSize) { const px = Number.parseFloat(childEl.style.fontSize); if (Number.isFinite(px)) next.size = pxToHalfPoints(px); }
      if (childEl.tagName === 'A') next.underline = { type: 'single' };
      if (childEl.tagName === 'BR') { runs.push(new TextRun({ text: '', ...inherited, break: 1 })); return; }
      for (const nested of Array.from(childEl.childNodes)) await walkStyled(nested, next);
    };
    if (el.tagName === 'A') {
      const href = safeLinkHref(el.getAttribute('href'));
      if (href && /^https?:/i.test(href)) {
        const saved = runs;
        runs = [];
        for (const child of Array.from(el.childNodes)) await walkStyled(child, style);
        const children = runs.filter((run): run is TextRun => run instanceof TextRun);
        runs = saved;
        if (children.length > 0) runs.push(new ExternalHyperlink({ children, link: href }));
        return;
      }
    }
    for (const child of Array.from(el.childNodes)) await walkStyled(child, style);
  };
  for (const child of Array.from(root.childNodes)) await visit(child);
  flush();
  return output;
}

async function tableToDocx(el: HTMLElement): Promise<Table> {
  const rows: (HTMLElement | string)[][] = [];
  Array.from(el.querySelectorAll('tr')).filter((tr) => tr.closest('table') === el).forEach((tr) => {
    rows.push(
      Array.from(tr.children).filter((cell) => cell.closest('table') === el) as HTMLTableCellElement[],
    );
  });

  // Keep the authored column proportions (grid columns default to equal width).
  const colElements = Array.from(el.querySelectorAll<HTMLElement>(':scope > colgroup > col'));
  let columnWidths: number[] | undefined;
  if (colElements.length > 0) {
    const TOTAL = 9360;
    const parsed = colElements.map((col) => {
      const raw = col.style.width || col.getAttribute('width') || '';
      if (raw.endsWith('%')) return { percent: Number.parseFloat(raw) };
      const px = Number.parseFloat(raw);
      return { px: Number.isFinite(px) ? px : undefined };
    });
    const totalPercent = parsed.reduce((sum, item) => sum + (item.percent ?? 0), 0);
    const totalPx = parsed.reduce((sum, item) => sum + (item.px ?? 0), 0);
    const widths = parsed.map((item) => {
      if (item.percent !== undefined && totalPercent > 0) return Math.round((TOTAL * item.percent) / totalPercent);
      if (item.px !== undefined && totalPx > 0) return Math.round((TOTAL * item.px) / totalPx);
      return 0;
    });
    if (widths.some((width) => width > 0)) columnWidths = widths;
  }

  const tableStyle = readInlineTableStyle(el as HTMLTableElement);
  const preset = getTableStylePreset(tableStyle.preset);
  const palette = preset.light;
  const rawBorderWidth = el.style.getPropertyValue('--inline-border-width').trim();
  const parsedBorderWidth = rawBorderWidth ? Number.parseFloat(rawBorderWidth) : 1;
  const borderHidden = Number.isFinite(parsedBorderWidth) && parsedBorderWidth === 0;
  const rawBorderColor = el.style.getPropertyValue('--inline-border-color').trim();
  const explicitBorderHex = rawBorderColor ? rgbToHex(rawBorderColor)?.toUpperCase() ?? null : null;
  const isDashed = el.style.getPropertyValue('--inline-border-style').trim() === 'dashed';
  const presetBorderHex = (rgbToHex(palette.border) ?? 'D0D0D0').toUpperCase();
  const accentBorderHex = (rgbToHex(palette.accentBorder) ?? presetBorderHex).toUpperCase();
  const headerBgHex = palette.headerBg !== 'transparent' ? rgbToHex(palette.headerBg)?.toUpperCase() ?? null : null;
  const headerTextHex = rgbToHex(palette.headerText)?.toUpperCase() ?? null;
  const stripeBgHex = palette.stripeBg !== 'transparent' ? rgbToHex(palette.stripeBg)?.toUpperCase() ?? null : null;
  const firstColBgHex = palette.firstColBg !== 'transparent' ? rgbToHex(palette.firstColBg)?.toUpperCase() ?? null : null;
  const rowCount = rows.length;
  const noneBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } as const;
  const makeLineBorder = (color: string, size: number, dashed = false) => ({
    style: dashed ? BorderStyle.DASHED : BorderStyle.SINGLE,
    size,
    color,
  });
  const occupied = new Set<string>();

  return new Table({
    columnWidths,
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: await Promise.all(rows.map(async (row, ri) => {
      let colCursor = 0;
      const cellEntries = row.map((cell) => {
        while (occupied.has(`${ri}:${colCursor}`)) colCursor += 1;
        const ci = colCursor;
        const cellElement = typeof cell === 'string' ? null : cell as HTMLTableCellElement;
        const rowSpan = cellElement?.rowSpan && cellElement.rowSpan > 1 ? cellElement.rowSpan : 1;
        const colSpan = cellElement?.colSpan && cellElement.colSpan > 1 ? cellElement.colSpan : 1;
        for (let dr = 0; dr < rowSpan; dr += 1) {
          for (let dc = 0; dc < colSpan; dc += 1) {
            occupied.add(`${ri + dr}:${ci + dc}`);
          }
        }
        colCursor += colSpan;
        return { cell, cellElement, ci, rowSpan };
      });
      return new TableRow({
        children: await Promise.all(cellEntries.map(async ({ cell, cellElement, ci, rowSpan }) => {
          const isHeaderCell = tableStyle.header && ri === 0;
          const isFirstColCell = tableStyle.firstCol && ci === 0;
          const isStripedRow = tableStyle.bandedRows && (tableStyle.header ? (ri > 0 && ri % 2 === 0) : (ri % 2 === 1));
          const isLastRow = (ri + rowSpan - 1) >= rowCount - 1;
          const cellDefaults = (isHeaderCell || isFirstColCell)
            ? {
                bold: true,
                ...(isHeaderCell && headerTextHex && tableStyle.preset !== 'default' ? { color: headerTextHex } : {}),
              }
            : undefined;
          const children = typeof cell === 'string'
            ? [new Paragraph({ children: [new TextRun({ text: cell, ...(cellDefaults ?? {}) })] })]
            : await inlineContentToDocx(
                cell,
                cellElement?.style.textAlign === 'center'
                  ? AlignmentType.CENTER
                  : cellElement?.style.textAlign === 'right' ? AlignmentType.RIGHT : undefined,
                undefined,
                cellDefaults,
              );
          const content = children.length ? children : [new Paragraph({ text: '' })];
          const manualFill = cellElement ? rgbToHex(cellElement.style.backgroundColor)?.toUpperCase() ?? null : null;
          const autoFill = isHeaderCell
            ? headerBgHex
            : isFirstColCell
              ? firstColBgHex
              : isStripedRow
                ? stripeBgHex
                : null;
          const fill = manualFill ?? autoFill;
          const lineColor = explicitBorderHex ?? presetBorderHex;
          const lineSize = Number.isFinite(parsedBorderWidth) && parsedBorderWidth > 0
            ? Math.max(4, Math.round(parsedBorderWidth * 4))
            : 4;
          const borders = borderHidden
            ? { top: noneBorder, bottom: noneBorder, left: noneBorder, right: noneBorder }
            : preset.borderKind === 'three-line'
              ? {
                  top: ri === 0 ? makeLineBorder(presetBorderHex, 12) : noneBorder,
                  bottom: isLastRow
                    ? makeLineBorder(presetBorderHex, 12)
                    : (isHeaderCell ? makeLineBorder(presetBorderHex, 6) : noneBorder),
                  left: noneBorder,
                  right: noneBorder,
                }
              : preset.borderKind === 'horizontal'
                ? {
                    top: makeLineBorder(presetBorderHex, 4),
                    bottom: isHeaderCell ? makeLineBorder(accentBorderHex, 8) : makeLineBorder(presetBorderHex, 4),
                    left: noneBorder,
                    right: noneBorder,
                  }
                : {
                    top: makeLineBorder(lineColor, lineSize, isDashed),
                    bottom: makeLineBorder(
                      isHeaderCell && !explicitBorderHex && tableStyle.preset !== 'default' ? accentBorderHex : lineColor,
                      lineSize,
                      isDashed,
                    ),
                    left: makeLineBorder(lineColor, lineSize, isDashed),
                    right: makeLineBorder(lineColor, lineSize, isDashed),
                  };

          const style: {
            shading?: { fill: string };
            borders?: typeof borders;
            columnSpan?: number;
            rowSpan?: number;
            verticalAlign?: 'top' | 'center' | 'bottom';
          } = { borders };
          if (fill) style.shading = { fill };
          if (cellElement) {
            if (cellElement.colSpan > 1) style.columnSpan = cellElement.colSpan;
            if (cellElement.rowSpan > 1) style.rowSpan = cellElement.rowSpan;
            const vertical = cellElement.style.verticalAlign;
            if (vertical === 'middle') style.verticalAlign = 'center';
            else if (vertical === 'top' || vertical === 'bottom') style.verticalAlign = vertical;
          }
          return new TableCell({ children: content, ...style });
        })),
      });
    })),
  });
}

const CALLOUT_DOCX_STYLES: Record<string, { fill: string; border: string }> = {
  info: { fill: 'F0F6FC', border: '0078D4' },
  tip: { fill: 'F2FAF2', border: '107C10' },
  warn: { fill: 'FFFAF0', border: 'D97706' },
  important: { fill: 'F7F3FC', border: '8764B8' },
};

type ParagraphBorderLeft = { style: (typeof BorderStyle)[keyof typeof BorderStyle]; size: number; space: number; color: string };

async function nodesToDocx(
  root: HTMLElement,
  options: { headingOffset?: number; shading?: ParagraphShading; borderLeft?: ParagraphBorderLeft; indentLeft?: number } = {},
): Promise<DocxBlock[]> {
  const output: DocxBlock[] = [];
  const { headingOffset = 0, shading, borderLeft, indentLeft } = options;

  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.nodeValue ?? '').trim();
      if (text) {
        output.push(new Paragraph({
          children: [new TextRun(text)],
          shading,
          ...(borderLeft ? { border: { left: borderLeft } } : {}),
          ...(indentLeft ? { indent: { left: indentLeft } } : {}),
        }));
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;

    if (el.classList.contains('inline-equation')) {
      const math = el.querySelector('math');
      if (math) output.push(new Paragraph({ children: [new OfficeMath({ children: mathComponents(math) })], shading }));
      continue;
    }
    if (el.tagName === 'IMG') {
      const id = el.dataset.assetId;
      if (id) output.push(...(await imageParagraphs(id, Number(el.getAttribute('width')) || 320, shading)));
      continue;
    }
    if (el.tagName === 'DIV' && el.classList.contains('callout-box')) {
      const kind = el.getAttribute('data-callout') ?? 'info';
      const style = CALLOUT_DOCX_STYLES[kind] ?? CALLOUT_DOCX_STYLES.info;
      const boxBorder: ParagraphBorderLeft = { style: BorderStyle.SINGLE, size: 18, space: 8, color: style.border };
      const boxShading: ParagraphShading = { fill: style.fill };
      const head = el.querySelector<HTMLElement>(':scope > .callout-head');
      const body = el.querySelector<HTMLElement>(':scope > .callout-body');
      if (head) {
        output.push(new Paragraph({
          children: await inlineRuns(head, { bold: true }),
          shading: boxShading,
          border: { left: boxBorder },
          indent: { left: 160 },
          spacing: { before: 80, after: 40 },
        }));
      }
      if (body) {
        output.push(...(await nodesToDocx(body, { headingOffset, shading: boxShading, borderLeft: boxBorder, indentLeft: 160 })));
      }
      continue;
    }
    if (el.tagName === 'DIV' && el.classList.contains('toggle-box')) {
      const title = el.querySelector<HTMLElement>('.toggle-title') ?? el.querySelector<HTMLElement>('.toggle-summary');
      const content = el.querySelector<HTMLElement>(':scope > .toggle-content');
      if (title) {
        const collapsed = el.getAttribute('data-collapsed') === 'true';
        output.push(new Paragraph({
          children: [new TextRun({ text: collapsed ? '▸ ' : '▾ ', bold: true }), ...(await inlineRuns(title, { bold: true }))],
          shading,
          spacing: { before: 80, after: 40 },
        }));
      }
      if (content) {
        output.push(...(await nodesToDocx(content, { headingOffset, shading, indentLeft: (indentLeft ?? 0) + 320 })));
      }
      continue;
    }
    if (el.tagName === 'P' || el.tagName === 'DIV') {
      const converted = await inlineContentToDocx(el, undefined, shading);
      if (borderLeft || indentLeft) {
        if (converted.length === 0) {
          output.push(new Paragraph({
            text: '',
            shading,
            ...(borderLeft ? { border: { left: borderLeft } } : {}),
            ...(indentLeft ? { indent: { left: indentLeft } } : {}),
          }));
        } else {
          const hasComplexChild = Boolean(el.querySelector('table, ul, ol'));
          if (!hasComplexChild) {
            output.push(new Paragraph({
              children: await inlineRuns(el),
              shading,
              ...(borderLeft ? { border: { left: borderLeft } } : {}),
              ...(indentLeft ? { indent: { left: indentLeft } } : {}),
            }));
          } else {
            output.push(...converted);
          }
        }
      } else {
        output.push(...converted);
      }
      continue;
    }

    switch (el.tagName) {
      case 'H1':
      case 'H2':
      case 'H3':
      case 'H4':
      case 'H5':
      case 'H6': {
        const headings = [
          HeadingLevel.HEADING_1,
          HeadingLevel.HEADING_2,
          HeadingLevel.HEADING_3,
          HeadingLevel.HEADING_4,
          HeadingLevel.HEADING_5,
          HeadingLevel.HEADING_6,
        ];
        const level = Math.min(6, Math.max(1, Number(el.tagName[1]) + headingOffset));
        output.push(new Paragraph({ heading: headings[level - 1], children: await inlineRuns(el), shading }));
        break;
      }
      case 'UL':
      case 'OL':
        output.push(...await listToDocx(el, 0, shading));
        break;
      case 'PRE': {
        const lang = el.getAttribute('data-lang');
        const codeText = (el.querySelector('code')?.textContent ?? el.textContent ?? '').replace(/\u200b/g, '');
        const lines = codeText.replace(/\n$/, '').split(/\r?\n/);
        const codeShading: ParagraphShading = { fill: 'F4F6F8' };
        const codeBorder: ParagraphBorderLeft = { style: BorderStyle.SINGLE, size: 12, space: 8, color: 'D0D7DE' };
        if (lang && lang !== 'plaintext') {
          output.push(new Paragraph({
            children: [new TextRun({ text: lang.toUpperCase(), font: 'Consolas', size: 18, color: '6E7781', bold: true })],
            shading: codeShading,
            border: { left: codeBorder },
            indent: { left: 160 },
            spacing: { before: 80, after: 20 },
          }));
        }
        lines.forEach((line, idx) => {
          output.push(new Paragraph({
            children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 20 })],
            shading: codeShading,
            border: { left: codeBorder },
            indent: { left: 160 },
            spacing: { before: idx === 0 && (!lang || lang === 'plaintext') ? 80 : 0, after: idx === lines.length - 1 ? 100 : 0, line: 276 },
          }));
        });
        break;
      }
      case 'BLOCKQUOTE': {
        const quoteBorder: ParagraphBorderLeft = { style: BorderStyle.SINGLE, size: 18, space: 8, color: '0078D4' };
        const hasBlockChildren = Array.from(el.children).some((child) => /^(P|DIV|H[1-6]|UL|OL)$/i.test(child.tagName));
        if (hasBlockChildren) {
          output.push(...(await nodesToDocx(el, {
            headingOffset,
            shading,
            borderLeft: quoteBorder,
            indentLeft: (indentLeft ?? 0) + 320,
          })));
        } else {
          output.push(
            new Paragraph({
              children: await inlineRuns(el, { italics: true, color: '555555' }),
              indent: { left: (indentLeft ?? 0) + 320 },
              border: { left: quoteBorder },
              shading,
              spacing: { before: 60, after: 80 },
            }),
          );
        }
        break;
      }
      case 'TABLE':
        output.push(await tableToDocx(el));
        break;
      case 'IMG':
        break; // handled by the caller, which has async access to assets
      case 'HR':
        output.push(new Paragraph({ text: '', shading }));
        break;
      default: {
        const runs = await inlineRuns(el);
        if (runs.length > 0) output.push(new Paragraph({ children: runs, shading }));
        break;
      }
    }
  }

  return output;
}

async function imageParagraphs(assetId: string, width: number, shading?: ParagraphShading): Promise<Paragraph[]> {
  const imageRun = await imageRunForAsset(assetId, width);
  return imageRun ? [new Paragraph({ alignment: AlignmentType.CENTER, children: [imageRun], shading })] : [];
}

async function imageRunForAsset(assetId: string, width: number): Promise<ImageRun | null> {
  const asset = await getAsset(assetId);
  if (!asset) return null;
  const blob = await resolveAssetBlob(asset);
  if (!blob) return null;
  const data = await blob.arrayBuffer();
  const natural = asset.naturalWidth || width;
  const ratio = (asset.naturalHeight || 1) / natural;
  const type = asset.mime.includes('png') ? 'png' : asset.mime.includes('gif') ? 'gif' : 'jpg';
  return new ImageRun({ type, data, transformation: { width: Math.round(width), height: Math.round(width * ratio) } });
}

function renderDocxInkStrokeSvg(s: InkStroke): string {
  const pts = s.points;
  if (pts.length === 0) return '';
  const isHi = s.tool === 'highlighter';
  const w = isHi ? s.width * 3.5 : s.width;
  const op = isHi ? ' stroke-opacity="0.35"' : '';
  const col = escapeHtml(s.color);
  if (s.tool === 'rect' && pts.length >= 2) {
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    return `<rect x="${Math.min(x0, x1)}" y="${Math.min(y0, y1)}" width="${Math.abs(x1 - x0)}" height="${Math.abs(y1 - y0)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linejoin="round"${op}/>`;
  }
  if (s.tool === 'ellipse' && pts.length >= 2) {
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    return `<ellipse cx="${(x0 + x1) / 2}" cy="${(y0 + y1) / 2}" rx="${Math.abs(x1 - x0) / 2}" ry="${Math.abs(y1 - y0) / 2}" fill="none" stroke="${col}" stroke-width="${w}"${op}/>`;
  }
  if ((s.tool === 'line' || s.tool === 'arrow') && pts.length >= 2) {
    const from = pts[0];
    const to = pts[pts.length - 1];
    const line = `<line x1="${from[0]}" y1="${from[1]}" x2="${to[0]}" y2="${to[1]}" stroke="${col}" stroke-width="${w}" stroke-linecap="round"${op}/>`;
    if (s.tool === 'arrow' && Math.hypot(to[0] - from[0], to[1] - from[1]) > 6) {
      return `${line}<polyline points="${arrowHeadPoints(from, to, Math.max(10, w * 2.8))}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${op}/>`;
    }
    return line;
  }
  return `<path d="${smoothStrokeSvgPath(pts)}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${op}/>`;
}

async function inkStrokesToDocx(
  strokes: readonly InkStroke[],
  options: { width?: number; height?: number; shading?: ParagraphShading; label?: string } = {},
): Promise<DocxBlock[]> {
  if (strokes.length === 0) return [];
  const box = strokesBoundingBox(strokes, strokes.map((_, i) => i));
  const vx = options.width && options.height ? 0 : Math.max(0, Math.floor((box?.x ?? 0) - 12));
  const vy = options.width && options.height ? 0 : Math.max(0, Math.floor((box?.y ?? 0) - 12));
  const vw = options.width ?? Math.max(160, Math.ceil(((box?.x ?? 0) + (box?.w ?? 200)) - vx + 12));
  const vh = options.height ?? Math.max(100, Math.ceil(((box?.y ?? 0) + (box?.h ?? 120)) - vy + 12));
  const maxDocxWidth = 540;
  const displayWidth = Math.min(vw, maxDocxWidth);
  const displayHeight = Math.max(40, Math.round((displayWidth * vh) / vw));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}"><rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#fafafa"/>${strokes.map(renderDocxInkStrokeSvg).join('')}</svg>`;

  if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
    try {
      const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(svgBlob);
      const data = await new Promise<ArrayBuffer | null>((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            const scale = 2;
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(displayWidth * scale));
            canvas.height = Math.max(1, Math.round(displayHeight * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) { URL.revokeObjectURL(url); resolve(null); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            URL.revokeObjectURL(url);
            canvas.toBlob(
              (png) => (png ? png.arrayBuffer().then(resolve, () => resolve(null)) : resolve(null)),
              'image/png',
            );
          } catch {
            URL.revokeObjectURL(url);
            resolve(null);
          }
        };
        img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
        img.src = url;
      });
      if (data) {
        return [
          new Paragraph({
            ...(options.shading ? { shading: options.shading } : {}),
            spacing: { after: 120 },
            children: [
              new ImageRun({
                type: 'png',
                data,
                transformation: { width: displayWidth, height: displayHeight },
              }),
            ],
          }),
        ];
      }
    } catch {
      /* fallback below */
    }
  }
  return [
    new Paragraph({
      ...(options.shading ? { shading: options.shading } : {}),
      children: [new TextRun({ text: options.label ?? `[手写墨迹图，共 ${strokes.length} 笔]`, italics: true, color: '666666' })],
    }),
  ];
}

async function blockToDocx(block: Block, headingOffset = 0): Promise<DocxBlock[]> {
  const shading = blockShading(block);
  if (block.type === 'image' && block.image) {
    return imageParagraphs(block.image.assetId, Math.min(block.width, 560), shading);
  }

  if (block.type === 'ink' && block.ink) {
    return inkStrokesToDocx(block.ink.strokes, {
      width: block.ink.width,
      height: block.ink.height,
      shading,
    });
  }

  if (block.type === 'attachment' && block.attachment) {
    return [
      new Paragraph({
        ...(shading ? { shading } : {}),
        children: [new TextRun({ text: `[附件] ${block.attachment.name} (${Math.round(block.attachment.size / 1024)} KB)`, color: '555555' })],
      }),
    ];
  }

  if (block.type === 'table' && block.table) {
    const documentBlock = tableBlockToDocument(block);
    const parsed = new DOMParser().parseFromString(documentBlock.html, 'text/html');
    return nodesToDocx(parsed.body, { headingOffset, shading });
  }

  const doc = new DOMParser().parseFromString(block.html || '', 'text/html');
  const result = await nodesToDocx(doc.body, { headingOffset, shading });

  // Inline images are already emitted at their position by nodesToDocx. Do not
  // append them again; only include ids when the HTML parser cannot see them.
  return result;
}

export interface WordExportInput {
  notebook: Notebook;
  sections: Section[];
  pages: Page[];
  blocks: Block[];
  /** Export only this page when set. */
  pageId?: string;
}

/** Build a .docx of one page or the whole notebook, in reading order. */
export async function buildDocx(input: WordExportInput): Promise<Blob> {
  const { sections, pages, blocks } = input;
  listInstanceCounters.clear();

  const orderedSections = [...sections].sort((a, b) => a.order - b.order);
  const notebookSectionIds = new Set(sections
    .filter((section) => section.notebookId === input.notebook.id)
    .map((section) => section.id));
  const notebookPages = pages.filter((page) => notebookSectionIds.has(page.sectionId));
  const targetPages = input.pageId
    ? notebookPages.filter((p) => p.id === input.pageId)
    : [...notebookPages].sort((a, b) => {
      const sectionOrder = (sectionId: string) => orderedSections.find((s) => s.id === sectionId)?.order ?? Number.MAX_SAFE_INTEGER;
      return sectionOrder(a.sectionId) - sectionOrder(b.sectionId) || a.order - b.order;
    });

  const children: (Paragraph | Table)[] = [];

  if (!input.pageId) {
    children.push(
      new Paragraph({
        text: input.notebook.name,
        heading: HeadingLevel.TITLE,
      }),
    );
  }

  const seenSections = new Set<string>();
  const headingOffset = input.pageId ? 0 : 2;

  for (const page of targetPages) {
    const pageBlocks = blocks
      .filter((b) => b.pageId === page.id)
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const hasOverlayInk = Boolean(page.overlayStrokes?.length);
    // Empty pages add nothing to a document export; keep single-page export.
    if (!input.pageId && pageBlocks.length === 0 && !hasOverlayInk) continue;

    if (!input.pageId && !seenSections.has(page.sectionId)) {
      seenSections.add(page.sectionId);
      const section = orderedSections.find((s) => s.id === page.sectionId);
      if (section) {
        children.push(
          new Paragraph({
            text: section.name,
            heading: HeadingLevel.HEADING_1,
            spacing: { before: 360, after: 160 },
          }),
        );
      }
    }

    children.push(
      new Paragraph({
        text: page.title,
        heading: input.pageId ? HeadingLevel.TITLE : HeadingLevel.HEADING_2,
        spacing: { before: input.pageId ? 0 : 240, after: 120 },
      }),
    );

    for (const block of pageBlocks) {
      const converted = await blockToDocx(block, headingOffset);
      children.push(...converted);
    }
    if (hasOverlayInk) {
      const inkParagraphs = await inkStrokesToDocx(page.overlayStrokes!, { label: '[整页手写涂鸦]' });
      children.push(...inkParagraphs);
    }
  }

  if (children.length === 0) {
    children.push(new Paragraph({ text: '（没有可导出的内容）' }));
  }

  const doc = new Document({
    numbering: {
      config: Object.entries(LIST_NUMBERING).flatMap(([style, rule]) =>
        Array.from({ length: LIST_INSTANCE_LIMIT }, (_, instance) => ({
          reference: `mynote-list-${style}-${instance}`,
          levels: Array.from({ length: 9 }, (_, level) => ({
            level,
            format: rule.format,
            text: 'marker' in rule ? rule.marker : `%${level + 1}.`,
            alignment: AlignmentType.START,
          })),
        })),
      ),
    },
    sections: [{ children }],
  });

  return Packer.toBlob(doc);
}
