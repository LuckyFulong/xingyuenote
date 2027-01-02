import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Add24Regular,
  Delete24Regular,
  Dismiss24Regular,
  ImageMultiple24Regular,
  LockClosed24Regular,
  Pin24Filled,
  Star24Filled,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { isPageLocked } from '../../security';
import { useStore } from '../../store';
import type { Page } from '../../types';

interface SidebarPeekDrawerProps {
  enabled: boolean;
  isSidebarLayout: boolean;
}

interface PeekPageRow {
  page: Page;
  depth: number;
}

const PEEK_OPEN_DELAY_MS = 130;
const PEEK_CLOSE_DELAY_MS = 240;

function buildSectionPageTree(pages: Page[], sectionId: string | null): PeekPageRow[] {
  if (!sectionId) return [];
  const sectionPages = pages.filter((p) => p.sectionId === sectionId);
  const byId = new Map(sectionPages.map((p) => [p.id, p]));
  const childrenByParent = new Map<string | null, Page[]>();
  for (const page of sectionPages) {
    const parentKey = page.parentId && byId.has(page.parentId) ? page.parentId : null;
    const list = childrenByParent.get(parentKey) ?? [];
    list.push(page);
    childrenByParent.set(parentKey, list);
  }
  const sortList = (list: Page[]) =>
    list.sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return a.order - b.order;
    });
  for (const list of childrenByParent.values()) sortList(list);

  const out: PeekPageRow[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    const list = childrenByParent.get(parentId) ?? [];
    for (const page of list) {
      if (visited.has(page.id)) continue;
      visited.add(page.id);
      out.push({ page, depth: Math.min(depth, 4) });
      walk(page.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const page of sectionPages) {
    if (!visited.has(page.id)) out.push({ page, depth: 0 });
  }
  return out;
}

export function SidebarPeekDrawer({ enabled, isSidebarLayout }: SidebarPeekDrawerProps) {
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const currentPageId = useStore((s) => s.currentPageId);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const demoMode = useStore((s) => s.demoMode);
  const mindmapOpen = useStore((s) => s.mindmapOpen);
  const galleryOpen = useStore((s) => s.galleryOpen);
  const selectSection = useStore((s) => s.selectSection);
  const selectPage = useStore((s) => s.selectPage);
  const createPage = useStore((s) => s.createPage);
  const toggleMindmap = useStore((s) => s.toggleMindmap);
  const toggleGallery = useStore((s) => s.toggleGallery);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const toggleSidebarSmart = useStore((s) => s.toggleSidebarSmart);

  const [peekOpen, setPeekOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'pages' | 'notebooks'>('pages');
  const drawerRef = useRef<HTMLElement>(null);
  const hotzoneRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      clearTimers();
      setPeekOpen(false);
    }
  }, [enabled, clearTimers]);

  useEffect(() => {
    if (!isSidebarLayout && activeTab === 'notebooks') {
      setActiveTab('pages');
    }
  }, [isSidebarLayout, activeTab]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    if (!peekOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (drawerRef.current?.contains(target) || hotzoneRef.current?.contains(target))) {
        return;
      }
      clearTimers();
      setPeekOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        clearTimers();
        setPeekOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [peekOpen, clearTimers]);

  const scheduleOpen = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (peekOpen) return;
    if (openTimerRef.current !== null) window.clearTimeout(openTimerRef.current);
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      setPeekOpen(true);
    }, PEEK_OPEN_DELAY_MS);
  }, [peekOpen]);

  const scheduleClose = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setPeekOpen(false);
    }, PEEK_CLOSE_DELAY_MS);
  }, []);

  const currentSection = useMemo(
    () => sections.find((s) => s.id === currentSectionId) ?? null,
    [sections, currentSectionId],
  );
  const currentNotebook = useMemo(
    () => notebooks.find((n) => n.id === (currentSection?.notebookId ?? currentNotebookId)) ?? null,
    [notebooks, currentSection, currentNotebookId],
  );
  const pageRows = useMemo(
    () => buildSectionPageTree(pages, currentSectionId),
    [pages, currentSectionId],
  );
  const favoriteSet = useMemo(() => new Set(favoritePageIds), [favoritePageIds]);
  const sectionGroups = useMemo(() => {
    const sortedNotebooks = [...notebooks].sort((a, b) => a.order - b.order);
    return sortedNotebooks.map((nb) => ({
      notebook: nb,
      sections: sections
        .filter((s) => s.notebookId === nb.id)
        .sort((a, b) => a.order - b.order),
    }));
  }, [notebooks, sections]);

  if (!enabled) return null;

  return (
    <>
      <div
        ref={hotzoneRef}
        className={`sidebar-peek-hotzone ${peekOpen ? 'is-active' : ''}`}
        role="button"
        tabIndex={-1}
        aria-label="悬停或点击预览侧边栏"
        title="悬停或点击临时预览导航"
        onPointerEnter={(event) => {
          if (event.pointerType !== 'mouse') return;
          scheduleOpen();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'mouse') return;
          scheduleClose();
        }}
        onClick={() => {
          clearTimers();
          setPeekOpen(true);
        }}
      >
        <span className="sidebar-peek-edge-hint" aria-hidden="true" />
      </div>

      <aside
        ref={drawerRef}
        className={`sidebar-peek-drawer ${peekOpen ? 'is-open' : ''}`}
        aria-label="侧边栏临时预览"
        aria-hidden={!peekOpen}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'mouse') return;
          if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
          }
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== 'mouse') return;
          scheduleClose();
        }}
      >
        <div className="sidebar-peek-head">
          <div className="sidebar-peek-heading">
            <span
              className="sidebar-peek-dot"
              style={{ background: currentSection?.color || 'var(--accent)' }}
              aria-hidden="true"
            />
            <span className="sidebar-peek-title" title={currentSection?.name || currentNotebook?.name || '导航'}>
              {currentSection?.name || currentNotebook?.name || '快速导航'}
            </span>
          </div>
          <div className="sidebar-peek-head-actions">
            <button
              type="button"
              className="sidebar-peek-pin-btn"
              title="固定展开侧边栏 (Ctrl+\)"
              onClick={() => {
                clearTimers();
                setPeekOpen(false);
                toggleSidebarSmart(isSidebarLayout);
              }}
            >
              固定
            </button>
            <button
              type="button"
              className="icon-btn xs"
              title="关闭预览"
              aria-label="关闭预览"
              onClick={() => {
                clearTimers();
                setPeekOpen(false);
              }}
            >
              <FluentIcon icon={Dismiss24Regular} size={13} />
            </button>
          </div>
        </div>

        {isSidebarLayout && (
          <div className="sidebar-peek-tabs" role="tablist" aria-label="预览内容切换">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pages'}
              className={`sidebar-peek-tab ${activeTab === 'pages' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('pages')}
            >
              页面 ({pageRows.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'notebooks'}
              className={`sidebar-peek-tab ${activeTab === 'notebooks' ? 'is-active' : ''}`}
              onClick={() => setActiveTab('notebooks')}
            >
              笔记本
            </button>
          </div>
        )}

        <div className="sidebar-peek-body">
          {activeTab === 'notebooks' && isSidebarLayout ? (
            <div className="sidebar-peek-notebooks">
              {sectionGroups.map(({ notebook, sections: nbSections }) => (
                <div key={notebook.id} className="sidebar-peek-nb-group">
                  <div className="sidebar-peek-nb-name">{notebook.name || '未命名笔记本'}</div>
                  {nbSections.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      className={`sidebar-peek-row ${sec.id === currentSectionId ? 'is-active' : ''}`}
                      onClick={() => {
                        selectSection(sec.id);
                        setActiveTab('pages');
                      }}
                    >
                      <span
                        className="sidebar-peek-dot"
                        style={{ background: sec.color || '#0078D4' }}
                        aria-hidden="true"
                      />
                      <span className="sidebar-peek-row-text">{sec.name || '未命名分区'}</span>
                    </button>
                  ))}
                  {nbSections.length === 0 && (
                    <div className="sidebar-peek-empty">暂无分区</div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="sidebar-peek-pages">
              {pageRows.map(({ page, depth }) => {
                const locked = isPageLocked(page, currentSection ?? undefined, unlockedIds);
                const isActive = page.id === currentPageId && !galleryOpen;
                return (
                  <button
                    key={page.id}
                    type="button"
                    className={`sidebar-peek-row ${isActive ? 'is-active' : ''}`}
                    style={{ paddingLeft: `${10 + depth * 12}px` }}
                    onClick={() => {
                      selectPage(page.id);
                    }}
                  >
                    <span className="sidebar-peek-row-text">{page.title || '无标题页面'}</span>
                    <span className="sidebar-peek-row-meta" aria-hidden="true">
                      {page.pinned && <FluentIcon icon={Pin24Filled} size={11} />}
                      {favoriteSet.has(page.id) && <FluentIcon icon={Star24Filled} size={11} />}
                      {locked && <FluentIcon icon={LockClosed24Regular} size={11} />}
                    </span>
                  </button>
                );
              })}
              {pageRows.length === 0 && (
                <div className="sidebar-peek-empty">当前分区暂无页面</div>
              )}
            </div>
          )}
        </div>

        <div className="sidebar-peek-footer">
          {!demoMode ? (
            <button
              type="button"
              className="sidebar-peek-new-btn"
              onClick={() => {
                createPage();
                setActiveTab('pages');
              }}
            >
              <FluentIcon icon={Add24Regular} size={13} />
              <span>新建页面</span>
            </button>
          ) : (
            <span />
          )}
          <div className="sidebar-peek-footer-actions">
            {!demoMode && (
              <button
                type="button"
                className={`icon-btn xs ${mindmapOpen ? 'is-active' : ''}`}
                title="分区导图 (Ctrl+M)"
                aria-label="切换分区导图"
                onClick={() => {
                  clearTimers();
                  setPeekOpen(false);
                  toggleMindmap();
                }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2.5" y="9.5" width="5.5" height="5" rx="1.4" />
                  <rect x="16" y="4" width="5.5" height="4.6" rx="1.4" />
                  <rect x="16" y="15.4" width="5.5" height="4.6" rx="1.4" />
                  <path d="M8 12h3.5c1.5 0 1.5-5.7 4.5-5.7" />
                  <path d="M8 12h3.5c1.5 0 1.5 5.7 4.5 5.7" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className={`icon-btn xs ${galleryOpen ? 'is-active' : ''}`}
              title="图片画廊"
              aria-label="切换图片画廊"
              onClick={() => {
                clearTimers();
                setPeekOpen(false);
                toggleGallery();
              }}
            >
              <FluentIcon icon={ImageMultiple24Regular} size={14} />
            </button>
            <button
              type="button"
              className="icon-btn xs"
              title="回收站"
              aria-label="打开回收站"
              onClick={() => {
                clearTimers();
                setPeekOpen(false);
                toggleTrash(true);
              }}
            >
              <FluentIcon icon={Delete24Regular} size={14} />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
