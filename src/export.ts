import type { Block, Notebook, Page, Section } from './types';
import { escapeHtml, extractCodeBlockText, safeLinkHref, sanitizeHtml } from './editor';
import { getCodeLanguageMeta, normalizeCodeLang, renderHighlightedCodeHtml } from './features/blocks/codeHighlight';
import { getAsset } from './db';
import { resolveAssetBlob } from './assets';
import { extractInlineAssetIds } from './blocks';
import { makeEquationsStatic } from './equation';
import { arrowHeadPoints, smoothStrokeSvgPath, strokesBoundingBox } from './inkGeometry';
import { getUiPreferences } from './features/settings/uiPreferences';
import { buildExportTableStyleCss } from './tableStyles';
import type { InkStroke } from './types';

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Every stylesheet rule the app is using, flattened into one string. */
function collectStyles(): string {
  let css = '';
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) css += `${rule.cssText}\n`;
    } catch {
      /* cross-origin sheet (fonts, extensions) — skip it */
    }
  }
  return css;
}

/** Drop comments and redundant whitespace; keeps the standalone page smaller. */
function minifyCss(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .trim();
}

/** File-name friendly local timestamp: 20261213-1930. */
export function exportStamp(now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

const DROP_SELECTORS = [
  '.move-bar',
  '.resize-edge',
  '.resize-edge-bottom',
  '.selection-actions',
  '.snap-guide',
  '.marquee',
  '.canvas-hint',
  '.drop-hint',
  '.menu-scrim',
  '.context-menu',
  '.block-chrome',
  '.resize-corner',
  '.block-outline-num',
  '.page-title-details',
  '.code-block-chrome',
  '.code-block-chrome-anchor',
  '.code-block-overlay-layer',
  '.code-block-idle-lang',
  '.code-block-gutter',
  '.callout-chrome',
  '.divider-chrome',
  '.outline-fold-layer',
  '.inline-image-frame',
  '.inline-image-handle',
  '.mobile-inline-anchor',
  '.table-edge-add',
  '.table-edge-select-all',
  '.table-formula-edit-bar',
  '.table-exit-bar',
  '.table-selection-stats',
].join(', ');

/**
 * Build a standalone HTML document of the current page.
 *
 * It reuses the live, already-rendered canvas DOM so the export matches the
 * screen exactly — including freeform positions and inline images — instead of
 * re-implementing the layout for export.
 */
export async function buildPageExportHtml(page: Page, blocks: readonly Block[] = []): Promise<string> {
  const surface = document.querySelector<HTMLElement>('.canvas-surface');
  if (!surface) throw new Error('画布还没有准备好');

  const clone = surface.cloneNode(true) as HTMLElement;
  makeEquationsStatic(clone);
  clone.querySelectorAll(DROP_SELECTORS).forEach((el) => el.remove());

  /* Apply static syntax highlighting & headerless styling to exported code blocks. */
  clone.querySelectorAll<HTMLPreElement>('pre.code-block').forEach((pre) => {
    const rawLang = pre.getAttribute('data-lang') ?? 'plaintext';
    const lang = normalizeCodeLang(rawLang);
    const meta = getCodeLanguageMeta(lang);
    const showLines = pre.getAttribute('data-line-numbers') === 'true';
    const codeText = extractCodeBlockText(pre);
    pre.innerHTML = '';

    if (lang !== 'plaintext' && meta.short) {
      const badge = document.createElement('span');
      badge.className = 'export-code-lang';
      badge.textContent = meta.short;
      pre.appendChild(badge);
    }

    if (showLines) {
      const grid = document.createElement('div');
      grid.className = 'export-code-grid';
      const lines = codeText.split('\n');
      const highlightedLines = renderHighlightedCodeHtml(codeText, lang).split('\n');
      lines.forEach((_, idx) => {
        const ln = document.createElement('span');
        ln.className = 'export-code-ln';
        ln.textContent = String(idx + 1);
        const lc = document.createElement('span');
        lc.className = 'export-code-lc';
        lc.innerHTML = highlightedLines[idx]?.length ? highlightedLines[idx] : '&nbsp;';
        grid.appendChild(ln);
        grid.appendChild(lc);
      });
      pre.appendChild(grid);
    } else {
      const code = document.createElement('code');
      code.innerHTML = renderHighlightedCodeHtml(codeText, lang);
      pre.appendChild(code);
    }
  });
  clone.querySelectorAll('[data-outline-label]').forEach((el) => el.removeAttribute('data-outline-label'));
  clone.querySelectorAll('[data-table-picked], [data-coords-visible], [data-col-label], [data-formula-editing], [data-formula-ref-pick]').forEach((el) => {
    el.removeAttribute('data-table-picked');
    el.removeAttribute('data-coords-visible');
    el.removeAttribute('data-col-label');
    el.removeAttribute('data-formula-editing');
    el.removeAttribute('data-formula-ref-pick');
  });
  clone.querySelectorAll<HTMLElement>('[data-row-label]').forEach((el) => {
    el.removeAttribute('data-row-label');
    el.style.removeProperty('--row-label-offset');
    if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
  });
  clone.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
  clone.querySelectorAll<HTMLInputElement>('input.image-caption').forEach((input) => {
    const caption = document.createElement('div');
    caption.className = 'image-caption exported-caption';
    caption.textContent = input.value;
    input.replaceWith(caption);
  });
  clone.querySelectorAll('a[href]').forEach((anchor) => {
    const safe = safeLinkHref(anchor.getAttribute('href'));
    if (safe) anchor.setAttribute('href', safe);
    else anchor.removeAttribute('href');
  });
  clone
    .querySelectorAll('.is-selected, .solo-selected, .is-empty, .is-flash')
    .forEach((el) => el.classList.remove('is-selected', 'solo-selected', 'is-empty', 'is-flash'));

  /* The title is an <input> on screen; export it as static text. */
  const titleInput = clone.querySelector<HTMLInputElement>('.page-title-input');
  if (titleInput) {
    const heading = document.createElement('div');
    heading.className = 'page-title-input exported-title';
    heading.textContent = page.title;
    titleInput.replaceWith(heading);
  }

  /*
   * Print has no freeform canvas: blocks are laid out in reading order
   * (top → bottom, left → right) by the @media print rules below.
   */
  const blockNodes = Array.from(clone.querySelectorAll<HTMLElement>('.block'));
  if (blockNodes.length > 1) {
    const parent = blockNodes[0].parentElement;
    if (parent) {
      const sorted = [...blockNodes].sort((a, b) => {
        const topA = Number.parseFloat(a.style.top) || 0;
        const topB = Number.parseFloat(b.style.top) || 0;
        const leftA = Number.parseFloat(a.style.left) || 0;
        const leftB = Number.parseFloat(b.style.left) || 0;
        return topA - topB || leftA - leftB;
      });
      for (const node of sorted) parent.appendChild(node);
    }
  }

  /* Embed every image directly as a data URL so exported HTML is truly self-contained. */
  const blockById = new Map(blocks.map((b) => [b.id, b]));
  const liveImgs = Array.from(surface.querySelectorAll<HTMLImageElement>('img'));
  const cloneImgs = Array.from(clone.querySelectorAll<HTMLImageElement>('img'));
  for (let i = 0; i < cloneImgs.length; i += 1) {
    const img = cloneImgs[i];
    const currentSrc = img.getAttribute('src') || '';
    if (currentSrc.startsWith('data:')) continue;

    let embedded = false;
    let assetId = img.getAttribute('data-asset-id') || '';
    if (!assetId) {
      const hostBlock = img.closest<HTMLElement>('.block[data-block-id]');
      const bid = hostBlock?.getAttribute('data-block-id');
      if (bid) {
        assetId = blockById.get(bid)?.image?.assetId || '';
      }
    }
    if (assetId) {
      try {
        const dataUrl = await assetToDataUrl(assetId);
        if (dataUrl) {
          img.setAttribute('src', dataUrl);
          embedded = true;
        }
      } catch { /* fall through to fetch/canvas fallbacks */ }
    }
    if (!embedded && currentSrc.startsWith('blob:')) {
      try {
        const blob = await fetch(currentSrc).then((response) => response.blob());
        img.setAttribute('src', await blobToDataUrl(blob));
        embedded = true;
      } catch { /* fall through to canvas fallback */ }
    }
    if (!embedded) {
      const liveImg = liveImgs.find((cand) =>
        (assetId && cand.getAttribute('data-asset-id') === assetId)
        || (currentSrc && cand.getAttribute('src') === currentSrc),
      );
      if (liveImg && liveImg.complete && liveImg.naturalWidth > 0) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = liveImg.naturalWidth;
          canvas.height = liveImg.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(liveImg, 0, 0);
            img.setAttribute('src', canvas.toDataURL('image/png'));
          }
        } catch { /* tainted canvas — ignore */ }
      }
    }
  }

  // Measure from the live `surface` (the detached `clone` always reports 0
  // for offsetTop/offsetHeight), plus any overlay ink strokes and bottom margin.
  const liveBlocks = Array.from(surface.querySelectorAll<HTMLElement>('.block'));
  const titleBand = surface.querySelector<HTMLElement>('.page-title-band');
  const titleBottom = titleBand ? titleBand.offsetTop + titleBand.offsetHeight : 128;
  const contentRight = liveBlocks.reduce((max, block) => {
    const left = Number.parseFloat(block.style.left) || block.offsetLeft || 0;
    const w = block.offsetWidth || Number.parseFloat(block.style.width) || 0;
    return Math.max(max, left + w);
  }, 0);
  const contentBottom = liveBlocks.reduce((max, block) => {
    const top = Number.parseFloat(block.style.top) || block.offsetTop || 0;
    const h = block.offsetHeight || Number.parseFloat(block.style.height) || 0;
    return Math.max(max, top + h);
  }, titleBottom);
  const overlayStrokes = page.overlayStrokes ?? [];
  const strokeBounds = overlayStrokes.length > 0
    ? strokesBoundingBox(overlayStrokes, overlayStrokes.map((_, idx) => idx))
    : null;
  const strokeRight = strokeBounds ? strokeBounds.x + strokeBounds.w : 0;
  const strokeBottom = strokeBounds ? strokeBounds.y + strokeBounds.h + titleBottom : 0;
  const width = Math.round(Math.max(1128, contentRight + 32, strokeRight + 32));
  const height = Math.round(Math.max(960, contentBottom + 64, strokeBottom + 64));
  const paper = surface.dataset.paper ?? 'plain';
  const css = minifyCss(collectStyles());

  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<title>${escapeHtml(page.title)}</title>
<style>
${css}
</style>
<style>
  @page { margin: 14mm; }
  html, body {
    height: auto !important;
    min-height: 100% !important;
    overflow: auto !important;
    overflow-x: auto !important;
    overflow-y: auto !important;
    user-select: text !important;
    -webkit-user-select: text !important;
    background: #f5f6f8 !important;
  }
  body { margin: 0; padding: 24px 20px 56px; }
  .export-surface {
    position: relative;
    margin: 0 auto;
    background: var(--paper);
    border: 1px solid var(--stroke);
    border-radius: 10px;
    overflow: visible;
  }
  .export-surface[data-paper='ruled'] {
    background-image: repeating-linear-gradient(to bottom, transparent 0, transparent 35px,
      var(--rule-line) 35px, var(--rule-line) 36px);
    background-position: 0 34px;
  }
  .export-surface[data-paper='grid'] {
    background-image:
      repeating-linear-gradient(to bottom, transparent 0, transparent 35px,
        var(--rule-line) 35px, var(--rule-line) 36px),
      repeating-linear-gradient(to right, transparent 0, transparent 35px,
        var(--rule-line) 35px, var(--rule-line) 36px);
    background-position: 0 34px, 23px 0;
  }
  .export-surface[data-paper='dots'] {
    background-image: radial-gradient(var(--rule-dot) 1px, transparent 1.2px);
    background-size: 24px 24px;
    background-position: 11px 10px;
  }
  .exported-title { border: none !important; background: transparent !important; }
  .block { box-shadow: none !important; }
  .block-editable, .cell-editable { outline: none !important; }
  ::highlight(mynote-find), ::highlight(mynote-find-active) { background: transparent; }

  /* Print: reflow the freeform page cleanly instead of pushing a whole tall block to page 2. */
  @media print {
    @page { size: A4; margin: 12mm; }
    html, body {
      height: auto !important;
      min-height: 0 !important;
      overflow: visible !important;
      background: #fff !important;
    }
    body { margin: 0; padding: 0; }
    .export-surface {
      width: auto !important;
      height: auto !important;
      overflow: visible !important;
      border: 0 !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      background-image: none !important;
    }
    .page-title-band {
      position: static !important;
      width: auto !important;
      break-after: avoid;
      page-break-after: avoid;
    }
    .block {
      position: static !important;
      width: auto !important;
      max-width: 100% !important;
      min-height: 0 !important;
      margin: 0 0 10px !important;
      break-inside: auto !important;
      page-break-inside: auto !important;
    }
    .block-image,
    .block-attachment,
    .block-ink,
    .prose img,
    .prose figure,
    .prose tr,
    .prose .callout-box,
    .prose .inline-equation {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .prose h1,
    .prose h2,
    .prose h3,
    .prose h4 {
      break-after: avoid;
      page-break-after: avoid;
    }
    .prose table {
      break-inside: auto;
      page-break-inside: auto;
    }
    .prose thead {
      display: table-header-group;
    }
    .prose pre.code-block {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .prose a {
      overflow-wrap: anywhere;
    }
    .block-editable, .cell-editable, .block img, .block table { max-width: 100% !important; }
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<div class="export-surface" data-paper="${paper}" style="width:${width}px;min-height:${height}px;">
${clone.innerHTML}
</div>
</body>
</html>`;
}

/** Export the current page as a standalone .html file. */
export async function exportPageHtml(page: Page, blocks?: readonly Block[]): Promise<{ filename: string; html: string }> {
  const html = await buildPageExportHtml(page, blocks);
  const safeTitle = (page.title || '未命名页面').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  return { filename: `${safeTitle}-${exportStamp()}.html`, html };
}

import { getMynoteNativePlugin, isCapacitorRuntime, isNativeShell } from './platform';

/** Open the page in a new window (or hidden iframe in desktop/mobile WebView) and hand it to the print dialog. */
export async function printPage(page: Page): Promise<void> {
  const html = await buildPageExportHtml(page);
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    if (!plugin) throw new Error('安卓原生打印桥接不可用');
    await plugin.printHtml({ title: page.title || '星月笔记页面', html });
    return;
  }
  const win = !isNativeShell() ? window.open('', '_blank') : null;
  if (win) {
    win.document.open();
    win.document.write(html);
    win.document.close();
    window.setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        /* user can print manually from the new window */
      }
    }, 400);
    return;
  }
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  document.body.appendChild(frame);
  frame.onload = () => {
    window.setTimeout(() => {
      const cleanup = () => {
        if (frame.isConnected) frame.remove();
      };
      const fallbackTimer = window.setTimeout(cleanup, 60_000);
      try {
        frame.contentWindow?.addEventListener('afterprint', () => {
          window.clearTimeout(fallbackTimer);
          cleanup();
        }, { once: true });
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        window.clearTimeout(fallbackTimer);
        cleanup();
      }
    }, 300);
  };
  frame.srcdoc = html;
}

/* ------------------------------------------------------------------ *
 * Whole-notebook export
 * ------------------------------------------------------------------ */

export interface NotebookExportInput {
  notebook: Notebook;
  sections: Section[];
  pages: Page[];
  blocks: Block[];
}

/**
 * Export silently produced a broken file when an asset row was missing. Check
 * before exporting so the UI can stop with a clear message instead of dropping
 * pictures (Word) or leaving an empty <img src>.
 */
export async function missingAssetsForExport(blocks: Block[]): Promise<string[]> {
  const ids = new Set<string>();
  for (const block of blocks) {
    if (block.type === 'image' && block.image?.assetId) ids.add(block.image.assetId);
    if (block.type === 'attachment' && block.attachment?.assetId) ids.add(block.attachment.assetId);
    if (block.html) for (const id of extractInlineAssetIds(block.html)) ids.add(id);
    if (block.type === 'table' && block.table) {
      for (const row of block.table.rows) {
        for (const cell of row) {
          for (const id of extractInlineAssetIds(cell)) ids.add(id);
        }
      }
    }
  }
  const missing: string[] = [];
  for (const id of ids) {
    if (!(await getAsset(id))) missing.push(id);
  }
  return missing;
}

async function assetToDataUrl(assetId: string): Promise<string | null> {
  const asset = await getAsset(assetId);
  if (!asset) return null;
  const blob = await resolveAssetBlob(asset);
  if (!blob) return null;
  return blobToDataUrl(blob);
}

/** Inline images (pasted into text) need their pixels baked in while preserving size/style attributes. */
async function inlineImagesToDataUrls(html: string): Promise<string> {
  if (!html || !html.includes('data-asset-id')) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const imgs = Array.from(doc.querySelectorAll<HTMLImageElement>('img[data-asset-id]'));
  for (const img of imgs) {
    const id = img.dataset.assetId;
    if (!id) continue;
    const dataUrl = await assetToDataUrl(id);
    if (dataUrl) img.setAttribute('src', dataUrl);
  }
  return imgs.length ? doc.body.innerHTML : html;
}

/** Resolve pasted images inside table cells while preserving their HTML. */
async function cellHtmlToDataUrls(html: string): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const imgs = Array.from(doc.querySelectorAll<HTMLImageElement>('img[data-asset-id]'));
  for (const img of imgs) {
    const id = img.dataset.assetId;
    if (!id) continue;
    const dataUrl = await assetToDataUrl(id);
    if (dataUrl) img.setAttribute('src', dataUrl);
  }
  return imgs.length ? doc.body.innerHTML : html;
}

function renderInkStrokeSvgString(s: InkStroke): string {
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

async function renderBlockHtml(block: Block): Promise<string> {
  if (block.type === 'image' && block.image) {
    const dataUrl = await assetToDataUrl(block.image.assetId);
    if (!dataUrl) return '';
    const caption = block.image.caption
      ? `<div class="export-caption">${escapeHtml(block.image.caption)}</div>`
      : '';
    return `<figure class="export-figure"><img src="${dataUrl}" style="width:${Math.min(
      block.width,
      560,
    )}px;max-width:100%;" alt="" />${caption}</figure>`;
  }

  if (block.type === 'attachment' && block.attachment) {
    return `<p class="export-attachment">[附件] ${escapeHtml(block.attachment.name)} (${Math.round(block.attachment.size / 1024)} KB)</p>`;
  }

  if (block.type === 'ink' && block.ink) {
    const svgStrokes = block.ink.strokes.map(renderInkStrokeSvgString).join('');
    return `<svg class="export-ink" viewBox="0 0 ${block.ink.width} ${block.ink.height}" style="width:100%;max-width:${block.ink.width}px;height:auto;border:1px solid #e5e7eb;border-radius:6px;background:#fafafa" xmlns="http://www.w3.org/2000/svg">${svgStrokes}</svg>`;
  }

  if (block.type === 'table' && block.table) {
    const table = block.table;
    const covered = new Set<string>();
    for (const [key, span] of Object.entries(table.spans ?? {})) {
      const [r, c] = key.split(':').map(Number);
      for (let dr = 0; dr < span.rowSpan; dr += 1) {
        for (let dc = 0; dc < span.colSpan; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          covered.add(`${r + dr}:${c + dc}`);
        }
      }
    }
    const rows = (await Promise.all(table.rows
      .map(async (row, ri) => {
        const cells = await Promise.all(row
          .map(async (cell, ci) => {
            if (covered.has(`${ri}:${ci}`)) return '';
            const span = table.spans?.[`${ri}:${ci}`];
            const attrs = [
              span?.rowSpan && span.rowSpan > 1 ? ` rowspan="${span.rowSpan}"` : '',
              span?.colSpan && span.colSpan > 1 ? ` colspan="${span.colSpan}"` : '',
            ].join('');
            const align = table.cellAlign?.[`${ri}:${ci}`];
            const styles = [
              table.cellBg?.[`${ri}:${ci}`] ? `background-color:${table.cellBg[`${ri}:${ci}`]}` : '',
              align?.h ? `text-align:${align.h}` : '',
              align?.v ? `vertical-align:${align.v}` : '',
            ].filter(Boolean).join(';');
            const styleAttr = styles ? ` style="${escapeHtml(styles)}"` : '';
            const tag = table.header && ri === 0 ? 'th' : 'td';
            return `<${tag}${attrs}${styleAttr}>${await cellHtmlToDataUrls(cell || '<br>')}</${tag}>`;
          }));
        return `<tr>${cells}</tr>`;
      }))).join('');
    const styleClasses = `export-table${table.header ? ' has-header' : ''}`;
    const styleAttrs = [
      table.stylePreset && table.stylePreset !== 'default' ? ` data-table-style="${escapeHtml(table.stylePreset)}"` : '',
      table.bandedRows ? ' data-banded-rows="true"' : '',
      table.firstCol ? ' data-first-col="true"' : '',
    ].join('');
    return `<table class="${styleClasses}"${styleAttrs}><tbody>${rows}</tbody></table>`;
  }

  return inlineImagesToDataUrls(sanitizeHtml(block.html || ''));
}

function renderOverlayInkHtml(strokes: readonly InkStroke[]): string {
  const box = strokesBoundingBox(strokes, strokes.map((_, i) => i));
  if (!box) return '';
  const pad = 12;
  const vx = Math.max(0, Math.floor(box.x - pad));
  const vy = Math.max(0, Math.floor(box.y - pad));
  const vw = Math.max(120, Math.ceil(box.x + box.w - vx + pad));
  const vh = Math.max(80, Math.ceil(box.y + box.h - vy + pad));
  const svgStrokes = strokes.map(renderInkStrokeSvgString).join('');
  return `<svg class="export-ink export-overlay-ink" viewBox="${vx} ${vy} ${vw} ${vh}" style="width:100%;max-width:${Math.min(vw, 760)}px;height:auto;border:1px solid #e5e7eb;border-radius:6px;background:#fafafa" xmlns="http://www.w3.org/2000/svg">${svgStrokes}</svg>`;
}

/** One HTML file for the whole notebook, in reading order. */
export async function buildNotebookHtml(
  input: NotebookExportInput,
): Promise<{ filename: string; html: string }> {
  const sections = [...input.sections]
    .filter((s) => s.notebookId === input.notebook.id)
    .sort((a, b) => a.order - b.order);

  const parts: string[] = [];
  for (const section of sections) {
    const pages = input.pages
      .filter((p) => p.sectionId === section.id)
      .sort((a, b) => a.order - b.order);
    if (pages.length === 0) continue;

    parts.push(
      `<section class="export-section"><h2 style="border-color:${section.color}">${escapeHtml(
        section.name,
      )}</h2>`,
    );

    for (const page of pages) {
      const pageBlocks = input.blocks
        .filter((b) => b.pageId === page.id)
        .sort((a, b) => a.y - b.y || a.x - b.x);
      parts.push(`<article class="export-page" id="page/${page.id}"><h3>${escapeHtml(page.title)}</h3>`);
      for (const block of pageBlocks) {
        parts.push(await renderBlockHtml(block));
      }
      if (page.overlayStrokes?.length) {
        parts.push(renderOverlayInkHtml(page.overlayStrokes));
      }
      parts.push('</article>');
    }
    parts.push('</section>');
  }

  const body = parts.length > 0 ? parts.join('\n') : '<p>（没有内容）</p>';
  const safeTitle = (input.notebook.name || '笔记本').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  const prefs = getUiPreferences();
  const exportFontFamily = prefs.defaultFontFamily
    ? `${prefs.defaultFontFamily}, "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif`
    : '"Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';
  const exportFontSize = prefs.defaultFontSize || 15;

  return {
    filename: `${safeTitle}-${exportStamp()}.html`,
    html: `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${escapeHtml(input.notebook.name)}</title>
<style>
  body { margin: 0 auto; padding: 40px 32px 80px; max-width: 820px;
         font-family: ${exportFontFamily};
         color: #1b1b1b; line-height: 1.7; font-size: ${exportFontSize}px; }
  h1 { font-size: 1.75em; font-weight: 700; line-height: 1.32; margin: 18px 0 12px; }
  h2 { font-size: 1.45em; font-weight: 680; line-height: 1.36; margin: 28px 0 12px; padding-bottom: 6px;
       border-bottom: 2px solid #0078d4; }
  h3 { font-size: 1.25em; font-weight: 650; line-height: 1.4; margin: 20px 0 10px; }
  h4 { font-size: 1.13em; font-weight: 640; line-height: 1.42; margin: 14px 0 8px; }
  h5 { font-size: 1.06em; font-weight: 630; line-height: 1.45; margin: 10px 0 6px; }
  h6 { font-size: 1em; font-weight: 650; line-height: 1.45; margin: 10px 0 6px; color: #555; }
  .export-page { margin-bottom: 36px; }
  p { margin: 0 0 10px; }
  ul, ol { padding-left: 24px; margin: 0 0 10px; }
  blockquote { margin: 0 0 12px; padding: 4px 0 4px 14px;
               border-left: 3px solid #0078d4; color: #555; font-style: italic; }
  img { max-width: 100%; height: auto; }
  .export-figure { margin: 12px 0; }
  .export-caption { font-size: 12px; color: #777; margin-top: 4px; }
  .export-table { border-collapse: collapse; margin: 12px 0; width: 100%; font-size: 14px; }
  .export-table th, .export-table td { border: 1px solid #ccc; padding: 7px 10px;
                                       vertical-align: top; text-align: left; }
  .todo { display: inline-block; position: relative; width: 14px; height: 14px;
          margin-right: 6px; border: 1.5px solid #999; border-radius: 4px;
          vertical-align: -2px; }
  .todo[data-checked="true"] { background: #0078d4; border-color: #0078d4; }
  .todo[data-checked="true"]::after { content: ""; position: absolute; left: 3.5px; top: 0.5px;
          width: 4px; height: 7.5px; border: solid #fff; border-width: 0 1.8px 1.8px 0;
          transform: rotate(42deg); }
  table.inline-table { border-collapse: collapse; margin: 10px 0; width: 100%;
          max-width: 100%; table-layout: fixed; font-size: 14px; }
  table.inline-table td, table.inline-table th { border: 1px solid #ccc; padding: 6px 9px;
          vertical-align: top; text-align: left; }
  table.inline-table.has-header tr:first-child :is(td, th) { font-weight: 600; }
  ${buildExportTableStyleCss()}
  :is(p, div, h1, h2, h3, h4, h5, h6, blockquote):has(> .todo) {
          padding-left: 22px; text-indent: -22px; }
  .semantic-tag { display: inline-flex; align-items: center; gap: 3px; padding: 1px 8px; margin-right: 6px;
          border-radius: 999px; font-size: 11.5px; font-weight: 600; line-height: 1.5; vertical-align: 1px; }
  .semantic-tag[data-semantic-tag="important"] { background: #fef3c7; color: #b45309; border: 1px solid #fcd34d; }
  .semantic-tag[data-semantic-tag="issue"] { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }
  .semantic-tag[data-semantic-tag="definition"] { background: #dbeafe; color: #1d4ed8; border: 1px solid #93c5fd; }
  code, pre { background: #f6f8fa; border-radius: 4px; padding: 1px 4px;
          font-family: ui-monospace, 'Cascadia Code', Consolas, monospace; font-size: 13px; }
  pre.code-block {
          position: relative; margin: 12px 0 10px; padding: 13px 16px; border-radius: 10px;
          background: #f6f8fa; border: 1px solid #e3e7ed; color: #24292f;
          line-height: 1.65; overflow: visible; tab-size: 2; }
  pre.code-block[data-line-numbers="true"] { padding-left: 0; }
  pre.code-block .export-code-lang {
          position: absolute; top: -8px; right: 14px; padding: 0 6px; border-radius: 4px;
          background: linear-gradient(to bottom, #ffffff 52%, #f6f8fa 52%);
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
          font-size: 11px; font-weight: 500; color: #7c8594; letter-spacing: 0.01em; line-height: 14px; }
  pre.code-block code { background: transparent; padding: 0; border-radius: 0; display: block; white-space: pre-wrap; overflow-wrap: anywhere; }
  .export-code-grid { display: grid; grid-template-columns: 42px minmax(0, 1fr); }
  .export-code-ln { text-align: right; padding-right: 11px; color: #9aa3b2; border-right: 1px solid rgba(31,35,40,0.08);
          font-size: 12px; user-select: none; font-variant-numeric: tabular-nums; }
  .export-code-lc { padding-left: 14px; white-space: pre-wrap; overflow-wrap: anywhere; min-height: 1.65em; }
  .tk-comment { color: #6e7781; font-style: italic; }
  .tk-keyword { color: #cf222e; font-weight: 500; }
  .tk-string { color: #0a6847; }
  .tk-number { color: #0550ae; }
  .tk-function { color: #6e40c9; }
  .tk-type { color: #953800; }
  .tk-tag { color: #116329; }
  .tk-attr { color: #0550ae; }
  .tk-operator { color: #57606a; }
  .tk-variable { color: #b45309; }
  .tk-meta { color: #7c3aed; }
  .callout-box { margin: 8px 0; padding: 10px 14px; border: 1px solid #e0e0e0; border-left: 4px solid #0078d4; border-radius: 6px; background: #f8fbff; }
  .callout-box[data-callout="tip"] { border-left-color: #107c10; background: #f4faf4; }
  .callout-box[data-callout="warn"] { border-left-color: #d97706; background: #fffaf0; }
  .callout-box[data-callout="important"] { border-left-color: #8764b8; background: #f9f6fd; }
  .callout-head { display: flex; align-items: center; gap: 7px; font-weight: 600; margin-bottom: 4px; }
  .callout-head::before { content: ''; flex: none; width: 15px; height: 15px; background-color: #0078d4; -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cpath d='M12 16v-4'/%3E%3Cpath d='M12 8h.01'/%3E%3C/svg%3E") center/contain no-repeat; mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cpath d='M12 16v-4'/%3E%3Cpath d='M12 8h.01'/%3E%3C/svg%3E") center/contain no-repeat; }
  .callout-box[data-callout="tip"] .callout-head::before { background-color: #107c10; -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cpath d='m9 12 2 2 4-4'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='10'/%3E%3Cpath d='m9 12 2 2 4-4'/%3E%3C/svg%3E"); }
  .callout-box[data-callout="warn"] .callout-head::before { background-color: #d97706; -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'/%3E%3Cpath d='M12 9v4'/%3E%3Cpath d='M12 17h.01'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z'/%3E%3Cpath d='M12 9v4'/%3E%3Cpath d='M12 17h.01'/%3E%3C/svg%3E"); }
  .callout-box[data-callout="important"] .callout-head::before { background-color: #8764b8; -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z'/%3E%3C/svg%3E"); mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z'/%3E%3C/svg%3E"); }
  .toggle-box { margin: 8px 0; padding: 8px 12px; border: 1px solid #e0e0e0; border-radius: 6px; }
  .toggle-summary { font-weight: 600; }
  .toggle-content { margin-top: 6px; padding-left: 16px; border-left: 2px solid #e0e0e0; }
  .toggle-box[data-collapsed="true"] > .toggle-content { display: none; }
  a { color: #0078d4; }
  kbd { border: 1px solid #ccc; border-radius: 4px; padding: 0 4px; font-size: 12px; }
  @page { margin: 18mm; }
</style>
</head>
<body>
<h1>${escapeHtml(input.notebook.name)}</h1>
${body}
</body>
</html>`,
  };
}
