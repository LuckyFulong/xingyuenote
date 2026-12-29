import { useEffect } from 'react';
import type React from 'react';
import { useStore } from '../store';
import { collectTextMatchRanges } from '../searchMatch';
import type { Block, Page } from '../types';
import { MOBILE_PAGE_BATCH, type MobileScreen } from './mobileAppHelpers';

export interface UseMobileRuntimeEffectsParams {
  screen: MobileScreen;
  editorScrollRef: React.RefObject<HTMLDivElement>;
  listScrollRef: React.RefObject<HTMLDivElement>;
  loadMoreSentinelRef: React.RefObject<HTMLDivElement>;
  mainLayerRef: React.RefObject<HTMLDivElement>;
  swipeRowRefs: React.MutableRefObject<Map<string, HTMLDivElement>>;
  lastKeyboardHideAtRef: React.MutableRefObject<number>;
  inNoteSearchOpen: boolean;
  setInNoteSearchOpen: (open: boolean) => void;
  inNoteSearchQuery: string;
  setInNoteSearchQuery: (q: string) => void;
  inNoteSearchMatchIndex: number;
  setInNoteSearchMatchIndex: React.Dispatch<React.SetStateAction<number>>;
  setInNoteSearchMatchCount: (count: number) => void;
  searchJumpBlockId: string | null;
  setSearchJumpBlockId: (id: string | null) => void;
  currentPage: Page | null | undefined;
  currentPageLocked: boolean;
  pageBlocks: Block[];
  visibleLimit: number;
  setVisibleLimit: React.Dispatch<React.SetStateAction<number>>;
  filteredPagesLength: number;
  globalSearchOpen: boolean;
  setGlobalSearchOpen: (open: boolean) => void;
  batchLockOpen: boolean;
  setBatchLockOpen: (open: boolean) => void;
  settingsOpen: boolean;
  todosOpen: boolean;
  setTodosOpen: (open: boolean) => void;
  blockMenuId: string | null;
  setBlockMenuId: (id: string | null) => void;
  selectedObjectId: string | null;
  setSelectedObjectId: (id: string | null) => void;
  moveTargetIds: string[] | null;
  setMoveTargetIds: (ids: string[] | null) => void;
  editorSheetOpen: boolean;
  setEditorSheetOpen: (open: boolean) => void;
  homeMoreOpen: boolean;
  setHomeMoreOpen: (open: boolean) => void;
  drawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
  selectMode: boolean;
  setSelectMode: (mode: boolean) => void;
  setSelectedPageIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  openSwipeId: string | null;
  setOpenSwipeId: (id: string | null) => void;
  setIsEditingFocus: (focused: boolean) => void;
  commitTitleDraft: () => void;
  closeToList: (titleOverride?: string) => void;
  titleDraft: string;
}

export function useMobileRuntimeEffects({
  screen,
  editorScrollRef,
  listScrollRef,
  loadMoreSentinelRef,
  mainLayerRef,
  swipeRowRefs,
  lastKeyboardHideAtRef,
  inNoteSearchOpen,
  setInNoteSearchOpen,
  inNoteSearchQuery,
  setInNoteSearchQuery,
  inNoteSearchMatchIndex,
  setInNoteSearchMatchIndex,
  setInNoteSearchMatchCount,
  searchJumpBlockId,
  setSearchJumpBlockId,
  currentPage,
  currentPageLocked,
  pageBlocks,
  visibleLimit,
  setVisibleLimit,
  filteredPagesLength,
  globalSearchOpen,
  setGlobalSearchOpen,
  batchLockOpen,
  setBatchLockOpen,
  settingsOpen,
  todosOpen,
  setTodosOpen,
  blockMenuId,
  setBlockMenuId,
  selectedObjectId,
  setSelectedObjectId,
  moveTargetIds,
  setMoveTargetIds,
  editorSheetOpen,
  setEditorSheetOpen,
  homeMoreOpen,
  setHomeMoreOpen,
  drawerOpen,
  setDrawerOpen,
  selectMode,
  setSelectMode,
  setSelectedPageIds,
  openSwipeId,
  setOpenSwipeId,
  setIsEditingFocus,
  commitTitleDraft,
  closeToList,
  titleDraft,
}: UseMobileRuntimeEffectsParams) {
  /* Highlight and scroll to matches inside the open mobile note when searching. */
  useEffect(() => {
    const registry = typeof CSS !== 'undefined'
      ? (CSS as unknown as { highlights?: { set: (n: string, h: unknown) => void; delete: (n: string) => void } }).highlights
      : undefined;
    const HighlightImpl = (window as unknown as { Highlight?: new (...ranges: Range[]) => { priority?: number } }).Highlight;
    const clearHighlights = () => {
      registry?.delete('mynote-search-hit');
      registry?.delete('mynote-search-current');
    };
    const q = inNoteSearchQuery.trim();
    if (screen !== 'editor' || !inNoteSearchOpen || !q || currentPageLocked) {
      clearHighlights();
      setInNoteSearchMatchCount(0);
      return;
    }
    const scroller = editorScrollRef.current;
    if (!scroller) {
      clearHighlights();
      setInNoteSearchMatchCount(0);
      return;
    }
    if (searchJumpBlockId) {
      const jumpEl = scroller.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(searchJumpBlockId)}"]`);
      const editable = jumpEl?.querySelector<HTMLElement>('.block-editable');
      if (editable) {
        const visibleInBlock = collectTextMatchRanges(editable, q);
        if (visibleInBlock.length === 0) {
          const allInBlock = collectTextMatchRanges(editable, q, { includeCollapsed: true });
          if (allInBlock.length > 0) {
            let expanded = false;
            for (const r of allInBlock) {
              const el = r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement;
              const toggle = el?.closest<HTMLElement>('.toggle-box[data-collapsed="true"]');
              if (toggle) { toggle.setAttribute('data-collapsed', 'false'); expanded = true; }
              if (el?.closest('[data-outline-hidden="true"]')) {
                editable.querySelectorAll('[data-outline-collapsed="true"]').forEach((node) => node.removeAttribute('data-outline-collapsed'));
                editable.querySelectorAll('[data-outline-hidden="true"]').forEach((node) => node.removeAttribute('data-outline-hidden'));
                expanded = true;
              }
            }
            if (expanded) editable.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      }
    }

    const matches: { range: Range; blockId: string }[] = [];
    const blockEls = Array.from(scroller.querySelectorAll<HTMLElement>('[data-block-id]'));
    for (const blockEl of blockEls) {
      const bId = blockEl.dataset.blockId ?? '';
      blockEl.querySelectorAll<HTMLElement>('.block-editable, .cell-editable').forEach((host) => {
        for (const range of collectTextMatchRanges(host, q)) {
          matches.push({ range, blockId: bId });
        }
      });
    }
    setInNoteSearchMatchCount(matches.length);
    if (matches.length === 0) {
      if (searchJumpBlockId) setSearchJumpBlockId(null);
      clearHighlights();
      return;
    }
    let activeIdx = ((inNoteSearchMatchIndex % matches.length) + matches.length) % matches.length;
    if (searchJumpBlockId) {
      const jumpIdx = matches.findIndex((m) => m.blockId === searchJumpBlockId);
      setSearchJumpBlockId(null);
      if (jumpIdx >= 0) {
        activeIdx = jumpIdx;
        if (jumpIdx !== inNoteSearchMatchIndex) setInNoteSearchMatchIndex(jumpIdx);
      }
    }
    clearHighlights();
    if (registry && HighlightImpl) {
      const allHit = new HighlightImpl(...matches.map((m) => m.range));
      allHit.priority = 0;
      const curHit = new HighlightImpl(matches[activeIdx].range);
      curHit.priority = 1;
      registry.set('mynote-search-hit', allHit);
      registry.set('mynote-search-current', curHit);
    }
    const matchRect = matches[activeIdx].range.getBoundingClientRect();
    if (matchRect.width > 0 || matchRect.height > 0) {
      const viewRect = scroller.getBoundingClientRect();
      const safeTopPx = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--android-safe-top'),
      ) || 0;
      const topClear = viewRect.top + safeTopPx + 150;
      const bottomClear = viewRect.bottom - 88;
      if (matchRect.top < topClear || matchRect.bottom > bottomClear) {
        scroller.scrollBy({
          top: matchRect.top - viewRect.top - viewRect.height * 0.36,
          behavior: 'smooth',
        });
      }
    }
    return clearHighlights;
  }, [screen, inNoteSearchOpen, inNoteSearchQuery, inNoteSearchMatchIndex, searchJumpBlockId, currentPage?.id, currentPageLocked, pageBlocks, setSearchJumpBlockId]);

  useEffect(() => {
    if (screen !== 'list' || visibleLimit >= filteredPagesLength) return;
    const el = loadMoreSentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleLimit((prev) => Math.min(filteredPagesLength, prev + MOBILE_PAGE_BATCH));
        }
      },
      { root: listScrollRef.current, rootMargin: '240px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [screen, visibleLimit, filteredPagesLength]);

  useEffect(() => {
    const handleHardwareBack = () => {
      const state = useStore.getState();
      const activeInput = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const keyboardOpen = (Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--vv-keyboard-inset'),
      ) || 0) > 40;
      const keyboardJustHidden = performance.now() - lastKeyboardHideAtRef.current < 240;
      const editingActive = Boolean(activeInput?.matches('input, textarea, [contenteditable="true"]'));
      if ((keyboardOpen && editingActive) || keyboardJustHidden) {
        // Some IMEs dispatch Back before/alongside dismissing their keyboard; consume that press so the page stays put.
        if (editingActive) activeInput?.blur();
        return true;
      }
      const inkClose = document.querySelector<HTMLButtonElement>('[data-mobile-ink-layer][open] [data-mobile-ink-cancel]');
      if (inkClose) { inkClose.click(); return true; }
      const confirmation = document.querySelector<HTMLButtonElement>('.confirm-dialog [aria-label="关闭"]');
      if (confirmation) { confirmation.click(); return true; }
      const attachmentPreview = document.querySelector<HTMLButtonElement>('.attachment-preview-dialog [aria-label="关闭预览"]');
      if (attachmentPreview) { attachmentPreview.click(); return true; }
      if (state.lightbox) { state.closeLightbox(); return true; }
      if (state.lockPromptTarget) {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        state.openLockPrompt(null);
        return true;
      }
      if (state.historyPageId) { state.closeHistoryPage(); return true; }
      if (state.linkPicker) { state.openLinkPicker(false); return true; }
      if (globalSearchOpen) { setGlobalSearchOpen(false); return true; }
      if (batchLockOpen) { setBatchLockOpen(false); return true; }
      if (settingsOpen) {
        const back = document.querySelector<HTMLButtonElement>('[data-mobile-settings-back]');
        if (back) back.click(); else state.toggleSettings(false);
        return true;
      }
      if (todosOpen) { setTodosOpen(false); return true; }
      if (blockMenuId) { setBlockMenuId(null); return true; }
      if (moveTargetIds) { setMoveTargetIds(null); return true; }
      if (editorSheetOpen) { setEditorSheetOpen(false); return true; }
      if (homeMoreOpen) { setHomeMoreOpen(false); return true; }
      if (drawerOpen) { setDrawerOpen(false); return true; }
      if (selectMode) {
        setSelectMode(false);
        setSelectedPageIds(new Set());
        return true;
      }
      if (openSwipeId) {
        const el = swipeRowRefs.current.get(openSwipeId);
        el?.scrollTo({ left: 0, behavior: 'smooth' });
        setOpenSwipeId(null);
        return true;
      }
      if (state.trashOpen) return false;
      const menuClose = mainLayerRef.current?.querySelector<HTMLButtonElement>('[data-mobile-menu-close]');
      if (menuClose) { menuClose.click(); return true; }
      if (document.querySelector('.popover.is-floating')) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        return true;
      }
      if (screen === 'editor') {
        if (inNoteSearchOpen) {
          setInNoteSearchOpen(false);
          setInNoteSearchQuery('');
          return true;
        }
        if (selectedObjectId) { setSelectedObjectId(null); return true; }
        commitTitleDraft();
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        active?.blur();
        setIsEditingFocus(false);
        closeToList(titleDraft || currentPage?.title);
        return true;
      }
      return false;
    };
    const onBackEvent = (event: Event) => {
      if (handleHardwareBack()) event.preventDefault();
    };
    document.addEventListener('backbutton', onBackEvent);
    return () => document.removeEventListener('backbutton', onBackEvent);
  }, [globalSearchOpen, batchLockOpen, settingsOpen, todosOpen, blockMenuId, selectedObjectId, moveTargetIds, editorSheetOpen, homeMoreOpen, drawerOpen, selectMode, openSwipeId, inNoteSearchOpen, screen, commitTitleDraft, closeToList, titleDraft, currentPage?.title]);
}
