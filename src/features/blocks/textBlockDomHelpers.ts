import {
  cellPosition,
  cellsInRect,
  selectionRect,
  tableGrid,
  tableRows,
  type CellPosition,
} from '../../tableSelection';
import { parsePreferredTableWidth } from '../../editor';
import { combineTextFormats, readTextFormat } from '../../textFormatting';
import type { MobileTableGrip } from './MobileTableChrome';
import { emptyTextParagraph, MOBILE_TABLE_WRAPPER } from './textBlockEditing';

/** A picture selected inside the text, with its frame in canvas units. */
export interface InlineImageSelection {
  el: HTMLImageElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface InlineTableSelection {
  table: HTMLTableElement;
  anchor: CellPosition;
  focus: CellPosition;
}

export interface OutlineFoldHandle {
  el: HTMLElement;
  top: number;
  left: number;
  collapsed: boolean;
  childCount: number;
}

export const MOBILE_INLINE_TARGET = 'img, .callout-box';
export const MOBILE_INLINE_LABELS = { image: '行内图片', callout: '提示框' };
export type MobileInlineKind = keyof typeof MOBILE_INLINE_LABELS;

export const OUTLINE_LINE_SELECTOR = 'p, div, h1, h2, h3, h4, h5, h6, blockquote';
export const OUTLINE_INDENT_STEP = 40;

/** Spreadsheet-friendly text for the system clipboard. */
export function tableToTsv(table: HTMLTableElement): string {
  return tableRows(table)
    .map((row) =>
      Array.from(row.cells)
        .filter((cell) => cell.closest('table') === table)
        .map((cell) =>
          (cell.innerText ?? cell.textContent ?? '')
            .replace(/\r?\n/g, ' ')
            .replace(/\t/g, ' '),
        )
        .join('\t'),
    )
    .join('\n');
}

export function mobileInlineKind(node: HTMLElement): MobileInlineKind {
  return node instanceof HTMLImageElement ? 'image' : 'callout';
}

export function mobileInlineTableFor(target: Element | null) {
  return target?.closest(MOBILE_TABLE_WRAPPER)?.querySelector<HTMLTableElement>(':scope > table.inline-table') ?? null;
}

export function inlineAxisRange(grid: HTMLTableCellElement[][], grip: MobileTableGrip) {
  const right = Math.max(0, ...grid.map((row) => row.length)) - 1;
  return grip.axis === 'row' ? { top: grip.index, bottom: grip.index, left: 0, right }
    : grip.axis === 'column' ? { top: 0, bottom: grid.length - 1, left: grip.index, right: grip.index }
      : { top: 0, bottom: grid.length - 1, left: 0, right };
}

export function inlineMergeNeighbor(grid: HTMLTableCellElement[][], cell: HTMLTableCellElement, action: 'mergeRight' | 'mergeDown') {
  const pos = cellPosition(grid, cell);
  if (!pos) return null;
  const neighbor = action === 'mergeRight' ? grid[pos.row]?.[pos.col + cell.colSpan] : grid[pos.row + cell.rowSpan]?.[pos.col];
  const neighborPos = neighbor ? cellPosition(grid, neighbor) : null;
  if (!neighbor || neighbor === cell || !neighborPos) return null;
  const compatible = action === 'mergeRight' ? neighborPos.row === pos.row && neighbor.rowSpan === cell.rowSpan
    : neighborPos.col === pos.col && neighbor.colSpan === cell.colSpan;
  return compatible ? neighbor : null;
}

export function caretCellInTable(table: HTMLTableElement) {
  const anchor = window.getSelection()?.anchorNode;
  const element = anchor instanceof Element ? anchor : anchor?.parentElement;
  const cell = element?.closest<HTMLTableCellElement>('td, th');
  return cell?.closest('table') === table ? cell : null;
}

export function isOutlineLine(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (!el.matches(OUTLINE_LINE_SELECTOR)) return false;
  return !el.classList.contains('callout-box') && !el.classList.contains('toggle-box');
}

/** Wrap bare direct inline nodes in <p> while preserving live selection nodes. */
export function normalizeDirectInlineRuns(host: HTMLElement) {
  const isBareInline = (node: Node) =>
    node.nodeType === Node.TEXT_NODE
    || (node instanceof Element && !node.matches('p, div, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, pre, table, hr'));
  const hasBareContent = Array.from(host.childNodes).some((node) =>
    node.nodeType === Node.TEXT_NODE
      ? (node.textContent ?? '').length > 0
      : node instanceof Element && isBareInline(node),
  );
  if (!hasBareContent) return;

  const sel = window.getSelection();
  const saved = sel?.rangeCount
    ? {
      anchorNode: sel.anchorNode,
      anchorOffset: sel.anchorOffset,
      focusNode: sel.focusNode,
      focusOffset: sel.focusOffset,
    }
    : null;

  let run: Node[] = [];
  const flushRun = (beforeNode: Node | null) => {
    if (run.length === 0) return;
    const meaningful = run.some((n) => n.nodeType !== Node.TEXT_NODE || (n.textContent ?? '').length > 0);
    if (!meaningful) {
      run.forEach((n) => n.parentNode?.removeChild(n));
      run = [];
      return;
    }
    const p = document.createElement('p');
    host.insertBefore(p, beforeNode);
    for (const n of run) p.appendChild(n);
    run = [];
  };

  for (const child of Array.from(host.childNodes)) {
    if (child instanceof HTMLBRElement) {
      if (run.length > 0) {
        flushRun(child);
        child.remove();
      } else {
        const p = document.createElement('p');
        host.insertBefore(p, child);
        p.appendChild(child);
      }
      continue;
    }
    if (isBareInline(child)) {
      run.push(child);
    } else {
      flushRun(child);
    }
  }
  flushRun(null);

  if (saved?.anchorNode && saved.focusNode && saved.anchorNode.isConnected && saved.focusNode.isConnected) {
    try {
      const clampOffset = (node: Node, off: number) =>
        Math.min(off, node.nodeType === Node.TEXT_NODE ? (node.textContent?.length ?? 0) : node.childNodes.length);
      sel?.setBaseAndExtent(
        saved.anchorNode,
        clampOffset(saved.anchorNode, saved.anchorOffset),
        saved.focusNode,
        clampOffset(saved.focusNode, saved.focusOffset),
      );
    } catch {
      /* noop */
    }
  }
}

export function normalizeInlineTableElement(table: HTMLTableElement) {
  if (table.style.marginLeft && table.style.marginLeft !== 'auto') table.style.removeProperty('margin-left');
  if (table.style.marginRight && table.style.marginRight !== 'auto') table.style.removeProperty('margin-right');
  const preferred = parsePreferredTableWidth(table.dataset.width || table.style.width, 520);
  table.dataset.width = String(preferred);
  table.style.width = `min(${preferred}px, 100%)`;
  table.style.maxWidth = '100%';
  // Always strip fixed cell widths so OneNote/Excel cells cannot blow out the box.
  Array.from(table.querySelectorAll<HTMLTableCellElement>('td, th')).forEach((cell) => {
    if (cell.closest('table') === table) {
      if (cell.style.width) cell.style.removeProperty('width');
      if (cell.style.minWidth) cell.style.removeProperty('min-width');
      if (cell.style.maxWidth) cell.style.removeProperty('max-width');
    }
  });
  const colgroup = table.querySelector(':scope > colgroup');
  if (colgroup) {
    const rawCols = Array.from(colgroup.children).filter((c): c is HTMLElement => c.tagName === 'COL');
    const expanded: HTMLElement[] = [];
    for (const col of rawCols) {
      const span = Math.max(1, Math.min(64, Number.parseInt(col.getAttribute('span') ?? '1', 10) || 1));
      if (span > 1) {
        col.removeAttribute('span');
        expanded.push(col);
        for (let i = 1; i < span; i += 1) {
          const clone = table.ownerDocument.createElement('col');
          if (col.style.width) clone.style.width = col.style.width;
          expanded.push(clone);
        }
      } else {
        expanded.push(col);
      }
    }
    if (expanded.length !== rawCols.length) {
      colgroup.replaceChildren(...expanded);
    }
    const pxWidths = expanded.map((c) => {
      const m = c.style.width.match(/^(\d+(?:\.\d+)?)(pt|px)?$/i);
      return m ? Number.parseFloat(m[1]) * (m[2]?.toLowerCase() === 'pt' ? 4 / 3 : 1) : 0;
    });
    if (pxWidths.some((w) => w > 0) && expanded.some((c) => !c.style.width.endsWith('%'))) {
      const total = pxWidths.reduce((sum, w) => sum + (w > 0 ? w : 100), 0);
      expanded.forEach((c, idx) => {
        const w = pxWidths[idx] > 0 ? pxWidths[idx] : 100;
        c.style.width = `${(w / total * 100).toFixed(2)}%`;
      });
    }
  }
}

export function hydrateMobileInlineTables(host: HTMLElement) {
  host.querySelectorAll<HTMLTableElement>('table').forEach((table) => {
    const existing = table.parentElement?.closest<HTMLElement>(MOBILE_TABLE_WRAPPER);
    // A nested imported table scrolls within its containing table, not a
    // second scroll pane. Do not move it out of the cell.
    if (existing && existing !== table.parentElement) return;
    const wrap = existing ?? document.createElement('div');
    if (!existing) {
      const selection = window.getSelection();
      const anchor = selection?.anchorNode;
      const focus = selection?.focusNode;
      const anchorOffset = selection?.anchorOffset ?? 0;
      const focusOffset = selection?.focusOffset ?? 0;
      const selectionInside = anchor && focus && table.contains(anchor) && table.contains(focus);
      wrap.className = 'inline-table-wrap';
      wrap.dataset.mobileInlineTableScroll = '';
      table.classList.add('inline-table');
      table.before(wrap);
      wrap.append(table);
      if (selectionInside) selection.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
    }
    const columns = Math.max(0, ...tableGrid(table).map((row) => row.length));
    const preferred = Number(table.dataset.width || parseFloat(table.style.width) || 520);
    wrap.classList.toggle('is-compact', columns <= 2 && preferred <= 320);
    if (wrap.parentElement === host && !wrap.nextElementSibling && !wrap.nextSibling?.textContent?.trim()) {
      // Imported legacy HTML may end at the table. Give it the same native
      // blank paragraph that new tables have, without needing a button.
      wrap.after(emptyTextParagraph());
    }
  });
}

export function readTableSelectionFormat(selection: InlineTableSelection | null) {
  if (!selection?.table.isConnected) return null;
  const grid = tableGrid(selection.table);
  const rect = selectionRect(grid, selection.anchor, selection.focus);
  if (!rect) return null;
  const cells = cellsInRect(grid, rect);
  return combineTextFormats(cells.map((cell) => readTextFormat(cell)).filter((format) => format !== null));
}

export function columnBoundary(table: HTMLTableElement, target: Element, clientX: number, zoom: number): number {
  const cell = target.closest<HTMLTableCellElement>('td, th');
  if (!cell || cell.closest('table') !== table) return -1;
  const grid = tableGrid(table);
  const position = cellPosition(grid, cell);
  if (!position) return -1;
  const bounds = cell.getBoundingClientRect();
  const leftDistance = Math.abs(clientX - bounds.left);
  const rightDistance = Math.abs(clientX - bounds.right);
  const count = Math.max(...grid.map((row) => row.length));
  const left = position.col - 1;
  const right = position.col + cell.colSpan - 1;
  const tolerance = 6 * zoom;
  if (left >= 0 && leftDistance <= tolerance && leftDistance <= rightDistance) return left;
  if (right < count - 1 && rightDistance <= tolerance) return right;
  return -1;
}
