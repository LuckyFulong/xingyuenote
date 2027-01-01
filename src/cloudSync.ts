import { downloadVaultFileNative, uploadVaultFileNative } from './attachmentVault.ts';
import { prepareBackup } from './backup.ts';
import { sha256Hex as sharedSha256Hex } from './cryptoHash.ts';
import { formatHttpNetworkError, platformHttp, type HttpResult } from './httpClient.ts';
import { isCapacitorRuntime } from './platform.ts';
import { getSecureItem, hasNativeSecureStore, setSecureItem, WEBDAV_PASSWORD_SECURE_KEY } from './secureStore.ts';
import {
  collectBlockAssetIds,
  hashAsset,
  hashBlob,
  loadBaseManifestAsync,
  loadBaseManifestEtag,
  RemotePreconditionError,
  runIncrementalSync,
  saveBaseManifestAsync,
  saveBaseManifestEtag,
  sha256Hex,
  type EntityConflictResolution,
  type IncrementalSyncResult,
  type PageConflictResolution,
  type RemoteConditionalText,
  type RemoteTransport,
  type SyncManifest,
} from './syncEngine.ts';
import type { PageTemplate } from './pageTemplates.ts';
import type { Snapshot } from './db.ts';
import type { Asset, Block } from './types.ts';

export type WebDavProvider = 'jianguoyun' | 'webdav' | 'alist';
export type SyncMode = 'incremental' | 'singlefile';

export const JIANGUOYUN_WEBDAV_ENDPOINT = 'https://dav.jianguoyun.com/dav';

export interface WebDavConfig {
  provider?: WebDavProvider;
  syncMode?: SyncMode;
  endpoint: string;
  username: string;
  password: string;
  remotePath: string;
  deviceId: string;
  allowInsecureHttp?: boolean;
  rememberCredentials?: boolean;
  lastSyncAt?: number;
  lastSyncHash?: string;
}

const WEBDAV_KEY = 'mynote.webdav.v1';
const WEBDAV_SESSION_PASS_KEY = 'mynote.webdav.sessionPass.v1';

function ensureDeviceId(): string {
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' && (
      parsed.hostname === 'localhost'
      || parsed.hostname === '127.0.0.1'
      || parsed.hostname === '[::1]'
      || parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

export function validateWebDavEndpoint(endpoint: string, allowInsecureHttp = false): string {
  const base = endpoint.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) {
    throw new Error('请填写有效的 WebDAV 服务器地址（以 https:// 开头）');
  }
  if (/^http:\/\//i.test(base) && !isLoopbackHttpUrl(base) && !allowInsecureHttp) {
    throw new Error('为保护账号密码，非本地 WebDAV 地址默认强制使用 https://（如需测试局域网 HTTP 请显式勾选允许）');
  }
  return base;
}

export function loadWebDavConfig(): WebDavConfig {
  let sessionPass = '';
  try { sessionPass = sessionStorage.getItem(WEBDAV_SESSION_PASS_KEY) ?? ''; } catch { /* noop */ }
  try {
    const raw = localStorage.getItem(WEBDAV_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WebDavConfig>;
      const remember = Boolean(parsed.rememberCredentials);
      const legacyRememberedPass = remember ? String(parsed.password ?? '') : '';
      const nativeSecure = hasNativeSecureStore();
      if (nativeSecure && legacyRememberedPass) {
        // Migrate plaintext legacy passwords into Android Keystore storage and scrub localStorage.
        if (!getSecureItem(WEBDAV_PASSWORD_SECURE_KEY)) setSecureItem(WEBDAV_PASSWORD_SECURE_KEY, legacyRememberedPass);
        try {
          const scrubbed = { ...parsed, password: '' };
          localStorage.setItem(WEBDAV_KEY, JSON.stringify(scrubbed));
        } catch { /* noop */ }
      }
      const rememberedPass = nativeSecure
        ? (getSecureItem(WEBDAV_PASSWORD_SECURE_KEY) ?? '')
        : legacyRememberedPass;
      return {
        provider: parsed.provider === 'jianguoyun' || parsed.provider === 'alist' ? parsed.provider : 'webdav',
        syncMode: parsed.syncMode === 'singlefile' ? 'singlefile' : 'incremental',
        endpoint: String(parsed.endpoint ?? ''),
        username: String(parsed.username ?? ''),
        password: sessionPass || (remember ? rememberedPass : ''),
        remotePath: String(parsed.remotePath || '/xingyuenote/v2'),
        deviceId: String(parsed.deviceId || ensureDeviceId()),
        allowInsecureHttp: Boolean(parsed.allowInsecureHttp),
        rememberCredentials: remember,
        lastSyncAt: typeof parsed.lastSyncAt === 'number' ? parsed.lastSyncAt : undefined,
        lastSyncHash: typeof parsed.lastSyncHash === 'string' ? parsed.lastSyncHash : undefined,
      };
    }
  } catch { /* noop */ }
  return {
    provider: 'webdav',
    syncMode: 'incremental',
    endpoint: '',
    username: '',
    password: sessionPass,
    remotePath: '/xingyuenote/v2',
    deviceId: ensureDeviceId(),
    allowInsecureHttp: false,
    rememberCredentials: false,
  };
}

export function saveWebDavConfig(config: WebDavConfig): WebDavConfig {
  const remember = Boolean(config.rememberCredentials);
  const normalized: WebDavConfig = {
    ...config,
    provider: config.provider ?? 'webdav',
    syncMode: config.syncMode ?? 'incremental',
    endpoint: config.endpoint.trim().replace(/\/+$/, ''),
    remotePath: `/${config.remotePath.trim().replace(/^\/+/, '') || 'mynote/mynote-sync.json'}`,
    allowInsecureHttp: Boolean(config.allowInsecureHttp),
    rememberCredentials: remember,
  };
  const nativeSecure = hasNativeSecureStore();
  if (nativeSecure) setSecureItem(WEBDAV_PASSWORD_SECURE_KEY, remember ? normalized.password : '');
  try {
    if (normalized.password) sessionStorage.setItem(WEBDAV_SESSION_PASS_KEY, normalized.password);
    else sessionStorage.removeItem(WEBDAV_SESSION_PASS_KEY);
  } catch { /* noop */ }
  try {
    const stored: WebDavConfig = remember && !nativeSecure ? normalized : { ...normalized, password: '' };
    localStorage.setItem(WEBDAV_KEY, JSON.stringify(stored));
  } catch { /* noop */ }
  return normalized;
}

export function clearWebDavCredentials(): WebDavConfig {
  try { sessionStorage.removeItem(WEBDAV_SESSION_PASS_KEY); } catch { /* noop */ }
  const current = loadWebDavConfig();
  return saveWebDavConfig({ ...current, username: '', password: '', rememberCredentials: false });
}

function encodeBasicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

function buildHeaders(config: WebDavConfig, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (config.username || config.password) {
    headers.Authorization = encodeBasicAuth(config.username, config.password);
  }
  return headers;
}

function resolveTargetUrl(config: WebDavConfig): string {
  const base = validateWebDavEndpoint(config.endpoint, config.allowInsecureHttp);
  const path = `/${config.remotePath.trim().replace(/^\/+/, '') || 'mynote/mynote-sync.json'}`;
  return `${base}${path}`;
}

export function resolveShardedRootDir(config: WebDavConfig): string {
  validateWebDavEndpoint(config.endpoint, config.allowInsecureHttp);
  let rawPath = config.remotePath.trim().replace(/^\/+|\/+$/g, '') || 'mynote';
  if (rawPath.toLowerCase().endsWith('.json')) {
    const slash = rawPath.lastIndexOf('/');
    rawPath = slash > 0 ? `${rawPath.slice(0, slash)}/v2` : 'mynote/v2';
  }
  return rawPath;
}

export async function computeSyncHash(text: string): Promise<string> {
  return sharedSha256Hex(text);
}

function formatSyncNetworkError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return '无法连接服务器（浏览器模式受 CORS 限制，建议使用桌面端或安卓 APK 客户端直连）';
  }
  return formatHttpNetworkError(error);
}

const DAV_RETRY_STATUSES = new Set([429, 502, 503, 504]);
const DAV_MAX_RETRIES = 3;
const sessionEnsuredDavDirs = new Set<string>();
const inFlightDavMkcol = new Map<string, Promise<void>>();

function parseRetryAfterMs(headerVal: string | undefined, attempt: number): number {
  if (headerVal) {
    const seconds = Number(headerVal.trim());
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(15_000, Math.max(500, Math.round(seconds * 1000)));
    }
    const dateMs = Date.parse(headerVal);
    if (Number.isFinite(dateMs)) {
      return Math.min(15_000, Math.max(500, dateMs - Date.now()));
    }
  }
  const base = 800 * Math.pow(2.1, attempt);
  const jitter = Math.round(Math.random() * 250);
  return Math.min(15_000, Math.round(base + jitter));
}

function waitRetryDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('同步已取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('同步已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function unescapeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function davFetch(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
): Promise<HttpResult> {
  for (let attempt = 0; ; attempt += 1) {
    const res = await platformHttp(url, init);
    if (DAV_RETRY_STATUSES.has(res.status) && attempt < DAV_MAX_RETRIES) {
      const delayMs = parseRetryAfterMs(res.headers?.['retry-after'], attempt);
      await waitRetryDelay(delayMs, init.signal);
      continue;
    }
    return res;
  }
}

export async function testWebDavConnection(config: WebDavConfig): Promise<{ ok: boolean; message: string }> {
  try {
    const base = validateWebDavEndpoint(config.endpoint, config.allowInsecureHttp);
    let res: HttpResult;
    try {
      res = await davFetch(`${base}/`, {
        method: 'PROPFIND',
        headers: buildHeaders(config, { Depth: '0' }),
      });
    } catch (err) {
      if (!isCapacitorRuntime()) throw err;
      // Fallback only to OPTIONS to inspect DAV capability header (never treat plain GET as WebDAV success).
      res = await davFetch(`${base}/`, {
        method: 'OPTIONS',
        headers: buildHeaders(config),
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, message: `鉴权失败 (${res.status})，请检查用户名或应用密码` };
      }
      const davHeader = res.headers?.dav;
      if (res.ok && davHeader) {
        return { ok: true, message: `连接成功 (HTTP ${res.status} · DAV ${davHeader})` };
      }
      return {
        ok: false,
        message: '服务器未通过 WebDAV PROPFIND 探测且响应缺少 DAV 能力头，请确认地址支持 WebDAV 读写方法',
      };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, message: `鉴权失败 (${res.status})，请检查用户名或应用密码` };
    if (res.status === 207 || res.ok) {
      return { ok: true, message: `连接成功 (HTTP ${res.status})` };
    }
    if (res.status === 405 && res.headers?.dav) {
      return { ok: true, message: `连接成功 (HTTP 405 · DAV ${res.headers.dav})` };
    }
    return { ok: false, message: `服务器返回状态 ${res.status}，未能确认 WebDAV 写入能力` };
  } catch (error) {
    return { ok: false, message: formatSyncNetworkError(error) };
  }
}

async function ensureDirChain(
  base: string,
  config: WebDavConfig,
  dirParts: string[],
  ensured: Set<string>,
  signal?: AbortSignal,
  forceRefresh = false,
) {
  let accum = base;
  for (const dir of dirParts) {
    if (!dir) continue;
    accum = `${accum}/${encodeURIComponent(dir)}`;
    if (!forceRefresh && (ensured.has(accum) || sessionEnsuredDavDirs.has(accum))) {
      ensured.add(accum);
      continue;
    }
    const existingFlight = inFlightDavMkcol.get(accum);
    if (existingFlight) {
      await existingFlight;
      ensured.add(accum);
      continue;
    }
    const targetUrl = accum;
    const mkcolTask = (async () => {
      let res: HttpResult;
      try {
        res = await davFetch(targetUrl, { method: 'MKCOL', headers: buildHeaders(config), signal });
      } catch (err) {
        throw new Error(`无法创建远端目录「${dir}」：${formatSyncNetworkError(err)}`);
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`WebDAV 建目录鉴权失败 (${res.status})`);
      }
      // 201 Created, 405 Method Not Allowed (collection already exists), 301/302/200 -> proceed
      if (res.ok || res.status === 405 || res.status === 301 || res.status === 302) {
        ensured.add(targetUrl);
        sessionEnsuredDavDirs.add(targetUrl);
        return;
      }
      throw new Error(`远端目录「${dir}」不存在且无法创建 (HTTP ${res.status})，请确认账号权限或手动在网盘创建目录`);
    })();
    inFlightDavMkcol.set(targetUrl, mkcolTask);
    try {
      await mkcolTask;
    } finally {
      inFlightDavMkcol.delete(targetUrl);
    }
  }
}

async function ensureParentDirs(config: WebDavConfig, signal?: AbortSignal) {
  const base = validateWebDavEndpoint(config.endpoint, config.allowInsecureHttp);
  const parts = config.remotePath.trim().replace(/^\/+/, '').split('/').filter(Boolean);
  if (parts.length <= 1) return;
  await ensureDirChain(base, config, parts.slice(0, -1), new Set(), signal);
}

export function createWebDavTransport(config: WebDavConfig, signal?: AbortSignal): RemoteTransport {
  const base = validateWebDavEndpoint(config.endpoint, config.allowInsecureHttp);
  const rootDir = resolveShardedRootDir(config);
  const rootParts = rootDir.split('/').filter(Boolean);
  const ensuredDirs = new Set<string>();

  const buildUrl = (relPath: string) => {
    const cleanRel = relPath.replace(/^\/+/, '').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    const rootEncoded = rootParts.map(encodeURIComponent).join('/');
    return `${base}/${rootEncoded}/${cleanRel}`;
  };

  const getTextWithMeta = async (relPath: string) => {
    let res: HttpResult;
    try {
      res = await davFetch(buildUrl(relPath), {
        method: 'GET',
        headers: buildHeaders(config, { Accept: 'application/json' }),
        signal,
      });
    } catch (error) {
      throw new Error(formatSyncNetworkError(error));
    }
    if (res.status === 404 || res.status === 409) return { text: null, etag: null };
    if (!res.ok) throw new Error(`拉取分片失败 (${relPath})：HTTP ${res.status}`);
    return { text: res.text, etag: res.headers?.etag ?? undefined };
  };

  const getTextIfModified = async (relPath: string, knownEtag: string): Promise<RemoteConditionalText> => {
    let res: HttpResult;
    try {
      res = await davFetch(buildUrl(relPath), {
        method: 'GET',
        headers: buildHeaders(config, {
          Accept: 'application/json',
          'If-None-Match': knownEtag,
        }),
        signal,
      });
    } catch (error) {
      throw new Error(formatSyncNetworkError(error));
    }
    if (res.status === 304) {
      return { notModified: true, text: null, etag: res.headers?.etag ?? knownEtag };
    }
    if (res.status === 404 || res.status === 409) {
      return { notModified: false, text: null, etag: null };
    }
    if (!res.ok) throw new Error(`校验远端版本失败 (${relPath})：HTTP ${res.status}`);
    return { notModified: false, text: res.text, etag: res.headers?.etag ?? undefined };
  };

  const putTextInternal = async (
    relPath: string,
    text: string,
    contentType: string,
    expectedEtag?: string | null,
  ): Promise<string | null> => {
    const relParts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
    const dirParts = [...rootParts, ...relParts.slice(0, -1)];
    const url = buildUrl(relPath);
    const sendPut = async (includePrecondition: boolean): Promise<HttpResult> => {
      const extraHeaders: Record<string, string> = { 'Content-Type': contentType };
      if (includePrecondition) {
        if (expectedEtag === null) extraHeaders['If-None-Match'] = '*';
        else if (typeof expectedEtag === 'string' && expectedEtag.length > 0) extraHeaders['If-Match'] = expectedEtag;
      }
      return davFetch(url, {
        method: 'PUT',
        headers: buildHeaders(config, extraHeaders),
        body: text,
        signal,
      });
    };

    const hasPrecondition = expectedEtag !== undefined;
    let res: HttpResult;
    let dirEnsuredThisCall = false;
    try {
      // Lazy MKCOL: attempt PUT directly first to avoid burning WebDAV MKCOL quota on every sync.
      res = await sendPut(hasPrecondition);
      if (res.status === 404 || res.status === 409) {
        await ensureDirChain(base, config, dirParts, ensuredDirs, signal, true);
        dirEnsuredThisCall = true;
        res = await sendPut(hasPrecondition);
      }
      // Graceful fallback for lightweight WebDAV / AList servers that reject If-None-Match / If-Match with 400/501.
      if (hasPrecondition && (res.status === 400 || res.status === 501)) {
        res = await sendPut(false);
      }
    } catch (error) {
      throw new Error(formatSyncNetworkError(error));
    }
    if (res.status === 412 || (hasPrecondition && dirEnsuredThisCall && res.status === 409)) {
      throw new RemotePreconditionError();
    }
    if (!res.ok) throw new Error(`上传分片失败 (${relPath})：HTTP ${res.status}`);
    return res.headers?.etag ?? null;
  };

  return {
    id: `webdav:${base}/${rootDir}`,
    supportsCas: true,
    preferredConcurrency: config.provider === 'jianguoyun' ? 2 : 4,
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
      const relParts = relPath.replace(/^\/+/, '').split('/').filter(Boolean);
      const dirParts = [...rootParts, ...relParts.slice(0, -1)];
      const url = buildUrl(relPath);
      const headers = buildHeaders(config, { 'Content-Type': contentType });
      let dirEnsured = false;
      for (let attempt = 0; ; attempt += 1) {
        const res = await uploadVaultFileNative(url, headers, sha256, ext, 'PUT');
        if (!res) return false;
        if ((res.status === 404 || res.status === 409) && !dirEnsured) {
          await ensureDirChain(base, config, dirParts, ensuredDirs, signal, true);
          dirEnsured = true;
          continue;
        }
        if (DAV_RETRY_STATUSES.has(res.status) && attempt < DAV_MAX_RETRIES) {
          const delayMs = parseRetryAfterMs(res.headers?.['retry-after'], attempt);
          await waitRetryDelay(delayMs, signal);
          continue;
        }
        if (!res.ok) throw new Error(`上传二进制附件失败 (${relPath})：HTTP ${res.status}`);
        return true;
      }
    },
    async getVaultFile(relPath, sha256, ext) {
      const url = buildUrl(relPath);
      const headers = buildHeaders(config);
      for (let attempt = 0; ; attempt += 1) {
        const res = await downloadVaultFileNative(url, headers, sha256, ext);
        if (!res || res.status === 404) return null;
        if (DAV_RETRY_STATUSES.has(res.status) && attempt < DAV_MAX_RETRIES) {
          const delayMs = parseRetryAfterMs(res.headers?.['retry-after'], attempt);
          await waitRetryDelay(delayMs, signal);
          continue;
        }
        if (!res.ok) throw new Error(`下载二进制附件失败 (${relPath})：HTTP ${res.status}`);
        return { ok: true, bytes: res.bytes };
      }
    },
    async listFiles(dirPath) {
      const cleanDir = dirPath.replace(/^\/+|\/+$/g, '');
      const url = `${buildUrl(cleanDir)}/`;
      let res: HttpResult;
      try {
        res = await davFetch(url, {
          method: 'PROPFIND',
          headers: buildHeaders(config, {
            Depth: '1',
            'Content-Type': 'application/xml; charset=utf-8',
          }),
          body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>',
          signal,
        });
      } catch (error) {
        throw new Error(formatSyncNetworkError(error));
      }
      if (res.status === 404) return [];
      if (!res.ok && res.status !== 207) throw new Error(`列举云端目录失败 (${cleanDir})：HTTP ${res.status}`);
      const xml = res.text || '';
      const entries: import('./syncEngine').RemoteFileEntry[] = [];
      const responseRe = /<(?:\w+:)?response\b[^>]*>([\s\S]*?)<\/(?:\w+:)?response>/gi;
      let match: RegExpExecArray | null;
      while ((match = responseRe.exec(xml)) !== null) {
        const block = match[1];
        const hrefMatch = /<(?:\w+:)?href\b[^>]*>([\s\S]*?)<\/(?:\w+:)?href>/i.exec(block);
        if (!hrefMatch) continue;
        const unescapedHref = unescapeXmlEntities(hrefMatch[1].trim());
        const rawHref = safeDecodeUriComponent(unescapedHref).replace(/\/+$/, '');
        const name = rawHref.split('/').pop() ?? '';
        if (!name || name === cleanDir || rawHref.toLowerCase().endsWith(`/${cleanDir.toLowerCase()}`)) continue;
        const modMatch = /<(?:\w+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:\w+:)?getlastmodified>/i.exec(block);
        const sizeMatch = /<(?:\w+:)?getcontentlength\b[^>]*>([\s\S]*?)<\/(?:\w+:)?getcontentlength>/i.exec(block);
        const parsedMod = modMatch ? Date.parse(modMatch[1].trim()) : NaN;
        const parsedSize = sizeMatch ? Number(sizeMatch[1].trim()) : NaN;
        entries.push({
          name,
          relPath: `${cleanDir}/${name}`,
          ...(Number.isFinite(parsedMod) ? { lastModifiedMs: parsedMod } : {}),
          ...(Number.isFinite(parsedSize) && parsedSize >= 0 ? { size: parsedSize } : {}),
        });
      }
      return entries;
    },
    async deleteFile(relPath) {
      let res: HttpResult;
      try {
        res = await davFetch(buildUrl(relPath), {
          method: 'DELETE',
          headers: buildHeaders(config),
          signal,
        });
      } catch (error) {
        throw new Error(formatSyncNetworkError(error));
      }
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`删除云端文件失败 (${relPath})：HTTP ${res.status}`);
      return true;
    },
  };
}

/**
 * Ultra-lightweight ETag 304 pre-probe for WebDAV when local has no dirty writes.
 * Skips loading all IndexedDB blocks and hashing local assets if remote manifest is unchanged.
 */
export async function probeWebDavNotModified(
  config: WebDavConfig,
  signal?: AbortSignal,
): Promise<{ notModified: boolean; config: WebDavConfig }> {
  const transport = createWebDavTransport(config, signal);
  const baseManifest = await loadBaseManifestAsync(transport.id);
  const knownEtag = loadBaseManifestEtag(transport.id);
  if (!baseManifest || !knownEtag || !transport.getTextIfModified) {
    return { notModified: false, config };
  }
  try {
    const cond = await transport.getTextIfModified('manifest.json', knownEtag);
    if (cond.notModified) {
      const saved = saveWebDavConfig({ ...config, lastSyncAt: Date.now() });
      return { notModified: true, config: saved };
    }
  } catch {
    // Fall back to full incremental sync on probe errors.
  }
  return { notModified: false, config };
}

export async function syncIncrementalWithWebDav(params: {
  config: WebDavConfig;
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
}): Promise<{ config: WebDavConfig; result: IncrementalSyncResult }> {
  const {
    config,
    localSnapshot,
    localAssets,
    localTemplates,
    beforeRemoteCommit,
    applyMerged,
    onPullCheckpoint,
    resolutions,
    entityResolutions,
    signal,
    onProgress,
    hasLocalDirty,
    priorityPageId,
    prioritySectionId,
  } = params;
  const transport = createWebDavTransport(config, signal);
  const baseManifest = await loadBaseManifestAsync(transport.id);
  const knownRemoteEtag = loadBaseManifestEtag(transport.id);
  const result = await runIncrementalSync({
    transport,
    localSnapshot,
    localAssets,
    localTemplates,
    baseManifest,
    deviceId: config.deviceId,
    beforeRemoteCommit,
    applyMerged,
    onPullCheckpoint: onPullCheckpoint
      ? async (snapshot, newAssets, checkpointManifest) => {
          const ok = await onPullCheckpoint(snapshot, newAssets, checkpointManifest);
          if (ok !== false) await saveBaseManifestAsync(transport.id, checkpointManifest);
          return ok;
        }
      : undefined,
    resolutions,
    entityResolutions,
    onProgress,
    hasLocalDirty,
    knownRemoteEtag,
    priorityPageId,
    prioritySectionId,
  });

  if (result.status !== 'conflict') {
    await saveBaseManifestAsync(transport.id, result.manifest);
    if (result.remoteEtag !== undefined) {
      saveBaseManifestEtag(transport.id, result.remoteEtag);
    }
    const saved = saveWebDavConfig({
      ...config,
      lastSyncAt: Date.now(),
    });
    return { config: saved, result };
  }

  return { config, result };
}

function canonicalizeAssetRefsInHtml(html: string, idToHash: Map<string, string>): string {
  if (!html || !html.includes('data-asset-id')) return html;
  return html
    .replace(/(<img\b[^>]*?)\s+src="blob:[^"]*"/gi, '$1')
    .replace(/data-asset-id="([^"]+)"/g, (full, id: string) => {
      const hash = idToHash.get(id);
      return hash ? `data-asset-id="${hash}"` : full;
    });
}

function canonicalizeBlockForBusinessHash(block: Block, idToHash: Map<string, string>) {
  return {
    id: block.id,
    pageId: block.pageId,
    type: block.type,
    x: block.x,
    y: block.y,
    positionLocked: block.positionLocked ?? false,
    width: block.width,
    height: block.height ?? null,
    html: canonicalizeAssetRefsInHtml(block.html, idToHash),
    table: block.table
      ? {
          ...block.table,
          rows: block.table.rows.map((row) => row.map((cell) => canonicalizeAssetRefsInHtml(cell, idToHash))),
        }
      : null,
    image: block.image
      ? { ...block.image, assetId: idToHash.get(block.image.assetId) ?? block.image.assetId }
      : null,
    attachment: block.attachment
      ? { ...block.attachment, assetId: idToHash.get(block.attachment.assetId) ?? block.attachment.assetId }
      : null,
    ink: block.ink ?? null,
    encrypted: block.encrypted ?? null,
    z: block.z,
    bg: block.bg ?? null,
  };
}

export async function computeBusinessSnapshotHash(snapshot: Snapshot, assets: readonly Asset[]): Promise<string> {
  const idToHash = new Map<string, string>();
  const referenced = new Set(collectBlockAssetIds(snapshot.blocks));
  for (const a of assets) {
    if (referenced.has(a.id)) {
      idToHash.set(a.id, await hashAsset(a));
    }
  }
  const canonical = {
    notebooks: snapshot.notebooks.slice().sort((a, b) => a.id.localeCompare(b.id)),
    sections: snapshot.sections.slice().sort((a, b) => a.id.localeCompare(b.id)),
    pages: snapshot.pages
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ updatedAt: _u, ...rest }) => rest),
    blocks: snapshot.blocks
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((b) => canonicalizeBlockForBusinessHash(b, idToHash)),
  };
  return sha256Hex(JSON.stringify(canonical));
}

export async function pushToWebDav(
  config: WebDavConfig,
  snapshotJson: string,
  options?: { expectedEtag?: string | null; businessHash?: string; signal?: AbortSignal },
): Promise<WebDavConfig> {
  const url = resolveTargetUrl(config);
  await ensureParentDirs(config, options?.signal);
  const sendPut = async (includePrecondition: boolean): Promise<HttpResult> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json;charset=utf-8' };
    if (includePrecondition) {
      if (options?.expectedEtag === null) headers['If-None-Match'] = '*';
      else if (typeof options?.expectedEtag === 'string' && options.expectedEtag.length > 0) headers['If-Match'] = options.expectedEtag;
    }
    return davFetch(url, {
      method: 'PUT',
      headers: buildHeaders(config, headers),
      body: snapshotJson,
      signal: options?.signal,
    });
  };
  const hasPrecondition = options?.expectedEtag !== undefined;
  let res: HttpResult;
  try {
    res = await sendPut(hasPrecondition);
    if (hasPrecondition && (res.status === 400 || res.status === 501)) {
      res = await sendPut(false);
    }
  } catch (error) {
    throw new Error(formatSyncNetworkError(error));
  }
  if (res.status === 412 || (hasPrecondition && res.status === 409)) {
    throw new RemotePreconditionError('云端备份文件在确认后已被其他设备修改，已拒绝覆盖');
  }
  if (!res.ok) throw new Error(`上传失败：HTTP ${res.status}`);
  const hash = options?.businessHash ?? (await computeSyncHash(snapshotJson));
  return saveWebDavConfig({ ...config, lastSyncAt: Date.now(), lastSyncHash: hash });
}

export async function pullFromWebDav(
  config: WebDavConfig,
  existingAssets: readonly Asset[],
  signal?: AbortSignal,
): Promise<
  | { exists: false }
  | { exists: true; raw: string; hash: string; etag?: string | null; prepared: { snapshot: Snapshot; assets: Asset[] } }
> {
  const url = resolveTargetUrl(config);
  let res: HttpResult;
  try {
    res = await davFetch(url, {
      method: 'GET',
      headers: buildHeaders(config, { Accept: 'application/json' }),
      signal,
    });
  } catch (error) {
    throw new Error(formatSyncNetworkError(error));
  }
  if (res.status === 404) return { exists: false };
  if (!res.ok) throw new Error(`拉取失败：HTTP ${res.status}`);
  const raw = res.text;
  const prepared = await prepareBackup(raw, existingAssets);
  const hash = await computeBusinessSnapshotHash(prepared.snapshot, [...existingAssets, ...prepared.assets]);
  return { exists: true, raw, hash, etag: res.headers?.etag ?? undefined, prepared };
}

export type SyncOutcome =
  | { status: 'noop' | 'pushed' | 'pulled'; config: WebDavConfig; message: string }
  | { status: 'conflict'; remoteRaw: string; remoteHash: string; remoteEtag?: string | null; prepared: { snapshot: Snapshot; assets: Asset[] }; message: string };

export async function syncWithWebDav(
  config: WebDavConfig,
  localJson: string,
  existingAssets: readonly Asset[],
  applyRemote: (raw: string, prepared: { snapshot: Snapshot; assets: Asset[] }) => Promise<void>,
  localSnapshot?: Snapshot,
  signal?: AbortSignal,
): Promise<SyncOutcome> {
  if (signal?.aborted) throw new Error('同步已取消');
  const localPrepared = localSnapshot ? null : await prepareBackup(localJson, existingAssets);
  const resolvedSnapshot = localSnapshot ?? localPrepared!.snapshot;
  const resolvedAssets = localSnapshot ? existingAssets : [...existingAssets, ...localPrepared!.assets];
  const localHash = await computeBusinessSnapshotHash(resolvedSnapshot, resolvedAssets);
  const remote = await pullFromWebDav(config, existingAssets, signal);
  if (signal?.aborted) throw new Error('同步已取消');
  if (!remote.exists) {
    const nextCfg = await pushToWebDav(config, localJson, { expectedEtag: null, businessHash: localHash, signal });
    return { status: 'pushed', config: nextCfg, message: '首次同步成功：已上传至云端' };
  }
  if (remote.hash === localHash) {
    const nextCfg = saveWebDavConfig({ ...config, lastSyncAt: Date.now(), lastSyncHash: localHash });
    return { status: 'noop', config: nextCfg, message: '本地与云端已是最新一致状态' };
  }
  if (config.lastSyncHash && remote.hash === config.lastSyncHash) {
    const nextCfg = await pushToWebDav(config, localJson, { expectedEtag: remote.etag, businessHash: localHash, signal });
    return { status: 'pushed', config: nextCfg, message: '已将本地新更改推送到云端' };
  }
  if (config.lastSyncHash && localHash === config.lastSyncHash) {
    await applyRemote(remote.raw, remote.prepared);
    const nextCfg = saveWebDavConfig({ ...config, lastSyncAt: Date.now(), lastSyncHash: remote.hash });
    return { status: 'pulled', config: nextCfg, message: '已从云端拉取最新笔记' };
  }
  return {
    status: 'conflict',
    remoteRaw: remote.raw,
    remoteHash: remote.hash,
    remoteEtag: remote.etag,
    prepared: remote.prepared,
    message: '检测到本地与云端都有未同步的新变更，请选择保留哪一端版本。',
  };
}
