import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Add24Regular,
  Copy24Regular,
  Delete24Regular,
  Dismiss24Regular,
  Edit24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  Open24Regular,
  Pin24Filled,
  Pin24Regular,
  PinOff24Regular,
  Star24Filled,
  Star24Regular,
  TextIndentIncreaseLtr24Regular,
  ZoomIn24Regular,
  ZoomOut24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { useStore } from '../../store';
import type { Page, Section } from '../../types';
import './NotebookMindmapPane.css';

interface MindmapNode {
  id: string;
  rawId: string;
  title: string;
  kind: 'section' | 'page';
  color: string;
  section: Section;
  page?: Page;
  children: MindmapNode[];
}

interface EdgePath {
  key: string;
  d: string;
  color: string;
  active: boolean;
}

type DropPos = 'before' | 'into' | 'after';

interface DropTarget {
  kind: 'section' | 'page';
  rawId: string;
  pos: DropPos;
}

function sortPages(pages: Page[]): Page[] {
  return [...pages].sort((a, b) => {
    const aPin = a.pinned ? 1 : 0;
    const bPin = b.pinned ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;
    if (aPin && bPin && (a.pinnedAt ?? 0) !== (b.pinnedAt ?? 0)) {
      return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
    }
    return a.order - b.order;
  });
}

function buildSectionPageNodes(section: Section, allSectionPages: Page[]): MindmapNode[] {
  const byParent = new Map<string | null, Page[]>();
  const validIds = new Set(allSectionPages.map((p) => p.id));
  for (const page of allSectionPages) {
    const parentKey = page.parentId && validIds.has(page.parentId) ? page.parentId : null;
    const bucket = byParent.get(parentKey);
    if (bucket) bucket.push(page);
    else byParent.set(parentKey, [page]);
  }
  for (const [k, bucket] of byParent.entries()) {
    byParent.set(k, sortPages(bucket));
  }

  const visited = new Set<string>();
  const toNodes = (parentId: string | null): MindmapNode[] => {
    const list = byParent.get(parentId) ?? [];
    const out: MindmapNode[] = [];
    for (const page of list) {
      if (visited.has(page.id)) continue;
      visited.add(page.id);
      out.push({
        id: `page:${page.id}`,
        rawId: page.id,
        title: page.title || '无标题页面',
        kind: 'page',
        color: section.color || '#0078D4',
        section,
        page,
        children: toNodes(page.id),
      });
    }
    return out;
  };

  return toNodes(null);
}

function findActivePathIds(root: MindmapNode, targetId: string | null): Set<string> {
  if (!targetId) return new Set();
  const path: string[] = [];
  const dfs = (node: MindmapNode): boolean => {
    path.push(node.id);
    if (node.id === targetId) return true;
    for (const child of node.children) {
      if (dfs(child)) return true;
    }
    path.pop();
    return false;
  };
  dfs(root);
  return new Set(path);
}

function collectDescendantIds(allPages: Page[], rootIds: string[]): Set<string> {
  const set = new Set(rootIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of allPages) {
      if (p.parentId && set.has(p.parentId) && !set.has(p.id)) {
        set.add(p.id);
        changed = true;
      }
    }
  }
  return set;
}

export function NotebookMindmapPane() {
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const currentPageId = useStore((s) => s.currentPageId);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const demoMode = useStore((s) => s.demoMode);

  const selectPage = useStore((s) => s.selectPage);
  const createPage = useStore((s) => s.createPage);
  const createSubPage = useStore((s) => s.createSubPage);
  const renameSection = useStore((s) => s.renameSection);
  const renamePage = useStore((s) => s.renamePage);
  const deletePage = useStore((s) => s.deletePage);
  const deletePages = useStore((s) => s.deletePages);
  const duplicatePage = useStore((s) => s.duplicatePage);
  const setPageCollapsed = useStore((s) => s.setPageCollapsed);
  const togglePagePin = useStore((s) => s.togglePagePin);
  const setPagesPinned = useStore((s) => s.setPagesPinned);
  const toggleFavorite = useStore((s) => s.toggleFavorite);
  const movePages = useStore((s) => s.movePages);
  const toggleMindmap = useStore((s) => s.toggleMindmap);
  const notify = useStore((s) => s.notify);

  const [toolMode, setToolMode] = useState<'select' | 'hand'>('select');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>(() => (currentPageId ? [currentPageId] : []));
  const [transform, setTransform] = useState({ tx: 36, ty: 36, scale: 1 });
  const [animatingTransform, setAnimatingTransform] = useState(false);
  const [panning, setPanning] = useState(false);
  const [marqueeRect, setMarqueeRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [renaming, setRenaming] = useState<{ kind: 'section' | 'page'; id: string; draft: string } | null>(null);
  const [menu, setMenu] = useState<{ node: MindmapNode; x: number; y: number } | null>(null);
  const [edges, setEdges] = useState<EdgePath[]>([]);
  const [draggingIds, setDraggingIds] = useState<string[]>([]);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [dragGhost, setDragGhost] = useState<{ x: number; y: number; label: string; count: number } | null>(null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const transformRef = useRef(transform);
  transformRef.current = transform;

  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;

  const dragJustFinishedRef = useRef(false);
  const panStateRef = useRef<{ startX: number; startY: number; origTx: number; origTy: number } | null>(null);
  const marqueeStateRef = useRef<{
    startX: number;
    startY: number;
    vpRect: DOMRect;
    baseSelected: Set<string>;
    moved: boolean;
  } | null>(null);
  const nodeDragRef = useRef<{
    startX: number;
    startY: number;
    active: boolean;
    draggedIds: string[];
    forbidden: Set<string>;
    label: string;
    dropTarget: DropTarget | null;
  } | null>(null);

  const notebookSections = useMemo(
    () => sections.filter((s) => s.notebookId === currentNotebookId).sort((a, b) => a.order - b.order),
    [sections, currentNotebookId],
  );

  const currentSection = useMemo(
    () => notebookSections.find((s) => s.id === currentSectionId) ?? notebookSections[0] ?? null,
    [notebookSections, currentSectionId],
  );

  const sectionPages = useMemo(
    () => (currentSection ? pages.filter((p) => p.sectionId === currentSection.id) : []),
    [pages, currentSection],
  );

  const sectionPagesRef = useRef(sectionPages);
  sectionPagesRef.current = sectionPages;

  // Keep selectedIds pruned to valid pages in current section
  useEffect(() => {
    const valid = new Set(sectionPages.map((p) => p.id));
    setSelectedIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      if (next.length === 0 && currentPageId && valid.has(currentPageId)) {
        return [currentPageId];
      }
      if (next.length === prev.length && next.every((id, i) => id === prev[i])) return prev;
      return next;
    });
  }, [sectionPages, currentPageId]);

  const rootNode = useMemo<MindmapNode | null>(() => {
    if (!currentSection) return null;
    return {
      id: `sec:${currentSection.id}`,
      rawId: currentSection.id,
      title: currentSection.name || '未命名分区',
      kind: 'section',
      color: currentSection.color || '#0078D4',
      section: currentSection,
      children: buildSectionPageNodes(currentSection, sectionPages),
    };
  }, [currentSection, sectionPages]);

  const activeNodeId = useMemo(() => {
    if (currentPageId && sectionPages.some((p) => p.id === currentPageId)) {
      return `page:${currentPageId}`;
    }
    return rootNode?.id ?? null;
  }, [currentPageId, sectionPages, rootNode]);

  const activePathIds = useMemo(
    () => (rootNode ? findActivePathIds(rootNode, activeNodeId) : new Set<string>()),
    [rootNode, activeNodeId],
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const draggingSet = useMemo(() => new Set(draggingIds), [draggingIds]);

  const foldableParents = useMemo(() => {
    const parentIds = new Set(sectionPages.map((p) => p.parentId).filter(Boolean));
    return sectionPages.filter((p) => parentIds.has(p.id));
  }, [sectionPages]);

  const hasFoldableParents = foldableParents.length > 0;
  const hasAnyCollapsed = foldableParents.some((p) => p.collapsed);

  const fitToView = useCallback((animate = true) => {
    const vp = viewportRef.current;
    const stage = stageRef.current;
    if (!vp || !stage) return;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    const sw = stage.offsetWidth;
    const sh = stage.offsetHeight;
    if (vw < 40 || vh < 40 || sw < 20 || sh < 20) return;

    const padX = 28;
    const padY = 44;
    const scaleX = (vw - padX * 2) / sw;
    const scaleY = (vh - padY * 2) / sh;
    const nextScale = Math.round(Math.max(0.55, Math.min(1.06, Math.min(scaleX, scaleY))) * 100) / 100;
    const nextTx = Math.round((vw - sw * nextScale) / 2);
    const nextTy = Math.round((vh - sh * nextScale) / 2);
    setAnimatingTransform(animate);
    setTransform({ tx: nextTx, ty: nextTy, scale: nextScale });
  }, []);

  const zoomAtPoint = useCallback((nextScale: number, clientX: number, clientY: number, animate = false) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const clamped = Math.max(0.45, Math.min(1.8, Math.round(nextScale * 100) / 100));
    const rect = vp.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const cur = transformRef.current;
    const worldX = (px - cur.tx) / cur.scale;
    const worldY = (py - cur.ty) / cur.scale;
    setAnimatingTransform(animate);
    setTransform({
      scale: clamped,
      tx: px - worldX * clamped,
      ty: py - worldY * clamped,
    });
  }, []);

  // Auto-fit when opening drawer or switching sections
  useEffect(() => {
    const timer = window.setTimeout(() => {
      fitToView(true);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [currentSection?.id, fitToView]);

  const recomputeEdges = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !rootNode) {
      setEdges([]);
      return;
    }
    const stageRect = stage.getBoundingClientRect();
    const scale = transformRef.current.scale || 1;
    const nextEdges: EdgePath[] = [];

    const walk = (parent: MindmapNode) => {
      if (parent.kind === 'page' && parent.page?.collapsed) return;
      const parentEl = stage.querySelector<HTMLElement>(`[data-mm-id="${CSS.escape(parent.id)}"]`);
      if (!parentEl) return;
      const pr = parentEl.getBoundingClientRect();
      const x1 = (pr.right - stageRect.left) / scale;
      const y1 = (pr.top + pr.height / 2 - stageRect.top) / scale;

      for (const child of parent.children) {
        const childEl = stage.querySelector<HTMLElement>(`[data-mm-id="${CSS.escape(child.id)}"]`);
        if (!childEl) continue;
        const cr = childEl.getBoundingClientRect();
        const x2 = (cr.left - stageRect.left) / scale;
        const y2 = (cr.top + cr.height / 2 - stageRect.top) / scale;
        const dx = Math.max(22, (x2 - x1) * 0.52);
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        const active = activePathIds.has(parent.id) && activePathIds.has(child.id);
        nextEdges.push({
          key: `${parent.id}->${child.id}`,
          d,
          color: child.color,
          active,
        });
        walk(child);
      }
    };
    walk(rootNode);
    setEdges(nextEdges);
  }, [rootNode, activePathIds]);

  useLayoutEffect(() => {
    const raf = window.requestAnimationFrame(recomputeEdges);
    return () => window.cancelAnimationFrame(raf);
  }, [recomputeEdges, transform.scale]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      window.requestAnimationFrame(recomputeEdges);
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [recomputeEdges]);

  const executeDropMove = useCallback(
    (movedIds: string[], target: DropTarget) => {
      if (!currentSection || demoMode || movedIds.length === 0) return;
      const allSecPages = sectionPagesRef.current;
      const draggedSet = new Set(movedIds);

      if (target.kind === 'section' || target.pos === 'into') {
        const targetParentId = target.kind === 'section' ? null : target.rawId;
        const existingSiblings = sortPages(
          allSecPages.filter((p) => (p.parentId ?? null) === targetParentId && !draggedSet.has(p.id)),
        );
        const moved = movePages({
          pageIds: movedIds,
          targetSectionId: currentSection.id,
          targetParentId,
          index: existingSiblings.length,
        });
        if (moved > 0) {
          if (targetParentId) setPageCollapsed(targetParentId, false);
          const targetName =
            target.kind === 'section'
              ? currentSection.name || '当前分区'
              : allSecPages.find((p) => p.id === target.rawId)?.title || '目标页面';
          notify(moved > 1 ? `已将 ${moved} 个页面移入「${targetName}」` : `已移入「${targetName}」`);
        }
      } else {
        const targetPage = allSecPages.find((p) => p.id === target.rawId);
        if (!targetPage) return;
        const targetParentId = targetPage.parentId ?? null;
        const remainingSiblings = sortPages(
          allSecPages.filter((p) => (p.parentId ?? null) === targetParentId && !draggedSet.has(p.id)),
        );
        const targetIdx = remainingSiblings.findIndex((p) => p.id === target.rawId);
        if (targetIdx < 0) return;
        const index = target.pos === 'before' ? targetIdx : targetIdx + 1;
        const moved = movePages({
          pageIds: movedIds,
          targetSectionId: currentSection.id,
          targetParentId,
          index,
        });
        if (moved > 0) {
          notify(moved > 1 ? `已批量调整 ${moved} 个页面顺序` : '已调整页面顺序');
        }
      }
    },
    [currentSection, demoMode, movePages, setPageCollapsed, notify],
  );

  // Global pointer listeners for node drag-and-drop
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const drag = nodeDragRef.current;
      if (!drag) return;
      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      if (!drag.active) {
        if (dist < 6) return;
        drag.active = true;
        setDraggingIds(drag.draggedIds);
      }

      setDragGhost({
        x: e.clientX + 14,
        y: e.clientY - 14,
        label: drag.draggedIds.length > 1 ? `移动 ${drag.draggedIds.length} 个页面` : drag.label,
        count: drag.draggedIds.length,
      });

      const elUnder = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const targetCard = elUnder?.closest<HTMLElement>('.mm-node');
      if (!targetCard) {
        drag.dropTarget = null;
        setDropTarget(null);
        return;
      }

      const targetKind = targetCard.dataset.nodeKind as 'section' | 'page' | undefined;
      const targetRawId = targetCard.dataset.rawId;
      if (!targetKind || !targetRawId) {
        drag.dropTarget = null;
        setDropTarget(null);
        return;
      }

      if (targetKind === 'page' && drag.forbidden.has(targetRawId)) {
        drag.dropTarget = null;
        setDropTarget(null);
        return;
      }

      const rect = targetCard.getBoundingClientRect();
      const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
      let pos: DropPos = 'into';
      if (targetKind === 'page') {
        if (relY < 0.27) pos = 'before';
        else if (relY > 0.73) pos = 'after';
        else pos = 'into';
      }

      const nextTarget: DropTarget = { kind: targetKind, rawId: targetRawId, pos };
      drag.dropTarget = nextTarget;
      setDropTarget((prev) =>
        prev && prev.kind === nextTarget.kind && prev.rawId === nextTarget.rawId && prev.pos === nextTarget.pos
          ? prev
          : nextTarget,
      );
    };

    const onPointerUp = () => {
      const drag = nodeDragRef.current;
      if (!drag) return;
      const wasActive = drag.active;
      const target = drag.dropTarget;
      const movedIds = drag.draggedIds;
      nodeDragRef.current = null;
      setDraggingIds([]);
      setDropTarget(null);
      setDragGhost(null);

      if (wasActive) {
        dragJustFinishedRef.current = true;
        window.setTimeout(() => {
          dragJustFinishedRef.current = false;
        }, 60);
        if (target) {
          executeDropMove(movedIds, target);
        }
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [executeDropMove]);

  const handleAddChild = useCallback(
    (node: MindmapNode) => {
      if (demoMode) return;
      if (node.kind === 'section') {
        const newId = createPage(node.section.id);
        if (newId) {
          setSelectedIds([newId]);
          setRenaming({ kind: 'page', id: newId, draft: '无标题页面' });
        }
        return;
      }
      if (node.kind === 'page' && node.page) {
        if (node.page.collapsed) setPageCollapsed(node.page.id, false);
        const newId = createSubPage(node.page.id);
        if (newId) {
          setSelectedIds([newId]);
          setRenaming({ kind: 'page', id: newId, draft: '无标题页面' });
        }
      }
    },
    [demoMode, createPage, createSubPage, setPageCollapsed],
  );

  const handleAddSibling = useCallback(
    (page: Page) => {
      if (demoMode || !currentSection) return;
      const newId = page.parentId ? createSubPage(page.parentId) : createPage(currentSection.id);
      if (newId) {
        setSelectedIds([newId]);
        setRenaming({ kind: 'page', id: newId, draft: '无标题页面' });
      }
    },
    [demoMode, currentSection, createSubPage, createPage],
  );

  const handleDeleteSelected = useCallback(async () => {
    if (demoMode) return;
    const ids = selectedIdsRef.current;
    if (ids.length === 0) return;
    if (ids.length === 1) {
      const target = sectionPagesRef.current.find((p) => p.id === ids[0]);
      const ok = await confirmDialog({
        title: `删除页面「${target?.title || '无标题页面'}」？`,
        message: '页面及其子页面将移入回收站。',
        confirmLabel: '移入回收站',
        danger: true,
      });
      if (ok) deletePage(ids[0]);
    } else {
      const ok = await confirmDialog({
        title: `批量删除已选的 ${ids.length} 个页面？`,
        message: '这些页面及其子页面将一起移入回收站。',
        confirmLabel: '移入回收站',
        danger: true,
      });
      if (ok) await deletePages(ids);
    }
  }, [demoMode, deletePage, deletePages]);

  // XMind-style keyboard shortcuts while mindmap drawer is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target as HTMLElement | null;
      const inEditorOrInput = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"], .editor-area'),
      );

      if (e.code === 'Space' && !inEditorOrInput && !renaming) {
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }

      if (e.key === 'Escape') {
        if (menu) {
          setMenu(null);
          return;
        }
        if (renaming) {
          setRenaming(null);
          return;
        }
        if (selectedIdsRef.current.length > 1) {
          setSelectedIds(currentPageId ? [currentPageId] : []);
          return;
        }
        if (!inEditorOrInput) {
          toggleMindmap(false);
        }
        return;
      }

      if (inEditorOrInput || renaming || menu) return;

      if (e.key === '0') {
        e.preventDefault();
        fitToView(true);
        return;
      }

      if (e.key === 'Tab' && !demoMode) {
        e.preventDefault();
        const cur = sectionPagesRef.current.find((p) => p.id === currentPageId);
        if (cur) {
          if (cur.collapsed) setPageCollapsed(cur.id, false);
          const newId = createSubPage(cur.id);
          if (newId) {
            setSelectedIds([newId]);
            setRenaming({ kind: 'page', id: newId, draft: '无标题页面' });
          }
        } else if (currentSection) {
          const newId = createPage(currentSection.id);
          if (newId) {
            setSelectedIds([newId]);
            setRenaming({ kind: 'page', id: newId, draft: '无标题页面' });
          }
        }
        return;
      }

      if (e.key === 'Enter' && !demoMode) {
        const cur = sectionPagesRef.current.find((p) => p.id === currentPageId);
        if (cur) {
          e.preventDefault();
          handleAddSibling(cur);
        }
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !demoMode && selectedIdsRef.current.length > 0) {
        e.preventDefault();
        void handleDeleteSelected();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpaceHeld(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    menu,
    renaming,
    currentPageId,
    currentSection,
    demoMode,
    toggleMindmap,
    fitToView,
    setPageCollapsed,
    createSubPage,
    createPage,
    handleAddSibling,
    handleDeleteSelected,
  ]);

  const commitRename = () => {
    if (!renaming) return;
    const trimmed = renaming.draft.trim();
    if (trimmed) {
      if (renaming.kind === 'section') renameSection(renaming.id, trimmed);
      else renamePage(renaming.id, trimmed);
    }
    setRenaming(null);
  };

  const handleToggleAllFold = () => {
    if (hasAnyCollapsed) {
      for (const p of foldableParents) {
        if (p.collapsed) setPageCollapsed(p.id, false);
      }
    } else {
      for (const p of foldableParents) {
        if (!p.collapsed) setPageCollapsed(p.id, true);
      }
    }
  };

  const handleBatchPin = () => {
    const targets = sectionPages.filter((p) => selectedSet.has(p.id));
    if (targets.length === 0) return;
    const shouldPin = targets.some((p) => !p.pinned);
    setPagesPinned(
      targets.map((p) => p.id),
      shouldPin,
    );
  };

  const handleBatchFold = () => {
    const targets = sectionPages.filter((p) => selectedSet.has(p.id));
    if (targets.length === 0) return;
    const shouldCollapse = targets.some((p) => !p.collapsed);
    for (const p of targets) {
      setPageCollapsed(p.id, shouldCollapse);
    }
  };

  const renderBranch = (node: MindmapNode, isRoot: boolean) => {
    const collapsed = !isRoot && Boolean(node.page?.collapsed);
    const hasChildren = node.children.length > 0;
    const isSelected = node.id === activeNodeId;
    const isMultiSelected = !isRoot && selectedSet.has(node.rawId);
    const isDragging = !isRoot && draggingSet.has(node.rawId);
    const isDropHere = dropTarget !== null && dropTarget.kind === node.kind && dropTarget.rawId === node.rawId;

    const isEditing =
      renaming !== null &&
      ((renaming.kind === 'section' && node.kind === 'section' && node.section.id === renaming.id) ||
        (renaming.kind === 'page' && node.page?.id === renaming.id));

    const isPinned = Boolean(node.page?.pinned);
    const isFav = Boolean(node.page && favoritePageIds.includes(node.page.id));
    const lockHash = node.page?.lockHash || (isRoot ? node.section.lockHash : undefined);
    const isUnlocked = Boolean(node.rawId && unlockedIds.includes(node.rawId));

    const nodeClasses = [
      'mm-node',
      isRoot ? 'is-root' : 'is-page',
      isSelected ? 'is-selected' : '',
      isMultiSelected ? 'is-multi-selected' : '',
      activePathIds.has(node.id) ? 'is-on-path' : '',
      isDragging ? 'is-dragging-source' : '',
      isDropHere && dropTarget.pos === 'into' ? 'is-drop-into' : '',
      isDropHere && dropTarget.pos === 'before' ? 'is-drop-before' : '',
      isDropHere && dropTarget.pos === 'after' ? 'is-drop-after' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div className="mm-branch" key={node.id}>
        <div className={`mm-node-wrap ${hasChildren && !isRoot ? 'has-children' : 'no-children'}`}>
          <div
            role="button"
            tabIndex={0}
            data-mm-id={node.id}
            data-node-kind={node.kind}
            data-raw-id={node.rawId}
            className={nodeClasses}
            style={
              {
                '--node-color': node.color,
                '--node-tint': `${node.color}18`,
              } as CSSProperties
            }
            onPointerDown={(event) => {
              if (isRoot || demoMode || event.button !== 0 || isEditing || spaceHeld) return;
              event.stopPropagation();
              const idsToDrag =
                selectedIdsRef.current.includes(node.rawId) && selectedIdsRef.current.length > 1
                  ? [...selectedIdsRef.current]
                  : [node.rawId];
              nodeDragRef.current = {
                startX: event.clientX,
                startY: event.clientY,
                active: false,
                draggedIds: idsToDrag,
                forbidden: collectDescendantIds(sectionPagesRef.current, idsToDrag),
                label: node.title,
                dropTarget: null,
              };
            }}
            onClick={(event) => {
              event.stopPropagation();
              if (dragJustFinishedRef.current) return;
              if (node.kind === 'page' && node.page) {
                if (event.ctrlKey || event.metaKey || event.shiftKey) {
                  setSelectedIds((prev) => {
                    if (prev.includes(node.rawId)) {
                      const next = prev.filter((id) => id !== node.rawId);
                      return next.length > 0 ? next : [node.rawId];
                    }
                    return [...prev, node.rawId];
                  });
                } else {
                  setSelectedIds([node.rawId]);
                }
                selectPage(node.page.id);
              } else if (isRoot) {
                setSelectedIds(currentPageId ? [currentPageId] : []);
              }
            }}
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (demoMode) return;
              if (node.kind === 'section') {
                setRenaming({ kind: 'section', id: node.section.id, draft: node.section.name });
              } else if (node.page) {
                setRenaming({ kind: 'page', id: node.page.id, draft: node.page.title });
              }
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (node.kind === 'page' && !selectedIdsRef.current.includes(node.rawId)) {
                setSelectedIds([node.rawId]);
                selectPage(node.rawId);
              }
              setMenu({ node, x: event.clientX, y: event.clientY });
            }}
          >
            {isRoot && <span className="mm-dot" style={{ background: node.color }} />}
            {isPinned && (
              <span className="mm-badge-icon" title="已置顶">
                <FluentIcon icon={Pin24Filled} size={11} />
              </span>
            )}
            {isFav && (
              <span className="mm-badge-icon is-fav" title="已收藏">
                <FluentIcon icon={Star24Filled} size={11} />
              </span>
            )}
            {isEditing ? (
              <input
                type="text"
                className="mm-rename-input"
                value={renaming.draft}
                autoFocus
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => setRenaming((cur) => (cur ? { ...cur, draft: e.target.value } : null))}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <span className="mm-title" title={node.title}>
                {node.title}
              </span>
            )}
            {lockHash && (
              <span className="mm-badge-icon" title={isUnlocked ? '已解锁' : '已加锁'}>
                <FluentIcon icon={isUnlocked ? LockOpen24Regular : LockClosed24Regular} size={11} />
              </span>
            )}
          </div>

          {!isRoot && hasChildren && (
            <button
              type="button"
              className="mm-collapse-btn"
              title={collapsed ? `展开 ${node.children.length} 个子页面` : '折叠子页面'}
              aria-label={collapsed ? '展开子页面' : '折叠子页面'}
              onClick={(event) => {
                event.stopPropagation();
                if (node.page) setPageCollapsed(node.page.id, !node.page.collapsed);
              }}
            >
              {collapsed ? `+${node.children.length}` : '−'}
            </button>
          )}

          {!demoMode && (
            <button
              type="button"
              className="mm-add-btn"
              title={
                node.kind === 'section'
                  ? `在「${node.title}」下新建页面`
                  : `在「${node.title}」下新建子页面 (Tab)`
              }
              aria-label="新建子节点"
              onClick={(event) => {
                event.stopPropagation();
                handleAddChild(node);
              }}
            >
              +
            </button>
          )}
        </div>

        {hasChildren && !collapsed && (
          <div className="mm-children">
            {node.children.map((child) => renderBranch(child, false))}
          </div>
        )}
      </div>
    );
  };

  const isHandActive = toolMode === 'hand' || spaceHeld;

  return (
    <aside className="mindmap-pane" aria-label="分区目录导图">
      {/* Whisper-light top-left section badge (zero heavy toolbar, zero redundant text toggles) */}
      {currentSection && (
        <div className="mm-floating-badge">
          <span className="mindmap-section-dot" style={{ background: currentSection.color || '#0078D4' }} />
          <strong className="mm-floating-badge-name" title={currentSection.name}>
            {currentSection.name || '未命名分区'}
          </strong>
          <span className="mm-floating-badge-count">{sectionPages.length} 页</span>
          {!demoMode && (
            <button
              type="button"
              className="mm-floating-add"
              title="在当前分区新建页面"
              aria-label="在当前分区新建页面"
              onClick={() => {
                const newId = createPage(currentSection.id);
                if (newId) {
                  setSelectedIds([newId]);
                  setRenaming({ kind: 'page', id: newId, draft: '无标题页面' });
                }
              }}
            >
              <FluentIcon icon={Add24Regular} size={12} />
            </button>
          )}
        </div>
      )}

      {/* Top-right floating controls (batch bar + explicit close button) */}
      <div className="mm-top-right-controls">
        {selectedIds.length >= 2 && !demoMode && (
          <div className="mm-batch-bar" role="toolbar" aria-label="多选批量操作">
            <span className="mm-batch-count">已选 {selectedIds.length} 项</span>
            <button type="button" className="mm-batch-btn" onClick={handleBatchPin} title="批量置顶或取消置顶">
              置顶
            </button>
            <button type="button" className="mm-batch-btn" onClick={handleBatchFold} title="批量折叠或展开子页面">
              折叠
            </button>
            <button
              type="button"
              className="mm-batch-btn is-danger"
              onClick={() => {
                void handleDeleteSelected();
              }}
              title="删除已选页面 (Delete)"
            >
              删除
            </button>
            <button
              type="button"
              className="mm-batch-btn"
              onClick={() => setSelectedIds(currentPageId ? [currentPageId] : [])}
              title="取消多选 (Esc)"
              aria-label="取消多选"
            >
              ✕
            </button>
          </div>
        )}
        <button
          type="button"
          className="mm-floating-close"
          title="关闭分区导图 (Ctrl+M)"
          aria-label="关闭分区导图"
          onClick={() => toggleMindmap(false)}
        >
          <FluentIcon icon={Dismiss24Regular} size={13} />
          <span>关闭导图</span>
        </button>
      </div>

      {/* Infinite Pan, Cursor-Zoom & Marquee Viewport */}
      <div
        ref={viewportRef}
        className={`mindmap-viewport ${isHandActive ? 'is-hand-mode' : ''} ${panning ? 'is-panning' : ''}`}
        onContextMenu={(event) => {
          if (!(event.target as HTMLElement).closest('.mm-node')) {
            event.preventDefault();
          }
        }}
        onWheel={(event) => {
          event.preventDefault();
          const factor = event.deltaY < 0 ? 1.09 : 0.91;
          zoomAtPoint(transformRef.current.scale * factor, event.clientX, event.clientY, false);
        }}
        onPointerDown={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest('.mm-node, button, input')) return;

          const wantsPan = event.button === 1 || event.button === 2 || isHandActive;
          if (wantsPan) {
            event.preventDefault();
            panStateRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              origTx: transformRef.current.tx,
              origTy: transformRef.current.ty,
            };
            setAnimatingTransform(false);
            setPanning(true);
            viewportRef.current?.setPointerCapture(event.pointerId);
            return;
          }

          if (event.button === 0 && toolMode === 'select') {
            const vp = viewportRef.current;
            if (!vp) return;
            const vpRect = vp.getBoundingClientRect();
            marqueeStateRef.current = {
              startX: event.clientX - vpRect.left,
              startY: event.clientY - vpRect.top,
              vpRect,
              baseSelected: new Set(event.ctrlKey || event.metaKey || event.shiftKey ? selectedIdsRef.current : []),
              moved: false,
            };
            vp.setPointerCapture(event.pointerId);
          }
        }}
        onPointerMove={(event) => {
          if (panStateRef.current) {
            const pan = panStateRef.current;
            setTransform((cur) => ({
              ...cur,
              tx: pan.origTx + (event.clientX - pan.startX),
              ty: pan.origTy + (event.clientY - pan.startY),
            }));
            return;
          }

          const mq = marqueeStateRef.current;
          if (mq) {
            const curX = event.clientX - mq.vpRect.left;
            const curY = event.clientY - mq.vpRect.top;
            if (!mq.moved && Math.hypot(curX - mq.startX, curY - mq.startY) < 4) return;
            mq.moved = true;

            const left = Math.min(mq.startX, curX);
            const top = Math.min(mq.startY, curY);
            const width = Math.abs(curX - mq.startX);
            const height = Math.abs(curY - mq.startY);
            setMarqueeRect({ left, top, width, height });

            const boxLeft = mq.vpRect.left + left;
            const boxRight = boxLeft + width;
            const boxTop = mq.vpRect.top + top;
            const boxBottom = boxTop + height;

            const nextSelected = new Set(mq.baseSelected);
            const stage = stageRef.current;
            if (stage) {
              stage.querySelectorAll<HTMLElement>('.mm-node[data-node-kind="page"]').forEach((nodeEl) => {
                const r = nodeEl.getBoundingClientRect();
                const intersects = !(r.right < boxLeft || r.left > boxRight || r.bottom < boxTop || r.top > boxBottom);
                const rawId = nodeEl.dataset.rawId;
                if (intersects && rawId) nextSelected.add(rawId);
              });
            }
            setSelectedIds([...nextSelected]);
          }
        }}
        onPointerUp={() => {
          if (panStateRef.current) {
            panStateRef.current = null;
            setPanning(false);
          }
          if (marqueeStateRef.current) {
            const wasMoved = marqueeStateRef.current.moved;
            marqueeStateRef.current = null;
            setMarqueeRect(null);
            if (!wasMoved) {
              setSelectedIds(currentPageId ? [currentPageId] : []);
            } else if (selectedIdsRef.current.length > 0) {
              selectPage(selectedIdsRef.current[0]);
            }
          }
        }}
        onPointerCancel={() => {
          panStateRef.current = null;
          marqueeStateRef.current = null;
          setPanning(false);
          setMarqueeRect(null);
        }}
      >
        {marqueeRect && (
          <div
            className="mm-marquee"
            style={{
              left: `${marqueeRect.left}px`,
              top: `${marqueeRect.top}px`,
              width: `${marqueeRect.width}px`,
              height: `${marqueeRect.height}px`,
            }}
          />
        )}

        <div
          className={`mm-transform-layer ${animatingTransform ? 'is-animating' : ''}`}
          style={{
            transform: `translate(${Math.round(transform.tx)}px, ${Math.round(transform.ty)}px)`,
          }}
        >
          {rootNode ? (
            <div
              ref={stageRef}
              className="mindmap-stage"
              style={{ zoom: transform.scale }}
            >
              <svg className="mindmap-edges" aria-hidden="true">
                {edges.map((edge) => (
                  <path
                    key={edge.key}
                    d={edge.d}
                    className={`mm-edge ${edge.active ? 'is-active' : ''}`}
                    stroke={edge.color}
                  />
                ))}
              </svg>
              {renderBranch(rootNode, true)}
            </div>
          ) : (
            <div className="mindmap-empty">当前分区暂无内容</div>
          )}
        </div>
      </div>

      {/* Concise Gesture Hint */}
      <div className="mm-gesture-hint">
        {toolMode === 'select'
          ? '框选多选 · 拖节点重组 · 空格/右键拖画布 · Tab/Enter 建节点'
          : '左键拖画布 · 拖节点重组 · 滚轮缩放 · Tab/Enter 建节点'}
      </div>

      {/* Minimal Floating Bottom-Right HUD */}
      <div className="mm-hud" aria-label="导图画布控制">
        <button
          type="button"
          className={`mm-hud-btn ${toolMode === 'select' ? 'is-active' : ''}`}
          title="框选模式：左键拉框多选，按住空格或右键拖动画布"
          onClick={() => setToolMode('select')}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 3l14 9-7 1.8L9 21 5 3z" />
          </svg>
          <span>框选</span>
        </button>
        <button
          type="button"
          className={`mm-hud-btn ${toolMode === 'hand' ? 'is-active' : ''}`}
          title="抓手模式：左键直接拖动画布"
          onClick={() => setToolMode('hand')}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 11V6a2 2 0 0 0-4 0v4" />
            <path d="M14 10V4a2 2 0 0 0-4 0v6" />
            <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
            <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
          </svg>
          <span>抓手</span>
        </button>

        {hasFoldableParents && (
          <>
            <span className="mm-hud-sep" aria-hidden="true" />
            <button
              type="button"
              className="mm-hud-btn"
              title={hasAnyCollapsed ? '展开全部子页面' : '折叠全部子页面'}
              onClick={handleToggleAllFold}
            >
              {hasAnyCollapsed ? '展开' : '折叠'}
            </button>
          </>
        )}

        <span className="mm-hud-sep" aria-hidden="true" />
        <button
          type="button"
          className="mm-hud-btn"
          title="缩小"
          aria-label="缩小导图"
          onClick={() => {
            const vp = viewportRef.current;
            if (!vp) return;
            const r = vp.getBoundingClientRect();
            zoomAtPoint(transformRef.current.scale - 0.14, r.left + r.width / 2, r.top + r.height / 2, true);
          }}
        >
          <FluentIcon icon={ZoomOut24Regular} size={13} />
        </button>
        <button
          type="button"
          className="mm-hud-btn mm-hud-zoom-label"
          title="重置并居中 (0)"
          onClick={() => fitToView(true)}
        >
          {Math.round(transform.scale * 100)}%
        </button>
        <button
          type="button"
          className="mm-hud-btn"
          title="放大"
          aria-label="放大导图"
          onClick={() => {
            const vp = viewportRef.current;
            if (!vp) return;
            const r = vp.getBoundingClientRect();
            zoomAtPoint(transformRef.current.scale + 0.14, r.left + r.width / 2, r.top + r.height / 2, true);
          }}
        >
          <FluentIcon icon={ZoomIn24Regular} size={13} />
        </button>
        <span className="mm-hud-sep" aria-hidden="true" />
        <button
          type="button"
          className="mm-hud-btn"
          title="自适应画布居中 (0)"
          onClick={() => fitToView(true)}
        >
          居中
        </button>
      </div>

      {/* Floating Drag Ghost */}
      {dragGhost && (
        <div
          className="mm-drag-ghost"
          style={{ transform: `translate(${dragGhost.x}px, ${dragGhost.y}px)` }}
        >
          <span>{dragGhost.label}</span>
          {dragGhost.count > 1 && <span className="mm-drag-ghost-badge">{dragGhost.count}</span>}
        </div>
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {menu.node.kind === 'page' && menu.node.page && (
            <>
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  selectPage(menu.node.page!.id);
                  toggleMindmap(false);
                  setMenu(null);
                }}
              >
                <FluentIcon icon={Open24Regular} size={14} />
                <span>聚焦此页写作</span>
              </button>
              {!demoMode && (
                <>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      handleAddChild(menu.node);
                      setMenu(null);
                    }}
                  >
                    <FluentIcon icon={TextIndentIncreaseLtr24Regular} size={14} />
                    <span>新建子页面 (Tab)</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      handleAddSibling(menu.node.page!);
                      setMenu(null);
                    }}
                  >
                    <FluentIcon icon={Add24Regular} size={14} />
                    <span>新建同级页面 (Enter)</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      setRenaming({ kind: 'page', id: menu.node.page!.id, draft: menu.node.page!.title });
                      setMenu(null);
                    }}
                  >
                    <FluentIcon icon={Edit24Regular} size={14} />
                    <span>重命名</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      togglePagePin(menu.node.page!.id);
                      setMenu(null);
                    }}
                  >
                    <FluentIcon icon={menu.node.page.pinned ? PinOff24Regular : Pin24Regular} size={14} />
                    <span>{menu.node.page.pinned ? '取消置顶' : '置顶页面'}</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      toggleFavorite(menu.node.page!.id);
                      setMenu(null);
                    }}
                  >
                    <FluentIcon
                      icon={favoritePageIds.includes(menu.node.page.id) ? Star24Filled : Star24Regular}
                      size={14}
                    />
                    <span>{favoritePageIds.includes(menu.node.page.id) ? '取消收藏' : '加入收藏'}</span>
                  </button>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      duplicatePage(menu.node.page!.id);
                      setMenu(null);
                    }}
                  >
                    <FluentIcon icon={Copy24Regular} size={14} />
                    <span>复制副本</span>
                  </button>
                  <div className="ctx-sep" />
                  <button
                    type="button"
                    className="ctx-item danger"
                    onClick={async () => {
                      const page = menu.node.page!;
                      setMenu(null);
                      if (selectedIdsRef.current.length > 1 && selectedIdsRef.current.includes(page.id)) {
                        await handleDeleteSelected();
                      } else {
                        const ok = await confirmDialog({
                          title: `删除页面「${page.title || '无标题页面'}」？`,
                          message: '页面及其子页面将移入回收站。',
                          confirmLabel: '移入回收站',
                          danger: true,
                        });
                        if (ok) deletePage(page.id);
                      }
                    }}
                  >
                    <FluentIcon icon={Delete24Regular} size={14} />
                    <span>删除页面</span>
                  </button>
                </>
              )}
            </>
          )}

          {menu.node.kind === 'section' && !demoMode && (
            <>
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  handleAddChild(menu.node);
                  setMenu(null);
                }}
              >
                <FluentIcon icon={Add24Regular} size={14} />
                <span>在此分区新建页面</span>
              </button>
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  setRenaming({ kind: 'section', id: menu.node.section.id, draft: menu.node.section.name });
                  setMenu(null);
                }}
              >
                <FluentIcon icon={Edit24Regular} size={14} />
                <span>重命名分区</span>
              </button>
            </>
          )}
        </ContextMenu>
      )}
    </aside>
  );
}
