import {
  createAsset,
  createFileAsset,
  registerPreStagedFileAsset,
  registerPreStagedImageAsset,
} from './assets.ts';
import { pauseAutoSync } from './autoSyncScheduler.ts';
import * as db from './db.ts';
import { escapeHtml, sanitizeHtml, sanitizePastedHtml, textToHtml } from './editor.ts';
import { ensureMathConverter } from './equation.ts';
import { parseYamlFrontmatter, type ParsedFrontmatter } from './exportHelpers.ts';
import {
  createImportAttachmentBlock,
  createImportLinkBlock,
  createImportPage,
  createImportTextBlock,
  estimateHtmlBlockHeight,
  ImportBatchBuffer,
} from './importBatch.ts';
import { markdownToHtml } from './markdownImport.ts';
import { parseObsidianCanvasJson } from './obsidianCanvasImport.ts';
import {
  extractInlineObsidianTags,
  formatObsidianLinkLabel,
  lookupWikilinkTarget,
  normalizeWikilinkKey,
  parseObsidianImageSize,
  preprocessObsidianMarkdown,
  protectMarkdownCode,
  restoreObsidianCommentTokens,
  rewriteObsidianWikilinks,
  splitObsidianLinkInner,
  stripObsidianFragment,
  type WikilinkTarget,
} from './obsidianHelpers.ts';
import { fetchImageBlobForPaste } from './pastedImages.ts';
import { isTauriRuntime, tauriInvoke } from './platform.ts';
import { isPageLocked, isSectionLocked, suspendIdleLock } from './security.ts';
import { useStore } from './store.ts';
import { SECTION_COLORS } from './types.ts';
import { readZipEntries } from './zip.ts';

export {
  extractInlineObsidianTags,
  normalizeWikilinkKey,
  parseObsidianImageSize,
  parseYamlFrontmatter,
  preprocessObsidianMarkdown,
  rewriteObsidianWikilinks,
  stripObsidianFragment,
  type ParsedFrontmatter,
  type WikilinkTarget,
};

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif']);
const DOC_EXTS = new Set(['md', 'markdown', 'txt', 'html', 'htm', 'docx', 'canvas']);
const ATTACHMENT_EXTS = new Set([
  'pdf', 'doc', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'tsv', 'zip', '7z', 'rar',
  'mp3', 'm4a', 'wav', 'ogg', 'flac', 'mp4', 'mov', 'webm',
  'epub', 'xmind', 'drawio', 'ipynb', 'json', 'xml', 'yaml', 'yml', 'key', 'pages', 'numbers',
]);

function extOf(path: string): string {
  const clean = stripObsidianFragment(path);
  const base = clean.split('/').pop() ?? clean;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function rawStemOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  return base.replace(/\.[^.]+$/, '').trim() || '导入页面';
}

function stemOf(path: string, keepPrefix = false): string {
  const raw = rawStemOf(path);
  if (keepPrefix) return raw;
  return raw.replace(/^\d{2,3}[_-]\s*/, '').trim() || raw || '导入页面';
}

function cleanSectionName(raw: string, keepPrefix = false): string {
  const trimmed = raw.trim();
  if (keepPrefix) return trimmed || '导入分节';
  return trimmed.replace(/^\d{2,3}[_-]\s*/, '').trim() || trimmed || '导入分节';
}

function parseMdImageHref(rawHref: string): string {
  const trimmed = rawHref.trim();
  // Strip optional Markdown image title: `path/img.png "title"` or `path/img.png 'title'`
  const titled = /^(<[^>]+>|\S+)\s+(?:"[^"]*"|'[^']*')\s*$/.exec(trimmed);
  const target = titled ? titled[1] : trimmed;
  return target.replace(/^<|>$/g, '').trim();
}


function guessMimeFromExt(ext: string): string {
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    avif: 'image/avif',
    pdf: 'application/pdf',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    mp4: 'video/mp4',
    zip: 'application/zip',
    csv: 'text/csv',
  };
  return map[ext.toLowerCase()] ?? 'application/octet-stream';
}

function normalizeRelativePath(baseDir: string, relPath: string): string {
  const cleaned = relPath.split('#')[0].split('?')[0].replace(/\\/g, '/').trim();
  const decoded = (() => {
    try { return decodeURIComponent(cleaned); } catch { return cleaned; }
  })();
  const parts = (decoded.startsWith('/') ? decoded.slice(1) : (baseDir ? `${baseDir}/${decoded}` : decoded)).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

export interface MediaEntry {
  path: string;
  name: string;
  getBlob: () => Promise<Blob>;
  stageToVault?: () => Promise<{ sha256: string; ext: string; size: number; width?: number | null; height?: number | null }>;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export { restoreObsidianCommentTokens };

interface MediaLookup {
  byPath: Map<string, MediaEntry>;
  byBasename: Map<string, MediaEntry>;
  importedAssetIds: Map<string, string>;
  remoteAssetIds?: Map<string, string | null>;
}

function guessRemoteImageFilename(url: string, mime: string): string {
  try {
    const pathname = new URL(url).pathname;
    const rawName = decodeURIComponent(pathname.split('/').pop() ?? '').trim();
    if (rawName && /\.[a-z0-9]{2,5}$/i.test(rawName)) {
      return rawName.slice(0, 120);
    }
  } catch { /* ignore */ }
  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('webp')
      ? 'webp'
      : mime.includes('gif')
        ? 'gif'
        : mime.includes('svg')
          ? 'svg'
          : 'jpg';
  return `remote-image.${ext}`;
}

async function resolveRemoteImageToAssetId(
  url: string,
  cache?: Map<string, string | null>,
  targetPageId?: string,
): Promise<string | null> {
  const key = targetPageId ? `${url}#${targetPageId}` : url;
  if (cache && cache.has(key)) return cache.get(key) ?? null;
  try {
    const blob = await fetchImageBlobForPaste(url);
    if (!blob || !blob.type.startsWith('image/')) {
      cache?.set(key, null);
      return null;
    }
    const filename = guessRemoteImageFilename(url, blob.type);
    const asset = await createAsset(blob, filename, targetPageId ? { targetPageId } : undefined);
    cache?.set(key, asset.id);
    return asset.id;
  } catch {
    cache?.set(key, null);
    return null;
  }
}

function buildMediaLookup(entries: MediaEntry[]): MediaLookup {
  const byPath = new Map<string, MediaEntry>();
  const byBasename = new Map<string, MediaEntry>();
  for (const entry of entries) {
    const norm = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
    byPath.set(norm.toLowerCase(), entry);
    const base = (norm.split('/').pop() ?? norm).toLowerCase();
    if (!byBasename.has(base)) byBasename.set(base, entry);
  }
  return { byPath, byBasename, importedAssetIds: new Map() };
}

function findMediaEntry(lookup: MediaLookup, baseDir: string, refPath: string): MediaEntry | null {
  const resolved = normalizeRelativePath(baseDir, refPath).toLowerCase();
  const base = (resolved.split('/').pop() ?? resolved).toLowerCase();
  return lookup.byPath.get(resolved) ?? lookup.byBasename.get(base) ?? null;
}

async function resolveMediaToAssetId(
  lookup: MediaLookup,
  baseDir: string,
  refPath: string,
  targetPageId?: string,
): Promise<string | null> {
  const entry = findMediaEntry(lookup, baseDir, refPath);
  if (!entry) return null;
  const cacheKey = targetPageId ? `${entry.path}#${targetPageId}` : entry.path;
  const cached = lookup.importedAssetIds.get(cacheKey);
  if (cached) return cached;
  try {
    const ext = extOf(entry.name);
    if (entry.stageToVault && ext !== 'svg') {
      const staged = await entry.stageToVault();
      if (typeof staged.width === 'number' && staged.width > 0 && typeof staged.height === 'number' && staged.height > 0) {
        const registered = await registerPreStagedImageAsset({
          sha256: staged.sha256,
          ext: staged.ext,
          size: staged.size,
          width: staged.width,
          height: staged.height,
          name: entry.name,
          mime: guessMimeFromExt(ext),
          targetPageId,
        });
        if (registered) {
          lookup.importedAssetIds.set(cacheKey, registered.id);
          return registered.id;
        }
      }
    }
    const blob = await entry.getBlob();
    const asset = await createAsset(blob, entry.name, targetPageId ? { targetPageId } : undefined);
    lookup.importedAssetIds.set(cacheKey, asset.id);
    return asset.id;
  } catch {
    return null;
  }
}

async function sanitizeImportedHtmlDocument(
  rawHtml: string,
  baseDir: string,
  mediaLookup?: MediaLookup,
  targetPageId?: string,
): Promise<{ title?: string; html: string; mediaUsed: number }> {
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  const title = doc.title?.trim() || undefined;
  let mediaUsed = 0;
  for (const img of Array.from(doc.body.querySelectorAll('img'))) {
    const rawSrc = (img.getAttribute('src') ?? '').trim();
    if (!rawSrc) continue;
    if (/^data:image\//i.test(rawSrc)) continue;
    if (/^https?:\/\//i.test(rawSrc) || rawSrc.startsWith('//')) {
      // Strip remote tracking pixels / external hotlinks on static HTML file imports.
      img.removeAttribute('src');
      continue;
    }
    if (mediaLookup) {
      const assetId = await resolveMediaToAssetId(mediaLookup, baseDir, rawSrc, targetPageId);
      if (assetId) {
        img.setAttribute('data-asset-id', assetId);
        img.classList.add('inline-image');
        img.removeAttribute('src');
        mediaUsed += 1;
        continue;
      }
    }
    img.removeAttribute('src');
  }
  return { title, html: sanitizePastedHtml(doc.body.innerHTML), mediaUsed };
}

/** Allow only safe external protocols (`http:`, `https:`, `mailto:`) on imported Canvas link nodes. */
export function sanitizeCanvasExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export interface BalancedMarkdownLinkMatch {
  start: number;
  end: number;
  full: string;
  label: string;
  href: string;
}

/**
 * Scan Markdown `[label](href)` or `![label](href)` links with balanced parentheses
 * so filenames like `assets/image_(1).png` or `report_(v2).pdf` never truncate at the first `)`.
 */
export function scanBalancedMarkdownLinks(text: string, isImage: boolean): BalancedMarkdownLinkMatch[] {
  const out: BalancedMarkdownLinkMatch[] = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    const startIdx = isImage ? text.indexOf('![', i) : text.indexOf('[', i);
    if (startIdx < 0) break;
    if (!isImage && startIdx > 0 && text[startIdx - 1] === '!') {
      i = startIdx + 1;
      continue;
    }
    const labelStart = isImage ? startIdx + 2 : startIdx + 1;
    // Skip wikilinks `[[...]]` / `![[...]]`
    if (text[labelStart] === '[') {
      i = labelStart + 1;
      continue;
    }
    const labelEnd = text.indexOf(']', labelStart);
    if (labelEnd < 0 || text[labelEnd + 1] !== '(') {
      i = labelStart;
      continue;
    }
    const label = text.slice(labelStart, labelEnd);
    if (label.includes('\n')) {
      i = labelStart;
      continue;
    }
    const hrefStart = labelEnd + 2;
    let p = hrefStart;
    let depth = 1;
    let inAngle = false;
    while (p < len && depth > 0) {
      const ch = text[p];
      if (ch === '\n') break;
      if (ch === '\\' && p + 1 < len) {
        p += 2;
        continue;
      }
      if (p === hrefStart && ch === '<') {
        inAngle = true;
      } else if (inAngle && ch === '>') {
        inAngle = false;
      } else if (!inAngle) {
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      p += 1;
    }
    if (depth === 0 && p < len && text[p] === ')') {
      const href = text.slice(hrefStart, p);
      if (href.length > 0) {
        out.push({
          start: startIdx,
          end: p + 1,
          full: text.slice(startIdx, p + 1),
          label,
          href,
        });
        i = p + 1;
        continue;
      }
    }
    i = labelStart;
  }
  return out;
}

function replaceBalancedMarkdownLinks(
  text: string,
  isImage: boolean,
  replacer: (full: string, label: string, href: string) => string,
): string {
  const matches = scanBalancedMarkdownLinks(text, isImage);
  if (matches.length === 0) return text;
  let out = '';
  let last = 0;
  for (const m of matches) {
    out += text.slice(last, m.start);
    out += replacer(m.full, m.label, m.href);
    last = m.end;
  }
  out += text.slice(last);
  return out;
}

async function convertMarkdownWithMedia(
  rawMd: string,
  docPath: string,
  mediaLookup?: MediaLookup,
  attachmentLookup?: MediaLookup,
  wikilinkIndex?: Map<string, WikilinkTarget>,
  targetPageId?: string,
): Promise<{
  title?: string;
  tags: string[];
  aliases: string[];
  createdAt?: number;
  html: string;
  mediaUsed: number;
  attachments: MediaEntry[];
  wikilinkCount: number;
}> {
  const fm = parseYamlFrontmatter(rawMd);
  let title = fm.title;
  let bodyMd = fm.body;
  const inlineTags = extractInlineObsidianTags(bodyMd);
  const tags = Array.from(new Set([...fm.tags, ...inlineTags]));

  const h1 = /^#\s+(.+)$/m.exec(bodyMd);
  if (h1 && bodyMd.trimStart().startsWith(h1[0])) {
    if (!title) title = h1[1].trim();
    bodyMd = bodyMd.replace(h1[0], () => '').trimStart();
  }

  const baseDir = docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : '';
  const placeholderMap = new Map<string, string>();
  const pageAttachments: MediaEntry[] = [];
  const seenAttachments = new Set<string>();
  const wikiTokens: Array<{ token: string; html: string }> = [];
  let mediaUsed = 0;
  let wikilinkCount = 0;

  const stashImage = (assetId: string, alt: string, width?: number) => {
    const token = `MYNOTEIMGTOKEN${placeholderMap.size}END`;
    const style = width ? `width:${width}px;max-width:100%` : 'max-width:100%';
    placeholderMap.set(
      token,
      `<img class="inline-image" data-asset-id="${escapeHtml(assetId)}" alt="${escapeHtml(alt || 'image')}" style="${style}" />`,
    );
    mediaUsed += 1;
    return token;
  };

  // Protect fenced code blocks and inline code spans BEFORE rewriting embeds/wikilinks
  // so code like `arr[[0]]`, `[[1, 2]]`, or `` `![[a.png]]` `` is never corrupted.
  const protectedCode = protectMarkdownCode(bodyMd);
  bodyMd = protectedCode.text;

  // 1. Obsidian embeds: ![[image.png|400]], ![[report.pdf#height=800]], ![[image.png\|400]], or ![[Note]]
  const obsidianMatches = Array.from(bodyMd.matchAll(/!\[\[([^\]]+)\]\]/g));
  for (const m of obsidianMatches) {
    const { target: rawTarget, alias: rawAlias } = splitObsidianLinkInner(m[1]);
    const cleanTarget = stripObsidianFragment(rawTarget);
    const ext = extOf(cleanTarget);
    if (IMAGE_EXTS.has(ext) && mediaLookup) {
      const sizeOrAlt = parseObsidianImageSize(rawAlias);
      const assetId = await resolveMediaToAssetId(mediaLookup, baseDir, cleanTarget, targetPageId);
      if (assetId) {
        const imgTok = stashImage(assetId, sizeOrAlt.alt || cleanTarget, sizeOrAlt.width);
        bodyMd = bodyMd.replace(m[0], () => imgTok);
      }
    } else if (ATTACHMENT_EXTS.has(ext) && attachmentLookup) {
      const att = findMediaEntry(attachmentLookup, baseDir, cleanTarget);
      if (att && !seenAttachments.has(att.path)) {
        seenAttachments.add(att.path);
        pageAttachments.push(att);
      }
      const isStandaloneLine = bodyMd.split('\n').some((line) => line.trim() === m[0].trim());
      if (att && isStandaloneLine) {
        bodyMd = bodyMd.replace(m[0], () => '');
      } else {
        const label = `📎 ${rawAlias || att?.name || cleanTarget}`;
        bodyMd = bodyMd.replace(m[0], () => label);
      }
    } else {
      // Note embed `![[Another Note#Section|Alias]]` -> resolve as internal link preserving `#Section`
      const alias = formatObsidianLinkLabel(rawTarget, rawAlias);
      const hit = wikilinkIndex ? lookupWikilinkTarget(rawTarget, wikilinkIndex, baseDir) : null;
      if (hit) {
        wikilinkCount += 1;
        const token = `MYNOTEWIKILINK${wikiTokens.length}END`;
        wikiTokens.push({
          token,
          html: `<a class="internal-link" data-page-id="${escapeHtml(hit.pageId)}" href="#page/${encodeURIComponent(hit.pageId)}">${escapeHtml(alias)}</a>`,
        });
        bodyMd = bodyMd.replace(m[0], () => token);
      } else {
        bodyMd = bodyMd.replace(m[0], () => alias);
      }
    }
  }

  // 1b. Non-embed attachment links: [[report.pdf#page=2|alias]] / [[report.pdf\|alias]] or [alias](path/report_(1).pdf)
  if (attachmentLookup) {
    bodyMd = bodyMd.replace(/(?<!!)\[\[([^\]]+)\]\]/g, (full, rawInner: string) => {
      const { target: rawTarget, alias: rawAlias } = splitObsidianLinkInner(rawInner);
      const cleanTarget = stripObsidianFragment(rawTarget);
      if (!ATTACHMENT_EXTS.has(extOf(cleanTarget))) return full;
      const att = findMediaEntry(attachmentLookup, baseDir, cleanTarget);
      if (!att) return full;
      if (!seenAttachments.has(att.path)) {
        seenAttachments.add(att.path);
        pageAttachments.push(att);
      }
      return `📎 ${rawAlias || att.name}`;
    });
    bodyMd = replaceBalancedMarkdownLinks(bodyMd, false, (full, rawLabel, rawHref) => {
      const href = parseMdImageHref(rawHref);
      if (/^https?:\/\//i.test(href) || /^data:/i.test(href)) return full;
      const cleanTarget = stripObsidianFragment(href);
      if (!ATTACHMENT_EXTS.has(extOf(cleanTarget))) return full;
      const att = findMediaEntry(attachmentLookup, baseDir, cleanTarget);
      if (!att) return full;
      if (!seenAttachments.has(att.path)) {
        seenAttachments.add(att.path);
        pageAttachments.push(att);
      }
      return `📎 ${rawLabel.trim() || att.name}`;
    });
  }

  const stashRemoteImage = (src: string, alt: string, width?: number) => {
    const token = `MYNOTEIMGTOKEN${placeholderMap.size}END`;
    const style = width ? `width:${width}px;max-width:100%` : 'max-width:100%';
    placeholderMap.set(
      token,
      `<img class="inline-image" src="${escapeHtml(src)}" alt="${escapeHtml(alt || 'image')}" style="${style}" />`,
    );
    return token;
  };

  // 2. Standard Markdown image links: ![alt](path/to/img_(1).png "title"), ![alt|400](https://...), or data:image/...
  const mdImgMatches = scanBalancedMarkdownLinks(bodyMd, true);
  if (mdImgMatches.length > 0) {
    if (mediaLookup && !mediaLookup.remoteAssetIds) {
      mediaLookup.remoteAssetIds = new Map();
    }
    const remoteCache = mediaLookup?.remoteAssetIds ?? new Map<string, string | null>();
    let rebuilt = '';
    let lastEnd = 0;
    for (const m of mdImgMatches) {
      rebuilt += bodyMd.slice(lastEnd, m.start);
      const rawAlt = m.label;
      const href = parseMdImageHref(m.href);
      let alt = rawAlt;
      let width: number | undefined;
      const pipeIdx = rawAlt.lastIndexOf('|');
      if (pipeIdx >= 0) {
        const parsedSize = parseObsidianImageSize(rawAlt.slice(pipeIdx + 1));
        if (parsedSize.width) {
          width = parsedSize.width;
          alt = rawAlt.slice(0, pipeIdx).trim();
        }
      }
      let replacement = m.full;
      if (/^https?:\/\//i.test(href)) {
        const assetId = await resolveRemoteImageToAssetId(href, remoteCache, targetPageId);
        if (assetId) {
          replacement = stashImage(assetId, alt, width);
        } else {
          replacement = stashRemoteImage(href, alt, width);
        }
      } else if (/^data:image\//i.test(href)) {
        const assetId = await resolveRemoteImageToAssetId(href, remoteCache, targetPageId);
        if (assetId) {
          replacement = stashImage(assetId, alt, width);
        } else {
          replacement = stashRemoteImage(href, alt, width);
        }
      } else if (mediaLookup) {
        const assetId = await resolveMediaToAssetId(mediaLookup, baseDir, href, targetPageId);
        if (assetId) {
          replacement = stashImage(assetId, alt, width);
        }
      }
      rebuilt += replacement;
      lastEnd = m.end;
    }
    rebuilt += bodyMd.slice(lastEnd);
    bodyMd = rebuilt;
  }

  // 3. Obsidian wikilinks [[Page|Alias]] -> internal links (relative-path & table `\|` aware) or alias text
  if (wikilinkIndex && wikilinkIndex.size > 0) {
    const rewritten = rewriteObsidianWikilinks(bodyMd, wikilinkIndex, baseDir);
    bodyMd = rewritten.text;
    wikiTokens.push(...rewritten.tokens);
    wikilinkCount += rewritten.resolvedCount;
  } else {
    bodyMd = bodyMd.replace(/\[\[([^\]]+)\]\]/g, (_, rawInner: string) => {
      const { target, alias } = splitObsidianLinkInner(rawInner);
      return alias || target;
    });
  }

  // Restore code blocks before Obsidian comment/math preprocessing (which protects code again)
  bodyMd = protectedCode.restore(bodyMd);

  // 4. Preprocess Obsidian lossless `%%...%%` comments & LaTeX formulas
  const preprocessed = preprocessObsidianMarkdown(bodyMd);
  let html = markdownToHtml(preprocessed.body);

  for (const [token, imgHtml] of placeholderMap.entries()) {
    html = html.split(token).join(imgHtml);
  }
  for (const item of wikiTokens) {
    html = html.split(item.token).join(item.html);
  }
  for (const eq of preprocessed.equations) {
    html = html.split(eq.token).join(eq.html);
  }
  html = restoreObsidianCommentTokens(html, preprocessed.comments);
  if (preprocessed.equations.length > 0 || html.includes('inline-equation')) {
    await ensureMathConverter().catch(() => {});
  }
  return {
    title,
    tags,
    aliases: fm.aliases,
    createdAt: fm.createdAt,
    html: sanitizeHtml(html),
    mediaUsed,
    attachments: pageAttachments,
    wikilinkCount,
  };
}

/** Pure XML parser for Word `word/document.xml` (usable in both browser DOMParser and tests). */
export function parseDocxXmlToHtml(
  docXml: string,
  relsMap: Map<string, string> = new Map(),
  imageHtmlByTarget: Map<string, string> = new Map(),
): { title?: string; html: string } {
  const parser = new DOMParser();
  const xml = parser.parseFromString(docXml, 'application/xml');
  const body = xml.getElementsByTagName('w:body')[0] ?? xml.documentElement;
  if (!body) return { html: '' };

  let inferredTitle: string | undefined;
  const blocks: string[] = [];

  const getAttr = (el: Element, local: string): string => {
    for (const attr of Array.from(el.attributes)) {
      if (attr.localName === local || attr.name === local || attr.name.endsWith(`:${local}`)) {
        return attr.value;
      }
    }
    return '';
  };

  const renderRun = (run: Element): string => {
    const rPr = Array.from(run.children).find((c) => c.localName === 'rPr');
    let bold = false;
    let italic = false;
    let underline = false;
    let strike = false;
    if (rPr) {
      for (const child of Array.from(rPr.children)) {
        const val = getAttr(child, 'val');
        const off = val === '0' || val === 'false' || val === 'none';
        if (child.localName === 'b' && !off) bold = true;
        if (child.localName === 'i' && !off) italic = true;
        if (child.localName === 'u' && !off) underline = true;
        if (child.localName === 'strike' && !off) strike = true;
      }
    }
    let inner = '';
    for (const child of Array.from(run.children)) {
      if (child.localName === 't') {
        inner += escapeHtml(child.textContent ?? '');
      } else if (child.localName === 'br' || child.localName === 'cr') {
        inner += '<br>';
      } else if (child.localName === 'tab') {
        inner += '&emsp;';
      } else if (child.localName === 'drawing' || child.localName === 'pict') {
        const blips = Array.from(child.getElementsByTagName('*')).filter((el) => el.localName === 'blip');
        for (const blip of blips) {
          const rId = getAttr(blip, 'embed');
          const target = rId ? relsMap.get(rId) : undefined;
          const imgTag = target ? imageHtmlByTarget.get(target) : undefined;
          if (imgTag) inner += imgTag;
        }
      }
    }
    if (!inner) return '';
    if (bold) inner = `<strong>${inner}</strong>`;
    if (italic) inner = `<em>${inner}</em>`;
    if (underline) inner = `<u>${inner}</u>`;
    if (strike) inner = `<del>${inner}</del>`;
    return inner;
  };

  const renderParagraph = (p: Element): { html: string; isList: boolean; text: string; headingLevel: number } => {
    const pPr = Array.from(p.children).find((c) => c.localName === 'pPr');
    let headingLevel = 0;
    let isList = false;
    if (pPr) {
      for (const child of Array.from(pPr.children)) {
        if (child.localName === 'pStyle') {
          const val = getAttr(child, 'val');
          const hm = /^(?:Heading|标题|Title)\s*([1-6])?$/i.exec(val);
          if (hm) headingLevel = hm[1] ? Number(hm[1]) : 1;
        } else if (child.localName === 'numPr') {
          isList = true;
        }
      }
    }
    let inner = '';
    for (const child of Array.from(p.children)) {
      if (child.localName === 'r') {
        inner += renderRun(child);
      } else if (child.localName === 'hyperlink') {
        const rId = getAttr(child, 'id');
        const href = rId ? relsMap.get(rId) : '';
        const linkText = Array.from(child.children)
          .filter((c) => c.localName === 'r')
          .map(renderRun)
          .join('');
        if (href && /^https?:|^mailto:/i.test(href)) {
          inner += `<a class="external-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${linkText || escapeHtml(href)}</a>`;
        } else {
          inner += linkText;
        }
      }
    }
    const plain = (p.textContent ?? '').trim();
    if (headingLevel === 1 && !inferredTitle && plain) inferredTitle = plain;
    return { html: inner, isList, text: plain, headingLevel };
  };

  let listItems: string[] = [];
  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push(`<ul>${listItems.map((item) => `<li>${item}</li>`).join('')}</ul>`);
      listItems = [];
    }
  };

  for (const child of Array.from(body.children)) {
    if (child.localName === 'p') {
      const rendered = renderParagraph(child);
      if (!rendered.html.trim()) {
        flushList();
        continue;
      }
      if (rendered.isList) {
        listItems.push(rendered.html);
      } else {
        flushList();
        if (rendered.headingLevel >= 1 && rendered.headingLevel <= 6) {
          blocks.push(`<h${rendered.headingLevel}>${rendered.html}</h${rendered.headingLevel}>`);
        } else {
          blocks.push(`<p>${rendered.html}</p>`);
        }
      }
    } else if (child.localName === 'tbl') {
      flushList();
      const rows = Array.from(child.children).filter((c) => c.localName === 'tr');
      const trHtml = rows.map((tr) => {
        const cells = Array.from(tr.children).filter((c) => c.localName === 'tc');
        const tdHtml = cells.map((tc) => {
          const cellParts = Array.from(tc.children)
            .filter((c) => c.localName === 'p')
            .map((p) => renderParagraph(p).html)
            .filter(Boolean);
          return `<td>${cellParts.join('<br>') || '<br>'}</td>`;
        }).join('');
        return `<tr>${tdHtml}</tr>`;
      }).join('');
      if (trHtml) blocks.push(`<table><tbody>${trHtml}</tbody></table>`);
    }
  }
  flushList();

  return { title: inferredTitle, html: sanitizeHtml(blocks.join('')) };
}

export async function parseDocxBufferToHtml(
  buffer: ArrayBuffer,
  targetPageId?: string,
): Promise<{ title?: string; html: string; mediaUsed: number }> {
  const entries = await readZipEntries(buffer);
  const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e.data]));
  const docBytes = byName.get('word/document.xml');
  if (!docBytes) {
    throw new Error('无效的 Word (.docx) 文件：缺少 word/document.xml');
  }
  const dec = new TextDecoder('utf-8');
  const docXml = dec.decode(docBytes);

  const relsMap = new Map<string, string>();
  const relsBytes = byName.get('word/_rels/document.xml.rels');
  if (relsBytes) {
    const relsXml = new DOMParser().parseFromString(dec.decode(relsBytes), 'application/xml');
    for (const rel of Array.from(relsXml.getElementsByTagName('*')).filter((el) => el.localName === 'Relationship')) {
      const id = rel.getAttribute('Id');
      const target = rel.getAttribute('Target');
      if (id && target) relsMap.set(id, target);
    }
  }

  // Import embedded word/media/* images into local CAS
  const imageHtmlByTarget = new Map<string, string>();
  let mediaUsed = 0;
  for (const [, target] of relsMap.entries()) {
    if (/^https?:|^mailto:/i.test(target)) continue;
    const norm = target.startsWith('word/') ? target : `word/${target.replace(/^\/+/, '')}`;
    const imgBytes = byName.get(norm.toLowerCase());
    if (!imgBytes) continue;
    const ext = extOf(norm);
    if (!IMAGE_EXTS.has(ext)) continue;
    try {
      const blob = new Blob([imgBytes as BlobPart], { type: guessMimeFromExt(ext) });
      const asset = await createAsset(
        blob,
        norm.split('/').pop() ?? `docx-img.${ext}`,
        targetPageId ? { targetPageId } : undefined,
      );
      imageHtmlByTarget.set(
        target,
        `<img class="inline-image" data-asset-id="${escapeHtml(asset.id)}" alt="word-image" style="max-width:100%" />`,
      );
      mediaUsed += 1;
    } catch {
      /* Ignore undecodable embedded media. */
    }
  }

  const parsed = parseDocxXmlToHtml(docXml, relsMap, imageHtmlByTarget);
  return { ...parsed, mediaUsed };
}

/** Import a single document (.md / .markdown / .txt / .html / .htm / .docx) into the current section. */
export async function importSingleDocumentFile(file: File): Promise<{ pageId: string; title: string; mediaUsed: number }> {
  const preState = useStore.getState();
  const curSection = preState.sections.find((s) => s.id === preState.currentSectionId);
  if (curSection && isSectionLocked(curSection, preState.unlockedIds)) {
    throw new Error(`当前分节「${curSection.name}」已上锁，请先解锁后再导入文档`);
  }

  const ext = extOf(file.name);
  let title = stemOf(file.name);
  let html = '';
  let tags: string[] = [];
  let mediaUsed = 0;

  const pageId = preState.createPage(undefined, title);
  if (!pageId) return { pageId: '', title, mediaUsed: 0 };

  if (ext === 'docx') {
    const parsed = await parseDocxBufferToHtml(await file.arrayBuffer(), pageId);
    if (parsed.title) title = parsed.title;
    html = parsed.html;
    mediaUsed = parsed.mediaUsed;
  } else if (ext === 'md' || ext === 'markdown') {
    const raw = await file.text();
    const parsed = await convertMarkdownWithMedia(raw, file.name, undefined, undefined, undefined, pageId);
    if (parsed.title) title = parsed.title;
    tags = parsed.tags;
    html = parsed.html;
    mediaUsed = parsed.mediaUsed;
  } else if (ext === 'html' || ext === 'htm') {
    const parsed = await sanitizeImportedHtmlDocument(await file.text(), '', undefined, pageId);
    if (parsed.title) title = parsed.title;
    html = parsed.html;
  } else {
    html = textToHtml(await file.text()).html;
  }

  const st = useStore.getState();
  if (title && title !== stemOf(file.name)) st.renamePage(pageId, title);
  st.addTextBlock(pageId, 48, 36, html || '<p><br></p>');
  if (tags.length > 0) st.updatePageTags([pageId], tags, 'add');
  return { pageId, title, mediaUsed };
}

export interface ImportPageEntry {
  path: string;
  sectionName: string;
  folderSegments: string[];
  title: string;
  rawStem: string;
  ext: string;
  createdAt?: number;
  getText: () => Promise<string>;
  getArrayBuffer: () => Promise<ArrayBuffer>;
}

export interface ImportSectionPlan {
  name: string;
  pages: ImportPageEntry[];
}

export interface ImportPlan {
  sourceName: string;
  isObsidianVault?: boolean;
  truncated?: boolean;
  skippedSymlinks?: number;
  sections: ImportSectionPlan[];
  media: MediaEntry[];
  attachments: MediaEntry[];
  pageCount: number;
  mediaCount: number;
  attachmentCount: number;
  canvasCount: number;
  skippedCount: number;
}

export interface ImportProgress {
  current: number;
  total: number;
  phase: string;
  detail?: string;
}

export interface ImportExecutionResult {
  sectionCount: number;
  pageCount: number;
  mediaCount: number;
  attachmentCount: number;
  wikilinkCount: number;
  canvasCount: number;
  cancelled?: boolean;
  warnings: string[];
}

function buildPlanFromEntries(
  sourceName: string,
  items: Array<{
    path: string;
    createdAt?: number;
    getText: () => Promise<string>;
    getArrayBuffer: () => Promise<ArrayBuffer>;
    getBlob: () => Promise<Blob>;
  }>,
  opts?: { isObsidianVault?: boolean; keepRootFolder?: boolean; truncated?: boolean; keepNumericPrefix?: boolean },
): ImportPlan {
  const keepPrefix = opts?.keepNumericPrefix ?? Boolean(opts?.isObsidianVault);
  const normalized = items.map((item) => ({
    ...item,
    path: item.path.replace(/\\/g, '/').replace(/^\/+/, ''),
  })).filter((item) => {
    const base = item.path.split('/').pop() ?? '';
    return Boolean(item.path) && !base.startsWith('.') && !item.path.includes('/.obsidian/') && !item.path.startsWith('.obsidian/');
  });

  const topSegments = new Set(normalized.map((item) => (item.path.includes('/') ? item.path.split('/')[0] : '')));
  let resolvedSourceName = sourceName;
  const stripRoot = !opts?.keepRootFolder && topSegments.size === 1 && !topSegments.has('');
  const rootName = stripRoot ? Array.from(topSegments)[0] : '';
  if (stripRoot && rootName) {
    resolvedSourceName = cleanSectionName(rootName, keepPrefix);
  }

  const sectionMap = new Map<string, ImportPageEntry[]>();
  const media: MediaEntry[] = [];
  const attachments: MediaEntry[] = [];
  let canvasCount = 0;
  let skippedCount = 0;

  for (const item of normalized) {
    const relPath = stripRoot ? item.path.slice(rootName.length + 1) : item.path;
    if (!relPath) continue;
    const ext = extOf(relPath);
    const base = relPath.split('/').pop() ?? relPath;

    if (IMAGE_EXTS.has(ext)) {
      media.push({ path: relPath, name: base, getBlob: item.getBlob });
      continue;
    }

    if (relPath.toLowerCase() === 'index.html') {
      skippedCount += 1;
      continue;
    }

    if (ATTACHMENT_EXTS.has(ext)) {
      attachments.push({ path: relPath, name: base, getBlob: item.getBlob });
      continue;
    }

    if (!DOC_EXTS.has(ext)) {
      skippedCount += 1;
      continue;
    }

    if (ext === 'canvas') canvasCount += 1;

    const parts = relPath.split('/');
    const sectionName = parts.length >= 2 ? cleanSectionName(parts[0], keepPrefix) : '导入笔记';
    const folderSegments = parts.length >= 3 ? parts.slice(1, -1).map((seg) => cleanSectionName(seg, keepPrefix)) : [];
    const list = sectionMap.get(sectionName) ?? [];
    list.push({
      path: relPath,
      sectionName,
      folderSegments,
      title: stemOf(relPath, keepPrefix),
      rawStem: rawStemOf(relPath),
      ext,
      createdAt: item.createdAt,
      getText: item.getText,
      getArrayBuffer: item.getArrayBuffer,
    });
    sectionMap.set(sectionName, list);
  }

  const sections: ImportSectionPlan[] = Array.from(sectionMap.entries()).map(([name, pages]) => ({
    name,
    pages: pages.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN')),
  }));

  const pageCount = sections.reduce((sum, s) => sum + s.pages.length, 0);
  return {
    sourceName: resolvedSourceName || '导入笔记本',
    isObsidianVault: Boolean(opts?.isObsidianVault),
    truncated: Boolean(opts?.truncated),
    sections,
    media,
    attachments,
    pageCount,
    mediaCount: media.length,
    attachmentCount: attachments.length,
    canvasCount,
    skippedCount,
  };
}

export async function pickNativeImportFolder(title?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<string | null>('import_pick_folder', { title: title || null, initialDir: null });
}

export async function pickNativeImportFiles(
  title: string,
  filter: string,
  multi = false,
): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return tauriInvoke<string[]>('import_pick_files', { title, filter, multi });
}

interface ScannedFolderResponse {
  rootName: string;
  normalizedRoot: string;
  isObsidianVault: boolean;
  files: Array<{ relPath: string; size: number; ext: string; createdAt?: number | null; modifiedAt?: number | null }>;
  truncated: boolean;
  skippedSymlinks?: number;
}

/** Native desktop folder scanner (avoids browser webkitdirectory upload prompt). */
export async function scanNativeImportFolder(rootDir: string): Promise<ImportPlan> {
  const res = await tauriInvoke<ScannedFolderResponse>('import_scan_folder', { rootDir });
  const root = res.normalizedRoot;
  const plan = buildPlanFromEntries(
    res.rootName || '导入仓库',
    res.files.map((f) => ({
      path: f.relPath,
      createdAt: typeof f.createdAt === 'number' && f.createdAt > 0
        ? f.createdAt
        : (typeof f.modifiedAt === 'number' && f.modifiedAt > 0 ? f.modifiedAt : undefined),
      getText: () => tauriInvoke<string>('import_read_file_text', { rootDir: root, relPath: f.relPath }),
      getArrayBuffer: async () => {
        const b64 = await tauriInvoke<string>('import_read_file_base64', { rootDir: root, relPath: f.relPath });
        return base64ToUint8Array(b64).buffer as ArrayBuffer;
      },
      getBlob: async () => {
        const b64 = await tauriInvoke<string>('import_read_file_base64', { rootDir: root, relPath: f.relPath });
        return new Blob([base64ToUint8Array(b64) as BlobPart], { type: guessMimeFromExt(f.ext) });
      },
    })),
    { isObsidianVault: res.isObsidianVault, keepRootFolder: true, truncated: res.truncated },
  );
  // Attach zero-IPC direct vault copy hook for both local images (non-SVG) and attachments on desktop.
  const extByPath = new Map(res.files.map((f) => [f.relPath.replace(/\\/g, '/').replace(/^\/+/, ''), f.ext]));
  const attachStageHook = (entry: MediaEntry) => {
    const ext = extByPath.get(entry.path) ?? extOf(entry.name);
    entry.stageToVault = () =>
      tauriInvoke<{ sha256: string; ext: string; size: number; width?: number | null; height?: number | null }>(
        'import_stage_local_file_to_vault',
        { rootDir: root, relPath: entry.path, ext },
      );
  };
  for (const img of plan.media) {
    if (extOf(img.name) !== 'svg') attachStageHook(img);
  }
  for (const att of plan.attachments) {
    attachStageHook(att);
  }
  plan.skippedSymlinks = res.skippedSymlinks ?? 0;
  return plan;
}

export function scanImportFolderFiles(files: FileList | File[]): ImportPlan {
  const list = Array.from(files);
  const firstRel = (list[0] as File & { webkitRelativePath?: string })?.webkitRelativePath || '';
  const folderName = firstRel.includes('/') ? firstRel.split('/')[0] : '导入文件夹';
  const hasObsidianMarker = list.some((f) => ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).includes('.obsidian/'));
  return buildPlanFromEntries(
    folderName,
    list.map((file) => ({
      path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
      createdAt: file.lastModified > 0 ? file.lastModified : undefined,
      getText: () => file.text(),
      getArrayBuffer: () => file.arrayBuffer(),
      getBlob: async () => file,
    })),
    { isObsidianVault: hasObsidianMarker },
  );
}

export async function scanImportZipFile(zipFile: File): Promise<ImportPlan> {
  const entries = await readZipEntries(await zipFile.arrayBuffer());
  const dec = new TextDecoder('utf-8');
  const hasObsidianMarker = entries.some((e) => e.name.replace(/\\/g, '/').includes('.obsidian/'));
  return buildPlanFromEntries(
    stemOf(zipFile.name),
    entries.map((entry) => ({
      path: entry.name,
      getText: async () => dec.decode(entry.data),
      getArrayBuffer: async () => entry.data.slice().buffer,
      getBlob: async () => new Blob([entry.data as BlobPart], { type: guessMimeFromExt(extOf(entry.name)) }),
    })),
    { isObsidianVault: hasObsidianMarker },
  );
}

export async function executeImportPlan(
  plan: ImportPlan,
  options: {
    mode: 'new-notebook' | 'current-notebook';
    notebookName?: string;
    selectedSections?: string[];
    signal?: AbortSignal;
    onProgress?: (p: ImportProgress) => void;
  },
): Promise<ImportExecutionResult> {
  const selectedSet = options.selectedSections ? new Set(options.selectedSections) : null;
  const activeSections = selectedSet
    ? plan.sections.filter((s) => selectedSet.has(s.name))
    : plan.sections;
  const activePageCount = activeSections.reduce((sum, s) => sum + s.pages.length, 0);
  if (activePageCount === 0) {
    throw new Error('请至少勾选一个包含可导入文档的分节（支持 .md / .txt / .html / .docx / .canvas）');
  }

  const { signal } = options;
  await useStore.getState().ensureAllBlocksLoaded();
  await db.flush().catch(() => {});
  const resumeAutoSync = pauseAutoSync();
  const resumeHistory = db.suspendHistoryCapture();
  const resumeAutoFlush = db.suspendAutoFlush();
  const resumeIdleLock = suspendIdleLock();
  useStore.getState().setImporting(true);

  const store = useStore.getState();
  let reusedDefaultSectionId: string | null = null;
  let targetNotebookId = store.currentNotebookId ?? '';
  let firstImportedSectionId: string | null = null;
  let firstImportedPageId: string | null = null;
  const warnings: string[] = [];
  if (plan.truncated) {
    warnings.push('所选目录文件数超过 100,000 个扫描上限，部分文件未被扫描到；建议按子文件夹分批迁移。');
  }
  if ((plan.skippedSymlinks ?? 0) > 0) {
    warnings.push(`已出于安全原因跳过 ${plan.skippedSymlinks} 个符号链接（软连接）。`);
  }

  if (options.mode === 'new-notebook') {
    targetNotebookId = store.createNotebook((options.notebookName || plan.sourceName || '导入笔记本').trim());
    const afterNb = useStore.getState();
    const firstSec = afterNb.sections.find((s) => s.notebookId === targetNotebookId);
    if (firstSec) reusedDefaultSectionId = firstSec.id;
  }

  const mediaLookup = buildMediaLookup(plan.media);
  const attachmentLookup = buildMediaLookup(plan.attachments);
  const wikilinkIndex = new Map<string, WikilinkTarget>();
  const registerWikiKey = (rawKey: string | undefined, target: WikilinkTarget) => {
    if (!rawKey) return;
    const key = normalizeWikilinkKey(rawKey);
    if (key && !wikilinkIndex.has(key)) wikilinkIndex.set(key, target);
  };

  interface PassOnePage {
    entry: ImportPageEntry;
    sectionId: string;
    pageId: string;
    rawText?: string;
    preTitle?: string;
    preAliases: string[];
    preCreatedAt?: number;
  }
  const passOnePages: PassOnePage[] = [];
  const totalSteps = Math.max(1, activePageCount * 2);
  let stepCount = 0;
  let cachedChars = 0;
  const MAX_PASS1_SINGLE_CHARS = 64_000;
  const MAX_PASS1_TOTAL_CHARS = 32 * 1024 * 1024;
  let cancelled = false;
  let importedSectionsCount = 0;
  let importedPages = 0;
  let importedMedia = 0;
  let importedAttachments = 0;
  let resolvedWikilinks = 0;
  let importedCanvases = 0;

  const batch = new ImportBatchBuffer(120);
  const pageOrderBySection = new Map<string, number>();
  const nextSectionPageOrder = (secId: string): number => {
    let cur = pageOrderBySection.get(secId);
    if (cur === undefined) {
      cur = useStore.getState().pages
        .filter((p) => p.sectionId === secId)
        .reduce((m, p) => Math.max(m, p.order), 0);
    }
    const next = cur + 1;
    pageOrderBySection.set(secId, next);
    return next;
  };
  const pageZCounter = new Map<string, number>();
  const nextPageZ = (pageId: string): number => {
    const next = (pageZCounter.get(pageId) ?? 0) + 1;
    pageZCounter.set(pageId, next);
    return next;
  };

  const insertAttachmentEntry = async (pageId: string, att: MediaEntry, attY: number) => {
    const curState = useStore.getState();
    const targetPage = curState.pages.find((p) => p.id === pageId);
    const targetSec = targetPage ? curState.sections.find((s) => s.id === targetPage.sectionId) : undefined;
    const pageHasLock = Boolean(targetPage?.lockHash || targetSec?.lockHash);
    const pageLockedNow = Boolean(targetPage && isPageLocked(targetPage, targetSec, curState.unlockedIds));
    const guessedMime = guessMimeFromExt(extOf(att.name));
    if (att.stageToVault && !pageHasLock && !pageLockedNow) {
      const staged = await att.stageToVault();
      const registered = await registerPreStagedFileAsset({
        sha256: staged.sha256,
        ext: staged.ext,
        size: staged.size,
        name: att.name,
        mime: guessedMime,
        targetPageId: pageId,
      });
      if (registered) {
        batch.addBlock(createImportAttachmentBlock(pageId, 48, attY, {
          assetId: registered.id,
          name: att.name,
          size: staged.size,
          mime: registered.mime || guessedMime,
        }, nextPageZ(pageId)));
        return;
      }
    }
    const blob = await att.getBlob();
    const asset = await createFileAsset(blob, att.name, blob.type || guessedMime, { targetPageId: pageId });
    batch.addBlock(createImportAttachmentBlock(pageId, 48, attY, {
      assetId: asset.id,
      name: att.name,
      size: asset.size ?? blob.size,
      mime: asset.mime || blob.type || guessedMime,
    }, nextPageZ(pageId)));
  };

  try {
    // Pass 1: Create sections, nested subfolder parent pages (merging Obsidian Folder Notes), and wikilink index
    for (let secIdx = 0; secIdx < activeSections.length; secIdx += 1) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const secPlan = activeSections[secIdx];
      const currentStore = useStore.getState();
      let sectionId: string;
      if (secIdx === 0 && reusedDefaultSectionId) {
        sectionId = reusedDefaultSectionId;
        currentStore.renameSection(sectionId, secPlan.name);
        const starterPages = useStore.getState().pages.filter((p) => p.sectionId === sectionId);
        if (starterPages.length === 1) {
          const starterBlocks = useStore.getState().blocks.filter((b) => b.pageId === starterPages[0].id);
          if (starterBlocks.length === 0) {
            useStore.getState().deletePage(starterPages[0].id);
          }
        }
      } else {
        sectionId = currentStore.createSection(secPlan.name, { silent: true, skipDefaultPage: true });
      }
      if (!firstImportedSectionId && sectionId) firstImportedSectionId = sectionId;
      if (sectionId) {
        const siblingCount = useStore.getState().sections.filter((s) => s.notebookId === targetNotebookId).length;
        const colorIdx = options.mode === 'new-notebook' ? secIdx : Math.max(0, siblingCount - 1);
        useStore.getState().setSectionColor(sectionId, SECTION_COLORS[colorIdx % SECTION_COLORS.length]);
      }
      importedSectionsCount += 1;

      const folderPageIds = new Map<string, string>();
      const ensureFolderParent = (segments: string[]): string | null => {
        if (segments.length === 0) return null;
        let parentId: string | null = null;
        let pathKey = '';
        for (const seg of segments) {
          pathKey = pathKey ? `${pathKey}/${seg}` : seg;
          let existing = folderPageIds.get(pathKey);
          if (!existing) {
            const folderPage = createImportPage({
              sectionId,
              title: seg,
              order: nextSectionPageOrder(sectionId),
              ...(parentId ? { parentId } : {}),
            });
            batch.addPage(folderPage);
            existing = folderPage.id;
            folderPageIds.set(pathKey, existing);
            if (!firstImportedPageId && existing) firstImportedPageId = existing;
          }
          parentId = existing;
        }
        return parentId;
      };

      for (const pageEntry of secPlan.pages) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
        stepCount += 1;
        options.onProgress?.({
          current: stepCount,
          total: totalSteps,
          phase: '构建目录与双链索引',
          detail: `${secPlan.name} / ${pageEntry.title}`,
        });

        let rawText: string | undefined;
        let preTitle: string | undefined;
        let preAliases: string[] = [];
        let preCreatedAt: number | undefined;
        if (pageEntry.ext === 'md' || pageEntry.ext === 'markdown') {
          try {
            const fetched = await pageEntry.getText();
            const fm = parseYamlFrontmatter(fetched);
            preTitle = fm.title;
            preAliases = fm.aliases;
            preCreatedAt = fm.createdAt;
            if (fetched.length <= MAX_PASS1_SINGLE_CHARS && cachedChars + fetched.length <= MAX_PASS1_TOTAL_CHARS) {
              rawText = fetched;
              cachedChars += fetched.length;
            }
          } catch {
            rawText = undefined;
          }
        }

        const finalTitle = preTitle || pageEntry.title;
        const lastFolder = pageEntry.folderSegments[pageEntry.folderSegments.length - 1];
        const isFolderNote = Boolean(
          lastFolder
          && (lastFolder.toLowerCase() === finalTitle.toLowerCase()
            || lastFolder.toLowerCase() === pageEntry.rawStem.toLowerCase()),
        );

        const createdAt = preCreatedAt ?? pageEntry.createdAt;
        let pageId: string;
        if (isFolderNote) {
          // Merge Obsidian Folder Note (`Project/Project.md`) directly into its folder parent page
          const folderId = ensureFolderParent(pageEntry.folderSegments);
          if (folderId) {
            pageId = folderId;
            const patch: Partial<import('./types.ts').Page> = {};
            if (preTitle) patch.title = finalTitle;
            if (typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 0) patch.createdAt = createdAt;
            if (Object.keys(patch).length > 0) batch.patchPage(pageId, patch);
          } else {
            const pg = createImportPage({ sectionId, title: finalTitle, order: nextSectionPageOrder(sectionId), createdAt });
            batch.addPage(pg);
            pageId = pg.id;
          }
        } else {
          const parentPageId = ensureFolderParent(pageEntry.folderSegments);
          const pg = createImportPage({
            sectionId,
            title: finalTitle,
            order: nextSectionPageOrder(sectionId),
            ...(parentPageId ? { parentId: parentPageId } : {}),
            createdAt,
          });
          batch.addPage(pg);
          pageId = pg.id;
        }

        if (pageId) {
          if (!firstImportedPageId) firstImportedPageId = pageId;
          const target: WikilinkTarget = { pageId, title: finalTitle };
          registerWikiKey(pageEntry.path, target);
          registerWikiKey(pageEntry.rawStem, target);
          registerWikiKey(pageEntry.title, target);
          registerWikiKey(finalTitle, target);
          for (const alias of preAliases) registerWikiKey(alias, target);
          passOnePages.push({ entry: pageEntry, sectionId, pageId, rawText, preTitle, preAliases, preCreatedAt });
        }
        await batch.maybeFlush();
      }
      if (cancelled) break;
    }
    // Ensure all Pass-1 pages exist in Zustand before Pass-2 resolves lock status & assets.
    await batch.flush();

    // Pass 2: Convert content with resolved wikilinks, images, attachments, and `.canvas` whiteboards
    for (const item of passOnePages) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const pageEntry = item.entry;
      stepCount += 1;
      options.onProgress?.({
        current: stepCount,
        total: totalSteps,
        phase: '转换正文、图片与双链',
        detail: pageEntry.title,
      });

      try {
        if (pageEntry.ext === 'canvas') {
          const raw = await pageEntry.getText();
          const canvasData = parseObsidianCanvasJson(raw);
          let placed = 0;
          const nodeIdToBlockId = new Map<string, string>();
          for (const node of canvasData.blocks) {
            if (node.kind === 'text' && node.text) {
              const converted = await convertMarkdownWithMedia(node.text, pageEntry.path, mediaLookup, attachmentLookup, wikilinkIndex, item.pageId);
              const blk = createImportTextBlock(item.pageId, node.x, node.y, converted.html || '<p><br></p>', nextPageZ(item.pageId), {
                precisePosition: true,
                width: node.width,
                bg: node.bg ?? 'card',
              });
              batch.addBlock(blk);
              if (node.sourceNodeId) nodeIdToBlockId.set(node.sourceNodeId, blk.id);
              importedMedia += converted.mediaUsed;
              resolvedWikilinks += converted.wikilinkCount;
              let attY = node.y + (node.height ?? 180) + 16;
              for (const att of converted.attachments) {
                try {
                  await insertAttachmentEntry(item.pageId, att, attY);
                  attY += 92;
                  importedAttachments += 1;
                } catch {
                  warnings.push(`白板附件「${att.name}」读取失败（页面：${pageEntry.title}）`);
                }
              }
              placed += 1;
            } else if (node.kind === 'link' && node.url) {
              const safeUrl = sanitizeCanvasExternalUrl(node.url);
              const rawLinkHtml = safeUrl
                ? `<p><a class="external-link" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safeUrl)}</a></p>`
                : `<p>${escapeHtml(node.url)}</p>`;
              const linkHtml = sanitizeHtml(rawLinkHtml);
              const blk = createImportTextBlock(item.pageId, node.x, node.y, linkHtml, nextPageZ(item.pageId), {
                precisePosition: true,
                width: node.width,
                bg: node.bg ?? 'card',
              });
              batch.addBlock(blk);
              if (node.sourceNodeId) nodeIdToBlockId.set(node.sourceNodeId, blk.id);
              placed += 1;
            } else if (node.kind === 'file' && node.file) {
              const baseDir = pageEntry.path.includes('/') ? pageEntry.path.slice(0, pageEntry.path.lastIndexOf('/')) : '';
              const cleanFile = stripObsidianFragment(node.file);
              const ext = extOf(cleanFile);
              if (IMAGE_EXTS.has(ext)) {
                const assetId = await resolveMediaToAssetId(mediaLookup, baseDir, cleanFile, item.pageId);
                if (assetId) {
                  const blk = createImportTextBlock(
                    item.pageId,
                    node.x,
                    node.y,
                    `<img class="inline-image" data-asset-id="${escapeHtml(assetId)}" alt="${escapeHtml(cleanFile)}" style="max-width:100%" />`,
                    nextPageZ(item.pageId),
                    { precisePosition: true, width: node.width, bg: node.bg ?? 'card' },
                  );
                  batch.addBlock(blk);
                  if (node.sourceNodeId) nodeIdToBlockId.set(node.sourceNodeId, blk.id);
                  importedMedia += 1;
                  placed += 1;
                  continue;
                }
              }
              const wikiHit = lookupWikilinkTarget(cleanFile, wikilinkIndex, baseDir);
              if (wikiHit) {
                const blk = createImportLinkBlock(item.pageId, node.x, node.y, wikiHit.pageId, wikiHit.title, nextPageZ(item.pageId), {
                  width: node.width,
                  bg: node.bg ?? 'card',
                });
                batch.addBlock(blk);
                if (node.sourceNodeId) nodeIdToBlockId.set(node.sourceNodeId, blk.id);
                resolvedWikilinks += 1;
                placed += 1;
              } else {
                const att = findMediaEntry(attachmentLookup, baseDir, cleanFile);
                if (att) {
                  await insertAttachmentEntry(item.pageId, att, node.y);
                  importedAttachments += 1;
                  placed += 1;
                }
              }
            }
          }
          const importedConnectors = canvasData.edges
            .map((edge, idx) => {
              const fromBlockId = nodeIdToBlockId.get(edge.fromNode);
              const toBlockId = nodeIdToBlockId.get(edge.toNode);
              if (!fromBlockId || !toBlockId || fromBlockId === toBlockId) return null;
              return {
                id: edge.id ? `con_${edge.id}` : `con_imp_${idx}_${fromBlockId.slice(-4)}`,
                fromBlockId,
                fromSide: edge.fromSide,
                toBlockId,
                toSide: edge.toSide,
                ...(edge.label ? { label: edge.label } : {}),
                ...(edge.color ? { color: edge.color } : {}),
                ...(edge.startArrow ? { startArrow: true } : {}),
                endArrow: edge.endArrow,
              };
            })
            .filter((c): c is NonNullable<typeof c> => Boolean(c));
          if (importedConnectors.length > 0) {
            batch.patchPage(item.pageId, { connectors: importedConnectors });
          }
          if (placed === 0) {
            batch.addBlock(createImportTextBlock(item.pageId, 48, 36, '<p>（空白 Canvas 白板）</p>', nextPageZ(item.pageId)));
          }
          importedCanvases += 1;
          importedPages += 1;
          await batch.maybeFlush();
          continue;
        }

        let html = '';
        let tags: string[] = [];
        let pageAttachments: MediaEntry[] = [];

        if (pageEntry.ext === 'docx') {
          const parsed = await parseDocxBufferToHtml(await pageEntry.getArrayBuffer(), item.pageId);
          html = parsed.html;
          importedMedia += parsed.mediaUsed;
        } else if (pageEntry.ext === 'md' || pageEntry.ext === 'markdown') {
          const raw = item.rawText ?? await pageEntry.getText();
          item.rawText = undefined;
          const parsed = await convertMarkdownWithMedia(raw, pageEntry.path, mediaLookup, attachmentLookup, wikilinkIndex, item.pageId);
          tags = parsed.tags;
          html = parsed.html;
          pageAttachments = parsed.attachments;
          importedMedia += parsed.mediaUsed;
          resolvedWikilinks += parsed.wikilinkCount;
        } else if (pageEntry.ext === 'html' || pageEntry.ext === 'htm') {
          const baseDir = pageEntry.path.includes('/') ? pageEntry.path.slice(0, pageEntry.path.lastIndexOf('/')) : '';
          const parsed = await sanitizeImportedHtmlDocument(await pageEntry.getText(), baseDir, mediaLookup, item.pageId);
          html = parsed.html;
          importedMedia += parsed.mediaUsed;
        } else {
          html = textToHtml(await pageEntry.getText()).html;
        }

        const hasMeaningfulHtml = Boolean(
          html
          && (/<(?:img|table|svg|pre|blockquote|hr)\b|class="[^"]*(?:inline-equation|callout-box|toggle-box)/i.test(html)
            || html.replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, '').trim().length > 0),
        );
        if (hasMeaningfulHtml || pageAttachments.length === 0) {
          batch.addBlock(createImportTextBlock(item.pageId, 48, 36, html || '<p><br></p>', nextPageZ(item.pageId)));
        }
        if (tags.length > 0) {
          batch.patchPage(item.pageId, { tags: Array.from(new Set(tags)) });
        }

        // Place embedded non-image Obsidian attachments below estimated content height so they never overlap text
        let attY = hasMeaningfulHtml ? 36 + estimateHtmlBlockHeight(html) + 28 : 36;
        for (const att of pageAttachments) {
          try {
            await insertAttachmentEntry(item.pageId, att, attY);
            attY += 92;
            importedAttachments += 1;
          } catch {
            warnings.push(`附件「${att.name}」读取失败（页面：${pageEntry.title}）`);
          }
        }
        importedPages += 1;
        await batch.maybeFlush();
      } catch (err) {
        item.rawText = undefined;
        warnings.push(`页面「${pageEntry.title}」解析异常：${err instanceof Error ? err.message : String(err)}`);
        batch.addBlock(createImportTextBlock(item.pageId, 48, 36, '<p>（该文件内容解析失败）</p>', nextPageZ(item.pageId)));
      }
    }
  } finally {
    await batch.flush().catch(() => {});
    useStore.getState().setImporting(false);
    resumeAutoFlush();
    await db.flush().catch(() => {});
    resumeIdleLock();
    resumeHistory();
    resumeAutoSync();
  }

  if (firstImportedPageId) {
    useStore.getState().selectPage(firstImportedPageId);
  } else if (firstImportedSectionId) {
    useStore.getState().selectSection(firstImportedSectionId);
  }

  if (cancelled) {
    warnings.push('导入已手动停止，已导入的页面与图片均已安全保存');
  }

  return {
    sectionCount: importedSectionsCount,
    pageCount: importedPages,
    mediaCount: importedMedia,
    attachmentCount: importedAttachments,
    wikilinkCount: resolvedWikilinks,
    canvasCount: importedCanvases,
    cancelled,
    warnings,
  };
}
