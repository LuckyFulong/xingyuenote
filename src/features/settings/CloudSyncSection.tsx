import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  ArrowDownload24Regular,
  ArrowSync24Regular,
  ArrowUpload24Regular,
  Cloud24Regular,
  Delete24Regular,
  DismissCircle24Regular,
  Open24Regular,
  SignOut24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { listAssets } from '../../db';
import { useStore } from '../../store';
import { consumeNativeOAuthCallbackUrl, getNativeRuntimeInfo, isCapacitorRuntime, isNativeShell, listenTauriEvent, openExternalUrl } from '../../platform';
import {
  cancelDesktopOAuthLoopback,
  consumeBootOAuthCallback,
  listenDesktopOAuthLoopback,
  loadPendingPkceSession,
  startDesktopOAuthLoopback,
} from '../../oauthPkce';
import { AppSelect } from '../../shared/ui/AppSelect';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import {
  clearWebDavCredentials,
  computeBusinessSnapshotHash,
  JIANGUOYUN_WEBDAV_ENDPOINT,
  loadWebDavConfig,
  pullFromWebDav,
  pushToWebDav,
  saveWebDavConfig,
  testWebDavConnection,
  type WebDavConfig,
  type WebDavProvider,
} from '../../cloudSync';
import {
  clearOneDriveCredentials,
  completeOneDriveAuth,
  loadOneDriveConfig,
  saveOneDriveConfig,
  startOneDriveAuth,
  type OneDriveConfig,
} from '../../cloudProviders';
import {
  cancelActiveSync,
  getSyncCoordinatorState,
  runExclusiveSync,
  setEntityConflictResolution,
  setPageConflictResolution,
  subscribeSyncCoordinator,
  updateSyncCoordinator,
  type SyncChannel,
} from '../../syncCoordinator';
import type { EntityConflictResolution, PageConflictResolution } from '../../syncEngine';
import { cleanupActiveCloudOrphanAssets, runActiveCloudSync, type CloudSyncRunResult } from '../../cloudSyncActions';
import { emitSyncSettingsChanged, isSyncChannelConfigured, readActiveSyncChannel, readSyncEnabled, saveActiveSyncChannel, saveSyncEnabled } from '../../syncChannels';
import { getVaultInfo } from '../../attachmentVault';
import {
  clearLocalFolderSyncConfig,
  detectOneDriveSyncDir,
  isLanSyncStagePath,
  loadLocalFolderSyncConfig,
  openLocalSyncDir,
  pickLocalSyncDirectory,
  saveLocalFolderSyncConfig,
  validateLocalSyncDir,
  type LocalFolderSyncConfig,
} from '../../localFolderSync';
import {
  getAutoSyncState,
  loadAutoSyncConfig,
  refreshAutoSyncConfig,
  saveAutoSyncConfig,
  subscribeAutoSync,
  type AutoSyncConfig,
} from '../../autoSyncScheduler';
import { isTauriRuntime } from '../../platform';
import { clearLanSyncConfig, getLanServerStatus, isLanSyncConfigured, loadLanSyncConfig, setLanServerEnabled, type LanSyncConfig, type LanSyncServerStatus } from '../../lanSync';
import { LanSyncPanel } from './LanSyncPanel';

function formatConflictingFieldNames(fields: string[]): string {
  const map: Record<string, string> = {
    name: '名称',
    color: '颜色',
    order: '排序',
    defaultTemplateId: '默认模板',
    lockHash: '密码锁',
    lockSalt: '密码锁盐值',
    lockHint: '密码提示',
    notebookId: '所属笔记本',
  };
  return fields.map((f) => map[f] ?? f).join('、');
}

export interface CloudSyncSectionProps {
  /** On PC settings, LAN sync is split out into its own top-level tab. */
  hideLan?: boolean;
}

export function CloudSyncSection({ hideLan = false }: CloudSyncSectionProps = {}) {
  const exportJSON = useStore((s) => s.exportJSON);
  const importJSON = useStore((s) => s.importJSON);
  const ensureAllBlocksLoaded = useStore((s) => s.ensureAllBlocksLoaded);
  const notify = useStore((s) => s.notify);

  const coord = useSyncExternalStore(subscribeSyncCoordinator, getSyncCoordinatorState);
  const syncBusy = coord.busy;
  const syncStatus = coord.status;
  const syncPhase = coord.phase;
  const pageConflicts = coord.pageConflicts;
  const syncConflict = coord.singleFileConflict;

  const consumePendingSyncChannel = (): SyncChannel | null => {
    try {
      const pending = sessionStorage.getItem('mynote.settings.pendingSyncChannel') as SyncChannel | null;
      if (pending) {
        sessionStorage.removeItem('mynote.settings.pendingSyncChannel');
        return pending;
      }
    } catch { /* ignore */ }
    return null;
  };

  const [initialPendingChannel] = useState<SyncChannel | null>(() => {
    if (hideLan) return null;
    const pending = consumePendingSyncChannel();
    return pending === 'lan' ? 'lan' : null;
  });

  const [syncEnabled, setSyncEnabled] = useState<boolean>(() => {
    if (initialPendingChannel === 'lan') {
      saveSyncEnabled(true);
      return true;
    }
    return readSyncEnabled();
  });
  const [channel, setChannel] = useState<SyncChannel>(() => {
    if (initialPendingChannel === 'lan') {
      saveActiveSyncChannel('lan');
      return 'lan';
    }
    const cur = readActiveSyncChannel();
    return hideLan && cur === 'lan' ? 'onedrive' : cur;
  });
  const [webdav, setWebdav] = useState<WebDavConfig>(() => loadWebDavConfig());
  const [oneDrive, setOneDrive] = useState<OneDriveConfig>(() => loadOneDriveConfig());
  const [localFolder, setLocalFolder] = useState<LocalFolderSyncConfig>(() => loadLocalFolderSyncConfig());
  const [manualDirDraft, setManualDirDraft] = useState('');
  const [vaultDataDir, setVaultDataDirState] = useState('');
  const [lanConfig, setLanConfig] = useState<LanSyncConfig>(() => loadLanSyncConfig());
  const [lanServer, setLanServer] = useState<LanSyncServerStatus | null>(null);
  const [autoSync, setAutoSync] = useState<AutoSyncConfig>(() => loadAutoSyncConfig());
  const autoSyncState = useSyncExternalStore(subscribeAutoSync, getAutoSyncState);
  const [authCallbackInput, setAuthCallbackInput] = useState('');
  const [awaitingAuthCode, setAwaitingAuthCode] = useState<'onedrive' | null>(null);
  const [androidRelease, setAndroidRelease] = useState(false);
  const desktopNative = isTauriRuntime();

  useEffect(() => {
    if (hideLan) return;
    const applyPendingLan = (syncChannel?: string) => {
      const target = syncChannel ?? consumePendingSyncChannel();
      if (target !== 'lan') return;
      try { sessionStorage.removeItem('mynote.settings.pendingSyncChannel'); } catch { /* ignore */ }
      setSyncEnabled(true);
      saveSyncEnabled(true);
      setChannel('lan');
      saveActiveSyncChannel('lan');
      updateSyncCoordinator({ singleFileConflict: null, pageConflicts: null, status: '' });
      refreshAutoSyncConfig();
    };
    const onOpenTab = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: string; syncChannel?: string } | string>).detail;
      if (detail && typeof detail === 'object' && detail.syncChannel) {
        applyPendingLan(detail.syncChannel);
      }
    };
    window.addEventListener('xingyuenote:open-settings-tab', onOpenTab);
    return () => window.removeEventListener('xingyuenote:open-settings-tab', onOpenTab);
  }, [hideLan]);

  useEffect(() => {
    if (!desktopNative) return;
    let cancelled = false;
    void getVaultInfo()
      .then((info) => {
        if (cancelled) return;
        const dir = info?.dataDir?.trim() || '';
        setVaultDataDirState(dir);
        const current = loadLocalFolderSyncConfig();
        if (current.rootDir.trim() && isLanSyncStagePath(current.rootDir)) {
          const cleared = clearLocalFolderSyncConfig();
          setLocalFolder(cleared);
          emitSyncSettingsChanged();
          refreshAutoSyncConfig();
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [desktopNative]);

  useEffect(() => {
    if (!desktopNative || !syncEnabled || channel !== 'lan') {
      setLanServer(null);
      return;
    }
    let alive = true;
    void getLanServerStatus()
      .then((s) => { if (alive) setLanServer(s); })
      .catch(() => {});
    let unlisten: (() => void) | null = null;
    void listenTauriEvent<LanSyncServerStatus>('mynote-lan-sync-status', (payload) => {
      if (alive && payload) setLanServer(payload);
    }).then((fn) => { unlisten = fn; });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [desktopNative, syncEnabled, channel]);

  useEffect(() => {
    let alive = true;
    void getNativeRuntimeInfo().then((info) => {
      if (!alive || !info || info.debug) return;
      setAndroidRelease(true);
      setWebdav((current) => (current.allowInsecureHttp ? { ...current, allowInsecureHttp: false } : current));
    });
    return () => { alive = false; };
  }, []);

  const toggleSyncEnabled = (next: boolean) => {
    if (!next) {
      cancelActiveSync();
      setSyncEnabled(false);
      saveSyncEnabled(false);
      if (desktopNative) {
        void setLanServerEnabled(false).catch(() => {});
      }
      updateSyncCoordinator({
        singleFileConflict: null,
        pageConflicts: null,
        status: '已切换为仅本机使用（多端同步已彻底停止）',
      });
      refreshAutoSyncConfig({ resetChannelState: true });
      return;
    }
    setSyncEnabled(true);
    saveSyncEnabled(true);
    updateSyncCoordinator({ singleFileConflict: null, pageConflicts: null, status: '' });
    refreshAutoSyncConfig({ resetChannelState: true });
  };

  const switchChannel = (next: SyncChannel) => {
    cancelActiveSync();
    if (!syncEnabled) {
      setSyncEnabled(true);
      saveSyncEnabled(true);
    }
    if (desktopNative && channel === 'lan' && next !== 'lan') {
      void setLanServerEnabled(false).catch(() => {});
    }
    setChannel(next);
    updateSyncCoordinator({ singleFileConflict: null, pageConflicts: null, status: '' });
    saveActiveSyncChannel(next);
    refreshAutoSyncConfig({ resetChannelState: true });
  };

  const updateAutoSync = (patch: Partial<AutoSyncConfig>) => {
    const next = saveAutoSyncConfig(patch);
    setAutoSync(next);
    refreshAutoSyncConfig();
  };

  const bindOneDriveLocalDir = async (rawDir: string) => {
    const trimmed = rawDir.trim();
    if (!trimmed) return;
    if (desktopNative) {
      const info = await validateLocalSyncDir(trimmed);
      const target = info.normalizedPath;
      const saved = saveLocalFolderSyncConfig({ ...localFolder, rootDir: target });
      setLocalFolder(saved);
      setManualDirDraft('');
      emitSyncSettingsChanged();
      refreshAutoSyncConfig();
      const normTarget = target.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      const normVault = vaultDataDir.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      const overlapsVault = Boolean(
        normVault && (normVault === normTarget || normVault.startsWith(`${normTarget}\\`) || normTarget.startsWith(`${normVault}\\`)),
      );
      updateSyncCoordinator({
        status: info.hasManifest
          ? `已绑定 OneDrive 同步目录（发现 ${info.pageCount} 个云端同步页），本机数据库保持独立`
          : '已绑定 OneDrive 同步目录，后台将自动增量同步分片',
      });
      notify(
        overlapsVault
          ? '已绑定同步目录。注意：检测到本机数据库与同步目录重叠，请到「存储与备份」将本机库迁出网盘以避免 .db-shm 占用。'
          : '已绑定 OneDrive 同步目录（本机数据库保持在非网盘目录，同盘附件自动硬链接省空间）',
      );
      void runActiveCloudSync({ channel: 'localfolder', mode: 'incremental', background: true });
    } else {
      const saved = saveLocalFolderSyncConfig({ ...localFolder, rootDir: trimmed });
      setLocalFolder(saved);
      setManualDirDraft('');
      emitSyncSettingsChanged();
      refreshAutoSyncConfig();
      notify('目录路径已保存');
    }
  };

  const finalizeOAuth = async (provider: 'onedrive', rawInput: string) => {
    const started = await runExclusiveSync(provider, '正在完成 OAuth 授权…', async () => {
      try {
        const next = await completeOneDriveAuth(oneDrive, rawInput);
        setOneDrive(next);
        emitSyncSettingsChanged();
        refreshAutoSyncConfig();
        updateSyncCoordinator({ status: `OneDrive 已授权连接${next.accountEmail ? `（${next.accountEmail}）` : ''}` });
        notify('OneDrive 授权成功');
        setAwaitingAuthCode(null);
        setAuthCallbackInput('');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateSyncCoordinator({ status: `授权失败：${msg}` });
        notify(`授权失败：${msg}`);
      }
    });
    if (!started) notify('已有云同步操作正在进行中，请稍候');
  };

  useEffect(() => {
    const bootCallback = consumeBootOAuthCallback('onedrive');
    if (bootCallback?.code && bootCallback.provider === 'onedrive') {
      switchChannel('onedrive');
      void finalizeOAuth(
        'onedrive',
        `?code=${encodeURIComponent(bootCallback.code)}${bootCallback.state ? `&state=${encodeURIComponent(bootCallback.state)}` : ''}`,
      );
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        type?: string;
        provider?: 'onedrive' | 'onenote';
        code?: string;
        state?: string;
        error?: string;
        errorDescription?: string;
      };
      if (data?.type !== 'mynote-oauth-callback' || data.provider !== 'onedrive') return;
      if (data.error) {
        updateSyncCoordinator({ status: `授权取消或失败：${data.errorDescription || data.error}` });
        return;
      }
      if (data.code) {
        void finalizeOAuth(
          data.provider,
          `?code=${encodeURIComponent(data.code)}${data.state ? `&state=${encodeURIComponent(data.state)}` : ''}`,
        );
      }
    };
    const checkNativeCallback = async () => {
      const callbackUrl = await consumeNativeOAuthCallbackUrl();
      if (!callbackUrl) return;
      const pending = loadPendingPkceSession();
      if (pending?.provider === 'onenote') return;
      const provider = pending?.provider ?? 'onedrive';
      switchChannel(provider);
      void finalizeOAuth(provider, callbackUrl);
    };
    void checkNativeCallback();
    let disposed = false;
    let unlistenLoopback: (() => void) | null = null;
    if (isTauriRuntime()) {
      void listenDesktopOAuthLoopback((payload) => {
        if (disposed) return;
        const pending = loadPendingPkceSession();
        if (pending?.provider !== 'onedrive') return;
        switchChannel('onedrive');
        void finalizeOAuth('onedrive', payload.callbackUrl);
      }).then((fn) => {
        if (disposed) fn();
        else unlistenLoopback = fn;
      });
    }
    const onNativeOAuth = () => { void checkNativeCallback(); };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkNativeCallback();
    };
    window.addEventListener('xingyuenote-oauth-callback', onNativeOAuth);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('message', onMessage);
    return () => {
      disposed = true;
      unlistenLoopback?.();
      void cancelDesktopOAuthLoopback();
      window.removeEventListener('xingyuenote-oauth-callback', onNativeOAuth);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('message', onMessage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applySyncResult = (result: CloudSyncRunResult) => {
    if (result.status === 'success' && result.config) {
      if (result.channel === 'onedrive') setOneDrive(result.config as OneDriveConfig);
      else if (result.channel === 'localfolder') setLocalFolder(result.config as LocalFolderSyncConfig);
      else if (result.channel === 'lan') setLanConfig(result.config as LanSyncConfig);
      else setWebdav(result.config as WebDavConfig);
    }
    // Conflicts are shown in the dedicated resolution panel; the other
    // outcomes keep their existing toast messages in the settings page.
    if (result.status !== 'conflict') notify(result.message);
  };

  const runIncrementalSync = async (
    targetChannel: SyncChannel,
    resolutions?: Record<string, PageConflictResolution>,
    entityResolutions?: Record<string, EntityConflictResolution>,
  ) => {
    const result = await runActiveCloudSync({
      channel: targetChannel,
      mode: 'incremental',
      webdav,
      oneDrive,
      localFolder,
      lan: lanConfig,
      resolutions,
      entityResolutions,
    });
    applySyncResult(result);
  };

  const runCurrentChannelSync = async () => {
    const result = await runActiveCloudSync({
      mode: 'auto',
      webdav,
      oneDrive,
      localFolder,
      lan: lanConfig,
    });
    applySyncResult(result);
  };

  const launchOAuthFlow = async (provider: 'onedrive') => {
    const started = await runExclusiveSync(provider, '正在准备授权页面…', async () => {
      updateSyncCoordinator({ status: '' });
      try {
        const authUrl = await startOneDriveAuth(oneDrive);
        if (isCapacitorRuntime()) {
          setAwaitingAuthCode(null);
          await openExternalUrl(authUrl);
          updateSyncCoordinator({ status: '已打开系统浏览器登录页，同意授权后将自动返回星月笔记完成连接。' });
        } else if (isTauriRuntime()) {
          const pending = loadPendingPkceSession();
          let listening = false;
          if (pending) {
            const lb = await startDesktopOAuthLoopback(pending.redirectUri, pending.state);
            listening = lb.listening;
          }
          setAwaitingAuthCode(provider);
          await openExternalUrl(authUrl);
          updateSyncCoordinator({
            status: listening
              ? '已在系统浏览器打开授权页，同意授权后将自动返回星月笔记完成连接（如未自动返回，也可将跳转链接粘贴到下方手动完成）。'
              : '已在系统浏览器打开授权页，登录完成后请把地址栏跳转链接或 code 粘贴到下方输入框。',
          });
        } else if (isNativeShell()) {
          setAwaitingAuthCode(provider);
          await openExternalUrl(authUrl);
          updateSyncCoordinator({ status: '已在系统浏览器打开授权页，登录完成后请把地址栏跳转链接或 code 粘贴到下方输入框。' });
        } else {
          setAwaitingAuthCode(provider);
          const popup = window.open(authUrl, 'mynote_oauth', 'width=540,height=680');
          if (!popup) {
            await openExternalUrl(authUrl);
          }
          updateSyncCoordinator({ status: '请在打开的登录窗口完成授权（若未自动回传，可将跳转地址粘贴到下方手动完成）。' });
        }
      } catch (error) {
        const msg = (error as Error).message;
        updateSyncCoordinator({ status: `无法启动授权：${msg}` });
        notify(`无法启动授权：${msg}`);
      }
    });
    if (!started) notify('已有云同步操作正在进行中，请稍候');
  };

  const activeLastSyncAt = channel === 'onedrive'
    ? oneDrive.lastSyncAt
    : channel === 'localfolder'
      ? localFolder.lastSyncAt
      : channel === 'lan'
        ? lanConfig.lastSyncAt
        : webdav.lastSyncAt;

  const activeChannelConfigured = isSyncChannelConfigured(channel, { webdav, oneDrive, localFolder, lan: lanConfig });
  const isDesktopLanChannel = desktopNative && channel === 'lan';
  const desktopLanRunning = Boolean(lanServer?.running);
  const desktopLanPairedCount = lanServer?.pairedDevices?.length ?? 0;
  const activeChannelReady = isDesktopLanChannel
    ? (desktopLanRunning && desktopLanPairedCount > 0)
    : activeChannelConfigured;

  const hasPausedLocalFolder = Boolean(localFolder.rootDir.trim());
  const hasPausedOneDrive = Boolean(oneDrive.accessToken || oneDrive.refreshToken);
  const hasPausedWebDav = Boolean(webdav.endpoint.trim() && (webdav.username || webdav.password));
  const hasPausedLanClient = !desktopNative && isLanSyncConfigured(lanConfig);
  const hasAnyPausedBinding = hasPausedLocalFolder || hasPausedOneDrive || hasPausedWebDav || hasPausedLanClient;

  const autoSyncPhaseLabel = (() => {
    if (!syncEnabled) return '仅本机使用';
    if (isDesktopLanChannel && !desktopLanRunning) return '局域网服务未开启（请在下方手动开启）';
    if (isDesktopLanChannel && desktopLanPairedCount === 0) return '局域网服务已开启 · 请先在下方添加配对设备';
    if (!activeChannelConfigured) return '请先在下方完成配置';
    if (syncBusy || autoSyncState.phase === 'syncing') return syncPhase || '正在同步…';
    if (autoSyncState.phase === 'conflict') return '检测到多端冲突，后台同步已暂停';
    if (autoSyncState.phase === 'backoff') {
      const reason = autoSyncState.lastError?.trim();
      return reason
        ? `同步重试中（第 ${autoSyncState.retryCount} 次）：${reason}`
        : `网络波动，自动退避重试（第 ${autoSyncState.retryCount} 次）`;
    }
    if (autoSyncState.phase === 'pending') return `待同步 ${autoSyncState.dirtyCount} 项变更（停笔后自动推送）`;
    if (!autoSync.enabled) return '后台自动同步已暂停（仅手动）';
    return activeLastSyncAt
      ? `已同步 · ${new Date(activeLastSyncAt).toLocaleString('zh-CN')}`
      : '已就绪 · 编辑停笔后自动增量同步';
  })();

  return (
    <section className="setting-section">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
        <h3 style={{ margin: 0 }}>
          <FluentIcon icon={Cloud24Regular} size={15} /> 多端同步
        </h3>
        <div className="segmented">
          <button type="button" className={!syncEnabled ? 'is-on' : ''} onClick={() => toggleSyncEnabled(false)}>
            仅本机使用
          </button>
          <button type="button" className={syncEnabled ? 'is-on' : ''} onClick={() => toggleSyncEnabled(true)}>
            开启多端同步
          </button>
        </div>
      </div>

      {!syncEnabled ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 10 }}>
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 8,
              border: '1px solid var(--stroke)',
              background: 'var(--bg-subtle, transparent)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>当前为「仅本机使用」模式（所有多端同步已彻底停止）</div>
            <p className="setting-note" style={{ margin: 0 }}>
              应用不会再读写网盘同步目录或发起任何网络/局域网同步；删除网盘中的历史同步文件夹不会影响本机笔记与附件。你可以在{desktopNative ? '左侧' : ''}「存储与备份」中管理本机数据库目录。
            </p>
            {desktopNative && vaultDataDir && (
              <p className="setting-note" style={{ margin: 0 }}>
                当前本机笔记库目录：<code>{vaultDataDir}</code>
              </p>
            )}
            <p className="setting-note" style={{ margin: '2px 0 0' }}>
              需要手机与电脑互传笔记时，请点击右上角「开启多端同步」，可选择<b>局域网直连</b>（无需网盘）或云盘通道。
            </p>
          </div>

          {hasAnyPausedBinding && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                border: '1px solid var(--stroke)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                已暂停的同步配置（已保留，重新开启后可直接恢复）
              </div>
              {hasPausedLocalFolder && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ fontSize: 12.5, minWidth: 0, flex: '1 1 200px' }}>
                    <span style={{ fontWeight: 500 }}>OneDrive 本地目录：</span>
                    <code style={{ wordBreak: 'break-all' }}>{localFolder.rootDir}</code>
                  </div>
                  <button
                    type="button"
                    className="btn compact"
                    onClick={() => {
                      setLocalFolder(clearLocalFolderSyncConfig());
                      emitSyncSettingsChanged();
                      refreshAutoSyncConfig();
                      notify('已解除 OneDrive 本地目录绑定（网盘与本机文件均保留）');
                    }}
                  >
                    解除绑定
                  </button>
                </div>
              )}
              {hasPausedOneDrive && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ fontSize: 12.5 }}>
                    <span style={{ fontWeight: 500 }}>OneDrive 账号直连：</span>
                    <span>{oneDrive.accountEmail || 'Microsoft 账号'}</span>
                  </div>
                  <button
                    type="button"
                    className="btn compact"
                    onClick={() => {
                      setOneDrive(clearOneDriveCredentials());
                      emitSyncSettingsChanged();
                      refreshAutoSyncConfig();
                      notify('已退出 OneDrive 登录');
                    }}
                  >
                    退出登录
                  </button>
                </div>
              )}
              {hasPausedWebDav && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ fontSize: 12.5, minWidth: 0, flex: '1 1 200px' }}>
                    <span style={{ fontWeight: 500 }}>WebDAV：</span>
                    <code style={{ wordBreak: 'break-all' }}>{webdav.endpoint}</code>
                  </div>
                  <button
                    type="button"
                    className="btn compact"
                    onClick={() => {
                      setWebdav(clearWebDavCredentials());
                      emitSyncSettingsChanged();
                      refreshAutoSyncConfig();
                      notify('已清除保存的 WebDAV 凭据');
                    }}
                  >
                    清除凭据
                  </button>
                </div>
              )}
              {hasPausedLanClient && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ fontSize: 12.5 }}>
                    <span style={{ fontWeight: 500 }}>局域网配对电脑：</span>
                    <span>{lanConfig.hostName || '星月笔记 PC'}</span>
                  </div>
                  <button
                    type="button"
                    className="btn compact"
                    onClick={() => {
                      setLanConfig(clearLanSyncConfig());
                      emitSyncSettingsChanged();
                      refreshAutoSyncConfig();
                      notify('已解除与电脑的配对');
                    }}
                  >
                    解除配对
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <p className="setting-note">
            推荐使用「按页与资源哈希分片增量同步」：默认后台自动防抖同步（停笔 {Math.round(autoSync.idleDebounceMs / 1000)} 秒静默合并推送），多端修改不同页面自动无冲突合并。
          </p>

          <div
            style={{
              marginBottom: 12,
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid var(--stroke)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <span style={{ fontSize: 12.5, color: autoSyncState.phase === 'conflict' ? '#c42b1c' : 'var(--text-secondary)' }}>
              ● {autoSyncPhaseLabel}
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(channel === 'onedrive' || (channel === 'webdav' && (webdav.syncMode ?? 'incremental') !== 'singlefile')) && (
                <button
                  type="button"
                  className="btn compact ghost"
                  disabled={syncBusy || !activeChannelConfigured}
                  title="仅清理云端已无任何活跃页面引用、且上传超过 7 天的旧附件"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: '清理云端未使用附件',
                      message: '将扫描云端最新清单，仅删除已无任何活跃页面引用且上传超过 7 天的云端旧附件（7 天内上传的附件会保留以保护尚未同步的其他设备）。建议先同步一次再清理。确定继续吗？',
                      confirmLabel: '开始清理',
                      danger: true,
                    });
                    if (!ok) return;
                    const res = await cleanupActiveCloudOrphanAssets({
                      channel,
                      webdav,
                      oneDrive,
                    });
                    notify(res.message);
                  }}
                >
                  <FluentIcon icon={Delete24Regular} size={13} /> 清理云端附件
                </button>
              )}
              <button
                type="button"
                className="btn compact"
                disabled={syncBusy || !activeChannelReady || (channel === 'localfolder' && !desktopNative)}
                onClick={() => {
                  if (channel === 'webdav') void runCurrentChannelSync();
                  else void runIncrementalSync(channel);
                }}
                title="通常后台会自动同步，仅在急需立刻拉取或推送时使用"
              >
                <FluentIcon icon={ArrowSync24Regular} size={13} /> 立即同步
              </button>
            </div>
          </div>

          <div className="setting-row" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <span>同步通道（单选）</span>
            <div className="segmented">
              {!hideLan && (
                <button type="button" className={channel === 'lan' ? 'is-on' : ''} onClick={() => switchChannel('lan')}>
                  局域网直连
                </button>
              )}
              {desktopNative && (
                <button type="button" className={channel === 'localfolder' ? 'is-on' : ''} onClick={() => switchChannel('localfolder')}>
                  OneDrive 本地目录
                </button>
              )}
              <button type="button" className={channel === 'onedrive' ? 'is-on' : ''} onClick={() => switchChannel('onedrive')}>
                OneDrive 账号直连
              </button>
              <button type="button" className={channel === 'webdav' ? 'is-on' : ''} onClick={() => switchChannel('webdav')}>
                坚果云 / WebDAV
              </button>
            </div>
          </div>

          {!hideLan && channel === 'lan' && (
            <LanSyncPanel
              syncBusy={syncBusy}
              onConfigChange={(cfg) => {
                setLanConfig(cfg);
                emitSyncSettingsChanged();
              }}
            />
          )}

      {channel === 'webdav' && (
        <>
          <div className="setting-row" style={{ marginBottom: 8 }}>
            <span>服务预设</span>
            <div className="segmented">
              {(
                [
                  ['jianguoyun', '坚果云'],
                  ['alist', 'Alist / Nextcloud'],
                  ['webdav', '自定义 WebDAV'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={(webdav.provider ?? 'webdav') === key ? 'is-on' : ''}
                  onClick={() => {
                    setWebdav((c) => ({
                      ...c,
                      provider: key as WebDavProvider,
                      endpoint: key === 'jianguoyun' ? JIANGUOYUN_WEBDAV_ENDPOINT : c.endpoint,
                      remotePath: key === 'jianguoyun' && (!c.remotePath || c.remotePath === '/mynote/mynote-sync.json')
                        ? '/xingyuenote/v2'
                        : c.remotePath,
                    }));
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {(webdav.provider ?? 'webdav') === 'jianguoyun' && (
            <p className="setting-note" style={{ marginBottom: 8 }}>
              坚果云填写提示：请登录坚果云网页版 →「账户信息」→「安全选项」→「第三方应用管理」添加应用，填入账号邮箱与生成的<b>应用专用密码</b>（勿用登录密码）。
            </p>
          )}
          <div className="setting-row" style={{ marginBottom: 8 }}>
            <span>同步模式</span>
            <div className="segmented">
              <button
                type="button"
                className={(webdav.syncMode ?? 'incremental') === 'incremental' ? 'is-on' : ''}
                onClick={() => setWebdav((c) => ({ ...c, syncMode: 'incremental' }))}
              >
                分片增量（推荐）
              </button>
              <button
                type="button"
                className={webdav.syncMode === 'singlefile' ? 'is-on' : ''}
                onClick={() => setWebdav((c) => ({ ...c, syncMode: 'singlefile' }))}
              >
                单文件覆盖
              </button>
            </div>
          </div>
          <div className="webdav-grid">
            <label className="webdav-field">
              <span>WebDAV 地址</span>
              <input
                value={webdav.endpoint}
                placeholder={webdav.provider === 'jianguoyun' ? JIANGUOYUN_WEBDAV_ENDPOINT : 'https://dav.example.com/dav'}
                onChange={(e) => setWebdav((c) => ({ ...c, endpoint: e.target.value }))}
              />
            </label>
            <label className="webdav-field">
              <span>{(webdav.syncMode ?? 'incremental') === 'incremental' ? '远端同步目录' : '远端同步文件'}</span>
              <input
                value={webdav.remotePath}
                placeholder={(webdav.syncMode ?? 'incremental') === 'incremental' ? '/xingyuenote/v2' : '/xingyuenote/sync.json'}
                onChange={(e) => setWebdav((c) => ({ ...c, remotePath: e.target.value }))}
              />
            </label>
            <label className="webdav-field">
              <span>用户名</span>
              <input
                value={webdav.username}
                placeholder="账号或邮箱"
                onChange={(e) => setWebdav((c) => ({ ...c, username: e.target.value }))}
              />
            </label>
            <label className="webdav-field">
              <span>应用密码 / Token</span>
              <input
                type="password"
                value={webdav.password}
                placeholder="建议使用应用专用密码"
                onChange={(e) => setWebdav((c) => ({ ...c, password: e.target.value }))}
              />
            </label>
          </div>
          <div className="button-row" style={{ marginTop: 8, gap: 12 }}>
            <label className="setting-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
              <input
                type="checkbox"
                checked={Boolean(webdav.rememberCredentials)}
                onChange={(e) => setWebdav((c) => ({ ...c, rememberCredentials: e.target.checked }))}
              />
              记住密码在本机（仅建议个人设备勾选）
            </label>
            {androidRelease && (
              <span className="setting-note" style={{ margin: 0 }}>
                Android 正式版仅支持 HTTPS 连接；局域网 HTTP 仅用于调试包。
              </span>
            )}
            {(webdav.username || webdav.password) && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setWebdav(clearWebDavCredentials());
                  emitSyncSettingsChanged();
                  refreshAutoSyncConfig();
                  notify('已彻底清除本机及会话保存的 WebDAV 凭据');
                }}
              >
                <FluentIcon icon={SignOut24Regular} size={13} /> 清除凭据
              </button>
            )}
          </div>
          <div className="button-row" style={{ marginTop: 10 }}>
            <button
              className="btn"
              disabled={syncBusy}
              onClick={() => {
                const saved = saveWebDavConfig(webdav);
                setWebdav(saved);
                emitSyncSettingsChanged();
                refreshAutoSyncConfig();
                updateSyncCoordinator({ status: '同步配置已保存在本机' });
                notify('WebDAV 配置已保存');
              }}
            >
              保存配置
            </button>
            <button
              className="btn"
              disabled={syncBusy}
              onClick={() => {
                const saved = saveWebDavConfig(webdav);
                setWebdav(saved);
                emitSyncSettingsChanged();
                refreshAutoSyncConfig();
                void runExclusiveSync('webdav', '正在测试 WebDAV 连接…', async () => {
                  const res = await testWebDavConnection(saved);
                  updateSyncCoordinator({ status: res.message });
                  notify(res.message);
                });
              }}
            >
              测试连接
            </button>

            {webdav.syncMode === 'singlefile' && (
              <>
                <button
                  className="btn"
                  disabled={syncBusy}
                  onClick={async () => {
                    const saved = saveWebDavConfig(webdav);
                    setWebdav(saved);
                    emitSyncSettingsChanged();
                    refreshAutoSyncConfig();
                    await runExclusiveSync('webdav', '正在读取远端单文件信息…', async ({ setPhase }) => {
                      updateSyncCoordinator({ singleFileConflict: null, pageConflicts: null });
                      try {
                        await ensureAllBlocksLoaded();
                        const assets = await listAssets();
                        const remote = await pullFromWebDav(saved, assets);
                        const preview = remote.exists
                          ? `通道：WebDAV（${saved.endpoint}${saved.remotePath}）\n远端现有：${remote.prepared.snapshot.pages.length} 页、${remote.prepared.snapshot.blocks.length} 个块（指纹 ${remote.hash.slice(0, 8)}）`
                          : `通道：WebDAV（${saved.endpoint}${saved.remotePath}）\n远端暂无单文件备份`;
                        const confirmed = await confirmDialog({
                          title: '确认全量覆盖云端',
                          message: `${preview}\n\n覆盖后将用当前本地完整备份替换云端单文件。确定继续吗？`,
                          confirmLabel: '确定覆盖云端',
                          danger: true,
                        });
                        if (!confirmed) return;
                        setPhase('正在上传单文件备份…');
                        const st = useStore.getState();
                        const json = await exportJSON();
                        const businessHash = await computeBusinessSnapshotHash({
                          notebooks: st.notebooks,
                          sections: st.sections,
                          pages: st.pages,
                          blocks: st.blocks,
                        }, assets);
                        const nextCfg = await pushToWebDav(saved, json, {
                          expectedEtag: remote.exists ? (remote.etag ?? undefined) : null,
                          businessHash,
                        });
                        setWebdav(nextCfg);
                        updateSyncCoordinator({ status: '已上传单文件全量快照到云端' });
                        notify('已上传到 WebDAV');
                      } catch (error) {
                        const msg = (error as Error).message;
                        updateSyncCoordinator({ status: `上传失败：${msg}` });
                        notify(`上传失败：${msg}`);
                      }
                    });
                  }}
                >
                  <FluentIcon icon={ArrowUpload24Regular} size={14} /> 全量覆盖云端
                </button>
                <button
                  className="btn"
                  disabled={syncBusy}
                  onClick={async () => {
                    const saved = saveWebDavConfig(webdav);
                    setWebdav(saved);
                    emitSyncSettingsChanged();
                    refreshAutoSyncConfig();
                    await runExclusiveSync('webdav', '正在拉取远端单文件备份…', async () => {
                      updateSyncCoordinator({ singleFileConflict: null, pageConflicts: null });
                      try {
                        const remote = await pullFromWebDav(saved, await listAssets());
                        if (!remote.exists) {
                          updateSyncCoordinator({ status: '云端尚无单文件备份' });
                          notify('云端尚无单文件备份');
                        } else if (await confirmDialog({ title: '从云端覆盖本地', message: '确定从云端拉取并替换当前笔记吗？系统会在本地自动先保存替换前归档。', confirmLabel: '确定拉取' })) {
                          await importJSON(remote.raw, remote.prepared);
                          const nextCfg = saveWebDavConfig({ ...saved, lastSyncAt: Date.now(), lastSyncHash: remote.hash });
                          setWebdav(nextCfg);
                          updateSyncCoordinator({ status: '已从云端恢复' });
                        }
                      } catch (error) {
                        const msg = (error as Error).message;
                        updateSyncCoordinator({ status: `拉取失败：${msg}` });
                        notify(`拉取失败：${msg}`);
                      }
                    });
                  }}
                >
                  <FluentIcon icon={ArrowDownload24Regular} size={14} /> 拉取全量备份
                </button>
              </>
            )}
          </div>
        </>
      )}

      {channel === 'onedrive' && (
        <>
          <p className="setting-note" style={{ marginBottom: 8 }}>
            使用你的免费个人或工作 OneDrive 应用专属目录（<code>应用 / XingYueNote</code>）通过 HTTPS 直连增量同步，不读写网盘其他文件。
            {desktopNative && '（若电脑已安装 OneDrive 客户端，推荐使用「OneDrive 本地目录」；无客户端或手机端使用此直连通道，两者目录完全互通。）'}
            {oneDrive.accessToken ? ` 当前已连接：${oneDrive.accountEmail || 'Microsoft 账号'}` : ' 当前未登录。'}
          </p>
          <div className="button-row" style={{ marginTop: 4 }}>
            <button
              className={oneDrive.accessToken || oneDrive.refreshToken ? 'btn' : 'btn primary'}
              disabled={syncBusy}
              onClick={() => { void launchOAuthFlow('onedrive'); }}
            >
              <FluentIcon icon={Open24Regular} size={14} /> {oneDrive.accessToken || oneDrive.refreshToken ? '重新授权登录' : '登录 Microsoft 账号 (OneDrive)'}
            </button>

            {(oneDrive.accessToken || oneDrive.refreshToken) && (
              <button
                className="btn ghost"
                disabled={syncBusy}
                onClick={() => {
                  setOneDrive(clearOneDriveCredentials());
                  emitSyncSettingsChanged();
                  refreshAutoSyncConfig();
                  updateSyncCoordinator({ status: '已彻底清除 OneDrive 登录令牌' });
                }}
              >
                <FluentIcon icon={SignOut24Regular} size={14} /> 退出登录
              </button>
            )}
          </div>
          <div className="button-row" style={{ marginTop: 8 }}>
            <label className="setting-note" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
              <input
                type="checkbox"
                checked={Boolean(oneDrive.rememberTokens)}
                onChange={(e) => {
                  const updated = saveOneDriveConfig({ ...oneDrive, rememberTokens: e.target.checked });
                  setOneDrive(updated);
                }}
              />
              在本机记住登录状态（仅建议在个人可信设备勾选；勾选后重启免重登，退出登录可随时清除）
            </label>
          </div>
        </>
      )}

      {channel === 'localfolder' && (
        <>
          <p className="setting-note" style={{ marginBottom: 8 }}>
            借助电脑自带的 OneDrive 客户端搬运笔记分片，无需在应用内登录微软账号。本机 SQLite 数据库仍保存在非网盘本地目录（彻底避免 <code>.db-shm</code> 占用冲突），该目录仅存放分片 JSON 与附件（同盘附件自动采用硬链接，不占双份空间；删除此目录不影响本机数据），手机端登录「OneDrive 账号直连」即可完全互通。
          </p>
          {!desktopNative && (
            <p className="setting-note" style={{ marginBottom: 8, color: '#c42b1c' }}>
              当前非 PC 桌面客户端环境。手机端或浏览器请切换到「OneDrive 账号直连」以同步同一云端目录。
            </p>
          )}
          {localFolder.rootDir.trim() ? (
            <>
              <div className="settings-vault-path" style={{ marginBottom: 10 }}>{localFolder.rootDir}</div>
              <div className="button-row" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  disabled={syncBusy || !desktopNative}
                  onClick={async () => {
                    try {
                      const picked = await pickLocalSyncDirectory(localFolder.rootDir);
                      if (!picked) return;
                      await bindOneDriveLocalDir(picked);
                    } catch (err) {
                      notify(err instanceof Error ? err.message : '选择目录失败');
                    }
                  }}
                >
                  更改目录
                </button>
                {desktopNative && (
                  <button
                    type="button"
                    className="btn"
                    disabled={syncBusy}
                    onClick={() => {
                      void openLocalSyncDir(localFolder.rootDir).catch((err) => {
                        notify(err instanceof Error ? err.message : '打开目录失败');
                      });
                    }}
                  >
                    <FluentIcon icon={Open24Regular} size={14} /> 打开目录
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost"
                  disabled={syncBusy}
                  onClick={() => {
                    setLocalFolder(clearLocalFolderSyncConfig());
                    emitSyncSettingsChanged();
                    refreshAutoSyncConfig();
                    updateSyncCoordinator({ status: '已解除 OneDrive 本地目录绑定（网盘与本机文件均保留）' });
                  }}
                >
                  解除绑定
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="button-row" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={syncBusy || !desktopNative}
                  onClick={async () => {
                    try {
                      const res = await detectOneDriveSyncDir(oneDrive.remoteFolder || 'vault');
                      if (!res.suggestedSyncDir) {
                        notify('未自动检测到本机 OneDrive 目录，请点击「手动选择目录」');
                        return;
                      }
                      await bindOneDriveLocalDir(res.suggestedSyncDir);
                    } catch (err) {
                      notify(err instanceof Error ? err.message : '定位 OneDrive 目录失败');
                    }
                  }}
                >
                  一键定位 OneDrive 目录
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={syncBusy || !desktopNative}
                  onClick={async () => {
                    try {
                      const picked = await pickLocalSyncDirectory(undefined);
                      if (!picked) return;
                      await bindOneDriveLocalDir(picked);
                    } catch (err) {
                      notify(err instanceof Error ? err.message : '选择目录失败');
                    }
                  }}
                >
                  手动选择目录
                </button>
              </div>
              <details className="setting-note" style={{ marginTop: 10 }}>
                <summary style={{ cursor: 'pointer', userSelect: 'none' }}>手动输入目录路径</summary>
                <div className="button-row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
                  <input
                    className="input"
                    style={{ flex: '1 1 260px', height: 30 }}
                    value={manualDirDraft}
                    placeholder="例如：C:\Users\你的用户名\OneDrive\应用\XingYueNote\vault"
                    onChange={(e) => setManualDirDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={syncBusy || !manualDirDraft.trim() || !desktopNative}
                    onClick={async () => {
                      try {
                        await bindOneDriveLocalDir(manualDirDraft);
                      } catch (err) {
                        notify(err instanceof Error ? err.message : '目录校验失败');
                      }
                    }}
                  >
                    确认绑定
                  </button>
                </div>
              </details>
            </>
          )}
        </>
      )}

      <details
        style={{
          marginTop: 12,
          padding: '8px 12px',
          borderRadius: 8,
          border: '1px solid var(--stroke)',
        }}
      >
        <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
          高级同步策略（默认已自动优化）
        </summary>
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={autoSync.enabled}
              onChange={(e) => updateAutoSync({ enabled: e.target.checked })}
            />
            <span>启用后台自动同步（推荐保持开启，关闭后仅在点击「立即同步」时触发）</span>
          </label>
          {autoSync.enabled && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span>停笔防抖</span>
                <AppSelect
                  aria-label="停笔防抖"
                  value={autoSync.idleDebounceMs}
                  onChange={(e) => updateAutoSync({ idleDebounceMs: Number(e.target.value) })}
                >
                  <option value={5000}>5 秒</option>
                  <option value={8000}>8 秒（推荐）</option>
                  <option value={12000}>12 秒</option>
                  <option value={30000}>30 秒</option>
                </AppSelect>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoSync.syncOnBlur}
                  onChange={(e) => updateAutoSync({ syncOnBlur: e.target.checked })}
                />
                <span>切页或切出窗口时立即同步</span>
              </label>
              <span className="setting-note" style={{ margin: 0 }}>
                连续写作最长 {Math.round(autoSync.maxWaitMs / 1000)} 秒兜底同步一次，遇冲突自动暂停。
              </span>
            </div>
          )}
          {!androidRelease && channel === 'webdav' && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(webdav.allowInsecureHttp)}
                onChange={(e) => setWebdav((c) => ({ ...c, allowInsecureHttp: e.target.checked }))}
              />
              <span>允许非本地 HTTP（仅限内网调试）</span>
            </label>
          )}
        </div>
      </details>
        </>
      )}

      {syncBusy && (
        <div className="button-row" style={{ marginTop: 10, alignItems: 'center', gap: 10 }} role="status">
          <span className="setting-note" style={{ margin: 0 }}>
            {syncPhase || '正在同步…'}
          </span>
          <button
            type="button"
            className="btn compact"
            onClick={() => cancelActiveSync()}
          >
            <FluentIcon icon={DismissCircle24Regular} size={14} /> 取消同步
          </button>
        </div>
      )}

      {awaitingAuthCode && channel === 'onedrive' && (
        <div className="webdav-conflict" style={{ marginTop: 10 }}>
          <p>请将登录跳转后的完整地址（或其中的 <code>code</code> 参数）粘贴到下方完成授权：</p>
          <div className="button-row">
            <input
              className="input"
              style={{ flex: '1 1 240px', height: 30 }}
              placeholder="粘贴 http://localhost/?code=... 或 code 值"
              value={authCallbackInput}
              onChange={(e) => setAuthCallbackInput(e.target.value)}
            />
            <button
              className="btn primary"
              disabled={syncBusy || !authCallbackInput.trim()}
              onClick={() => { void finalizeOAuth(awaitingAuthCode, authCallbackInput); }}
            >
              确认授权
            </button>
          </div>
        </div>
      )}

      {(syncStatus || activeLastSyncAt) && (
        <p className="setting-note" style={{ marginTop: 8 }}>
          {syncStatus || `上次同步：${new Date(activeLastSyncAt!).toLocaleString('zh-CN')}`}
        </p>
      )}

      {pageConflicts && (pageConflicts.items.length > 0 || pageConflicts.entityItems.length > 0) && (
        <div className="webdav-conflict" role="alert">
          <p>
            检测到
            {pageConflicts.items.length > 0 ? ` ${pageConflicts.items.length} 个页面` : ''}
            {pageConflicts.items.length > 0 && pageConflicts.entityItems.length > 0 ? '和' : ''}
            {pageConflicts.entityItems.length > 0 ? ` ${pageConflicts.entityItems.length} 项结构元数据` : ''}
            在本地和云端均有独立修改，请逐项选择处理方式：
          </p>
          <div className="webdav-conflict-list">
            {pageConflicts.entityItems.map((ec) => {
              const picked = pageConflicts.entityResolutions[ec.entityId] ?? 'local';
              return (
                <div key={`ent-${ec.entityId}`} className="webdav-conflict-item">
                  <div className="webdav-conflict-meta">
                    <strong>{ec.kind === 'notebook' ? '笔记本' : '分节'}：{ec.name}</strong>
                    <span>
                      冲突字段：{formatConflictingFieldNames(ec.conflictingFields)}（本地「{ec.local.name}」 vs 云端「{ec.remote.name}」）
                    </span>
                  </div>
                  <div className="segmented">
                    {(
                      [
                        ['local', '保留本地'],
                        ['remote', '采用云端'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={picked === mode ? 'is-on' : ''}
                        onClick={() => setEntityConflictResolution(ec.entityId, mode)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            {pageConflicts.items.map((c) => {
              const picked = pageConflicts.resolutions[c.pageId] ?? 'both';
              return (
                <div key={c.pageId} className="webdav-conflict-item">
                  <div className="webdav-conflict-meta">
                    <strong>页面：{c.localPage.title || '未命名页面'}</strong>
                    <span>
                      本地 {c.localBlockCount} 块（{new Date(c.localPage.updatedAt).toLocaleString('zh-CN')}） · 云端 {c.remoteBlockCount} 块（{new Date(c.remotePage.updatedAt).toLocaleString('zh-CN')}）
                    </span>
                  </div>
                  <div className="segmented">
                    {(
                      [
                        ['both', '保留两端副本'],
                        ['local', '保留本地'],
                        ['remote', '采用云端'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={picked === mode ? 'is-on' : ''}
                        onClick={() => setPageConflictResolution(c.pageId, mode)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="button-row" style={{ marginTop: 10 }}>
            <button
              className="btn primary"
              disabled={syncBusy}
              onClick={() => {
                void runIncrementalSync(
                  pageConflicts.channel,
                  pageConflicts.resolutions,
                  pageConflicts.entityResolutions,
                );
              }}
            >
              确认应用冲突方案
            </button>
            <button className="btn ghost" onClick={() => updateSyncCoordinator({ pageConflicts: null })}>
              暂不处理
            </button>
          </div>
        </div>
      )}

      {syncConflict && (
        <div className="webdav-conflict" role="alert">
          <p>{syncConflict.message}</p>
          <div className="button-row">
            <button
              className="btn primary"
              disabled={syncBusy}
              onClick={async () => {
                await runExclusiveSync('webdav', '正在应用云端备份…', async () => {
                  try {
                    await importJSON(syncConflict.remoteRaw, syncConflict.prepared);
                    const nextCfg = saveWebDavConfig({
                      ...webdav,
                      lastSyncAt: Date.now(),
                      lastSyncHash: syncConflict.remoteHash,
                    });
                    setWebdav(nextCfg);
                    updateSyncCoordinator({
                      singleFileConflict: null,
                      status: '已采用云端版本覆盖本地（原本地已自动归档）',
                    });
                  } catch (error) {
                    const msg = (error as Error).message;
                    updateSyncCoordinator({ status: `恢复失败：${msg}` });
                    notify(`恢复失败：${msg}`);
                  }
                });
              }}
            >
              采用云端覆盖本地
            </button>
            <button
              className="btn"
              disabled={syncBusy}
              onClick={async () => {
                await runExclusiveSync('webdav', '正在上传覆盖云端…', async () => {
                  try {
                    await ensureAllBlocksLoaded();
                    const st = useStore.getState();
                    const assets = await listAssets();
                    const localJson = await exportJSON();
                    const businessHash = await computeBusinessSnapshotHash({
                      notebooks: st.notebooks,
                      sections: st.sections,
                      pages: st.pages,
                      blocks: st.blocks,
                    }, assets);
                    const nextCfg = await pushToWebDav(webdav, localJson, {
                      expectedEtag: syncConflict.remoteEtag,
                      businessHash,
                    });
                    setWebdav(nextCfg);
                    updateSyncCoordinator({
                      singleFileConflict: null,
                      status: '已保留本地并覆盖云端',
                    });
                    notify('已覆盖云端数据');
                  } catch (error) {
                    const msg = (error as Error).message;
                    updateSyncCoordinator({ status: `覆盖失败：${msg}` });
                    notify(`覆盖失败：${msg}`);
                  }
                });
              }}
            >
              保留本地覆盖云端
            </button>
            <button className="btn ghost" onClick={() => updateSyncCoordinator({ singleFileConflict: null })}>
              暂不处理
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
