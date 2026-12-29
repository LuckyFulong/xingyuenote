import type { Block } from './types';
import { htmlToText } from './editor';

/** Plain text of a block, used for previews and the search index. */
export function blockToText(block: Block): string {
  if (block.type === 'image') {
    const caption = block.image?.caption ?? '';
    const ocrText = block.image?.ocrText ?? '';
    return `${caption} ${ocrText}`.replace(/\s+/g, ' ').trim();
  }
  if (block.type === 'attachment') {
    const name = block.attachment?.name ?? '';
    const extracted = block.attachment?.extractedText ?? '';
    const audioNote = block.attachment?.audio?.note ?? '';
    const markerLabels = (block.attachment?.audio?.markers ?? []).map((m) => m.label).join(' ');
    return `${name} ${audioNote} ${markerLabels} ${extracted}`.replace(/\s+/g, ' ').trim();
  }
  if (block.type === 'ink') {
    return '手写墨迹 涂鸦标注';
  }
  if (block.type === 'table' && block.table) {
    return block.table.rows
      .map((row) => row.map((cell) => `${htmlToText(cell)} ${extractInlineImageCaptionText(cell)} ${extractInlineImageOcrText(cell)} ${extractInlineAttachmentNames(cell)}`).join(' '))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const baseText = htmlToText(block.html);
  const inlineCaption = extractInlineImageCaptionText(block.html);
  const inlineOcr = extractInlineImageOcrText(block.html);
  const inlineAttNames = extractInlineAttachmentNames(block.html);
  return `${baseText} ${inlineCaption} ${inlineOcr} ${inlineAttNames}`.replace(/\s+/g, ' ').trim();
}

const INLINE_OCR_ATTR_RE = /\bdata-ocr-text="([^"]*)"/gi;
const INLINE_CAPTION_ATTR_RE = /\bdata-caption="([^"]*)"/gi;
const INLINE_ATT_NAME_RE = /\bdata-file-name="([^"]*)"/gi;

function decodeAttrEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

/** Extracts user remarks embedded in inline `<img data-caption="...">` attributes for full-text search. */
export function extractInlineImageCaptionText(html: string): string {
  if (!html || !html.includes('data-caption')) return '';
  const parts: string[] = [];
  INLINE_CAPTION_ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_CAPTION_ATTR_RE.exec(html))) {
    if (!match[1]) continue;
    const decoded = decodeAttrEntities(match[1]);
    if (decoded) parts.push(decoded);
  }
  return parts.join(' ');
}

/** Extracts OCR text embedded in inline `<img data-ocr-text="...">` attributes for full-text search. */
export function extractInlineImageOcrText(html: string): string {
  if (!html || !html.includes('data-ocr-text')) return '';
  const parts: string[] = [];
  INLINE_OCR_ATTR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_OCR_ATTR_RE.exec(html))) {
    if (!match[1]) continue;
    const decoded = decodeAttrEntities(match[1]);
    if (decoded) parts.push(decoded);
  }
  return parts.join(' ');
}

const INLINE_AUDIO_META_RE = /data-audio-meta="([^"]+)"/g;

/** Extracts filenames plus inline audio notes/markers from `<span class="inline-attachment">` for search. */
export function extractInlineAttachmentNames(html: string): string {
  if (!html || (!html.includes('data-file-name') && !html.includes('data-audio-meta'))) return '';
  const parts: string[] = [];
  if (html.includes('data-file-name')) {
    INLINE_ATT_NAME_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = INLINE_ATT_NAME_RE.exec(html))) {
      if (!match[1]) continue;
      const decoded = decodeAttrEntities(match[1]);
      if (decoded) parts.push(decoded);
    }
  }
  if (html.includes('data-audio-meta')) {
    INLINE_AUDIO_META_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = INLINE_AUDIO_META_RE.exec(html))) {
      if (!match[1]) continue;
      try {
        const parsed = JSON.parse(decodeAttrEntities(match[1])) as {
          note?: string;
          markers?: Array<{ label?: string }>;
        };
        if (parsed.note) parts.push(parsed.note);
        if (Array.isArray(parsed.markers)) {
          for (const m of parsed.markers) {
            if (m?.label) parts.push(m.label);
          }
        }
      } catch {
        // ignore malformed metadata
      }
    }
  }
  return parts.join(' ');
}

const blockCharacterCounts = new WeakMap<Block, number>();

/** Count visible body characters, including table cells and explicit captions. */
export function countNoteCharacters(blocks: readonly Block[]): number {
  let total = 0;
  for (const block of blocks) {
    let count = blockCharacterCounts.get(block);
    if (count === undefined) {
      const text = block.type === 'text' || block.type === 'table' || block.type === 'image' ? blockToText(block) : '';
      count = Array.from(text.replace(/[\s\p{Cf}]/gu, '')).length;
      blockCharacterCounts.set(block, count);
    }
    total += count;
  }
  return total;
}

const INLINE_ASSET_RE = /data-asset-id="([^"]+)"/g;

/** Asset ids of images embedded inside a block's rich text. */
export function extractInlineAssetIds(html: string): string[] {
  if (!html || !html.includes('data-asset-id')) return [];
  const ids: string[] = [];
  INLINE_ASSET_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_ASSET_RE.exec(html))) ids.push(match[1]);
  return ids;
}
