import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
import { ErrorBoundary } from './ErrorBoundary';

const loadSettingsModule = () =>
  import('../../features/settings/SettingsDialog').then((mod) => ({ default: mod.SettingsDialog }));

const loadEquationModule = () =>
  import('../../features/blocks/EquationEditor').then((mod) => ({ default: mod.EquationEditor }));

const loadAiPanelModule = () =>
  import('../../features/ai/AiPanel').then((mod) => ({ default: mod.AiPanel }));

const loadGraphViewModule = () =>
  import('../../features/graph/GraphViewModal').then((mod) => ({ default: mod.GraphViewModal }));

const loadGalleryModule = () =>
  import('../../features/gallery/GalleryModal').then((mod) => ({ default: mod.GalleryModal }));

/** Lazily loads SettingsDialog (and cloud-sync / export submodules) with idle preload and retryable ErrorBoundary. */
export function LazySettingsDialog() {
  const open = useStore((s) => s.settingsOpen);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const [attempt, setAttempt] = useState(0);

  const LazySettingsDialogInner = useMemo(
    () => lazy(() => loadSettingsModule()),
    // Recreate lazy wrapper on retry so failed dynamic imports can be re-attempted.
    [attempt],
  );

  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => {
        void loadSettingsModule().catch(() => {});
      }, { timeout: 2500 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => {
      void loadSettingsModule().catch(() => {});
    }, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  if (!open) return null;

  return (
    <ErrorBoundary
      key={attempt}
      fallback={(err, retry) => (
        <div className="overlay settings-overlay" onMouseDown={() => toggleSettings(false)}>
          <div
            className="settings-dialog fluent-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="设置加载失败"
            style={{ maxWidth: 420, padding: 20 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-head">
              <h2>设置模块加载失败</h2>
            </div>
            <p className="setting-note" style={{ margin: '10px 0 16px' }}>
              {err.message || '无法加载设置界面，请检查网络或刷新后重试。'}
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={() => toggleSettings(false)}>
                关闭
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  retry();
                  setAttempt((n) => n + 1);
                }}
              >
                重试加载
              </button>
            </div>
          </div>
        </div>
      )}
    >
      <Suspense
        fallback={(
          <div className="overlay settings-overlay">
            <div
              className="fluent-dialog lazy-settings-loading"
              role="status"
              style={{
                width: 'min(320px, 90vw)',
                padding: 20,
                textAlign: 'center',
                borderRadius: 11,
                background: 'var(--bg-elevated)',
                boxShadow: 'var(--shadow-2)',
              }}
            >
              正在加载设置…
            </div>
          </div>
        )}
      >
        <LazySettingsDialogInner />
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * Defers loading the heavy mathlive editor chunk until the user first invokes an equation,
 * capturing and deterministically replaying the synchronous selection/target detail once mounted.
 */
export function EquationEditorGate() {
  const [loaded, setLoaded] = useState(false);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const readyRef = useRef(false);
  const pendingRef = useRef<{ existing: HTMLElement | null; savedRange: Range | null } | null>(null);

  const LazyEquationEditorInner = useMemo(
    () => lazy(() => loadEquationModule()),
    [attempt],
  );

  useEffect(() => {
    if (ready) return;
    const onEquation = (event: Event) => {
      if (readyRef.current) return;
      event.stopImmediatePropagation();
      const existing = (event as CustomEvent<{ equation?: HTMLElement }>).detail?.equation ?? null;
      const sel = window.getSelection();
      const savedRange = !existing && sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      pendingRef.current = { existing, savedRange };
      setLoaded(true);
    };
    window.addEventListener('mynote:equation', onEquation, true);
    return () => window.removeEventListener('mynote:equation', onEquation, true);
  }, [ready]);

  const handleReady = useCallback(() => {
    readyRef.current = true;
    setReady(true);
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return;
    const { existing, savedRange } = pending;
    if (!existing && savedRange) {
      const container = savedRange.startContainer;
      const host = (container instanceof Element ? container : container.parentElement)?.closest<HTMLElement>('.block-editable');
      host?.focus({ preventScroll: true });
      const currentSel = window.getSelection();
      currentSel?.removeAllRanges();
      currentSel?.addRange(savedRange);
    }
    window.dispatchEvent(new CustomEvent('mynote:equation', { detail: existing ? { equation: existing } : undefined }));
  }, []);

  const dismissPending = () => {
    readyRef.current = false;
    pendingRef.current = null;
    setLoaded(false);
    setReady(false);
  };

  if (!loaded) return null;

  return (
    <ErrorBoundary
      key={attempt}
      fallback={(err, retry) => (
        <div className="overlay" onMouseDown={dismissPending}>
          <div
            className="fluent-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="公式编辑器加载失败"
            style={{ maxWidth: 400, padding: 20 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-head">
              <h2>公式编辑器加载失败</h2>
            </div>
            <p className="setting-note" style={{ margin: '10px 0 16px' }}>
              {err.message || '无法加载公式编辑器组件，请检查网络或重试。'}
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={dismissPending}>
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  retry();
                  setAttempt((n) => n + 1);
                }}
              >
                重试加载
              </button>
            </div>
          </div>
        </div>
      )}
    >
      <Suspense
        fallback={(
          <div className="overlay" style={{ pointerEvents: 'none' }}>
            <div className="fluent-dialog" role="status" style={{ padding: '12px 20px' }}>
              正在加载公式编辑器…
            </div>
          </div>
        )}
      >
        <LazyEquationEditorInner onReady={handleReady} />
      </Suspense>
    </ErrorBoundary>
  );
}

/** Lazily loads the AI right-side panel only when the user opens it. */
export function LazyAiPanel() {
  const open = useStore((s) => s.aiPanelOpen);
  const LazyAiPanelInner = useMemo(() => lazy(() => loadAiPanelModule()), []);
  if (!open) return null;
  return (
    <Suspense fallback={<aside className="ai-panel" aria-label="AI 助手" style={{ padding: 14, fontSize: 12.5, color: 'var(--ink-muted)' }}>正在加载 AI 助手…</aside>}>
      <LazyAiPanelInner />
    </Suspense>
  );
}

/** Lazily loads the interactive Knowledge Graph modal only when opened. */
export function LazyGraphViewModal() {
  const open = useStore((s) => s.graphOpen);
  const LazyGraphInner = useMemo(() => lazy(() => loadGraphViewModule()), []);
  if (!open) return null;
  return (
    <Suspense
      fallback={(
        <div className="overlay">
          <div className="fluent-dialog" role="status" style={{ padding: '14px 22px' }}>
            正在加载关系图谱…
          </div>
        </div>
      )}
    >
      <LazyGraphInner />
    </Suspense>
  );
}

/** Lazily loads the Image Gallery full-workspace view only when opened. */
export function LazyGalleryModal() {
  const open = useStore((s) => s.galleryOpen);
  const LazyGalleryInner = useMemo(() => lazy(() => loadGalleryModule()), []);
  if (!open) return null;
  return (
    <Suspense
      fallback={(
        <div className="gallery-workspace-loading" role="status">
          正在加载图片画廊…
        </div>
      )}
    >
      <LazyGalleryInner />
    </Suspense>
  );
}
