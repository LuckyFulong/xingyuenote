import {
  createAsset,
  createFileAsset,
  registerPreStagedFileAsset,
  registerPreStagedImageAsset,
} from './assets.ts';
import { pauseAutoSync } from './autoSyncScheduler.ts';
import { DEFAULT_ONEDRIVE_CLIENT_ID, loadOneDriveConfig } from './cloudProviders.ts';
import * as db from './db.ts';
import { escapeHtml, sanitizeHtml, sanitizePastedHtml } from './editor.ts';
import { ensureMathConverter } from './equation.ts';
import { platformHttp } from './httpClient.ts';
import {
  createImportAttachmentBlock,
  createImportPage,
  createImportTextBlock,
  estimateHtmlBlockHeight,
  ImportBatchBuffer,
  runWithConcurrency,
} from './importBatch.ts';
import { buildInlineAttachmentHtml } from './inlineAttachmentDom.ts';
import {
  clearPendingPkceSession,
  defaultOAuthRedirectUri,
  exchangeCodeForTokens,
  generatePkcePair,
  loadPendingPkceSession,
  parseOAuthCallbackInput,
  refreshOAuthTokens,
  savePendingPkceSession,
} from './oauthPkce.ts';
import {
  buildOneNoteResourceDownloadCandidates,
  computeOneNoteRetryDelayMs,
  formatOneNoteGraphError,
  isFailedOneNotePlaceholderBlocks,
  isOneNotePasswordProtectedError,
  isRetryableOneNoteHttpStatus,
  ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML,
  OneNoteGraphPacer,
  parseOneNoteGraphHtml,
} from './onenoteHtmlParser.ts';
import { isTauriRuntime, tauriInvoke } from './platform.ts';
import {
  getSecureItem,
  hasNativeSecureStore,
  ONENOTE_TOKENS_SECURE_KEY,
  setSecureItem,
} from './secureStore.ts';
import { getSessionLockKey, isPageLocked, isSectionLocked, suspendIdleLock } from './security.ts';
import { useStore } from './store.ts';
import { SECTION_COLORS } from './types.ts';

const ONENOTE_AUTH_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const ONENOTE_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
// Strictly Delegated `Notes.Read` (never `.All`) so personal Microsoft accounts (MSA) consent cleanly.
const ONENOTE_SCOPE = 'Notes.Read offline_access User.Read';

const ONENOTE_SESSION_KEY = 'mynote.onenote.session.v1';
const ONENOTE_REMEMBER_KEY = 'mynote.onenote.remember.v1';
const ONENOTE_REMEMBER_FALLBACK_KEY = 'mynote.onenote.rememberedSession.v1';
const ONENOTE_IMPORTED_IDS_KEY = 'mynote.onenote.importedIds.v1';
const ONENOTE_CLIENT_KEY = 'mynote.onenote.clientId.v1';
const ONENOTE_REDIRECT_KEY = 'mynote.onenote.redirectUri.v1';
const ONENOTE_CATALOG_CACHE_KEY = 'mynote.onenote.catalogCache.v1';

interface CachedOneNoteCatalog {
  accountKey: string;
  notebooks: OneNoteCloudNotebook[];
  fetchedAt: number;
}

let cachedCatalogMem: CachedOneNoteCatalog | null = null;

function getCurrentCatalogAccountKey(): string {
  const st = getOneNoteAuthState();
  return (st.accountEmail || st.clientId || 'default').trim().toLowerCase();
}

export function clearOneNoteCatalogCache(): void {
  cachedCatalogMem = null;
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(ONENOTE_CATALOG_CACHE_KEY);
  } catch { /* ignore */ }
}

function saveOneNoteCatalogCache(notebooks: OneNoteCloudNotebook[]): void {
  const entry: CachedOneNoteCatalog = {
    accountKey: getCurrentCatalogAccountKey(),
    notebooks,
    fetchedAt: Date.now(),
  };
  cachedCatalogMem = entry;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(ONENOTE_CATALOG_CACHE_KEY, JSON.stringify(entry));
    }
  } catch { /* ignore */ }
}

export function getCachedOneNoteCatalog(): OneNoteCloudNotebook[] | null {
  const st = getOneNoteAuthState();
  if (!st.accessToken && !st.refreshToken) return null;
  const accountKey = getCurrentCatalogAccountKey();
  if (cachedCatalogMem && cachedCatalogMem.accountKey === accountKey && cachedCatalogMem.notebooks.length > 0) {
    return cachedCatalogMem.notebooks;
  }
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(ONENOTE_CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedOneNoteCatalog>;
    if (
      parsed
      && parsed.accountKey === accountKey
      && Array.isArray(parsed.notebooks)
      && parsed.notebooks.length > 0
    ) {
      cachedCatalogMem = {
        accountKey,
        notebooks: parsed.notebooks,
        fetchedAt: typeof parsed.fetchedAt === 'number' ? parsed.fetchedAt : Date.now(),
      };
      return cachedCatalogMem.notebooks;
    }
  } catch { /* ignore */ }
  return null;
}

export interface OneNoteAuthState {
  clientId: string;
  redirectUri: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  accountEmail?: string;
}

export interface OneNoteCloudSection {
  id: string;
  displayName: string;
  groupPath?: string;
  label: string;
}

export interface OneNoteCloudNotebook {
  id: string;
  displayName: string;
  sections: OneNoteCloudSection[];
}

export interface OneNoteCloudPageMeta {
  id: string;
  title: string;
  level: number;
  order: number;
  createdAt?: number;
}

export interface OneNoteImportProgress {
  current: number;
  total: number;
  phase: string;
  detail?: string;
}

export type OneNoteFailedItem =
  | {
      kind: 'page';
      remotePageId: string;
      localPageId: string;
      placeholderBlockId: string;
      pageTitle: string;
      reason?: string;
    }
  | {
      kind: 'image';
      localPageId: string;
      blockId: string;
      placeholderMarker: string;
      pageTitle: string;
      url: string;
      fallbackUrl?: string;
      mime?: string;
      alt: string;
      width?: number;
      reason?: string;
    }
  | {
      kind: 'attachment';
      localPageId: string;
      blockId?: string;
      placeholderMarker?: string;
      pageTitle: string;
      url: string;
      name: string;
      mime: string;
      y: number;
      reason?: string;
    };

export interface OneNoteImportResult {
  sectionCount: number;
  pageCount: number;
  mediaCount: number;
  attachmentCount: number;
  skippedCount?: number;
  cancelled?: boolean;
  warnings: string[];
  failedItems?: OneNoteFailedItem[];
}

export interface OneNoteRetryResult {
  recoveredPages: number;
  recoveredMedia: number;
  recoveredAttachments: number;
  remainingFailed: OneNoteFailedItem[];
  warnings: string[];
}

export function getOneNoteClientId(): string {
  try {
    const saved = localStorage.getItem(ONENOTE_CLIENT_KEY)?.trim();
    if (saved) return saved;
  } catch { /* ignore */ }
  return DEFAULT_ONEDRIVE_CLIENT_ID;
}

export function saveOneNoteClientId(clientId: string): void {
  try {
    const clean = clientId.trim();
    if (clean) localStorage.setItem(ONENOTE_CLIENT_KEY, clean);
    else localStorage.removeItem(ONENOTE_CLIENT_KEY);
  } catch { /* ignore */ }
}

function isDisallowedTauriLocalhost(uri: string): boolean {
  return /^https?:\/\/([^/]+\.)?tauri\.localhost(\/|$|:)/i.test(uri.trim());
}

export function getOneNoteRedirectUri(): string {
  try {
    const saved = localStorage.getItem(ONENOTE_REDIRECT_KEY)?.trim();
    if (saved && !isDisallowedTauriLocalhost(saved)) return saved;
  } catch { /* ignore */ }
  const oneDriveUri = loadOneDriveConfig().redirectUri?.trim();
  if (oneDriveUri && !isDisallowedTauriLocalhost(oneDriveUri)) return oneDriveUri;
  return defaultOAuthRedirectUri();
}

export function saveOneNoteRedirectUri(uri: string): void {
  try {
    const clean = uri.trim();
    if (clean && !isDisallowedTauriLocalhost(clean)) localStorage.setItem(ONENOTE_REDIRECT_KEY, clean);
    else localStorage.removeItem(ONENOTE_REDIRECT_KEY);
  } catch { /* ignore */ }
}

export function getOneNoteRememberLogin(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(ONENOTE_REMEMBER_KEY) === '1';
  } catch {
    return false;
  }
}

function writeRememberedOneNoteSession(payload: string | null): void {
  if (hasNativeSecureStore()) {
    setSecureItem(ONENOTE_TOKENS_SECURE_KEY, payload);
    if (typeof localStorage !== 'undefined') {
      try { localStorage.removeItem(ONENOTE_REMEMBER_FALLBACK_KEY); } catch { /* ignore */ }
    }
    return;
  }
  if (typeof localStorage === 'undefined') return;
  try {
    if (payload) localStorage.setItem(ONENOTE_REMEMBER_FALLBACK_KEY, payload);
    else localStorage.removeItem(ONENOTE_REMEMBER_FALLBACK_KEY);
  } catch { /* ignore */ }
}

function readRememberedOneNoteSession(): string | null {
  if (!getOneNoteRememberLogin()) return null;
  if (hasNativeSecureStore()) {
    return getSecureItem(ONENOTE_TOKENS_SECURE_KEY);
  }
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(ONENOTE_REMEMBER_FALLBACK_KEY);
  } catch {
    return null;
  }
}

export function setOneNoteRememberLogin(remember: boolean): void {
  if (typeof localStorage !== 'undefined') {
    try {
      if (remember) localStorage.setItem(ONENOTE_REMEMBER_KEY, '1');
      else localStorage.removeItem(ONENOTE_REMEMBER_KEY);
    } catch { /* ignore */ }
  }
  if (remember) {
    const st = getOneNoteAuthState();
    if (st.accessToken || st.refreshToken) {
      writeRememberedOneNoteSession(JSON.stringify({
        accessToken: st.accessToken,
        refreshToken: st.refreshToken,
        expiresAt: st.expiresAt,
        accountEmail: st.accountEmail,
      }));
    }
  } else {
    writeRememberedOneNoteSession(null);
  }
}

const ONENOTE_IMPORTED_IDS_META_PREFIX = 'onenoteImportedIds:';

function readLegacyImportedIdsMap(): Record<string, string[]> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ONENOTE_IMPORTED_IDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string[]> = {};
    for (const [nbId, list] of Object.entries(parsed)) {
      if (Array.isArray(list)) {
        out[nbId] = list.filter((x): x is string => typeof x === 'string');
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function loadImportedIdsForNotebook(notebookId: string): Promise<Set<string>> {
  const merged = new Set<string>();
  if (!notebookId) return merged;
  for (const id of readLegacyImportedIdsMap()[notebookId] ?? []) merged.add(id);
  try {
    const stored = await db.getMetaValue<string[]>(`${ONENOTE_IMPORTED_IDS_META_PREFIX}${notebookId}`);
    if (Array.isArray(stored)) {
      for (const id of stored) {
        if (typeof id === 'string') merged.add(id);
      }
    }
  } catch { /* ignore db meta read failure in fallback environments */ }
  return merged;
}

async function saveImportedIdsForNotebook(notebookId: string, ids: Set<string>): Promise<void> {
  if (!notebookId) return;
  const arr = Array.from(ids);
  try {
    await db.setMetaValue(`${ONENOTE_IMPORTED_IDS_META_PREFIX}${notebookId}`, arr);
  } catch {
    // Best-effort fallback to localStorage if DB meta store is unavailable
    if (typeof localStorage !== 'undefined') {
      try {
        const map = readLegacyImportedIdsMap();
        map[notebookId] = arr;
        localStorage.setItem(ONENOTE_IMPORTED_IDS_KEY, JSON.stringify(map));
      } catch { /* ignore */ }
    }
  }
}

export function getOneNoteAuthState(): OneNoteAuthState {
  const clientId = getOneNoteClientId();
  const redirectUri = getOneNoteRedirectUri();
  const parsePayload = (raw: string | null): OneNoteAuthState | null => {
    if (!raw) return null;
    try {
      const p = JSON.parse(raw) as Partial<OneNoteAuthState>;
      if (typeof p.accessToken === 'string' || typeof p.refreshToken === 'string') {
        return {
          clientId,
          redirectUri,
          accessToken: typeof p.accessToken === 'string' ? p.accessToken : undefined,
          refreshToken: typeof p.refreshToken === 'string' ? p.refreshToken : undefined,
          expiresAt: typeof p.expiresAt === 'number' ? p.expiresAt : undefined,
          accountEmail: typeof p.accountEmail === 'string' ? p.accountEmail : undefined,
        };
      }
    } catch { /* ignore */ }
    return null;
  };
  try {
    const session = parsePayload(typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(ONENOTE_SESSION_KEY) : null);
    if (session) return session;
  } catch { /* ignore */ }
  const remembered = parsePayload(readRememberedOneNoteSession());
  if (remembered) return remembered;
  return { clientId, redirectUri };
}

function saveOneNoteSession(patch: Partial<OneNoteAuthState>): OneNoteAuthState {
  const next: OneNoteAuthState = { ...getOneNoteAuthState(), ...patch };
  const serialized = (next.accessToken || next.refreshToken)
    ? JSON.stringify({
        accessToken: next.accessToken,
        refreshToken: next.refreshToken,
        expiresAt: next.expiresAt,
        accountEmail: next.accountEmail,
      })
    : null;
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (serialized) sessionStorage.setItem(ONENOTE_SESSION_KEY, serialized);
      else sessionStorage.removeItem(ONENOTE_SESSION_KEY);
    }
  } catch { /* ignore */ }
  if (getOneNoteRememberLogin()) {
    writeRememberedOneNoteSession(serialized);
  }
  return next;
}

export function clearOneNoteAuth(): void {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(ONENOTE_SESSION_KEY);
  } catch { /* ignore */ }
  writeRememberedOneNoteSession(null);
  clearPendingPkceSession();
  clearOneNoteCatalogCache();
}

export async function startOneNoteAuth(customClientId?: string, customRedirectUri?: string): Promise<string> {
  if (customClientId !== undefined) saveOneNoteClientId(customClientId);
  if (customRedirectUri !== undefined) saveOneNoteRedirectUri(customRedirectUri);
  const clientId = getOneNoteClientId();
  const redirectUri = getOneNoteRedirectUri();
  const { verifier, challenge, state } = await generatePkcePair();
  savePendingPkceSession({
    provider: 'onenote',
    state,
    codeVerifier: verifier,
    redirectUri,
    clientId,
    createdAt: Date.now(),
  });
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: ONENOTE_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${ONENOTE_AUTH_URL}?${params.toString()}`;
}

export async function completeOneNoteAuth(callbackInput: string): Promise<OneNoteAuthState> {
  const parsed = parseOAuthCallbackInput(callbackInput);
  if (parsed.error) throw new Error(parsed.errorDescription || parsed.error);
  if (!parsed.code) throw new Error('未能从输入中解析出授权码 code');

  const pending = loadPendingPkceSession();
  if (!pending || pending.provider !== 'onenote') {
    throw new Error('授权会话已过期，请重新点击「登录微软账号」');
  }
  if (!parsed.state || parsed.state !== pending.state) {
    throw new Error('OAuth state 不匹配，已拒绝本次授权');
  }

  const tokens = await exchangeCodeForTokens({
    tokenUrl: ONENOTE_TOKEN_URL,
    clientId: pending.clientId,
    code: parsed.code,
    redirectUri: pending.redirectUri,
    codeVerifier: pending.codeVerifier,
  });
  clearPendingPkceSession();

  let accountEmail: string | undefined;
  try {
    const me = await platformHttp('https://graph.microsoft.com/v1.0/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    if (me.ok) {
      const profile = JSON.parse(me.text) as { mail?: string; userPrincipalName?: string };
      accountEmail = profile.mail || profile.userPrincipalName;
    }
  } catch { /* optional profile */ }

  return saveOneNoteSession({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    accountEmail,
  });
}

let tokenRefreshPromise: Promise<string> | null = null;

export async function ensureOneNoteAccessToken(forceRefresh = false): Promise<string> {
  const st = getOneNoteAuthState();
  if (!st.accessToken && !st.refreshToken) {
    throw new Error('尚未登录 OneNote 微软账号');
  }
  if (!forceRefresh && st.accessToken && st.expiresAt && st.expiresAt - Date.now() > 60_000) {
    return st.accessToken;
  }
  if (!st.refreshToken) {
    if (!forceRefresh && st.accessToken) return st.accessToken;
    throw new Error('OneNote 登录态已过期，请重新授权');
  }
  if (tokenRefreshPromise) {
    return tokenRefreshPromise;
  }
  tokenRefreshPromise = (async () => {
    const refreshed = await refreshOAuthTokens({
      tokenUrl: ONENOTE_TOKEN_URL,
      clientId: st.clientId,
      refreshToken: st.refreshToken!,
      redirectUri: st.redirectUri,
    });
    saveOneNoteSession({
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? st.refreshToken,
      expiresAt: refreshed.expiresAt,
    });
    return refreshed.accessToken;
  })();
  try {
    return await tokenRefreshPromise;
  } finally {
    tokenRefreshPromise = null;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('导入已取消', 'AbortError');
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Smooth Graph pacer (~80 req/min sustained after a 10-request burst) + shared 429 cooldown gate.
const graphPacer = new OneNoteGraphPacer({ burstCapacity: 10, intervalMs: 750 });

function recordGraphThrottle(waitMs: number): void {
  graphPacer.recordThrottle(waitMs);
}

async function sleepWithCountdown(
  ms: number,
  signal?: AbortSignal,
  onTick?: (remainSec: number) => void,
): Promise<void> {
  if (ms <= 0 || signal?.aborted) return;
  if (!onTick || ms < 1_500) {
    await sleep(ms, signal);
    return;
  }
  const deadline = Date.now() + ms;
  while (!signal?.aborted) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    onTick(Math.max(1, Math.ceil(remaining / 1000)));
    await sleep(Math.min(1_000, remaining), signal);
  }
}

async function waitForGraphThrottleGate(
  signal?: AbortSignal,
  onWait?: (message: string) => void,
): Promise<void> {
  const { waitMs, reason } = graphPacer.reserveSlot();
  if (waitMs <= 0) return;
  if (reason === 'throttle') {
    await sleepWithCountdown(waitMs, signal, onWait
      ? (sec) => onWait(`微软 OneNote 接口限流冷却中，将在 ${sec} 秒后自动继续…`)
      : undefined);
  } else {
    await sleep(waitMs, signal);
  }
  throwIfAborted(signal);
}

async function graphFetchWithRetry(
  url: string,
  tokenOrRef: string | { current: string },
  accept?: string,
  signal?: AbortSignal,
  onWait?: (message: string) => void,
): Promise<string> {
  const tokenRef = typeof tokenOrRef === 'string' ? { current: tokenOrRef } : tokenOrRef;
  let refreshedOnce = false;
  let lastNetworkError = '未知网络错误';
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    throwIfAborted(signal);
    await waitForGraphThrottleGate(signal, onWait);
    let res: Awaited<ReturnType<typeof platformHttp>>;
    try {
      res = await platformHttp(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tokenRef.current}`,
          ...(accept ? { Accept: accept } : {}),
        },
        signal,
        timeoutMs: 45_000,
      });
    } catch (err) {
      throwIfAborted(signal);
      lastNetworkError = err instanceof Error ? err.message : String(err);
      if (attempt < maxAttempts - 1) {
        const waitMs = Math.min(10_000, 1500 * (attempt + 1));
        await sleepWithCountdown(waitMs, signal, onWait
          ? (sec) => onWait(`网络连接抖动，正在 ${sec} 秒后自动重试（第 ${attempt + 1}/${maxAttempts - 1} 次）…`)
          : undefined);
        continue;
      }
      throw new Error(`网络请求失败（已重试 ${maxAttempts} 次）：${lastNetworkError}`);
    }
    if (res.ok) return res.text;
    if (isOneNotePasswordProtectedError(res.status, res.text || '')) {
      throw new Error('该分节受 OneNote 密码保护，微软接口禁止读取，请先在 OneNote 中暂时解除密码保护后再导入');
    }
    if (res.status === 401 && !refreshedOnce) {
      refreshedOnce = true;
      try {
        tokenRef.current = await ensureOneNoteAccessToken(true);
        attempt -= 1;
        continue;
      } catch {
        // Fall through to throw 401 error below
      }
    }
    const retryAfterHeader = res.headers?.['retry-after'] ?? null;
    if (isRetryableOneNoteHttpStatus(res.status)) {
      const waitMs = computeOneNoteRetryDelayMs({
        status: res.status,
        attempt,
        retryAfterHeader,
        maxWaitMs: 90_000,
      });
      if (res.status === 429) {
        recordGraphThrottle(waitMs);
      }
      if (attempt < maxAttempts - 1) {
        await sleepWithCountdown(waitMs, signal, onWait
          ? (sec) => onWait(
            res.status === 429
              ? `微软 OneNote 接口触发限流（HTTP 429），正在自动等待 ${sec} 秒后重试（第 ${attempt + 1}/${maxAttempts - 1} 次）…`
              : `微软 OneNote 云端暂时繁忙（HTTP ${res.status}），${sec} 秒后自动重试…`,
          )
          : undefined);
        continue;
      }
    }
    throw new Error(formatOneNoteGraphError(res.status, res.text, retryAfterHeader));
  }
  throw new Error(formatOneNoteGraphError(429));
}

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/i.exec(dataUrl.trim());
    if (!match) return null;
    const mime = match[1] || 'application/octet-stream';
    const isBase64 = Boolean(match[2]);
    const payload = match[3] || '';
    if (isBase64) {
      return base64ToBlob(payload.replace(/\s+/g, ''), mime);
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return null;
  }
}

function inferImageExt(mime?: string): string {
  const lower = (mime || '').split(';')[0].trim().toLowerCase();
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'jpg';
  if (lower === 'image/webp') return 'webp';
  if (lower === 'image/gif') return 'gif';
  if (lower === 'image/svg+xml') return 'svg';
  if (lower === 'image/bmp') return 'bmp';
  return 'png';
}

function isUnexpectedErrorMime(mime: string, expectImage: boolean): boolean {
  if (!expectImage) return false;
  const lower = mime.toLowerCase();
  return lower.startsWith('text/html') || lower.includes('application/json');
}

interface VaultFetchResult {
  ok: boolean;
  status: number;
  mime: string;
  sha256: string;
  ext: string;
  size: number;
  width?: number | null;
  height?: number | null;
  retryAfter?: string | null;
  error?: string | null;
}

async function downloadGraphBinaryToVault(
  url: string,
  tokenRef: { current: string },
  fallbackUrl?: string,
  expectImage = false,
  extHint?: string,
  signal?: AbortSignal,
  onWait?: (message: string) => void,
): Promise<{ result: VaultFetchResult | null; reason?: string; skipped?: boolean }> {
  if (!isTauriRuntime() || signal?.aborted || url.trim().toLowerCase().startsWith('data:')) {
    return { result: null, skipped: true };
  }
  const candidates = buildOneNoteResourceDownloadCandidates(url, fallbackUrl);
  let lastReason = '未知错误';
  let refreshedOnce = false;
  let graphThrottledOut = false;
  for (const candidate of candidates) {
    if (signal?.aborted) return { result: null, reason: '导入已取消' };
    if (candidate.withAuth && graphThrottledOut) continue;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (signal?.aborted) return { result: null, reason: '导入已取消' };
      if (candidate.withAuth) {
        try {
          await waitForGraphThrottleGate(signal, onWait);
        } catch {
          return { result: null, reason: '导入已取消' };
        }
      }
      const headers: Record<string, string> = candidate.withAuth
        ? { Authorization: `Bearer ${tokenRef.current}` }
        : {};
      try {
        const payload = await tauriInvoke<VaultFetchResult>('fetch_remote_binary_to_vault', {
          url: candidate.url,
          headers,
          extHint: extHint ?? null,
        });
        if (payload.ok && payload.sha256 && payload.size > 0) {
          if (isUnexpectedErrorMime(payload.mime || '', expectImage)) {
            lastReason = `返回内容类型异常 (${payload.mime})`;
            break;
          }
          return { result: payload };
        }
        if (payload.status === 401 && candidate.withAuth && !refreshedOnce) {
          refreshedOnce = true;
          try {
            tokenRef.current = await ensureOneNoteAccessToken(true);
            continue;
          } catch { /* fall through */ }
        }
        if (isRetryableOneNoteHttpStatus(payload.status)) {
          const waitMs = computeOneNoteRetryDelayMs({
            status: payload.status,
            attempt,
            retryAfterHeader: payload.retryAfter,
            maxWaitMs: 65_000,
          });
          if (payload.status === 429) recordGraphThrottle(waitMs);
          if (attempt < 2) {
            await sleepWithCountdown(waitMs, signal, onWait
              ? (sec) => onWait(
                payload.status === 429
                  ? `微软 OneNote 接口触发限流（HTTP 429），正在自动等待 ${sec} 秒后继续下载资源…`
                  : `微软 OneNote 资源繁忙（HTTP ${payload.status}），${sec} 秒后重试…`,
              )
              : undefined);
            continue;
          }
          if (payload.status === 429 && candidate.withAuth) {
            graphThrottledOut = true;
            lastReason = 'HTTP 429（微软接口限流）';
            break;
          }
        }
        const detail = payload.error ? `: ${payload.error.slice(0, 80)}` : '';
        lastReason = `HTTP ${payload.status}${detail}`;
        break;
      } catch (err) {
        lastReason = err instanceof Error ? err.message : String(err);
        if (attempt < 2) {
          await sleep(900 * (attempt + 1), signal);
          continue;
        }
      }
    }
  }
  return { result: null, reason: lastReason };
}

async function downloadGraphBinary(
  url: string,
  tokenRef: { current: string },
  fallbackUrl?: string,
  expectImage = false,
  signal?: AbortSignal,
  onWait?: (message: string) => void,
): Promise<{ blob: Blob | null; reason?: string }> {
  if (signal?.aborted) return { blob: null, reason: '导入已取消' };
  if (url.trim().toLowerCase().startsWith('data:')) {
    const inlineBlob = dataUrlToBlob(url);
    return inlineBlob ? { blob: inlineBlob } : { blob: null, reason: '内联图片解码失败' };
  }

  const candidates = buildOneNoteResourceDownloadCandidates(url, fallbackUrl);
  let lastReason = '未知错误';
  let refreshedOnce = false;
  let graphThrottledOut = false;

  for (const candidate of candidates) {
    if (signal?.aborted) return { blob: null, reason: '导入已取消' };
    if (candidate.withAuth && graphThrottledOut) continue;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (signal?.aborted) return { blob: null, reason: '导入已取消' };
      if (candidate.withAuth) {
        try {
          await waitForGraphThrottleGate(signal, onWait);
        } catch {
          return { blob: null, reason: '导入已取消' };
        }
      }
      const headers: Record<string, string> = candidate.withAuth
        ? { Authorization: `Bearer ${tokenRef.current}` }
        : {};
      try {
        if (isTauriRuntime()) {
          const payload = await tauriInvoke<{
            ok: boolean;
            status: number;
            mime: string;
            dataBase64: string;
            retryAfter?: string | null;
            error?: string | null;
          }>('fetch_remote_binary', { url: candidate.url, headers });
          if (payload.ok && payload.dataBase64) {
            if (isUnexpectedErrorMime(payload.mime || '', expectImage)) {
              lastReason = `返回内容类型异常 (${payload.mime})`;
              break;
            }
            const blob = base64ToBlob(payload.dataBase64, payload.mime);
            if (blob.size > 0) return { blob };
            lastReason = '返回内容为空';
            break;
          }
          if (payload.status === 401 && candidate.withAuth && !refreshedOnce) {
            refreshedOnce = true;
            try {
              tokenRef.current = await ensureOneNoteAccessToken(true);
              continue;
            } catch { /* fall through */ }
          }
          if (isRetryableOneNoteHttpStatus(payload.status)) {
            const waitMs = computeOneNoteRetryDelayMs({
              status: payload.status,
              attempt,
              retryAfterHeader: payload.retryAfter,
              maxWaitMs: 65_000,
            });
            if (payload.status === 429) recordGraphThrottle(waitMs);
            if (attempt < 2) {
              await sleepWithCountdown(waitMs, signal, onWait
                ? (sec) => onWait(
                  payload.status === 429
                    ? `微软 OneNote 接口触发限流（HTTP 429），正在自动等待 ${sec} 秒后继续下载资源…`
                    : `微软 OneNote 资源繁忙（HTTP ${payload.status}），${sec} 秒后重试…`,
                )
                : undefined);
              continue;
            }
            if (payload.status === 429 && candidate.withAuth) {
              graphThrottledOut = true;
              lastReason = 'HTTP 429（微软接口限流）';
              break;
            }
          }
          const detail = payload.error ? `: ${payload.error.slice(0, 80)}` : '';
          lastReason = `HTTP ${payload.status}${detail}`;
          break;
        }

        const res = await fetch(candidate.url, { headers, signal });
        if (res.ok) {
          const mime = res.headers.get('content-type')?.split(';')[0].trim() || '';
          if (isUnexpectedErrorMime(mime, expectImage)) {
            lastReason = `返回内容类型异常 (${mime})`;
            break;
          }
          const blob = await res.blob();
          if (blob.size > 0) return { blob };
          lastReason = '返回内容为空';
          break;
        }
        if (res.status === 401 && candidate.withAuth && !refreshedOnce) {
          refreshedOnce = true;
          try {
            tokenRef.current = await ensureOneNoteAccessToken(true);
            continue;
          } catch { /* fall through */ }
        }
        if (isRetryableOneNoteHttpStatus(res.status)) {
          const waitMs = computeOneNoteRetryDelayMs({
            status: res.status,
            attempt,
            retryAfterHeader: res.headers.get('retry-after'),
            maxWaitMs: 65_000,
          });
          if (res.status === 429) recordGraphThrottle(waitMs);
          if (attempt < 2) {
            await sleepWithCountdown(waitMs, signal, onWait
              ? (sec) => onWait(
                res.status === 429
                  ? `微软 OneNote 接口触发限流（HTTP 429），正在自动等待 ${sec} 秒后继续下载资源…`
                  : `微软 OneNote 资源繁忙（HTTP ${res.status}），${sec} 秒后重试…`,
              )
              : undefined);
            continue;
          }
          if (res.status === 429 && candidate.withAuth) {
            graphThrottledOut = true;
            lastReason = 'HTTP 429（微软接口限流）';
            break;
          }
        }
        lastReason = `HTTP ${res.status}`;
        break;
      } catch (err) {
        if (signal?.aborted) return { blob: null, reason: '导入已取消' };
        lastReason = err instanceof Error ? err.message : String(err);
        if (attempt < 2) {
          await sleep(900 * (attempt + 1), signal);
          continue;
        }
        break;
      }
    }
  }

  return { blob: null, reason: lastReason };
}

const MAX_GRAPH_PAGINATION_REQUESTS = 2000;

async function fetchAllGraphValues<T>(
  initialUrl: string,
  tokenRef: { current: string },
  signal?: AbortSignal,
  onTruncated?: (fetchedCount: number) => void,
  onWait?: (message: string) => void,
): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = initialUrl;
  let pageCount = 0;
  while (url && pageCount < MAX_GRAPH_PAGINATION_REQUESTS) {
    throwIfAborted(signal);
    const raw = await graphFetchWithRetry(url, tokenRef, undefined, signal, onWait);
    const json = JSON.parse(raw) as { value?: T[]; '@odata.nextLink'?: string };
    if (Array.isArray(json.value)) {
      items.push(...json.value);
    }
    url = typeof json['@odata.nextLink'] === 'string' ? json['@odata.nextLink'] : null;
    pageCount += 1;
  }
  if (url) {
    onTruncated?.(items.length);
  }
  return items;
}

interface GraphSectionItem {
  id: string;
  displayName?: string;
}

interface GraphSectionGroupItem {
  id: string;
  displayName?: string;
  sections?: GraphSectionItem[];
  'sections@odata.nextLink'?: string;
  sectionGroups?: GraphSectionGroupItem[];
  'sectionGroups@odata.nextLink'?: string;
}

interface GraphNotebookExpandedItem {
  id: string;
  displayName?: string;
  sections?: GraphSectionItem[];
  'sections@odata.nextLink'?: string;
  sectionGroups?: GraphSectionGroupItem[];
  'sectionGroups@odata.nextLink'?: string;
}

async function fetchSectionsInGroup(
  groupId: string,
  prefix: string,
  tokenRef: { current: string },
  out: OneNoteCloudSection[],
  signal?: AbortSignal,
  depth = 0,
  onWait?: (message: string) => void,
): Promise<void> {
  if (depth > 8) return;
  try {
    // Prefer $expand on the sectionGroup itself so sections + child groups take 1 request instead of 2.
    let secs: GraphSectionItem[] | null = null;
    let subs: GraphSectionGroupItem[] | null = null;
    try {
      const raw = await graphFetchWithRetry(
        `https://graph.microsoft.com/v1.0/me/onenote/sectionGroups/${encodeURIComponent(groupId)}?$select=id,displayName&$expand=sections($select=id,displayName),sectionGroups($select=id,displayName)`,
        tokenRef,
        undefined,
        signal,
        onWait,
      );
      const grp = JSON.parse(raw) as GraphSectionGroupItem;
      secs = Array.isArray(grp.sections) ? [...grp.sections] : [];
      if (typeof grp['sections@odata.nextLink'] === 'string') {
        secs.push(...await fetchAllGraphValues<GraphSectionItem>(grp['sections@odata.nextLink'], tokenRef, signal, undefined, onWait));
      }
      subs = Array.isArray(grp.sectionGroups) ? [...grp.sectionGroups] : [];
      if (typeof grp['sectionGroups@odata.nextLink'] === 'string') {
        subs.push(...await fetchAllGraphValues<GraphSectionGroupItem>(grp['sectionGroups@odata.nextLink'], tokenRef, signal, undefined, onWait));
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : '';
      if (/HTTP 429|HTTP 401|HTTP 403/i.test(msg)) throw err;
      // Fallback to separate endpoints if $expand is unsupported for this group
      secs = await fetchAllGraphValues<GraphSectionItem>(
        `https://graph.microsoft.com/v1.0/me/onenote/sectionGroups/${encodeURIComponent(groupId)}/sections?$select=id,displayName&$top=100`,
        tokenRef,
        signal,
        undefined,
        onWait,
      );
      subs = await fetchAllGraphValues<GraphSectionGroupItem>(
        `https://graph.microsoft.com/v1.0/me/onenote/sectionGroups/${encodeURIComponent(groupId)}/sectionGroups?$select=id,displayName&$top=100`,
        tokenRef,
        signal,
        undefined,
        onWait,
      );
    }

    for (const sec of secs) {
      const secName = sec.displayName || '未命名分节';
      out.push({
        id: sec.id,
        displayName: secName,
        groupPath: prefix,
        label: prefix ? `${prefix} / ${secName}` : secName,
      });
    }
    for (const sub of subs) {
      const subName = sub.displayName || '未命名分节组';
      const nextPrefix = prefix ? `${prefix} / ${subName}` : subName;
      await sleep(120, signal);
      await fetchSectionsInGroup(sub.id, nextPrefix, tokenRef, out, signal, depth + 1, onWait);
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    /* Ignore inaccessible individual section groups so other notebooks/sections still load. */
  }
}

/** Discover all OneNote notebooks and sections (using single-shot $expand to minimize Graph requests and avoid HTTP 429). */
export async function fetchOneNoteCatalog(
  signal?: AbortSignal,
  onStatus?: (message: string) => void,
  onWarning?: (warning: string) => void,
): Promise<OneNoteCloudNotebook[]> {
  onStatus?.('正在连接微软 OneNote 云端，读取笔记本与分节目录…');
  const tokenRef = { current: await ensureOneNoteAccessToken() };

  // Fast path: 1 request fetches all notebooks + top-level sections + top-level sectionGroups.
  let expandedNotebooks: GraphNotebookExpandedItem[] | null = null;
  try {
    expandedNotebooks = await fetchAllGraphValues<GraphNotebookExpandedItem>(
      'https://graph.microsoft.com/v1.0/me/onenote/notebooks?$select=id,displayName&$expand=sections($select=id,displayName),sectionGroups($select=id,displayName)&$top=100',
      tokenRef,
      signal,
      undefined,
      onStatus,
    );
  } catch (err) {
    if (signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : '';
    // Re-throw auth or rate-limit errors immediately; only fall back if Microsoft rejects $expand itself.
    if (/HTTP 429|HTTP 401|HTTP 403/i.test(msg)) {
      throw err;
    }
  }

  if (expandedNotebooks !== null) {
    const notebooks: OneNoteCloudNotebook[] = [];
    for (const nb of expandedNotebooks) {
      throwIfAborted(signal);
      const nbName = nb.displayName || 'OneNote 笔记本';
      const sections: OneNoteCloudSection[] = [];
      const topSections = Array.isArray(nb.sections) ? [...nb.sections] : [];
      if (typeof nb['sections@odata.nextLink'] === 'string') {
        onStatus?.(`正在加载笔记本「${nbName}」的其余分节…`);
        topSections.push(
          ...await fetchAllGraphValues<GraphSectionItem>(nb['sections@odata.nextLink'], tokenRef, signal, undefined, onStatus),
        );
      }
      for (const sec of topSections) {
        const secName = sec.displayName || '未命名分节';
        sections.push({
          id: sec.id,
          displayName: secName,
          label: secName,
        });
      }
      const topGroups = Array.isArray(nb.sectionGroups) ? [...nb.sectionGroups] : [];
      if (typeof nb['sectionGroups@odata.nextLink'] === 'string') {
        topGroups.push(
          ...await fetchAllGraphValues<GraphSectionGroupItem>(nb['sectionGroups@odata.nextLink'], tokenRef, signal, undefined, onStatus),
        );
      }
      if (topGroups.length > 0) {
        onStatus?.(`正在展开笔记本「${nbName}」中的 ${topGroups.length} 个分节组…`);
        for (const grp of topGroups) {
          throwIfAborted(signal);
          await sleep(120, signal);
          await fetchSectionsInGroup(grp.id, grp.displayName || '分节组', tokenRef, sections, signal, 0, onStatus);
        }
      }
      notebooks.push({
        id: nb.id,
        displayName: nbName,
        sections,
      });
    }
    if (notebooks.length > 0) {
      saveOneNoteCatalogCache(notebooks);
    }
    return notebooks;
  }

  // Fallback path: separate queries per notebook when $expand is rejected by Graph
  const nbs = await fetchAllGraphValues<{ id: string; displayName: string }>(
    'https://graph.microsoft.com/v1.0/me/onenote/notebooks?$select=id,displayName&$top=100',
    tokenRef,
    signal,
    undefined,
    onStatus,
  );
  const notebooks: OneNoteCloudNotebook[] = [];
  let failedNotebookCount = 0;
  const failedNotebookNames: string[] = [];
  let lastNotebookError: unknown = null;

  for (let nbIdx = 0; nbIdx < nbs.length; nbIdx += 1) {
    const nb = nbs[nbIdx];
    throwIfAborted(signal);
    if (nbIdx > 0) await sleep(150, signal);
    const nbName = nb.displayName || 'OneNote 笔记本';
    onStatus?.(`正在读取笔记本「${nbName}」的分节目录…`);
    const sections: OneNoteCloudSection[] = [];
    try {
      const secs = await fetchAllGraphValues<{ id: string; displayName: string }>(
        `https://graph.microsoft.com/v1.0/me/onenote/notebooks/${encodeURIComponent(nb.id)}/sections?$select=id,displayName&$top=100`,
        tokenRef,
        signal,
        undefined,
        onStatus,
      );
      for (const sec of secs) {
        sections.push({
          id: sec.id,
          displayName: sec.displayName || '未命名分节',
          label: sec.displayName || '未命名分节',
        });
      }
      try {
        const grps = await fetchAllGraphValues<{ id: string; displayName: string }>(
          `https://graph.microsoft.com/v1.0/me/onenote/notebooks/${encodeURIComponent(nb.id)}/sectionGroups?$select=id,displayName&$top=100`,
          tokenRef,
          signal,
          undefined,
          onStatus,
        );
        for (const grp of grps) {
          await sleep(120, signal);
          await fetchSectionsInGroup(grp.id, grp.displayName, tokenRef, sections, signal, 0, onStatus);
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        onWarning?.(`笔记本「${nbName}」的部分分节组未能加载，已展示其余分节`);
      }
      notebooks.push({
        id: nb.id,
        displayName: nbName,
        sections,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      failedNotebookCount += 1;
      failedNotebookNames.push(nbName);
      lastNotebookError = err;
    }
  }

  if (nbs.length > 0 && notebooks.length === 0 && failedNotebookCount > 0) {
    throw lastNotebookError instanceof Error
      ? lastNotebookError
      : new Error('读取 OneNote 笔记本分节目录失败');
  }
  if (failedNotebookCount > 0) {
    onWarning?.(`有 ${failedNotebookCount} 个云端笔记本因网络或权限未能列出（${failedNotebookNames.slice(0, 3).join('、')}${failedNotebookNames.length > 3 ? ' 等' : ''}），其余已正常加载`);
  }
  if (notebooks.length > 0) {
    saveOneNoteCatalogCache(notebooks);
  }
  return notebooks;
}

export async function fetchOneNoteSectionPages(
  sectionId: string,
  tokenOrRef: string | { current: string },
  signal?: AbortSignal,
  onTruncated?: (fetchedCount: number) => void,
  onWait?: (message: string) => void,
): Promise<OneNoteCloudPageMeta[]> {
  const tokenRef = typeof tokenOrRef === 'string' ? { current: tokenOrRef } : tokenOrRef;
  const rawPages = await fetchAllGraphValues<{
    id: string;
    title?: string;
    level?: number;
    order?: number;
    createdDateTime?: string;
  }>(
    `https://graph.microsoft.com/v1.0/me/onenote/sections/${encodeURIComponent(sectionId)}/pages?pagelevel=true&$select=id,title,level,order,createdDateTime&$top=100`,
    tokenRef,
    signal,
    onTruncated,
    onWait,
  );
  const pages: OneNoteCloudPageMeta[] = rawPages.map((p, idx) => {
    const parsedTime = p.createdDateTime ? Date.parse(p.createdDateTime) : Number.NaN;
    return {
      id: p.id,
      title: (p.title || '无标题页面').trim(),
      level: typeof p.level === 'number' ? p.level : 0,
      order: typeof p.order === 'number' ? p.order : idx,
      createdAt: Number.isFinite(parsedTime) ? parsedTime : undefined,
    };
  });
  return pages.sort((a, b) => a.order - b.order);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeOneNoteAlt(alt: string): string {
  const collapsed = alt.replace(/\s+/g, ' ').trim();
  if (!collapsed) return 'image';
  return collapsed.length > 200 ? `${collapsed.slice(0, 200)}…` : collapsed;
}

function buildInlineImgTag(assetId: string, alt: string, width?: number): string {
  const widthStyle = width ? `width:${width}px;max-width:100%` : 'max-width:100%';
  return `<img class="inline-image" data-asset-id="${escapeHtml(assetId)}" alt="${escapeHtml(sanitizeOneNoteAlt(alt))}" style="${widthStyle}" />`;
}

async function populateOneNotePageFromHtml(params: {
  pageId: string;
  pageTitle: string;
  rawHtml: string;
  tokenRef: { current: string };
  signal?: AbortSignal;
  batch?: ImportBatchBuffer;
  pageHasLock?: boolean;
  onSubProgress?: (phase: string) => void;
}): Promise<{
  mediaCount: number;
  attachmentCount: number;
  warnings: string[];
  failedItems: OneNoteFailedItem[];
}> {
  const { pageId, pageTitle, rawHtml, tokenRef, signal, batch, pageHasLock = false, onSubProgress } = params;
  const st = useStore.getState();
  const parsed = parseOneNoteGraphHtml(rawHtml);
  const warnings: string[] = [];
  const failedItems: OneNoteFailedItem[] = [];
  let mediaCount = 0;
  let attachmentCount = 0;
  let blockZ = 0;
  const canUseDirectVault = isTauriRuntime() && !pageHasLock;

  const totalMediaItems =
    parsed.blocks.reduce((sum, b) => sum + b.images.length, 0) + parsed.attachments.length;
  let finishedMediaItems = 0;
  const reportMediaTick = () => {
    finishedMediaItems += 1;
    if (totalMediaItems > 1) {
      onSubProgress?.(`下载图片与附件 (${finishedMediaItems}/${totalMediaItems})`);
    }
  };
  if (totalMediaItems >= 3) {
    onSubProgress?.(`下载图片与附件 (0/${totalMediaItems})`);
  }

  if (parsed.blocks.length === 0) {
    blockZ += 1;
    if (batch) { batch.addBlock(createImportTextBlock(pageId, 48, 36, '<p><br></p>', blockZ)); }
    else { st.addTextBlock(pageId, 48, 36, '<p><br></p>', { focus: false, history: false }); }
  }

  if (parsed.blocks.some((b) => b.html.includes('inline-equation'))) {
    await ensureMathConverter().catch(() => {});
  }

  let failCounter = 0;
  const consumedAttachmentTokens = new Set<string>();
  let maxBottomY = 220;

  for (const blk of parsed.blocks) {
    let html = blk.html;
    const pendingFailedImages: Array<{
      placeholderMarker: string;
      url: string;
      fallbackUrl?: string;
      mime?: string;
      alt: string;
      width?: number;
      reason?: string;
    }> = [];
    const pendingFailedAttachments: Array<{
      placeholderMarker: string;
      url: string;
      name: string;
      mime: string;
      reason?: string;
    }> = [];

    // Controlled 3-way concurrency for per-block images (Graph URLs are smoothly paced via graphPacer)
    const imgOutcomes = await runWithConcurrency(blk.images, 3, async (imgRef) => {
      if (signal?.aborted) return { imgRef, assetId: null as string | null, reason: '导入已取消' };
      try {
        const isSvgHint = /svg/i.test(imgRef.mime || '');
        if (canUseDirectVault && !isSvgHint && !imgRef.url.trim().toLowerCase().startsWith('data:')) {
          const vaultRes = await downloadGraphBinaryToVault(
            imgRef.url,
            tokenRef,
            imgRef.fallbackUrl,
            true,
            inferImageExt(imgRef.mime),
            signal,
            onSubProgress,
          );
          if (vaultRes.result) {
            const r = vaultRes.result;
            const isSvgMime = /svg/i.test(r.mime || '');
            if (!isSvgMime && typeof r.width === 'number' && r.width > 0 && typeof r.height === 'number' && r.height > 0) {
              const registered = await registerPreStagedImageAsset({
                sha256: r.sha256,
                ext: r.ext,
                size: r.size,
                width: r.width,
                height: r.height,
                name: `onenote-${imgRef.alt.slice(0, 24) || 'img'}.${r.ext}`,
                mime: r.mime || imgRef.mime || 'image/png',
                targetPageId: pageId,
              });
              if (registered) return { imgRef, assetId: registered.id, reason: undefined };
            }
            // Only fall through to browser decode when the binary succeeded but lacked dimensions / was SVG.
          } else if (!vaultRes.skipped) {
            // Direct vault HTTP download already exhausted retries on the same Rust HTTP client; do not double-retry.
            return { imgRef, assetId: null as string | null, reason: vaultRes.reason };
          }
        }
        const downloaded = await downloadGraphBinary(imgRef.url, tokenRef, imgRef.fallbackUrl, true, signal, onSubProgress);
        if (downloaded.blob) {
          try {
            const ext = inferImageExt(downloaded.blob.type || imgRef.mime);
            const asset = await createAsset(
              downloaded.blob,
              `onenote-${imgRef.alt.slice(0, 24) || 'img'}.${ext}`,
              { targetPageId: pageId },
            );
            return { imgRef, assetId: asset.id, reason: undefined };
          } catch (err) {
            return {
              imgRef,
              assetId: null as string | null,
              reason: err instanceof Error ? err.message : '图片解码或保存失败',
            };
          }
        }
        return { imgRef, assetId: null as string | null, reason: downloaded.reason };
      } catch (err) {
        return {
          imgRef,
          assetId: null as string | null,
          reason: err instanceof Error ? err.message : '图片处理失败',
        };
      } finally {
        reportMediaTick();
      }
    });

    for (const outcome of imgOutcomes) {
      const { imgRef, assetId, reason } = outcome;
      if (assetId) {
        html = html.split(imgRef.token).join(buildInlineImgTag(assetId, imgRef.alt, imgRef.width));
        mediaCount += 1;
      } else {
        failCounter += 1;
        const placeholderMarker = `[图片下载失败 #${failCounter}]`;
        html = html.split(imgRef.token).join(`<span style="color:var(--text-tertiary)">${placeholderMarker}</span>`);
        pendingFailedImages.push({
          placeholderMarker,
          url: imgRef.url,
          fallbackUrl: imgRef.fallbackUrl,
          mime: imgRef.mime,
          alt: imgRef.alt,
          width: imgRef.width,
          reason,
        });
      }
    }

    const inlineAtts = parsed.attachments.filter((att) => Boolean(att.token && html.includes(att.token)));
    for (const att of inlineAtts) { if (att.token) consumedAttachmentTokens.add(att.token); }

    const inlineAttOutcomes = await runWithConcurrency(inlineAtts, 3, async (att) => {
      if (signal?.aborted) return { att, saved: null as { assetId: string; size: number; mime: string } | null, reason: '导入已取消' };
      try {
        if (canUseDirectVault && !att.url.trim().toLowerCase().startsWith('data:')) {
          const extHint = att.name.includes('.') ? att.name.split('.').pop()?.toLowerCase() : undefined;
          const vaultRes = await downloadGraphBinaryToVault(att.url, tokenRef, undefined, false, extHint, signal, onSubProgress);
          if (vaultRes.result) {
            const r = vaultRes.result;
            const resolvedMime = att.mime || r.mime || 'application/octet-stream';
            const registered = await registerPreStagedFileAsset({
              sha256: r.sha256,
              ext: r.ext,
              size: r.size,
              name: att.name,
              mime: resolvedMime,
              targetPageId: pageId,
            });
            if (registered) {
              return { att, saved: { assetId: registered.id, size: r.size, mime: resolvedMime }, reason: undefined };
            }
          } else if (!vaultRes.skipped) {
            return { att, saved: null, reason: vaultRes.reason };
          }
        }
        const downloaded = await downloadGraphBinary(att.url, tokenRef, undefined, false, signal, onSubProgress);
        if (downloaded.blob) {
          try {
            const resolvedMime = att.mime || downloaded.blob.type || 'application/octet-stream';
            const asset = await createFileAsset(downloaded.blob, att.name, resolvedMime, { targetPageId: pageId });
            return {
              att,
              saved: { assetId: asset.id, size: asset.size ?? downloaded.blob.size, mime: resolvedMime },
              reason: undefined,
            };
          } catch (err) {
            return { att, saved: null, reason: err instanceof Error ? err.message : '附件保存失败' };
          }
        }
        return { att, saved: null, reason: downloaded.reason };
      } catch (err) {
        return { att, saved: null, reason: err instanceof Error ? err.message : '附件处理失败' };
      } finally {
        reportMediaTick();
      }
    });

    for (const outcome of inlineAttOutcomes) {
      const { att, saved, reason } = outcome;
      if (!att.token) continue;
      if (saved) {
        const chipHtml = buildInlineAttachmentHtml({
          assetId: saved.assetId,
          name: att.name,
          size: saved.size,
          mime: saved.mime,
          variant: 'chip',
          sizePreset: 'sm',
        });
        html = html.split(att.token).join(chipHtml);
        attachmentCount += 1;
      } else {
        failCounter += 1;
        const placeholderMarker = `[附件下载失败 #${failCounter}: ${att.name}]`;
        html = html.split(att.token).join(`<span style="color:var(--text-tertiary)">${escapeHtml(placeholderMarker)}</span>`);
        pendingFailedAttachments.push({
          placeholderMarker,
          url: att.url,
          name: att.name,
          mime: att.mime,
          reason,
        });
      }
    }

    const cleanHtml = sanitizePastedHtml(html) || '<p><br></p>';
    blockZ += 1;
    let blockId: string;
    if (batch) {
      const textBlk = createImportTextBlock(pageId, blk.x, blk.y, cleanHtml, blockZ, {
        precisePosition: true,
        width: blk.width,
      });
      batch.addBlock(textBlk);
      blockId = textBlk.id;
    } else {
      blockId = st.addTextBlock(pageId, blk.x, blk.y, cleanHtml, {
        precisePosition: true,
        width: blk.width,
        focus: false,
        history: false,
      });
    }
    maxBottomY = Math.max(maxBottomY, blk.y + estimateHtmlBlockHeight(cleanHtml) + 24);

    for (const fi of pendingFailedImages) {
      failedItems.push({
        kind: 'image',
        localPageId: pageId,
        blockId,
        placeholderMarker: fi.placeholderMarker,
        pageTitle,
        url: fi.url,
        fallbackUrl: fi.fallbackUrl,
        mime: fi.mime,
        alt: fi.alt,
        width: fi.width,
        reason: fi.reason,
      });
      if (!signal?.aborted) {
        warnings.push(`图片下载失败（页面：${pageTitle}${fi.reason ? `，${fi.reason}` : ''}）`);
      }
    }
    for (const fa of pendingFailedAttachments) {
      failedItems.push({
        kind: 'attachment',
        localPageId: pageId,
        blockId,
        placeholderMarker: fa.placeholderMarker,
        pageTitle,
        url: fa.url,
        name: fa.name,
        mime: fa.mime,
        y: blk.y,
        reason: fa.reason,
      });
      if (!signal?.aborted) {
        warnings.push(`附件「${fa.name}」下载失败（页面：${pageTitle}${fa.reason ? `，${fa.reason}` : ''}）`);
      }
    }
  }

  let attY = maxBottomY;
  const trailingAtts = parsed.attachments.filter((att) => !(att.token && consumedAttachmentTokens.has(att.token)));
  const trailingOutcomes = await runWithConcurrency(trailingAtts, 3, async (att) => {
    if (signal?.aborted) return { att, saved: null as { assetId: string; size: number; mime: string } | null, reason: '导入已取消' };
    try {
      if (canUseDirectVault && !att.url.trim().toLowerCase().startsWith('data:')) {
        const extHint = att.name.includes('.') ? att.name.split('.').pop()?.toLowerCase() : undefined;
        const vaultRes = await downloadGraphBinaryToVault(att.url, tokenRef, undefined, false, extHint, signal, onSubProgress);
        if (vaultRes.result) {
          const r = vaultRes.result;
          const resolvedMime = att.mime || r.mime || 'application/octet-stream';
          const registered = await registerPreStagedFileAsset({
            sha256: r.sha256,
            ext: r.ext,
            size: r.size,
            name: att.name,
            mime: resolvedMime,
            targetPageId: pageId,
          });
          if (registered) {
            return { att, saved: { assetId: registered.id, size: r.size, mime: resolvedMime }, reason: undefined };
          }
        } else if (!vaultRes.skipped) {
          return { att, saved: null, reason: vaultRes.reason };
        }
      }
      const downloaded = await downloadGraphBinary(att.url, tokenRef, undefined, false, signal, onSubProgress);
      if (downloaded.blob) {
        try {
          const resolvedMime = att.mime || downloaded.blob.type || 'application/octet-stream';
          const asset = await createFileAsset(downloaded.blob, att.name, resolvedMime, { targetPageId: pageId });
          return {
            att,
            saved: { assetId: asset.id, size: asset.size ?? downloaded.blob.size, mime: resolvedMime },
            reason: undefined,
          };
        } catch (err) {
          return { att, saved: null, reason: err instanceof Error ? err.message : '附件保存失败' };
        }
      }
      return { att, saved: null, reason: downloaded.reason };
    } catch (err) {
      return { att, saved: null, reason: err instanceof Error ? err.message : '附件处理失败' };
    } finally {
      reportMediaTick();
    }
  });

  for (const outcome of trailingOutcomes) {
    const { att, saved, reason } = outcome;
    if (saved) {
      blockZ += 1;
      if (batch) {
        batch.addBlock(createImportAttachmentBlock(pageId, 48, attY, {
          assetId: saved.assetId,
          name: att.name,
          size: saved.size,
          mime: saved.mime,
        }, blockZ));
      } else {
        useStore.getState().commitImportBatch({
          blocks: [createImportAttachmentBlock(pageId, 48, attY, {
            assetId: saved.assetId,
            name: att.name,
            size: saved.size,
            mime: saved.mime,
          }, blockZ)],
        });
      }
      attY += 76;
      attachmentCount += 1;
    } else {
      failedItems.push({
        kind: 'attachment',
        localPageId: pageId,
        pageTitle,
        url: att.url,
        name: att.name,
        mime: att.mime,
        y: attY,
        reason,
      });
      if (!signal?.aborted) {
        warnings.push(`附件「${att.name}」下载失败（页面：${pageTitle}${reason ? `，${reason}` : ''}）`);
      }
      attY += 76;
    }
  }

  return { mediaCount, attachmentCount, warnings, failedItems };
}

export async function importOneNoteCloudSections(
  params: {
    notebookName: string;
    sections: OneNoteCloudSection[];
    targetMode: 'new-notebook' | 'current-notebook';
    skipDuplicates?: boolean;
    signal?: AbortSignal;
  },
  onProgress?: (p: OneNoteImportProgress) => void,
): Promise<OneNoteImportResult> {
  if (params.sections.length === 0) {
    throw new Error('请至少勾选一个 OneNote 分节');
  }

  const { signal } = params;
  const skipDuplicates = params.targetMode === 'current-notebook' && Boolean(params.skipDuplicates);
  const tokenRef = { current: await ensureOneNoteAccessToken() };
  const warnings: string[] = [];
  const failedItems: OneNoteFailedItem[] = [];
  let cancelled = false;

  onProgress?.({ current: 0, total: params.sections.length, phase: '获取页面目录…' });
  const sectionPagesList: Array<{ section: OneNoteCloudSection; pages: OneNoteCloudPageMeta[] }> = [];
  let totalPages = 0;
  for (let i = 0; i < params.sections.length; i += 1) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    const sec = params.sections[i];
    if (i > 0) await sleep(120, signal);
    try {
      const pages = await fetchOneNoteSectionPages(
        sec.id,
        tokenRef,
        signal,
        (count) => {
          warnings.push(`分节「${sec.label}」页面数量达到分页安全上限（已拉取 ${count} 篇），后续页面可能未完整列出`);
        },
        (waitMsg) => {
          onProgress?.({ current: i, total: params.sections.length, phase: waitMsg, detail: sec.label });
        },
      );
      sectionPagesList.push({ section: sec, pages });
      totalPages += pages.length;
    } catch (err) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      warnings.push(`分节「${sec.label}」获取页面列表失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (cancelled) {
    warnings.push('导入已手动停止，未创建任何新分节');
    return {
      sectionCount: 0,
      pageCount: 0,
      mediaCount: 0,
      attachmentCount: 0,
      skippedCount: 0,
      cancelled: true,
      warnings,
      failedItems,
    };
  }

  await useStore.getState().ensureAllBlocksLoaded();
  await db.flush().catch(() => {});
  const resumeAutoSync = pauseAutoSync();
  const resumeHistory = db.suspendHistoryCapture();
  const resumeAutoFlush = db.suspendAutoFlush();
  const resumeIdleLock = suspendIdleLock();
  useStore.getState().setImporting(true);
  const batch = new ImportBatchBuffer(120);

  const store = useStore.getState();
  let reusedDefaultSectionId: string | null = null;
  let targetNotebookId = store.currentNotebookId ?? '';
  let firstImportedSectionId: string | null = null;
  let firstImportedPageId: string | null = null;
  if (params.targetMode === 'new-notebook') {
    targetNotebookId = store.createNotebook(params.notebookName.trim() || 'OneNote 导入');
    const firstSec = useStore.getState().sections.find((s) => s.notebookId === targetNotebookId);
    if (firstSec) reusedDefaultSectionId = firstSec.id;
  }

  const importedIds = await loadImportedIdsForNotebook(targetNotebookId);
  let importedSectionsCount = 0;
  let donePages = 0;
  let importedPages = 0;
  let skippedCount = 0;
  let importedMedia = 0;
  let importedAttachments = 0;
  const totalWork = Math.max(1, totalPages);

  try {
    for (let sIdx = 0; sIdx < sectionPagesList.length; sIdx += 1) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const { section, pages } = sectionPagesList[sIdx];
      const currentStore = useStore.getState();
      let sectionId: string;
      let isReusedExisting = false;
      if (skipDuplicates && targetNotebookId) {
        const existingSec = currentStore.sections.find(
          (s) => s.notebookId === targetNotebookId && s.name.trim() === section.label.trim(),
        );
        if (existingSec) {
          const lockedOrMissingKey =
            isSectionLocked(existingSec, currentStore.unlockedIds)
            || (Boolean(existingSec.lockHash) && !getSessionLockKey(existingSec.id));
          if (lockedOrMissingKey) {
            sectionId = currentStore.createSection(`${section.label} (导入)`, { silent: true, skipDefaultPage: true });
            warnings.push(`分节「${section.label}」已加密锁定，已改导入至新分节「${section.label} (导入)」以防明文写入`);
          } else {
            sectionId = existingSec.id;
            isReusedExisting = true;
          }
        } else {
          sectionId = currentStore.createSection(section.label, { silent: true, skipDefaultPage: true });
        }
      } else if (sIdx === 0 && reusedDefaultSectionId) {
        sectionId = reusedDefaultSectionId;
        currentStore.renameSection(sectionId, section.label);
        const starters = useStore.getState().pages.filter((p) => p.sectionId === sectionId);
        if (starters.length === 1 && !useStore.getState().blocks.some((b) => b.pageId === starters[0].id)) {
          useStore.getState().deletePage(starters[0].id);
        }
      } else {
        sectionId = currentStore.createSection(section.label, { silent: true, skipDefaultPage: true });
      }

      if (!firstImportedSectionId && sectionId) firstImportedSectionId = sectionId;

      if (!isReusedExisting && sectionId) {
        const siblingCount = useStore.getState().sections.filter((s) => s.notebookId === targetNotebookId).length;
        const colorIdx = params.targetMode === 'new-notebook' ? sIdx : Math.max(0, siblingCount - 1);
        useStore.getState().setSectionColor(sectionId, SECTION_COLORS[colorIdx % SECTION_COLORS.length]);
      }
      importedSectionsCount += 1;

      let pageOrder = useStore.getState().pages
        .filter((p) => p.sectionId === sectionId)
        .reduce((m, p) => Math.max(m, p.order), 0);
      const targetSec = useStore.getState().sections.find((s) => s.id === sectionId);
      const secHasLock = Boolean(targetSec?.lockHash);

      if (pages.length === 0 && !isReusedExisting && sectionId) {
        pageOrder += 1;
        const emptyPg = createImportPage({ sectionId, title: '未命名页面', order: pageOrder });
        batch.addPage(emptyPg);
        if (!firstImportedPageId) firstImportedPageId = emptyPg.id;
      }

      // Snapshot pre-existing pages BEFORE importing this section.
      // Normal populated pages are counted in preExistingTitleCounts so skipDuplicates skips them;
      // failed placeholder pages (from a prior interrupted/429 run) are queued for in-place repair
      // instead of being skipped or duplicated.
      const preExistingTitleCounts = new Map<string, number>();
      const reusableFailedPagesByTitle = new Map<string, Array<{ pageId: string; placeholderBlockId: string }>>();
      if (isReusedExisting) {
        const snapState = useStore.getState();
        const sectionPages = snapState.pages.filter((p) => p.sectionId === sectionId);
        const sectionPageIds = new Set(sectionPages.map((p) => p.id));
        const blocksByPage = new Map<string, typeof snapState.blocks>();
        for (const b of snapState.blocks) {
          if (!sectionPageIds.has(b.pageId)) continue;
          let list = blocksByPage.get(b.pageId);
          if (!list) {
            list = [];
            blocksByPage.set(b.pageId, list);
          }
          list.push(b);
        }
        for (const p of sectionPages) {
          const key = p.title.trim();
          const pageBlocks = blocksByPage.get(p.id) ?? [];
          if (
            !isPageLocked(p, targetSec, snapState.unlockedIds)
            && isFailedOneNotePlaceholderBlocks(pageBlocks)
          ) {
            let queue = reusableFailedPagesByTitle.get(key);
            if (!queue) {
              queue = [];
              reusableFailedPagesByTitle.set(key, queue);
            }
            queue.push({ pageId: p.id, placeholderBlockId: pageBlocks[0].id });
          } else {
            preExistingTitleCounts.set(key, (preExistingTitleCounts.get(key) ?? 0) + 1);
          }
        }
      }

      // Track last page id at each OneNote nesting level (0, 1, 2)
      const lastByLevel: Record<number, string | undefined> = {};

      // Fetch HTML in small bounded batches (concurrency = 2) to stay friendly to Graph rate limits
      for (let i = 0; i < pages.length; i += 2) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
        const pageSlice = pages.slice(i, i + 2);
        // Decide duplicate skip or in-place failed-placeholder repair deterministically before parallel fetch
        const batchDecisions = pageSlice.map((meta) => {
          if (!skipDuplicates) {
            return { meta, shouldSkip: false, repairTarget: null as { pageId: string; placeholderBlockId: string } | null };
          }
          if (importedIds.has(meta.id)) {
            return { meta, shouldSkip: true, repairTarget: null as { pageId: string; placeholderBlockId: string } | null };
          }
          if (isReusedExisting) {
            const key = meta.title.trim();
            const failedQueue = reusableFailedPagesByTitle.get(key);
            if (failedQueue && failedQueue.length > 0) {
              const repairTarget = failedQueue.shift() ?? null;
              return { meta, shouldSkip: false, repairTarget };
            }
            const rem = preExistingTitleCounts.get(key) ?? 0;
            if (rem > 0) {
              preExistingTitleCounts.set(key, rem - 1);
              return { meta, shouldSkip: true, repairTarget: null as { pageId: string; placeholderBlockId: string } | null };
            }
          }
          return { meta, shouldSkip: false, repairTarget: null as { pageId: string; placeholderBlockId: string } | null };
        });
        const contents = await Promise.all(
          batchDecisions.map(async ({ meta, shouldSkip, repairTarget }) => {
            if (shouldSkip) {
              return { meta, repairTarget, rawHtml: null as string | null, error: null as string | null, skipped: true };
            }
            try {
              const rawHtml = await graphFetchWithRetry(
                `https://graph.microsoft.com/v1.0/me/onenote/pages/${encodeURIComponent(meta.id)}/content`,
                tokenRef,
                'text/html',
                signal,
                (waitMsg) => {
                  onProgress?.({
                    current: donePages,
                    total: totalWork,
                    phase: waitMsg,
                    detail: `${section.label} / ${meta.title}`,
                  });
                },
              );
              return { meta, repairTarget, rawHtml, error: null as string | null, skipped: false };
            } catch (err) {
              return {
                meta,
                repairTarget,
                rawHtml: null,
                error: err instanceof Error ? err.message : String(err),
                skipped: false,
              };
            }
          }),
        );

        for (const item of contents) {
          if (signal?.aborted) {
            cancelled = true;
            break;
          }
          donePages += 1;
          if (item.skipped) {
            skippedCount += 1;
            onProgress?.({
              current: donePages,
              total: totalWork,
              phase: '跳过已导入页面',
              detail: `${section.label} / ${item.meta.title}`,
            });
            continue;
          }
          onProgress?.({
            current: donePages,
            total: totalWork,
            phase: item.repairTarget ? '原地补齐此前失败页面' : '下载正文与图片附件',
            detail: `${section.label} / ${item.meta.title}`,
          });

          const lvl = Math.max(0, Math.min(2, item.meta.level));
          let pageId: string;

          if (item.repairTarget) {
            pageId = item.repairTarget.pageId;
            if (!firstImportedPageId) firstImportedPageId = pageId;
            lastByLevel[lvl] = pageId;
            if (!item.rawHtml) {
              const reason = item.error ?? '未知错误';
              failedItems.push({
                kind: 'page',
                remotePageId: item.meta.id,
                localPageId: pageId,
                placeholderBlockId: item.repairTarget.placeholderBlockId,
                pageTitle: item.meta.title,
                reason,
              });
              warnings.push(`页面「${item.meta.title}」补齐下载仍失败：${reason}`);
              continue;
            }
            useStore.getState().discardBlock(item.repairTarget.placeholderBlockId);
            importedPages += 1;
          } else {
            const parentId = lvl > 0 ? lastByLevel[lvl - 1] : undefined;
            pageOrder += 1;
            const newPage = createImportPage({
              sectionId,
              title: item.meta.title,
              order: pageOrder,
              parentId,
              createdAt: item.meta.createdAt,
            });
            pageId = newPage.id;
            batch.addPage(newPage);
            if (secHasLock) {
              await batch.flush();
            }
            if (!firstImportedPageId) firstImportedPageId = pageId;
            lastByLevel[lvl] = pageId;
            importedPages += 1;

            if (!item.rawHtml) {
              const reason = item.error ?? '未知错误';
              const placeholderBlk = createImportTextBlock(pageId, 48, 36, ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML, 1);
              batch.addBlock(placeholderBlk);
              failedItems.push({
                kind: 'page',
                remotePageId: item.meta.id,
                localPageId: pageId,
                placeholderBlockId: placeholderBlk.id,
                pageTitle: item.meta.title,
                reason,
              });
              warnings.push(`页面「${item.meta.title}」下载失败：${reason}`);
              await batch.maybeFlush();
              continue;
            }
          }

          try {
            const populated = await populateOneNotePageFromHtml({
              pageId,
              pageTitle: item.meta.title,
              rawHtml: item.rawHtml,
              tokenRef,
              signal,
              batch,
              pageHasLock: secHasLock,
              onSubProgress: (phase) => {
                onProgress?.({
                  current: donePages,
                  total: totalWork,
                  phase,
                  detail: `${section.label} / ${item.meta.title}`,
                });
              },
            });
            importedMedia += populated.mediaCount;
            importedAttachments += populated.attachmentCount;
            warnings.push(...populated.warnings);
            failedItems.push(...populated.failedItems);
            if (targetNotebookId) {
              importedIds.add(item.meta.id);
            }
          } catch (err) {
            if (signal?.aborted) {
              cancelled = true;
              break;
            }
            const reason = err instanceof Error ? err.message : String(err);
            const placeholderBlk = createImportTextBlock(pageId, 48, 36, ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML, 1);
            batch.addBlock(placeholderBlk);
            failedItems.push({
              kind: 'page',
              remotePageId: item.meta.id,
              localPageId: pageId,
              placeholderBlockId: placeholderBlk.id,
              pageTitle: item.meta.title,
              reason,
            });
            warnings.push(`页面「${item.meta.title}」导入解析失败（已跳过继续其余页面）：${reason}`);
          }
          await batch.maybeFlush();
        }
        if (cancelled) break;
      }
      await batch.flush();
      if (targetNotebookId) {
        await saveImportedIdsForNotebook(targetNotebookId, importedIds);
      }
      if (cancelled) break;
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
    skippedCount,
    cancelled,
    warnings,
    failedItems,
  };
}

export async function retryOneNoteFailedItems(
  failedItems: OneNoteFailedItem[],
  onProgress?: (p: OneNoteImportProgress) => void,
  signal?: AbortSignal,
): Promise<OneNoteRetryResult> {
  const tokenRef = { current: await ensureOneNoteAccessToken() };
  let recoveredPages = 0;
  let recoveredMedia = 0;
  let recoveredAttachments = 0;
  const remainingFailed: OneNoteFailedItem[] = [];
  const warnings: string[] = [];
  const total = Math.max(1, failedItems.length);
  const recoveredRemoteIdsByNb = new Map<string, Set<string>>();

  await db.flush().catch(() => {});
  const resumeAutoSync = pauseAutoSync();
  const resumeHistory = db.suspendHistoryCapture();
  const resumeIdleLock = suspendIdleLock();

  try {
  for (let i = 0; i < failedItems.length; i += 1) {
    const item = failedItems[i];
    if (signal?.aborted) {
      remainingFailed.push(...failedItems.slice(i));
      warnings.push('重试已手动停止，已完成补齐的项已安全保存');
      break;
    }
    onProgress?.({
      current: i + 1,
      total,
      phase: '重试失败项',
      detail: item.pageTitle,
    });

    const curState = useStore.getState();
    const targetPage = curState.pages.find((p) => p.id === item.localPageId);
    const targetSec = targetPage ? curState.sections.find((s) => s.id === targetPage.sectionId) : undefined;
    if (targetPage && isPageLocked(targetPage, targetSec, curState.unlockedIds)) {
      const reason = '目标页面所在分节已上锁，请先解锁后再重试';
      remainingFailed.push({ ...item, reason });
      warnings.push(`跳过「${item.pageTitle}」：${reason}`);
      continue;
    }

    const reportRetrySub = (phase: string) => {
      onProgress?.({ current: i + 1, total, phase, detail: item.pageTitle });
    };

    if (item.kind === 'page') {
      try {
        const rawHtml = await graphFetchWithRetry(
          `https://graph.microsoft.com/v1.0/me/onenote/pages/${encodeURIComponent(item.remotePageId)}/content`,
          tokenRef,
          'text/html',
          signal,
          reportRetrySub,
        );
        useStore.getState().discardBlock(item.placeholderBlockId);
        const populated = await populateOneNotePageFromHtml({
          pageId: item.localPageId,
          pageTitle: item.pageTitle,
          rawHtml,
          tokenRef,
          signal,
          onSubProgress: reportRetrySub,
        });
        recoveredPages += 1;
        recoveredMedia += populated.mediaCount;
        recoveredAttachments += populated.attachmentCount;
        warnings.push(...populated.warnings);
        remainingFailed.push(...populated.failedItems);
        if (targetSec?.notebookId) {
          let set = recoveredRemoteIdsByNb.get(targetSec.notebookId);
          if (!set) {
            set = await loadImportedIdsForNotebook(targetSec.notebookId);
            recoveredRemoteIdsByNb.set(targetSec.notebookId, set);
          }
          set.add(item.remotePageId);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        remainingFailed.push({ ...item, reason });
        warnings.push(`页面「${item.pageTitle}」重试仍失败：${reason}`);
      }
      continue;
    }

    if (item.kind === 'image') {
      const downloaded = await downloadGraphBinary(item.url, tokenRef, item.fallbackUrl, true, signal, reportRetrySub);
      if (downloaded.blob) {
        try {
          const ext = inferImageExt(downloaded.blob.type || item.mime);
          const asset = await createAsset(
            downloaded.blob,
            `onenote-${item.alt.slice(0, 24) || 'img'}.${ext}`,
            { targetPageId: item.localPageId },
          );
          const blk = useStore.getState().blocks.find((b) => b.id === item.blockId && b.type === 'text');
          if (blk && blk.type === 'text') {
            const imgTag = buildInlineImgTag(asset.id, item.alt, item.width);
            const spanRe = new RegExp(`<span[^>]*>\\s*${escapeRegExp(item.placeholderMarker)}\\s*<\\/span>`, 'i');
            const nextHtml = spanRe.test(blk.html)
              ? blk.html.replace(spanRe, () => imgTag)
              : blk.html.replace(item.placeholderMarker, () => imgTag);
            useStore.getState().updateBlock(blk.id, { html: sanitizeHtml(nextHtml) }, { history: false });
            recoveredMedia += 1;
          } else {
            remainingFailed.push({ ...item, reason: '目标文本块不存在或已删除' });
            warnings.push(`图片重下成功但原段落已不存在（页面：${item.pageTitle}）`);
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : '图片无法解码';
          remainingFailed.push({ ...item, reason });
          warnings.push(`图片无法解码（页面：${item.pageTitle}，${reason}）`);
        }
      } else {
        remainingFailed.push({ ...item, reason: downloaded.reason });
        warnings.push(`图片下载失败（页面：${item.pageTitle}${downloaded.reason ? `，${downloaded.reason}` : ''}）`);
      }
      continue;
    }

    if (item.kind === 'attachment') {
      const downloaded = await downloadGraphBinary(item.url, tokenRef, undefined, false, signal, reportRetrySub);
      if (downloaded.blob) {
        const resolvedMime = item.mime || downloaded.blob.type || 'application/octet-stream';
        const blk = item.blockId && item.placeholderMarker
          ? useStore.getState().blocks.find((b) => b.id === item.blockId && b.type === 'text')
          : undefined;
        if (blk && blk.type === 'text' && item.placeholderMarker) {
          const asset = await createFileAsset(downloaded.blob, item.name, resolvedMime, { targetPageId: item.localPageId });
          const chipHtml = buildInlineAttachmentHtml({
            assetId: asset.id,
            name: item.name,
            size: asset.size ?? downloaded.blob.size,
            mime: resolvedMime,
            variant: 'chip',
            sizePreset: 'sm',
          });
          const escapedMarker = escapeHtml(item.placeholderMarker);
          const spanRe = new RegExp(`<span[^>]*>\s*${escapeRegExp(escapedMarker)}\s*<\/span>`, 'i');
          const nextHtml = spanRe.test(blk.html)
            ? blk.html.replace(spanRe, () => chipHtml)
            : blk.html.includes(escapedMarker)
              ? blk.html.replace(escapedMarker, () => chipHtml)
              : blk.html.replace(item.placeholderMarker, () => chipHtml);
          useStore.getState().updateBlock(blk.id, { html: sanitizeHtml(nextHtml) }, { history: false });
        } else {
          await useStore.getState().addAttachmentBlock(
            item.localPageId,
            48,
            item.y,
            downloaded.blob,
            item.name,
            resolvedMime,
            undefined,
            { history: false, select: false },
          );
        }
        recoveredAttachments += 1;
      } else {
        remainingFailed.push({ ...item, reason: downloaded.reason });
        warnings.push(`附件「${item.name}」下载失败（页面：${item.pageTitle}${downloaded.reason ? `，${downloaded.reason}` : ''}）`);
      }
    }
  }
  for (const [nbId, idSet] of recoveredRemoteIdsByNb) {
    await saveImportedIdsForNotebook(nbId, idSet);
  }
  } finally {
    await db.flush().catch(() => {});
    resumeIdleLock();
    resumeHistory();
    resumeAutoSync();
  }

  return {
    recoveredPages,
    recoveredMedia,
    recoveredAttachments,
    remainingFailed,
    warnings,
  };
}
