import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import {
  ArrowLeft24Regular,
  ArrowRight24Regular,
  CalendarLtr24Regular,
  CheckboxChecked24Regular,
  DarkTheme24Regular,
  Dismiss24Regular,
  FullScreenMaximize24Regular,
  FullScreenMinimize24Regular,
  Search24Regular,
  Settings24Regular,
  Sparkle24Regular,
  Square24Regular,
  SquareMultiple24Regular,
  Subtract24Regular,
  WeatherMoon24Regular,
  WeatherSunny24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { isTauriRuntime, listenTauriEvent, tauriInvoke } from '../../platform';
import { toggleFocusWritingMode, toggleNavigationLayout, useUiPreferences } from '../../features/settings/uiPreferences';
import { getSyncCoordinatorState, promoteActiveSyncToManual, subscribeSyncCoordinator, type SyncChannel } from '../../syncCoordinator';
import { flushAutoSyncBeforeClose, getAutoSyncState, subscribeAutoSync } from '../../autoSyncScheduler';
import { isSyncChannelConfigured, loadSyncChannelConfigs, readActiveSyncChannel, readSyncEnabled, SYNC_SETTINGS_CHANGED_EVENT } from '../../syncChannels';
import { runActiveCloudSync } from '../../cloudSyncActions';
import { getLanServerStatus, type LanSyncServerStatus } from '../../lanSync';
import { SidebarControlAnchor } from './SidebarControlAnchor';

const THEME_CYCLE = ['light', 'dark', 'system'] as const;
const THEME_LABELS = { light: '浅色', dark: '深色', system: '跟随系统' } as const;

export function TitleBar({
  docked,
  onToggleDock,
  isNarrow,
  mobileNavigationOpen,
  onToggleMobileNavigation,
  navigationToggleRef,
}: {
  onOpenTodos?: () => void;
  docked?: boolean;
  onToggleDock?: () => void;
  isNarrow?: boolean;
  mobileNavigationOpen?: boolean;
  onToggleMobileNavigation?: () => void;
  navigationToggleRef?: RefObject<HTMLButtonElement>;
}) {
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const toggleSearch = useStore((s) => s.toggleSearch);
  const setSearchQuery = useStore((s) => s.setSearchQuery);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const todosOpen = useStore((s) => s.todosOpen);
  const toggleTodos = useStore((s) => s.toggleTodos);
  const calendarOpen = useStore((s) => s.calendarOpen);
  const toggleCalendar = useStore((s) => s.toggleCalendar);
  const aiPanelOpen = useStore((s) => s.aiPanelOpen);
  const toggleAiPanel = useStore((s) => s.toggleAiPanel);
  const railOpen = useStore((s) => s.railOpen);
  const toggleRail = useStore((s) => s.toggleRail);
  const uiPrefs = useUiPreferences();
  const isSidebarLayout = uiPrefs.navigationLayout === 'sidebar';
  const navHistory = useStore((s) => s.navHistory);
  const navHistoryIndex = useStore((s) => s.navHistoryIndex);
  const navigateBack = useStore((s) => s.navigateBack);
  const navigateForward = useStore((s) => s.navigateForward);
  const canGoBack = navHistoryIndex > 0;
  const canGoForward = navHistoryIndex >= 0 && navHistoryIndex < navHistory.length - 1;
  const [searchDraft, setSearchDraft] = useState('');
  const [maximized, setMaximized] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const nativeWindow = isTauriRuntime();

  const coord = useSyncExternalStore(subscribeSyncCoordinator, getSyncCoordinatorState);
  const autoSyncState = useSyncExternalStore(subscribeAutoSync, getAutoSyncState);
  const [syncEnabled, setSyncEnabled] = useState<boolean>(readSyncEnabled);
  const [activeChannel, setActiveChannel] = useState<SyncChannel>(readActiveSyncChannel);
  const [configTick, setConfigTick] = useState(0);
  const [lanStatus, setLanStatus] = useState<LanSyncServerStatus | null>(null);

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

  useEffect(() => {
    if (!nativeWindow || !syncEnabled || activeChannel !== 'lan') {
      setLanStatus(null);
      return;
    }
    let alive = true;
    void getLanServerStatus()
      .then((s) => { if (alive) setLanStatus(s); })
      .catch(() => {});
    let unlisten: (() => void) | null = null;
    void listenTauriEvent<LanSyncServerStatus>('mynote-lan-sync-status', (payload) => {
      if (alive && payload) setLanStatus(payload);
    }).then((fn) => { unlisten = fn; });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [nativeWindow, syncEnabled, activeChannel]);

  const openSyncSettings = useCallback(() => {
    try { sessionStorage.setItem('mynote.settings.pendingTab', 'sync'); } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('xingyuenote:open-settings-tab', { detail: 'sync' }));
    toggleSettings(true);
  }, [toggleSettings]);

  const closingRef = useRef(false);
  const handleWindowClose = useCallback(async () => {
    if (docked && onToggleDock) {
      onToggleDock();
      return;
    }
    if (closingRef.current) return;
    closingRef.current = true;
    try {
      await flushAutoSyncBeforeClose(2_000);
    } catch {
      /* Never block window close on transient sync errors. */
    } finally {
      try {
        await tauriInvoke('window_close');
      } catch {
        /* Ignore native window close failures. */
      } finally {
        // Main window hides to system tray instead of unmounting, so always release the close guard.
        closingRef.current = false;
      }
    }
  }, [docked, onToggleDock]);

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
    const ready = nativeWindow && channel === 'lan'
      ? Boolean(lanStatus?.running && (lanStatus?.pairedDevices?.length ?? 0) > 0)
      : isSyncChannelConfigured(channel, loadSyncChannelConfigs());
    if (!ready) {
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
    nativeWindow,
    lanStatus,
    openSyncSettings,
  ]);

  useEffect(() => {
    const onShortcutSync = () => { void handleQuickSync(); };
    window.addEventListener('xingyuenote:sync-now', onShortcutSync);
    return () => window.removeEventListener('xingyuenote:sync-now', onShortcutSync);
  }, [handleQuickSync]);

  useEffect(() => {
    if (!nativeWindow) return;
    let cancelled = false;
    const syncMaximized = () => {
      void tauriInvoke<boolean>('window_is_maximized')
        .then((value) => { if (!cancelled) setMaximized(Boolean(value)); })
        .catch(() => {});
    };
    syncMaximized();
    window.addEventListener('resize', syncMaximized);
    return () => {
      cancelled = true;
      window.removeEventListener('resize', syncMaximized);
    };
  }, [nativeWindow]);

  const submitSearch = () => {
    if (searchDraft.trim()) {
      setSearchQuery(searchDraft);
    }
    toggleSearch(true, 'all');
    setSearchDraft('');
  };

  const cycleTheme = () => {
    const current = useStore.getState().theme;
    const idx = THEME_CYCLE.indexOf(current);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
    setTheme(next);
    useStore.getState().notify(`主题已切换为「${THEME_LABELS[next]}」`);
  };
  const nextTheme = THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length];
  const themeIcon = theme === 'system' ? DarkTheme24Regular : theme === 'dark' ? WeatherMoon24Regular : WeatherSunny24Regular;
  const themeTitle = `当前主题：${THEME_LABELS[theme]}（点击切换到${THEME_LABELS[nextTheme]}）`;

  const toggleMaximize = () => {
    void tauriInvoke<boolean>('window_toggle_maximize')
      .then((value) => setMaximized(Boolean(value)))
      .catch(() => {});
  };

  return (
    <header
      className="titlebar"
      data-tauri-drag-region
    >
      <div className="titlebar-left" data-tauri-drag-region>
        <div className="titlebar-brand" data-tauri-drag-region>
          <img
            className="brand-mark brand-mark-img"
            src="/app-icon.png"
            alt="星月笔记"
            data-tauri-drag-region
            draggable={false}
          />
          <div className="brand-text" data-tauri-drag-region>
            <span className="brand-name" data-tauri-drag-region>星月笔记</span>
          </div>
        </div>
        <SidebarControlAnchor
          isNarrow={isNarrow}
          mobileNavigationOpen={mobileNavigationOpen}
          onToggleMobileNavigation={onToggleMobileNavigation}
          toggleButtonRef={navigationToggleRef}
        />
        <span className="titlebar-left-sep is-hide-when-docked" aria-hidden="true" />
        <div className="titlebar-nav-history">
          <button
            type="button"
            className="icon-btn"
            title="后退到上一页 (Alt+←)"
            aria-label="后退到上一页"
            disabled={!canGoBack}
            onClick={navigateBack}
          >
            <FluentIcon icon={ArrowLeft24Regular} size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="前进到下一页 (Alt+→)"
            aria-label="前进到下一页"
            disabled={!canGoForward}
            onClick={navigateForward}
          >
            <FluentIcon icon={ArrowRight24Regular} size={15} />
          </button>
        </div>
      </div>

      <div
        className="titlebar-search"
        role="search"
        tabIndex={-1}
        onClick={() => searchInputRef.current?.focus()}
        title="搜索所有笔记"
      >
        <button
          type="button"
          className="titlebar-search-btn"
          title="打开搜索侧边栏"
          aria-label="打开搜索侧边栏"
          onClick={(event) => {
            event.stopPropagation();
            submitSearch();
          }}
        >
          <FluentIcon icon={Search24Regular} size={15} />
        </button>
        <input
          ref={searchInputRef}
          type="search"
          aria-label="搜索所有笔记"
          placeholder="搜索所有笔记"
          value={searchDraft}
          onChange={(event) => setSearchDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              submitSearch();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              setSearchDraft('');
              searchInputRef.current?.blur();
            }
          }}
        />
      </div>

      <div className="titlebar-actions">
        <div className="titlebar-utilities">
          {isSidebarLayout && (
            <>
              <button
                type="button"
                className={`icon-btn is-hide-when-docked ${todosOpen ? 'is-active' : ''}`}
                title="待办汇总"
                aria-label="待办汇总"
                aria-pressed={todosOpen}
                onClick={() => toggleTodos()}
              >
                <FluentIcon icon={CheckboxChecked24Regular} size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn is-hide-when-docked ${calendarOpen ? 'is-active' : ''}`}
                title="日历回顾"
                aria-label="日历回顾"
                aria-pressed={calendarOpen}
                onClick={() => toggleCalendar()}
              >
                <FluentIcon icon={CalendarLtr24Regular} size={16} />
              </button>
              <button
                type="button"
                className={`icon-btn is-hide-when-docked ${aiPanelOpen ? 'is-active' : ''}`}
                title="AI 助手"
                aria-label="AI 助手"
                aria-pressed={aiPanelOpen}
                onClick={() => toggleAiPanel()}
              >
                <FluentIcon icon={Sparkle24Regular} size={16} />
              </button>
              <span className="titlebar-util-divider is-hide-when-docked" aria-hidden="true" />
            </>
          )}
          {syncEnabled && (() => {
            const isLan = activeChannel === 'lan';
            const pairedCount = lanStatus?.pairedDevices?.length ?? 0;
            const channelReady = configTick >= 0 && (
              isLan && nativeWindow
                ? Boolean(lanStatus?.running && pairedCount > 0)
                : isSyncChannelConfigured(activeChannel, loadSyncChannelConfigs())
            );
            const hasConflict = Boolean(coord.pageConflicts || coord.singleFileConflict || autoSyncState.phase === 'conflict');
            const hasBackoffError = autoSyncState.phase === 'backoff';
            const isSyncing = coord.busy || autoSyncState.phase === 'syncing';
            const isManualSyncing = coord.busy && coord.manual;
            const hasIssue = !isSyncing && (hasConflict || hasBackoffError);
            const isPending = channelReady && !isSyncing && !hasIssue && (autoSyncState.dirtyCount > 0 || autoSyncState.phase === 'pending');
            const isSynced = channelReady && !isSyncing && !hasIssue && !isPending;
            const channelLabel = activeChannel === 'lan'
              ? '局域网直连'
              : activeChannel === 'onedrive'
                ? 'OneDrive'
                : activeChannel === 'localfolder'
                  ? 'OneDrive 本地目录'
                  : 'WebDAV';
            const lastTimeLabel = autoSyncState.lastAutoSyncAt
              ? new Date(autoSyncState.lastAutoSyncAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
              : '';
            const syncTitle = isSyncing
              ? (coord.phase || '正在同步…')
              : hasConflict
                ? '检测到多端冲突，点击查看并处理'
                : hasBackoffError
                  ? `上次同步失败（${autoSyncState.lastError || '网络波动'}），点击查看原因`
                  : !channelReady
                    ? (isLan && nativeWindow
                      ? (!lanStatus?.running
                        ? '局域网直连未开启，点击前往同步设置开启'
                        : '局域网服务已开启，尚未配对设备，点击前往扫码')
                      : `${channelLabel} 尚未配置，点击前往同步设置`)
                    : autoSyncState.offline
                      ? (isPending ? '离线 · 本地有未推送改动，联网后自动同步' : '离线 · 本地笔记已安全保存')
                      : isPending
                        ? `有 ${Math.max(1, autoSyncState.dirtyCount)} 项待同步（点击立即同步 · Ctrl+Shift+S）`
                        : isLan
                          ? `已同步（局域网直连${pairedCount > 0 ? ` · 已配对 ${pairedCount} 台` : ''}${lastTimeLabel ? ` · ${lastTimeLabel}` : ''}）`
                          : `已同步（${channelLabel}${lastTimeLabel ? ` · ${lastTimeLabel}` : ''}，点击检查更新）`;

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
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="2.2" y="3.8" width="11" height="8.2" rx="1.5" />
                    <path d="M1.4 14.2h9.2" />
                    {isSynced && (
                      <polyline points="5.5 8.1 7.0 9.6 9.8 6.6" stroke="#0e8a5f" strokeWidth="1.55" />
                    )}
                    <rect x="12.4" y="7.5" width="5.2" height="8.8" rx="1.2" fill="var(--bg-elevated, #ffffff)" />
                    <line x1="14.4" y1="14.4" x2="15.5" y2="14.4" />
                  </svg>
                );
              }
              return (
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6.0 15.4h8.4a3.4 3.4 0 0 0 .55-6.76A4.9 4.9 0 0 0 5.3 7.3a3.35 3.35 0 0 0 .7 8.1z" />
                  {isSynced && (
                    <polyline points="7.5 11.4 9.3 13.1 12.8 9.4" stroke="#0e8a5f" strokeWidth="1.55" />
                  )}
                </svg>
              );
            };

            return (
              <button
                type="button"
                className={`icon-btn titlebar-sync-btn ${stateClass}`}
                title={syncTitle}
                aria-label={syncTitle}
                onClick={() => { void handleQuickSync(); }}
              >
                {renderMainGlyph()}
                {isManualSyncing && <span className="titlebar-sync-dot is-syncing" aria-hidden="true" />}
                {hasIssue && (
                  <span className="titlebar-sync-dot is-error" aria-hidden="true">
                    <svg width="6" height="6" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <line x1="5" y1="2.2" x2="5" y2="5.4" />
                      <circle cx="5" cy="7.8" r="0.6" fill="currentColor" />
                    </svg>
                  </span>
                )}
              </button>
            );
          })()}
          <button
            type="button"
            className={`icon-btn is-hide-when-docked ${isSidebarLayout ? 'is-active' : ''}`}
            title={isSidebarLayout ? '切换为顶部两栏布局' : '切换为侧边三栏布局（笔记本树 + 页面栏 + 正文）'}
            aria-label={isSidebarLayout ? '切换为顶部两栏布局' : '切换为侧边三栏布局'}
            aria-pressed={isSidebarLayout}
            onClick={() => {
              const next = toggleNavigationLayout();
              if (next === 'sidebar' && !railOpen) toggleRail(true);
              useStore.getState().notify(next === 'sidebar' ? '已切换为侧边三栏布局' : '已切换为顶部两栏布局');
            }}
          >
            <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2" y="3" width="14" height="12" rx="2" />
              {isSidebarLayout ? (
                <>
                  <line x1="6.2" y1="3" x2="6.2" y2="15" />
                  <line x1="10.4" y1="3" x2="10.4" y2="15" />
                </>
              ) : (
                <>
                  <line x1="2" y1="6.6" x2="16" y2="6.6" />
                  <line x1="6.8" y1="6.6" x2="6.8" y2="15" />
                </>
              )}
            </svg>
          </button>
          <button
            className="icon-btn is-hide-when-docked"
            title={themeTitle}
            aria-label={themeTitle}
            onClick={cycleTheme}
          >
            <FluentIcon icon={themeIcon} size={17} />
          </button>
          <button
            className={`icon-btn is-hide-when-docked ${uiPrefs.focusWritingMode ? 'is-active' : ''}`}
            title={uiPrefs.focusWritingMode ? '退出沉浸写作模式 (Esc)' : '进入沉浸写作模式（收起工具栏与侧栏）'}
            aria-label={uiPrefs.focusWritingMode ? '退出沉浸写作模式' : '进入沉浸写作模式'}
            aria-pressed={uiPrefs.focusWritingMode}
            onClick={() => toggleFocusWritingMode()}
          >
            <FluentIcon icon={uiPrefs.focusWritingMode ? FullScreenMinimize24Regular : FullScreenMaximize24Regular} size={17} />
          </button>
          <button className="icon-btn" title="设置" aria-label="设置" onClick={() => toggleSettings(true)}>
            <FluentIcon icon={Settings24Regular} size={17} />
          </button>
        </div>
        {nativeWindow && (
          <div className="window-controls" role="group" aria-label="窗口控制">
            <button
              type="button"
              className="window-control-btn"
              title="最小化"
              aria-label="最小化"
              onClick={() => { void tauriInvoke('window_minimize').catch(() => {}); }}
            >
              <FluentIcon icon={Subtract24Regular} size={14} />
            </button>
            <button
              type="button"
              className="window-control-btn"
              title={maximized ? '还原' : '最大化'}
              aria-label={maximized ? '还原' : '最大化'}
              onClick={toggleMaximize}
            >
              <FluentIcon icon={maximized ? SquareMultiple24Regular : Square24Regular} size={13} />
            </button>
            <button
              type="button"
              className="window-control-btn is-close"
              title={docked ? '退出停靠模式' : '关闭'}
              aria-label={docked ? '退出停靠模式' : '关闭'}
              onClick={() => { void handleWindowClose(); }}
            >
              <FluentIcon icon={Dismiss24Regular} size={15} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
