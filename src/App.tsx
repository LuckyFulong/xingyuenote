import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType } from 'react';
import { useStore } from './store';
import { broadcastWrite, initSync } from './sync';
import { loadTrash, runAutoStorageMaintenance, setBlockPersistTransform, setCommitHandler, setConflictHandler, setHistoryErrorHandler } from './db';
import { setActiveAssetLockResolver } from './assets';
import { EncryptedSectionLockedError, encryptBlockAtRest, getSessionLockKey, isBlockEncrypted, isIdleLockSuspended, resolveLockTargetId } from './security';
import { initAutoSyncRuntime, notifyAutoSyncLocalWrite, notifyAutoSyncPageSwitch, refreshAutoSyncConfig } from './autoSyncScheduler';
import { initAutoOcrRuntime } from './features/ocr/autoOcrQueue';
import { isCloudSyncActive, readActiveSyncChannel, readSyncEnabled } from './syncChannels';
import { isLanSyncStagePath, loadLocalFolderSyncConfig, saveLocalFolderSyncConfig } from './localFolderSync';
import { getVaultInfo } from './attachmentVault';
import { runActiveCloudSync } from './cloudSyncActions';
import { loadLanSyncConfig, startLanRealtimeSubscription } from './lanSync';
import { consumeNativeOAuthCallbackUrl, consumeNativeSharePayload, isCapacitorRuntime, isTauriRuntime, openExternalUrl, resolveUiShellMode, syncNativeSafeAreaInsets, syncNativeSystemBars, tauriInvoke, type UiShellMode } from './platform';
import { externalHref, parseInternalLinkHref, resolveInternalLinkTarget, scrollToInternalAnchor } from './links';
import { loadPendingPkceSession } from './oauthPkce';
import { ErrorBoundary } from './shared/ui/ErrorBoundary';
import { FluentGradientDefs } from './shared/ui/FluentIcon';
import { AppUpdateBanner } from './shared/ui/AppUpdateBanner';
import { getUiPreferences } from './features/settings/uiPreferences';
import { ensureWebFontsForValue } from './harmonyFont';

const initialShellMode = resolveUiShellMode();
let preloadedDesktopComponent: ComponentType | null = null;
let preloadedMobileComponent: ComponentType | null = null;
let initialShellError: Error | null = null;

const loadDesktopModule = () =>
  import('./desktop/DesktopApp').then((mod) => {
    preloadedDesktopComponent = mod.default;
    initialShellError = null;
    return mod;
  });

const loadMobileModule = () =>
  import('./mobile/MobileApp').then((mod) => {
    preloadedMobileComponent = mod.default;
    initialShellError = null;
    return mod;
  });

const preloadDesktop = initialShellMode === 'desktop'
  ? loadDesktopModule().catch((err) => {
      initialShellError = err instanceof Error ? err : new Error(String(err));
      return null;
    })
  : null;
const preloadMobile = initialShellMode === 'mobile'
  ? loadMobileModule().catch((err) => {
      initialShellError = err instanceof Error ? err : new Error(String(err));
      return null;
    })
  : null;

const SPLASH_SLOGANS = [
  '以星月为墨，刻永恒之明。',
  '星有恒心，月映明辉。',
  '不落纸墨，只刻星河。',
  '把值得铭记的，交给时间与星辰。',
  '星月所至，皆为真迹。',
  '你披星戴月的每一程，星月都替你铭记。',
] as const;

function pickBootSlogan(): string {
  let idx = Math.floor(Math.random() * SPLASH_SLOGANS.length);
  try {
    const prev = Number(localStorage.getItem('mynote.lastSplashSlogan'));
    if (!Number.isNaN(prev) && SPLASH_SLOGANS.length > 1 && idx === prev) {
      idx = (idx + 1 + Math.floor(Math.random() * (SPLASH_SLOGANS.length - 1))) % SPLASH_SLOGANS.length;
    }
    localStorage.setItem('mynote.lastSplashSlogan', String(idx));
  } catch {
    /* ignore storage errors */
  }
  return SPLASH_SLOGANS[idx];
}

const INITIAL_BOOT_SLOGAN = pickBootSlogan();
const MIN_SPLASH_MS = 950;
const SPLASH_FADE_MS = 240;
const APP_BOOT_STARTED_AT = typeof performance !== 'undefined' ? performance.now() : Date.now();

function BootFallback({ overlay = false, fading = false }: { overlay?: boolean; fading?: boolean } = {}) {
  return (
    <div className={`boot-screen${overlay ? ' is-overlay' : ''}${fading ? ' is-fading' : ''}`}>
      <div className="boot-logo">
        <img
          className="boot-logo-img"
          src="./app-icon.png"
          alt="星月笔记"
          draggable={false}
        />
      </div>
      <div className="boot-title">星月笔记</div>
      <p className="boot-slogan">{INITIAL_BOOT_SLOGAN}</p>
    </div>
  );
}

function ShellLoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="boot-screen">
      <div className="boot-error" role="alert">
        <h2>界面模块加载失败</h2>
        <p>{message || '请检查网络连接或本地服务状态后重试。'}</p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 12 }}>
          <button type="button" className="btn primary" onClick={onRetry}>
            重试加载
          </button>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            刷新页面
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const ready = useStore((s) => s.ready);
  const currentPageId = useStore((s) => s.currentPageId);
  const blocks = useStore((s) => s.blocks);
  const init = useStore((s) => s.init);
  const bootError = useStore((s) => s.bootError);
  const enterDemoMode = useStore((s) => s.enterDemoMode);
  const [shellMode] = useState<UiShellMode>(() => initialShellMode);
  const [shellAttempt, setShellAttempt] = useState(0);
  const [shellError, setShellError] = useState<Error | null>(() => initialShellError);
  const isNativeDesktopSplash = isTauriRuntime();
  const [splashVisible, setSplashVisible] = useState(!isNativeDesktopSplash);
  const [splashFading, setSplashFading] = useState(false);
  const [desktopRevealed, setDesktopRevealed] = useState(!isNativeDesktopSplash);

  const LazyShell = useMemo(() => {
    if (shellMode === 'mobile') {
      return lazy(() => loadMobileModule());
    }
    return lazy(() => loadDesktopModule());
  }, [shellMode, shellAttempt]);

  const retryShell = useCallback(() => {
    setShellError(null);
    initialShellError = null;
    setShellAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (isCapacitorRuntime()) {
      void syncNativeSafeAreaInsets();
      syncNativeSystemBars(document.documentElement.dataset.theme === 'dark');
    }
    const waitShell = initialShellMode === 'mobile' ? preloadMobile : preloadDesktop;
    if (waitShell) {
      void waitShell
        .then((mod) => {
          if (!mod && initialShellError) setShellError(initialShellError);
        })
        .finally(() => {
          void init();
        });
    } else {
      void init();
    }
  }, [init]);

  useEffect(() => {
    if (!ready || !currentPageId) return;
    for (const b of blocks) {
      if (b.pageId !== currentPageId) continue;
      if (b.type === 'text' && b.html) {
        ensureWebFontsForValue(b.html);
      } else if (b.type === 'table' && b.table) {
        for (const row of b.table.rows) {
          for (const cell of row) ensureWebFontsForValue(cell);
        }
      }
    }
  }, [ready, currentPageId, blocks]);

  useEffect(() => {
    if (!ready) return;
    try {
      const postImportMsg = sessionStorage.getItem('xingyuenote.postImportToast');
      if (postImportMsg) {
        sessionStorage.removeItem('xingyuenote.postImportToast');
        useStore.getState().notify(postImportMsg);
      }
    } catch {
      /* ignore */
    }
    const navigateFromHash = () => {
      const parsed = parseInternalLinkHref(window.location.hash);
      if (!parsed) return;
      const state = useStore.getState();
      if (state.pages.some((p) => p.id === parsed.pageId)) {
        state.selectPage(parsed.pageId);
        scrollToInternalAnchor(parsed.anchorId, parsed.blockId);
      }
    };
    const handleFallbackLinkClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest<HTMLAnchorElement>('a[href]');
      if (!anchor) return;
      if (anchor.hasAttribute('download')) return;
      // Editor blocks, tables, and split reference pane handle their own link clicks.
      if (anchor.closest('.block-editable, .cell-editable, .split-block-text, .split-block-table')) return;
      const internal = resolveInternalLinkTarget(anchor);
      if (internal) {
        event.preventDefault();
        const state = useStore.getState();
        if (state.pages.some((p) => p.id === internal.pageId)) {
          state.selectPage(internal.pageId);
          scrollToInternalAnchor(internal.anchorId, internal.blockId);
        } else {
          state.notify('链接目标页面已被删除');
        }
        return;
      }
      const href = externalHref(anchor);
      if (href) {
        event.preventDefault();
        void openExternalUrl(href).then((ok) => {
          if (!ok) useStore.getState().notify('无法打开外部链接，请检查系统默认浏览器设置');
        });
      }
    };
    navigateFromHash();
    window.addEventListener('hashchange', navigateFromHash);
    document.addEventListener('click', handleFallbackLinkClick);
    return () => {
      window.removeEventListener('hashchange', navigateFromHash);
      document.removeEventListener('click', handleFallbackLinkClick);
    };
  }, [ready]);

  useEffect(() => {
    setConflictHandler(() => useStore.getState().markConflict());
    setActiveAssetLockResolver((targetPageId?: string) => {
      const state = useStore.getState();
      const pid = targetPageId ?? state.currentPageId;
      const page = state.pages.find((p) => p.id === pid);
      if (!page) return null;
      const section = state.sections.find((s) => s.id === page.sectionId);
      const targetId = resolveLockTargetId(page, section);
      if (!targetId) return null;
      const key = getSessionLockKey(targetId);
      if (!key) {
        throw new EncryptedSectionLockedError(targetId, '目标加密分节或页面已锁定，已阻止明文附件写入，请先解锁后再继续');
      }
      return { lockTargetId: targetId, key };
    });
    setBlockPersistTransform(async (block) => {
      if (isBlockEncrypted(block)) return block;
      const state = useStore.getState();
      const page = state.pages.find((p) => p.id === block.pageId);
      if (!page) return block;
      const section = state.sections.find((s) => s.id === page.sectionId);
      const targetId = resolveLockTargetId(page, section);
      if (!targetId) return block;
      const key = getSessionLockKey(targetId);
      if (!key) {
        throw new EncryptedSectionLockedError(targetId, '目标加密分节或页面已锁定，已阻止明文内容落盘，请先解锁后再继续');
      }
      return encryptBlockAtRest(block, targetId, key);
    });
    setCommitHandler((pageIds) => {
      broadcastWrite(pageIds);
      notifyAutoSyncLocalWrite(pageIds);
    });
    setHistoryErrorHandler(() => useStore.getState().notify('页面已保存，但版本历史保存失败'));
    const stop = initSync((pageIds) => useStore.getState().markConflict(pageIds));
    const stopAutoSync = initAutoSyncRuntime({
      isConfigured: () => isCloudSyncActive() || (isTauriRuntime() && Boolean(loadLocalFolderSyncConfig().rootDir.trim())),
      runSync: async (_reason, ctx) => {
        if (isCloudSyncActive()) {
          const res = await runActiveCloudSync({
            mode: 'auto',
            background: true,
            hasLocalDirty: ctx.hasLocalDirty,
          });
          return {
            status: res.status,
            ...(res.status === 'success' ? { syncStatus: res.syncStatus } : {}),
            message: res.message,
          };
        }
        if (isTauriRuntime() && loadLocalFolderSyncConfig().rootDir.trim()) {
          const res = await runActiveCloudSync({
            channel: 'localfolder',
            mode: 'incremental',
            background: true,
            hasLocalDirty: ctx.hasLocalDirty,
          });
          return {
            status: res.status,
            ...(res.status === 'success' ? { syncStatus: res.syncStatus } : {}),
            message: res.message,
          };
        }
        return { status: 'unconfigured' };
      },
    });
    const stopLanRealtime = isTauriRuntime()
      ? () => {}
      : startLanRealtimeSubscription({
          isActive: () => readSyncEnabled() && readActiveSyncChannel() === 'lan',
          getConfig: () => loadLanSyncConfig(),
          onStageUpdated: (_ver, reason) => {
            if (useStore.getState().demoMode || useStore.getState().replacing) return;
            void runActiveCloudSync({ channel: 'lan', mode: 'incremental', background: true }).then((res) => {
              if (res.status === 'success' && (res.syncStatus === 'pulled' || res.syncStatus === 'synced')) {
                useStore.getState().notify(
                  reason === 'resume'
                    ? '已同步电脑端最新笔记'
                    : '已同步最新笔记',
                );
              } else if (res.status === 'conflict') {
                useStore.getState().notify('局域网同步检测到冲突，请到设置 → 笔记同步处理');
              }
            });
          },
        });
    const stopAutoOcr = initAutoOcrRuntime();
    const initialLocalRoot = loadLocalFolderSyncConfig().rootDir.trim();
    if (isTauriRuntime() && (!initialLocalRoot || isLanSyncStagePath(initialLocalRoot))) {
      void getVaultInfo()
        .then((info) => {
          const dir = info?.dataDir?.trim();
          const latestRoot = loadLocalFolderSyncConfig().rootDir.trim();
          if (!dir || (latestRoot && !isLanSyncStagePath(latestRoot))) return;
          saveLocalFolderSyncConfig({ ...loadLocalFolderSyncConfig(), rootDir: dir });
          refreshAutoSyncConfig();
        })
        .catch(() => {});
    }
    let lastPageId = useStore.getState().currentPageId;
    const unsubPageSwitch = useStore.subscribe((state) => {
      if (state.currentPageId !== lastPageId) {
        lastPageId = state.currentPageId;
        notifyAutoSyncPageSwitch();
      }
    });
    if (isCapacitorRuntime()) {
      void (async () => {
        const callbackUrl = await consumeNativeOAuthCallbackUrl();
        if (!callbackUrl) return;
        const pending = loadPendingPkceSession();
        if (!pending) return;
        try {
          if (pending.provider === 'onedrive') {
            const providers = await import('./cloudProviders');
            const cfg = await providers.completeOneDriveAuth(providers.loadOneDriveConfig(), callbackUrl);
            useStore.getState().notify(`OneDrive 已授权连接${cfg.accountEmail ? `（${cfg.accountEmail}）` : ''}`);
          } else if (pending.provider === 'onenote') {
            const onenote = await import('./onenoteGraphImport');
            const st = await onenote.completeOneNoteAuth(callbackUrl);
            useStore.getState().notify(`OneNote 微软账号已授权${st.accountEmail ? `（${st.accountEmail}）` : ''}`);
          }
        } catch (err) {
          useStore.getState().notify(`授权失败：${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    }
    let removeShareListener: (() => void) | null = null;
    if (isCapacitorRuntime()) {
      const handlePendingShare = async () => {
        if (!useStore.getState().ready) return;
        const payload = await consumeNativeSharePayload();
        if (!payload) return;
        const [{ ingestNativeSharePayload }, { createAsset }] = await Promise.all([
          import('./features/clipper/shareIngest'),
          import('./assets'),
        ]);
        await ingestNativeSharePayload(payload, {
          ...useStore.getState(),
          createImageAsset: (blob, name) => createAsset(blob, name ?? 'shared-image.jpg'),
        });
      };
      const onShareEvent = () => {
        void handlePendingShare();
      };
      window.addEventListener('xingyuenote-share-received', onShareEvent);
      const unsubReadyShare = useStore.subscribe((state, prev) => {
        if (state.ready && !prev.ready) {
          void handlePendingShare();
        }
      });
      if (useStore.getState().ready) {
        void handlePendingShare();
      }
      removeShareListener = () => {
        window.removeEventListener('xingyuenote-share-received', onShareEvent);
        unsubReadyShare();
      };
    }
    return () => {
      setActiveAssetLockResolver(null);
      setBlockPersistTransform(null);
      setConflictHandler(null);
      setCommitHandler(null);
      setHistoryErrorHandler(null);
      stop();
      stopAutoSync();
      stopLanRealtime();
      stopAutoOcr();
      unsubPageSwitch();
      removeShareListener?.();
    };
  }, []);

  useEffect(() => {
    if (!ready || !currentPageId) return;
    for (const b of blocks) {
      if (b.pageId !== currentPageId) continue;
      if (b.type === 'text' && b.html) {
        ensureWebFontsForValue(b.html);
      } else if (b.type === 'table' && b.table) {
        for (const row of b.table.rows) {
          for (const cell of row) ensureWebFontsForValue(cell);
        }
      }
    }
  }, [ready, currentPageId, blocks]);

  useEffect(() => {
    if (!ready) return;
    const runRotationCheck = () => {
      const state = useStore.getState();
      if (state.accentAutoRotate) {
        state.maybeRotateAccent();
      }
    };
    runRotationCheck();
    const timer = window.setInterval(runRotationCheck, 5 * 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        runRotationCheck();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready]);

  useEffect(() => {
    if (!ready || !currentPageId) return;
    for (const b of blocks) {
      if (b.pageId !== currentPageId) continue;
      if (b.type === 'text' && b.html) {
        ensureWebFontsForValue(b.html);
      } else if (b.type === 'table' && b.table) {
        for (const row of b.table.rows) {
          for (const cell of row) ensureWebFontsForValue(cell);
        }
      }
    }
  }, [ready, currentPageId, blocks]);

  useEffect(() => {
    if (!ready) return;
    let lastActivityAt = Date.now();
    const markActivity = () => {
      lastActivityAt = Date.now();
    };
    const activityEvents = ['pointerdown', 'keydown', 'wheel', 'input'] as const;
    for (const evt of activityEvents) {
      window.addEventListener(evt, markActivity, { passive: true, capture: true });
    }

    const checkIdleLock = () => {
      if (isIdleLockSuspended()) {
        lastActivityAt = Date.now();
        return;
      }
      const state = useStore.getState();
      if (state.unlockedIds.length === 0) {
        lastActivityAt = Date.now();
        return;
      }
      const prefs = getUiPreferences();
      if (!prefs.autoLockIdleEnabled) return;
      const idleMs = Math.max(1, prefs.autoLockIdleMinutes) * 60 * 1000;
      if (Date.now() - lastActivityAt >= idleMs) {
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        state.lockAllProtected({ silent: hidden });
        lastActivityAt = Date.now();
      }
    };

    const idleTimer = window.setInterval(checkIdleLock, 15_000);

    // Track desktop page/section switches for optional "lock on leave protected" preference.
    let prevPageId = useStore.getState().currentPageId;
    let prevSectionId = useStore.getState().currentSectionId;
    let prevUnlockedCount = useStore.getState().unlockedIds.length;
    const unsubLockTrack = useStore.subscribe((state) => {
      if (state.unlockedIds.length > prevUnlockedCount) {
        lastActivityAt = Date.now();
      }
      prevUnlockedCount = state.unlockedIds.length;

      const nextPageId = state.currentPageId;
      const nextSectionId = state.currentSectionId;
      if (nextPageId === prevPageId && nextSectionId === prevSectionId) return;

      const oldPageId = prevPageId;
      const oldSectionId = prevSectionId;
      prevPageId = nextPageId;
      prevSectionId = nextSectionId;

      if (shellMode !== 'desktop') return;
      if (!getUiPreferences().autoLockOnLeaveProtected) return;
      if (state.unlockedIds.length === 0 || isIdleLockSuspended()) return;

      if (oldPageId && oldPageId !== nextPageId) {
        const oldPage = state.pages.find((p) => p.id === oldPageId);
        if (oldPage?.lockHash && state.unlockedIds.includes(oldPage.id)) {
          state.lockTarget(oldPage.id, { silent: true });
        }
      }
      if (oldSectionId && oldSectionId !== nextSectionId) {
        const oldSection = state.sections.find((s) => s.id === oldSectionId);
        if (oldSection?.lockHash && useStore.getState().unlockedIds.includes(oldSection.id)) {
          useStore.getState().lockTarget(oldSection.id, { silent: true });
        }
      }
    });

    // Mobile (Android): lock immediately on app background / screen off.
    // Desktop: re-check idle timeout immediately when waking from sleep / returning to window.
    const lockForBackground = () => {
      if (isIdleLockSuspended()) return;
      const state = useStore.getState();
      if (state.unlockedIds.length === 0) return;
      state.lockAllProtected({ silent: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (shellMode === 'mobile' || isCapacitorRuntime()) {
          lockForBackground();
        }
      } else if (document.visibilityState === 'visible') {
        checkIdleLock();
      }
    };
    const onPageHide = () => {
      if (shellMode === 'mobile' || isCapacitorRuntime()) {
        lockForBackground();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    // Desktop (Windows): lock immediately when user closes window to system tray.
    let disposed = false;
    let unlistenTray: (() => void) | null = null;
    const tauriEvent = (window as unknown as {
      __TAURI__?: { event?: { listen?: (name: string, cb: () => void) => Promise<() => void> } };
    }).__TAURI__?.event;
    if (tauriEvent?.listen) {
      void tauriEvent.listen('app-hidden-to-tray', () => {
        lockForBackground();
      }).then((fn) => {
        if (disposed) fn();
        else unlistenTray = fn;
      }).catch(() => {});
    }

    return () => {
      disposed = true;
      window.clearInterval(idleTimer);
      for (const evt of activityEvents) {
        window.removeEventListener(evt, markActivity, true);
      }
      unsubLockTrack();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      unlistenTray?.();
    };
  }, [ready, shellMode]);

  useEffect(() => {
    if (!ready || !currentPageId) return;
    for (const b of blocks) {
      if (b.pageId !== currentPageId) continue;
      if (b.type === 'text' && b.html) {
        ensureWebFontsForValue(b.html);
      } else if (b.type === 'table' && b.table) {
        for (const row of b.table.rows) {
          for (const cell of row) ensureWebFontsForValue(cell);
        }
      }
    }
  }, [ready, currentPageId, blocks]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => {
      if (useStore.getState().demoMode || useStore.getState().replacing) return;
      void runAutoStorageMaintenance()
        .then(async (res) => {
          if (res.purgedTrash > 0) {
            const freshTrash = await loadTrash().catch(() => null);
            if (freshTrash) useStore.setState({ trash: freshTrash });
          }
        })
        .catch(() => {});
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [ready]);

  useEffect(() => {
    if (!ready && !bootError && !shellError) return;
    const reducedMotion = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const remain = (bootError || shellError || reducedMotion)
      ? 0
      : Math.max(0, MIN_SPLASH_MS - (now - APP_BOOT_STARTED_AT));

    if (isNativeDesktopSplash) {
      const revealTimer = setTimeout(() => {
        setDesktopRevealed(true);
        void tauriInvoke('finish_splash').catch(() => {});
      }, remain);
      return () => clearTimeout(revealTimer);
    }

    if (bootError || shellError || reducedMotion) {
      setSplashVisible(false);
      return;
    }
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const fadeTimer = setTimeout(() => {
      setSplashFading(true);
      hideTimer = setTimeout(() => setSplashVisible(false), SPLASH_FADE_MS);
    }, remain);
    return () => {
      clearTimeout(fadeTimer);
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, [ready, bootError, shellError, isNativeDesktopSplash]);

  if (!ready) {
    return isNativeDesktopSplash ? null : <BootFallback />;
  }

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-error">
          <h2>无法打开本地存储</h2>
          <p>{bootError}</p>
          <p className="boot-hint">
            请确认浏览器没有禁用 IndexedDB（无痕模式或隐私插件可能阻止本地数据库），然后刷新页面。
          </p>
          <button className="btn" onClick={() => window.location.reload()}>
            重新加载
          </button>
          <button className="btn" onClick={enterDemoMode}>
            以只读演示模式继续
          </button>
        </div>
      </div>
    );
  }

  if (shellError) {
    return <ShellLoadError message={shellError.message} onRetry={retryShell} />;
  }

  const splashOverlay = !isNativeDesktopSplash && splashVisible ? <BootFallback overlay fading={splashFading} /> : null;
  const revealClass = isNativeDesktopSplash && desktopRevealed ? 'app-shell-reveal' : undefined;

  if (shellAttempt === 0) {
    if (shellMode === 'mobile' && preloadedMobileComponent) {
      const ResolvedMobile = preloadedMobileComponent;
      return (
        <ErrorBoundary
          fallback={(err, retry) => <ShellLoadError message={err.message} onRetry={() => { retry(); retryShell(); }} />}
        >
          <FluentGradientDefs />
          <ResolvedMobile />
          <AppUpdateBanner />
          {splashOverlay}
        </ErrorBoundary>
      );
    }
    if (shellMode === 'desktop' && preloadedDesktopComponent) {
      const ResolvedDesktop = preloadedDesktopComponent;
      return (
        <ErrorBoundary
          fallback={(err, retry) => <ShellLoadError message={err.message} onRetry={() => { retry(); retryShell(); }} />}
        >
          <div className={revealClass} style={{ width: '100%', height: '100%' }}>
            <FluentGradientDefs />
            <ResolvedDesktop />
          </div>
          <AppUpdateBanner />
          {splashOverlay}
        </ErrorBoundary>
      );
    }
  }

  return (
    <ErrorBoundary
      key={`${shellMode}-${shellAttempt}`}
      fallback={(err, retry) => <ShellLoadError message={err.message} onRetry={() => { retry(); retryShell(); }} />}
    >
      <FluentGradientDefs />
      <Suspense fallback={<BootFallback />}>
        <LazyShell />
      </Suspense>
      <AppUpdateBanner />
      {splashOverlay}
    </ErrorBoundary>
  );
}
