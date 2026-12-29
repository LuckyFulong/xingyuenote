import { convertOneNoteEquationsInHtml } from './onenoteMath.ts';
import { semanticTagHtml } from './semanticTags.ts';

export interface ParsedOneNoteImageRef {
  token: string;
  url: string;
  fallbackUrl?: string;
  mime?: string;
  alt: string;
  width?: number;
}

export interface OneNoteDownloadCandidate {
  url: string;
  withAuth: boolean;
}

export interface ParsedOneNoteAttachmentRef {
  token?: string;
  url: string;
  name: string;
  mime: string;
}

export interface ParsedOneNoteBlock {
  x: number;
  y: number;
  width: number;
  html: string;
  images: ParsedOneNoteImageRef[];
}

export interface ParsedOneNotePage {
  title?: string;
  blocks: ParsedOneNoteBlock[];
  attachments: ParsedOneNoteAttachmentRef[];
}

function parsePx(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = /^(-?\d+(?:\.\d+)?)\s*(px|pt|in)?$/i.exec(raw.trim());
  if (!m) return null;
  const num = Number.parseFloat(m[1]);
  const unit = (m[2] ?? 'px').toLowerCase();
  if (unit === 'pt') return num * (4 / 3);
  if (unit === 'in') return num * 96;
  return num;
}

function extractStyleProp(style: string, prop: string): string | undefined {
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');
  return re.exec(style)?.[1]?.trim();
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function readHtmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = re.exec(attrs);
  if (!match) return undefined;
  return match[1] ?? match[2] ?? match[3];
}

function normalizeFragmentHtml(
  rawInner: string,
  images: ParsedOneNoteImageRef[],
  attachments: ParsedOneNoteAttachmentRef[],
  imgCounter: { n: number },
): string {
  let html = rawInner;

  // Convert OneNote equations (including `<script type="math/mml">`, MathML conditional comments,
  // bare <math>, and Cambria Math spans) BEFORE stripping scripts/styles so math/mml scripts survive.
  html = convertOneNoteEquationsInHtml(html);

  // Strip remaining scripts & styles defensively
  html = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  // Extract OneNote `<object data="..." data-attachment="...">` attachment elements and keep an inline token at the original position
  html = html.replace(/<object\b([^>]*)>(?:[\s\S]*?<\/object>)?/gi, (_, attrs: string) => {
    const data = readHtmlAttr(attrs, 'data');
    const name = readHtmlAttr(attrs, 'data-attachment') ?? 'OneNote附件';
    const mime = readHtmlAttr(attrs, 'type') ?? 'application/octet-stream';
    if (data && /^https?:\/\//i.test(data)) {
      const token = `ONENOTEATTTOKEN${attachments.length}END`;
      attachments.push({ token, url: decodeBasicEntities(data), name: decodeBasicEntities(name), mime });
      return token;
    }
    return '';
  });

  // Replace OneNote Graph `<img src="...">` / `data-fullres-src` with placeholder tokens for authenticated binary download
  html = html.replace(/<img\b([^>]*)>/gi, (full, attrs: string) => {
    const src = readHtmlAttr(attrs, 'src');
    const fullResSrc = readHtmlAttr(attrs, 'data-fullres-src');
    const mime = readHtmlAttr(attrs, 'data-fullres-src-type') ?? readHtmlAttr(attrs, 'data-src-type');
    const decodedSrc = src ? decodeBasicEntities(src).trim() : '';
    const decodedFullRes = fullResSrc ? decodeBasicEntities(fullResSrc).trim() : '';
    const isSupportedUrl = (u: string) => /^(?:https?:\/\/|data:image\/)/i.test(u);
    const validFullRes = decodedFullRes && isSupportedUrl(decodedFullRes) ? decodedFullRes : '';
    const validSrc = decodedSrc && isSupportedUrl(decodedSrc) ? decodedSrc : '';
    const primary = validFullRes || validSrc;
    if (!primary) return full;
    const fallbackUrl = validFullRes && validSrc && validFullRes !== validSrc ? validSrc : undefined;
    const alt = readHtmlAttr(attrs, 'alt') ?? 'image';
    const rawW = readHtmlAttr(attrs, 'width') ?? extractStyleProp(readHtmlAttr(attrs, 'style') ?? '', 'width');
    const width = rawW ? Math.round(parsePx(rawW) ?? 0) || undefined : undefined;
    const token = `ONENOTEIMGTOKEN${imgCounter.n}END`;
    imgCounter.n += 1;
    images.push({
      token,
      url: primary,
      fallbackUrl,
      mime: mime ? decodeBasicEntities(mime).trim() : undefined,
      alt: decodeBasicEntities(alt),
      width: width && width > 0 ? width : undefined,
    });
    return token;
  });

  // Convert OneNote `data-tag` markers (to-do checkboxes + semantic tags)
  html = html.replace(
    /<(p|li|div)\b([^>]*\bdata-tag=(?:"([^"]+)"|'([^']+)')[^>]*)>/gi,
    (_, tag: string, attrs: string, dqVal: string | undefined, sqVal: string | undefined) => {
      const rawTagVal = dqVal ?? sqVal ?? '';
      const tokens = rawTagVal
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const markers: string[] = [];
      const seen = new Set<string>();
      const pushMarker = (key: string, markup: string) => {
        if (seen.has(key)) return;
        seen.add(key);
        markers.push(markup);
      };
      for (const tok of tokens) {
        if (tok === 'to-do:completed') {
          pushMarker('todo', '<span class="todo" data-checked="true" contenteditable="false"></span>\u00a0');
        } else if (tok === 'to-do') {
          pushMarker('todo', '<span class="todo" data-checked="false" contenteditable="false"></span>\u00a0');
        } else if (tok === 'important' || tok === 'critical' || tok === 'remember-for-later') {
          pushMarker('important', semanticTagHtml('important'));
        } else if (tok === 'question' || tok === 'issue' || tok === 'discuss-with-person-a' || tok === 'discuss-with-person-b') {
          pushMarker('issue', semanticTagHtml('issue'));
        } else if (tok === 'definition' || tok === 'idea' || tok === 'book-to-read') {
          pushMarker('definition', semanticTagHtml('definition'));
        }
      }
      if (markers.length === 0) {
        return `<${tag}${attrs}>`;
      }
      const cleanAttrs = attrs.replace(/\s*\bdata-tag=(?:"[^"]*"|'[^']*')/i, '');
      return `<${tag}${cleanAttrs}>${markers.join('')}`;
    },
  );

  // Convert `<br/>` consistency
  html = html.replace(/<br\s*\/?>/gi, '<br>');

  return html.trim();
}

export function isRetryableOneNoteHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export function isOneNotePasswordProtectedError(status: number, bodyText: string): boolean {
  return (status === 403 || status === 400) && /password|protected|10004|20117/i.test(bodyText);
}

export function isGraphProtectedUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    const lowerSearch = parsed.search.toLowerCase();
    if (
      lowerSearch.includes('publicauth=true')
      || parsed.searchParams.has('sig')
      || parsed.searchParams.has('auth')
    ) {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'graph.microsoft.com'
      || host.endsWith('.graph.microsoft.com')
      || host === 'www.onenote.com'
      || host === 'onenote.com'
    );
  } catch {
    return false;
  }
}

export function extractOneNoteResourceId(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.search.toLowerCase().includes('publicauth=true')) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    const isOneNoteHost =
      host === 'graph.microsoft.com'
      || host.endsWith('.graph.microsoft.com')
      || host === 'www.onenote.com'
      || host === 'onenote.com';
    if (!isOneNoteHost) return null;
    const match = /\/(?:onenote|notes)\/resources\/([^/?#]+)(?:\/(?:\$value|content))?(?:[?#]|$)/i.exec(
      parsed.pathname,
    );
    return match?.[1] || null;
  } catch {
    return null;
  }
}

export function buildOneNoteResourceDownloadCandidates(
  url: string,
  fallbackUrl?: string,
): OneNoteDownloadCandidate[] {
  const candidates: OneNoteDownloadCandidate[] = [];
  const seen = new Set<string>();
  const push = (candidateUrl: string | undefined, withAuth: boolean) => {
    if (!candidateUrl) return;
    const clean = candidateUrl.trim();
    if (!clean) return;
    const key = `${withAuth ? '1' : '0'}|${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ url: clean, withAuth });
  };

  const resourceId = extractOneNoteResourceId(url) ?? extractOneNoteResourceId(fallbackUrl);
  if (resourceId) {
    push(`https://graph.microsoft.com/v1.0/me/onenote/resources/${resourceId}/content`, true);
    push(`https://graph.microsoft.com/v1.0/me/onenote/resources/${resourceId}/$value`, true);
  }
  push(url, isGraphProtectedUrl(url));
  if (fallbackUrl && fallbackUrl !== url) {
    push(fallbackUrl, isGraphProtectedUrl(fallbackUrl));
  }
  return candidates;
}

/**
 * Parse HTML returned by Microsoft Graph `GET /me/onenote/pages/{id}/content`.
 * Extracts absolutely-positioned outline divs into freeform blocks, preserves
 * tables and to-do tags, and returns image/attachment download references.
 */
export function parseOneNoteGraphHtml(rawHtml: string): ParsedOneNotePage {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
  const title = titleMatch ? decodeBasicEntities(titleMatch[1]).trim() || undefined : undefined;

  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(rawHtml);
  const bodyHtml = bodyMatch ? bodyMatch[1] : rawHtml;

  const attachments: ParsedOneNoteAttachmentRef[] = [];
  const imgCounter = { n: 0 };

  // Match top-level `<div style="position:absolute;...">...</div>` using balanced depth scanning
  const rawBlocks: Array<{ left: number; top: number; width: number; inner: string }> = [];
  const divOpenRe = /<div\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  let scanFrom = 0;

  while (scanFrom < bodyHtml.length) {
    divOpenRe.lastIndex = scanFrom;
    m = divOpenRe.exec(bodyHtml);
    if (!m) break;
    const attrs = m[1];
    const style = decodeBasicEntities(readHtmlAttr(attrs, 'style') ?? '');
    const isAbsolute = /position\s*:\s*absolute/i.test(style);
    if (!isAbsolute) {
      scanFrom = m.index + m[0].length;
      continue;
    }

    // Find matching closing </div>
    let depth = 1;
    let cursor = m.index + m[0].length;
    const tagRe = /<\/?div\b[^>]*>/gi;
    tagRe.lastIndex = cursor;
    let innerEnd = bodyHtml.length;
    let closeEnd = bodyHtml.length;
    let t: RegExpExecArray | null;
    while ((t = tagRe.exec(bodyHtml))) {
      if (t[0].startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          innerEnd = t.index;
          closeEnd = t.index + t[0].length;
          break;
        }
      } else if (!t[0].endsWith('/>')) {
        depth += 1;
      }
    }

    const inner = bodyHtml.slice(cursor, innerEnd);
    const left = parsePx(extractStyleProp(style, 'left')) ?? 0;
    const top = parsePx(extractStyleProp(style, 'top')) ?? 0;
    const width = parsePx(extractStyleProp(style, 'width')) ?? 624;
    rawBlocks.push({ left, top, width, inner });
    scanFrom = closeEnd;
  }

  if (rawBlocks.length === 0) {
    const images: ParsedOneNoteImageRef[] = [];
    const html = normalizeFragmentHtml(bodyHtml, images, attachments, imgCounter);
    return {
      title,
      blocks: html ? [{ x: 48, y: 36, width: 680, html, images }] : [],
      attachments,
    };
  }

  const minLeft = Math.min(...rawBlocks.map((b) => b.left));
  const minTop = Math.min(...rawBlocks.map((b) => b.top));
  const offsetX = 48 - minLeft;
  const offsetY = 36 - minTop;

  const blocks: ParsedOneNoteBlock[] = [];
  for (const rb of rawBlocks) {
    const images: ParsedOneNoteImageRef[] = [];
    const html = normalizeFragmentHtml(rb.inner, images, attachments, imgCounter);
    if (!html && images.length === 0) continue;
    blocks.push({
      x: Math.max(48, Math.round(rb.left + offsetX)),
      y: Math.max(36, Math.round(rb.top + offsetY)),
      width: Math.max(320, Math.min(920, Math.round(rb.width))),
      html,
      images,
    });
  }

  return { title, blocks, attachments };
}
