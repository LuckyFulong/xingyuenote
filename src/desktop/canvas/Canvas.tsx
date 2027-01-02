import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Add24Regular,
  AlignBottom24Regular,
  AlignCenterHorizontal24Regular,
  AlignCenterVertical24Regular,
  AlignLeft24Regular,
  AlignRight24Regular,
  AlignSpaceEvenlyHorizontal24Regular,
  AlignSpaceEvenlyVertical24Regular,
  AlignTop24Regular,
  ArrowReset24Regular,
  Attach24Regular,
  BranchCompare24Regular,
  Checkmark24Regular,
  ClipboardPaste24Regular,
  Copy24Regular,
  CursorHover24Regular,
  Delete24Regular,
  Dismiss24Regular,
  ErrorCircle24Regular,
  Image24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  Map24Regular,
  Table24Regular,
  TextBulletListTree24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { BlockView } from '../../features/blocks/BlockView';
import { VoiceRecorderBar } from '../../features/audio/VoiceRecorderBar';
import { CanvasConnectorsLayer } from './CanvasConnectorsLayer';
import { CanvasInkLayer } from './CanvasInkLayer';
import { PageTagsBar } from './PageTagsBar';
import { getUiPreferences } from '../../features/settings/uiPreferences';
import { markdownToHtml, looksLikeMarkdown } from '../../markdownImport';
import { setToastAction } from '../../shared/ui/toastAction';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { strokeIntersectsBox, translateStroke } from '../../inkGeometry';
import { computeInsertSpaceShift } from '../../layout';
import { computeOutline, outlineEntries } from '../../outline';
import { isPageLocked } from '../../security';
import { createAsset, imageBlobFromClipboard, imageFilesFrom, resolveAssetBlob } from '../../assets';
import { getAsset } from '../../db';
import { updateImageOcrInBlock } from '../../features/blocks/inlineImageMeta';
import { matchOcrBoxes, parseOcrBoxes, recognizeImageBlob } from '../../features/ocr/imageOcr';
import { insertInlineAttachmentIntoEditable } from '../../inlineAttachment';
import { insertInlineImageDesktop } from '../../inlineImageInsert';
import { isAudioAttachment } from '../../features/audio/audioRecorder';
import { PageBacklinks } from '../../features/search/PageLinkPicker';
import { formatFullDate, marqueeCatches, normalizeBox, pickFile, toLocalInput } from '../../utils';
import { BLOCK_BG_OPTIONS, BLOCK_DEFAULT_WIDTH, BLOCK_GAP, MAX_BLOCK_WIDTH, MIN_BLOCK_WIDTH, PAGE_TITLE_BAND } from '../../types';
import type { Box } from '../../utils';
import { buildInlineTableHtml, clipboardHasRichContent, extractMaxInlineTableWidth, hasUnreadableLocalImages, htmlToText, isVisuallyEmpty, sanitizeHtml, sanitizePastedHtml, textToHtml } from '../../editor';
import { appendPasteSource, extractSourceUrlFromHtml, normalizePastedSourceUrl, stripClipboardHtmlHeader } from '../../pasteSource';
import { isTauriRuntime, readNativeClipboardPayload, readNativeClipboardSourceUrl } from '../../platform';
import { buildInlineImageHtmlFromFile, fetchImageBlobForPaste, resolveLocalImagesInPastedHtml } from '../../pastedImages';
import { tableBlockToDocument } from '../../tableDocument';
import { canvasPointer } from '../../linkInsertion';
import { collectTextMatchRanges } from '../../searchMatch';
import { blockPlainText, historyPlainLines as blockPlainLines, computeHistoryDiff as computeCanvasDiff } from '../../historyText';
import type { Block } from '../../types';
import './CanvasToolbar.css';
import { computeAvoidance, type TrackedBox } from './canvasLayout';
import { CanvasContextMenus, CanvasLockShield, CanvasMinimap, CanvasOutlineDrawer, CanvasSelectionToolbar } from './CanvasOverlays';
import { useCanvasInteractions } from './useCanvasInteractions';

export function Canvas() {
  const pages = useStore((s) => s.pages);
  const pageId = useStore((s) => s.currentPageId);
  const allBlocks = useStore((s) => s.blocks);
  const addTextBlock = useStore((s) => s.addTextBlock);
  // unified inline image insertion; standalone addImageBlock removed on desktop
  const addAttachmentBlock = useStore((s) => s.addAttachmentBlock);
  const addLinkBlock = useStore((s) => s.addLinkBlock);
  const renamePage = useStore((s) => s.renamePage);
  const flashBlockId = useStore((s) => s.flashBlockId);
  const flashAssetId = useStore((s) => s.flashAssetId);
  const clearFlash = useStore((s) => s.clearFlash);
  const [locateImgOverlay, setLocateImgOverlay] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    key: string;
  } | null>(null);
  const paper = useStore((s) => s.paper);
  const zoom = useStore((s) => s.zoom);
  const setZoom = useStore((s) => s.setZoom);
  const drawMode = useStore((s) => s.drawMode);
  const outlineNumbering = useStore((s) => s.outlineNumbering);
  const selection = useStore((s) => s.selection);
  const selectionCount = useStore((s) => s.selection.length);
  const deleteSelection = useStore((s) => s.deleteSelection);
  const duplicateSelection = useStore((s) => s.duplicateSelection);
  const alignSelection = useStore((s) => s.alignSelection);
  const distributeSelection = useStore((s) => s.distributeSelection);

  const searchOpen = useStore((s) => s.searchOpen);
  const searchQuery = useStore((s) => s.searchQuery);
  const searchMatchIndex = useStore((s) => s.searchMatchIndex);
  const searchScrollTick = useStore((s) => s.searchScrollTick);
  const searchJumpBlockId = useStore((s) => s.searchJumpBlockId);
  const setSearchMatchIndex = useStore((s) => s.setSearchMatchIndex);
  const setSearchPageMatches = useStore((s) => s.setSearchPageMatches);
  const setSearchJumpBlockId = useStore((s) => s.setSearchJumpBlockId);

  const selectionSizes = () => {
    const surface = surfaceRef.current;
    if (!surface) return {};
    const sizes: Record<string, { width: number; height: number }> = {};
    for (const id of useStore.getState().selection) {
      const el = surface.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
      if (el) sizes[id] = { width: el.offsetWidth, height: el.offsetHeight };
    }
    return sizes;
  };
  const movableSelectionCount = allBlocks.filter((block) => selection.includes(block.id) && !block.positionLocked).length;

  const page = pages.find((p) => p.id === pageId);
  const sections = useStore((s) => s.sections);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const pageSection = page ? sections.find((s) => s.id === page.sectionId) : undefined;
  const pageLocked = isPageLocked(page, pageSection, unlockedIds);
  const sectionLocked = Boolean(pageSection?.lockHash && !unlockedIds.includes(pageSection.id));
  const historyPageId = useStore((s) => s.historyPageId);
  const historyRevisions = useStore((s) => s.historyRevisions);
  const selectedRevisionId = useStore((s) => s.selectedRevisionId);
  const closeHistoryPage = useStore((s) => s.closeHistoryPage);

  const inlineHistoryActive = Boolean(page && historyPageId === page.id);
  const activeRevision = inlineHistoryActive
    ? (historyRevisions.find((r) => r.id === selectedRevisionId) ?? historyRevisions[0] ?? null)
    : null;
  const [historyDiffMode, setHistoryDiffMode] = useState(false);
  const [historyConfirming, setHistoryConfirming] = useState(false);
  const [historyCopied, setHistoryCopied] = useState(false);
  const [inlineOcrOverlays, setInlineOcrOverlays] = useState<Array<{
    key: string;
    left: number;
    top: number;
    width: number;
    height: number;
    active: boolean;
  }>>([]);
  const backfilledOcrRef = useRef<Set<string>>(new Set());
  const backfillInFlightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const [ocrLayoutTick, setOcrLayoutTick] = useState(0);
  const lastSearchScrollKeyRef = useRef<string>('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setHistoryDiffMode(false);
    setHistoryConfirming(false);
    setHistoryCopied(false);
  }, [inlineHistoryActive, activeRevision?.id]);

  const blocks = useMemo(
    () => allBlocks.filter((b) => b.pageId === pageId).sort((a, b) => a.z - b.z || a.y - b.y),
    [allBlocks, pageId],
  );
  const historyBlocks = useMemo(
    () => activeRevision
      ? activeRevision.snapshot.blocks.map(tableBlockToDocument).sort((a, b) => a.z - b.z || a.y - b.y)
      : [],
    [activeRevision],
  );
  const displayBlocks = inlineHistoryActive && activeRevision ? historyBlocks : blocks;
  const historyDiffLines = useMemo(() => {
    if (!inlineHistoryActive || !historyDiffMode || !activeRevision) return [];
    return computeCanvasDiff(blockPlainLines(historyBlocks), blockPlainLines(blocks));
  }, [inlineHistoryActive, historyDiffMode, activeRevision, historyBlocks, blocks]);

  const outlineOpen = useStore((s) => s.outlineOpen);
  const readMode = useStore((s) => s.readMode);
  const toggleOutline = useStore((s) => s.toggleOutline);
  const insertSpaceMode = useStore((s) => s.insertSpaceMode);
  const spaceAdjustMode = useStore((s) => s.spaceAdjustMode);
  const setInsertSpaceMode = useStore((s) => s.setInsertSpaceMode);
  const [spaceHoverY, setSpaceHoverY] = useState<number | null>(null);
  const [spaceDrag, setSpaceDrag] = useState<{ splitY: number; deltaY: number } | null>(null);

  useEffect(() => {
    setSpaceHoverY(null);
    setSpaceDrag(null);
    if (useStore.getState().insertSpaceMode) {
      useStore.getState().setInsertSpaceMode(false);
    }
  }, [page?.id]);

  useEffect(() => {
    if (!insertSpaceMode || inlineHistoryActive || pageLocked) {
      setSpaceHoverY(null);
      setSpaceDrag(null);
    }
  }, [insertSpaceMode, inlineHistoryActive, pageLocked]);
  const outline = useMemo(
    () => (outlineNumbering ? computeOutline(blocks) : null),
    [blocks, outlineNumbering],
  );
  const tocItems = useMemo(() => {
    if (!outlineOpen) return [];
    if (!inlineHistoryActive && outline) {
      const orderById = new Map(displayBlocks.map((b, idx) => [b.id, idx]));
      return [...outline.values()].flat().sort((a, b) => (orderById.get(a.blockId) ?? 0) - (orderById.get(b.blockId) ?? 0));
    }
    return outlineEntries(displayBlocks);
  }, [outlineOpen, inlineHistoryActive, outline, displayBlocks]);
  const clipboardCount = useStore((s) => s.clipboard.length);
  const clipboardSource = useStore((s) => s.clipboardSource);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const attachScrollRef = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollEl(el);
  }, []);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const guideXRef = useRef<HTMLDivElement>(null);
  const guideYRef = useRef<HTMLDivElement>(null);
  const [surfaceSize, setSurfaceSize] = useState({ width: 0, height: 1100 });
  const [dropActive, setDropActive] = useState(false);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [overlaySelectedIndices, setOverlaySelectedIndices] = useState<number[]>([]);
  const overlaySelectedRef = useRef<number[]>([]);
  overlaySelectedRef.current = overlaySelectedIndices;
  const [selectionBox, setSelectionBox] = useState<Box | null>(null);
  const [selectionToolbarLeft, setSelectionToolbarLeft] = useState<number | null>(null);
  const [dateEditing, setDateEditing] = useState(false);
  const [blockMenu, setBlockMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [canvasMenu, setCanvasMenu] = useState<{ x: number; y: number; canvasX: number; canvasY: number } | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const lastHeights = useRef(new Map<string, number>());
  const pendingGrown = useRef<string[]>([]);
  const avoidFrame = useRef<number | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  const [baseWidth, setBaseWidth] = useState(900);
  const [viewportHeight, setViewportHeight] = useState(700);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [scrollPos, setScrollPos] = useState({ left: 0, top: 0 });
  const [minimapOpen, setMinimapOpen] = useState(false);
  const [isNarrowCanvas, setIsNarrowCanvas] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 680px)').matches,
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 680px)');
    const update = () => setIsNarrowCanvas(mq.matches);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    setOverlaySelectedIndices([]);
  }, [pageId]);

  useEffect(() => {
    if (selection.length > 0) setOverlaySelectedIndices([]);
  }, [selection.length]);

  useEffect(() => {
    const isInteractiveOrEditable = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      if (target.closest('button, a[href], summary, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="tab"], [role="treeitem"], [role="checkbox"], [role="radio"], [role="switch"], input, textarea, select, [contenteditable="true"]')) {
        return true;
      }
      return Boolean(target.closest('.dialog-backdrop, [role="dialog"], [role="menu"], .context-menu, .popover, .search-panel'));
    };
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const pickedInk = overlaySelectedRef.current;
      if (pickedInk.length > 0 && !isEditable(event.target)) {
        const state = useStore.getState();
        const curPage = state.pages.find((p) => p.id === state.currentPageId);
        const curStrokes = curPage?.overlayStrokes ?? [];
        if (event.key === 'Escape') {
          event.preventDefault();
          setOverlaySelectedIndices([]);
          return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
          if (curPage && curStrokes.length > 0) {
            event.preventDefault();
            const pickedSet = new Set(pickedInk);
            setOverlaySelectedIndices([]);
            state.updatePageOverlayStrokes(curPage.id, curStrokes.filter((_, idx) => !pickedSet.has(idx)));
          }
          return;
        }
        const step = event.shiftKey ? 10 : 2;
        const nudge: Record<string, [number, number]> = {
          ArrowLeft: [-step, 0],
          ArrowRight: [step, 0],
          ArrowUp: [0, -step],
          ArrowDown: [0, step],
        };
        const delta = nudge[event.key];
        if (delta && curPage && curStrokes.length > 0) {
          event.preventDefault();
          const pickedSet = new Set(pickedInk);
          state.updatePageOverlayStrokes(
            curPage.id,
            curStrokes.map((s, idx) => (pickedSet.has(idx) ? translateStroke(s, delta[0], delta[1]) : s)),
          );
          return;
        }
      }
      if (event.key === 'Escape' && useStore.getState().drawMode) {
        useStore.getState().setDrawMode(false);
        return;
      }
      if (
        event.code !== 'Space' ||
        event.repeat ||
        event.defaultPrevented ||
        isInteractiveOrEditable(event.target) ||
        isInteractiveOrEditable(document.activeElement)
      ) {
        return;
      }
      event.preventDefault();
      setSpaceHeld(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    if (!scrollEl || !minimapOpen) return;
    let rafId: number | null = null;
    const syncScroll = () => {
      rafId = null;
      const left = scrollEl.scrollLeft;
      const top = scrollEl.scrollTop;
      setScrollPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
    };
    const onScroll = () => {
      if (rafId === null) rafId = window.requestAnimationFrame(syncScroll);
    };
    syncScroll();
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scrollEl.removeEventListener('scroll', onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [scrollEl, minimapOpen, zoom, baseWidth, viewportHeight]);

  const deferredDisplayBlocks = useDeferredValue(displayBlocks);
  const pageStats = useMemo(() => {
    const plain = blockPlainLines(deferredDisplayBlocks).join('\n');
    const chars = plain.replace(/\s+/g, '').length;
    const cjk = (plain.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) ?? []).length;
    const latinWords = (plain.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ').match(/[a-zA-Z0-9_]+/g) ?? []).length;
    const words = cjk + latinWords;
    return { chars, words, count: deferredDisplayBlocks.length };
  }, [deferredDisplayBlocks]);

  const orderedDisplayBlocks = useMemo(() => {
    if (!isNarrowCanvas) return displayBlocks;
    return [...displayBlocks].sort((a, b) => a.y - b.y || a.x - b.x);
  }, [displayBlocks, isNarrowCanvas]);

  useEffect(() => () => {
    pointerCleanupRef.current?.();
    if (avoidFrame.current !== null) cancelAnimationFrame(avoidFrame.current);
  }, []);

  useEffect(() => {
    setTitleDraft(page?.title ?? '');
  }, [page?.id, page?.title, pageLocked]);

  /* Measure the visible viewport independently of the canvas zoom. */
  useLayoutEffect(() => {
    if (!scrollEl) return;
    const update = () => {
      const style = getComputedStyle(scrollEl);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      const innerWidth = scrollEl.clientWidth - padX;
      const innerHeight = scrollEl.clientHeight - padY;
      if (innerWidth > 0) setBaseWidth(Math.max(760, innerWidth));
      if (innerHeight > 0) setViewportHeight(innerHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scrollEl);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [scrollEl]);

  /* Ctrl + wheel zooms the canvas. */
  useEffect(() => {
    if (!scrollEl) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const current = useStore.getState().zoom;
      const next = current * (event.deltaY > 0 ? 0.9 : 1.1);
      useStore.getState().setZoom(next);
    };
    scrollEl.addEventListener('wheel', onWheel, { passive: false });
    return () => scrollEl.removeEventListener('wheel', onWheel);
  }, [scrollEl]);

  /** Growing boxes push their neighbours down on the next frame. */
  const scheduleAvoidance = useCallback((ids: string[]) => {
    pendingGrown.current.push(...ids);
    if (avoidFrame.current !== null) return;
    avoidFrame.current = requestAnimationFrame(() => {
      avoidFrame.current = null;
      const grown = pendingGrown.current;
      pendingGrown.current = [];
      const surface = surfaceRef.current;
      const state = useStore.getState();
      // Never rearrange while the user is dragging, viewing history, or in demo mode.
      const viewingHistory = Boolean(state.historyPageId);
      if (!surface || !state.currentPageId || state.dragOrigins || viewingHistory || state.demoMode) return;

      const boxes: TrackedBox[] = [];
      for (const block of state.blocks) {
        if (block.pageId !== state.currentPageId) continue;
        const el = surface.querySelector<HTMLElement>(`[data-block-id="${block.id}"]`);
        if (!el) continue;
        boxes.push({ id: block.id, x: block.x, y: block.y, w: block.width, h: el.offsetHeight, positionLocked: block.positionLocked });
      }

      const moved = computeAvoidance(boxes, grown);
      if (moved.length > 0) useStore.getState().shiftBlocks(moved);
    });
  }, []);

  /* Keep the scrollable surface tall/wide enough to hold every block. */
  const measure = useCallback(() => {
    const bodyClasses = document.body.classList;
    if (
      bodyClasses.contains('is-dragging')
      || bodyClasses.contains('is-resizing')
      || bodyClasses.contains('is-resizing-v')
      || bodyClasses.contains('is-resizing-corner')
    ) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    let bottom = PAGE_TITLE_BAND;
    let right = 0;
    const grown: string[] = [];

    surface.querySelectorAll<HTMLElement>('.block').forEach((el) => {
      bottom = Math.max(bottom, el.offsetTop + el.offsetHeight);
      right = Math.max(right, el.offsetLeft + el.offsetWidth);
      const id = el.dataset.blockId;
      if (!id) return;
      const height = el.offsetHeight;
      const previous = lastHeights.current.get(id);
      if (previous !== undefined && height > previous + 1) grown.push(id);
      lastHeights.current.set(id, height);
    });
    const recEl = surface.querySelector<HTMLElement>('.xy-desktop-rec-dock');
    if (recEl) {
      bottom = Math.max(bottom, recEl.offsetTop + recEl.offsetHeight);
      right = Math.max(right, recEl.offsetLeft + recEl.offsetWidth);
    }

    const nextHeight = Math.max(1000, bottom + 260);
    const nextWidth = right > surface.clientWidth ? right + 24 : Math.max(0, right);
    setSurfaceSize((prev) =>
      Math.abs(prev.height - nextHeight) > 24 || nextWidth > prev.width || prev.width - nextWidth > 48
        ? { width: nextWidth, height: nextHeight }
        : prev,
    );

    if (grown.length > 0) scheduleAvoidance(grown);
  }, [scheduleAvoidance]);

  const blockObserverRef = useRef<ResizeObserver | null>(null);
  const observedBlocksRef = useRef<Set<HTMLElement>>(new Set());

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const observer = new ResizeObserver(() => measure());
    blockObserverRef.current = observer;
    observedBlocksRef.current.clear();
    return () => {
      observer.disconnect();
      blockObserverRef.current = null;
      observedBlocksRef.current.clear();
    };
  }, [page?.id, pageLocked, measure]);

  useEffect(() => {
    measure();
    const surface = surfaceRef.current;
    const observer = blockObserverRef.current;
    if (!surface || !observer) return;
    const currentEls = new Set(surface.querySelectorAll<HTMLElement>('.block'));
    for (const el of observedBlocksRef.current) {
      if (!currentEls.has(el)) {
        observer.unobserve(el);
        observedBlocksRef.current.delete(el);
      }
    }
    for (const el of currentEls) {
      if (!observedBlocksRef.current.has(el)) {
        observer.observe(el);
        observedBlocksRef.current.add(el);
      }
    }
  }, [blocks, page?.id, pageLocked, measure]);

  /* Bounding box of the picked blocks, for the floating action bar. */
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || selectionCount <= 1) {
      setSelectionBox((prev) => (prev === null ? prev : null));
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = 0;
    for (const id of selection) {
      const el = surface.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
      if (!el) continue;
      found += 1;
      minX = Math.min(minX, el.offsetLeft);
      minY = Math.min(minY, el.offsetTop);
      maxX = Math.max(maxX, el.offsetLeft + el.offsetWidth);
      maxY = Math.max(maxY, el.offsetTop + el.offsetHeight);
    }
    const next = found === 0
      ? null
      : { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) };
    setSelectionBox((prev) => {
      if (prev === null && next === null) return prev;
      if (prev && next && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h) return prev;
      return next;
    });
  }, [selection, selectionCount, blocks]);

  /* Clamp the actual rendered action bar against the scroll viewport. */
  useEffect(() => {
    if (!selectionBox || selectionCount <= 1) {
      setSelectionToolbarLeft(null);
      return;
    }
    const viewport = scrollRef.current;
    const surface = surfaceRef.current;
    if (!viewport || !surface) return;
    const update = () => {
      const toolbar = surface.querySelector<HTMLElement>('.selection-actions');
      if (!toolbar) return;
      const surfaceRect = surface.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      const scale = zoom || 1;
      const visibleLeft = Math.max(0, (viewportRect.left - surfaceRect.left) / scale);
      const visibleRight = Math.min(surface.clientWidth, (viewportRect.right - surfaceRect.left) / scale);
      const visibleWidth = Math.max(0, visibleRight - visibleLeft);
      toolbar.style.setProperty('--selection-toolbar-width', `${Math.max(0, visibleWidth - 16)}px`);
      const halfWidth = toolbar.offsetWidth / 2;
      const desired = selectionBox.x + selectionBox.w / 2;
      setSelectionToolbarLeft(Math.max(visibleLeft + halfWidth + 4,
        Math.min(visibleRight - halfWidth - 4, desired)));
      const visibleTop = Math.max(0, (viewportRect.top - surfaceRect.top) / scale);
      const visibleBottom = Math.min(surface.clientHeight, (viewportRect.bottom - surfaceRect.top) / scale);
      const requestedTop = selectionBox.y - toolbar.offsetHeight - 38;
      const belowTop = Math.min(visibleBottom - toolbar.offsetHeight - 4, selectionBox.y + selectionBox.h + 8);
      const top = requestedTop < visibleTop + 4 || requestedTop + toolbar.offsetHeight > visibleBottom - 4
        ? Math.max(visibleTop + 4, belowTop)
        : requestedTop;
      toolbar.style.top = `${top}px`;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    const toolbar = surface.querySelector<HTMLElement>('.selection-actions');
    if (toolbar) {
      observer.observe(toolbar);
      toolbar.style.top = `${Math.max(4, selectionBox.y - 38)}px`;
    }
    viewport.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', update);
    };
  }, [selectionBox, selectionCount, zoom]);

  /* Reset the scroll position and pointer anchor when switching pages (unless jumping to a search hit). */
  useEffect(() => {
    lastHeights.current.clear();
    canvasPointer.x = 40;
    canvasPointer.y = 24;
    const s = useStore.getState();
    if (!s.flashBlockId && !s.searchJumpBlockId) {
      scrollRef.current?.scrollTo({ top: 0 });
    }
  }, [pageId]);

  /* Jump to (and briefly highlight) a block or specific image located through search or gallery. */
  useEffect(() => {
    if (!flashBlockId) {
      setLocateImgOverlay(null);
      return;
    }
    const surface = surfaceRef.current;
    if (!surface) return;
    const blockEl = surface.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(flashBlockId)}"]`,
    );
    if (!blockEl) {
      // Block may still be mounting right after closing Gallery or switching pages.
      const existsOnPage = useStore.getState().blocks.some(
        (b) => b.id === flashBlockId && b.pageId === pageId,
      );
      if (!existsOnPage) clearFlash();
      return;
    }

    if (flashAssetId) {
      const findTargetEl = (): HTMLElement => {
        const matchedImg = blockEl.querySelector<HTMLImageElement>(
          `img[data-asset-id="${CSS.escape(flashAssetId)}"]`,
        );
        if (matchedImg) {
          const viewport = matchedImg.closest<HTMLElement>('.image-viewport');
          return viewport ?? matchedImg;
        }
        return blockEl.querySelector<HTMLElement>('.image-viewport')
          ?? blockEl.querySelector<HTMLElement>('img')
          ?? blockEl;
      };

      let userScrolled = false;
      const scrollHost = scrollRef.current;
      const onUserScrollIntent = () => { userScrolled = true; };
      scrollHost?.addEventListener('wheel', onUserScrollIntent, { passive: true });
      scrollHost?.addEventListener('pointerdown', onUserScrollIntent, { passive: true });

      let rafId: number | null = null;
      let didInitialSmoothScroll = false;
      const startedAt = performance.now();

      const syncLocateTarget = (allowRescroll: boolean) => {
        const currentSurface = surfaceRef.current;
        if (!currentSurface) return;
        const el = findTargetEl();
        const sRect = currentSurface.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const scale = zoom || 1;
        if (r.width > 2 && r.height > 2) {
          setLocateImgOverlay({
            left: (r.left - sRect.left) / scale,
            top: (r.top - sRect.top) / scale,
            width: r.width / scale,
            height: r.height / scale,
            key: `${flashBlockId}:${flashAssetId}`,
          });
        }
        if (allowRescroll && !userScrolled) {
          if (!didInitialSmoothScroll) {
            didInitialSmoothScroll = true;
            el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
          } else if (performance.now() - startedAt < 1400 && scrollHost) {
            const hostRect = scrollHost.getBoundingClientRect();
            const outOfCenterBand = r.top < hostRect.top + 32 || r.bottom > hostRect.bottom - 32;
            if (outOfCenterBand) {
              el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
            }
          }
        }
      };

      const scheduleSync = (allowRescroll: boolean) => {
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          syncLocateTarget(allowRescroll);
        });
      };

      scheduleSync(true);
      // Re-check after async blob URLs resolve and expand layout heights.
      const retryTimers = [140, 380, 760].map((ms) => window.setTimeout(() => scheduleSync(true), ms));
      const onImgLoad = (event: Event) => {
        if (event.target instanceof HTMLImageElement) scheduleSync(true);
      };
      surface.addEventListener('load', onImgLoad, true);
      const observer = typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => scheduleSync(true))
        : null;
      observer?.observe(blockEl);
      const initialTarget = findTargetEl();
      if (initialTarget !== blockEl) observer?.observe(initialTarget);

      const clearTimer = window.setTimeout(() => {
        setLocateImgOverlay(null);
        clearFlash();
      }, 2800);

      return () => {
        window.clearTimeout(clearTimer);
        retryTimers.forEach((t) => window.clearTimeout(t));
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        observer?.disconnect();
        surface.removeEventListener('load', onImgLoad, true);
        scrollHost?.removeEventListener('wheel', onUserScrollIntent);
        scrollHost?.removeEventListener('pointerdown', onUserScrollIntent);
      };
    }

    const s = useStore.getState();
    if (!s.searchOpen || !s.searchQuery.trim()) {
      blockEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    blockEl.classList.add('is-flash');
    const timer = setTimeout(() => {
      blockEl.classList.remove('is-flash');
      clearFlash();
    }, 1800);
    return () => clearTimeout(timer);
  }, [flashBlockId, flashAssetId, pageId, displayBlocks, zoom, clearFlash]);

  /* Re-measure OCR highlight boxes once async blob images finish loading or resizing. */
  useEffect(() => {
    if (!searchOpen || !searchQuery.trim() || pageLocked) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    let rafId: number | null = null;
    const scheduleBump = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setOcrLayoutTick((t) => t + 1);
      });
    };
    const targets = Array.from(
      surface.querySelectorAll<Element>('img[data-ocr-boxes], img[data-ocr-text], .image-viewport'),
    );
    const knownSizes = new Map<Element, string>();
    for (const el of targets) {
      const r = el.getBoundingClientRect();
      knownSizes.set(el, `${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          let changed = false;
          for (const entry of entries) {
            const r = entry.target.getBoundingClientRect();
            const key = `${Math.round(r.width)}x${Math.round(r.height)}`;
            if (knownSizes.get(entry.target) !== key) {
              knownSizes.set(entry.target, key);
              changed = true;
            }
          }
          if (changed) scheduleBump();
        })
      : null;
    if (observer) {
      for (const el of targets) observer.observe(el);
    }
    const onImgLoad = (event: Event) => {
      if (event.target instanceof HTMLImageElement) scheduleBump();
    };
    surface.addEventListener('load', onImgLoad, true);
    return () => {
      observer?.disconnect();
      surface.removeEventListener('load', onImgLoad, true);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [searchOpen, searchQuery, pageId, pageLocked, displayBlocks]);

  /* Highlight every search query match in the open page and scroll to the active one. */
  useEffect(() => {
    const registry = typeof CSS !== 'undefined'
      ? (CSS as unknown as { highlights?: { set: (n: string, h: unknown) => void; delete: (n: string) => void } }).highlights
      : undefined;
    const HighlightImpl = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    const clearHighlights = () => {
      registry?.delete('mynote-search-hit');
      registry?.delete('mynote-search-current');
      surfaceRef.current
        ?.querySelectorAll<HTMLElement>('[data-search-hit], [data-search-current], [data-ocr-active]')
        .forEach((el) => {
          el.removeAttribute('data-search-hit');
          el.removeAttribute('data-search-current');
          el.removeAttribute('data-ocr-active');
        });
      setInlineOcrOverlays([]);
    };
    const q = searchQuery.trim();
    if (!searchOpen || !q || pageLocked) {
      clearHighlights();
      lastSearchScrollKeyRef.current = '';
      setSearchPageMatches([]);
      return;
    }
    const surface = surfaceRef.current;
    if (!surface) {
      clearHighlights();
      lastSearchScrollKeyRef.current = '';
      setSearchPageMatches([]);
      return;
    }

    // Clear previous image highlights before re-scanning
    surface
      .querySelectorAll<HTMLElement>('[data-search-hit], [data-search-current], [data-ocr-active]')
      .forEach((el) => {
        el.removeAttribute('data-search-hit');
        el.removeAttribute('data-search-current');
        el.removeAttribute('data-ocr-active');
      });

    const qLower = q.toLowerCase();
    const qTerms = qLower.split(/\s+/).filter(Boolean);
    const matchesOcrText = (raw: string | null): boolean => {
      if (!raw) return false;
      const lower = raw.toLowerCase();
      if (lower.includes(qLower)) return true;
      return qTerms.length > 1 && qTerms.every((term) => lower.includes(term));
    };

    // If jumping to a specific block whose only matches live inside collapsed toggles/outline nodes, expand them first.
    if (searchJumpBlockId) {
      const jumpEl = surface.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(searchJumpBlockId)}"]`);
      const editable = jumpEl?.querySelector<HTMLElement>('.block-editable');
      if (editable) {
        const visibleInBlock = collectTextMatchRanges(editable, q);
        if (visibleInBlock.length === 0) {
          const allInBlock = collectTextMatchRanges(editable, q, { includeCollapsed: true });
          const hiddenOcrImgs = Array.from(editable.querySelectorAll<HTMLElement>('img[data-ocr-text]')).filter(
            (img) => matchesOcrText(img.getAttribute('data-ocr-text'))
              && Boolean(img.closest('[data-outline-hidden="true"], .toggle-box[data-collapsed="true"]')),
          );
          if (allInBlock.length > 0 || hiddenOcrImgs.length > 0) {
            let expanded = false;
            const targets: Element[] = [
              ...allInBlock.map((r) => (r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement)).filter((n): n is Element => Boolean(n)),
              ...hiddenOcrImgs,
            ];
            for (const el of targets) {
              const toggle = el.closest<HTMLElement>('.toggle-box[data-collapsed="true"]');
              if (toggle) { toggle.setAttribute('data-collapsed', 'false'); expanded = true; }
              if (el.closest('[data-outline-hidden="true"]')) {
                editable.querySelectorAll('[data-outline-collapsed="true"]').forEach((node) => node.removeAttribute('data-outline-collapsed'));
                editable.querySelectorAll('[data-outline-hidden="true"]').forEach((node) => node.removeAttribute('data-outline-hidden'));
                expanded = true;
              }
            }
            if (expanded) {
              editable.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
        }
      }
    }

    const buildContextSnippet = (raw: string | null | undefined, centerIdx?: number, matchLen?: number): string => {
      const clean = (raw ?? '').replace(/\s+/g, ' ').trim();
      if (!clean) return q;
      const idx = centerIdx !== undefined && centerIdx >= 0
        ? centerIdx
        : clean.toLowerCase().indexOf(qLower);
      if (idx < 0) return clean.length > 56 ? `${clean.slice(0, 56)}…` : clean;
      const start = Math.max(0, idx - 18);
      const end = Math.min(clean.length, idx + (matchLen ?? q.length) + 28);
      return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
    };

    const rangeSnippet = (range: Range): string => {
      const text = range.startContainer.textContent ?? range.toString();
      return buildContextSnippet(text, range.startOffset, Math.max(1, range.endOffset - range.startOffset));
    };

    type PageSearchMatch =
      | { kind: 'text'; range: Range; blockId: string; order: number; top: number; left: number; snippet: string; label?: string }
      | {
          kind: 'image';
          el: HTMLElement;
          containerEl?: HTMLElement;
          assetId?: string;
          assetHitIndex?: number;
          blockId: string;
          order: number;
          top: number;
          left: number;
          snippet: string;
          label?: string;
        }
      | {
          kind: 'inline-ocr-box';
          key: string;
          imgEl: HTMLElement;
          assetId: string;
          assetHitIndex: number;
          surfLeft: number;
          surfTop: number;
          surfWidth: number;
          surfHeight: number;
          viewportRect: { top: number; bottom: number; left: number; right: number; width: number; height: number };
          blockId: string;
          order: number;
          top: number;
          left: number;
          snippet: string;
          label?: string;
        };

    const surfaceRect = surface.getBoundingClientRect();
    const scale = zoom || 1;
    const matches: PageSearchMatch[] = [];
    const backfillCandidates: Array<{ blockId: string; assetId: string; existingText?: string }> = [];
    const blockEls = Array.from(surface.querySelectorAll<HTMLElement>('[data-block-id]'))
      .sort((a, b) => a.offsetTop - b.offsetTop || a.offsetLeft - b.offsetLeft);
    blockEls.forEach((blockEl, order) => {
      const bId = blockEl.dataset.blockId ?? '';
      blockEl.querySelectorAll<HTMLElement>('.block-editable, .cell-editable').forEach((host) => {
        for (const range of collectTextMatchRanges(host, q)) {
          const r = range.getBoundingClientRect();
          matches.push({
            kind: 'text',
            range,
            blockId: bId,
            order,
            top: r.top,
            left: r.left,
            snippet: rangeSnippet(range),
          });
        }
      });
      blockEl.querySelectorAll<HTMLElement>('.image-viewport, img[data-ocr-text], img[data-ocr-boxes], img[data-caption]').forEach((imgEl) => {
        if (imgEl.closest('[data-outline-hidden="true"], .toggle-box[data-collapsed="true"]')) return;
        const ocrRaw = imgEl.getAttribute('data-ocr-text');
        const captionRaw = imgEl.getAttribute('data-caption');
        if (imgEl.classList.contains('image-viewport')) {
          const boxHits = Array.from(imgEl.querySelectorAll<HTMLElement>('.image-ocr-hit'));
          if (boxHits.length > 0) {
            const blk = displayBlocks.find((b) => b.id === bId);
            const assetId = blk?.image?.assetId;
            boxHits.forEach((hitEl, hitIdx) => {
              const r = hitEl.getBoundingClientRect();
              const lineText = hitEl.getAttribute('data-ocr-line');
              const mIdxAttr = hitEl.getAttribute('data-ocr-match-idx');
              const mLenAttr = hitEl.getAttribute('data-ocr-match-len');
              const hitSnippet = lineText
                ? buildContextSnippet(
                    lineText,
                    mIdxAttr !== null ? Number(mIdxAttr) : undefined,
                    mLenAttr !== null ? Number(mLenAttr) : undefined,
                  )
                : buildContextSnippet(ocrRaw);
              matches.push({
                kind: 'image',
                el: hitEl,
                containerEl: imgEl,
                assetId,
                assetHitIndex: hitIdx,
                blockId: bId,
                order,
                top: r.top,
                left: r.left,
                snippet: hitSnippet,
                label: '图片文字',
              });
            });
            return;
          }
          const ocrMatched = matchesOcrText(ocrRaw);
          const captionMatched = matchesOcrText(captionRaw);
          if (!ocrMatched && !captionMatched) return;
          if (ocrMatched) {
            const blk = displayBlocks.find((b) => b.id === bId);
            if (blk?.type === 'image' && blk.image?.assetId && (!blk.image.ocrBoxes || blk.image.ocrBoxes.length === 0)) {
              backfillCandidates.push({ blockId: bId, assetId: blk.image.assetId, existingText: blk.image.ocrText });
            }
          }
          const r = imgEl.getBoundingClientRect();
          matches.push({
            kind: 'image',
            el: imgEl,
            blockId: bId,
            order,
            top: r.top,
            left: r.left,
            snippet: buildContextSnippet(ocrMatched ? ocrRaw : captionRaw),
            label: ocrMatched ? '图片文字' : '图片备注',
          });
          return;
        }

        const boxes = parseOcrBoxes(imgEl.getAttribute('data-ocr-boxes'));
        if (boxes.length > 0) {
          const hits = matchOcrBoxes(boxes, q);
          if (hits.length > 0) {
            const imgRect = imgEl.getBoundingClientRect();
            if (imgRect.width > 0 && imgRect.height > 0) {
              const assetId = imgEl.getAttribute('data-asset-id') ?? '';
              const imgSurfLeft = (imgRect.left - surfaceRect.left) / scale;
              const imgSurfTop = (imgRect.top - surfaceRect.top) / scale;
              const imgSurfW = imgRect.width / scale;
              const imgSurfH = imgRect.height / scale;
              const pad = 2;
              hits.forEach((hit, idx) => {
                const rawSurfL = imgSurfLeft + hit.x * imgSurfW;
                const rawSurfT = imgSurfTop + hit.y * imgSurfH;
                const rawSurfW = Math.max(8, hit.w * imgSurfW);
                const rawSurfH = Math.max(10, hit.h * imgSurfH);
                const surfLeft = Math.max(imgSurfLeft, rawSurfL - pad);
                const surfTop = Math.max(imgSurfTop, rawSurfT - pad);
                const surfWidth = Math.min(imgSurfLeft + imgSurfW - surfLeft, rawSurfW + pad * 2);
                const surfHeight = Math.min(imgSurfTop + imgSurfH - surfTop, rawSurfH + pad * 2);
                const vpPad = pad * scale;
                const rawVpL = imgRect.left + hit.x * imgRect.width;
                const rawVpT = imgRect.top + hit.y * imgRect.height;
                const rawVpW = Math.max(8, hit.w * imgRect.width);
                const rawVpH = Math.max(10, hit.h * imgRect.height);
                const vpLeft = Math.max(imgRect.left, rawVpL - vpPad);
                const vpTop = Math.max(imgRect.top, rawVpT - vpPad);
                const vpWidth = Math.min(imgRect.left + imgRect.width - vpLeft, rawVpW + vpPad * 2);
                const vpHeight = Math.min(imgRect.top + imgRect.height - vpTop, rawVpH + vpPad * 2);
                const hitSnippet = hit.lineText
                  ? buildContextSnippet(hit.lineText, hit.matchIndex, hit.matchLength)
                  : buildContextSnippet(ocrRaw || hit.text);
                matches.push({
                  kind: 'inline-ocr-box',
                  key: `${bId}:${assetId}:${idx}:${hit.x.toFixed(4)}:${hit.y.toFixed(4)}`,
                  imgEl,
                  assetId,
                  assetHitIndex: idx,
                  surfLeft,
                  surfTop,
                  surfWidth,
                  surfHeight,
                  viewportRect: {
                    top: vpTop,
                    bottom: vpTop + vpHeight,
                    left: vpLeft,
                    right: vpLeft + vpWidth,
                    width: vpWidth,
                    height: vpHeight,
                  },
                  blockId: bId,
                  order,
                  top: vpTop,
                  left: vpLeft,
                  snippet: hitSnippet,
                  label: '图片文字',
                });
              });
              return;
            }
          }
        }

        const ocrMatched = matchesOcrText(ocrRaw);
        const captionMatched = matchesOcrText(captionRaw);
        if (!ocrMatched && !captionMatched) return;
        if (ocrMatched && boxes.length === 0) {
          const assetId = imgEl.getAttribute('data-asset-id');
          if (assetId) backfillCandidates.push({ blockId: bId, assetId, existingText: ocrRaw ?? undefined });
        }
        const r = imgEl.getBoundingClientRect();
        matches.push({
          kind: 'image',
          el: imgEl,
          blockId: bId,
          order,
          top: r.top,
          left: r.left,
          snippet: buildContextSnippet(ocrMatched ? ocrRaw : captionRaw),
          label: ocrMatched ? '图片文字' : '图片备注',
        });
      });
    });
    matches.sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      if (Math.abs(a.top - b.top) > 8) return a.top - b.top;
      return a.left - b.left;
    });

    // Silent one-time background coordinate backfill for legacy OCR'd images missing bounding boxes
    if (isTauriRuntime() && !readMode && !useStore.getState().demoMode && !inlineHistoryActive && backfillCandidates.length > 0) {
      const pending = backfillCandidates
        .filter((c) => {
          const key = `${c.blockId}:${c.assetId}`;
          return !backfilledOcrRef.current.has(key) && !backfillInFlightRef.current.has(key);
        })
        .slice(0, 5);
      if (pending.length > 0) {
        pending.forEach((c) => backfillInFlightRef.current.add(`${c.blockId}:${c.assetId}`));
        void (async () => {
          for (const item of pending) {
            const key = `${item.blockId}:${item.assetId}`;
            try {
              if (!mountedRef.current) continue;
              const asset = await getAsset(item.assetId);
              const blob = await resolveAssetBlob(asset);
              if (!blob || !mountedRef.current) continue;
              const res = await recognizeImageBlob(blob, { allowAiFallback: false });
              if (!mountedRef.current) continue;
              backfilledOcrRef.current.add(key);
              if (!res.boxes || res.boxes.length === 0) continue;
              const state = useStore.getState();
              const latestBlock = state.blocks.find((b) => b.id === item.blockId);
              if (!latestBlock) continue;
              const patch = updateImageOcrInBlock(
                latestBlock,
                item.assetId,
                item.existingText?.trim() || res.text,
                res.boxes,
              );
              if (patch) state.updateBlock(latestBlock.id, patch, { history: false });
            } catch {
              // Keep silent on background backfill failure
            } finally {
              backfillInFlightRef.current.delete(key);
            }
          }
        })();
      }
    }

    setSearchPageMatches(
      matches.map((m, index) => ({
        index,
        blockId: m.blockId,
        kind: m.kind === 'text' ? 'text' : 'image',
        snippet: m.snippet,
        label: m.label,
        assetId: 'assetId' in m ? m.assetId : undefined,
        assetHitIndex: 'assetHitIndex' in m ? m.assetHitIndex : undefined,
      })),
    );
    if (matches.length === 0) {
      if (searchJumpBlockId) setSearchJumpBlockId(null);
      clearHighlights();
      return;
    }
    const pendingJumpBlockId = searchJumpBlockId;
    let activeIdx = ((searchMatchIndex % matches.length) + matches.length) % matches.length;
    if (pendingJumpBlockId) {
      const jumpIdx = matches.findIndex((m) => m.blockId === pendingJumpBlockId);
      setSearchJumpBlockId(null);
      if (jumpIdx >= 0) {
        activeIdx = jumpIdx;
        if (jumpIdx !== searchMatchIndex) setSearchMatchIndex(jumpIdx);
      }
    }

    const active = matches[activeIdx];
    const textRanges = matches.filter((m): m is Extract<PageSearchMatch, { kind: 'text' }> => m.kind === 'text').map((m) => m.range);
    if (registry && HighlightImpl) {
      if (textRanges.length > 0) registry.set('mynote-search-hit', new HighlightImpl(...textRanges));
      else registry.delete('mynote-search-hit');
      if (active.kind === 'text') registry.set('mynote-search-current', new HighlightImpl(active.range));
      else registry.delete('mynote-search-current');
    }

    const nextInlineOverlays = matches
      .filter((m): m is Extract<PageSearchMatch, { kind: 'inline-ocr-box' }> => m.kind === 'inline-ocr-box')
      .map((m) => ({
        key: m.key,
        left: m.surfLeft,
        top: m.surfTop,
        width: m.surfWidth,
        height: m.surfHeight,
        active: m === active,
      }));
    setInlineOcrOverlays(nextInlineOverlays);

    for (const m of matches) {
      if (m.kind === 'image') (m.containerEl ?? m.el).setAttribute('data-search-hit', 'true');
      else if (m.kind === 'inline-ocr-box') m.imgEl.setAttribute('data-search-hit', 'true');
    }
    if (active.kind === 'image') {
      (active.containerEl ?? active.el).setAttribute('data-search-current', 'true');
      if (active.containerEl) active.el.setAttribute('data-ocr-active', 'true');
    } else if (active.kind === 'inline-ocr-box') {
      active.imgEl.setAttribute('data-search-current', 'true');
    }

    // Only auto-scroll when the user explicitly navigates (typing query, clicking prev/next, clicking a result, or switching pages).
    // Do NOT jump back when the user manually scrolls away and clicks or edits elsewhere on the page.
    const scrollNavKey = `${pageId}|${q}|${activeIdx}|${searchScrollTick}|${pendingJumpBlockId ?? ''}`;
    if (lastSearchScrollKeyRef.current !== scrollNavKey) {
      lastSearchScrollKeyRef.current = scrollNavKey;
      const scroller = scrollRef.current;
      const matchRect = active.kind === 'text'
        ? active.range.getBoundingClientRect()
        : active.kind === 'inline-ocr-box'
          ? active.viewportRect
          : active.el.getBoundingClientRect();
      if (scroller && (matchRect.width > 0 || matchRect.height > 0)) {
        const viewRect = scroller.getBoundingClientRect();
        const topOut = matchRect.top < viewRect.top + 32 || matchRect.bottom > viewRect.bottom - 32;
        const leftOut = matchRect.left < viewRect.left + 24 || matchRect.right > viewRect.right - 24;
        if (topOut || leftOut) {
          scroller.scrollBy({
            top: topOut ? matchRect.top - viewRect.top - viewRect.height * 0.36 : 0,
            left: leftOut ? matchRect.left - viewRect.left - viewRect.width * 0.3 : 0,
            behavior: 'smooth',
          });
        }
      }
    }
    return clearHighlights;
  }, [searchOpen, searchQuery, searchMatchIndex, searchScrollTick, searchJumpBlockId, pageId, pageLocked, displayBlocks, zoom, readMode, inlineHistoryActive, ocrLayoutTick, setSearchMatchIndex, setSearchPageMatches, setSearchJumpBlockId]);



  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    const blockEl = target.closest<HTMLElement>('.block');
    if (blockEl) {
      const id = blockEl.dataset.blockId;
      if (!id) return;
      const onMoveBar = Boolean(target.closest('.move-bar'));
      if (!onMoveBar && blockEl.classList.contains('block-text')) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      setCanvasMenu(null);
      const state = useStore.getState();
      if (!state.selection.includes(id)) state.selectBlock(id, false);
      setBlockMenu({ id, x: event.clientX, y: event.clientY });
      return;
    }
    if (target.closest('.page-title-band, .canvas-stats-pill, .canvas-minimap, .canvas-toc-panel, .selection-actions-bar')) {
      return;
    }
    if (!page || pageLocked || useStore.getState().demoMode) return;
    event.preventDefault();
    setBlockMenu(null);
    const point = localPoint(event);
    const canvasX = Math.max(24, Math.round(point?.x ?? canvasPointer.x));
    const canvasY = Math.max(24, Math.round((point?.y ?? PAGE_TITLE_BAND + canvasPointer.y) - PAGE_TITLE_BAND));
    canvasPointer.x = canvasX;
    canvasPointer.y = canvasY;
    setCanvasMenu({ x: event.clientX, y: event.clientY, canvasX, canvasY });
  };

  const absorbCanvasBlockRemoteImages = (blockId: string, initialHtml: string) => {
    if (!/<img\b[^>]*src\s*=\s*["']?(?:http|data:image\/)/i.test(initialHtml)) return;
    void (async () => {
      const doc = new DOMParser().parseFromString(initialHtml, 'text/html');
      const imgs = Array.from(doc.body.querySelectorAll<HTMLImageElement>('img[src^="http"]:not([data-asset-id]), img[src^="data:image/"]:not([data-asset-id])'));
      const resolved = new Map<string, string>();
      for (const img of imgs) {
        try {
          const rawSrc = img.getAttribute('src') ?? '';
          const blob = await fetchImageBlobForPaste(rawSrc);
          if (!blob || !blob.type.startsWith('image/')) continue;
          const asset = await createAsset(blob, 'pasted-image');
          resolved.set(rawSrc, asset.id);
        } catch { /* ignore */ }
      }
      if (resolved.size === 0) return;
      const liveBlock = useStore.getState().blocks.find((b) => b.id === blockId);
      if (!liveBlock) return;
      const liveDoc = new DOMParser().parseFromString(liveBlock.html || '', 'text/html');
      let changed = false;
      liveDoc.body.querySelectorAll<HTMLImageElement>('img:not([data-asset-id])').forEach((img) => {
        const rawSrc = img.getAttribute('src') ?? '';
        const assetId = resolved.get(rawSrc);
        if (!assetId) return;
        img.setAttribute('data-asset-id', assetId);
        img.removeAttribute('src');
        changed = true;
      });
      if (changed) useStore.getState().updateBlock(blockId, { html: liveDoc.body.innerHTML }, { history: false });
    })();
  };

  const pasteIntoCanvasAt = async (x: number, y: number) => {
    if (!page) return;
    const state = useStore.getState();
    if (state.clipboard.length > 0 && state.clipboardSource === 'blocks') {
      state.pasteClipboard({ x, y });
      return;
    }
    if (state.clipboardSource === 'image' && state.clipboardImage) {
      const cleanImg = sanitizeHtml(state.clipboardImage);
      if (cleanImg && /<img\b/i.test(cleanImg)) {
        addTextBlock(page.id, x, y, `<p>${cleanImg}</p>`, { focus: false, precisePosition: true });
        state.notify('图片已粘贴到画布');
        return;
      }
    }
    let html = '';
    let text = '';
    let imageFile: File | null = null;
    if (isTauriRuntime()) {
      try {
        const native = await readNativeClipboardPayload();
        html = native?.html ?? '';
        text = native?.text ?? '';
      } catch { /* fall back */ }
    }
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          if (!html && item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
          if (!text && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
          if (!imageFile) {
            const imgType = item.types.find((t) => t.startsWith('image/'));
            if (imgType) {
              const blob = await item.getType(imgType);
              imageFile = new File([blob], 'pasted-image.png', { type: imgType });
            }
          }
        }
      }
    } catch { /* fall back */ }
    if (!html && !text && !imageFile) {
      try {
        text = (await navigator.clipboard?.readText?.()) ?? '';
      } catch { /* noop */ }
    }
    if (html) {
      const sourceUrl = extractSourceUrlFromHtml(html, window.location.origin);
      const localResolved = hasUnreadableLocalImages(html)
        ? await resolveLocalImagesInPastedHtml(html)
        : { html, resolvedCount: 0, unresolvedCount: 0 };
      let clean = appendPasteSource(sanitizePastedHtml(stripClipboardHtmlHeader(localResolved.html)), sourceUrl);
      if (imageFile && !/<img\b/i.test(clean)) {
        const built = await buildInlineImageHtmlFromFile(imageFile);
        if (built) clean = isVisuallyEmpty(clean) ? built.html : `${built.html}${clean}`;
      }
      if (!isVisuallyEmpty(clean)) {
        const blockId = addTextBlock(page.id, x, y, clean, { precisePosition: true });
        absorbCanvasBlockRemoteImages(blockId, clean);
        return;
      }
    }
    if (text.trim()) {
      let bodyHtml = textToHtml(text).html;
      if (imageFile) {
        const built = await buildInlineImageHtmlFromFile(imageFile);
        if (built) bodyHtml = `${built.html}${bodyHtml}`;
      }
      addTextBlock(page.id, x, y, bodyHtml, { precisePosition: true });
      return;
    }
    if (imageFile) {
      await insertInlineImageDesktop(page.id, x, y, imageFile, { forceNewBlock: true });
      return;
    }
    state.notify('剪贴板为空或无可用内容');
  };



  /**
   * Drop a new text box at a screen point, clamped so its right edge stays
   * inside the page — otherwise clicking near the right edge widens the
   * canvas and the whole page shifts sideways.
   */
  const createTextBoxAt = (clientX: number, clientY: number) => {
    if (!page) return;
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return;
    const scale = zoom || 1;
    const rawX = (clientX - rect.left) / scale - 8;
    const rawY = (clientY - rect.top) / scale - PAGE_TITLE_BAND - 8;
    const maxX = Math.max(16, baseWidth - BLOCK_DEFAULT_WIDTH - 24);
    const x = Math.round(Math.min(Math.max(0, rawX), maxX));
    const y = Math.round(Math.max(0, rawY));
    canvasPointer.x = x;
    canvasPointer.y = y;
    addTextBlock(page.id, x, y);
  };

  const {
    startMove,
    startResize,
    startResizeHeight,
    startResizeCorner,
    startInsertSpace,
    handleSurfacePointerDown,
  } = useCanvasInteractions({
    surfaceRef,
    scrollRef,
    guideXRef,
    guideYRef,
    pointerCleanupRef,
    page,
    blocks,
    inlineHistoryActive,
    pageLocked,
    zoom,
    baseWidth,
    setSpaceDrag,
    setInsertSpaceMode,
    setMarquee,
    setOverlaySelectedIndices,
    createTextBoxAt,
  });

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('.block, .xy-desktop-rec-dock')) return;
    if (target.closest('.page-title-band')) return;
    createTextBoxAt(event.clientX, event.clientY);
  };

  const localPoint = (event: { clientX: number; clientY: number }) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const scale = zoom || 1;
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!page) return;
    const types = Array.from(event.dataTransfer.types);
    if (types.includes('application/x-mynote-inline-img')) return;
    const acceptable =
      types.includes('Files') || types.includes('application/x-mynote-page');
    if (!acceptable) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  };

  const handleDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    setDropActive(false);
    const types = Array.from(event.dataTransfer.types);
    if (types.includes('application/x-mynote-inline-img')) return;
    const acceptable =
      types.includes('Files') || types.includes('application/x-mynote-page');
    if (!acceptable) return;
    event.preventDefault();
    if (!page) return;

    const point = localPoint(event);
    if (!point) return;

    const linkedPageId = event.dataTransfer.getData('application/x-mynote-page');
    if (linkedPageId) {
      const target = pages.find((p) => p.id === linkedPageId);
      if (target) {
        addLinkBlock(page.id, point.x, point.y - PAGE_TITLE_BAND, target.id, target.title);
      }
      return;
    }

    const files = imageFilesFrom(event.dataTransfer);
    const allFiles = Array.from(event.dataTransfer.files ?? []);
    if (files.length === 0 && allFiles.length === 0) return;

    // Dropped onto a text box or table cell? Images & non-audio files land inline inside it.
    const editable = (event.target as HTMLElement).closest<HTMLElement>('.cell-editable, .block-editable');
    if (editable && allFiles.length > 0) {
      let offset = 0;
      for (const file of allFiles) {
        if (file.type.startsWith('image/') && editable.classList.contains('block-editable')) {
          window.dispatchEvent(
            new CustomEvent('mynote:inline-image', { detail: { element: editable, file } }),
          );
        } else if (file.type.startsWith('image/')) {
          await insertInlineImageDesktop(page.id, point.x, point.y - PAGE_TITLE_BAND + offset, file, { forceNewBlock: true });
          offset += 48;
        } else if (isAudioAttachment(file.name, file.type)) {
          await addAttachmentBlock(page.id, point.x, point.y - PAGE_TITLE_BAND + offset, file, file.name, file.type);
          offset += 48;
        } else {
          await insertInlineAttachmentIntoEditable(editable, file, { pageId: page.id });
        }
      }
      return;
    }

    let offset = 0;
    for (const file of allFiles) {
      if (file.type.startsWith('image/')) {
        await insertInlineImageDesktop(page.id, point.x, point.y - PAGE_TITLE_BAND + offset, file, { forceNewBlock: true });
      } else {
        await addAttachmentBlock(page.id, point.x, point.y - PAGE_TITLE_BAND + offset, file, file.name, file.type);
      }
      offset += 48;
    }
  };

  const handlePaste = async (event: React.ClipboardEvent<HTMLDivElement>) => {
    // Portaled editors (toolbars, popovers and dialogs) bubble through React's
    // tree even though their DOM is outside this surface. Ignore those events
    // so pasting into a link field never also inserts a block on the canvas.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    const target = event.target as HTMLElement;
    if (target.closest('[contenteditable="true"], input, textarea, select')) return;
    if (!page) return;
    const data = event.clipboardData;
    const html = data?.getData('text/html') ?? '';
    const plain = data?.getData('text/plain') ?? '';
    const file = imageBlobFromClipboard(data);
    if (!file || clipboardHasRichContent(data)) {
      if (!html && !plain.trim()) return;
      event.preventDefault();
      const hadLocalImg = hasUnreadableLocalImages(html);
      let sourceUrl = extractSourceUrlFromHtml(html, window.location.origin);
      const [nativeUrl, localResolved] = await Promise.all([
        html && !sourceUrl && isTauriRuntime() ? readNativeClipboardSourceUrl() : Promise.resolve(null),
        html && hadLocalImg ? resolveLocalImagesInPastedHtml(html) : Promise.resolve({ html, resolvedCount: 0, unresolvedCount: 0 }),
      ]);
      if (!sourceUrl && nativeUrl) {
        sourceUrl = normalizePastedSourceUrl(nativeUrl, window.location.origin);
      }
      if (!useStore.getState().pages.some((p) => p.id === page.id)) return;
      const isAutoMd = !html && Boolean(plain.trim()) && !file && getUiPreferences().autoConvertPastedMarkdown && looksLikeMarkdown(plain);
      let pastedHtml = html
        ? appendPasteSource(sanitizePastedHtml(stripClipboardHtmlHeader(localResolved.html)), sourceUrl)
        : (isAutoMd ? markdownToHtml(plain) : textToHtml(plain).html);
      let attachedClipboardImage = false;
      // Excel/WPS include a fallback bitmap alongside HTML tables; don't duplicate it as an image.
      if (file && !/<img\b/i.test(pastedHtml) && !/<table\b/i.test(pastedHtml)) {
        const built = await buildInlineImageHtmlFromFile(file);
        if (built) {
          pastedHtml = isVisuallyEmpty(pastedHtml) ? built.html : `${built.html}${pastedHtml}`;
          attachedClipboardImage = true;
        }
      }
      if (isVisuallyEmpty(pastedHtml)) {
        if (file) {
          void insertInlineImageDesktop(page.id, canvasPointer.x, canvasPointer.y, file, { forceNewBlock: true });
        } else if (hadLocalImg) {
          useStore.getState().notify('来源应用中的本地图片路径受浏览器沙箱限制，请单独复制图片后粘贴');
        }
        return;
      }
      const pageBlocks = useStore.getState().blocks.filter((b) => b.pageId === page.id);
      let targetX = canvasPointer.x;
      let targetY = canvasPointer.y;
      let guard = 0;
      while (guard < 24 && pageBlocks.some((b) => Math.abs(b.x - targetX) < 8 && Math.abs(b.y - targetY) < 8)) {
        targetX += 28;
        targetY += 28;
        guard += 1;
      }
      const pastedTableWidth = extractMaxInlineTableWidth(pastedHtml);
      const pastedWidth = pastedTableWidth
        ? Math.min(MAX_BLOCK_WIDTH, Math.max(BLOCK_DEFAULT_WIDTH, pastedTableWidth + 36))
        : undefined;
      const blockId = addTextBlock(page.id, targetX, targetY, pastedHtml, pastedWidth ? { width: pastedWidth } : undefined);
      if (isAutoMd && blockId) {
        const rawPlain = plain;
        const msg = '已自动将 Markdown 转为富文本';
        setToastAction({
          message: msg,
          label: '恢复纯文本',
          onAction: () => {
            useStore.getState().updateBlock(blockId, { html: textToHtml(rawPlain).html });
            useStore.getState().notify('已恢复为纯文本');
          },
        });
        useStore.getState().notify(msg);
      } else if (hadLocalImg && localResolved.unresolvedCount > 0 && !attachedClipboardImage) {
        useStore.getState().notify('已粘贴文字；来源应用中的部分本地图片无法读取，若需图片请单独复制粘贴');
      }
      if (html) absorbCanvasBlockRemoteImages(blockId, pastedHtml);
      return;
    }
    event.preventDefault();
    void insertInlineImageDesktop(page.id, canvasPointer.x, canvasPointer.y, file, { forceNewBlock: true });
  };

  if (!page) {
    return (
      <div className="canvas-empty-state">
        <div className="empty-illustration">
          <FluentIcon icon={CursorHover24Regular} size={40} />
        </div>
        <h2>还没有打开页面</h2>
        <p>在左侧页面栏选择一页，或者新建一页开始记录。</p>
      </div>
    );
  }

  if (pageLocked) {
    return (
      <CanvasLockShield
        key={`${page.id}:${pageLocked ? 'locked' : 'open'}`}
        sectionLocked={sectionLocked}
        lockTargetKind={sectionLocked ? 'section' : 'page'}
        lockTargetId={sectionLocked ? pageSection!.id : page.id}
        lockTargetName={sectionLocked ? pageSection?.name : page.title}
        lockHint={sectionLocked ? pageSection?.lockHint : page.lockHint}
      />
    );
  }

  const scaleZoom = zoom || 1;
  const canvasWidth = Math.max(760, scaleZoom < 1 ? baseWidth / scaleZoom : baseWidth, surfaceSize.width);
  const canvasHeight = Math.max(surfaceSize.height, scaleZoom < 1 ? viewportHeight / scaleZoom : viewportHeight);

  return (
    <>
      {!inlineHistoryActive && (
        <CanvasOutlineDrawer
          outlineOpen={outlineOpen}
          outlineNumbering={outlineNumbering}
          tocItems={tocItems}
          surfaceRef={surfaceRef}
          onToggleOutline={toggleOutline}
        />
      )}
      {inlineHistoryActive && (
        <div className="version-history-banner" role="region" aria-label="页面版本历史提示">
          <div className="version-history-banner-info">
            <FluentIcon icon={ErrorCircle24Regular} size={16} className="version-history-banner-icon" />
            <span className="version-history-banner-tag">版本页面</span>
            <span className="version-history-banner-text">
              {activeRevision
                ? `保存于 ${formatFullDate(activeRevision.createdAt)} · 这是一个只读的历史版本视图，选择左侧列表可切换版本。`
                : '当前页面暂无历史版本记录，编辑保存后会自动生成快照。'}
            </span>
          </div>
          <div className="version-history-banner-actions">
            {activeRevision && (
              <>
                <button
                  type="button"
                  className={`btn compact ghost ${historyDiffMode ? 'is-active' : ''}`}
                  aria-pressed={historyDiffMode}
                  onClick={() => setHistoryDiffMode((v) => !v)}
                >
                  <FluentIcon icon={BranchCompare24Regular} size={13} /> {historyDiffMode ? '返回页面视图' : '对比当前页'}
                </button>
                <button
                  type="button"
                  className="btn compact ghost"
                  onClick={() => {
                    const text = blockPlainLines(historyBlocks).join('\n');
                    if (!text) return;
                    void navigator.clipboard?.writeText(text).then(() => {
                      setHistoryCopied(true);
                      window.setTimeout(() => setHistoryCopied(false), 1800);
                    }).catch(() => {});
                  }}
                >
                  <FluentIcon icon={historyCopied ? Checkmark24Regular : Copy24Regular} size={13} />
                  {historyCopied ? '已复制' : '复制内容'}
                </button>
                {historyConfirming ? (
                  <span className="version-history-confirm">
                    <button
                      type="button"
                      className="btn compact primary"
                      onClick={() => {
                        void useStore.getState().restorePageRevision(page.id, activeRevision.id).then((ok) => {
                          if (ok) closeHistoryPage();
                        });
                        setHistoryConfirming(false);
                      }}
                    >
                      确认恢复
                    </button>
                    <button type="button" className="btn compact ghost" onClick={() => setHistoryConfirming(false)}>
                      取消
                    </button>
                  </span>
                ) : (
                  <button type="button" className="btn compact primary" onClick={() => setHistoryConfirming(true)}>
                    <FluentIcon icon={ArrowReset24Regular} size={13} /> 恢复此版本
                  </button>
                )}
                <button
                  type="button"
                  className="btn compact ghost"
                  title="删除当前选中的历史版本"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: '删除此历史版本',
                      message: `将永久删除保存于 ${formatFullDate(activeRevision.createdAt)} 的历史快照，并自动释放不再被引用的图片与附件。`,
                      confirmLabel: '确认删除',
                      danger: true,
                    });
                    if (!ok) return;
                    await useStore.getState().deletePageRevision(page.id, activeRevision.id);
                  }}
                >
                  <FluentIcon icon={Delete24Regular} size={13} /> 删除版本
                </button>
                <button
                  type="button"
                  className="btn compact ghost"
                  title="清空此页面的全部历史版本"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: '清空本页历史',
                      message: '将清空当前页面的全部历史版本，并立即释放仅被这些历史引用的图片与附件。当前页面内容不受影响。',
                      confirmLabel: '清空历史',
                      danger: true,
                    });
                    if (!ok) return;
                    await useStore.getState().clearPageRevisions(page.id);
                  }}
                >
                  清空历史
                </button>
              </>
            )}
            <button type="button" className="btn compact ghost" onClick={closeHistoryPage} title="退出版本历史视图">
              <FluentIcon icon={Dismiss24Regular} size={13} /> 关闭
            </button>
          </div>
        </div>
      )}
      <div
        className={`canvas-scroll ${spaceHeld ? 'is-pan-ready' : ''} ${isPanning ? 'is-panning' : ''}`}
        ref={attachScrollRef}
        onPaste={handlePaste}
        onContextMenu={inlineHistoryActive ? undefined : handleContextMenu}
        onPointerDownCapture={(event) => {
          if (!scrollEl) return;
          if (!((spaceHeld && event.button === 0) || event.button === 1)) return;
          event.preventDefault();
          event.stopPropagation();
          const startX = event.clientX;
          const startY = event.clientY;
          const originLeft = scrollEl.scrollLeft;
          const originTop = scrollEl.scrollTop;
          setIsPanning(true);
          const onMove = (move: PointerEvent) => {
            scrollEl.scrollLeft = originLeft - (move.clientX - startX);
            scrollEl.scrollTop = originTop - (move.clientY - startY);
          };
          const cleanup = () => {
            setIsPanning(false);
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', cleanup);
            window.removeEventListener('pointercancel', cleanup);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', cleanup);
          window.addEventListener('pointercancel', cleanup);
        }}
      >
        <div
          className="canvas-zoomer"
          style={{
            width: canvasWidth * zoom,
            height: canvasHeight * zoom,
          }}
        >
          <div
            className={`canvas-surface ${dropActive ? 'is-drop-target' : ''} ${inlineHistoryActive || readMode ? 'is-history-readonly' : ''}`}
            ref={surfaceRef}
            data-paper={paper}
            style={{
              width: canvasWidth,
              minHeight: canvasHeight,
              ...(zoom === 1 ? {} : { zoom }),
            }}
            onPointerDown={inlineHistoryActive || readMode ? undefined : handleSurfacePointerDown}
            onDoubleClick={inlineHistoryActive || readMode ? undefined : handleDoubleClick}
            onContextMenu={inlineHistoryActive || readMode ? undefined : handleContextMenu}
            onDragOver={inlineHistoryActive || readMode ? undefined : handleDragOver}
            onDragLeave={() => setDropActive(false)}
            onDrop={inlineHistoryActive || readMode ? undefined : handleDrop}
            onBeforeInputCapture={inlineHistoryActive || readMode ? (e) => e.preventDefault() : undefined}
            onPasteCapture={inlineHistoryActive || readMode ? (e) => e.preventDefault() : undefined}
          >
          <div className="page-title-band" contentEditable={false}>
            {inlineHistoryActive || readMode || useStore.getState().demoMode ? (
              <h1
                className="page-title-input is-readonly"
                aria-label="页面标题"
              >
                {(inlineHistoryActive && activeRevision ? activeRevision.snapshot.page.title : titleDraft) || '无标题页面'}
              </h1>
            ) : (
              <input
                className="page-title-input"
                aria-label="页面标题"
                value={titleDraft}
                spellCheck={false}
                placeholder="无标题页面"
                onFocus={() => useStore.getState().clearSelection()}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  if ((titleDraft.trim() || '未命名页面') !== page.title) renamePage(page.id, titleDraft);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    (e.target as HTMLInputElement).blur();
                  }
                  if (e.key === 'Escape') {
                    setTitleDraft(page.title);
                    (e.target as HTMLInputElement).blur();
                  }
                }}
              />
            )}
            <div className="page-title-details">
              {dateEditing && !inlineHistoryActive && !readMode && !useStore.getState().demoMode ? (
                <input
                  type="datetime-local"
                  className="page-title-date-input"
                  autoFocus
                  defaultValue={toLocalInput(page.createdAt)}
                  onFocus={() => useStore.getState().clearSelection()}
                  onBlur={(e) => {
                    const parsed = new Date(e.target.value).getTime();
                    if (Number.isFinite(parsed)) useStore.getState().setPageDate(page.id, parsed);
                    else useStore.getState().notify('日期格式无效，已保留原日期');
                    setDateEditing(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setDateEditing(false);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="page-title-meta"
                  disabled={inlineHistoryActive || readMode || useStore.getState().demoMode}
                  title={inlineHistoryActive ? '历史版本保存时间' : readMode ? '只读模式下不可修改日期' : '点击修改日期和时间'}
                  aria-label={`页面日期：${formatFullDate(inlineHistoryActive && activeRevision ? activeRevision.createdAt : page.createdAt)}`}
                  onClick={() => {
                    if (inlineHistoryActive || readMode || useStore.getState().demoMode) return;
                    useStore.getState().clearSelection();
                    setDateEditing(true);
                  }}
                >
                  {formatFullDate(inlineHistoryActive && activeRevision ? activeRevision.createdAt : page.createdAt)}
                </button>
              )}
              {!inlineHistoryActive && <PageBacklinks key={page.id} />}
              {!inlineHistoryActive && (page.lockHash || pageSection?.lockHash) && (
                <button
                  type="button"
                  className="page-lock-status-chip"
                  title="点击立即重新锁定"
                  onClick={() => {
                    if (page.lockHash) useStore.getState().lockTarget(page.id);
                    if (pageSection?.lockHash) useStore.getState().lockTarget(pageSection.id);
                  }}
                >
                  <FluentIcon icon={LockOpen24Regular} size={12} /> 已解锁 · 点击锁定
                </button>
              )}
              <PageTagsBar
                pageId={page.id}
                tags={inlineHistoryActive && activeRevision ? activeRevision.snapshot.page.tags : page.tags}
                readOnly={inlineHistoryActive || readMode || useStore.getState().demoMode}
              />
            </div>
            <div className="page-title-rule" />
          </div>

          {inlineHistoryActive && historyDiffMode ? (
            <div className="canvas-history-diff" role="region" aria-label="版本内容差异">
              <div className="canvas-history-diff-head">
                <span>相比此历史版本，当前页面的文本变化：</span>
                <span className="canvas-history-diff-legend">
                  <em className="is-add">+ 当前新增</em>
                  <em className="is-remove">− 历史原有/已删</em>
                </span>
              </div>
              {historyDiffLines.length === 0 ? (
                <p className="canvas-history-diff-empty">两个版本正文文本完全一致。</p>
              ) : (
                historyDiffLines.map((line, idx) => (
                  <div key={`${idx}:${line.type}`} className={`canvas-history-diff-line is-${line.type}`}>
                    <span>{line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}</span>
                    <span>{line.text || ' '}</span>
                  </div>
                ))
              )}
            </div>
          ) : (
            orderedDisplayBlocks.map((block) => (
              <BlockView
                key={`${inlineHistoryActive ? activeRevision?.id ?? 'cur' : 'live'}:${block.id}`}
                block={block}
                outlineLabels={inlineHistoryActive ? undefined : outline?.get(block.id)}
                selected={!inlineHistoryActive && selection.includes(block.id)}
                soloSelected={!inlineHistoryActive && selection.length === 1 && selection.includes(block.id)}
                showResize={!inlineHistoryActive && selection.length <= 1}
                onStartMove={inlineHistoryActive ? () => {} : startMove}
                onStartResize={inlineHistoryActive ? () => {} : startResize}
                onStartResizeHeight={inlineHistoryActive ? () => {} : startResizeHeight}
                onStartResizeCorner={inlineHistoryActive ? () => {} : startResizeCorner}
              />
            ))
          )}

          {!inlineHistoryActive && !pageLocked && (() => {
            const nextAudioBlockY = blocks.length > 0
              ? blocks.reduce((max, b) => Math.max(max, b.y + (b.height ?? 140)), 24) + 18
              : 24;
            return (
              <VoiceRecorderBar
                variant="desktop-inline"
                currentPageId={page.id}
                desktopTop={PAGE_TITLE_BAND + nextAudioBlockY}
                desktopBlockY={nextAudioBlockY}
                desktopMaxX={Math.max(16, baseWidth - 460)}
              />
            );
          })()}

          <div ref={guideXRef} className="snap-guide is-vertical" style={{ opacity: 0 }} />
          <div ref={guideYRef} className="snap-guide is-horizontal" style={{ opacity: 0 }} />

          <CanvasConnectorsLayer
            page={page}
            blocks={orderedDisplayBlocks}
            surfaceRef={surfaceRef}
            canvasWidth={canvasWidth}
            canvasHeight={canvasHeight}
            zoom={zoom}
            selection={selection}
            inlineHistoryActive={inlineHistoryActive}
            historyConnectors={activeRevision?.snapshot.page.connectors}
            pageLocked={pageLocked}
            readMode={readMode}
            drawMode={drawMode}
          />

          <CanvasInkLayer
            page={page}
            blocks={blocks}
            canvasWidth={canvasWidth}
            canvasHeight={canvasHeight}
            inlineHistoryActive={inlineHistoryActive}
            historyOverlayStrokes={activeRevision?.snapshot.page.overlayStrokes}
            pageLocked={pageLocked}
            selectedIndices={overlaySelectedIndices}
            onSelectIndices={setOverlaySelectedIndices}
          />

          {marquee && (
            <div
              className="marquee"
              style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
            />
          )}

          {insertSpaceMode && !inlineHistoryActive && !pageLocked && !useStore.getState().demoMode && (
            <div
              className="insert-space-overlay"
              role="application"
              aria-label={spaceAdjustMode === 'collapse' ? '收拢垂直空间覆盖层' : '插入垂直空间覆盖层'}
              style={{ top: PAGE_TITLE_BAND }}
              onPointerMove={(event) => {
                if (spaceDrag) return;
                const surface = surfaceRef.current;
                if (!surface) return;
                const rect = surface.getBoundingClientRect();
                const scale = zoom || 1;
                setSpaceHoverY(Math.max(0, Math.round((event.clientY - rect.top) / scale - PAGE_TITLE_BAND)));
              }}
              onPointerLeave={() => {
                if (!spaceDrag) setSpaceHoverY(null);
              }}
              onPointerDown={startInsertSpace}
              onDoubleClick={(event) => {
                if (spaceAdjustMode !== 'collapse' || !page) return;
                const surface = surfaceRef.current;
                if (!surface) return;
                event.preventDefault();
                event.stopPropagation();
                const rect = surface.getBoundingClientRect();
                const scale = zoom || 1;
                const splitY = Math.max(0, Math.round((event.clientY - rect.top) / scale - PAGE_TITLE_BAND));

                // Measure live bottom of blocks above splitY, and top of movable blocks/strokes below splitY.
                let nearestAboveBottom = 0;
                const domHeights = new Map<string, number>();
                for (const el of Array.from(surface.querySelectorAll<HTMLElement>('.block[data-block-id]'))) {
                  const bid = el.getAttribute('data-block-id');
                  if (bid) domHeights.set(bid, el.offsetHeight || 0);
                }
                let minBelowY = Infinity;
                for (const b of blocks) {
                  if (b.positionLocked) continue;
                  if (b.y >= splitY) {
                    minBelowY = Math.min(minBelowY, b.y);
                  } else {
                    const h = domHeights.get(b.id) ?? b.height ?? 120;
                    const bottom = b.y + h;
                    if (bottom <= splitY + 8) nearestAboveBottom = Math.max(nearestAboveBottom, bottom);
                  }
                }
                const originStrokes = page.overlayStrokes ?? [];
                for (const s of originStrokes) {
                  if (s.points.length === 0) continue;
                  const minY = s.points.reduce((m, pt) => Math.min(m, pt[1]), Infinity);
                  if (minY >= splitY) minBelowY = Math.min(minBelowY, minY);
                }
                if (!Number.isFinite(minBelowY)) {
                  useStore.getState().notify('下方没有可收拢的内容');
                  return;
                }
                const targetGap = 24;
                const desiredTop = nearestAboveBottom > 0 ? nearestAboveBottom + targetGap : targetGap;
                const collapseDelta = Math.round(desiredTop - minBelowY);
                if (collapseDelta >= -4) {
                  useStore.getState().notify('此处已无多余空白可收拢');
                  return;
                }
                const shift = computeInsertSpaceShift(blocks, originStrokes, splitY, collapseDelta);
                if (shift.deltaY >= 0) {
                  useStore.getState().notify('此处已无多余空白可收拢');
                  return;
                }
                useStore.getState().pushSnapshot('layout');
                const movedStrokeSet = new Set(shift.movedStrokeIndices);
                const nextStrokes = originStrokes.length > 0
                  ? originStrokes.map((s, idx) => (movedStrokeSet.has(idx) ? translateStroke(s, 0, shift.deltaY) : s))
                  : null;
                useStore.getState().applyVerticalSpace(page.id, shift.movedBlocks, nextStrokes, { persist: true });
                setInsertSpaceMode(false);
                useStore.getState().notify(`已一键收拢 ${Math.abs(shift.deltaY)}px 空白空间`);
              }}
            >
              {spaceDrag ? (
                <>
                  <div
                    className={`insert-space-band ${spaceDrag.deltaY < 0 ? 'is-collapse' : ''}`}
                    style={{
                      top: spaceDrag.deltaY >= 0 ? spaceDrag.splitY : Math.max(0, spaceDrag.splitY + spaceDrag.deltaY),
                      height: Math.abs(spaceDrag.deltaY),
                    }}
                  />
                  <div className={`insert-space-line is-dragging ${spaceDrag.deltaY < 0 ? 'is-collapse' : ''}`} style={{ top: Math.max(0, spaceDrag.splitY + spaceDrag.deltaY) }}>
                    <span className={`insert-space-badge ${spaceDrag.deltaY < 0 ? 'is-collapse' : ''}`}>
                      {spaceDrag.deltaY > 0
                        ? `↓ 插入空间 +${spaceDrag.deltaY}px`
                        : spaceDrag.deltaY < 0
                          ? `↑ 收拢空间 ${Math.abs(spaceDrag.deltaY)}px`
                          : '上下拖动调整空间'}
                    </span>
                  </div>
                </>
              ) : spaceHoverY !== null ? (
                <div className={`insert-space-line ${spaceAdjustMode === 'collapse' ? 'is-collapse' : ''}`} style={{ top: spaceHoverY }}>
                  <span className={`insert-space-badge ${spaceAdjustMode === 'collapse' ? 'is-collapse' : ''}`}>
                    {spaceAdjustMode === 'collapse'
                      ? '↑ 向上拖动收拢空白 · 或双击此处一键消除空白 · Esc 退出'
                      : '↓ 向下拖动插入空白空间（可向上微调）· Esc 退出'}
                  </span>
                </div>
              ) : null}
            </div>
          )}

          <CanvasSelectionToolbar
            selectionBox={selectionBox}
            selectionCount={selectionCount}
            selectionToolbarLeft={selectionToolbarLeft}
            movableSelectionCount={movableSelectionCount}
            selectionSizes={selectionSizes}
            alignSelection={alignSelection}
            distributeSelection={distributeSelection}
            duplicateSelection={duplicateSelection}
            deleteSelection={deleteSelection}
          />

          {(inlineOcrOverlays.length > 0 || locateImgOverlay) && (
            <div
              className="canvas-inline-ocr-layer"
              aria-hidden="true"
              style={{ zIndex: Math.max(9990, displayBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 2) }}
            >
              {inlineOcrOverlays.map((ov) => (
                <span
                  key={ov.key}
                  className="image-ocr-hit"
                  data-ocr-active={ov.active ? 'true' : undefined}
                  style={{
                    left: ov.left,
                    top: ov.top,
                    width: ov.width,
                    height: ov.height,
                  }}
                />
              ))}
              {locateImgOverlay && (
                <span
                  key={locateImgOverlay.key}
                  className="image-ocr-hit gallery-locate-img-hit"
                  data-ocr-active="true"
                  style={{
                    left: locateImgOverlay.left,
                    top: locateImgOverlay.top,
                    width: locateImgOverlay.width,
                    height: locateImgOverlay.height,
                  }}
                />
              )}
            </div>
          )}

          {dropActive && <div className="drop-hint">松手即可插入</div>}
          </div>
        </div>
      </div>

      {!inlineHistoryActive && (
        <div className="canvas-stats-pill" aria-label="页面字数统计">
          <span>{pageStats.words} 字</span>
          <span aria-hidden="true">·</span>
          <span>{pageStats.chars} 字符</span>
          <span aria-hidden="true">·</span>
          <span>{pageStats.count} 块</span>
        </div>
      )}

      <CanvasMinimap
        visible={!inlineHistoryActive}
        minimapOpen={minimapOpen}
        onToggleMinimap={() => setMinimapOpen((v) => !v)}
        displayBlocks={displayBlocks}
        selection={selection}
        canvasWidth={canvasWidth}
        canvasHeight={canvasHeight}
        baseWidth={baseWidth}
        viewportHeight={viewportHeight}
        zoom={zoom}
        scrollPos={scrollPos}
        scrollEl={scrollEl}
      />

      <CanvasContextMenus
        blockMenu={blockMenu}
        canvasMenu={canvasMenu}
        page={page}
        blocks={blocks}
        baseWidth={baseWidth}
        clipboardCount={clipboardCount}
        clipboardSource={clipboardSource}
        outlineOpen={outlineOpen}
        onCloseBlockMenu={() => setBlockMenu(null)}
        onCloseCanvasMenu={() => setCanvasMenu(null)}
        onAddTextBlock={addTextBlock}
        onPasteIntoCanvasAt={pasteIntoCanvasAt}
        onAddAttachmentBlock={addAttachmentBlock}
        onToggleOutline={toggleOutline}
      />
    </>
  );
}
