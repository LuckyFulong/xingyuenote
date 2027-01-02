import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { Dismiss24Regular, Navigation24Regular } from '@fluentui/react-icons';
import { useStore } from '../store';
import { isTauriRuntime, tauriInvoke } from '../platform';
import { TitleBar } from './navigation/TitleBar';
import { NotebookPicker } from './navigation/NotebookPicker';
import { NotebookTreePanel } from './navigation/NotebookTreePanel';
import { SectionTabs } from './navigation/SectionTabs';
import { PagesPanel } from './navigation/PagesPanel';
import { NotebookMindmapPane } from './navigation/NotebookMindmapPane';
import { Ribbon } from './ribbon/Ribbon';
import { Canvas } from './canvas/Canvas';
import { SplitReferencePane } from './canvas/SplitReferencePane';
import { SearchPalette } from '../features/search/SearchPalette';
import { TrashDialog, TrashSidebarPanel } from '../features/settings/TrashDialog';
import { FindReplace } from '../features/search/FindReplace';
import { PageLinkPicker } from '../features/search/PageLinkPicker';
import { TodoSummary } from '../features/search/TodoSummary';
import { TagSummary } from '../features/search/TagSummary';
import { CalendarSidebar } from '../features/calendar/CalendarSidebar';

import { ImageLightbox } from '../shared/ui/ImageLightbox';
import { ConflictBanner } from '../shared/ui/ConflictBanner';
import { Toast } from '../shared/ui/Toast';
import { EquationEditorGate, LazyAiPanel, LazyGalleryModal, LazyGraphViewModal, LazySettingsDialog } from '../shared/ui/LazyModals';
import { SaveStatus } from '../shared/ui/SaveStatus';
import { LockPromptDialog } from '../shared/ui/LockPromptDialog';
import { ConfirmDialog } from '../shared/ui/ConfirmDialog';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { GlobalVoiceRecorderPill } from '../features/audio/GlobalVoiceRecorderPill';
import { InlineAttachmentController } from '../features/blocks/InlineAttachmentController';
import '../styles/desktop.css';
import './navigation/ResponsiveNavigation.css';
import './DesktopFluent2Mica.css';
import { useFormatPainter } from './hooks/useFormatPainter';
import { useDesktopViewport } from './hooks/useDesktopViewport';
import { useDesktopClipboard } from './hooks/useDesktopClipboard';
import { useDesktopShortcuts } from './hooks/useDesktopShortcuts';
import { useDesktopIntegration } from './hooks/useDesktopIntegration';
import { usePanelWidths } from './hooks/usePanelWidths';
import { toggleFocusWritingMode, useUiPreferences } from '../features/settings/uiPreferences';

export default function DesktopApp() {
  const ready = useStore((s) => s.ready);
  const demoMode = useStore((s) => s.demoMode);
  const railOpen = useStore((s) => s.railOpen);
  const currentPageId = useStore((s) => s.currentPageId);
  const pagePanelOpen = useStore((s) => s.pagePanelOpen);
  const trashOpen = useStore((s) => s.trashOpen);
  const galleryOpen = useStore((s) => s.galleryOpen);
  const mindmapOpen = useStore((s) => s.mindmapOpen);
  const historyPageId = useStore((s) => s.historyPageId);
  const replacing = useStore((s) => s.replacing);
  const searchOpen = useStore((s) => s.searchOpen);
  const tagSummaryOpen = useStore((s) => s.tagSummaryOpen);
  const todosOpen = useStore((s) => s.todosOpen);
  const aiPanelOpen = useStore((s) => s.aiPanelOpen);
  const calendarOpen = useStore((s) => s.calendarOpen);
  const readMode = useStore((s) => s.readMode);
  const splitPageId = useStore((s) => s.splitPageId);
  const toggleTodos = useStore((s) => s.toggleTodos);
  const toggleCalendar = useStore((s) => s.toggleCalendar);
  const currentNotebookName = useStore((s) => s.notebooks.find((n) => n.id === s.currentNotebookId)?.name ?? '');
  const currentSectionName = useStore((s) => s.sections.find((x) => x.id === s.currentSectionId)?.name ?? '');
  const uiPrefs = useUiPreferences();
  const focusWritingMode = uiPrefs.focusWritingMode;
  const isSidebarLayout = uiPrefs.navigationLayout === 'sidebar';

  const [docked, setDocked] = useState(false);
  const [dockSide, setDockSide] = useState<'left' | 'right'>(() => {
    try { return localStorage.getItem('xingyuenote_dock_side_v1') === 'left' ? 'left' : 'right'; } catch { return 'right'; }
  });
  const [dockOnTop, setDockOnTop] = useState(true);

  const applyDock = useCallback(async (nextDocked: boolean, side: 'left' | 'right' = dockSide, onTop: boolean = dockOnTop) => {
    setDocked(nextDocked);
    setDockSide(side);
    setDockOnTop(onTop);
    try { localStorage.setItem('xingyuenote_dock_side_v1', side); } catch { /* ignore */ }
    if (isTauriRuntime()) {
      await tauriInvoke('window_set_dock', {
        enabled: nextDocked,
        side,
        width: 380,
        alwaysOnTop: onTop,
      }).catch(() => {});
    }
    useStore.getState().notify(nextDocked ? `已进入靠边停靠模式（${side === 'left' ? '左侧' : '右侧'}）` : '已退出靠边停靠模式');
  }, [dockSide, dockOnTop]);

  useEffect(() => {
    const onToggleDock = () => { void applyDock(!docked); };
    window.addEventListener('xingyuenote:toggle-dock', onToggleDock);
    return () => window.removeEventListener('xingyuenote:toggle-dock', onToggleDock);
  }, [docked, applyDock]);

  useEffect(() => {
    if (!focusWritingMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        toggleFocusWritingMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusWritingMode]);

  useEffect(() => {
    if (demoMode || focusWritingMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'm') {
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
        event.preventDefault();
        useStore.getState().toggleMindmap();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [demoMode, focusWritingMode]);

  const hasDrawerPanels = pagePanelOpen || (isSidebarLayout && railOpen);
  const rightInspectorOpen = searchOpen || tagSummaryOpen || todosOpen || aiPanelOpen || calendarOpen;
  const { widths, resizing, startResize } = usePanelWidths();

  useFormatPainter();
  const {
    shellRef,
    navigationDrawerRef,
    navigationToggleRef,
    isNarrow,
    mobileNavigationOpen,
    setMobileNavigationOpen,
  } = useDesktopViewport({
    ready,
    replacing,
    currentPageId,
    hasDrawerPanels,
  });
  useDesktopClipboard();
  useDesktopIntegration();
  useDesktopShortcuts({
    isNarrow,
    mobileNavigationOpen,
    setMobileNavigationOpen,
    todosOpen,
  });

  return (
    <div
      className={`app-shell ${demoMode ? 'is-demo' : ''} ${readMode ? 'is-read-mode' : ''} ${rightInspectorOpen && !isNarrow ? 'has-right-inspector' : ''} ${docked ? 'is-docked' : ''} ${isSidebarLayout && railOpen ? 'is-three-column' : ''}`}
      ref={shellRef}
      style={{
        '--sections-panel-width': `${widths.sections}px`,
        '--pages-panel-width': `${widths.pages}px`,
        '--mindmap-panel-width': `${widths.mindmap}px`,
        '--right-inspector-width': `${widths.inspector}px`,
      } as CSSProperties}
      onContextMenu={(event) => {
        if (!event.defaultPrevented) event.preventDefault();
      }}
    >
      {demoMode && (
        <div className="demo-banner" role="status">
          本地存储不可用：当前是只读演示模式，编辑已关闭，刷新后内容会丢失。
        </div>
      )}
      <div className="desktop-top-chrome">
        {!focusWritingMode && (
          <TitleBar
            onOpenTodos={() => toggleTodos()}
            docked={docked}
            onToggleDock={() => { void applyDock(!docked); }}
          />
        )}
        {!focusWritingMode && (
          <div
            className={`desktop-ribbon-slot ${readMode ? 'is-read-mode' : ''}`}
            aria-disabled={readMode || undefined}
          >
            <Ribbon docked={docked} onToggleDock={() => { void applyDock(!docked); }} />
          </div>
        )}
        {!focusWritingMode && (!isSidebarLayout || isNarrow) && (
          <div className={`notebook-navigation ${isSidebarLayout ? 'is-sidebar-mobile' : ''}`}>
            {hasDrawerPanels && (
              <button
                className="mobile-navigation-toggle"
                ref={navigationToggleRef}
                type="button"
                aria-expanded={mobileNavigationOpen}
                aria-controls="mobile-navigation-drawer"
                aria-label={mobileNavigationOpen ? '关闭导航' : '打开导航'}
                onClick={() => setMobileNavigationOpen((open) => !open)}
              >
                <FluentIcon icon={mobileNavigationOpen ? Dismiss24Regular : Navigation24Regular} size={18} />
              </button>
            )}
            {isSidebarLayout ? (
              <span className="sidebar-mobile-breadcrumb">
                {currentNotebookName}{currentSectionName ? ` / ${currentSectionName}` : ''}
              </span>
            ) : (
              <>
                {railOpen && <NotebookPicker />}
                <SectionTabs />
              </>
            )}
          </div>
        )}
      </div>
      <SaveStatus />
      <ConflictBanner />
      {focusWritingMode && (
        <button
          type="button"
          className="focus-writing-exit-pill"
          onClick={() => toggleFocusWritingMode(false)}
          title="退出沉浸写作模式 (Esc)"
        >
          退出沉浸写作 (Esc)
        </button>
      )}
      <div className="workspace">
        {!focusWritingMode && mobileNavigationOpen && (
          <button
            className="mobile-navigation-backdrop"
            aria-label="关闭导航"
            onClick={() => setMobileNavigationOpen(false)}
          />
        )}
        {!focusWritingMode && (
        <div
          id="mobile-navigation-drawer"
          ref={navigationDrawerRef}
          className={`navigation-drawer ${mobileNavigationOpen ? 'is-open' : ''}`}
          aria-hidden={ready && !mobileNavigationOpen && isNarrow}
          onClickCapture={(event) => { if (event.shiftKey || event.ctrlKey || event.metaKey) return;
            const target = event.target as HTMLElement;
            const pageCard = target.closest('.page-card');
            if (pageCard && !target.closest('button, input, [contenteditable="true"]')) {
              setMobileNavigationOpen(false);
            }
          }}
        >
          {isSidebarLayout && railOpen && !trashOpen && (
            <>
              <NotebookTreePanel />
              {!isNarrow && (
                <div
                  className={`panel-resizer ${resizing === 'sections' ? 'is-active' : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调节笔记本栏宽度"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    startResize('sections', event.clientX);
                  }}
                />
              )}
            </>
          )}
          {(pagePanelOpen || trashOpen) && (
            <>
              {trashOpen ? <TrashSidebarPanel /> : <PagesPanel />}
              {!isNarrow && (
                <div
                  className={`panel-resizer ${resizing === 'pages' ? 'is-active' : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调节页面栏宽度"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    startResize('pages', event.clientX);
                  }}
                />
              )}
            </>
          )}
        </div>
        )}
        {!focusWritingMode && !trashOpen && !galleryOpen && (
          <>
            <div
              className={`mindmap-drawer-shell ${mindmapOpen ? 'is-open' : ''} ${resizing === 'mindmap' ? 'is-resizing' : ''}`}
              aria-hidden={!mindmapOpen}
            >
              {mindmapOpen && <NotebookMindmapPane />}
            </div>
            {mindmapOpen && !isNarrow && (
              <div
                className={`panel-resizer ${resizing === 'mindmap' ? 'is-active' : ''}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="调节目录导图宽度"
                onPointerDown={(event) => {
                  event.preventDefault();
                  startResize('mindmap', event.clientX);
                }}
              />
            )}
          </>
        )}
        <main
          className={`editor-area ${splitPageId && !trashOpen && !galleryOpen && !isNarrow ? 'has-split-pane' : ''}`}
          onBeforeInputCapture={(event) => {
            if (readMode && !(event.target as HTMLElement)?.closest('.find-bar, .search-panel, input, textarea')) {
              event.preventDefault();
            }
          }}
        >
          <div className="editor-main-column">
            {trashOpen ? (
              <TrashDialog />
            ) : galleryOpen ? (
              <LazyGalleryModal />
            ) : (
              <>
                <FindReplace />
                <Canvas />
              </>
            )}
          </div>
          {!trashOpen && !galleryOpen && !isNarrow && <SplitReferencePane />}
        </main>
        {rightInspectorOpen && !isNarrow && (
          <div
            className={`panel-resizer is-right ${resizing === 'inspector' ? 'is-active' : ''}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="调节右侧栏宽度"
            onPointerDown={(event) => {
              event.preventDefault();
              startResize('inspector', event.clientX);
            }}
          />
        )}
        <SearchPalette />
        <TagSummary />
        {todosOpen && <TodoSummary onClose={() => toggleTodos(false)} />}
        {calendarOpen && <CalendarSidebar onClose={() => toggleCalendar(false)} />}
        <LazyAiPanel />
      </div>
      <LockPromptDialog />
      <PageLinkPicker />
      <LazyGraphViewModal />
      <LazySettingsDialog />
      <ImageLightbox />
      <EquationEditorGate />
      <InlineAttachmentController />
      <GlobalVoiceRecorderPill
        variant="desktop"
        currentPageId={currentPageId}
        forceShow={Boolean(trashOpen || (historyPageId && historyPageId === currentPageId))}
        onReturnToRecordingPage={(targetPageId) => {
          const state = useStore.getState();
          if (state.trashOpen) state.toggleTrash(false);
          if (state.historyPageId) state.closeHistoryPage();
          state.selectPage(targetPageId);
        }}
      />
      <ConfirmDialog />
      <Toast />
    </div>
  );
}
