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

function findHtmlTagClose(html: string, startAfterTagName: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = startAfterTagName; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function parseHtmlTagAttrs(attrs: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = 0;
  const len = attrs.length;
  while (i < len) {
    while (i < len && /[\s/]/.test(attrs[i])) i += 1;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrs[i])) i += 1;
    const name = attrs.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(attrs[i])) i += 1;
    let value = '';
    if (i < len && attrs[i] === '=') {
      i += 1;
      while (i < len && /\s/.test(attrs[i])) i += 1;
      if (i < len && (attrs[i] === '"' || attrs[i] === "'")) {
        const q = attrs[i];
        i += 1;
        const valStart = i;
        while (i < len && attrs[i] !== q) i += 1;
        value = attrs.slice(valStart, i);
        if (i < len && attrs[i] === q) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrs[i])) i += 1;
        value = attrs.slice(valStart, i);
      }
    }
    if (!out.has(name)) {
      out.set(name, value);
    }
  }
  return out;
}

function readHtmlAttr(attrs: string, name: string): string | undefined {
  return parseHtmlTagAttrs(attrs).get(name.toLowerCase());
}

/**
 * Quote-aware linear-time HTML start-tag replacer.
 * Unlike `/<img\b([^>]*)>/gi`, this never truncates early when an attribute value
 * (such as OneNote's auto-OCR `alt="...首页>新闻..."`) contains a literal `>`.
 */
function replaceHtmlTags(
  html: string,
  tagNames: ReadonlySet<string>,
  replacer: (match: { full: string; tag: string; attrs: string; selfClosing: boolean }) => string,
  consumeClosingTag = false,
): string {
  const parts: string[] = [];
  let cursor = 0;
  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (lt + 1 >= len || html[lt + 1] === '/' || html[lt + 1] === '!' || html[lt + 1] === '?') {
      i = lt + 1;
      continue;
    }
    let nameEnd = lt + 1;
    while (nameEnd < len && /[a-zA-Z0-9:-]/.test(html[nameEnd])) nameEnd += 1;
    const rawTag = html.slice(lt + 1, nameEnd);
    const lowerTag = rawTag.toLowerCase();
    const boundaryOk = nameEnd < len && (html[nameEnd] === '>' || html[nameEnd] === '/' || /\s/.test(html[nameEnd]));
    if (!boundaryOk || !tagNames.has(lowerTag)) {
      i = lt + 1;
      continue;
    }
    const gt = findHtmlTagClose(html, nameEnd);
    if (gt === -1) {
      i = lt + 1;
      continue;
    }
    const attrs = html.slice(nameEnd, gt);
    const selfClosing = /\/\s*$/.test(attrs);
    let endIdx = gt + 1;
    if (consumeClosingTag && !selfClosing) {
      const closeRe = new RegExp(`<\\/${rawTag}\\s*>`, 'i');
      const rest = html.slice(endIdx);
      const closeMatch = closeRe.exec(rest);
      if (closeMatch) {
        endIdx += closeMatch.index + closeMatch[0].length;
      }
    }
    parts.push(html.slice(cursor, lt));
    const full = html.slice(lt, endIdx);
    parts.push(replacer({ full, tag: rawTag, attrs, selfClosing }));
    cursor = endIdx;
    i = endIdx;
  }
  if (cursor === 0) return html;
  parts.push(html.slice(cursor));
  return parts.join('');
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

  // Extract OneNote `<object data="..." data-attachment="...">` attachment elements (quote-aware)
  html = replaceHtmlTags(
    html,
    new Set(['object']),
    ({ attrs }) => {
      const data = readHtmlAttr(attrs, 'data');
      const name = readHtmlAttr(attrs, 'data-attachment') ?? 'OneNote附件';
      const mime = readHtmlAttr(attrs, 'type') ?? 'application/octet-stream';
      if (data && /^https?:\/\//i.test(data)) {
        const token = `ONENOTEATTTOKEN${attachments.length}END`;
        attachments.push({ token, url: decodeBasicEntities(data), name: decodeBasicEntities(name), mime });
        return token;
      }
      return '';
    },
    true,
  );

  // Replace OneNote Graph `<img src="...">` / `data-fullres-src` with placeholder tokens (quote-aware so `>` in OCR `alt` never truncates the tag)
  html = replaceHtmlTags(html, new Set(['img']), ({ full, attrs }) => {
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

  // Convert OneNote `data-tag` markers (to-do checkboxes + semantic tags) using quote-aware tag scanning
  html = replaceHtmlTags(html, new Set(['p', 'li', 'div']), ({ full, tag, attrs }) => {
    const rawTagVal = readHtmlAttr(attrs, 'data-tag');
    if (!rawTagVal) return full;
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
      return full;
    }
    const cleanAttrs = attrs.replace(/\s*\bdata-tag=(?:"[^"]*"|'[^']*')/i, '');
    return `<${tag}${cleanAttrs}>${markers.join('')}`;
  });

  // Convert `<br/>` consistency
  html = html.replace(/<br\s*\/?>/gi, '<br>');

  return html.trim();
}

export const ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML = '<p>（该 OneNote 页面内容下载失败）</p>';

export function isFailedOneNotePlaceholderBlocks(
  blocks: ReadonlyArray<{ type: string; html?: string }>,
): boolean {
  if (blocks.length !== 1) return false;
  const sole = blocks[0];
  if (sole.type !== 'text') return false;
  const normalized = (sole.html ?? '').replace(/\s+/g, '');
  return normalized === ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML.replace(/\s+/g, '');
}

export function isRetryableOneNoteHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export function parseOneNoteRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs = Date.now(),
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number.parseFloat(trimmed);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.ceil(secs * 1000);
    }
    return null;
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - nowMs;
    return delta > 0 ? delta : null;
  }
  return null;
}

export function computeOneNoteRetryDelayMs(params: {
  status: number;
  attempt: number;
  retryAfterHeader?: string | null;
  maxWaitMs?: number;
  nowMs?: number;
}): number {
  const maxWaitMs = params.maxWaitMs ?? 90_000;
  const retryAfterMs = parseOneNoteRetryAfterMs(params.retryAfterHeader, params.nowMs);
  if (retryAfterMs !== null) {
    // Add a small 500ms buffer so we do not re-enter Microsoft's throttle window early.
    return Math.min(maxWaitMs, Math.max(1_000, retryAfterMs + 500));
  }
  if (params.status === 429) {
    const schedule = [5_000, 12_000, 25_000, 45_000, 60_000];
    const base = schedule[Math.min(Math.max(0, params.attempt), schedule.length - 1)];
    return Math.min(maxWaitMs, base);
  }
  const transientSchedule = [1_500, 3_000, 6_000, 10_000, 15_000];
  const base = transientSchedule[Math.min(Math.max(0, params.attempt), transientSchedule.length - 1)];
  return Math.min(maxWaitMs, base);
}

export function formatOneNoteGraphError(
  status: number,
  bodyText?: string,
  retryAfterHeader?: string | null,
): string {
  if (status === 429) {
    const retryAfterMs = parseOneNoteRetryAfterMs(retryAfterHeader);
    const waitHint = retryAfterMs
      ? `约 ${Math.max(1, Math.ceil(retryAfterMs / 1000))} 秒`
      : '1～2 分钟';
    return `微软 OneNote 云端接口暂时触发频率限流（HTTP 429），请等待 ${waitHint} 后点击重试；若笔记本较大，也推荐改用「OneNote 离线文件」本地导入（无限流且更快）`;
  }
  if (status === 401 || status === 403) {
    return `OneNote 权限不足或登录已过期（HTTP ${status}），请确认已同意 Notes.Read 权限并重新登录`;
  }
  if (status >= 500 && status <= 599) {
    return `微软 OneNote 云端服务暂时繁忙（HTTP ${status}），请稍后重试`;
  }
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as { error?: { message?: string } };
      const msg = parsed?.error?.message?.trim();
      if (msg) {
        return `Microsoft Graph 请求失败（HTTP ${status}）：${msg.slice(0, 120)}`;
      }
    } catch { /* ignore non-JSON body */ }
  }
  return `Microsoft Graph 请求失败（HTTP ${status}）`;
}

/**
 * Smooth token-bucket pacer for Microsoft Graph OneNote API requests.
 * Allows short bursts (e.g. catalog load or small sections) at full speed, then paces sustained
 * traffic around ~80 req/min (750ms/slot) to stay comfortably beneath Microsoft's ~120 req/min
 * consumer OneNote throttle ceiling, and coordinates shared 429 cooldown windows across workers.
 */
export class OneNoteGraphPacer {
  private tokens: number;
  private lastRefillMs: number;
  private throttleUntilMs = 0;
  private nextReservedMs = 0;
  private readonly burstCapacity: number;
  private readonly intervalMs: number;

  constructor(options?: { burstCapacity?: number; intervalMs?: number; nowMs?: number }) {
    this.burstCapacity = Math.max(1, options?.burstCapacity ?? 10);
    this.intervalMs = Math.max(50, options?.intervalMs ?? 750);
    this.tokens = this.burstCapacity;
    this.lastRefillMs = options?.nowMs ?? Date.now();
  }

  private refill(nowMs: number): void {
    if (nowMs <= this.lastRefillMs) return;
    const gained = (nowMs - this.lastRefillMs) / this.intervalMs;
    if (gained > 0) {
      this.tokens = Math.min(this.burstCapacity, this.tokens + gained);
      this.lastRefillMs = nowMs;
    }
  }

  reserveSlot(nowMs = Date.now()): { waitMs: number; reason: 'none' | 'throttle' | 'pace' } {
    if (this.throttleUntilMs > nowMs) {
      const slotAt = Math.max(this.throttleUntilMs, this.nextReservedMs);
      this.nextReservedMs = slotAt + this.intervalMs;
      this.tokens = 0;
      this.lastRefillMs = slotAt;
      return { waitMs: Math.max(0, slotAt - nowMs), reason: 'throttle' };
    }

    this.refill(nowMs);
    if (this.tokens >= 1 && nowMs >= this.nextReservedMs) {
      this.tokens -= 1;
      return { waitMs: 0, reason: 'none' };
    }

    const tokenWaitMs = this.tokens >= 1 ? 0 : Math.ceil((1 - this.tokens) * this.intervalMs);
    const slotAt = Math.max(nowMs + tokenWaitMs, this.nextReservedMs);
    this.nextReservedMs = slotAt + this.intervalMs;
    this.tokens = Math.max(0, this.tokens - 1);
    this.lastRefillMs = Math.max(this.lastRefillMs, nowMs);
    return { waitMs: Math.max(0, slotAt - nowMs), reason: 'pace' };
  }

  recordThrottle(waitMs: number, nowMs = Date.now()): void {
    if (waitMs <= 0) return;
    const until = nowMs + waitMs;
    if (until > this.throttleUntilMs) {
      this.throttleUntilMs = until;
    }
    this.tokens = 0;
    this.lastRefillMs = Math.max(this.lastRefillMs, this.throttleUntilMs);
    this.nextReservedMs = Math.max(this.nextReservedMs, this.throttleUntilMs);
  }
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

function findMatchingDivClose(
  html: string,
  startAfterOpenGt: number,
): { innerEnd: number; closeEnd: number } {
  let depth = 1;
  let i = startAfterOpenGt;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }
    const isClose = html[lt + 1] === '/';
    const nameStart = lt + (isClose ? 2 : 1);
    let nameEnd = nameStart;
    while (nameEnd < len && /[a-zA-Z0-9:-]/.test(html[nameEnd])) nameEnd += 1;
    const tag = html.slice(nameStart, nameEnd).toLowerCase();
    const gt = findHtmlTagClose(html, nameEnd);
    if (gt === -1) break;
    if (tag === 'div') {
      if (isClose) {
        depth -= 1;
        if (depth === 0) return { innerEnd: lt, closeEnd: gt + 1 };
      } else {
        const attrs = html.slice(nameEnd, gt);
        if (!/\/\s*$/.test(attrs)) depth += 1;
      }
    }
    i = gt + 1;
  }
  return { innerEnd: len, closeEnd: len };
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

  // Match top-level `<div style="position:absolute;...">...</div>` using quote-aware balanced depth scanning
  const rawBlocks: Array<{ left: number; top: number; width: number; inner: string }> = [];
  const divOpenRe = /<div(?=\s|>|\/)/gi;
  let m: RegExpExecArray | null;
  let scanFrom = 0;

  while (scanFrom < bodyHtml.length) {
    divOpenRe.lastIndex = scanFrom;
    m = divOpenRe.exec(bodyHtml);
    if (!m) break;
    const openGt = findHtmlTagClose(bodyHtml, m.index + 4);
    if (openGt === -1) break;
    const attrs = bodyHtml.slice(m.index + 4, openGt);
    const style = decodeBasicEntities(readHtmlAttr(attrs, 'style') ?? '');
    const isAbsolute = /position\s*:\s*absolute/i.test(style);
    if (!isAbsolute) {
      scanFrom = openGt + 1;
      continue;
    }

    const cursor = openGt + 1;
    const { innerEnd, closeEnd } = findMatchingDivClose(bodyHtml, cursor);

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
