import {
  CLIPPER_PORTS,
  createClipId,
  isRestrictedTabUrl,
  WEB_CLIP_DEFAULT_SECTION,
  type ClipTargetContext,
  type ClipperCatalog,
  type ClipperPreferences,
  type ExtractedClipDraft,
  type WebClipAsset,
  type WebClipMode,
  type WebClipPayload,
} from './shared';

const STORAGE_KEYS = {
  prefs: 'xingyue_clip_prefs',
  lastPort: 'xingyue_clip_last_port',
  legacyQueue: 'xingyue_clip_queue',
} as const;

const MAX_SINGLE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 42 * 1024 * 1024;
const MAX_DRAFT_IMAGE_URLS = 200;
const MAX_CLIP_BODY_BYTES = 60 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 10_000;
const DESKTOP_PROBE_TIMEOUT_MS = 700;
const DESKTOP_STATUS_TIMEOUT_MS = 1600;
const CLIP_POST_TIMEOUT_MS = 60_000;

interface BuiltPayload {
  payload: WebClipPayload;
  missingAssetCount: number;
}

interface SubmitOutcome {
  ok: boolean;
  error?: string;
  locked?: boolean;
  retryable?: boolean;
  desktopState: 'offline' | 'starting' | 'demo' | 'ready';
  pageId?: string;
  assetCount?: number;
  missingAssetCount?: number;
  status?: number;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function isBlockedImageHost(hostname: string): boolean {
  const raw = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!raw || raw === 'localhost' || raw.endsWith('.localhost')) return true;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((n) => n < 0 || n > 255)) return true;
    const [a, b, c] = octets;
    return a === 0
      || a === 10
      || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0 && c === 0)
      || (a === 198 && (b === 18 || b === 19));
  }

  if (raw.includes(':')) {
    return raw === '::1'
      || raw === '::'
      || raw.startsWith('fe80:')
      || raw.startsWith('fc')
      || raw.startsWith('fd')
      || raw.startsWith('ff');
  }
  return false;
}

function isAllowedImageUrl(raw: string): { url: URL } | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (isBlockedImageHost(url.hostname)) return null;
    return { url };
  } catch {
    return null;
  }
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6) {
    const head = String.fromCharCode(...bytes.subarray(0, 6));
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 12) {
    const head = String.fromCharCode(...bytes.subarray(0, 4));
    const middle = String.fromCharCode(...bytes.subarray(8, 12));
    if (head === 'RIFF' && middle === 'WEBP') return 'image/webp';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 12) {
    const box = String.fromCharCode(...bytes.subarray(4, 8));
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (box === 'ftyp' && /^(avif|avis|mif1|msf1)$/.test(brand)) return 'image/avif';
  }
  if (bytes.length >= 8) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 512))).trimStart();
    if (/^<svg[\s>]/i.test(text)) return 'image/svg+xml';
  }
  return null;
}

async function readResponseWithinLimit(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const contentLength = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) {
    const buffer = await response.arrayBuffer();
    return buffer.byteLength === 0 || buffer.byteLength > maxBytes ? null : new Uint8Array(buffer);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchImageAsDataUrl(imageUrl: string): Promise<{ dataUrl: string; mime: string; bytes: number } | null> {
  const checked = isAllowedImageUrl(imageUrl);
  if (!checked) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
  try {
    let res = await fetch(checked.url.href, {
      credentials: 'omit',
      redirect: 'follow',
      signal: controller.signal,
    });
    if ((res.status === 401 || res.status === 403) && (!res.url || isAllowedImageUrl(res.url))) {
      res = await fetch(checked.url.href, {
        credentials: 'include',
        redirect: 'follow',
        signal: controller.signal,
      });
    }
    if (!res.ok) return null;
    if (res.url && !isAllowedImageUrl(res.url)) return null;
    const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (contentType && !contentType.startsWith('image/')) return null;
    const bytes = await readResponseWithinLimit(res, MAX_SINGLE_IMAGE_BYTES);
    if (!bytes) return null;
    const mime = sniffImageMime(bytes);
    if (!mime) return null;
    return {
      dataUrl: `data:${mime};base64,${arrayBufferToBase64(bytes.buffer)}`,
      mime,
      bytes: bytes.byteLength,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function collectDraftAssets(imageUrls: string[]): Promise<{ assets: WebClipAsset[]; missingAssetCount: number }> {
  if (!imageUrls.length) return { assets: [], missingAssetCount: 0 };
  const unique = Array.from(new Set(imageUrls));
  const limited = unique.slice(0, MAX_DRAFT_IMAGE_URLS);
  let missingAssetCount = unique.length - limited.length;
  const assets: WebClipAsset[] = [];
  let totalBytes = 0;
  const concurrency = 6;

  for (let i = 0; i < limited.length; i += concurrency) {
    const batch = limited.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(async (url) => ({ url, fetched: await fetchImageAsDataUrl(url) })),
    );
    for (const item of results) {
      if (!item.fetched || totalBytes + item.fetched.bytes > MAX_TOTAL_IMAGE_BYTES) {
        missingAssetCount += 1;
        continue;
      }
      totalBytes += item.fetched.bytes;
      assets.push({
        url: item.url,
        mime: item.fetched.mime,
        dataUrl: item.fetched.dataUrl,
      });
    }
  }
  return { assets, missingAssetCount };
}

async function getPrefs(): Promise<ClipperPreferences> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.prefs);
  return (data[STORAGE_KEYS.prefs] as ClipperPreferences | undefined) ?? {};
}

let prefsWriteChain: Promise<void> = Promise.resolve();
function savePrefs(patch: Partial<ClipperPreferences>): Promise<void> {
  const next = prefsWriteChain.then(async () => {
    const current = await getPrefs();
    await chrome.storage.local.set({ [STORAGE_KEYS.prefs]: { ...current, ...patch } });
  });
  prefsWriteChain = next.catch(() => {});
  return next;
}

async function getLastPort(): Promise<number | undefined> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.lastPort);
  const value = Number(data[STORAGE_KEYS.lastPort]);
  return CLIPPER_PORTS.includes(value as (typeof CLIPPER_PORTS)[number]) ? value : undefined;
}

const CLIPPER_CLIENT_HEADER = 'X-XingYue-Clipper';
const CLIPPER_CLIENT_VALUE = 'xingyue-web-clipper';
const CLIPPER_EXTENSION_HEADER = 'X-XingYue-Extension';

function desktopFetch(port: number, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(CLIPPER_CLIENT_HEADER, CLIPPER_CLIENT_VALUE);
  headers.set(CLIPPER_EXTENSION_HEADER, chrome.runtime.id);
  return fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers });
}

async function fetchDesktopJson(
  port: number,
  path: string,
  init: RequestInit = {},
  timeoutMs: number,
): Promise<{ res: Response; data: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await desktopFetch(port, path, { ...init, signal: controller.signal });
    const raw = await res.text();
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
    } catch {
      /* Invalid JSON is handled by the caller through !res.ok or missing data. */
    }
    return { res, data };
  } finally {
    clearTimeout(timer);
  }
}

async function discoverDesktopPort(): Promise<{
  port: number;
  health: { ready: boolean; demoMode: boolean; version?: string };
} | null> {
  const lastPort = await getLastPort();
  const candidates = lastPort
    ? [lastPort, ...CLIPPER_PORTS.filter((p) => p !== lastPort)]
    : [...CLIPPER_PORTS];

  for (const port of candidates) {
    try {
      const { res, data } = await fetchDesktopJson(
        port,
        '/api/v1/health',
        { method: 'GET' },
        DESKTOP_PROBE_TIMEOUT_MS,
      );
      if (!res.ok) continue;
      if (data.ok && data.app === 'xingyuenote') {
        if (lastPort !== port) await chrome.storage.local.set({ [STORAGE_KEYS.lastPort]: port }).catch(() => {});
        return {
          port,
          health: {
            ready: Boolean(data.ready),
            demoMode: Boolean(data.demoMode),
            version: typeof data.version === 'string' ? data.version : undefined,
          },
        };
      }
    } catch {
      /* Try the next candidate port. */
    }
  }
  return null;
}

async function fetchCatalog(): Promise<{ connected: boolean; port?: number; catalog?: ClipperCatalog }> {
  const found = await discoverDesktopPort();
  if (!found) return { connected: false };
  try {
    const { res, data } = await fetchDesktopJson(
      found.port,
      '/api/v1/catalog',
      { method: 'GET' },
      DESKTOP_STATUS_TIMEOUT_MS,
    );
    if (!res.ok || !Array.isArray(data.notebooks) || !Array.isArray(data.sections)) {
      return { connected: false };
    }
    const catalog = data as unknown as ClipperCatalog;
    return { connected: true, port: found.port, catalog };
  } catch {
    return { connected: false };
  }
}

async function postClipToDesktop(
  port: number,
  payload: WebClipPayload,
): Promise<{ ok: boolean; status: number; data?: Record<string, unknown>; error?: string; retryable?: boolean }> {
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).byteLength > MAX_CLIP_BODY_BYTES) {
    return {
      ok: false,
      status: 413,
      error: '网页剪辑内容过大（图片或正文超出限制），请减少图片后再试',
      retryable: false,
    };
  }
  try {
    const { res, data } = await fetchDesktopJson(
      port,
      '/api/v1/clips',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      },
      CLIP_POST_TIMEOUT_MS,
    );
    return {
      ok: res.ok && Boolean(data.ok),
      status: res.status,
      data,
      error: typeof data.error === 'string' ? data.error : undefined,
      retryable: res.status === 0 || res.status === 429 || res.status === 503 || res.status === 504,
    };
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    const rawMessage = err instanceof Error ? err.message : '网络请求失败';
    const networkFailure = /failed to fetch|networkerror|load failed/i.test(rawMessage);
    return {
      ok: false,
      status: 0,
      error: aborted
        ? '等待星月笔记响应超时，请确认应用仍在运行后重试'
        : networkFailure
          ? '无法连接星月笔记桌面端：本地剪辑服务没有响应，请确认应用仍在运行后点击“重新检测”'
          : rawMessage || '网络请求失败',
      retryable: true,
    };
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveTargetSectionId(ctx: ClipTargetContext, prefs: ClipperPreferences): string {
  if (typeof ctx.targetSectionId === 'string' && ctx.targetSectionId.trim()) {
    return ctx.targetSectionId.trim();
  }
  if (prefs.customSectionPinned === true && typeof prefs.targetSectionId === 'string' && prefs.targetSectionId.trim()) {
    return prefs.targetSectionId.trim();
  }
  return WEB_CLIP_DEFAULT_SECTION;
}

function resolveTargetNotebookId(ctx: ClipTargetContext, prefs: ClipperPreferences): string | undefined {
  if (typeof ctx.targetNotebookId === 'string' && ctx.targetNotebookId.trim()) {
    return ctx.targetNotebookId.trim();
  }
  return prefs.targetNotebookId;
}

async function buildPayloadFromDraft(draft: ExtractedClipDraft, ctx: ClipTargetContext): Promise<BuiltPayload> {
  const { assets, missingAssetCount } = await collectDraftAssets(draft.imageUrls);
  const prefs = await getPrefs();
  const payload: WebClipPayload = {
    clipId: draft.operationId?.trim() || createClipId(),
    url: draft.url,
    title: draft.title,
    mode: draft.mode,
    html: draft.html,
    excerpt: draft.excerpt,
    ...(draft.siteName ? { siteName: draft.siteName } : {}),
    ...(draft.author ? { author: draft.author } : {}),
    ...(ctx.tags?.length ? { tags: ctx.tags } : {}),
    ...(assets.length ? { assets } : {}),
    clippedAt: Date.now(),
    targetNotebookId: resolveTargetNotebookId(ctx, prefs),
    targetSectionId: resolveTargetSectionId(ctx, prefs),
    targetPageId: ctx.targetPageId,
    appendToCurrentPage: ctx.appendToCurrentPage ?? prefs.appendToCurrentPage ?? false,
  };
  return { payload, missingAssetCount };
}

async function submitClipToDesktop(payload: WebClipPayload, fetchedMissingAssets = 0): Promise<SubmitOutcome> {
  const found = await discoverDesktopPort();
  if (!found) {
    return {
      ok: false,
      desktopState: 'offline',
      retryable: true,
      error: '未检测到正在运行的星月笔记桌面端，请先打开应用后再保存',
    };
  }
  if (found.health.demoMode) {
    return {
      ok: false,
      desktopState: 'demo',
      retryable: false,
      error: '星月笔记当前处于本地演示模式，无法保存网页剪辑',
    };
  }
  if (!found.health.ready) {
    return {
      ok: false,
      desktopState: 'starting',
      retryable: true,
      error: '星月笔记正在启动或加载笔记，请稍候点击“重新检测”再保存',
    };
  }

  const posted = await postClipToDesktop(found.port, payload);
  if (posted.ok) {
    const desktopMissing = typeof posted.data?.missingAssetCount === 'number' ? posted.data.missingAssetCount : 0;
    return {
      ok: true,
      desktopState: 'ready',
      pageId: typeof posted.data?.pageId === 'string' ? posted.data.pageId : undefined,
      assetCount: typeof posted.data?.assetCount === 'number' ? posted.data.assetCount : 0,
      missingAssetCount: fetchedMissingAssets + desktopMissing,
    };
  }
  return {
    ok: false,
    desktopState: posted.status === 0 ? 'offline' : 'ready',
    locked: posted.status === 423,
    retryable: Boolean(posted.retryable),
    status: posted.status,
    error: posted.error || '星月笔记未能保存该剪辑，请重试',
  };
}

function setupContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'xingyue-root',
      title: '星月网页剪辑',
      contexts: ['page', 'selection'],
    });
    chrome.contextMenus.create({
      id: 'xingyue-clip-selection',
      parentId: 'xingyue-root',
      title: '剪辑选中内容',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'xingyue-clip-article',
      parentId: 'xingyue-root',
      title: '剪辑文章正文',
      contexts: ['page', 'selection'],
    });
    chrome.contextMenus.create({
      id: 'xingyue-clip-picker',
      parentId: 'xingyue-root',
      title: '点选页面模块剪辑',
      contexts: ['page', 'selection'],
    });
    chrome.contextMenus.create({
      id: 'xingyue-clip-region',
      parentId: 'xingyue-root',
      title: '区域截图剪辑',
      contexts: ['page', 'selection'],
    });
    chrome.contextMenus.create({
      id: 'xingyue-clip-fullpage',
      parentId: 'xingyue-root',
      title: '整页截图剪辑',
      contexts: ['page', 'selection'],
    });
    chrome.contextMenus.create({
      id: 'xingyue-clip-bookmark',
      parentId: 'xingyue-root',
      title: '保存为网页书签',
      contexts: ['page', 'selection'],
    });
  });
}

async function showTabToast(tabId: number, text: string, isError = false): Promise<void> {
  await chrome.tabs.sendMessage(tabId, { type: 'SHOW_TOAST', text, isError }).catch(() => {});
}

function savedMessage(title: string, outcome: SubmitOutcome): string {
  if (outcome.ok) {
    const missing = outcome.missingAssetCount && outcome.missingAssetCount > 0
      ? `；有 ${outcome.missingAssetCount} 张图片未能保存为本地图片`
      : '';
    return `已保存到星月笔记：${title}${missing}`;
  }
  return outcome.error || '保存失败';
}

async function runContextClip(tab: chrome.tabs.Tab | undefined, mode: WebClipMode | 'picker'): Promise<void> {
  if (!tab?.id) return;
  const tabId = tab.id;
  const restricted = isRestrictedTabUrl(tab.url);
  if (restricted) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#c42b1c' }).catch(() => {});
    await chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {});
    await chrome.action.setTitle({ tabId, title: restricted }).catch(() => {});
    setTimeout(() => {
      void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
      void chrome.action.setTitle({ tabId, title: '剪辑到星月笔记' }).catch(() => {});
    }, 3500);
    return;
  }
  try {
    await ensureContentScript(tabId);
    const prefs = await getPrefs();
    let targetNotebookId = prefs.targetNotebookId;
    let targetSectionId = resolveTargetSectionId({}, prefs);
    const catalogRes = await fetchCatalog().catch(() => ({ connected: false as const, catalog: undefined }));
    if (catalogRes.connected && catalogRes.catalog) {
      const { notebooks, sections, currentNotebookId } = catalogRes.catalog;
      const nbValid = Boolean(targetNotebookId && notebooks.some((n) => n.id === targetNotebookId));
      if (!nbValid) {
        targetNotebookId = currentNotebookId ?? notebooks[0]?.id;
        targetSectionId = WEB_CLIP_DEFAULT_SECTION;
      } else if (targetSectionId !== WEB_CLIP_DEFAULT_SECTION) {
        const sec = sections.find((s) => s.id === targetSectionId && s.notebookId === targetNotebookId);
        if (!sec) {
          targetSectionId = WEB_CLIP_DEFAULT_SECTION;
        }
      }
    }
    const ctx: ClipTargetContext = {
      targetNotebookId,
      targetSectionId,
      appendToCurrentPage: prefs.appendToCurrentPage,
    };

    if (mode === 'picker') {
      await chrome.tabs.sendMessage(tabId, { type: 'START_PICKER', ctx });
      return;
    }
    if (mode === 'region') {
      await chrome.tabs.sendMessage(tabId, { type: 'START_REGION', ctx });
      return;
    }
    if (mode === 'full-page') {
      await chrome.tabs.sendMessage(tabId, { type: 'START_FULLPAGE', ctx });
      return;
    }

    const res = await chrome.tabs.sendMessage<{ ok: boolean; draft?: ExtractedClipDraft }>(tabId, {
      type: 'EXTRACT',
      mode,
    });
    if (!res?.ok || !res.draft) {
      await showTabToast(tabId, '未能解析当前页面，请刷新网页后重试', true);
      return;
    }
    if (mode === 'selection' && res.draft.hasSelection === false) {
      await showTabToast(tabId, res.draft.warning || '未检测到选中内容', true);
      return;
    }
    const built = await buildPayloadFromDraft(res.draft, ctx);
    const outcome = await submitClipToDesktop(built.payload, built.missingAssetCount);
    await showTabToast(tabId, savedMessage(built.payload.title, outcome), !outcome.ok);
  } catch (err) {
    await showTabToast(tabId, err instanceof Error ? err.message : '网页剪辑失败，请刷新页面后重试', true);
  }
}

async function ensureContentScript(tabId: number): Promise<void> {
  try {
    const pong = await chrome.tabs.sendMessage<{ ok?: boolean }>(tabId, { type: 'PING' });
    if (pong?.ok) return;
  } catch {
    /* Need injection */
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js'],
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  void chrome.storage.local.remove(STORAGE_KEYS.legacyQueue).catch(() => {});
  void getPrefs().then((prefs) => {
    const legacy = prefs as ClipperPreferences & { userSelectedSection?: boolean };
    if ('userSelectedSection' in legacy || !prefs.customSectionPinned) {
      const cleaned: ClipperPreferences = {
        ...prefs,
        customSectionPinned: prefs.customSectionPinned === true,
        targetSectionId: prefs.customSectionPinned === true ? prefs.targetSectionId : WEB_CLIP_DEFAULT_SECTION,
      };
      delete (cleaned as Record<string, unknown>).userSelectedSection;
      return chrome.storage.local.set({ [STORAGE_KEYS.prefs]: cleaned });
    }
    return undefined;
  }).catch(() => {});
  void chrome.action.setBadgeText({ text: '' }).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
  void chrome.action.setBadgeText({ text: '' }).catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const id = String(info.menuItemId);
  if (id === 'xingyue-clip-selection') void runContextClip(tab, 'selection');
  else if (id === 'xingyue-clip-article') void runContextClip(tab, 'article');
  else if (id === 'xingyue-clip-picker') void runContextClip(tab, 'picker');
  else if (id === 'xingyue-clip-region') void runContextClip(tab, 'region');
  else if (id === 'xingyue-clip-fullpage') void runContextClip(tab, 'full-page');
  else if (id === 'xingyue-clip-bookmark') void runContextClip(tab, 'bookmark');
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'clip-region') return;
  void chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
    void runContextClip(tabs[0], 'region');
  });
});

chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
  const msg = rawMessage as Record<string, unknown>;
  if (!msg || typeof msg.type !== 'string') return false;

  if (msg.type === 'GET_STATUS') {
    void (async () => {
      try {
        const [cat, prefs] = await Promise.all([fetchCatalog(), getPrefs()]);
        sendResponse({ ...cat, prefs });
      } catch (err) {
        sendResponse({ connected: false, prefs: {}, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'SAVE_PREFS') {
    void savePrefs((msg.prefs as Partial<ClipperPreferences>) ?? {})
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (msg.type === 'FOCUS_APP') {
    void (async () => {
      const found = await discoverDesktopPort();
      if (!found) {
        sendResponse({ ok: false });
        return;
      }
      await desktopFetch(found.port, '/api/v1/focus', { method: 'POST' }).catch(() => {});
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'ENSURE_CONTENT') {
    const tabId = Number(msg.tabId);
    void ensureContentScript(tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (msg.type === 'SAVE_DRAFT_CLIP') {
    const draft = msg.draft as ExtractedClipDraft;
    const ctx = (msg.ctx as ClipTargetContext) ?? {};
    void buildPayloadFromDraft(draft, ctx)
      .then(async (built) => {
        const outcome = await submitClipToDesktop(built.payload, built.missingAssetCount);
        return { ...outcome, missingAssetCount: outcome.missingAssetCount ?? built.missingAssetCount };
      })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, desktopState: 'ready', error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (msg.type === 'CAPTURE_VISIBLE_TAB') {
    void (async () => {
      try {
        const activeTab = await chrome.tabs.query({ active: true, windowId: sender.tab?.windowId });
        if (sender.tab?.id !== undefined && activeTab[0]?.id !== sender.tab.id) {
          sendResponse({ ok: false, error: '当前活动标签已切换，请重新框选区域' });
          return;
        }
        const dataUrl = await chrome.tabs.captureVisibleTab(sender.tab?.windowId, { format: 'png' });
        sendResponse({ ok: true, dataUrl });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : '无法截取当前页面' });
      }
    })();
    return true;
  }

  if (msg.type === 'CDP_FULLPAGE_BEGIN') {
    void (async () => {
      const tabId = sender.tab?.id;
      const chromeDebugger = (chrome as unknown as { debugger?: ChromeDebuggerApi }).debugger;
      if (tabId === undefined || typeof chromeDebugger?.attach !== 'function') {
        sendResponse({ ok: false, error: '当前环境不支持 CDP 截图' });
        return;
      }
      try {
        await new Promise<void>((resolve, reject) => {
          chromeDebugger.attach({ tabId }, '1.3', () => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message || 'debugger attach failed'));
            else resolve();
          });
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'CDP_FULLPAGE_FRAME') {
    void (async () => {
      const tabId = sender.tab?.id;
      const chromeDebugger = (chrome as unknown as { debugger?: ChromeDebuggerApi }).debugger;
      if (tabId === undefined || typeof chromeDebugger?.sendCommand !== 'function') {
        sendResponse({ ok: false, error: 'CDP 不可用' });
        return;
      }
      try {
        const shot = await new Promise<{ data?: string }>((resolve, reject) => {
          chromeDebugger.sendCommand<{ data?: string }>(
            { tabId },
            'Page.captureScreenshot',
            {
              format: 'png',
              captureBeyondViewport: false,
              fromSurface: true,
            },
            (result) => {
              if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message || 'Page.captureScreenshot failed'));
              else resolve(result ?? {});
            },
          );
        });
        if (!shot?.data) {
          sendResponse({ ok: false, error: 'CDP 未返回图像数据' });
          return;
        }
        sendResponse({ ok: true, dataUrl: `data:image/png;base64,${shot.data}` });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'CDP_FULLPAGE_END') {
    void (async () => {
      const tabId = sender.tab?.id;
      const chromeDebugger = (chrome as unknown as { debugger?: ChromeDebuggerApi }).debugger;
      if (tabId !== undefined && typeof chromeDebugger?.detach === 'function') {
        await new Promise<void>((resolve) => {
          chromeDebugger.detach({ tabId }, () => resolve());
        }).catch(() => {});
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'SAVE_REGION_CLIP') {
    const ctx = (msg.ctx as ClipTargetContext) ?? {};
    const title = String(msg.title ?? '网页区域截图');
    const screenshotDataUrl = String(msg.screenshotDataUrl ?? '');
    const regionAssetUrl = 'https://clip.xingyuenote.local/region-shot.png';
    const inferredMime = screenshotDataUrl.startsWith('data:image/webp')
      ? 'image/webp'
      : screenshotDataUrl.startsWith('data:image/jpeg')
        ? 'image/jpeg'
        : 'image/png';
    const assets: WebClipAsset[] = screenshotDataUrl
      ? [{ url: regionAssetUrl, mime: inferredMime, dataUrl: screenshotDataUrl, alt: title }]
      : [];
    const fallbackHtml = assets.length
      ? `<p><img src="${escapeHtmlAttr(regionAssetUrl)}" alt="${escapeHtmlAttr(title)}" /></p>`
      : undefined;
    void getPrefs().then((prefs) => {
      const payload: WebClipPayload = {
        clipId: typeof msg.clipId === 'string' && msg.clipId.trim() ? msg.clipId.trim() : createClipId(),
        url: String(msg.url ?? ''),
        title,
        mode: 'region',
        screenshotDataUrl,
        ...(assets.length ? { assets, html: fallbackHtml } : {}),
        ...(ctx.tags?.length ? { tags: ctx.tags } : {}),
        clippedAt: Date.now(),
        targetNotebookId: resolveTargetNotebookId(ctx, prefs),
        targetSectionId: resolveTargetSectionId(ctx, prefs),
        targetPageId: ctx.targetPageId,
        appendToCurrentPage: ctx.appendToCurrentPage ?? prefs.appendToCurrentPage ?? false,
      };
      return submitClipToDesktop(payload);
    }).then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, desktopState: 'ready', error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (msg.type === 'SAVE_FULLPAGE_CLIP') {
    const ctx = (msg.ctx as ClipTargetContext) ?? {};
    const rawSlices = Array.isArray(msg.slices) ? msg.slices : [];
    const assets: WebClipAsset[] = rawSlices
      .filter((s): s is { dataUrl: string; alt?: string; mime?: string } => Boolean(s && typeof s === 'object' && typeof (s as { dataUrl?: unknown }).dataUrl === 'string'))
      .map((s, idx) => {
        const inferredMime = s.dataUrl.startsWith('data:image/webp')
          ? 'image/webp'
          : s.dataUrl.startsWith('data:image/jpeg')
            ? 'image/jpeg'
            : 'image/png';
        const mime = s.mime || inferredMime;
        const ext = mime === 'image/webp' ? 'webp' : mime === 'image/jpeg' ? 'jpg' : 'png';
        return {
          url: `https://clip.xingyuenote.local/fullpage-page-${idx + 1}.${ext}`,
          mime,
          dataUrl: s.dataUrl,
          alt: s.alt || `网页整页截图（第 ${idx + 1}/${rawSlices.length} 页）`,
        };
      });
    const fallbackHtml = assets
      .map((a) => `<p><img src="${escapeHtmlAttr(a.url)}" alt="${escapeHtmlAttr(a.alt ?? '')}" /></p>`)
      .join('');
    void getPrefs().then((prefs) => {
      const payload: WebClipPayload = {
        clipId: typeof msg.clipId === 'string' && msg.clipId.trim() ? msg.clipId.trim() : createClipId(),
        url: String(msg.url ?? ''),
        title: String(msg.title ?? '网页整页截图'),
        mode: 'full-page',
        ...(fallbackHtml ? { html: fallbackHtml } : {}),
        assets,
        ...(ctx.tags?.length ? { tags: ctx.tags } : {}),
        clippedAt: Date.now(),
        targetNotebookId: resolveTargetNotebookId(ctx, prefs),
        targetSectionId: resolveTargetSectionId(ctx, prefs),
        targetPageId: ctx.targetPageId,
        appendToCurrentPage: ctx.appendToCurrentPage ?? prefs.appendToCurrentPage ?? false,
      };
      return submitClipToDesktop(payload);
    }).then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, desktopState: 'ready', error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  return false;
});
