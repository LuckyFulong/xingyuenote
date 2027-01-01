import type { Snapshot } from './db.ts';
import type { PageTemplate } from './pageTemplates.ts';
import { isTauriRuntime, tauriInvoke } from './platform.ts';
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

export interface LocalFolderSyncConfig {
  rootDir: string;
  deviceId: string;
  lastSyncAt?: number;
  lastSyncHash?: string;
}

export interface OneDriveDetectResult {
  oneDriveRoot: string | null;
  suggestedSyncDir: string | null;
}

export interface LocalSyncDirInfo {
  ok: boolean;
  normalizedPath: string;
  hasManifest: boolean;
  pageCount: number;
}

interface LocalSyncReadResult {
  text: string;
  etag: string;
  size: number;
  mtimeMs: number;
}

interface LocalSyncVaultTransferResult {
  ok: boolean;
  bytes: number;
}

const LOCAL_FOLDER_CONFIG_KEY = 'mynote.localfolder.v1';

/** Detects the internal LAN sync staging directory so it never overwrites or masquerades as the user's notebook folder. */
export function isLanSyncStagePath(dir: string): boolean {
  return /(?:^|[/\\])lan-sync-stage[/\\]?$/i.test(dir.trim());
}

function ensureDeviceId(): string {
  return `lf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadLocalFolderSyncConfig(): LocalFolderSyncConfig {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_FOLDER_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalFolderSyncConfig>;
        return {
          rootDir: typeof parsed.rootDir === 'string' ? parsed.rootDir.trim() : '',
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
    rootDir: '',
    deviceId: ensureDeviceId(),
  };
}

export function saveLocalFolderSyncConfig(config: LocalFolderSyncConfig): LocalFolderSyncConfig {
  const normalized: LocalFolderSyncConfig = {
    rootDir: config.rootDir.trim(),
    deviceId: config.deviceId || ensureDeviceId(),
    lastSyncAt: config.lastSyncAt,
    lastSyncHash: config.lastSyncHash,
  };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LOCAL_FOLDER_CONFIG_KEY, JSON.stringify(normalized));
    }
  } catch {
    /* Ignore localStorage failures. */
  }
  return normalized;
}

export function clearLocalFolderSyncConfig(): LocalFolderSyncConfig {
  const current = loadLocalFolderSyncConfig();
  return saveLocalFolderSyncConfig({
    rootDir: '',
    deviceId: current.deviceId,
  });
}

function assertDesktopNative(): void {
  if (!isTauriRuntime()) {
    throw new Error('本地文件夹同步仅支持 PC 桌面客户端；手机端请使用 OneDrive 账号直连（指向同一云端目录即可互通）。');
  }
}

export async function detectOneDriveSyncDir(remoteFolder = 'vault'): Promise<OneDriveDetectResult> {
  assertDesktopNative();
  return tauriInvoke<OneDriveDetectResult>('local_sync_detect_onedrive', { remoteFolder });
}

export async function pickLocalSyncDirectory(initialDir?: string): Promise<string | null> {
  assertDesktopNative();
  return tauriInvoke<string | null>('local_sync_pick_directory', { initialDir: initialDir || null });
}

export async function validateLocalSyncDir(rootDir: string): Promise<LocalSyncDirInfo> {
  assertDesktopNative();
  return tauriInvoke<LocalSyncDirInfo>('local_sync_validate_dir', { rootDir });
}

export async function openLocalSyncDir(rootDir: string): Promise<void> {
  assertDesktopNative();
  await tauriInvoke('local_sync_open_dir', { rootDir });
}

/**
 * Local-folder transport implementing the exact same RemoteTransport protocol as
 * OneDrive/WebDAV (`manifest.json` + `pages/<id>.json` + `assets/...`).
 * Placing `rootDir` inside `OneDrive\应用\XingYueNote\vault` makes PC local-folder
 * sync byte-for-byte interoperable with mobile OneDrive OAuth sync.
 */
export function createLocalFolderTransport(rootDir: string): RemoteTransport {
  const normalizedRoot = rootDir.trim();
  const baseKey = `localfolder:${normalizedRoot.toLowerCase()}`;

  const getTextWithMeta = async (relPath: string) => {
    assertDesktopNative();
    const res = await tauriInvoke<LocalSyncReadResult | null>('local_sync_read_text', {
      rootDir: normalizedRoot,
      relPath,
    });
    if (!res) return { text: null, etag: null };
    return { text: res.text, etag: res.etag };
  };

  const putTextIfMatch = async (
    relPath: string,
    text: string,
    expectedEtag: string | null,
  ): Promise<string | null> => {
    assertDesktopNative();
    try {
      return await tauriInvoke<string>('local_sync_write_text', {
        rootDir: normalizedRoot,
        relPath,
        text,
        expectedEtag: expectedEtag && expectedEtag.length > 0 ? expectedEtag : null,
        requireAbsent: expectedEtag === null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PRECONDITION_FAILED')) {
        throw new RemotePreconditionError('本地同步目录中的清单已被网盘同步更新，正在重新合并');
      }
      throw err;
    }
  };

  return {
    id: baseKey,
    supportsCas: true,
    async getText(relPath: string) {
      const { text } = await getTextWithMeta(relPath);
      return text;
    },
    async putText(relPath: string, text: string) {
      assertDesktopNative();
      await tauriInvoke<string>('local_sync_write_text', {
        rootDir: normalizedRoot,
        relPath,
        text,
        expectedEtag: null,
        requireAbsent: false,
      });
    },
    getTextWithMeta,
    putTextIfMatch,
    async putVaultFile(relPath: string, sha256: string, ext: string) {
      assertDesktopNative();
      const res = await tauriInvoke<LocalSyncVaultTransferResult>('local_sync_put_vault_file', {
        rootDir: normalizedRoot,
        relPath,
        sha256,
        ext,
      });
      return Boolean(res?.ok);
    },
    async getVaultFile(relPath: string, sha256: string, ext: string) {
      assertDesktopNative();
      const res = await tauriInvoke<LocalSyncVaultTransferResult>('local_sync_get_vault_file', {
        rootDir: normalizedRoot,
        relPath,
        sha256,
        ext,
      });
      return res?.ok ? { ok: true, bytes: res.bytes } : null;
    },
  };
}

export async function syncIncrementalWithLocalFolder(params: {
  config: LocalFolderSyncConfig;
  localSnapshot: Snapshot;
  localAssets: readonly Asset[];
  localTemplates?: readonly PageTemplate[];
  beforeRemoteCommit?: () => Promise<void> | void;
  applyMerged: (snapshot: Snapshot, newAssets: Asset[], customTemplates?: PageTemplate[]) => Promise<void>;
  onPullCheckpoint?: (snapshot: Snapshot, newAssets: Asset[], checkpointManifest: SyncManifest) => Promise<boolean | void>;
  resolutions?: Record<string, PageConflictResolution>;
  entityResolutions?: Record<string, EntityConflictResolution>;
  transformTransport?: (transport: RemoteTransport) => RemoteTransport;
  /** Set to false for temporary internal targets (e.g. LAN sync stage) so the user's saved rootDir is never overwritten. */
  persistConfig?: boolean;
  signal?: AbortSignal;
  onProgress?: (phase: string) => void;
}): Promise<{ config: LocalFolderSyncConfig; result: IncrementalSyncResult }> {
  const { config, localSnapshot, localAssets, localTemplates, beforeRemoteCommit, applyMerged, onPullCheckpoint, resolutions, entityResolutions, transformTransport, persistConfig = true, signal, onProgress } = params;
  const rootDir = config.rootDir.trim();
  if (!rootDir) {
    throw new Error('请先在设置中选择本地同步文件夹。');
  }
  assertDesktopNative();
  if (signal?.aborted) throw new Error('同步已取消');

  onProgress?.('正在校验本地同步目录…');
  await validateLocalSyncDir(rootDir);
  if (signal?.aborted) throw new Error('同步已取消');

  const baseTransport = createLocalFolderTransport(rootDir);
  const transport = transformTransport ? transformTransport(baseTransport) : baseTransport;
  const baseKey = `localfolder:${rootDir.toLowerCase()}`;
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
    const nextConfig: LocalFolderSyncConfig = {
      ...config,
      lastSyncAt: Date.now(),
    };
    const updated = persistConfig ? saveLocalFolderSyncConfig(nextConfig) : nextConfig;
    return { config: updated, result };
  }

  return { config, result };
}
