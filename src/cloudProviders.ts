import { downloadVaultFileNative, uploadVaultFileNative } from './attachmentVault.ts';
import { formatHttpNetworkError, platformHttp, type HttpResult } from './httpClient.ts';
import { isCapacitorRuntime } from './platform.ts';
import {
  getSecureItem,
  hasNativeSecureStore,
  ONEDRIVE_TOKENS_SECURE_KEY,
  setSecureItem,
} from './secureStore.ts';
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
  loadBaseManifestAsync,
  loadBaseManifestEtag,
  RemotePreconditionError,
  runIncrementalSync,
  saveBaseManifestAsync,
  saveBaseManifestEtag,
  type EntityConflictResolution,
  type IncrementalSyncResult,
  type PageConflictResolution,
  type RemoteTransport,
  type SyncManifest,
} from './syncEngine.ts';
import type { PageTemplate } from './pageTemplates.ts';
import type { Snapshot } from './db.ts';
import type { Asset } from './types.ts';

const ONEDRIVE_CONFIG_KEY = 'mynote.onedrive.v1';

const ONEDRIVE_AUTH_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const ONEDRIVE_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const ONEDRIVE_SCOPE = 'Files.ReadWrite.AppFolder offline_access User.Read';

const ENV_ONEDRIVE_CLIENT_ID =
  typeof import.meta !== 'undefined'
  && typeof (import.meta as { env?: Record<string, unknown> }).env?.VITE_ONEDRIVE_CLIENT_ID === 'string'
    ? String((import.meta as { env?: Record<string, unknown> }).env?.VITE_ONEDRIVE_CLIENT_ID).trim()
    : '';

export const DEFAULT_ONEDRIVE_CLIENT_ID = ENV_ONEDRIVE_CLIENT_ID;
export const DEFAULT_ONEDRIVE_FOLDER = 'vault';

export interface OneDriveConfig {
  clientId: string;
  redirectUri: string;
  remoteFolder: string;
  deviceId: string;
  rememberTokens?: boolean;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  accountEmail?: string;
  lastSyncAt?: number;
}

const ONEDRIVE_SESSION_KEY = 'mynote.onedrive.session.v1';

function readSessionTokens(key: string): { accessToken?: string; refreshToken?: string; expiresAt?: number } {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return {};
    const p = JSON.parse(raw) as { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown };
    return {
      accessToken: typeof p.accessToken === 'string' ? p.accessToken : undefined,
      refreshToken: typeof p.refreshToken === 'string' ? p.refreshToken : undefined,
      expiresAt: typeof p.expiresAt === 'number' ? p.expiresAt : undefined,
    };
  } catch {
    return {};
  }
}

function writeSessionTokens(key: string, accessToken?: string, refreshToken?: string, expiresAt?: number) {
  try {
    if (accessToken || refreshToken) {
      sessionStorage.setItem(key, JSON.stringify({ accessToken, refreshToken, expiresAt }));
    } else {
      sessionStorage.removeItem(key);
    }
  } catch { /* noop */ }
}

function ensureDeviceId(): string {
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

interface RememberedTokens {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
}

function readRememberedTokens(secureKey: string): RememberedTokens {
  const raw = getSecureItem(secureKey);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { accessToken?: unknown; refreshToken?: unknown; expiresAt?: unknown };
    return {
      accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : undefined,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : undefined,
    };
  } catch {
    return {};
  }
}

function writeRememberedTokens(secureKey: string, tokens: RememberedTokens): void {
  if (tokens.accessToken || tokens.refreshToken) {
    setSecureItem(secureKey, JSON.stringify(tokens));
  } else {
    setSecureItem(secureKey, '');
  }
}

export function loadOneDriveConfig(): OneDriveConfig {
  const session = readSessionTokens(ONEDRIVE_SESSION_KEY);
  const nativeSecure = hasNativeSecureStore();
  try {
    const raw = localStorage.getItem(ONEDRIVE_CONFIG_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<OneDriveConfig>;
      const remember = Boolean(p.rememberTokens);
      const storedRedirect = typeof p.redirectUri === 'string' ? p.redirectUri.trim() : '';
      const isTauriLocalhost = /^https?:\/\/([^/]+\.)?tauri\.localhost(\/|$|:)/i.test(storedRedirect);
      const resolvedRedirect = isTauriLocalhost
        || (isCapacitorRuntime() && (!storedRedirect || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(storedRedirect)))
        ? defaultOAuthRedirectUri()
        : (storedRedirect || defaultOAuthRedirectUri());
      const legacyTokens: RememberedTokens = {
        accessToken: typeof p.accessToken === 'string' ? p.accessToken : undefined,
        refreshToken: typeof p.refreshToken === 'string' ? p.refreshToken : undefined,
        expiresAt: typeof p.expiresAt === 'number' ? p.expiresAt : undefined,
      };
      if (nativeSecure && remember && (legacyTokens.accessToken || legacyTokens.refreshToken)) {
        if (!getSecureItem(ONEDRIVE_TOKENS_SECURE_KEY)) writeRememberedTokens(ONEDRIVE_TOKENS_SECURE_KEY, legacyTokens);
        try {
          localStorage.setItem(ONEDRIVE_CONFIG_KEY, JSON.stringify({
            ...p,
            accessToken: undefined,
            refreshToken: undefined,
            expiresAt: undefined,
          }));
        } catch { /* noop */ }
      }
      const rememberedTokens = nativeSecure
        ? (remember ? readRememberedTokens(ONEDRIVE_TOKENS_SECURE_KEY) : {})
        : (remember ? legacyTokens : {});
      return {
        clientId: String(p.clientId || DEFAULT_ONEDRIVE_CLIENT_ID),
        redirectUri: resolvedRedirect,
        remoteFolder: String(p.remoteFolder || DEFAULT_ONEDRIVE_FOLDER),
        deviceId: String(p.deviceId || ensureDeviceId()),
        rememberTokens: remember,
        accessToken: session.accessToken ?? rememberedTokens.accessToken,
        refreshToken: session.refreshToken ?? rememberedTokens.refreshToken,
        expiresAt: session.expiresAt ?? rememberedTokens.expiresAt,
        accountEmail: typeof p.accountEmail === 'string' ? p.accountEmail : undefined,
        lastSyncAt: typeof p.lastSyncAt === 'number' ? p.lastSyncAt : undefined,
      };
    }
  } catch { /* noop */ }
  return {
    clientId: DEFAULT_ONEDRIVE_CLIENT_ID,
    redirectUri: defaultOAuthRedirectUri(),
    remoteFolder: DEFAULT_ONEDRIVE_FOLDER,
    deviceId: ensureDeviceId(),
    rememberTokens: false,
    ...session,
  };
}

export function saveOneDriveConfig(config: OneDriveConfig): OneDriveConfig {
  const remember = Boolean(config.rememberTokens);
  const normalized: OneDriveConfig = {
    ...config,
    clientId: config.clientId.trim() || DEFAULT_ONEDRIVE_CLIENT_ID,
    redirectUri: config.redirectUri.trim() || defaultOAuthRedirectUri(),
    remoteFolder: config.remoteFolder.trim().replace(/^\/+|\/+$/g, '') || DEFAULT_ONEDRIVE_FOLDER,
    rememberTokens: remember,
  };
  const nativeSecure = hasNativeSecureStore();
  writeSessionTokens(ONEDRIVE_SESSION_KEY, normalized.accessToken, normalized.refreshToken, normalized.expiresAt);
  if (nativeSecure) {
    writeRememberedTokens(ONEDRIVE_TOKENS_SECURE_KEY, remember ? {
      accessToken: normalized.accessToken,
      refreshToken: normalized.refreshToken,
      expiresAt: normalized.expiresAt,
    } : {});
  }
  try {
    const stored = remember && !nativeSecure
      ? normalized
      : { ...normalized, accessToken: undefined, refreshToken: undefined, expiresAt: undefined };
    localStorage.setItem(ONEDRIVE_CONFIG_KEY, JSON.stringify(stored));
  } catch { /* noop */ }
  return normalized;
}

export function clearOneDriveCredentials(): OneDriveConfig {
  try { sessionStorage.removeItem(ONEDRIVE_SESSION_KEY); } catch { /* noop */ }
  clearPendingPkceSession();
  const current = loadOneDriveConfig();
  return saveOneDriveConfig({
    ...current,
    rememberTokens: false,
    accessToken: undefined,
    refreshToken: undefined,
    expiresAt: undefined,
    accountEmail: undefined,
  });
}

export async function startOneDriveAuth(config: OneDriveConfig): Promise<string> {
  const saved = saveOneDriveConfig(config);
  if (!saved.clientId) throw new Error('请先填写 OneDrive 应用 Client ID');
  const { verifier, challenge, state } = await generatePkcePair();
  savePendingPkceSession({
    provider: 'onedrive',
    state,
    codeVerifier: verifier,
    redirectUri: saved.redirectUri,
    clientId: saved.clientId,
    createdAt: Date.now(),
  });
  const params = new URLSearchParams({
    client_id: saved.clientId,
    response_type: 'code',
    redirect_uri: saved.redirectUri,
    response_mode: 'query',
    scope: ONEDRIVE_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${ONEDRIVE_AUTH_URL}?${params.toString()}`;
}

export async function completeOneDriveAuth(config: OneDriveConfig, callbackInput: string): Promise<OneDriveConfig> {
  const parsed = parseOAuthCallbackInput(callbackInput);
  if (parsed.error) throw new Error(parsed.errorDescription || parsed.error);
  if (!parsed.code) throw new Error('未能从输入中解析出授权码 code');

  const pending = loadPendingPkceSession();
  if (!pending || pending.provider !== 'onedrive') {
    throw new Error('授权会话已失效或已过期，请重新点击「授权登录」');
  }
  const currentTabId = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('mynote.oauth.tabId') : null;
  if (pending.tabId && currentTabId && pending.tabId !== currentTabId) {
    throw new Error('OAuth 回调窗口与发起授权的标签页不匹配，请重新授权');
  }
  if (!parsed.state || parsed.state !== pending.state) {
    throw new Error('OAuth state 缺失或不匹配，已拒绝本次授权');
  }

  const tokens = await exchangeCodeForTokens({
    tokenUrl: ONEDRIVE_TOKEN_URL,
    clientId: pending.clientId,
    code: parsed.code,
    redirectUri: pending.redirectUri,
    codeVerifier: pending.codeVerifier,
  });
  clearPendingPkceSession();

  let accountEmail = config.accountEmail;
  try {
    const me = await platformHttp('https://graph.microsoft.com/v1.0/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    if (me.ok) {
      const profile = JSON.parse(me.text) as { mail?: string; userPrincipalName?: string };
      accountEmail = profile.mail || profile.userPrincipalName || accountEmail;
    }
  } catch { /* optional profile fetch */ }

  return saveOneDriveConfig({
    ...config,
    clientId: pending.clientId,
    redirectUri: pending.redirectUri,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    accountEmail,
  });
}

export function createOneDriveTransport(
  initialConfig: OneDriveConfig,
  onConfigUpdated?: (cfg: OneDriveConfig) => void,
  signal?: AbortSignal,
): RemoteTransport {
  let cfg = { ...initialConfig };
  let inFlightRefresh: Promise<string> | null = null;

  const ensureToken = async (forceRefresh = false): Promise<string> => {
    if (!cfg.accessToken && !cfg.refreshToken) {
      throw new Error('尚未登录 OneDrive，请先完成授权');
    }
    if (!forceRefresh && cfg.accessToken && (!cfg.expiresAt || cfg.expiresAt - Date.now() > 60_000)) {
      return cfg.accessToken;
    }
    if (!cfg.refreshToken) {
      if (cfg.accessToken && !forceRefresh) return cfg.accessToken;
      throw new Error('OneDrive 访问令牌已过期，请重新授权登录');
    }
    if (inFlightRefresh) return inFlightRefresh;
    inFlightRefresh = (async () => {
      const tokens = await refreshOAuthTokens({
        tokenUrl: ONEDRIVE_TOKEN_URL,
        clientId: cfg.clientId,
        refreshToken: cfg.refreshToken!,
        redirectUri: cfg.redirectUri,
      });
      cfg = saveOneDriveConfig({
        ...cfg,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
      });
      onConfigUpdated?.(cfg);
      return tokens.accessToken;
    })().finally(() => {
      inFlightRefresh = null;
    });
    return inFlightRefresh;
  };

  const sleepAbortable = (ms: number) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('同步已取消'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new Error('同步已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  const parseRetryAfterMs = (headers?: Record<string, string>, attempt = 0): number => {
    const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
    if (raw) {
      const secs = Number(raw);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(10_000, Math.max(500, Math.round(secs * 1000)));
      }
      const dateMs = Date.parse(raw);
      if (Number.isFinite(dateMs)) {
        return Math.min(10_000, Math.max(500, dateMs - Date.now()));
      }
    }
    return Math.min(8_000, 800 * (2 ** attempt));
  };

  const authedRequest = async (url: string, init: { method: string; headers?: Record<string, string>; body?: string }) => {
    let token = await ensureToken(false);
    let refreshed401 = false;
    const MAX_THROTTLE_RETRIES = 3;
    for (let attempt = 0; attempt <= MAX_THROTTLE_RETRIES; attempt += 1) {
      let res = await platformHttp(url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
        signal,
      });
      if (res.status === 401 && cfg.refreshToken && !refreshed401) {
        refreshed401 = true;
        token = await ensureToken(true);
        res = await platformHttp(url, {
          ...init,
          headers: { ...init.headers, Authorization: `Bearer ${token}` },
          signal,
        });
      }
      if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < MAX_THROTTLE_RETRIES) {
        const waitMs = parseRetryAfterMs(res.headers, attempt);
        await sleepAbortable(waitMs);
        continue;
      }
      return res;
    }
    throw new Error('OneDrive 请求频次受限，请稍后重试');
  };

  const folder = cfg.remoteFolder.replace(/^\/+|\/+$/g, '') || DEFAULT_ONEDRIVE_FOLDER;
  const ensuredFolders = new Set<string>();
  const buildItemPath = (relPath: string) => {
    const clean = relPath.replace(/^\/+/, '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    return `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${encodeURIComponent(folder)}/${clean}`;
  };
  const buildPathUrl = (relPath: string) => `${buildItemPath(relPath)}:/content`;

  const ensureOneDriveDirChain = async (relPath: string) => {
    const relDirs = relPath.replace(/^\/+/, '').split('/').filter(Boolean).slice(0, -1);
    const segments = [folder, ...relDirs];
    let accum = '';
    for (const seg of segments) {
      const parentUrl = accum
        ? `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${accum}:/children`
        : 'https://graph.microsoft.com/v1.0/me/drive/special/approot/children';
      accum = accum ? `${accum}/${encodeURIComponent(seg)}` : encodeURIComponent(seg);
      if (ensuredFolders.has(accum)) continue;
      const createRes = await authedRequest(parentUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: seg,
          folder: {},
          '@microsoft.graph.conflictBehavior': 'fail',
        }),
      });
      if (createRes.ok || createRes.status === 409) {
        ensuredFolders.add(accum);
      } else if (createRes.status === 401 || createRes.status === 403) {
        throw new Error(`OneDrive 创建目录鉴权失败 (${seg})：HTTP ${createRes.status}`);
      }
    }
  };

  const getTextWithMeta = async (relPath: string) => {
    let res: HttpResult;
    try {
      res = await authedRequest(buildPathUrl(relPath), { method: 'GET' });
    } catch (err) {
      throw new Error(formatHttpNetworkError(err));
    }
    if (res.status === 404) return { text: null, etag: null };
    if (!res.ok) throw new Error(`OneDrive 读取失败 (${relPath})：HTTP ${res.status}`);
    return { text: res.text, etag: res.headers?.etag ?? undefined };
  };

  const getTextIfModified = async (relPath: string, knownEtag: string) => {
    let res: HttpResult;
    try {
      res = await authedRequest(buildPathUrl(relPath), {
        method: 'GET',
        headers: { 'If-None-Match': knownEtag },
      });
    } catch (err) {
      throw new Error(formatHttpNetworkError(err));
    }
    if (res.status === 304) {
      return { notModified: true, text: null, etag: res.headers?.etag ?? knownEtag };
    }
    if (res.status === 404) {
      return { notModified: false, text: null, etag: null };
    }
    if (!res.ok) throw new Error(`OneDrive 读取失败 (${relPath})：HTTP ${res.status}`);
    return { notModified: false, text: res.text, etag: res.headers?.etag ?? undefined };
  };

  // Microsoft Graph simple PUT upload limit is 4 MiB; use resumable Upload Session above 3.5 MiB.
  const SIMPLE_UPLOAD_MAX_BYTES = Math.floor(3.5 * 1024 * 1024);
  const UPLOAD_SESSION_CHUNK_BYTES = 10 * 327_680; // 3.2 MiB (exact multiple of 320 KiB)

  const uploadLargeTextViaSession = async (
    relPath: string,
    text: string,
    expectedEtag?: string | null,
  ): Promise<string | null> => {
    // Escape non-ASCII chars when uploading JSON so every 320 KiB chunk boundary is guaranteed
    // to be 1-byte ASCII aligned (Microsoft Graph requires non-final chunks to be exact multiples of 320 KiB).
    const asciiSafeText = relPath.endsWith('.json')
      ? text.replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
      : text;
    const totalBytes = asciiSafeText.length;
    await ensureOneDriveDirChain(relPath);
    const sessionUrl = `${buildItemPath(relPath)}:/createUploadSession`;
    const sessionHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
    if (expectedEtag === null) sessionHeaders['If-None-Match'] = '*';
    else if (typeof expectedEtag === 'string' && expectedEtag.length > 0) sessionHeaders['If-Match'] = expectedEtag;

    const sessionRes = await authedRequest(sessionUrl, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify({
        item: {
          '@microsoft.graph.conflictBehavior': expectedEtag === null ? 'fail' : 'replace',
        },
      }),
    });
    if (sessionRes.status === 412 || sessionRes.status === 409) {
      throw new RemotePreconditionError();
    }
    if (!sessionRes.ok) {
      throw new Error(`OneDrive 创建大文件上传会话失败 (${relPath})：HTTP ${sessionRes.status}`);
    }
    const sessionData = JSON.parse(sessionRes.text || '{}') as { uploadUrl?: string };
    if (!sessionData.uploadUrl) {
      throw new Error(`OneDrive 上传会话缺少 uploadUrl (${relPath})`);
    }
    let finalEtag: string | null = null;
    for (let offset = 0; offset < totalBytes; offset += UPLOAD_SESSION_CHUNK_BYTES) {
      const end = Math.min(totalBytes, offset + UPLOAD_SESSION_CHUNK_BYTES);
      const chunkText = asciiSafeText.slice(offset, end);
      const chunkRes = await platformHttp(sessionData.uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(chunkText.length),
          'Content-Range': `bytes ${offset}-${end - 1}/${totalBytes}`,
        },
        body: chunkText,
        signal,
      });
      if (chunkRes.status === 412 || chunkRes.status === 409) {
        throw new RemotePreconditionError();
      }
      if (!chunkRes.ok && chunkRes.status !== 202) {
        throw new Error(`OneDrive 分片上传失败 (${relPath})：HTTP ${chunkRes.status}`);
      }
      if (chunkRes.headers?.etag) finalEtag = chunkRes.headers.etag;
    }
    return finalEtag;
  };

  const putTextInternal = async (
    relPath: string,
    text: string,
    contentType: string,
    expectedEtag?: string | null,
  ): Promise<string | null> => {
    const encoded = new TextEncoder().encode(text);
    if (encoded.byteLength > SIMPLE_UPLOAD_MAX_BYTES) {
      return uploadLargeTextViaSession(relPath, text, expectedEtag);
    }
    const headers: Record<string, string> = { 'Content-Type': contentType };
    if (expectedEtag === null) headers['If-None-Match'] = '*';
    else if (typeof expectedEtag === 'string' && expectedEtag.length > 0) headers['If-Match'] = expectedEtag;
    let res: HttpResult;
    try {
      res = await authedRequest(buildPathUrl(relPath), {
        method: 'PUT',
        headers,
        body: text,
      });
      if (res.status === 404) {
        await ensureOneDriveDirChain(relPath);
        res = await authedRequest(buildPathUrl(relPath), {
          method: 'PUT',
          headers,
          body: text,
        });
      }
    } catch (err) {
      throw new Error(formatHttpNetworkError(err));
    }
    if (res.status === 412 || res.status === 409) {
      throw new RemotePreconditionError();
    }
    if (!res.ok) throw new Error(`OneDrive 上传失败 (${relPath})：HTTP ${res.status}`);
    return res.headers?.etag ?? null;
  };

  return {
    id: `onedrive:${cfg.accountEmail || cfg.clientId}:${folder}`,
    supportsCas: true,
    async getText(relPath) {
      return (await getTextWithMeta(relPath)).text;
    },
    getTextWithMeta,
    getTextIfModified,
    async putText(relPath, text, contentType = 'application/json;charset=utf-8') {
      await putTextInternal(relPath, text, contentType);
    },
    async putTextIfMatch(relPath, text, expectedEtag, contentType = 'application/json;charset=utf-8') {
      return putTextInternal(relPath, text, contentType, expectedEtag);
    },
    async putVaultFile(relPath, sha256, ext, contentType = 'application/octet-stream') {
      let token = await ensureToken(false);
      let res = await uploadVaultFileNative(
        buildPathUrl(relPath),
        { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
        sha256,
        ext,
        'PUT',
      );
      if (res && res.status === 401 && cfg.refreshToken) {
        token = await ensureToken(true);
        res = await uploadVaultFileNative(
          buildPathUrl(relPath),
          { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
          sha256,
          ext,
          'PUT',
        );
      }
      if (res && res.status === 404) {
        await ensureOneDriveDirChain(relPath);
        res = await uploadVaultFileNative(
          buildPathUrl(relPath),
          { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
          sha256,
          ext,
          'PUT',
        );
      }
      if (!res) return false;
      if (res.status === 413) {
        // File exceeds Graph 4 MiB simple PUT limit; fall back to JSON/upload-session path cleanly.
        return false;
      }
      return res.ok;
    },
    async getVaultFile(relPath, sha256, ext) {
      let token = await ensureToken(false);
      let res = await downloadVaultFileNative(
        buildPathUrl(relPath),
        { Authorization: `Bearer ${token}` },
        sha256,
        ext,
      );
      if (res && res.status === 401 && cfg.refreshToken) {
        token = await ensureToken(true);
        res = await downloadVaultFileNative(
          buildPathUrl(relPath),
          { Authorization: `Bearer ${token}` },
          sha256,
          ext,
        );
      }
      if (!res) return null;
      return { ok: res.ok, bytes: res.bytes };
    },
    async listFiles(dirPath) {
      const cleanDir = dirPath.replace(/^\/+|\/+$/g, '');
      const segments = [folder, ...cleanDir.split('/').filter(Boolean)].map((s) => encodeURIComponent(s)).join('/');
      const entries: import('./syncEngine').RemoteFileEntry[] = [];
      let nextUrl: string | null = `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${segments}:/children?$select=name,size,lastModifiedDateTime,file&$top=200`;
      while (nextUrl) {
        const res = await authedRequest(nextUrl, { method: 'GET' });
        if (res.status === 404) return [];
        if (!res.ok) throw new Error(`OneDrive 列举目录失败 (${cleanDir})：HTTP ${res.status}`);
        const data = JSON.parse(res.text || '{}') as {
          value?: { name?: string; size?: number; lastModifiedDateTime?: string; file?: unknown }[];
          '@odata.nextLink'?: string;
        };
        for (const item of data.value ?? []) {
          if (!item.name || !item.file) continue;
          const mod = item.lastModifiedDateTime ? Date.parse(item.lastModifiedDateTime) : NaN;
          entries.push({
            name: item.name,
            relPath: `${cleanDir}/${item.name}`,
            ...(Number.isFinite(mod) ? { lastModifiedMs: mod } : {}),
            ...(typeof item.size === 'number' ? { size: item.size } : {}),
          });
        }
        nextUrl = data['@odata.nextLink'] ?? null;
      }
      return entries;
    },
    async deleteFile(relPath) {
      const cleanRel = relPath.replace(/^\/+/, '');
      const segments = [folder, ...cleanRel.split('/').filter(Boolean)].map((s) => encodeURIComponent(s)).join('/');
      const res = await authedRequest(`https://graph.microsoft.com/v1.0/me/drive/special/approot:/${segments}`, {
        method: 'DELETE',
      });
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`OneDrive 删除文件失败 (${relPath})：HTTP ${res.status}`);
      return true;
    },
  };
}

/**
 * Lightweight zero-work probe for OneDrive:
 * when local has zero dirty edits and a cached manifest + ETag exist, send a single
 * conditional GET (`If-None-Match`) to confirm HTTP 304 before loading IndexedDB blocks.
 */
export async function probeOneDriveNotModified(
  config: OneDriveConfig,
  signal?: AbortSignal,
): Promise<{ notModified: boolean; config: OneDriveConfig }> {
  let latestConfig = config;
  const transport = createOneDriveTransport(config, (updated) => {
    latestConfig = updated;
  }, signal);
  const baseManifest = await loadBaseManifestAsync(transport.id);
  const knownEtag = loadBaseManifestEtag(transport.id);
  if (!baseManifest || !knownEtag || !transport.getTextIfModified) {
    return { notModified: false, config: latestConfig };
  }
  const cond = await transport.getTextIfModified('manifest.json', knownEtag);
  if (cond.notModified) {
    latestConfig = saveOneDriveConfig({ ...latestConfig, lastSyncAt: Date.now() });
    return { notModified: true, config: latestConfig };
  }
  return { notModified: false, config: latestConfig };
}

export async function syncIncrementalWithOneDrive(params: {
  config: OneDriveConfig;
  localSnapshot: Snapshot;
  localAssets: readonly Asset[];
  localTemplates?: readonly PageTemplate[];
  beforeRemoteCommit?: () => Promise<void> | void;
  applyMerged: (snapshot: Snapshot, newAssets: Asset[], customTemplates?: PageTemplate[]) => Promise<void>;
  onPullCheckpoint?: (snapshot: Snapshot, newAssets: Asset[], checkpointManifest: SyncManifest) => Promise<boolean | void>;
  resolutions?: Record<string, PageConflictResolution>;
  entityResolutions?: Record<string, EntityConflictResolution>;
  signal?: AbortSignal;
  onProgress?: (phase: string) => void;
  hasLocalDirty?: boolean;
  priorityPageId?: string | null;
  prioritySectionId?: string | null;
}): Promise<{ config: OneDriveConfig; result: IncrementalSyncResult }> {
  let latestConfig = params.config;
  const transport = createOneDriveTransport(params.config, (updated) => {
    latestConfig = updated;
  }, params.signal);
  const baseManifest = await loadBaseManifestAsync(transport.id);
  const knownRemoteEtag = loadBaseManifestEtag(transport.id);
  const result = await runIncrementalSync({
    transport,
    localSnapshot: params.localSnapshot,
    localAssets: params.localAssets,
    localTemplates: params.localTemplates,
    baseManifest,
    deviceId: latestConfig.deviceId,
    beforeRemoteCommit: params.beforeRemoteCommit,
    applyMerged: params.applyMerged,
    onPullCheckpoint: params.onPullCheckpoint
      ? async (snapshot, newAssets, checkpointManifest) => {
          const ok = await params.onPullCheckpoint!(snapshot, newAssets, checkpointManifest);
          if (ok !== false) await saveBaseManifestAsync(transport.id, checkpointManifest);
          return ok;
        }
      : undefined,
    resolutions: params.resolutions,
    entityResolutions: params.entityResolutions,
    onProgress: params.onProgress,
    hasLocalDirty: params.hasLocalDirty,
    knownRemoteEtag,
    priorityPageId: params.priorityPageId,
    prioritySectionId: params.prioritySectionId,
  });
  if (result.status !== 'conflict') {
    await saveBaseManifestAsync(transport.id, result.manifest);
    if (result.remoteEtag !== undefined) {
      saveBaseManifestEtag(transport.id, result.remoteEtag);
    }
    latestConfig = saveOneDriveConfig({ ...latestConfig, lastSyncAt: Date.now() });
  }
  return { config: latestConfig, result };
}
