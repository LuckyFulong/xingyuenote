import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { getAutoSyncState, subscribeAutoSync } from '../autoSyncScheduler';
import { runActiveCloudSync } from '../cloudSyncActions';
import { useStore } from '../store';
import { isSyncChannelConfigured, loadSyncChannelConfigs, readActiveSyncChannel, readSyncEnabled, SYNC_SETTINGS_CHANGED_EVENT } from '../syncChannels';
import { getSyncCoordinatorState, promoteActiveSyncToManual, subscribeSyncCoordinator, type SyncChannel } from '../syncCoordinator';

export interface MobileSyncButtonProps {
  disabled?: boolean;
  onOpenSettings: () => void;
}

/**
 * Minimalist 4-state sync button for the Android home header, aligned with the
 * desktop TitleBar sync button:
 * - Hidden when local-only (!syncEnabled)
 * - Synced: cloud (or LAN device pair) with embedded soft green checkmark
 * - Pending / silent background sync: quiet plain cloud outline (no distracting dot)
 * - Manual sync tap: green pulse ripple feedback until finished
 * - Issue (conflict / error merged): single red exclamation badge at bottom-right
 */
export function MobileSyncButton({ disabled = false, onOpenSettings }: MobileSyncButtonProps) {
  const coord = useSyncExternalStore(subscribeSyncCoordinator, getSyncCoordinatorState);
  const autoSyncState = useSyncExternalStore(subscribeAutoSync, getAutoSyncState);
  const [syncEnabled, setSyncEnabled] = useState<boolean>(readSyncEnabled);
  const [activeChannel, setActiveChannel] = useState<SyncChannel>(readActiveSyncChannel);
  const [configTick, setConfigTick] = useState(0);

  useEffect(() => {
    const refresh = () => {
      setSyncEnabled(readSyncEnabled());
      setActiveChannel(readActiveSyncChannel());
      setConfigTick((n) => n + 1);
    };
    window.addEventListener(SYNC_SETTINGS_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(SYNC_SETTINGS_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const openSyncSettings = useCallback(() => {
    try {
      sessionStorage.setItem('mynote.settings.pendingTab', 'sync');
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new CustomEvent('xingyuenote:open-settings-tab', { detail: 'sync' }));
    onOpenSettings();
  }, [onOpenSettings]);

  const handleQuickSync = useCallback(async () => {
    if (coord.busy || autoSyncState.phase === 'syncing') {
      promoteActiveSyncToManual();
      useStore.getState().notify(coord.phase || '正在同步，请稍候…');
      return;
    }
    const enabled = readSyncEnabled();
    const channel = readActiveSyncChannel();
    if (!enabled) {
      openSyncSettings();
      return;
    }
    if (!isSyncChannelConfigured(channel, loadSyncChannelConfigs())) {
      openSyncSettings();
      return;
    }
    const hasConflict = Boolean(coord.pageConflicts || coord.singleFileConflict || autoSyncState.phase === 'conflict');
    const hasBackoffError = autoSyncState.phase === 'backoff';
    if (hasConflict || hasBackoffError) {
      openSyncSettings();
      return;
    }

    const isPending = autoSyncState.dirtyCount > 0 || autoSyncState.phase === 'pending';
    if (autoSyncState.offline) {
      useStore.getState().notify(
        isPending
          ? '当前离线，修改已安全保存在本地，联网后将自动同步'
          : '当前离线，本地笔记已安全保存',
      );
      return;
    }

    const result = await runActiveCloudSync({
      channel,
      mode: 'auto',
      hasLocalDirty: isPending,
    });
    if (result.status === 'unconfigured') {
      useStore.getState().notify(result.message);
      openSyncSettings();
      return;
    }
    if (result.status === 'conflict') {
      useStore.getState().notify('检测到多端同步冲突，请在同步设置中处理');
      openSyncSettings();
      return;
    }
    if (result.status === 'error') {
      useStore.getState().notify(result.message);
      openSyncSettings();
      return;
    }
    if (result.status === 'success' && result.syncStatus === 'noop') {
      useStore.getState().notify('已完成同步，当前已是最新');
      return;
    }
    useStore.getState().notify(result.message);
  }, [
    coord.busy,
    coord.phase,
    coord.pageConflicts,
    coord.singleFileConflict,
    autoSyncState.phase,
    autoSyncState.dirtyCount,
    autoSyncState.offline,
    openSyncSettings,
  ]);

  if (disabled || !syncEnabled) return null;

  const channelReady = configTick >= 0 && isSyncChannelConfigured(activeChannel, loadSyncChannelConfigs());
  const hasConflict = Boolean(coord.pageConflicts || coord.singleFileConflict || autoSyncState.phase === 'conflict');
  const hasBackoffError = autoSyncState.phase === 'backoff';
  const isSyncing = coord.busy || autoSyncState.phase === 'syncing';
  const isManualSyncing = coord.busy && coord.manual;
  const hasIssue = !isSyncing && (hasConflict || hasBackoffError);
  const isPending = channelReady && !isSyncing && !hasIssue && (autoSyncState.dirtyCount > 0 || autoSyncState.phase === 'pending');
  const isSynced = channelReady && !isSyncing && !hasIssue && !isPending;
  const isLan = activeChannel === 'lan';

  const channelLabel = activeChannel === 'lan'
    ? '局域网直连'
    : activeChannel === 'onedrive'
      ? 'OneDrive'
      : activeChannel === 'localfolder'
        ? '本地目录'
        : 'WebDAV';
  const lastTimeLabel = autoSyncState.lastAutoSyncAt
    ? new Date(autoSyncState.lastAutoSyncAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '';
  const syncLabel = isSyncing
    ? (coord.phase || '正在同步…')
    : hasConflict
      ? '检测到多端冲突，点击查看并处理'
      : hasBackoffError
        ? `上次同步失败（${autoSyncState.lastError || '网络波动'}），点击查看原因`
        : !channelReady
          ? `${channelLabel} 尚未配置，点击前往同步设置`
          : autoSyncState.offline
            ? (isPending ? '离线 · 本地有未推送改动，联网后自动同步' : '离线 · 本地笔记已安全保存')
            : isPending
              ? `有 ${Math.max(1, autoSyncState.dirtyCount)} 项待同步，点击立即同步`
              : `已同步（${channelLabel}${lastTimeLabel ? ` · ${lastTimeLabel}` : ''}），点击检查更新`;

  const stateClass = isManualSyncing
    ? 'is-syncing'
    : hasIssue
      ? 'is-issue'
      : !channelReady
        ? 'is-unready'
        : isPending || isSyncing
          ? 'is-pending'
          : 'is-synced';

  const renderMainGlyph = () => {
    if (isLan) {
      return (
        <svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2.2" y="3.8" width="11" height="8.2" rx="1.5" />
          <path d="M1.4 14.2h9.2" />
          {isSynced && (
            <polyline points="5.5 8.1 7.0 9.6 9.8 6.6" stroke="#0e8a5f" strokeWidth="1.6" />
          )}
          <rect x="12.4" y="7.5" width="5.2" height="8.8" rx="1.2" fill="var(--f2-glass-btn, var(--mobile-bg, #ffffff))" />
          <line x1="14.4" y1="14.4" x2="15.5" y2="14.4" />
        </svg>
      );
    }
    return (
      <svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6.0 15.4h8.4a3.4 3.4 0 0 0 .55-6.76A4.9 4.9 0 0 0 5.3 7.3a3.35 3.35 0 0 0 .7 8.1z" />
        {isSynced && (
          <polyline points="7.5 11.4 9.3 13.1 12.8 9.4" stroke="#0e8a5f" strokeWidth="1.6" />
        )}
      </svg>
    );
  };

  return (
    <button
      type="button"
      className={`mobile-circle-btn mobile-sync-btn ${stateClass}`}
      aria-label={syncLabel}
      title={syncLabel}
      onClick={() => { void handleQuickSync(); }}
    >
      {renderMainGlyph()}
      {isManualSyncing && <span className="mobile-sync-dot is-syncing" aria-hidden="true" />}
      {hasIssue && (
        <span className="mobile-sync-dot is-error" aria-hidden="true">
          <svg width="7" height="7" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="5" y1="2.2" x2="5" y2="5.4" />
            <circle cx="5" cy="7.8" r="0.6" fill="currentColor" />
          </svg>
        </span>
      )}
    </button>
  );
}
