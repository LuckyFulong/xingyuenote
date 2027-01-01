import {
  flush,
  getGeneration,
  listAssets,
  GenerationConflictError,
} from './db';
import { loadCustomTemplates } from './pageTemplates';
import { useStore } from './store';
import {
  createWebDavTransport,
  probeWebDavNotModified,
  saveWebDavConfig,
  syncIncrementalWithWebDav,
  syncWithWebDav,
  type SyncOutcome,
  type WebDavConfig,
} from './cloudSync';
import {
  createOneDriveTransport,
  probeOneDriveNotModified,
  saveOneDriveConfig,
  syncIncrementalWithOneDrive,
  type OneDriveConfig,
} from './cloudProviders';
import {
  saveLocalFolderSyncConfig,
  syncIncrementalWithLocalFolder,
  type LocalFolderSyncConfig,
} from './localFolderSync';
import {
  getLanServerStatus,
  getLanSyncStageDir,
  notifyLanSyncStageUpdated,
  saveLanSyncConfig,
  syncIncrementalWithLan,
  type LanSyncConfig,
} from './lanSync';
import { isValidLanSyncKey, wrapTransportWithLanEncryption } from './lanCrypto';
import { isTauriRuntime } from './platform';
import { notifyAutoSyncManualSuccess } from './autoSyncScheduler';
import {
  runExclusiveSync,
  updateSyncCoordinator,
  type SyncChannel,
} from './syncCoordinator';
import {
  isSyncChannelConfigured,
  loadSyncChannelConfigs,
  readActiveSyncChannel,
  syncChannelUnconfiguredMessage,
  type SyncChannelConfigs,
} from './syncChannels';
import {
  cleanupRemoteOrphanAssets,
  type EntityConflictResolution,
  type IncrementalSyncResult,
  type PageConflictResolution,
  type RemoteOrphanCleanupResult,
  type RemoteTransport,
} from './syncEngine';

export type CloudSyncMode = 'incremental' | 'singlefile';
export type CloudSyncModeChoice = 'auto' | CloudSyncMode;
export type CloudSyncConfig = WebDavConfig | OneDriveConfig | LocalFolderSyncConfig | LanSyncConfig;
export type CloudSyncSuccessStatus = 'noop' | 'pushed' | 'pulled' | 'synced';

export type CloudSyncRunResult =
  | {
      status: 'success';
      channel: SyncChannel;
      mode: CloudSyncMode;
      message: string;
      syncStatus: CloudSyncSuccessStatus;
      config?: CloudSyncConfig;
    }
  | {
      status: 'conflict';
      channel: SyncChannel;
      mode: CloudSyncMode;
      message: string;
    }
  | {
      status: 'unconfigured' | 'busy' | 'cancelled' | 'error';
      channel: SyncChannel;
      mode: CloudSyncMode;
      message: string;
    };

export interface CloudSyncRunOptions {
  channel?: SyncChannel;
  mode?: CloudSyncModeChoice;
  webdav?: WebDavConfig;
  oneDrive?: OneDriveConfig;
  localFolder?: LocalFolderSyncConfig;
  lan?: LanSyncConfig;
  resolutions?: Record<string, PageConflictResolution>;
  entityResolutions?: Record<string, EntityConflictResolution>;
  /** True when triggered by background auto-sync scheduler. */
  background?: boolean;
  /** When explicitly false, enables zero-work ETag 304 fast-path before loading all blocks. */
  hasLocalDirty?: boolean;
}

export interface SyncHistoryEntry {
  at: number;
  channel: SyncChannel;
  status: 'noop' | 'pushed' | 'pulled' | 'synced' | 'conflict' | 'error' | 'cancelled';
  durationMs: number;
  message: string;
}

const SYNC_HISTORY_KEY = 'mynote.sync.history.v1';
const MAX_SYNC_HISTORY = 10;

export function loadSyncHistory(): SyncHistoryEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SYNC_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SYNC_HISTORY) : [];
  } catch {
    return [];
  }
}

function appendSyncHistory(entry: SyncHistoryEntry): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const next = [entry, ...loadSyncHistory()].slice(0, MAX_SYNC_HISTORY);
    localStorage.setItem(SYNC_HISTORY_KEY, JSON.stringify(next));
  } catch {
    /* ignore quota errors */
  }
}

const BUSY_MESSAGE = '云同步正在后台进行中，请等待完成或先取消当前同步';

function resolveOptionsConfigs(options: CloudSyncRunOptions): SyncChannelConfigs {
  const stored = loadSyncChannelConfigs();
  return {
    webdav: options.webdav ?? stored.webdav,
    oneDrive: options.oneDrive ?? stored.oneDrive,
    localFolder: options.localFolder ?? stored.localFolder,
    lan: options.lan ?? stored.lan,
  };
}

/**
 * Run the same manual sync action as the settings page's "立即同步" button.
 * All side effects (flush/apply/coordinator/config) live here so the settings
 * panel and the mobile list pull gesture can never drift apart.
 */
export async function runActiveCloudSync(options: CloudSyncRunOptions = {}): Promise<CloudSyncRunResult> {
  const channel = options.channel ?? readActiveSyncChannel();
  const configs = resolveOptionsConfigs(options);
  if (!isSyncChannelConfigured(channel, configs)) {
    return {
      status: 'unconfigured',
      channel,
      mode: 'incremental',
      message: syncChannelUnconfiguredMessage(channel),
    };
  }
  const mode = options.mode ?? 'auto';
  if (
    channel === 'webdav'
    && (mode === 'singlefile' || (mode === 'auto' && (configs.webdav.syncMode ?? 'incremental') === 'singlefile'))
  ) {
    return runWebDavSingleFileSync(configs.webdav, Boolean(options.background));
  }
  return runIncrementalCloudSync(
    channel,
    configs,
    options.resolutions,
    options.entityResolutions,
    Boolean(options.background),
    options.hasLocalDirty,
  );
}

async function runIncrementalCloudSync(
  channel: SyncChannel,
  configs: SyncChannelConfigs,
  resolutions?: Record<string, PageConflictResolution>,
  entityResolutions?: Record<string, EntityConflictResolution>,
  background = false,
  hasLocalDirty?: boolean,
): Promise<CloudSyncRunResult> {
  let result: CloudSyncRunResult | null = null;
  let updatedConfig: CloudSyncConfig | undefined;
  const startedAt = Date.now();
  const started = await runExclusiveSync(channel, '正在准备本地数据…', async ({ signal, setPhase }) => {
    updateSyncCoordinator({
      singleFileConflict: null,
      ...(!resolutions && !entityResolutions ? { pageConflicts: null } : {}),
    });
    try {
      // Zero-work ETag 304 fast-path for OneDrive & WebDAV when local has no dirty writes:
      // probe remote manifest ETag before loading all IndexedDB blocks or hashing assets.
      if (
        (channel === 'onedrive' || channel === 'webdav')
        && hasLocalDirty === false
        && !resolutions
        && !entityResolutions
      ) {
        setPhase('正在快速校验云端版本…');
        const probe = channel === 'onedrive'
          ? await probeOneDriveNotModified(configs.oneDrive, signal)
          : await probeWebDavNotModified(configs.webdav, signal);
        if (probe.notModified) {
          const msg = '本地与云端已是最新一致状态';
          updateSyncCoordinator({ pageConflicts: null, status: msg });
          if (!background) notifyAutoSyncManualSuccess();
          appendSyncHistory({
            at: Date.now(),
            channel,
            status: 'noop',
            durationMs: Date.now() - startedAt,
            message: `${msg}（304 零流量校验）`,
          });
          result = {
            status: 'success',
            channel,
            mode: 'incremental',
            message: msg,
            syncStatus: 'noop',
            config: probe.config,
          };
          return;
        }
      }

      await useStore.getState().ensureAllBlocksLoaded();
      let outcome: IncrementalSyncResult | null = null;
      for (let localAttempt = 0; localAttempt < 3; localAttempt += 1) {
        if (signal.aborted) throw new Error('同步已取消');
        await flush();
        let expectedGen = getGeneration();
        const state = useStore.getState();
        const assets = await listAssets();
        const localTemplates = loadCustomTemplates();
        const localSnapshot = {
          notebooks: state.notebooks,
          sections: state.sections,
          pages: state.pages,
          blocks: state.blocks,
        };
        const beforeRemoteCommit = async () => {
          await flush();
          if (getGeneration() !== expectedGen) {
            throw new GenerationConflictError();
          }
        };
        const applyMerged = async (
          snapshot: typeof localSnapshot,
          newAssets: typeof assets,
          customTemplates?: typeof localTemplates,
        ) => {
          await useStore.getState().applySyncMerge(snapshot, newAssets, expectedGen, customTemplates);
          expectedGen = getGeneration();
        };
        const onPullCheckpoint = async (
          snapshot: typeof localSnapshot,
          newAssets: typeof assets,
        ): Promise<boolean> => {
          try {
            await useStore.getState().applySyncMerge(snapshot, newAssets, expectedGen);
            expectedGen = getGeneration();
            return true;
          } catch (err) {
            if (err instanceof GenerationConflictError) return false;
            throw err;
          }
        };

        try {
          setPhase('正在与云端比对并同步分片…');
          if (channel === 'onedrive') {
            const syncResult = await syncIncrementalWithOneDrive({
              config: saveOneDriveConfig(configs.oneDrive),
              localSnapshot,
              localAssets: assets,
              localTemplates,
              beforeRemoteCommit,
              applyMerged,
              onPullCheckpoint,
              resolutions,
              entityResolutions,
              signal,
              onProgress: setPhase,
              hasLocalDirty,
              priorityPageId: state.currentPageId,
              prioritySectionId: state.currentSectionId,
            });
            updatedConfig = syncResult.config;
            outcome = syncResult.result;
          } else if (channel === 'localfolder') {
            const syncResult = await syncIncrementalWithLocalFolder({
              config: saveLocalFolderSyncConfig(configs.localFolder),
              localSnapshot,
              localAssets: assets,
              localTemplates,
              beforeRemoteCommit,
              applyMerged,
              onPullCheckpoint,
              resolutions,
              entityResolutions,
              signal,
              onProgress: setPhase,
            });
            updatedConfig = syncResult.config;
            outcome = syncResult.result;
          } else if (channel === 'lan') {
            if (isTauriRuntime()) {
              let serverStatus = await getLanServerStatus();
              if (!serverStatus.running) {
                result = {
                  status: background ? 'cancelled' : 'unconfigured',
                  channel,
                  mode: 'incremental',
                  message: '局域网直连服务未开启，请先在同步设置中手动开启',
                };
                return;
              }
              setPhase('正在同步到局域网中转区…');
              const stageDir = await getLanSyncStageDir();
              const syncKey = serverStatus.syncKey;
              const syncResult = await syncIncrementalWithLocalFolder({
                config: {
                  rootDir: stageDir,
                  deviceId: 'pc-lan-host',
                },
                localSnapshot,
                localAssets: assets,
                localTemplates,
                transformTransport: isValidLanSyncKey(syncKey)
                  ? (transport) => wrapTransportWithLanEncryption(transport, syncKey)
                  : undefined,
                persistConfig: false,
                beforeRemoteCommit,
                applyMerged,
                resolutions,
                entityResolutions,
                signal,
                onProgress: setPhase,
              });
              outcome = syncResult.result;
              if (outcome.status !== 'conflict') {
                // Read online status BEFORE waking long-poll waiters (notifyLanSyncStageUpdated
                // wakes `/api/lan/head` immediately and temporarily drops its active wait guard).
                const beforeNotifyStatus = await getLanServerStatus().catch(() => serverStatus);
                await notifyLanSyncStageUpdated().catch(() => 0);
                updatedConfig = saveLanSyncConfig({
                  ...configs.lan,
                  lastSyncAt: Date.now(),
                });
                const latestStatus = await getLanServerStatus().catch(() => beforeNotifyStatus);
                const pairedCount = latestStatus.pairedDevices.length;
                const onlineClients = Math.max(
                  beforeNotifyStatus.onlineClients ?? 0,
                  latestStatus.onlineClients ?? 0,
                );
                if (pairedCount === 0) {
                  outcome = {
                    ...outcome,
                    message: '局域网服务已就绪，请点「添加新设备」用手机扫码配对',
                  };
                } else if (onlineClients > 0) {
                  outcome = {
                    ...outcome,
                    message: outcome.status === 'noop'
                      ? '局域网已是最新（已通知在线手机）'
                      : '局域网同步完成，已通知在线手机自动拉取',
                  };
                } else {
                  outcome = {
                    ...outcome,
                    message: outcome.status === 'noop'
                      ? '局域网已是最新（手机当前未在线，打开手机后将自动同步）'
                      : '已更新至局域网同步区（手机当前未在线，打开手机后将自动同步）',
                  };
                }
              }
            } else {
              const syncResult = await syncIncrementalWithLan({
                config: saveLanSyncConfig(configs.lan),
                localSnapshot,
                localAssets: assets,
                localTemplates,
                beforeRemoteCommit,
                applyMerged,
                onPullCheckpoint,
                resolutions,
                entityResolutions,
                signal,
                onProgress: setPhase,
              });
              updatedConfig = syncResult.config;
              outcome = syncResult.result;
            }
          } else {
            const syncResult = await syncIncrementalWithWebDav({
              config: saveWebDavConfig(configs.webdav),
              localSnapshot,
              localAssets: assets,
              localTemplates,
              beforeRemoteCommit,
              applyMerged,
              onPullCheckpoint,
              resolutions,
              entityResolutions,
              signal,
              onProgress: setPhase,
              hasLocalDirty,
              priorityPageId: state.currentPageId,
              prioritySectionId: state.currentSectionId,
            });
            updatedConfig = syncResult.config;
            outcome = syncResult.result;
          }
          break;
        } catch (error) {
          if (error instanceof GenerationConflictError && localAttempt < 2) continue;
          throw error;
        }
      }
      if (!outcome) {
        result = { status: 'cancelled', channel, mode: 'incremental', message: '同步已取消' };
        return;
      }

      if (outcome.status === 'conflict') {
        const initialResolutions: Record<string, PageConflictResolution> = {};
        for (const conflict of outcome.conflicts) initialResolutions[conflict.pageId] = 'both';
        const initialEntityResolutions: Record<string, EntityConflictResolution> = {};
        for (const conflict of outcome.entityConflicts ?? []) initialEntityResolutions[conflict.entityId] = 'local';
        updateSyncCoordinator({
          pageConflicts: {
            channel,
            items: outcome.conflicts,
            entityItems: outcome.entityConflicts ?? [],
            resolutions: initialResolutions,
            entityResolutions: initialEntityResolutions,
          },
          status: outcome.message,
        });
        appendSyncHistory({
          at: Date.now(),
          channel,
          status: 'conflict',
          durationMs: Date.now() - startedAt,
          message: outcome.message,
        });
        result = { status: 'conflict', channel, mode: 'incremental', message: outcome.message };
      } else {
        const message = outcome.degradedCas
          ? `${outcome.message}（注意：当前远端通道未提供并发 CAS 锁，请避免双端同时写入）`
          : outcome.message;
        updateSyncCoordinator({ pageConflicts: null, status: message });
        if (!background) {
          notifyAutoSyncManualSuccess();
        }
        appendSyncHistory({
          at: Date.now(),
          channel,
          status: outcome.status,
          durationMs: Date.now() - startedAt,
          message,
        });
        result = {
          status: 'success',
          channel,
          mode: 'incremental',
          message,
          syncStatus: outcome.status,
          config: updatedConfig,
        };
      }
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      const cancelled = signal.aborted || details === '同步已取消';
      const message = cancelled ? '同步已取消' : `同步失败：${details}`;
      updateSyncCoordinator({ status: message });
      appendSyncHistory({
        at: Date.now(),
        channel,
        status: cancelled ? 'cancelled' : 'error',
        durationMs: Date.now() - startedAt,
        message,
      });
      result = {
        status: cancelled ? 'cancelled' : 'error',
        channel,
        mode: 'incremental',
        message,
      };
    }
  }, { manual: !background });
  if (!started) return { status: 'busy', channel, mode: 'incremental', message: BUSY_MESSAGE };
  return result ?? { status: 'error', channel, mode: 'incremental', message: '同步失败：未知错误' };
}

const SINGLE_FILE_WARN_BYTES = 20 * 1024 * 1024;

async function runWebDavSingleFileSync(webdav: WebDavConfig, background = false): Promise<CloudSyncRunResult> {
  const saved = saveWebDavConfig(webdav);
  let result: CloudSyncRunResult | null = null;
  const startedAt = Date.now();
  const started = await runExclusiveSync('webdav', '正在执行单文件同步…', async ({ signal, setPhase }) => {
    updateSyncCoordinator({ singleFileConflict: null, pageConflicts: null });
    try {
      if (signal.aborted) throw new Error('同步已取消');
      await useStore.getState().ensureAllBlocksLoaded();
      if (signal.aborted) throw new Error('同步已取消');
      const state = useStore.getState();
      const localJson = await state.exportJSON();
      const payloadBytes = new TextEncoder().encode(localJson).byteLength;
      const assets = await listAssets();
      setPhase('正在比对远端单文件备份…');
      const outcome: SyncOutcome = await syncWithWebDav(
        saved,
        localJson,
        assets,
        async (raw, prepared) => {
          await useStore.getState().importJSON(raw, prepared);
        },
        {
          notebooks: state.notebooks,
          sections: state.sections,
          pages: state.pages,
          blocks: state.blocks,
        },
        signal,
      );
      if (outcome.status === 'conflict') {
        updateSyncCoordinator({ singleFileConflict: outcome, status: outcome.message });
        appendSyncHistory({
          at: Date.now(),
          channel: 'webdav',
          status: 'conflict',
          durationMs: Date.now() - startedAt,
          message: outcome.message,
        });
        result = { status: 'conflict', channel: 'webdav', mode: 'singlefile', message: outcome.message };
      } else {
        const sizeHint = payloadBytes >= SINGLE_FILE_WARN_BYTES
          ? `（当前单文件已达 ${(payloadBytes / 1024 / 1024).toFixed(1)} MB，建议切换为增量分片同步）`
          : '';
        const message = `${outcome.message}${sizeHint}`;
        updateSyncCoordinator({ status: message });
        if (!background) notifyAutoSyncManualSuccess();
        appendSyncHistory({
          at: Date.now(),
          channel: 'webdav',
          status: outcome.status,
          durationMs: Date.now() - startedAt,
          message,
        });
        result = {
          status: 'success',
          channel: 'webdav',
          mode: 'singlefile',
          message,
          syncStatus: outcome.status,
          config: outcome.config,
        };
      }
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      const cancelled = signal.aborted || details === '同步已取消';
      const message = cancelled ? '同步已取消' : `同步失败：${details}`;
      updateSyncCoordinator({ status: message });
      appendSyncHistory({
        at: Date.now(),
        channel: 'webdav',
        status: cancelled ? 'cancelled' : 'error',
        durationMs: Date.now() - startedAt,
        message,
      });
      result = { status: cancelled ? 'cancelled' : 'error', channel: 'webdav', mode: 'singlefile', message };
    }
  }, { manual: !background });
  if (!started) return { status: 'busy', channel: 'webdav', mode: 'singlefile', message: BUSY_MESSAGE };
  return result ?? { status: 'error', channel: 'webdav', mode: 'singlefile', message: '同步失败：未知错误' };
}

export type RemoteCleanupRunResult =
  | { status: 'success'; stats: RemoteOrphanCleanupResult; message: string }
  | { status: 'unconfigured' | 'busy' | 'cancelled' | 'error'; message: string };

/** Manually clean up unused remote assets older than 7 days on WebDAV / OneDrive. */
export async function cleanupActiveCloudOrphanAssets(
  options: Pick<CloudSyncRunOptions, 'channel' | 'webdav' | 'oneDrive'> = {},
): Promise<RemoteCleanupRunResult> {
  const channel = options.channel ?? readActiveSyncChannel();
  const configs = resolveOptionsConfigs(options);
  if (!isSyncChannelConfigured(channel, configs)) {
    return { status: 'unconfigured', message: syncChannelUnconfiguredMessage(channel) };
  }
  if (channel !== 'webdav' && channel !== 'onedrive') {
    return { status: 'error', message: '当前同步渠道不支持云端附件清理（仅支持 WebDAV / OneDrive）' };
  }
  if (channel === 'webdav' && (configs.webdav.syncMode ?? 'incremental') === 'singlefile') {
    return { status: 'error', message: '单文件同步模式不使用云端分片附件目录，无需清理' };
  }

  let out: RemoteCleanupRunResult | null = null;
  const started = await runExclusiveSync(channel, '正在扫描云端附件…', async ({ signal, setPhase }) => {
    try {
      let transport: RemoteTransport;
      if (channel === 'onedrive') {
        transport = createOneDriveTransport(configs.oneDrive, (updated) => {
          saveOneDriveConfig(updated);
        }, signal);
      } else {
        transport = createWebDavTransport(saveWebDavConfig(configs.webdav), signal);
      }
      const stats = await cleanupRemoteOrphanAssets(transport, {
        signal,
        onProgress: setPhase,
      });
      const freedLabel = stats.freedBytes > 0
        ? `（释放 ${(stats.freedBytes / 1024 / 1024).toFixed(2)} MB）`
        : '';
      const skippedHint = stats.skippedRecent > 0
        ? `，另有 ${stats.skippedRecent} 个 7 天内上传的未引用文件暂予保留`
        : '';
      const message = stats.deleted > 0
        ? `已清理 ${stats.deleted} 个云端未使用附件${freedLabel}${skippedHint}`
        : `云端无需清理（已扫描 ${stats.scanned} 个附件${skippedHint}）`;
      updateSyncCoordinator({ status: message });
      out = { status: 'success', stats, message };
    } catch (error) {
      const details = error instanceof Error ? error.message : String(error);
      const cancelled = signal.aborted || details === '已取消云端清理';
      const message = cancelled ? '已取消云端清理' : `云端清理失败：${details}`;
      updateSyncCoordinator({ status: message });
      out = { status: cancelled ? 'cancelled' : 'error', message };
    }
  });
  if (!started) return { status: 'busy', message: BUSY_MESSAGE };
  return out ?? { status: 'error', message: '云端清理失败：未知错误' };
}
