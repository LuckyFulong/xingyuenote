import type { Snapshot } from './db.ts';
import type { PageTemplate } from './pageTemplates.ts';
import { platformHttp } from './httpClient.ts';
import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, tauriInvoke } from './platform.ts';
import { isValidLanSyncKey, wrapTransportWithLanEncryption } from './lanCrypto.ts';
import {
  getSecureItem,
  hasNativeSecureStore,
  LAN_AUTH_TOKEN_SECURE_KEY,
  LAN_SYNC_KEY_SECURE_KEY,
  removeSecureItem,
  setSecureItem,
} from './secureStore.ts';
import {
  loadBaseManifestAsync,
  RemotePreconditionError,
  runIncrementalSync,
  saveBaseManifestAsync,
  type EntityConflictResolution,
  type IncrementalSyncResult,
  type PageConflictResolution,
  type RemoteTransport,
  type SyncManifest,
} from './syncEngine.ts';
import type { Asset } from './types.ts';

export const LAN_DEFAULT_PORT = 27134;
export const LAN_PAIR_SCHEME = 'xingyuenote-lan://pair';
const LAN_CONFIG_KEY = 'mynote.lan.v1';

export interface LanSyncConfig {
  hostUrl: string;
  authToken: string;
  syncKey?: string;
  hostName: string;
  deviceId: string;
  lastSyncAt?: number;
  lastSyncHash?: string;
}

export interface LanPairedDevicePublic {
  id: string;
  name: string;
  pairedAt: number;
  lastSeenAt: number;
}

export interface LanSyncServerStatus {
  enabled: boolean;
  running: boolean;
  keepAlive: boolean;
  port: number | null;
  lanIps: string[];
  primaryUrl: string | null;
  deviceName: string;
  pairingOpen: boolean;
  pairingRemainingSecs: number | null;
  pairingCode: string;
  syncKey: string;
  idleTimeoutSecs: number;
  remainingSecs: number | null;
  pairedDevices: LanPairedDevicePublic[];
  onlineClients?: number;
  lastError: string | null;
  lastRequestAt: number | null;
  stageDir: string;
}

export interface LanDiscoveryResult {
  url: string;
  deviceName: string;
  port: number;
  version: number;
}

function ensureDeviceId(): string {
  return `lan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadLanSyncConfig(): LanSyncConfig {
  const secureToken = hasNativeSecureStore() ? (getSecureItem(LAN_AUTH_TOKEN_SECURE_KEY)?.trim() ?? '') : '';
  const secureSyncKey = hasNativeSecureStore() ? (getSecureItem(LAN_SYNC_KEY_SECURE_KEY)?.trim() ?? '') : '';
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LAN_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LanSyncConfig>;
        const legacyToken = typeof parsed.authToken === 'string' ? parsed.authToken.trim() : '';
        const legacySyncKey = typeof parsed.syncKey === 'string' ? parsed.syncKey.trim() : '';
        let authToken = legacyToken;
        let syncKey = legacySyncKey;
        if (hasNativeSecureStore()) {
          authToken = secureToken || legacyToken;
          syncKey = secureSyncKey || legacySyncKey;
          if (legacyToken || legacySyncKey) {
            if (legacyToken && !secureToken) setSecureItem(LAN_AUTH_TOKEN_SECURE_KEY, legacyToken);
            if (legacySyncKey && !secureSyncKey) setSecureItem(LAN_SYNC_KEY_SECURE_KEY, legacySyncKey);
            try {
              localStorage.setItem(LAN_CONFIG_KEY, JSON.stringify({ ...parsed, authToken: '', syncKey: '' }));
            } catch { /* ignore */ }
          }
        }
        return {
          hostUrl: typeof parsed.hostUrl === 'string' ? parsed.hostUrl.trim() : '',
          authToken,
          syncKey: isValidLanSyncKey(syncKey) ? syncKey.toLowerCase() : undefined,
          hostName: typeof parsed.hostName === 'string' ? parsed.hostName.trim() : '',
          deviceId: typeof parsed.deviceId === 'string' && parsed.deviceId ? parsed.deviceId : ensureDeviceId(),
          lastSyncAt: typeof parsed.lastSyncAt === 'number' ? parsed.lastSyncAt : undefined,
          lastSyncHash: typeof parsed.lastSyncHash === 'string' ? parsed.lastSyncHash : undefined,
        };
      }
    }
  } catch {
    /* Ignore localStorage failures. */
  }
  return {
    hostUrl: '',
    authToken: secureToken,
    syncKey: isValidLanSyncKey(secureSyncKey) ? secureSyncKey.toLowerCase() : undefined,
    hostName: '',
    deviceId: ensureDeviceId(),
  };
}

export function saveLanSyncConfig(config: LanSyncConfig): LanSyncConfig {
  const cleanKey = config.syncKey?.trim().toLowerCase() ?? '';
  const normalized: LanSyncConfig = {
    hostUrl: normalizeLanHostUrl(config.hostUrl),
    authToken: config.authToken.trim(),
    syncKey: isValidLanSyncKey(cleanKey) ? cleanKey : undefined,
    hostName: config.hostName.trim(),
    deviceId: config.deviceId || ensureDeviceId(),
    lastSyncAt: config.lastSyncAt,
    lastSyncHash: config.lastSyncHash,
  };
  if (hasNativeSecureStore()) {
    if (normalized.authToken) setSecureItem(LAN_AUTH_TOKEN_SECURE_KEY, normalized.authToken);
    else removeSecureItem(LAN_AUTH_TOKEN_SECURE_KEY);
    if (normalized.syncKey) setSecureItem(LAN_SYNC_KEY_SECURE_KEY, normalized.syncKey);
    else removeSecureItem(LAN_SYNC_KEY_SECURE_KEY);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const toStore = hasNativeSecureStore()
        ? { ...normalized, authToken: '', syncKey: '' }
        : normalized;
      localStorage.setItem(LAN_CONFIG_KEY, JSON.stringify(toStore));
    }
  } catch {
    /* Ignore localStorage failures. */
  }
  return normalized;
}

export function clearLanSyncConfig(): LanSyncConfig {
  const current = loadLanSyncConfig();
  return saveLanSyncConfig({
    hostUrl: '',
    authToken: '',
    syncKey: '',
    hostName: '',
    deviceId: current.deviceId,
  });
}

export function normalizeLanHostUrl(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  trimmed = trimmed.replace(/\/+$/, '');
  try {
    const u = new URL(trimmed);
    if (!u.port && (u.protocol === 'http:' || u.protocol === 'https:')) {
      u.port = String(LAN_DEFAULT_PORT);
    }
    return u.origin;
  } catch {
    return trimmed;
  }
}

export function formatLanPairingString(
  status: Pick<LanSyncServerStatus, 'primaryUrl' | 'pairingCode' | 'deviceName'> & { syncKey?: string },
): string {
  if (!status.primaryUrl || !status.pairingCode) return '';
  const params = new URLSearchParams({
    url: status.primaryUrl,
    code: status.pairingCode,
    name: status.deviceName || '星月笔记 PC',
  });
  if (status.syncKey && isValidLanSyncKey(status.syncKey)) {
    params.set('key', status.syncKey.trim().toLowerCase());
  }
  return `${LAN_PAIR_SCHEME}?${params.toString()}`;
}

export function parseLanPairingString(
  raw: string,
): { url: string; code?: string; name?: string; syncKey?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase().startsWith('xingyuenote-lan://')) {
    const qIdx = trimmed.indexOf('?');
    if (qIdx < 0) return null;
    const params = new URLSearchParams(trimmed.slice(qIdx + 1));
    const url = params.get('url');
    if (!url) return null;
    const rawKey = params.get('key')?.trim().toLowerCase() || '';
    return {
      url: normalizeLanHostUrl(url),
      code: params.get('code')?.trim() || undefined,
      name: params.get('name')?.trim() || undefined,
      syncKey: isValidLanSyncKey(rawKey) ? rawKey : undefined,
    };
  }
  const host = normalizeLanHostUrl(trimmed);
  return host ? { url: host } : null;
}

export function inferSubnetPrefix(hostUrl: string): string {
  try {
    const u = new URL(normalizeLanHostUrl(hostUrl));
    const parts = u.hostname.split('.');
    if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
      return `${parts[0]}.${parts[1]}.${parts[2]}`;
    }
  } catch {
    /* ignore */
  }
  return '192.168.1';
}

export function isLanSyncConfigured(config: LanSyncConfig): boolean {
  return Boolean(config.hostUrl.trim() && config.authToken.trim());
}

export async function pingLanHost(hostUrl: string, timeoutMs = 1500, signal?: AbortSignal): Promise<LanDiscoveryResult | null> {
  const origin = normalizeLanHostUrl(hostUrl);
  if (!origin) return null;
  try {
    const res = await platformHttp(`${origin}/api/lan/ping`, {
      method: 'GET',
      timeoutMs,
      signal,
    });
    if (!res.ok) return null;
    const data = JSON.parse(res.text) as { app?: string; version?: number; deviceName?: string; port?: number };
    if (data?.app !== 'xingyuenote') return null;
    return {
      url: origin,
      deviceName: data.deviceName || '星月笔记 PC',
      port: typeof data.port === 'number' ? data.port : LAN_DEFAULT_PORT,
      version: typeof data.version === 'number' ? data.version : 1,
    };
  } catch {
    return null;
  }
}

export async function scanLanSubnet(
  subnetPrefix: string,
  port = LAN_DEFAULT_PORT,
  options?: {
    signal?: AbortSignal;
    onProgress?: (scanned: number, total: number) => void;
    onFound?: (host: LanDiscoveryResult) => void;
  },
): Promise<LanDiscoveryResult[]> {
  const cleanPrefix = subnetPrefix.trim().replace(/\.+$/, '');
  const parts = cleanPrefix.split('.');
  if (parts.length !== 3 || !parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255)) {
    throw new Error('请输入有效的网段前缀，例如 192.168.1');
  }
  const found: LanDiscoveryResult[] = [];
  const total = 254;
  const batchSize = 24;
  let scanned = 0;

  for (let start = 1; start <= total; start += batchSize) {
    if (options?.signal?.aborted) break;
    const end = Math.min(total, start + batchSize - 1);
    const tasks: Promise<void>[] = [];
    for (let i = start; i <= end; i += 1) {
      const url = `http://${cleanPrefix}.${i}:${port}`;
      tasks.push(
        pingLanHost(url, 750, options?.signal).then((hit) => {
          scanned += 1;
          if (hit) {
            found.push(hit);
            options?.onFound?.(hit);
          }
          options?.onProgress?.(scanned, total);
        }),
      );
    }
    await Promise.all(tasks);
  }
  return found;
}

export async function pairWithLanHost(params: {
  hostUrl: string;
  pairingCode: string;
  syncKey?: string;
  deviceName?: string;
  signal?: AbortSignal;
}): Promise<LanSyncConfig> {
  const origin = normalizeLanHostUrl(params.hostUrl);
  if (!origin) {
    throw new Error('请先填写电脑端的局域网地址');
  }
  const code = params.pairingCode.trim();
  if (!/^\d{6}$/.test(code)) {
    throw new Error('请输入电脑端显示的 6 位数字配对码');
  }
  const res = await platformHttp(`${origin}/api/lan/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code,
      deviceName: params.deviceName || (isCapacitorRuntime() ? 'Android 手机' : '移动设备'),
    }),
    timeoutMs: 10_000,
    signal: params.signal,
  });
  let parsed: { ok?: boolean; token?: string; hostName?: string; error?: string } = {};
  try {
    parsed = JSON.parse(res.text);
  } catch {
    /* ignore */
  }
  if (!res.ok || !parsed.token) {
    throw new Error(parsed.error || `配对失败（HTTP ${res.status}）`);
  }
  const current = loadLanSyncConfig();
  const cleanKey = params.syncKey?.trim().toLowerCase();
  return saveLanSyncConfig({
    ...current,
    hostUrl: origin,
    authToken: parsed.token,
    syncKey: isValidLanSyncKey(cleanKey) ? cleanKey : current.syncKey,
    hostName: parsed.hostName || current.hostName || '星月笔记 PC',
  });
}

function encodeRelPath(relPath: string): string {
  return relPath
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

const LAN_RETRY_DELAYS_MS = [250, 750, 1800];

function isRetryableLanError(err: unknown): boolean {
  if (err instanceof RemotePreconditionError) return false;
  const msg = err instanceof Error ? err.message : String(err);
  if (/已取消|AbortError|配对已失效|401/.test(msg)) return false;
  return /HTTP\s*50[234]|同步服务繁忙|network|fetch|socket|reset|timeout|ECONN|broken pipe|failed to fetch|网络请求失败|上传附件失败|下载附件失败|无法创建附件|提交.*附件/i.test(msg);
}

async function withLanRetry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  let attempt = 0;
  while (true) {
    if (signal?.aborted) throw new Error('同步已取消');
    try {
      return await fn();
    } catch (err) {
      if (signal?.aborted || attempt >= LAN_RETRY_DELAYS_MS.length || !isRetryableLanError(err)) {
        throw err;
      }
      const delay = LAN_RETRY_DELAYS_MS[attempt++];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, delay);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('同步已取消'));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }
}

export function createLanTransport(config: LanSyncConfig, signal?: AbortSignal): RemoteTransport {
  const origin = normalizeLanHostUrl(config.hostUrl);
  const authHeaders = {
    Authorization: `Bearer ${config.authToken.trim()}`,
  };
  const baseKey = `lan:${origin.toLowerCase()}`;

  const getTextWithMeta = async (relPath: string) => withLanRetry(async () => {
    const res = await platformHttp(`${origin}/api/lan/fs/${encodeRelPath(relPath)}`, {
      method: 'GET',
      headers: authHeaders,
      signal,
    });
    if (res.status === 404) return { text: null, etag: null };
    if (res.status === 401) {
      throw new Error('局域网配对已失效，请重新与电脑端配对');
    }
    if (!res.ok) {
      throw new Error(`局域网读取失败（HTTP ${res.status}）`);
    }
    return { text: res.text, etag: res.headers?.etag ?? null };
  }, signal);

  const putTextIfMatch = async (
    relPath: string,
    text: string,
    expectedEtag: string | null,
    contentType = 'application/json; charset=utf-8',
  ): Promise<string | null> => withLanRetry(async () => {
    const headers: Record<string, string> = {
      ...authHeaders,
      'Content-Type': contentType,
    };
    if (expectedEtag === null) {
      headers['If-None-Match'] = '*';
    } else if (expectedEtag.length > 0) {
      headers['If-Match'] = expectedEtag;
    }
    const res = await platformHttp(`${origin}/api/lan/fs/${encodeRelPath(relPath)}`, {
      method: 'PUT',
      headers,
      body: text,
      signal,
    });
    if (res.status === 412) {
      throw new RemotePreconditionError('电脑端的笔记清单刚刚被更新，正在重新合并');
    }
    if (res.status === 401) {
      throw new Error('局域网配对已失效，请重新与电脑端配对');
    }
    if (!res.ok) {
      throw new Error(`局域网写入失败（HTTP ${res.status}）`);
    }
    return res.headers?.etag ?? null;
  }, signal);

  const baseTransport: RemoteTransport = {
    id: baseKey,
    supportsCas: true,
    preferredConcurrency: 3,
    async getText(relPath: string) {
      const { text } = await getTextWithMeta(relPath);
      return text;
    },
    async putText(relPath: string, text: string, contentType = 'application/json; charset=utf-8') {
      await withLanRetry(async () => {
        const res = await platformHttp(`${origin}/api/lan/fs/${encodeRelPath(relPath)}`, {
          method: 'PUT',
          headers: {
            ...authHeaders,
            'Content-Type': contentType,
          },
          body: text,
          signal,
        });
        if (res.status === 401) {
          throw new Error('局域网配对已失效，请重新与电脑端配对');
        }
        if (!res.ok) {
          throw new Error(`局域网写入失败（HTTP ${res.status}）`);
        }
      }, signal);
    },
    getTextWithMeta,
    putTextIfMatch,
    async putVaultFile(_relPath: string, sha256: string, ext: string) {
      const url = `${origin}/api/lan/vault/${encodeURIComponent(sha256)}/${encodeURIComponent(ext || 'bin')}`;
      const plugin = getMynoteNativePlugin();
      const upload = plugin?.webdavUploadFile;
      if (isCapacitorRuntime() && upload) {
        return withLanRetry(async () => {
          const res = await upload({
            url,
            method: 'PUT',
            headers: authHeaders,
            sha256,
            ext: ext || 'bin',
          });
          if (res.status === 502 || res.status === 503 || res.status === 504) {
            throw new Error(`局域网上传附件失败（HTTP ${res.status}）`);
          }
          return Boolean(res.ok);
        }, signal);
      }
      return false;
    },
    async getVaultFile(_relPath: string, sha256: string, ext: string) {
      const url = `${origin}/api/lan/vault/${encodeURIComponent(sha256)}/${encodeURIComponent(ext || 'bin')}`;
      const plugin = getMynoteNativePlugin();
      const download = plugin?.webdavDownloadFile;
      if (isCapacitorRuntime() && download) {
        return withLanRetry(async () => {
          const res = await download({
            url,
            headers: authHeaders,
            sha256,
            ext: ext || 'bin',
          });
          if (res.status === 502 || res.status === 503 || res.status === 504) {
            throw new Error(`局域网下载附件失败（HTTP ${res.status}）`);
          }
          return res.ok ? { ok: true, bytes: res.bytes } : null;
        }, signal);
      }
      return null;
    },
  };

  if (config.syncKey && isValidLanSyncKey(config.syncKey)) {
    return wrapTransportWithLanEncryption(baseTransport, config.syncKey);
  }
  return baseTransport;
}

export async function syncIncrementalWithLan(params: {
  config: LanSyncConfig;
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
}): Promise<{ config: LanSyncConfig; result: IncrementalSyncResult }> {
  const { config, localSnapshot, localAssets, localTemplates, beforeRemoteCommit, applyMerged, onPullCheckpoint, resolutions, entityResolutions, signal, onProgress } = params;
  if (!isLanSyncConfigured(config)) {
    throw new Error('尚未配对电脑端，请先完成局域网配对。');
  }
  const origin = normalizeLanHostUrl(config.hostUrl);
  onProgress?.('正在连接局域网电脑…');
  const ping = await pingLanHost(origin, 2500, signal);
  if (!ping) {
    throw new Error('未检测到电脑端在线：请确认电脑已打开“局域网直连同步”开关，且处于同一 Wi-Fi 下。');
  }

  const transport = createLanTransport(config, signal);
  const baseKey = `lan:${origin.toLowerCase()}`;
  const baseManifest = await loadBaseManifestAsync(baseKey);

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
          if (ok !== false) await saveBaseManifestAsync(baseKey, checkpointManifest);
          return ok;
        }
      : undefined,
    resolutions,
    entityResolutions,
    onProgress,
  });

  if (result.status !== 'conflict') {
    await saveBaseManifestAsync(baseKey, result.manifest);
    const updated = saveLanSyncConfig({
      ...config,
      hostUrl: origin,
      hostName: ping.deviceName || config.hostName,
      lastSyncAt: Date.now(),
    });
    return { config: updated, result };
  }

  return { config, result };
}

/* ---------------- Desktop (PC host) helpers ---------------- */

function assertDesktopHost(): void {
  if (!isTauriRuntime()) {
    throw new Error('局域网同步主机模式仅支持 PC 桌面客户端');
  }
}

export async function getLanServerStatus(): Promise<LanSyncServerStatus> {
  assertDesktopHost();
  return tauriInvoke<LanSyncServerStatus>('get_lan_sync_status');
}

export async function setLanServerEnabled(enabled: boolean): Promise<LanSyncServerStatus> {
  assertDesktopHost();
  return tauriInvoke<LanSyncServerStatus>('set_lan_sync_enabled', { enabled });
}

export async function setLanServerKeepAlive(keepAlive: boolean): Promise<LanSyncServerStatus> {
  assertDesktopHost();
  return tauriInvoke<LanSyncServerStatus>('set_lan_sync_keep_alive', { keepAlive });
}

export async function setLanPairingOpen(open: boolean, durationSecs?: number): Promise<LanSyncServerStatus> {
  assertDesktopHost();
  return tauriInvoke<LanSyncServerStatus>('set_lan_pairing_open', {
    open,
    durationSecs: typeof durationSecs === 'number' ? durationSecs : null,
  });
}

export async function regenerateLanPairingCode(): Promise<LanSyncServerStatus> {
  assertDesktopHost();
  return tauriInvoke<LanSyncServerStatus>('regenerate_lan_pairing_code');
}

export async function removeLanPairedDevice(deviceId: string): Promise<LanSyncServerStatus> {
  assertDesktopHost();
  return tauriInvoke<LanSyncServerStatus>('remove_lan_paired_device', { deviceId });
}

export async function clearLanPairedDevices(): Promise<LanSyncServerStatus> {
  assertDesktopHost();
  return tauriInvoke<LanSyncServerStatus>('clear_lan_paired_devices');
}

export async function getLanSyncStageDir(): Promise<string> {
  assertDesktopHost();
  return tauriInvoke<string>('get_lan_sync_stage_dir');
}

export async function notifyLanSyncStageUpdated(): Promise<number> {
  assertDesktopHost();
  return tauriInvoke<number>('notify_lan_sync_stage_updated');
}

export interface LanStageHead {
  stageVersion: number;
  updatedAt: number;
  changed: boolean;
  deviceName?: string;
}

export async function fetchLanStageHead(
  config: LanSyncConfig,
  options: { since?: number; waitSecs?: number; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<LanStageHead | null> {
  if (!isLanSyncConfigured(config)) return null;
  const origin = normalizeLanHostUrl(config.hostUrl);
  if (!origin) return null;
  const params = new URLSearchParams();
  if (typeof options.since === 'number' && options.since > 0) {
    params.set('since', String(Math.floor(options.since)));
  }
  if (typeof options.waitSecs === 'number' && options.waitSecs > 0) {
    params.set('wait', String(Math.min(20, Math.floor(options.waitSecs))));
  }
  const qs = params.toString();
  const url = `${origin}/api/lan/head${qs ? `?${qs}` : ''}`;
  const waitMs = (options.waitSecs ?? 0) * 1000;
  try {
    const res = await platformHttp(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.authToken}` },
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? Math.max(4000, waitMs + 5000),
    });
    if (!res.ok) return null;
    const data = JSON.parse(res.text) as Partial<LanStageHead>;
    if (typeof data.stageVersion !== 'number') return null;
    return {
      stageVersion: data.stageVersion,
      updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : 0,
      changed: Boolean(data.changed),
      deviceName: typeof data.deviceName === 'string' ? data.deviceName : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Subscribe to real-time LAN stage updates from the desktop host while the mobile
 * app is in the foreground. Tries native SSE (`/api/lan/events`) first for sub-second
 * push; if WebView blocks cleartext/mixed-content SSE, seamlessly falls back to
 * `/api/lan/head?since=...&wait=20` long-polling via `platformHttp`.
 */
interface NetworkInformationLike {
  type?: string;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

function getNetworkConnection(): NetworkInformationLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as unknown as { connection?: NetworkInformationLike }).connection;
}

function isLikelyOnLanNetwork(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const connType = getNetworkConnection()?.type;
  if (connType === 'cellular' || connType === 'none') return false;
  return true;
}

export function startLanRealtimeSubscription(options: {
  isActive: () => boolean;
  getConfig: () => LanSyncConfig;
  onStageUpdated: (stageVersion: number, reason: 'sse' | 'poll' | 'resume') => void;
}): () => void {
  let disposed = false;
  let eventSource: EventSource | null = null;
  let pollAbort: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let knownVersion = 0;
  let sseFailedCount = 0;
  let mode: 'idle' | 'sse' | 'poll' = 'idle';

  const clearTimersAndConnections = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (eventSource) {
      try { eventSource.close(); } catch { /* ignore */ }
      eventSource = null;
    }
    if (pollAbort) {
      try { pollAbort.abort(); } catch { /* ignore */ }
      pollAbort = null;
    }
    mode = 'idle';
  };

  const handleVersion = (ver: number, source: 'sse' | 'poll' | 'resume') => {
    if (!Number.isFinite(ver) || ver <= 0) return;
    if (knownVersion === 0) {
      knownVersion = ver;
      if (source === 'resume') {
        options.onStageUpdated(ver, 'resume');
      }
      return;
    }
    if (ver > knownVersion) {
      knownVersion = ver;
      options.onStageUpdated(ver, source);
    }
  };

  const scheduleReconnect = (delayMs: number) => {
    if (disposed || retryTimer !== null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delayMs);
  };

  const runLongPollLoop = async (cfg: LanSyncConfig) => {
    if (disposed || mode !== 'poll') return;
    let consecutiveFailures = 0;
    const BACKOFF_MS = [5_000, 15_000, 30_000, 60_000];
    while (!disposed && mode === 'poll') {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        clearTimersAndConnections();
        return;
      }
      if (!options.isActive() || !isLikelyOnLanNetwork()) {
        clearTimersAndConnections();
        return;
      }
      const latestCfg = options.getConfig();
      if (!isLanSyncConfigured(latestCfg)) {
        clearTimersAndConnections();
        return;
      }
      pollAbort = new AbortController();
      const head = await fetchLanStageHead(latestCfg, {
        since: knownVersion > 0 ? knownVersion : undefined,
        waitSecs: knownVersion > 0 ? 20 : 0,
        signal: pollAbort.signal,
      });
      pollAbort = null;
      if (disposed || mode !== 'poll') return;
      if (head) {
        consecutiveFailures = 0;
        if (knownVersion === 0) {
          knownVersion = head.stageVersion;
        } else if (head.stageVersion > knownVersion) {
          handleVersion(head.stageVersion, 'poll');
        }
      } else {
        const backoff = BACKOFF_MS[Math.min(consecutiveFailures, BACKOFF_MS.length - 1)];
        consecutiveFailures += 1;
        await new Promise<void>((resolve) => {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            resolve();
          }, backoff);
        });
      }
    }
  };

  const connect = () => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      clearTimersAndConnections();
      return;
    }
    if (!options.isActive() || !isLikelyOnLanNetwork()) {
      clearTimersAndConnections();
      return;
    }
    const cfg = options.getConfig();
    if (!isLanSyncConfigured(cfg)) {
      clearTimersAndConnections();
      return;
    }
    const origin = normalizeLanHostUrl(cfg.hostUrl);
    if (!origin) return;

    clearTimersAndConnections();

    const canUseEventSource =
      typeof EventSource !== 'undefined'
      && sseFailedCount < 2
      && !(typeof window !== 'undefined' && window.location?.protocol === 'https:' && origin.startsWith('http://'));

    if (canUseEventSource) {
      mode = 'sse';
      const url = `${origin}/api/lan/events?token=${encodeURIComponent(cfg.authToken)}`;
      try {
        const es = new EventSource(url);
        eventSource = es;
        let openedOnce = false;
        es.addEventListener('head', (ev) => {
          openedOnce = true;
          sseFailedCount = 0;
          try {
            const data = JSON.parse((ev as MessageEvent).data) as { stageVersion?: number };
            if (typeof data.stageVersion === 'number') {
              handleVersion(data.stageVersion, 'sse');
            }
          } catch { /* ignore */ }
        });
        es.addEventListener('stage-updated', (ev) => {
          openedOnce = true;
          sseFailedCount = 0;
          try {
            const data = JSON.parse((ev as MessageEvent).data) as { stageVersion?: number };
            if (typeof data.stageVersion === 'number') {
              handleVersion(data.stageVersion, 'sse');
            }
          } catch { /* ignore */ }
        });
        es.onerror = () => {
          if (disposed || eventSource !== es) return;
          try { es.close(); } catch { /* ignore */ }
          eventSource = null;
          mode = 'idle';
          if (!openedOnce) {
            sseFailedCount += 1;
          }
          scheduleReconnect(openedOnce ? 5_000 : 1_500);
        };
        return;
      } catch {
        sseFailedCount = 2;
      }
    }

    mode = 'poll';
    void runLongPollLoop(cfg);
  };

  const checkAndConnect = () => {
    if (disposed) return;
    if (!options.isActive() || !isLikelyOnLanNetwork()) {
      clearTimersAndConnections();
      return;
    }
    const cfg = options.getConfig();
    if (isLanSyncConfigured(cfg)) {
      void fetchLanStageHead(cfg, { timeoutMs: 2500 }).then((head) => {
        if (disposed || !head) return;
        handleVersion(head.stageVersion, 'resume');
      });
    }
    connect();
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    if (document.visibilityState === 'visible') {
      checkAndConnect();
    } else {
      clearTimersAndConnections();
    }
  };

  const onNetworkChange = () => {
    if (disposed) return;
    if (isLikelyOnLanNetwork() && (typeof document === 'undefined' || document.visibilityState === 'visible')) {
      sseFailedCount = 0;
      checkAndConnect();
    } else {
      clearTimersAndConnections();
    }
  };

  const onSettingsChanged = () => {
    if (disposed) return;
    sseFailedCount = 0;
    knownVersion = 0;
    clearTimersAndConnections();
    connect();
  };

  const netConn = getNetworkConnection();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('mynote-sync-settings-changed', onSettingsChanged);
    window.addEventListener('online', onNetworkChange);
    window.addEventListener('offline', onNetworkChange);
  }
  netConn?.addEventListener?.('change', onNetworkChange);

  connect();

  return () => {
    disposed = true;
    clearTimersAndConnections();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('mynote-sync-settings-changed', onSettingsChanged);
      window.removeEventListener('online', onNetworkChange);
      window.removeEventListener('offline', onNetworkChange);
    }
    netConn?.removeEventListener?.('change', onNetworkChange);
  };
}
