import type { Block, OcrTextBox } from '../../types';
import { parseOcrBoxes, serializeOcrBoxes } from '../ocr/imageOcr';

const IMG_TAG_RE = /<img\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const ASSET_ID_RE = /\bdata-asset-id="([^"]+)"/i;

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, ' ');
}

function decodeAttr(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function readAttr(attrs: string, name: string): string {
  const re = new RegExp(`\\b${name}="([^"]*)"`, 'i');
  const m = attrs.match(re);
  return m && m[1] ? decodeAttr(m[1]) : '';
}

function setOrRemoveAttr(attrs: string, name: string, value: string | null): string {
  const re = new RegExp(`\\s*\\b${name}="[^"]*"`, 'gi');
  const stripped = attrs.replace(re, '');
  if (value === null) return stripped;
  return `${stripped} ${name}="${escapeAttr(value)}"`;
}

/** Updates specified attributes on matching `<img data-asset-id="...">` tags inside an HTML fragment. */
export function updateInlineImgAttrsInHtml(
  html: string,
  assetId: string,
  updates: Record<string, string | null>,
): string {
  if (!html || !html.includes(assetId)) return html;
  IMG_TAG_RE.lastIndex = 0;
  return html.replace(IMG_TAG_RE, (full, attrs: string) => {
    const idMatch = ASSET_ID_RE.exec(attrs);
    if (!idMatch || idMatch[1] !== assetId) return full;
    let nextAttrs = attrs;
    for (const [key, val] of Object.entries(updates)) {
      nextAttrs = setOrRemoveAttr(nextAttrs, key, val);
    }
    return `<img${nextAttrs}>`;
  });
}

/** Returns a partial Block patch updating an image's caption across image, text, and table blocks. */
export function updateImageCaptionInBlock(
  block: Block,
  assetId: string,
  nextCaption: string,
): Partial<Block> | null {
  const cleaned = nextCaption.trim();
  if (block.type === 'image' && block.image && block.image.assetId === assetId) {
    if ((block.image.caption ?? '') === cleaned) return null;
    return { image: { ...block.image, caption: cleaned } };
  }
  const updates: Record<string, string | null> = cleaned
    ? { 'data-caption': cleaned, alt: cleaned, title: cleaned }
    : { 'data-caption': null, title: null };

  if (block.type === 'text' && block.html && block.html.includes(assetId)) {
    const nextHtml = updateInlineImgAttrsInHtml(block.html, assetId, updates);
    return nextHtml !== block.html ? { html: nextHtml } : null;
  }
  if (block.type === 'table' && block.table) {
    let changed = false;
    const nextRows = block.table.rows.map((row) =>
      row.map((cell) => {
        if (!cell || !cell.includes(assetId)) return cell;
        const nextCell = updateInlineImgAttrsInHtml(cell, assetId, updates);
        if (nextCell !== cell) changed = true;
        return nextCell;
      }),
    );
    return changed ? { table: { ...block.table, rows: nextRows } } : null;
  }
  return null;
}

/** Returns a partial Block patch updating an image's OCR text and bounding boxes across image, text, and table blocks. */
export function updateImageOcrInBlock(
  block: Block,
  assetId: string,
  ocrText: string,
  ocrBoxes?: OcrTextBox[],
): Partial<Block> | null {
  const cleaned = ocrText.trim();
  if (block.type === 'image' && block.image && block.image.assetId === assetId) {
    return {
      image: {
        ...block.image,
        ocrText: cleaned,
        ocrBoxes: ocrBoxes && ocrBoxes.length > 0 ? ocrBoxes : block.image.ocrBoxes,
      },
    };
  }
  const boxesJson = ocrBoxes && ocrBoxes.length > 0 ? serializeOcrBoxes(ocrBoxes) : null;
  const updates: Record<string, string | null> = {
    'data-ocr-text': cleaned,
    ...(boxesJson ? { 'data-ocr-boxes': boxesJson } : {}),
  };
  if (block.type === 'text' && block.html && block.html.includes(assetId)) {
    const nextHtml = updateInlineImgAttrsInHtml(block.html, assetId, updates);
    return nextHtml !== block.html ? { html: nextHtml } : null;
  }
  if (block.type === 'table' && block.table) {
    let changed = false;
    const nextRows = block.table.rows.map((row) =>
      row.map((cell) => {
        if (!cell || !cell.includes(assetId)) return cell;
        const nextCell = updateInlineImgAttrsInHtml(cell, assetId, updates);
        if (nextCell !== cell) changed = true;
        return nextCell;
      }),
    );
    return changed ? { table: { ...block.table, rows: nextRows } } : null;
  }
  return null;
}

export interface ResolvedImageMeta {
  block: Block;
  assetId: string;
  caption: string;
  ocrText: string;
  ocrBoxes?: OcrTextBox[];
  crop?: { x: number; y: number; w: number; h: number };
}

/** Finds image metadata (caption, OCR text, OCR boxes) for any assetId across image, text, and table blocks. */
export function findImageMetaByAssetId(blocks: Block[], assetId: string): ResolvedImageMeta | null {
  if (!assetId) return null;
  for (const block of blocks) {
    if (block.type === 'image' && block.image?.assetId === assetId) {
      return {
        block,
        assetId,
        caption: block.image.caption ?? '',
        ocrText: block.image.ocrText ?? '',
        ocrBoxes: block.image.ocrBoxes,
        crop: block.image.crop,
      };
    }
    if (block.type === 'text' && block.html && block.html.includes(assetId)) {
      IMG_TAG_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = IMG_TAG_RE.exec(block.html))) {
        const attrs = m[1];
        const idMatch = ASSET_ID_RE.exec(attrs);
        if (idMatch?.[1] === assetId) {
          const boxes = parseOcrBoxes(readAttr(attrs, 'data-ocr-boxes'));
          return {
            block,
            assetId,
            caption: readAttr(attrs, 'data-caption'),
            ocrText: readAttr(attrs, 'data-ocr-text'),
            ocrBoxes: boxes.length > 0 ? boxes : undefined,
          };
        }
      }
    }
    if (block.type === 'table' && block.table) {
      for (const row of block.table.rows) {
        for (const cell of row) {
          if (!cell || !cell.includes(assetId)) continue;
          IMG_TAG_RE.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = IMG_TAG_RE.exec(cell))) {
            const attrs = m[1];
            const idMatch = ASSET_ID_RE.exec(attrs);
            if (idMatch?.[1] === assetId) {
              const boxes = parseOcrBoxes(readAttr(attrs, 'data-ocr-boxes'));
              return {
                block,
                assetId,
                caption: readAttr(attrs, 'data-caption'),
                ocrText: readAttr(attrs, 'data-ocr-text'),
                ocrBoxes: boxes.length > 0 ? boxes : undefined,
              };
            }
          }
        }
      }
    }
  }
  return null;
}
