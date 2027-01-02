import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Add24Regular,
  ArrowSort24Regular,
  BookmarkAdd24Regular,
  CalendarAdd24Regular,
  ChevronDown24Regular,
  ChevronRight24Regular,
  Clock24Regular,
  Copy24Regular,
  Delete24Regular,
  Dismiss24Regular,
  Flash24Regular,
  Image24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  Pin24Filled,
  Pin24Regular,
  PinOff24Regular,
  MoreHorizontal24Regular,
  Organization24Regular,
  Star24Filled,
  Star24Regular,
  TextIndentIncreaseLtr24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { InlineEdit } from '../../shared/ui/InlineEdit';
import { blockToText } from '../../blocks';
import { isTauriRuntime, tauriInvoke } from '../../platform';
import { isPageLocked } from '../../security';
import type { Page } from '../../types';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import {
  extractTemplateFromPage,
  saveCustomTemplateAsync,
} from '../../pageTemplates';
import { ExportContextSubmenu } from './ExportContextSubmenu';
import { PageMoveContextSubmenu } from './MoveContextSubmenu';
import './NavigationPanels.css';

type DropPosition = 'before' | 'after' | 'inside';

const blockTextCache = new WeakMap<object, string>();
function cachedBlockText(block: import('../../types').Block): string {
  const hit = blockTextCache.get(block);
  if (hit !== undefined) return hit;
  const text = blockToText(block);
  blockTextCache.set(block, text);
  return text;
}

const ORDER_MIME = 'application/x-mynote-page-reorder';
const LINK_MIME = 'application/x-mynote-page';
const BATCH_MIME = 'application/x-mynote-pages-batch';

type PageSortMode = 'manual' | 'updated' | 'created' | 'title';
type PageSortDir = 'asc' | 'desc';
const PAGE_SORT_KEY = 'xingyuenote_page_sort_v1';
const PAGE_SORT_DIR_KEY = 'xingyuenote_page_sort_dir_v1';

function defaultDirForSort(mode: PageSortMode): PageSortDir {
  return mode === 'updated' || mode === 'created' ? 'desc' : 'asc';
}

function buildTree(
  pages: Page[],
  sortMode: PageSortMode = 'manual',
  sortDir: PageSortDir = defaultDirForSort(sortMode),
): Map<string | null, Page[]> {
  const map = new Map<string | null, Page[]>();
  for (const page of pages) {
    const key = page.parentId ?? null;
    const bucket = map.get(key);
    if (bucket) bucket.push(page);
    else map.set(key, [page]);
  }
  const sign = sortDir === 'asc' ? 1 : -1;
  for (const bucket of map.values()) {
    bucket.sort((a, b) => {
      const aPin = a.pinned ? 1 : 0;
      const bPin = b.pinned ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      if (aPin && bPin && (a.pinnedAt ?? 0) !== (b.pinnedAt ?? 0)) {
        return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
      }
      if (sortMode === 'updated') return (a.updatedAt - b.updatedAt) * sign;
      if (sortMode === 'created') return (a.createdAt - b.createdAt) * sign;
      if (sortMode === 'title') return (a.title || '').localeCompare(b.title || '', 'zh-CN') * sign;
      return (a.order - b.order) * sign;
    });
  }
  return map;
}

export function PagesPanel() {
  const pages = useStore((s) => s.pages);
  const notebooks = useStore((s) => s.notebooks);
  const blocks = useStore((s) => s.blocks);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const currentPageId = useStore((s) => s.currentPageId);
  const selectPage = useStore((s) => s.selectPage);
  const createPage = useStore((s) => s.createPage);
  const createSubPage = useStore((s) => s.createSubPage);
  const setPageCollapsed = useStore((s) => s.setPageCollapsed);
  const movePage = useStore((s) => s.movePage);
  const movePages = useStore((s) => s.movePages);
  const renamePage = useStore((s) => s.renamePage);
  const deletePage = useStore((s) => s.deletePage);
  const deletePages = useStore((s) => s.deletePages);
  const setPagesFavorite = useStore((s) => s.setPagesFavorite);
  const togglePagePin = useStore((s) => s.togglePagePin);
  const setPagesPinned = useStore((s) => s.setPagesPinned);
  const duplicatePage = useStore((s) => s.duplicatePage);
  const demoMode = useStore((s) => s.demoMode);
  const graphOpen = useStore((s) => s.graphOpen);
  const toggleGraph = useStore((s) => s.toggleGraph);
  const galleryOpen = useStore((s) => s.galleryOpen);
  const toggleGallery = useStore((s) => s.toggleGallery);
  const mindmapOpen = useStore((s) => s.mindmapOpen);
  const toggleMindmap = useStore((s) => s.toggleMindmap);
  const trashOpen = useStore((s) => s.trashOpen);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const trashCount = useStore((s) => s.trash.length);

  const [menuFor, setMenuFor] = useState<{ id: string; x: number; y: number } | null>(null);
  const [blankMenu, setBlankMenu] = useState<{ x: number; y: number } | null>(null);
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string; position: DropPosition } | null>(null);
  const draggingIdsRef = useRef<string[]>([]);
  const [viewMode, setViewMode] = useState<'all' | 'favorites'>('all');
  const [sortMode, setSortMode] = useState<PageSortMode>(() => {
    try {
      const saved = localStorage.getItem(PAGE_SORT_KEY);
      if (saved === 'updated' || saved === 'created' || saved === 'title') return saved;
    } catch { /* ignore */ }
    return 'manual';
  });
  const [sortDir, setSortDir] = useState<PageSortDir>(() => {
    try {
      const savedDir = localStorage.getItem(PAGE_SORT_DIR_KEY);
      if (savedDir === 'asc' || savedDir === 'desc') return savedDir;
      const savedMode = localStorage.getItem(PAGE_SORT_KEY) as PageSortMode | null;
      if (savedMode === 'updated' || savedMode === 'created' || savedMode === 'title' || savedMode === 'manual') {
        return defaultDirForSort(savedMode);
      }
    } catch { /* ignore */ }
    return 'asc';
  });
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const toggleFavorite = useStore((s) => s.toggleFavorite);
  const openDailyNote = useStore((s) => s.openDailyNote);
  const openQuickNote = useStore((s) => s.openQuickNote);
  const sections = useStore((s) => s.sections);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const openLockPrompt = useStore((s) => s.openLockPrompt);
  const lockTarget = useStore((s) => s.lockTarget);
  const historyPageId = useStore((s) => s.historyPageId);
  const historyRevisions = useStore((s) => s.historyRevisions);
  const selectedRevisionId = useStore((s) => s.selectedRevisionId);
  const selectHistoryRevision = useStore((s) => s.selectHistoryRevision);
  const closeHistoryPage = useStore((s) => s.closeHistoryPage);

  const list = useMemo(
    () => pages.filter((p) => p.sectionId === currentSectionId),
    [pages, currentSectionId],
  );
  const tree = useMemo(() => buildTree(list, sortMode, sortDir), [list, sortMode, sortDir]);

  const visiblePageIds = useMemo(() => {
    const out: string[] = [];
    const walk = (parentId: string | null) => {
      const bucket = tree.get(parentId) ?? [];
      for (const page of bucket) {
        out.push(page.id);
        if (!page.collapsed) walk(page.id);
      }
    };
    walk(null);
    return out;
  }, [tree]);

  useEffect(() => {
    setSelectedPageIds([]);
    setSelectionAnchorId(null);
  }, [currentSectionId, viewMode]);

  useEffect(() => {
    if (selectedPageIds.length === 0) return;
    const validIds = new Set(viewMode === 'favorites' ? favoritePageIds : list.map((p) => p.id));
    setSelectedPageIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [list, favoritePageIds, viewMode, selectedPageIds.length]);

  useEffect(() => {
    if (selectedPageIds.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedPageIds([]);
        setSelectionAnchorId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedPageIds.length]);

  const clearMultiSelect = () => {
    setSelectedPageIds([]);
    setSelectionAnchorId(null);
  };

  const requestDeletePagesFromKeyboard = async (page: Page) => {
    if (demoMode || useStore.getState().readMode) return;
    if (selectedPageIds.length > 1 && selectedPageIds.includes(page.id)) {
      const ids = [...selectedPageIds];
      if (await confirmDialog({
        title: '批量删除页面',
        message: `将选中的 ${ids.length} 篇页面（含其子页面）移至回收站？已锁定的页面将自动跳过。`,
        confirmLabel: '删除',
      })) {
        await deletePages(ids);
        clearMultiSelect();
      }
      return;
    }
    if (await confirmDialog({
      title: '删除页面',
      message: `删除页面「${page.title}」及其所有子页面？`,
      confirmLabel: '删除',
    })) {
      deletePage(page.id);
    }
  };

  const handlePageSelect = (
    event: React.MouseEvent | React.KeyboardEvent,
    pageId: string,
    orderedIds: string[],
  ) => {
    const isShift = event.shiftKey;
    const isToggle = event.ctrlKey || event.metaKey;

    if (isShift) {
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      const anchorId = selectionAnchorId && orderedIds.includes(selectionAnchorId)
        ? selectionAnchorId
        : (currentPageId && orderedIds.includes(currentPageId) ? currentPageId : pageId);
      const start = orderedIds.indexOf(anchorId);
      const end = orderedIds.indexOf(pageId);
      if (start !== -1 && end !== -1) {
        const [lo, hi] = start <= end ? [start, end] : [end, start];
        const range = orderedIds.slice(lo, hi + 1);
        setSelectedPageIds(isToggle ? Array.from(new Set([...selectedPageIds, ...range])) : range);
      } else {
        setSelectedPageIds([pageId]);
      }
      if (!selectionAnchorId || !orderedIds.includes(selectionAnchorId)) {
        setSelectionAnchorId(anchorId);
      }
      return;
    }

    if (isToggle) {
      event.preventDefault();
      setSelectedPageIds((prev) => {
        const base = prev.length > 0 ? prev : (currentPageId && orderedIds.includes(currentPageId) ? [currentPageId] : []);
        return base.includes(pageId) ? base.filter((id) => id !== pageId) : [...base, pageId];
      });
      setSelectionAnchorId(pageId);
      return;
    }

    clearMultiSelect();
    setSelectionAnchorId(pageId);
    selectPage(pageId);
  };

  const deferredBlocks = useDeferredValue(blocks);
  const previews = useMemo(() => {
    const map = new Map<string, string>();
    const sectionById = new Map(sections.map((s) => [s.id, s]));
    const listIds = new Set(list.map((p) => p.id));
    const blocksByPage = new Map<string, typeof deferredBlocks>();
    for (const b of deferredBlocks) {
      if (!listIds.has(b.pageId)) continue;
      const arr = blocksByPage.get(b.pageId);
      if (arr) arr.push(b);
      else blocksByPage.set(b.pageId, [b]);
    }
    for (const page of list) {
      if (isPageLocked(page, sectionById.get(page.sectionId), unlockedIds)) {
        map.set(page.id, '已设置访问密码锁');
        continue;
      }
      const pageBlocks = (blocksByPage.get(page.id) ?? []).slice().sort((a, b) => a.y - b.y || a.x - b.x);
      map.set(page.id, pageBlocks.map(cachedBlockText).join(' ').replace(/\s+/g, ' ').trim());
    }
    return map;
  }, [list, deferredBlocks, sections, unlockedIds]);

  const favoritePages = useMemo(() => {
    const sectionById = new Map(sections.map((s) => [s.id, s]));
    const notebookById = new Map(notebooks.map((n) => [n.id, n]));
    return favoritePageIds
      .map((id) => pages.find((p) => p.id === id))
      .filter((p): p is Page => Boolean(p))
      .map((page) => {
        const section = sectionById.get(page.sectionId);
        return {
          page,
          section,
          notebook: section ? notebookById.get(section.notebookId) : undefined,
        };
      });
  }, [favoritePageIds, pages, sections, notebooks]);

  const siblingsOf = (page: Page): Page[] =>
    list
      .filter((p) => (p.parentId ?? null) === (page.parentId ?? null) && p.sectionId === page.sectionId)
      .sort((a, b) => a.order - b.order);

  const orderedSelectionIds = useMemo(() => {
    if (selectedPageIds.length <= 1) return selectedPageIds;
    const orderSource = viewMode === 'favorites'
      ? favoritePages.map((item) => item.page.id)
      : visiblePageIds;
    const rank = new Map(orderSource.map((id, idx) => [id, idx]));
    return [...selectedPageIds].sort((a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER));
  }, [selectedPageIds, viewMode, favoritePages, visiblePageIds]);

  const isTargetBlockedByDrag = (targetId: string, draggedIds: string[]): boolean => {
    if (draggedIds.length === 0) return false;
    const draggedSet = new Set(draggedIds);
    if (draggedSet.has(targetId)) return true;
    const byId = new Map(pages.map((p) => [p.id, p]));
    let cur = byId.get(targetId)?.parentId ?? null;
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) {
      if (draggedSet.has(cur)) return true;
      guard.add(cur);
      cur = byId.get(cur)?.parentId ?? null;
    }
    return false;
  };

  const handleDrop = (event: React.DragEvent, target: Page, position: DropPosition) => {
    event.preventDefault();
    event.stopPropagation();
    setDropHint(null);
    const draggedId = event.dataTransfer.getData(ORDER_MIME);
    const batchRaw = event.dataTransfer.getData(BATCH_MIME);
    const fallbackIds = draggingIdsRef.current;
    draggingIdsRef.current = [];

    let dragIds: string[] = [];
    if (batchRaw) {
      try {
        const parsed = JSON.parse(batchRaw) as unknown;
        if (Array.isArray(parsed)) {
          dragIds = parsed.filter((id): id is string => typeof id === 'string');
        }
      } catch { /* fall back */ }
    }
    if (dragIds.length === 0 && draggedId) {
      dragIds = fallbackIds.length > 1 && fallbackIds.includes(draggedId) ? fallbackIds : [draggedId];
    }
    if (dragIds.length === 0 || isTargetBlockedByDrag(target.id, dragIds)) return;

    if (position === 'inside') {
      const dragSet = new Set(dragIds);
      const children = list.filter((p) => (p.parentId ?? null) === target.id && !dragSet.has(p.id));
      if (dragIds.length > 1) {
        const moved = movePages({
          pageIds: dragIds,
          targetSectionId: target.sectionId,
          targetParentId: target.id,
          index: children.length,
        });
        if (moved > 0) setPageCollapsed(target.id, false);
      } else {
        const ok = movePage({
          pageId: dragIds[0],
          targetSectionId: target.sectionId,
          targetParentId: target.id,
          index: children.length,
        });
        if (ok) setPageCollapsed(target.id, false);
      }
      return;
    }

    const effectiveSortMode = sortMode;
    if (effectiveSortMode !== 'manual') {
      setSortMode('manual');
      try { localStorage.setItem(PAGE_SORT_KEY, 'manual'); } catch { /* ignore */ }
      useStore.getState().notify('已切换为手动拖动排序');
    }

    // Collect all dragged roots + subtrees so sibling index calculation stays exact
    const excluded = new Set(dragIds);
    const queue = [...dragIds];
    while (queue.length > 0) {
      const cur = queue.shift() as string;
      for (const candidate of list) {
        if (candidate.parentId === cur && !excluded.has(candidate.id)) {
          excluded.add(candidate.id);
          queue.push(candidate.id);
        }
      }
    }

    const siblings = siblingsOf(target).filter((p) => !excluded.has(p.id));
    const targetIndex = siblings.findIndex((p) => p.id === target.id);
    if (targetIndex === -1) return;

    const isManualDesc = effectiveSortMode === 'manual' && sortDir === 'desc';
    const index = isManualDesc
      ? (position === 'before' ? targetIndex + 1 : targetIndex)
      : (position === 'before' ? targetIndex : targetIndex + 1);

    if (dragIds.length > 1) {
      const idsForOrder = isManualDesc ? [...dragIds].reverse() : dragIds;
      movePages({
        pageIds: idsForOrder,
        targetSectionId: target.sectionId,
        targetParentId: target.parentId ?? null,
        index: Math.max(0, index),
      });
    } else {
      movePage({
        pageId: dragIds[0],
        targetSectionId: target.sectionId,
        targetParentId: target.parentId ?? null,
        index: Math.max(0, index),
      });
    }
  };

  const handleDragOver = (event: React.DragEvent, target: Page) => {
    if (!event.dataTransfer.types.includes(ORDER_MIME)) return;
    if (isTargetBlockedByDrag(target.id, draggingIdsRef.current)) {
      setDropHint((current) => (current?.id === target.id ? null : current));
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
    const position: DropPosition = ratio < 0.33 ? 'before' : ratio > 0.67 ? 'after' : 'inside';
    setDropHint((current) =>
      current && current.id === target.id && current.position === position
        ? current
        : { id: target.id, position },
    );
  };

  const renderRow = (page: Page, depth: number): React.ReactNode => {
    const children = tree.get(page.id) ?? [];
    const hasChildren = children.length > 0;
    const preview = previews.get(page.id) ?? '';
    const hint = dropHint?.id === page.id ? dropHint.position : null;

    return (
      <div key={page.id} role="none">
        <div
          className={`page-card ${page.id === currentPageId ? 'is-active' : ''} ${selectedPageIds.includes(page.id) ? 'is-multi-selected' : ''} ${
            hint ? `drop-${hint}` : ''
          }`}
          role="treeitem"
          tabIndex={0}
          aria-current={page.id === currentPageId ? 'page' : undefined}
          aria-selected={page.id === currentPageId || selectedPageIds.includes(page.id)}
          aria-level={depth + 1}
          aria-expanded={hasChildren ? !page.collapsed : undefined}
          aria-label={`页面：${page.title}${favoritePageIds.includes(page.id) ? '（已收藏）' : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          draggable
          title={preview ? `${page.title}\n${preview.slice(0, 120)}` : page.title}
          onDragStart={(event) => {
            event.dataTransfer.setData(ORDER_MIME, page.id);
            event.dataTransfer.setData(LINK_MIME, page.id);
            if (selectedPageIds.length > 1 && selectedPageIds.includes(page.id)) {
              const orderedBatch = orderedSelectionIds.filter((id) => list.some((p) => p.id === id));
              draggingIdsRef.current = orderedBatch;
              event.dataTransfer.setData(BATCH_MIME, JSON.stringify(orderedBatch));
            } else {
              draggingIdsRef.current = [page.id];
            }
            event.dataTransfer.effectAllowed = 'copyMove';
          }}
          onDragEnd={() => {
            draggingIdsRef.current = [];
            setDropHint(null);
          }}
          onDragOver={(event) => handleDragOver(event, page)}
          onDragLeave={() => setDropHint((current) => (current?.id === page.id ? null : current))}
          onDrop={(event) => handleDrop(event, page, hint ?? 'after')}
          onClick={(event) => {
            if (!(event.target as HTMLElement).closest('button, input')) {
              event.currentTarget.focus({ preventScroll: true });
            }
            handlePageSelect(event, page.id, viewMode === 'favorites' ? favoritePages.map((item) => item.page.id) : visiblePageIds);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setMenuFor({ id: page.id, x: event.clientX, y: event.clientY });
          }}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
              event.preventDefault();
              event.stopPropagation();
              void requestDeletePagesFromKeyboard(page);
              return;
            }
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              handlePageSelect(event, page.id, visiblePageIds);
            } else if (event.key === 'Tab') {
              event.preventDefault();
              if (event.shiftKey) {
                if (page.parentId) {
                  const parent = list.find((p) => p.id === page.parentId);
                  if (parent) {
                    const grandSiblings = list.filter((p) => (p.parentId ?? null) === (parent.parentId ?? null) && p.id !== page.id).sort((a, b) => a.order - b.order);
                    const pIdx = grandSiblings.findIndex((p) => p.id === parent.id);
                    movePage({
                      pageId: page.id,
                      targetSectionId: page.sectionId,
                      targetParentId: parent.parentId ?? null,
                      index: pIdx >= 0 ? pIdx + 1 : grandSiblings.length,
                    });
                  }
                }
              } else {
                const siblings = tree.get(page.parentId ?? null) ?? [];
                const idx = siblings.findIndex((p) => p.id === page.id);
                if (idx > 0) {
                  const prevSibling = siblings[idx - 1];
                  const nextChildren = tree.get(prevSibling.id) ?? [];
                  movePage({
                    pageId: page.id,
                    targetSectionId: page.sectionId,
                    targetParentId: prevSibling.id,
                    index: nextChildren.length,
                  });
                  setPageCollapsed(prevSibling.id, false);
                }
              }
            }
          }}
        >
          <button
            className={`page-twisty ${hasChildren ? '' : 'is-hidden'}`}
            title={page.collapsed ? '展开子页面' : '收起子页面'}
            aria-label={`${page.collapsed ? '展开' : '收起'}“${page.title}”的子页面`}
            aria-expanded={hasChildren ? !page.collapsed : undefined}
            disabled={!hasChildren}
            onClick={(event) => {
              event.stopPropagation();
              if (hasChildren) setPageCollapsed(page.id, !page.collapsed);
            }}
          >
            <FluentIcon icon={page.collapsed ? ChevronRight24Regular : ChevronDown24Regular} size={13} />
          </button>

          <InlineEdit
            className="page-card-title"
            inputClassName="page-card-title-input"
            value={page.title}
            onCommit={(v) => renamePage(page.id, v)}
          />

          {page.pinned && (
            <span className="page-pin-badge" title="已置顶" aria-label="已置顶">
              <FluentIcon icon={Pin24Filled} size={11} />
            </span>
          )}

          {page.lockHash && (
            <span
              className="page-lock-badge"
              title={unlockedIds.includes(page.id) ? '已临时解锁（右键可立即锁定）' : '页面已访问锁定'}
              aria-label={unlockedIds.includes(page.id) ? '已解锁' : '已锁定'}
            >
              <FluentIcon icon={unlockedIds.includes(page.id) ? LockOpen24Regular : LockClosed24Regular} size={11} />
            </span>
          )}

          {favoritePageIds.includes(page.id) && (
            <span
              className="page-favorite-badge"
              title="已收藏（右键可取消收藏）"
              aria-label="已收藏"
            >
              <FluentIcon icon={Star24Filled} size={11} />
            </span>
          )}

          <button
            className="icon-btn xs page-menu-btn"
            title="更多"
            aria-label={`“${page.title}”更多操作`}
            aria-haspopup="menu"
            aria-expanded={menuFor?.id === page.id}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setMenuFor((current) =>
                current?.id === page.id
                  ? null
                  : { id: page.id, x: rect.left, y: rect.bottom + 4 },
              );
            }}
          >
            <FluentIcon icon={MoreHorizontal24Regular} size={14} />
          </button>
        </div>

        {page.id === historyPageId && (
          <div className="page-history-inline" role="region" aria-label="页面版本列表" style={{ marginLeft: 14 + depth * 14 }}>
            <div className="page-history-inline-head">
              <span><FluentIcon icon={Clock24Regular} size={12} /> 历史版本 ({historyRevisions.length})</span>
              <button
                type="button"
                className="icon-btn xs"
                title="关闭版本历史"
                aria-label="关闭版本历史"
                onClick={(e) => { e.stopPropagation(); closeHistoryPage(); }}
              >
                <FluentIcon icon={Dismiss24Regular} size={12} />
              </button>
            </div>
            {historyRevisions.length === 0 ? (
              <div className="page-history-inline-empty">暂无历史版本</div>
            ) : (
              <div className="page-history-inline-list">
                {historyRevisions.map((rev, idx) => {
                  const isActive = (selectedRevisionId ?? historyRevisions[0]?.id) === rev.id;
                  const dt = new Date(rev.createdAt);
                  const dateStr = `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
                  const snippet = [...rev.snapshot.blocks]
                    .sort((a, b) => a.y - b.y || a.x - b.x)
                    .map(blockToText)
                    .join(' ')
                    .replace(/\s+/g, ' ')
                    .trim() || '空白页面';
                  return (
                    <button
                      type="button"
                      key={rev.id}
                      className={`page-history-inline-item ${isActive ? 'is-active' : ''}`}
                      aria-pressed={isActive}
                      onClick={(e) => { e.stopPropagation(); selectHistoryRevision(rev.id); }}
                    >
                      <span className="page-history-inline-date">
                        <strong>{dateStr}</strong>
                        {idx === 0 && <span className="page-history-inline-badge">最新</span>}
                      </span>
                      <span className="page-history-inline-snippet">{snippet.slice(0, 36)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {hasChildren && !page.collapsed && children.map((child) => renderRow(child, depth + 1))}
      </div>
    );
  };

  const topLevel = tree.get(null) ?? [];
  const foldableParentPages = useMemo(() => {
    const parentIds = new Set(list.map((p) => p.parentId).filter(Boolean));
    return list.filter((p) => parentIds.has(p.id));
  }, [list]);
  const allCollapsed = foldableParentPages.length > 0 && foldableParentPages.every((p) => p.collapsed);

  const handleToggleAllCollapsed = () => {
    if (foldableParentPages.length === 0) return;
    const nextCollapsed = !allCollapsed;
    for (const p of foldableParentPages) {
      if (Boolean(p.collapsed) !== nextCollapsed) {
        setPageCollapsed(p.id, nextCollapsed);
      }
    }
  };

  return (
    <aside className="pages-panel" aria-label="页面导航">
      <div className="panel-head">
        <button type="button" className="page-add-block" title="新建页面" aria-label="新建页面" onClick={() => createPage()}>
          <span className="page-add-block-icon"><FluentIcon icon={Add24Regular} size={13} /></span>
          <span>新建页面</span>
        </button>
        <button
          type="button"
          className="icon-btn xs"
          title="新建每日笔记（以今日日期命名）"
          aria-label="新建每日笔记"
          onClick={() => openDailyNote()}
        >
          <FluentIcon icon={CalendarAdd24Regular} size={14} />
        </button>
        {!demoMode && (
          <button
            type="button"
            className={`icon-btn xs pages-mindmap-trigger ${mindmapOpen ? 'is-active' : ''}`}
            title="分区导图抽屉 (Ctrl+M)"
            aria-label="切换分区导图"
            aria-pressed={mindmapOpen}
            onClick={() => toggleMindmap()}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="2.5" y="9.5" width="5.5" height="5" rx="1.4" />
              <rect x="16" y="4" width="5.5" height="4.6" rx="1.4" />
              <rect x="16" y="15.4" width="5.5" height="4.6" rx="1.4" />
              <path d="M8 12h3.5c1.5 0 1.5-5.7 4.5-5.7" />
              <path d="M8 12h3.5c1.5 0 1.5 5.7 4.5 5.7" />
            </svg>
          </button>
        )}
        <div className="panel-head-actions">
          {viewMode === 'all' && foldableParentPages.length > 0 && (
            <button
              type="button"
              className={`icon-btn xs pages-fold-btn ${allCollapsed ? 'is-active' : ''}`}
              title={allCollapsed ? '展开本分区所有页面' : '折叠本分区所有页面'}
              aria-label={allCollapsed ? '展开本分区所有页面' : '折叠本分区所有页面'}
              onClick={handleToggleAllCollapsed}
            >
              {allCollapsed ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m7 9 5-5 5 5" />
                  <path d="m7 15 5 5 5-5" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m7 4 5 5 5-5" />
                  <path d="m7 20 5-5 5 5" />
                </svg>
              )}
            </button>
          )}
          {viewMode === 'all' && (
            <button
              type="button"
              className={`pages-sort-btn ${sortMode !== 'manual' || sortDir !== 'asc' ? 'is-active' : ''}`}
              title={`页面排序（当前：${sortMode === 'manual' ? '手动顺序' : sortMode === 'updated' ? '修改时间' : sortMode === 'created' ? '创建时间' : '标题'} · ${sortDir === 'asc' ? '正序' : '倒序'}）`}
              aria-label="页面排序"
              aria-haspopup="menu"
              aria-expanded={Boolean(sortMenu)}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setSortMenu((cur) => (cur ? null : { x: rect.left, y: rect.bottom + 4 }));
              }}
            >
              <FluentIcon icon={ArrowSort24Regular} size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="pages-view-tabs" role="tablist" aria-label="页面视图">
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'all'}
          className={`pages-view-tab ${viewMode === 'all' ? 'is-active' : ''}`}
          onClick={() => setViewMode('all')}
        >
          本分区
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'favorites'}
          className={`pages-view-tab ${viewMode === 'favorites' ? 'is-active' : ''}`}
          onClick={() => setViewMode('favorites')}
        >
          <FluentIcon icon={Star24Regular} filledIcon={Star24Filled} active={viewMode === 'favorites'} size={13} />
          <span>收藏</span>
          {favoritePages.length > 0 && (
            <span className="pages-view-tab-count">{favoritePages.length}</span>
          )}
        </button>
      </div>

      {sortMenu && (
        <ContextMenu x={sortMenu.x} y={sortMenu.y} onClose={() => setSortMenu(null)}>
          {([
            ['manual', '手动拖动排序（新页在末尾）'],
            ['updated', '按修改时间'],
            ['created', '按创建时间'],
            ['title', '按标题'],
          ] as const).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="menuitemradio"
              aria-checked={sortMode === mode}
              className={`menu-item ${sortMode === mode ? 'is-active' : ''}`}
              onClick={() => {
                const nextDir = sortMode === mode ? (sortDir === 'asc' ? 'desc' : 'asc') : defaultDirForSort(mode);
                setSortMode(mode);
                setSortDir(nextDir);
                try {
                  localStorage.setItem(PAGE_SORT_KEY, mode);
                  localStorage.setItem(PAGE_SORT_DIR_KEY, nextDir);
                } catch { /* ignore */ }
                setSortMenu(null);
              }}
            >
              <span style={{ display: 'inline-block', width: 16 }}>{sortMode === mode ? '✓' : ''}</span>
              {label}
            </button>
          ))}
          <div className="menu-divider" role="separator" />
          {([
            ['asc', sortMode === 'title' ? '正序（A → Z）' : sortMode === 'manual' ? '正序（新页在底）' : '正序（从早到晚）'],
            ['desc', sortMode === 'title' ? '倒序（Z → A）' : sortMode === 'manual' ? '倒序（新页在顶）' : '倒序（从新到旧）'],
          ] as const).map(([dir, label]) => (
            <button
              key={dir}
              type="button"
              role="menuitemradio"
              aria-checked={sortDir === dir}
              className={`menu-item ${sortDir === dir ? 'is-active' : ''}`}
              onClick={() => {
                setSortDir(dir);
                try { localStorage.setItem(PAGE_SORT_DIR_KEY, dir); } catch { /* ignore */ }
                setSortMenu(null);
              }}
            >
              <span style={{ display: 'inline-block', width: 16 }}>{sortDir === dir ? '✓' : ''}</span>
              {label}
            </button>
          ))}
        </ContextMenu>
      )}

      {viewMode === 'favorites' ? (
        <div className="panel-scroll favorites-scroll" aria-label="收藏页面列表">
          {favoritePages.length === 0 ? (
            <p className="panel-empty">还没有收藏页面，右键页面选择「收藏页面」即可添加到全局收藏。</p>
          ) : (
            favoritePages.map(({ page, section, notebook }) => {
              const locked = isPageLocked(page, section, unlockedIds);
              return (
                <div
                  key={page.id}
                  className={`page-card favorite-item ${page.id === currentPageId ? 'is-active' : ''} ${selectedPageIds.includes(page.id) ? 'is-multi-selected' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={(event) => {
                    if (!(event.target as HTMLElement).closest('button, input')) {
                      event.currentTarget.focus({ preventScroll: true });
                    }
                    handlePageSelect(event, page.id, viewMode === 'favorites' ? favoritePages.map((item) => item.page.id) : visiblePageIds);
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
                      e.preventDefault();
                      e.stopPropagation();
                      void requestDeletePagesFromKeyboard(page);
                      return;
                    }
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handlePageSelect(e, page.id, favoritePages.map((item) => item.page.id)); }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setMenuFor({ id: page.id, x: event.clientX, y: event.clientY });
                  }}
                >
                  <FluentIcon icon={Star24Filled} size={13} className="favorite-item-star" />
                  <div className="favorite-item-body">
                    <span className="page-card-title">{page.title || '无标题页面'}</span>
                    <span className="favorite-item-meta">
                      {notebook?.name ? `${notebook.name} / ` : ''}{section?.name ?? '未知分节'}
                      {locked ? ' · 已锁定' : ''}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div
          className="panel-scroll"
          role="tree"
          aria-label="页面列表"
          onContextMenu={(event) => {
            if ((event.target as HTMLElement).closest('.page-card')) return;
            event.preventDefault();
            event.stopPropagation();
            setMenuFor(null);
            setBlankMenu({ x: event.clientX, y: event.clientY });
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropHint(null);
          }}
        >
          {topLevel.map((page) => renderRow(page, 0))}
          {list.length === 0 && (currentSectionId ? (
            <p className="panel-empty">这个分节还没有页面。</p>
          ) : (
            <div className="panel-empty">
              <p>这个笔记本还没有分节。</p>
              <button className="btn compact" type="button" onClick={() => useStore.getState().createSection()}>
                <FluentIcon icon={Add24Regular} size={14} /> 新建分节
              </button>
            </div>
          ))}
        </div>
      )}

      {menuFor && (() => {
        const page = pages.find((p) => p.id === menuFor.id);
        if (!page) return null;
        if (selectedPageIds.length > 1 && selectedPageIds.includes(page.id)) {
          const batchIds = orderedSelectionIds;
          const batchPages = batchIds
            .map((id) => pages.find((p) => p.id === id))
            .filter((p): p is Page => Boolean(p));
          const allFav = batchPages.every((p) => favoritePageIds.includes(p.id));
          const allPin = batchPages.every((p) => Boolean(p.pinned));
          return (
            <ContextMenu
              x={menuFor.x}
              y={menuFor.y}
              label="批量页面操作"
              className="page-menu"
              onClose={() => setMenuFor(null)}
            >
              <button
                className="menu-item"
                onClick={() => { setPagesPinned(batchIds, !allPin); setMenuFor(null); }}
              >
                <FluentIcon icon={allPin ? PinOff24Regular : Pin24Regular} size={14} />
                {allPin ? `取消置顶 (${batchPages.length})` : `置顶选中 (${batchPages.length})`}
              </button>
              <button
                className="menu-item"
                onClick={() => { setPagesFavorite(batchIds, !allFav); setMenuFor(null); }}
              >
                <FluentIcon icon={Star24Regular} filledIcon={Star24Filled} active={allFav} size={14} />
                {allFav ? `取消收藏 (${batchPages.length})` : `收藏选中 (${batchPages.length})`}
              </button>
              <PageMoveContextSubmenu
                pageIds={batchIds}
                onMoved={clearMultiSelect}
                onClose={() => setMenuFor(null)}
              />
              <div className="menu-divider" role="separator" />
              <ExportContextSubmenu
                scope="pages"
                pageIds={batchIds}
                onClose={() => setMenuFor(null)}
              />
              <div className="menu-divider" role="separator" />
              <button
                className="menu-item danger"
                onClick={async () => {
                  const ids = [...batchIds];
                  setMenuFor(null);
                  if (await confirmDialog({
                    title: '批量删除页面',
                    message: `将选中的 ${ids.length} 篇页面（含其子页面）移至回收站？已锁定的页面将自动跳过。`,
                    confirmLabel: '删除',
                  })) {
                    await deletePages(ids);
                    clearMultiSelect();
                  }
                }}
              >
                <FluentIcon icon={Delete24Regular} size={14} /> 删除选中 ({batchPages.length})
              </button>
            </ContextMenu>
          );
        }
        return (
          <ContextMenu
            x={menuFor.x}
            y={menuFor.y}
            label="页面操作"
            className="page-menu"
            onClose={() => setMenuFor(null)}
          >
            <button
              className="menu-item"
              onClick={() => {
                createSubPage(page.id);
                setMenuFor(null);
              }}
            >
              <FluentIcon icon={TextIndentIncreaseLtr24Regular} size={14} /> 新建子页面
            </button>
            <button
              className="menu-item"
              onClick={() => { setMenuFor(null); useStore.getState().openInlineHistory(page.id); }}
            >
              <FluentIcon icon={Clock24Regular} size={14} /> 版本历史
            </button>
            <button
              className="menu-item"
              onClick={() => {
                toggleFavorite(page.id);
                setMenuFor(null);
              }}
            >
              <FluentIcon icon={Star24Regular} filledIcon={Star24Filled} active={favoritePageIds.includes(page.id)} size={14} />
              {favoritePageIds.includes(page.id) ? '取消收藏' : '收藏页面'}
            </button>
            <button
              className="menu-item"
              onClick={() => {
                togglePagePin(page.id);
                setMenuFor(null);
              }}
            >
              <FluentIcon icon={page.pinned ? PinOff24Regular : Pin24Regular} size={14} />
              {page.pinned ? '取消置顶' : '置顶页面'}
            </button>
            <button
              className="menu-item"
              onClick={() => {
                useStore.getState().openSplitPage(page.id);
                setMenuFor(null);
              }}
            >
              <FluentIcon icon={Copy24Regular} size={14} /> 右侧分屏对照
            </button>
            <button
              className="menu-item"
              onClick={() => {
                duplicatePage(page.id);
                setMenuFor(null);
              }}
            >
              <FluentIcon icon={Copy24Regular} size={14} /> 创建副本
            </button>
            <PageMoveContextSubmenu
              pageIds={[page.id]}
              onClose={() => setMenuFor(null)}
            />
            <button
              className="menu-item"
              onClick={async () => {
                const state = useStore.getState();
                const section = state.sections.find((s) => s.id === page.sectionId);
                if (isPageLocked(page, section, state.unlockedIds)) {
                  state.notify('请先解锁页面');
                } else {
                  try {
                    const tpl = await saveCustomTemplateAsync(extractTemplateFromPage(page, state.blocks));
                    state.notify(`已保存为模板「${tpl.label}」`);
                  } catch (err) {
                    state.notify(`保存模板失败：${err instanceof Error ? err.message : String(err)}`);
                  }
                }
                setMenuFor(null);
              }}
            >
              <FluentIcon icon={BookmarkAdd24Regular} size={14} /> 保存为模板
            </button>
            <div className="menu-divider" role="separator" />
            <ExportContextSubmenu
              scope="page"
              pageId={page.id}
              onClose={() => setMenuFor(null)}
            />
            <div className="menu-divider" role="separator" />
            {page.lockHash ? (
              <>
                {unlockedIds.includes(page.id) && (
                  <button
                    className="menu-item"
                    onClick={() => { lockTarget(page.id); setMenuFor(null); }}
                  >
                    <FluentIcon icon={LockClosed24Regular} size={14} /> 立即锁定页面
                  </button>
                )}
                <button
                  className="menu-item"
                  onClick={() => { openLockPrompt({ kind: 'page', id: page.id, mode: 'clear' }); setMenuFor(null); }}
                >
                  <FluentIcon icon={LockOpen24Regular} size={14} /> 移除密码保护
                </button>
              </>
            ) : (
              <button
                className="menu-item"
                onClick={() => { openLockPrompt({ kind: 'page', id: page.id, mode: 'set' }); setMenuFor(null); }}
              >
                <FluentIcon icon={LockClosed24Regular} size={14} /> 设置密码锁
              </button>
            )}
            <button
              className="menu-item danger"
              onClick={async () => {
                const target = page;
                setMenuFor(null);
                if (await confirmDialog({ title: '删除页面', message: `删除页面「${target.title}」及其所有子页面？`, confirmLabel: '删除' })) {
                  deletePage(target.id);
                }
              }}
            >
              <FluentIcon icon={Delete24Regular} size={14} /> 删除页面
            </button>
          </ContextMenu>
        );
      })()}
      {blankMenu && (
        <ContextMenu
          x={blankMenu.x}
          y={blankMenu.y}
          label="页面面板操作"
          onClose={() => setBlankMenu(null)}
        >
          <button
            className="menu-item"
            onClick={() => {
              createPage();
              setBlankMenu(null);
            }}
          >
            <FluentIcon icon={Add24Regular} size={14} /> 新建页面
          </button>
          <button
            className="menu-item"
            onClick={() => {
              setBlankMenu(null);
              if (isTauriRuntime()) {
                void tauriInvoke('open_quick_capture_window').catch(() => openQuickNote());
              } else {
                openQuickNote();
              }
            }}
          >
            <FluentIcon icon={Flash24Regular} size={14} /> 新建快速笔记（独立悬浮窗）
          </button>
        </ContextMenu>
      )}
      {!demoMode && (
        <div className="pages-panel-footer" aria-label="导航快捷入口">
          <div className="pages-footer-views">
            <button
              type="button"
              className={`pages-footer-item ${graphOpen ? 'is-active' : ''}`}
              title="打开关系图谱"
              aria-label="关系图谱"
              aria-pressed={graphOpen}
              onClick={() => toggleGraph()}
            >
              <span className="pages-footer-left">
                <FluentIcon icon={Organization24Regular} size={14} />
                <span>图谱</span>
              </span>
            </button>
            <button
              type="button"
              className={`pages-footer-item ${galleryOpen ? 'is-active' : ''}`}
              title="以画廊模式浏览所有笔记图片"
              aria-label="图片画廊"
              aria-pressed={galleryOpen}
              onClick={() => toggleGallery()}
            >
              <span className="pages-footer-left">
                <FluentIcon icon={Image24Regular} size={14} />
                <span>画廊</span>
              </span>
            </button>
          </div>
          <div className="pages-footer-utility">
            <button
              type="button"
              className={`pages-footer-item pages-footer-trash ${trashOpen ? 'is-active' : ''} ${trashCount === 0 ? 'is-empty' : 'has-items'}`}
              title={trashCount > 0 ? `打开回收站（${trashCount} 项）` : '回收站（空）'}
              aria-label={trashCount > 0 ? `回收站（${trashCount} 项）` : '回收站（空）'}
              aria-pressed={trashOpen}
              onClick={() => toggleTrash(!trashOpen)}
            >
              <FluentIcon icon={Delete24Regular} size={15} />
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
