import { isTauriRuntime, tauriInvoke } from '../../platform.ts';
import type { OcrTextBox, OcrWordBox } from '../../types.ts';
import { loadAiApiKey, loadAiConfig } from '../ai/config.ts';
import { loadOcrConfig, type OcrEnginePreference } from './ocrConfig.ts';

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface ImageOcrResult {
  text: string;
  engine: 'windows-winrt-ocr' | 'rapidocr-offline' | 'ai-vision';
  language?: string;
  boxes?: OcrTextBox[];
}

export interface RapidOcrStatus {
  installed: boolean;
  dir: string;
  exePath: string | null;
  sizeBytes: number;
  versionHint: string;
}

export interface OcrHighlightRect {
  /** Normalized 0..1 coordinates in the rendered (post-crop) image viewport. */
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  /** Normalized full text of the OCR line containing this hit, for context snippets. */
  lineText?: string;
  /** Start offset of this hit within `lineText`. */
  matchIndex?: number;
  /** Character length of this hit within `lineText`. */
  matchLength?: number;
}

/**
 * Normalizes OCR output by collapsing CJK inter-character spaces produced by
 * WinRT OCR (e.g. "星 月 笔 记" -> "星月笔记") while preserving Latin word spacing.
 */
export function normalizeOcrText(raw: string): string {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(/([\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])[ \t]+(?=[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef])/g, '$1')
        .replace(/[ \t]{2,}/g, ' ')
        .trim(),
    );
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

function charVisualWeight(ch: string): number {
  if (!ch) return 0;
  if (CJK_CHAR_RE.test(ch)) return 1.0;
  if (/\s/.test(ch)) return 0.35;
  return 0.55;
}

function weightedSliceFraction(text: string, start: number, end: number): { startFrac: number; widthFrac: number } {
  let total = 0;
  let before = 0;
  let span = 0;
  for (let i = 0; i < text.length; i++) {
    const wt = charVisualWeight(text[i]);
    total += wt;
    if (i < start) before += wt;
    else if (i < end) span += wt;
  }
  if (total <= 0) return { startFrac: 0, widthFrac: 1 };
  return { startFrac: before / total, widthFrac: span / total };
}

function normalizeWords(rawWords?: OcrWordBox[]): OcrWordBox[] | undefined {
  if (!Array.isArray(rawWords) || rawWords.length === 0) return undefined;
  const cleaned: OcrWordBox[] = [];
  for (const wb of rawWords) {
    const text = (wb.text ?? '').trim();
    if (!text) continue;
    const x = Math.max(0, Math.min(1, Number(wb.x) || 0));
    const y = Math.max(0, Math.min(1, Number(wb.y) || 0));
    const w = Math.max(0, Math.min(1 - x, Number(wb.w) || 0));
    const h = Math.max(0, Math.min(1 - y, Number(wb.h) || 0));
    if (w > 0 && h > 0) cleaned.push({ text, x, y, w, h });
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeBoxes(rawBoxes?: OcrTextBox[]): OcrTextBox[] | undefined {
  if (!Array.isArray(rawBoxes) || rawBoxes.length === 0) return undefined;
  const cleaned: OcrTextBox[] = [];
  for (const b of rawBoxes) {
    const text = normalizeOcrText(b.text ?? '');
    if (!text) continue;
    const x = Math.max(0, Math.min(1, Number(b.x) || 0));
    const y = Math.max(0, Math.min(1, Number(b.y) || 0));
    const w = Math.max(0, Math.min(1 - x, Number(b.w) || 0));
    const h = Math.max(0, Math.min(1 - y, Number(b.h) || 0));
    if (w > 0 && h > 0) {
      const words = normalizeWords(b.words);
      cleaned.push(words ? { text, x, y, w, h, words } : { text, x, y, w, h });
    }
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** Transforms normalized [0..1] OCR line and word boxes for a 90° clockwise image rotation. */
export function rotateOcrBoxes90Cw(boxes: OcrTextBox[]): OcrTextBox[] {
  const rotateRect = <T extends { x: number; y: number; w: number; h: number }>(r: T) => {
    const nx = r4(Math.max(0, Math.min(1, 1 - (r.y + r.h))));
    const ny = r4(Math.max(0, Math.min(1, r.x)));
    const nw = r4(Math.max(0, Math.min(1 - nx, r.h)));
    const nh = r4(Math.max(0, Math.min(1 - ny, r.w)));
    return { x: nx, y: ny, w: nw, h: nh };
  };
  return boxes.map((b) => {
    const rect = rotateRect(b);
    const words = b.words?.map((wb) => ({ text: wb.text, ...rotateRect(wb) }));
    return words && words.length > 0
      ? { text: b.text, ...rect, words }
      : { text: b.text, ...rect };
  });
}

/** Compactly serializes OCR boxes (including optional native word boxes) for inline `<img>` attributes. */
export function serializeOcrBoxes(boxes?: OcrTextBox[]): string {
  if (!boxes || boxes.length === 0) return '';
  // Cap to 200 lines to keep inline HTML lean
  const compact = boxes.slice(0, 200).map((b) => {
    const base: unknown[] = [b.text, r4(b.x), r4(b.y), r4(b.w), r4(b.h)];
    if (b.words && b.words.length > 0) {
      base.push(b.words.slice(0, 120).map((wb) => [wb.text, r4(wb.x), r4(wb.y), r4(wb.w), r4(wb.h)]));
    }
    return base;
  });
  return JSON.stringify(compact);
}

/** Parses serialized OCR boxes from inline `<img>` attributes. */
export function parseOcrBoxes(raw: string | null | undefined): OcrTextBox[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: OcrTextBox[] = [];
    for (const item of parsed) {
      if (Array.isArray(item) && item.length >= 5 && typeof item[0] === 'string') {
        const entry: OcrTextBox = {
          text: item[0],
          x: Number(item[1]) || 0,
          y: Number(item[2]) || 0,
          w: Number(item[3]) || 0,
          h: Number(item[4]) || 0,
        };
        if (Array.isArray(item[5])) {
          const words: OcrWordBox[] = [];
          for (const wi of item[5]) {
            if (Array.isArray(wi) && wi.length >= 5 && typeof wi[0] === 'string') {
              words.push({
                text: wi[0],
                x: Number(wi[1]) || 0,
                y: Number(wi[2]) || 0,
                w: Number(wi[3]) || 0,
                h: Number(wi[4]) || 0,
              });
            }
          }
          if (words.length > 0) entry.words = words;
        }
        out.push(entry);
      }
    }
    return out;
  } catch {
    return [];
  }
}

interface WordSpan {
  word: OcrWordBox;
  start: number;
  end: number;
}

function buildJoinedWordLine(words: OcrWordBox[]): { joined: string; spans: WordSpan[] } {
  let joined = '';
  const spans: WordSpan[] = [];
  for (const word of words) {
    const token = word.text.trim();
    if (!token) continue;
    if (joined.length > 0) {
      const prevCh = joined[joined.length - 1];
      const nextCh = token[0];
      if (!CJK_CHAR_RE.test(prevCh) || !CJK_CHAR_RE.test(nextCh)) {
        joined += ' ';
      }
    }
    const start = joined.length;
    joined += token;
    spans.push({ word, start, end: joined.length });
  }
  return { joined, spans };
}

function rectFromWordSpans(
  spans: WordSpan[],
  matchStart: number,
  matchEnd: number,
  matchedText: string,
  lineText?: string,
): OcrHighlightRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const sp of spans) {
    if (sp.end <= matchStart || sp.start >= matchEnd) continue;
    const localStart = Math.max(0, matchStart - sp.start);
    const localEnd = Math.min(sp.end - sp.start, matchEnd - sp.start);
    const wLen = sp.end - sp.start;
    let sx = sp.word.x;
    let sw = sp.word.w;
    if (localStart > 0 || localEnd < wLen) {
      const { startFrac, widthFrac } = weightedSliceFraction(sp.word.text.trim(), localStart, localEnd);
      sx = sp.word.x + startFrac * sp.word.w;
      sw = Math.max(0.008, widthFrac * sp.word.w);
    }
    minX = Math.min(minX, sx);
    minY = Math.min(minY, sp.word.y);
    maxX = Math.max(maxX, sx + sw);
    maxY = Math.max(maxY, sp.word.y + sp.word.h);
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
  const x = Math.max(0, Math.min(1, minX));
  const y = Math.max(0, Math.min(1, minY));
  return {
    x,
    y,
    w: Math.min(1 - x, Math.max(0.01, maxX - minX)),
    h: Math.min(1 - y, Math.max(0.01, maxY - minY)),
    text: matchedText,
    ...(lineText !== undefined
      ? {
          lineText,
          matchIndex: matchStart,
          matchLength: Math.max(1, matchEnd - matchStart),
        }
      : {}),
  };
}

function sortHitsReadingOrder(list: OcrHighlightRect[]): OcrHighlightRect[] {
  return list.sort((a, b) => {
    const tol = Math.max(0.008, Math.min(a.h, b.h) * 0.45);
    if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
    return a.x - b.x;
  });
}

/**
 * Matches a search query against OCR boxes and computes pixel-exact word-level (when native word
 * boxes are present) or CJK/Latin weighted sub-line highlight rectangles, automatically projecting
 * through any active image crop region.
 */
export function matchOcrBoxes(
  boxes: OcrTextBox[] | undefined,
  query: string,
  crop?: { x: number; y: number; w: number; h: number } | null,
): OcrHighlightRect[] {
  if (!boxes || boxes.length === 0) return [];
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const rawHits: OcrHighlightRect[] = [];
  for (const box of boxes) {
    if (box.words && box.words.length > 0) {
      const { joined, spans } = buildJoinedWordLine(box.words);
      const lower = joined.toLowerCase();
      let from = 0;
      let foundDirect = false;
      while (from < lower.length) {
        const idx = lower.indexOf(q, from);
        if (idx < 0) break;
        foundDirect = true;
        const rect = rectFromWordSpans(spans, idx, idx + q.length, joined.slice(idx, idx + q.length), joined);
        if (rect) rawHits.push(rect);
        from = idx + q.length;
      }
      if (!foundDirect && !/\s/.test(q)) {
        let compact = '';
        const origIdx: number[] = [];
        for (let i = 0; i < lower.length; i++) {
          if (/\s/.test(lower[i])) continue;
          compact += lower[i];
          origIdx.push(i);
        }
        let cFrom = 0;
        while (cFrom < compact.length) {
          const cIdx = compact.indexOf(q, cFrom);
          if (cIdx < 0) break;
          foundDirect = true;
          const origStart = origIdx[cIdx];
          const origEnd = origIdx[cIdx + q.length - 1] + 1;
          const rect = rectFromWordSpans(spans, origStart, origEnd, joined.slice(origStart, origEnd), joined);
          if (rect) rawHits.push(rect);
          cFrom = cIdx + q.length;
        }
      }
      if (!foundDirect && terms.length > 1) {
        for (const term of terms) {
          const idx = lower.indexOf(term);
          if (idx < 0) continue;
          const rect = rectFromWordSpans(spans, idx, idx + term.length, joined.slice(idx, idx + term.length), joined);
          if (rect) rawHits.push(rect);
        }
      }
      continue;
    }

    const lineLower = box.text.toLowerCase();
    let from = 0;
    let foundDirect = false;
    while (from < lineLower.length) {
      const idx = lineLower.indexOf(q, from);
      if (idx < 0) break;
      foundDirect = true;
      const { startFrac, widthFrac } = weightedSliceFraction(box.text, idx, idx + q.length);
      const rx = box.x + startFrac * box.w;
      const rw = Math.max(0.015, widthFrac * box.w);
      rawHits.push({
        x: Math.max(0, Math.min(1, rx)),
        y: box.y,
        w: Math.min(1 - Math.max(0, rx), rw),
        h: box.h,
        text: box.text.slice(idx, idx + q.length),
        lineText: box.text,
        matchIndex: idx,
        matchLength: q.length,
      });
      from = idx + q.length;
    }

    if (!foundDirect && terms.length > 1) {
      for (const term of terms) {
        const idx = lineLower.indexOf(term);
        if (idx < 0) continue;
        const { startFrac, widthFrac } = weightedSliceFraction(box.text, idx, idx + term.length);
        const rx = box.x + startFrac * box.w;
        const rw = Math.max(0.015, widthFrac * box.w);
        rawHits.push({
          x: Math.max(0, Math.min(1, rx)),
          y: box.y,
          w: Math.min(1 - Math.max(0, rx), rw),
          h: box.h,
          text: box.text.slice(idx, idx + term.length),
          lineText: box.text,
          matchIndex: idx,
          matchLength: term.length,
        });
      }
    }
  }

  if (!crop || crop.w <= 0 || crop.h <= 0) {
    return sortHitsReadingOrder(rawHits);
  }

  // Project normalized source coordinates into the cropped viewport and clip outside rects
  const croppedHits: OcrHighlightRect[] = [];
  for (const r of rawHits) {
    const x0 = Math.max(r.x, crop.x);
    const y0 = Math.max(r.y, crop.y);
    const x1 = Math.min(r.x + r.w, crop.x + crop.w);
    const y1 = Math.min(r.y + r.h, crop.y + crop.h);
    if (x1 <= x0 || y1 <= y0) continue;
    croppedHits.push({
      x: (x0 - crop.x) / crop.w,
      y: (y0 - crop.y) / crop.h,
      w: (x1 - x0) / crop.w,
      h: (y1 - y0) / crop.h,
      text: r.text,
      lineText: r.lineText,
      matchIndex: r.matchIndex,
      matchLength: r.matchLength,
    });
  }
  return sortHitsReadingOrder(croppedHits);
}

/** Converts multi-line OCR text into safe HTML paragraphs for insertion as a text block. */
export function ocrTextToHtml(text: string): string {
  const clean = text.trim();
  if (!clean) return '<p><br></p>';
  return clean
    .split('\n')
    .map((line) => (line.trim() ? `<p>${escapeHtmlText(line)}</p>` : '<p><br></p>'))
    .join('');
}

export function ocrEngineDisplayName(engine: ImageOcrResult['engine']): string {
  if (engine === 'rapidocr-offline') return 'RapidOCR 高精度离线包';
  if (engine === 'windows-winrt-ocr') return 'Windows 系统离线识别';
  return '视觉 AI 模型识别';
}

export async function getRapidOcrStatus(): Promise<RapidOcrStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await tauriInvoke<RapidOcrStatus>('ocr_get_rapidocr_status');
  } catch {
    return null;
  }
}

export async function installRapidOcrFromDir(sourceDir: string): Promise<RapidOcrStatus> {
  return tauriInvoke<RapidOcrStatus>('ocr_install_rapidocr_from_dir', { sourceDir });
}

export async function removeRapidOcr(): Promise<RapidOcrStatus> {
  return tauriInvoke<RapidOcrStatus>('ocr_remove_rapidocr');
}

export async function openRapidOcrDir(): Promise<string> {
  return tauriInvoke<string>('ocr_open_rapidocr_dir');
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function runAiVisionOcr(blob: Blob, mime: string): Promise<ImageOcrResult> {
  const config = loadAiConfig();
  const baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
  const model = config.model.trim();
  if (!baseUrl || !model) {
    throw new Error('未配置可用的视觉 AI 模型（可在设置 → AI 助手中配置）。');
  }
  const apiKey = await loadAiApiKey();
  if (config.kind !== 'local' && !apiKey.trim()) {
    throw new Error('请先在 AI 助手设置中配置 API Key。');
  }
  const b64 = await blobToBase64(blob);
  const dataUrl = `data:${mime || 'image/png'};base64,${b64}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '请准确提取这张图片中的所有文字内容，按原始排版分行输出纯文本，不要添加任何解释、前缀或 Markdown 代码块。如果图片中没有文字，请直接返回空字符串。',
            },
            {
              type: 'image_url',
              image_url: { url: dataUrl },
            },
          ],
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`视觉模型 OCR 请求失败（HTTP ${response.status}），请确认当前模型支持图片识别`);
  }
  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  const rawText = typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => part.text ?? '').join('\n')
      : '';
  return {
    text: normalizeOcrText(rawText),
    engine: 'ai-vision',
  };
}

/**
 * Recognizes text (and normalized word/line bounding boxes when supported) from an image Blob.
 * Honors the user's OCR engine preference in Settings (`auto` / `winrt` / `rapidocr` / `ai-vision`).
 */
export async function recognizeImageBlob(
  blob: Blob,
  options: { lang?: string; allowAiFallback?: boolean; engineOverride?: OcrEnginePreference } = {},
): Promise<ImageOcrResult> {
  const mime = blob.type || 'image/png';
  const prefs = loadOcrConfig();
  const preferredEngine = options.engineOverride ?? prefs.engine;
  const canFallbackAi = options.allowAiFallback === false
    ? false
    : (options.allowAiFallback ?? prefs.allowAiFallback);

  if (preferredEngine === 'ai-vision') {
    if (!canFallbackAi && options.allowAiFallback === false) {
      throw new Error('后台自动识别仅使用离线引擎');
    }
    return runAiVisionOcr(blob, mime);
  }

  if (isTauriRuntime()) {
    try {
      const base64Data = await blobToBase64(blob);
      const nativeRes = await tauriInvoke<{
        text: string;
        language?: string;
        engine?: string;
        boxes?: OcrTextBox[];
      }>('ocr_image_base64', {
        base64Data,
        mime,
        lang: options.lang ?? 'zh-Hans-CN',
        engine: preferredEngine,
      });
      const resolvedEngine: ImageOcrResult['engine'] =
        nativeRes.engine === 'rapidocr-offline' ? 'rapidocr-offline' : 'windows-winrt-ocr';
      return {
        text: normalizeOcrText(nativeRes.text ?? ''),
        engine: resolvedEngine,
        language: nativeRes.language,
        boxes: normalizeBoxes(nativeRes.boxes),
      };
    } catch (nativeErr) {
      const cfg = loadAiConfig();
      const hasAi = Boolean(cfg.baseUrl.trim() && cfg.model.trim());
      if (!canFallbackAi || !hasAi) {
        throw nativeErr instanceof Error ? nativeErr : new Error(String(nativeErr));
      }
      return runAiVisionOcr(blob, mime);
    }
  }
  if (canFallbackAi) {
    return runAiVisionOcr(blob, mime);
  }
  throw new Error('本地离线 OCR 仅在 Windows 桌面客户端可用；浏览器/移动端需先在 AI 助手中配置支持视觉的模型。');
}
