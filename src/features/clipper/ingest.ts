import {
  WEB_CLIP_DEFAULT_SECTION,
  type WebClipAsset,
  type WebClipIngestResult,
  type WebClipPayload,
  type WebClipTargetActions,
} from './types.ts';

const MAX_CLIP_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_EMBEDDED_IMAGE_CHARS = 28 * 1024 * 1024;
const CLIP_BLOCK_X = 48;
const CLIP_BLOCK_WIDTH = 820;
const FULL_PAGE_CLIP_BLOCK_WIDTH = 1080;
const ALLOWED_CLIP_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
  'image/svg+xml',
]);

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function defaultSanitize(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

/**
 * Validates and normalizes an incoming browser extension web-clip payload.
 * Only http:// and https:// source URLs are accepted.
 */
export function validateWebClipPayload(raw: unknown): WebClipPayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('无效的网页剪辑载荷');
  }
  const obj = raw as Record<string, unknown>;
  const rawUrl = typeof obj.url === 'string' ? obj.url.trim() : '';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('网页剪辑缺少有效的来源 URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不支持的剪辑来源协议：${parsed.protocol}`);
  }

  const mode = obj.mode;
  const normalizedMode =
    mode === 'article' || mode === 'selection' || mode === 'region' || mode === 'bookmark' || mode === 'full-page'
      ? mode
      : 'article';
  const title = typeof obj.title === 'string' && obj.title.trim()
    ? obj.title.trim().slice(0, 200)
    : parsed.hostname;
  const tags = Array.isArray(obj.tags)
    ? obj.tags
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim().slice(0, 40))
        .slice(0, 20)
    : undefined;
  const assets = Array.isArray(obj.assets)
    ? obj.assets
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .map((a): WebClipAsset | null => {
          const url = typeof a.url === 'string' ? a.url.trim() : '';
          if (!url) return null;
          return {
            url,
            ...(typeof a.mime === 'string' && a.mime.trim() ? { mime: a.mime.trim() } : {}),
            ...(
              typeof a.dataUrl === 'string'
              && a.dataUrl.startsWith('data:image/')
              && a.dataUrl.length <= MAX_EMBEDDED_IMAGE_CHARS
                ? { dataUrl: a.dataUrl }
                : {}
            ),
            ...(typeof a.alt === 'string' && a.alt.trim() ? { alt: a.alt.trim().slice(0, 120) } : {}),
          };
        })
        .filter((a): a is WebClipAsset => a !== null)
        .slice(0, 200)
    : undefined;

  return {
    ...(typeof obj.clipId === 'string' && obj.clipId.trim() ? { clipId: obj.clipId.trim().slice(0, 120) } : {}),
    url: parsed.href,
    title,
    mode: normalizedMode,
    ...(typeof obj.html === 'string' ? { html: obj.html } : {}),
    ...(typeof obj.markdown === 'string' ? { markdown: obj.markdown } : {}),
    ...(typeof obj.excerpt === 'string' && obj.excerpt.trim() ? { excerpt: obj.excerpt.trim().slice(0, 600) } : {}),
    ...(typeof obj.siteName === 'string' && obj.siteName.trim() ? { siteName: obj.siteName.trim().slice(0, 80) } : {}),
    ...(typeof obj.author === 'string' && obj.author.trim() ? { author: obj.author.trim().slice(0, 80) } : {}),
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(assets && assets.length > 0 ? { assets } : {}),
    ...(
      typeof obj.screenshotDataUrl === 'string'
      && obj.screenshotDataUrl.startsWith('data:image/')
      && obj.screenshotDataUrl.length <= MAX_EMBEDDED_IMAGE_CHARS
      ? { screenshotDataUrl: obj.screenshotDataUrl }
      : {}
    ),
    clippedAt: typeof obj.clippedAt === 'number' && Number.isFinite(obj.clippedAt) ? obj.clippedAt : Date.now(),
    ...(typeof obj.targetNotebookId === 'string' && obj.targetNotebookId.trim() ? { targetNotebookId: obj.targetNotebookId.trim() } : {}),
    ...(typeof obj.targetSectionId === 'string' && obj.targetSectionId.trim() ? { targetSectionId: obj.targetSectionId.trim() } : {}),
    ...(typeof obj.targetPageId === 'string' && obj.targetPageId.trim() ? { targetPageId: obj.targetPageId.trim() } : {}),
    ...(typeof obj.appendToCurrentPage === 'boolean' ? { appendToCurrentPage: obj.appendToCurrentPage } : {}),
  };
}

const MODE_LABELS: Record<WebClipPayload['mode'], string> = {
  article: '文章正文',
  selection: '划词 / 选区',
  region: '区域截图',
  bookmark: '网页书签',
  'full-page': '整页截图',
};

/** Builds a clean, XSS-safe metadata header block for a clipped webpage. */
export function buildWebClipHeaderHtml(payload: WebClipPayload): string {
  const safeUrl = escapeHtmlText(payload.url);
  const safeTitle = escapeHtmlText(payload.title);
  const timeText = new Date(payload.clippedAt).toLocaleString('zh-CN');
  const metaParts = [
    payload.siteName ? escapeHtmlText(payload.siteName) : '',
    payload.author ? `作者：${escapeHtmlText(payload.author)}` : '',
    `模式：${MODE_LABELS[payload.mode]}`,
    `剪辑时间：${escapeHtmlText(timeText)}`,
  ].filter(Boolean);
  const tagsLine = payload.tags?.length
    ? `<p>标签：${payload.tags.map((t) => `#${escapeHtmlText(t)}`).join(' ')}</p>`
    : '';
  return [
    `<div class="callout-box" data-callout="info">`,
    `<div class="callout-head">网页剪辑</div>`,
    `<div class="callout-body">`,
    `<p><a class="external-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeTitle}</a></p>`,
    `<p>来源：<a class="external-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a></p>`,
    `<p>${metaParts.join(' · ')}</p>`,
    tagsLine,
    `</div>`,
    `</div>`,
  ].filter(Boolean).join('');
}

export function dataUrlToImageBlob(dataUrl: string): Blob | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const mime = match[1].toLowerCase();
  if (!ALLOWED_CLIP_IMAGE_MIMES.has(mime)) return null;
  const base64 = match[2].replace(/\s+/g, '');
  const approxBytes = Math.floor((base64.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > MAX_CLIP_IMAGE_BYTES) return null;
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime === 'image/jpg' ? 'image/jpeg' : mime });
}

interface TargetResolution {
  pageId?: string;
  sectionId?: string;
  error?: string;
  skippedReason?: 'target-locked' | 'target-missing' | 'target-notebook-mismatch';
}

function resolveClipTarget(payload: WebClipPayload, actions: WebClipTargetActions): TargetResolution {
  const unlocked = new Set(actions.unlockedIds ?? []);
  const sections = actions.sections ?? [];
  const pages = actions.pages ?? [];

  if (payload.appendToCurrentPage) {
    const pageId = payload.targetPageId ?? actions.currentPageId;
    if (!pageId) return { error: '当前没有可追加的目标页面', skippedReason: 'target-missing' };
    const page = pages.find((p) => p.id === pageId);
    if (!page) return { error: '原目标页面已不存在，无法追加保存', skippedReason: 'target-missing' };
    const section = sections.find((s) => s.id === page.sectionId);
    if (!section) return { error: '原目标页面的分节已不存在', skippedReason: 'target-missing' };
    if ((page.lockHash && !unlocked.has(page.id)) || (section?.lockHash && !unlocked.has(section.id))) {
      return { error: '目标页面或所在分节已密码锁定，请先在星月笔记中解锁后再剪辑', skippedReason: 'target-locked' };
    }
    return { pageId, sectionId: page.sectionId };
  }

  const targetSectionId =
    payload.targetSectionId && payload.targetSectionId !== WEB_CLIP_DEFAULT_SECTION
      ? payload.targetSectionId
      : undefined;
  if (targetSectionId) {
    const section = sections.find((s) => s.id === targetSectionId);
    if (!section) return { error: '目标分节已不存在，请重新选择保存位置', skippedReason: 'target-missing' };
    if (payload.targetNotebookId && section.notebookId !== payload.targetNotebookId) {
      return { error: '目标分节不属于所选笔记本，请重新选择保存位置', skippedReason: 'target-notebook-mismatch' };
    }
    if (section.lockHash && !unlocked.has(section.id)) {
      return { error: '目标分节已密码锁定，请先在星月笔记中解锁后再剪辑', skippedReason: 'target-locked' };
    }
    return { sectionId: targetSectionId };
  }

  if (actions.ensureClipSection) {
    const ensured = actions.ensureClipSection(payload.targetNotebookId);
    if (!ensured) {
      return { error: '无法定位或自动创建「网页剪辑」分节，请重试', skippedReason: 'target-missing' };
    }
    if (ensured.lockHash && !unlocked.has(ensured.id)) {
      return { error: '「网页剪辑」分节已密码锁定，请先在星月笔记中解锁后再剪辑', skippedReason: 'target-locked' };
    }
    return { sectionId: ensured.id };
  }

  if (payload.targetNotebookId) {
    const section = sections.find((s) => s.notebookId === payload.targetNotebookId);
    if (!section) return { error: '所选笔记本没有可用分节，请重新选择保存位置', skippedReason: 'target-missing' };
    if (section.lockHash && !unlocked.has(section.id)) {
      return { error: '目标分节已密码锁定，请先在星月笔记中解锁后再剪辑', skippedReason: 'target-locked' };
    }
    return { sectionId: section.id };
  }

  const currentSection = actions.currentSectionId
    ? sections.find((s) => s.id === actions.currentSectionId)
    : undefined;
  if (currentSection?.lockHash && !unlocked.has(currentSection.id)) {
    return { error: '当前分节已密码锁定，请先在星月笔记中解锁后再剪辑', skippedReason: 'target-locked' };
  }
  return { sectionId: currentSection?.id };
}

function resolveStartY(payload: WebClipPayload, pageId: string, actions: WebClipTargetActions, baseY = 80): number {
  if (!payload.appendToCurrentPage || !actions.blocks?.length) return baseY;
  const pageBlocks = actions.blocks.filter((b) => b.pageId === pageId);
  if (pageBlocks.length === 0) return baseY;
  const bottom = pageBlocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 160)), 0);
  return Math.max(baseY, Math.round(bottom + 32));
}

function normalizeImageAssetLinks(html: string, assetByUrl: Map<string, string>): string {
  if (assetByUrl.size === 0) return html;
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    const root = doc.body.firstElementChild;
    if (!root) return html;
    root.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      const src = img.getAttribute('src') ?? '';
      const assetId = assetByUrl.get(src);
      if (!assetId) return;
      img.setAttribute('data-asset-id', assetId);
      img.removeAttribute('src');
    });
    return root.innerHTML;
  }
  let rewritten = html;
  for (const [src, assetId] of assetByUrl.entries()) {
    const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rewritten = rewritten.replace(new RegExp(`(<img\\b[^>]*?)\\ssrc=["']${escaped}["']`, 'gi'), `$1 data-asset-id="${assetId}"`);
  }
  return rewritten;
}

export interface IngestWebClipOptions {
  seenClipIds?: Set<string>;
  sanitizeHtml?: (html: string) => string;
  markdownToHtml?: (markdown: string) => string;
  baseY?: number;
}

type PreparedClip =
  | { earlyResult: WebClipIngestResult }
  | {
      payload: WebClipPayload;
      pageId: string;
      startY: number;
      sanitize: (html: string) => string;
      headerHtml: string;
    };

function prepareClipTarget(
  rawPayload: unknown,
  actions: WebClipTargetActions,
  options: IngestWebClipOptions,
): PreparedClip {
  const payload = validateWebClipPayload(rawPayload);
  const target = resolveClipTarget(payload, actions);
  if (target.error) {
    actions.notify?.(target.error);
    return { earlyResult: { ok: false, blockIds: [], skippedReason: target.skippedReason, error: target.error } };
  }

  if (payload.clipId && options.seenClipIds) {
    if (options.seenClipIds.has(payload.clipId)) {
      return { earlyResult: { ok: true, blockIds: [], deduplicated: true, skippedReason: 'duplicate-clip-id' } };
    }
  }

  let pageId = payload.appendToCurrentPage ? target.pageId ?? null : null;
  if (!pageId) {
    pageId = actions.createPage(target.sectionId, payload.title);
    if (!pageId) {
      return {
        earlyResult: { ok: false, blockIds: [], skippedReason: 'create-page-failed', error: '无法创建目标笔记页面' },
      };
    }
  } else {
    actions.selectPage(pageId);
  }

  const sanitize = options.sanitizeHtml ?? defaultSanitize;
  const headerHtml = sanitize(buildWebClipHeaderHtml(payload));
  const startY = resolveStartY(payload, pageId, actions, options.baseY ?? 48);
  return { payload, pageId, startY, sanitize, headerHtml };
}

function buildBodyHtml(
  payload: WebClipPayload,
  sanitize: (html: string) => string,
  options: IngestWebClipOptions,
  assetByUrl: Map<string, string>,
): string {
  if (payload.html && payload.html.trim()) {
    // Sanitize before swapping src -> data-asset-id because sanitizeHtml drops <img> without src.
    return normalizeImageAssetLinks(sanitize(payload.html), assetByUrl);
  }
  if (payload.markdown && payload.markdown.trim()) {
    return options.markdownToHtml
      ? normalizeImageAssetLinks(sanitize(options.markdownToHtml(payload.markdown)), assetByUrl)
      : `<pre class="code-block" data-lang="markdown"><code>${escapeHtmlText(payload.markdown)}</code></pre>`;
  }
  return '';
}

/**
 * Pure synchronous ingestion pipeline that converts a validated WebClipPayload into
 * a unified wide notebook block via injected store actions.
 */
export function ingestWebClip(
  rawPayload: unknown,
  actions: WebClipTargetActions,
  options: IngestWebClipOptions = {},
): WebClipIngestResult {
  const prep = prepareClipTarget(rawPayload, actions, options);
  if ('earlyResult' in prep) return prep.earlyResult;

  const { payload, pageId, startY, sanitize, headerHtml } = prep;
  const bodyHtml = buildBodyHtml(payload, sanitize, options, new Map());
  const combinedHtml = bodyHtml.trim() ? `${headerHtml}${bodyHtml}` : headerHtml;
  const blockId = actions.addTextBlock(pageId, CLIP_BLOCK_X, startY, combinedHtml, {
    focus: false,
    width: CLIP_BLOCK_WIDTH,
  });
  if (!blockId) {
    return { ok: false, pageId, blockIds: [], error: '内容块创建失败，请重试', skippedReason: 'write-failed' };
  }
  const blockIds = [blockId];
  if (payload.clipId) options.seenClipIds?.add(payload.clipId);

  actions.notify?.(`已导入网页剪辑：${payload.title}`);
  return { ok: true, pageId, blockIds };
}

/**
 * Full async ingestion pipeline that stores downloaded images and region screenshots
 * as offline local assets (`createAsset` / `addImageBlock`) before inserting blocks.
 */
export async function ingestWebClipAsync(
  rawPayload: unknown,
  actions: WebClipTargetActions,
  options: IngestWebClipOptions = {},
): Promise<WebClipIngestResult> {
  const prep = prepareClipTarget(rawPayload, actions, options);
  if ('earlyResult' in prep) return prep.earlyResult;

  const { payload, pageId, startY, sanitize, headerHtml } = prep;
  const blockIds: string[] = [];
  let assetCount = 0;
  let missingAssetCount = 0;

  if (payload.mode === 'region' && (payload.screenshotDataUrl || payload.assets?.[0]?.dataUrl)) {
    const rawDataUrl = payload.screenshotDataUrl ?? payload.assets?.[0]?.dataUrl ?? '';
    const blob = dataUrlToImageBlob(rawDataUrl);
    if (!blob || (!actions.createImageAsset && !actions.addImageBlock)) {
      return { ok: false, pageId, blockIds: [], error: '截图图片无效或无法保存为本地图片，请重试', skippedReason: 'asset-write-failed', missingAssetCount: 1 };
    }
    const blockedBeforeHeader = actions.checkWriteAllowed?.(pageId);
    if (blockedBeforeHeader) {
      return { ok: false, pageId, blockIds: [], error: blockedBeforeHeader, skippedReason: blockedBeforeHeader.includes('锁') ? 'target-locked' : 'target-missing' };
    }
    if (actions.createImageAsset) {
      let assetId = '';
      try {
        const asset = await actions.createImageAsset(blob, `${payload.title}.png`);
        assetId = asset.id;
      } catch {
        assetId = '';
      }
      if (!assetId) {
        return { ok: false, pageId, blockIds: [], error: '截图图片写入失败，请检查存储空间后重试', skippedReason: 'asset-write-failed', missingAssetCount: 1 };
      }
      const blockedBeforeWrite = actions.checkWriteAllowed?.(pageId);
      if (blockedBeforeWrite) {
        return { ok: false, pageId, blockIds: [], error: blockedBeforeWrite, skippedReason: blockedBeforeWrite.includes('锁') ? 'target-locked' : 'target-missing' };
      }
      const inlineImgHtml = `<p><img data-asset-id="${escapeHtmlText(assetId)}" alt="${escapeHtmlText(payload.title)}" /></p>`;
      const blockId = actions.addTextBlock(pageId, CLIP_BLOCK_X, startY, `${headerHtml}${inlineImgHtml}`, {
        focus: false,
        width: CLIP_BLOCK_WIDTH,
      });
      if (!blockId) {
        return { ok: false, pageId, blockIds: [], error: '截图内容块创建失败，请重试', skippedReason: 'write-failed', missingAssetCount: 1 };
      }
      blockIds.push(blockId);
      assetCount += 1;
      if (payload.clipId) options.seenClipIds?.add(payload.clipId);
      actions.notify?.(`已保存区域截图剪辑：${payload.title}`);
      return { ok: true, pageId, blockIds, assetCount };
    }
    const headerId = actions.addTextBlock(pageId, CLIP_BLOCK_X, startY, headerHtml, {
      focus: false,
      width: CLIP_BLOCK_WIDTH,
    });
    if (headerId) blockIds.push(headerId);
    if (!headerId) {
      return { ok: false, pageId, blockIds: [], error: '截图标题块创建失败，请重试', skippedReason: 'write-failed', missingAssetCount: 1 };
    }
    const blockedBeforeImage = actions.checkWriteAllowed?.(pageId);
    if (blockedBeforeImage) {
      actions.deleteBlocks?.([headerId]);
      return { ok: false, pageId, blockIds: [], error: blockedBeforeImage, skippedReason: blockedBeforeImage.includes('锁') ? 'target-locked' : 'target-missing' };
    }
    const measuredHeader = actions.getBlockHeight?.(headerId);
    const imageY = startY + (measuredHeader && measuredHeader > 0 ? measuredHeader + 24 : 210);
    const imgBlockId = await actions.addImageBlock!(pageId, CLIP_BLOCK_X, imageY, blob, `${payload.title}.png`);
    if (!imgBlockId) {
      actions.deleteBlocks?.([headerId]);
      return { ok: false, pageId, blockIds: [], error: '截图图片写入失败，请检查存储空间后重试', skippedReason: 'asset-write-failed', missingAssetCount: 1 };
    }
    blockIds.push(imgBlockId);
    assetCount += 1;
    if (payload.clipId) options.seenClipIds?.add(payload.clipId);
    actions.notify?.(`已保存区域截图剪辑：${payload.title}`);
    return { ok: true, pageId, blockIds, assetCount };
  }

  if (payload.mode === 'full-page' && (payload.screenshotDataUrl || payload.assets?.some((a) => Boolean(a.dataUrl)))) {
    const rawSlices = payload.assets?.filter((a) => Boolean(a.dataUrl)).map((a, idx) => ({
      dataUrl: a.dataUrl!,
      alt: a.alt || `${payload.title} (${idx + 1})`,
    })) ?? (payload.screenshotDataUrl ? [{ dataUrl: payload.screenshotDataUrl, alt: payload.title }] : []);

    const blobs: Array<{ blob: Blob; alt: string }> = [];
    for (const slice of rawSlices) {
      const blob = dataUrlToImageBlob(slice.dataUrl);
      if (blob) blobs.push({ blob, alt: slice.alt });
      else missingAssetCount += 1;
    }
    if (blobs.length === 0 || (!actions.createImageAsset && !actions.addImageBlock)) {
      return { ok: false, pageId, blockIds: [], error: '整页截图无效或无法保存为本地图片，请重试', skippedReason: 'asset-write-failed', missingAssetCount: Math.max(1, missingAssetCount) };
    }
    const blockedBeforeHeader = actions.checkWriteAllowed?.(pageId);
    if (blockedBeforeHeader) {
      return { ok: false, pageId, blockIds: [], error: blockedBeforeHeader, skippedReason: blockedBeforeHeader.includes('锁') ? 'target-locked' : 'target-missing' };
    }
    if (actions.createImageAsset) {
      const imgTags: string[] = [];
      for (let idx = 0; idx < blobs.length; idx += 1) {
        const { blob, alt } = blobs[idx];
        const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png';
        try {
          const asset = await actions.createImageAsset(blob, `${payload.title}-page-${idx + 1}.${ext}`);
          imgTags.push(`<p><img data-asset-id="${escapeHtmlText(asset.id)}" alt="${escapeHtmlText(alt)}" /></p>`);
          assetCount += 1;
        } catch {
          missingAssetCount += 1;
        }
      }
      if (imgTags.length === 0) {
        return { ok: false, pageId, blockIds: [], error: '整页截图写入失败，请检查存储空间后重试', skippedReason: 'asset-write-failed', missingAssetCount };
      }
      const blockedBeforeWrite = actions.checkWriteAllowed?.(pageId);
      if (blockedBeforeWrite) {
        return { ok: false, pageId, blockIds: [], error: blockedBeforeWrite, skippedReason: blockedBeforeWrite.includes('锁') ? 'target-locked' : 'target-missing' };
      }
      const blockId = actions.addTextBlock(pageId, CLIP_BLOCK_X, startY, `${headerHtml}${imgTags.join('')}`, {
        focus: false,
        width: FULL_PAGE_CLIP_BLOCK_WIDTH,
      });
      if (!blockId) {
        return { ok: false, pageId, blockIds: [], error: '整页截图内容块创建失败，请重试', skippedReason: 'write-failed', missingAssetCount };
      }
      blockIds.push(blockId);
      if (payload.clipId) options.seenClipIds?.add(payload.clipId);
      const countText = assetCount > 1 ? `（共 ${assetCount} 页）` : '';
      actions.notify?.(`已保存整页截图：${payload.title}${countText}`);
      return { ok: true, pageId, blockIds, assetCount, missingAssetCount };
    }
    const headerId = actions.addTextBlock(pageId, CLIP_BLOCK_X, startY, headerHtml, {
      focus: false,
      width: FULL_PAGE_CLIP_BLOCK_WIDTH,
    });
    if (!headerId) {
      return { ok: false, pageId, blockIds: [], error: '整页截图标题块创建失败，请重试', skippedReason: 'write-failed', missingAssetCount: blobs.length };
    }
    blockIds.push(headerId);
    const measuredHeader = actions.getBlockHeight?.(headerId);
    let nextY = startY + (measuredHeader && measuredHeader > 0 ? measuredHeader + 24 : 210);
    for (let idx = 0; idx < blobs.length; idx += 1) {
      const { blob } = blobs[idx];
      const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png';
      const blockedBeforeImg = actions.checkWriteAllowed?.(pageId);
      if (blockedBeforeImg) {
        actions.deleteBlocks?.(blockIds);
        return { ok: false, pageId, blockIds: [], error: blockedBeforeImg, skippedReason: blockedBeforeImg.includes('锁') ? 'target-locked' : 'target-missing' };
      }
      const imgBlockId = await actions.addImageBlock!(pageId, CLIP_BLOCK_X, nextY, blob, `${payload.title}-page-${idx + 1}.${ext}`);
      if (!imgBlockId) {
        missingAssetCount += 1;
        continue;
      }
      blockIds.push(imgBlockId);
      assetCount += 1;
      const measuredImg = actions.getBlockHeight?.(imgBlockId);
      nextY += measuredImg && measuredImg > 0 ? measuredImg + 20 : 640;
    }
    if (assetCount === 0) {
      actions.deleteBlocks?.(blockIds);
      return { ok: false, pageId, blockIds: [], error: '整页截图写入失败，请检查存储空间后重试', skippedReason: 'asset-write-failed', missingAssetCount };
    }
    if (payload.clipId) options.seenClipIds?.add(payload.clipId);
    const countText = assetCount > 1 ? `（共 ${assetCount} 页）` : '';
    actions.notify?.(`已保存整页截图：${payload.title}${countText}`);
    return { ok: true, pageId, blockIds, assetCount, missingAssetCount };
  }

  const assetByUrl = new Map<string, string>();
  if (payload.assets?.length && actions.createImageAsset) {
    for (const item of payload.assets) {
      if (!item.dataUrl || assetByUrl.has(item.url)) continue;
      const blob = dataUrlToImageBlob(item.dataUrl);
      if (!blob) {
        missingAssetCount += 1;
        continue;
      }
      try {
        const asset = await actions.createImageAsset(blob, item.alt || 'web-clip-image');
        assetByUrl.set(item.url, asset.id);
        assetCount += 1;
      } catch {
        /* Keep original URL if decoding fails */
        missingAssetCount += 1;
      }
    }
  }

  const bodyHtml = buildBodyHtml(payload, sanitize, options, assetByUrl);
  const blockedBeforeWrite = actions.checkWriteAllowed?.(pageId);
  if (blockedBeforeWrite) {
    return {
      ok: false,
      pageId,
      blockIds,
      error: blockedBeforeWrite,
      skippedReason: blockedBeforeWrite.includes('锁') ? 'target-locked' : 'target-missing',
      assetCount,
      missingAssetCount,
    };
  }
  const combinedHtml = bodyHtml.trim() ? `${headerHtml}${bodyHtml}` : headerHtml;
  const blockId = actions.addTextBlock(pageId, CLIP_BLOCK_X, startY, combinedHtml, {
    focus: false,
    width: CLIP_BLOCK_WIDTH,
  });
  if (!blockId) {
    return { ok: false, pageId, blockIds, error: '正文内容块创建失败，请重试', skippedReason: 'write-failed', assetCount, missingAssetCount };
  }
  blockIds.push(blockId);
  if (payload.clipId) options.seenClipIds?.add(payload.clipId);

  const missingText = missingAssetCount > 0 ? `（${missingAssetCount} 张图片未能保存为本地图片）` : '';
  actions.notify?.(`已导入网页剪辑：${payload.title}${assetCount > 0 ? `（含 ${assetCount} 张本地图片）` : ''}${missingText}`);
  return { ok: true, pageId, blockIds, assetCount, missingAssetCount };
}
