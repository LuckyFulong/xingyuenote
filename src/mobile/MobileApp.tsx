import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Add24Filled,
  ArrowDownload24Regular,
  ArrowMaximize24Regular,
  ArrowRedo24Regular,
  ArrowUndo24Regular,
  Checkmark24Regular,
  CheckmarkCircle24Filled,
  ChevronDown24Regular,
  ChevronLeft24Regular,
  Circle24Regular,
  Clock24Regular,
  Cloud24Regular,
  Delete24Regular,
  Edit24Regular,
  FolderArrowRight24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  MoreHorizontal24Regular,
  Navigation24Regular,
  Pen24Regular,
  Pin24Filled,
  Pin24Regular,
  Search24Regular,
  Settings24Regular,
  ShareAndroid24Regular,
  Star24Filled,
  Star24Regular,
  Dismiss24Regular,
} from '@fluentui/react-icons';
import { FluentIcon, ListTodoIcon } from '../shared/ui/FluentIcon';
import { useStore } from '../store';
import { htmlToText } from '../editor';
import { blockToText, countNoteCharacters } from '../blocks';
import { isPageLocked, isSectionLocked } from '../security';
import { insertTodoMarkerAtLine, todoMarkerHtml } from '../todoMarker';
import { exportPageMarkdownPackage } from '../markdownExport';
import { acquireAssetUrl, releaseAssetUrl } from '../assets';
import { strokesBoundingBox } from '../inkGeometry';
import { collectTextMatchRanges } from '../searchMatch';
import { downloadBlob } from '../utils';
import { TextBlock } from '../features/blocks/TextBlock';
import { TableBlock } from '../features/blocks/TableBlock';
import { ImageBlock } from '../features/blocks/ImageBlock';
import { AttachmentBlock } from '../features/blocks/AttachmentBlock';
import { InlineAttachmentController } from '../features/blocks/InlineAttachmentController';
import { insertInlineAttachmentIntoEditable } from '../inlineAttachment';
import { isAudioAttachment } from '../features/audio/audioRecorder';
import { renderInkStrokeElement } from '../features/blocks/InkBlock';
import { ImageLightbox } from '../shared/ui/ImageLightbox';
import { PageLinkPicker } from '../features/search/PageLinkPicker';
import { ConflictBanner } from '../shared/ui/ConflictBanner';
import { Toast } from '../shared/ui/Toast';
import { EquationEditorGate } from '../shared/ui/LazyModals';
import { SaveStatus } from '../shared/ui/SaveStatus';
import { LockPromptDialog } from '../shared/ui/LockPromptDialog';
import { ConfirmDialog, confirmDialog, promptDialog } from '../shared/ui/ConfirmDialog';
import { TodoSummary } from '../features/search/TodoSummary';
import { GlobalVoiceRecorderPill } from '../features/audio/GlobalVoiceRecorderPill';
import { syncNativeSafeAreaInsets, syncNativeSystemBars } from '../platform';
import { MobileDrawer, type MobileFilter } from './MobileDrawer';
import { MobileBottomSheet } from './MobileBottomSheet';
import { formatEditorDate, formatNoteDate, greetingForNow, gridPreviewSnippet, timelineGroupLabel } from './mobileFormat';
import { MobileEditorToolbar } from './MobileEditorToolbar';
import { MobileSettings } from './MobileSettings';
import { MobileInkMode } from './MobileInkMode';
import { MobileVersionHistory } from './MobileVersionHistory';
import { MobilePullSync } from './MobilePullSync';
import { MobileTrash } from './MobileTrash';
import { MobileGlobalSearch, MobileInNoteSearchBar } from './MobileSearch';
import { captureFlowInsertion, compareMobileBlocks, locateFlowInsertion, planFlowInsertion, type FlowInsertionAnchor } from './mobileFlow';
import { resolveStyleRange, restoreStyleSelectionFocus, usableStyleSelection, type StyleSelection } from './mobileStyleSelection';
import { focusTextBlockEdge } from '../features/blocks/textBlockEditing';
import type { Block, InkData, InkStroke, Page, Section } from '../types';
import './MobileApp.css';
import './MobileFlow.css';
import './fluent2Tokens.css';
import './MobileFluent2.css';
import './MobileFluent2Overlays.css';
import './MobileVersionHistory.css';
import './MobileSecurity.css';
import './MobilePullSync.css';
import {
  buildOverlayPreview,
  computeCardFlipMetrics,
  computePageCardMeta,
  editableTitleValue,
  INSERTED_TABLE_WIDTH,
  MOBILE_PAGE_BATCH,
  MobileImageThumb,
  OBJECT_LABELS,
  TIP_DISMISSED_KEY,
  VIEW_MODE_KEY,
  type FlipMetrics,
  type InkSession,
  type MobileObjectKind,
  type MobileScreen,
  type PageCardMeta,
  type ViewMode,
} from './mobileAppHelpers';
import {
  MobileBatchLockSheet,
  MobileBlockActionSheet,
  MobileEditorMoreSheet,
  MobileMoveSectionSheet,
} from './MobileActionSheets';
import { MobileHomeStage } from './MobileHomeStage';
import { MobileEditorStage } from './MobileEditorStage';
import { useMobileRuntimeEffects } from './useMobileRuntimeEffects';

export default function MobileApp() {
  const demoMode = useStore((s) => s.demoMode);
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const blocks = useStore((s) => s.blocks);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const currentPageId = useStore((s) => s.currentPageId);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const trashOpen = useStore((s) => s.trashOpen);
  const undoStack = useStore((s) => s.undoStack);
  const redoStack = useStore((s) => s.redoStack);

  const selectNotebook = useStore((s) => s.selectNotebook);
  const selectSection = useStore((s) => s.selectSection);
  const selectPage = useStore((s) => s.selectPage);
  const movePage = useStore((s) => s.movePage);
  const blocksHydrated = useStore((s) => s.blocksHydrated);
  const ensureAllBlocksLoaded = useStore((s) => s.ensureAllBlocksLoaded);
  const mobileScreenRequest = useStore((s) => s.mobileScreenRequest);
  const focusBlockId = useStore((s) => s.focusBlockId);
  const flashBlockId = useStore((s) => s.flashBlockId);
  const consumeFocus = useStore((s) => s.consumeFocus);
  const clearFlash = useStore((s) => s.clearFlash);
  const unlockTarget = useStore((s) => s.unlockTarget);
  const lockTarget = useStore((s) => s.lockTarget);
  const lockAllProtected = useStore((s) => s.lockAllProtected);
  const openLockPrompt = useStore((s) => s.openLockPrompt);
  const lockPromptTarget = useStore((s) => s.lockPromptTarget);
  const openInlineHistory = useStore((s) => s.openInlineHistory);
  const closeHistoryPage = useStore((s) => s.closeHistoryPage);
  const historyPageId = useStore((s) => s.historyPageId);
  const createNotebook = useStore((s) => s.createNotebook);
  const renameNotebook = useStore((s) => s.renameNotebook);
  const deleteNotebook = useStore((s) => s.deleteNotebook);
  const createSection = useStore((s) => s.createSection);
  const renameSection = useStore((s) => s.renameSection);
  const deleteSection = useStore((s) => s.deleteSection);
  const createPage = useStore((s) => s.createPage);
  const renamePage = useStore((s) => s.renamePage);
  const deletePage = useStore((s) => s.deletePage);
  const deletePages = useStore((s) => s.deletePages);
  const movePagesToSection = useStore((s) => s.movePagesToSection);
  const toggleFavorite = useStore((s) => s.toggleFavorite);
  const setPagesFavorite = useStore((s) => s.setPagesFavorite);
  const togglePagePin = useStore((s) => s.togglePagePin);
  const setPagesPinned = useStore((s) => s.setPagesPinned);
  const lockPagesBatch = useStore((s) => s.lockPagesBatch);
  const searchJumpBlockId = useStore((s) => s.searchJumpBlockId);
  const setSearchJumpBlockId = useStore((s) => s.setSearchJumpBlockId);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const closeSettings = useCallback(() => toggleSettings(false), [toggleSettings]);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const openLinkPicker = useStore((s) => s.openLinkPicker);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const clearUndoHistory = useStore((s) => s.clearUndoHistory);
  const addTextBlock = useStore((s) => s.addTextBlock);
  const addTableBlock = useStore((s) => s.addTableBlock);
  const addAttachmentBlock = useStore((s) => s.addAttachmentBlock);
  const addInkBlock = useStore((s) => s.addInkBlock);
  const deleteBlock = useStore((s) => s.deleteBlock);
  const notify = useStore((s) => s.notify);

  const [screen, setScreen] = useState<MobileScreen>('list');
  const [filter, setFilter] = useState<MobileFilter>({ kind: 'all' });
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem(VIEW_MODE_KEY) === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  const [tipDismissed, setTipDismissed] = useState(() => {
    try {
      return localStorage.getItem(TIP_DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [homeMoreOpen, setHomeMoreOpen] = useState(false);
  const [editorSheetOpen, setEditorSheetOpen] = useState(false);
  const [moveTargetIds, setMoveTargetIds] = useState<string[] | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedPageIds, setSelectedPageIds] = useState<Set<string>>(new Set());
  const [openSwipeId, setOpenSwipeId] = useState<string | null>(null);
  const [batchLockOpen, setBatchLockOpen] = useState(false);
  const [batchLockPwd, setBatchLockPwd] = useState('');
  const [batchLockConfirm, setBatchLockConfirm] = useState('');
  const [batchLockHint, setBatchLockHint] = useState('');
  const [batchLockError, setBatchLockError] = useState('');
  const [batchLockSubmitting, setBatchLockSubmitting] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [inNoteSearchOpen, setInNoteSearchOpen] = useState(false);
  const [inNoteSearchAutoFocus, setInNoteSearchAutoFocus] = useState(false);
  const [inNoteSearchQuery, setInNoteSearchQuery] = useState('');
  const [inNoteSearchMatchIndex, setInNoteSearchMatchIndex] = useState(0);
  const [inNoteSearchMatchCount, setInNoteSearchMatchCount] = useState(0);
  const [blockMenuId, setBlockMenuId] = useState<string | null>(null);
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [inkSession, setInkSession] = useState<InkSession | null>(null);
  const [todosOpen, setTodosOpen] = useState(false);
  const [isEditingFocus, setIsEditingFocus] = useState(false);
  const [standaloneTableFocused, setStandaloneTableFocused] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(MOBILE_PAGE_BATCH);
  const [zoomOrigin, setZoomOrigin] = useState<{ x: string; y: string } | null>(null);
  const [openFlip, setOpenFlip] = useState<FlipMetrics | null>(null);
  const [editorClosing, setEditorClosing] = useState<{ x: string; y: string; flip: FlipMetrics | null } | null>(null);

  const mainLayerRef = useRef<HTMLDivElement>(null);
  const homeStageRef = useRef<HTMLDivElement>(null);
  const editorStageRef = useRef<HTMLDivElement>(null);
  const closingTimerRef = useRef<number | null>(null);
  const freshEmptyPageIdRef = useRef<string | null>(null);
  const lastKeyboardHideAtRef = useRef(0);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const savedListScrollTopRef = useRef(0);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressCardClickRef = useRef(false);
  const homeSwipeRef = useRef<{ x: number; y: number; t: number; inSwipeCard: boolean; wasSwipeRowOpen: boolean } | null>(null);
  const swipeRowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const closingSwipeIdsRef = useRef<Set<string>>(new Set());
  const returnToSearchRef = useRef(false);
  const activeLockSessionRef = useRef<{ pageId: string; sectionId: string } | null>(null);
  const imageTapAtRef = useRef(-Infinity);
  const openedPageIdRef = useRef<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleComposingRef = useRef(false);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const pendingImageSelectionRef = useRef<StyleSelection | null>(null);
  const pendingAttachmentAnchorRef = useRef<FlowInsertionAnchor | undefined>(undefined);
  const summaryCacheRef = useRef(new WeakMap<Page, { blocksRef: Block[] | undefined; locked: boolean; meta: PageCardMeta }>());
  const cachedCountsRef = useRef<{
    all: number;
    text: number;
    ink: number;
    todo: number;
    favorites: number;
    bySection: Record<string, number>;
  }>({ all: 0, text: 0, ink: 0, todo: 0, favorites: 0, bySection: {} });
  const cachedFilteredPagesRef = useRef<Page[]>([]);

  const switchToEditor = useCallback((originEl?: EventTarget | null, targetPageId?: string | null) => {
    if (closingTimerRef.current !== null) {
      window.clearTimeout(closingTimerRef.current);
      closingTimerRef.current = null;
    }
    setEditorClosing(null);
    if (listScrollRef.current) {
      savedListScrollTopRef.current = listScrollRef.current.scrollTop;
    }
    openedPageIdRef.current = targetPageId ?? useStore.getState().currentPageId ?? null;
    if (originEl instanceof Element) {
      const flip = computeCardFlipMetrics(originEl);
      setOpenFlip(flip);
      const rect = originEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setZoomOrigin({
          x: `${Math.round(rect.left + rect.width / 2)}px`,
          y: `${Math.round(rect.top + rect.height / 2)}px`,
        });
      } else {
        setZoomOrigin({ x: '50%', y: '46%' });
      }
    } else {
      setOpenFlip(null);
      setZoomOrigin(null);
    }
    setScreen('editor');
  }, []);

  const closeToList = useCallback((_closingTitle?: string) => {
    if (closingTimerRef.current !== null) {
      window.clearTimeout(closingTimerRef.current);
      closingTimerRef.current = null;
    }
    const returnToSearch = returnToSearchRef.current;
    returnToSearchRef.current = false;

    const state = useStore.getState();
    const exitingPage = state.pages.find((p) => p.id === state.currentPageId);
    const exitingSection = exitingPage ? state.sections.find((s) => s.id === exitingPage.sectionId) : undefined;
    const closingPageId = exitingPage?.id ?? openedPageIdRef.current;
    if (exitingPage?.lockHash && state.unlockedIds.includes(exitingPage.id)) {
      state.lockTarget(exitingPage.id, { silent: true });
    }
    if (exitingSection?.lockHash && state.unlockedIds.includes(exitingSection.id)) {
      state.lockTarget(exitingSection.id, { silent: true });
    }
    activeLockSessionRef.current = null;

    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const liveFlip = openFlip ?? (
      !reduced && !returnToSearch && closingPageId
        ? computeCardFlipMetrics(listScrollRef.current?.querySelector<HTMLElement>(`[data-page-card-id="${CSS.escape(closingPageId)}"]`))
        : null
    );

    const isFreshEmpty = Boolean(
      exitingPage
      && freshEmptyPageIdRef.current === exitingPage.id
      && !exitingPage.title.trim()
      && state.blocks
        .filter((b) => b.pageId === exitingPage.id)
        .every((b) => (
          b.type === 'text'
          && !b.image
          && !b.table
          && !b.attachment
          && !b.ink
          && !htmlToText(b.html || '').trim()
        )),
    );
    freshEmptyPageIdRef.current = null;
    if (isFreshEmpty && exitingPage) {
      state.deletePage(exitingPage.id);
    } else if (exitingPage) {
      state.pruneEphemeralBlocks(exitingPage.id);
    }

    flushSync(() => {
      setScreen('list');
      setIsEditingFocus(false);
      setStandaloneTableFocused(false);
      setInNoteSearchOpen(false);
      setInNoteSearchQuery('');
      setInNoteSearchMatchCount(0);
      setInNoteSearchMatchIndex(0);
      if (returnToSearch) {
        setGlobalSearchOpen(true);
      }
      if (!reduced && !returnToSearch && !isFreshEmpty) {
        setEditorClosing({
          x: zoomOrigin?.x ?? '50%',
          y: zoomOrigin?.y ?? '46%',
          flip: liveFlip,
        });
      }
    });

    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = savedListScrollTopRef.current;
    }

    if (!reduced && !returnToSearch) {
      closingTimerRef.current = window.setTimeout(() => {
        closingTimerRef.current = null;
        setEditorClosing(null);
        clearUndoHistory();
      }, 330);
    } else {
      clearUndoHistory();
    }
  }, [zoomOrigin, openFlip, clearUndoHistory]);

  useEffect(() => {
    void syncNativeSafeAreaInsets();
    syncNativeSystemBars(document.documentElement.dataset.theme === 'dark');
  }, []);

  useEffect(() => () => {
    if (closingTimerRef.current !== null) window.clearTimeout(closingTimerRef.current);
    if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
  }, []);

  useEffect(() => {
    if (!blocksHydrated) {
      void ensureAllBlocksLoaded();
    }
  }, [blocksHydrated, ensureAllBlocksLoaded]);

  useEffect(() => {
    const el = homeStageRef.current;
    if (!el) return;
    el.inert = screen === 'editor';
  }, [screen, trashOpen]);

  useEffect(() => {
    const el = editorStageRef.current;
    if (!el) return;
    el.inert = Boolean(editorClosing);
  }, [screen, editorClosing, trashOpen]);

  useEffect(() => {
    if (screen === 'list') {
      window.requestAnimationFrame(() => {
        if (listScrollRef.current) {
          listScrollRef.current.scrollTop = savedListScrollTopRef.current;
        }
      });
    }
  }, [screen]);

  useEffect(() => {
    setVisibleLimit(MOBILE_PAGE_BATCH);
  }, [filter]);

  useEffect(() => {
    setUnlockPassword('');
    setUnlockError('');
    setBlockMenuId(null);
    setSelectedObjectId(null);
    setInNoteSearchMatchIndex(0);
  }, [currentPageId]);

  useEffect(() => {
    if (!mobileScreenRequest) return;
    setIsEditingFocus(false);
    switchToEditor();
    if (mobileScreenRequest.blockId) {
      const targetBlockId = mobileScreenRequest.blockId;
      window.requestAnimationFrame(() => {
        const card = document.querySelector<HTMLElement>(`.mobile-app-shell [data-block-id="${targetBlockId}"]`);
        card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }
  }, [mobileScreenRequest, switchToEditor]);

  useEffect(() => {
    if (!focusBlockId) return;
    switchToEditor();
    const id = focusBlockId;
    const pageId = useStore.getState().currentPageId;
    consumeFocus();
    window.requestAnimationFrame(() => {
      if (useStore.getState().currentPageId !== pageId) return;
      const card = mainLayerRef.current?.querySelector<HTMLElement>(`.mobile-flow-item[data-block-id="${CSS.escape(id)}"]`);
      if (!card?.isConnected || card.closest('[inert]')) return;
      const editable = card.querySelector<HTMLElement>('.block-editable, .mobile-table-editable, .cell-editable');
      editable?.focus({ preventScroll: true });
      if (editable?.classList.contains('mobile-table-editable')) {
        const cell = editable.querySelector<HTMLElement>('.cell-editable');
        const anchor = window.getSelection()?.anchorNode;
        const activeCell = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest('.cell-editable');
        if (cell && !editable.contains(activeCell ?? null)) window.getSelection()?.collapse(cell, 0);
      }
      card.scrollIntoView({ block: 'nearest' });
    });
  }, [focusBlockId, consumeFocus, switchToEditor]);

  useEffect(() => {
    if (!flashBlockId) return;
    switchToEditor();
    const id = flashBlockId;
    window.requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(`.mobile-app-shell [data-block-id="${id}"]`);
      card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    const timer = window.setTimeout(() => clearFlash(), 1400);
    return () => window.clearTimeout(timer);
  }, [flashBlockId, clearFlash, switchToEditor]);

  useEffect(() => {
    const vv = window.visualViewport;
    let rest = { width: window.innerWidth, height: window.innerHeight };
    let prevKeyboard = 0;
    const syncViewport = () => {
      const width = window.innerWidth;
      const innerH = window.innerHeight;
      if (width !== rest.width || innerH > rest.height) {
        rest = { width, height: innerH };
      }
      const layoutShrink = Math.max(0, Math.round(rest.height - innerH));
      const vvInset = vv ? Math.max(0, Math.round(innerH - (vv.height + vv.offsetTop))) : 0;
      const androidImeRaw = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--android-ime-bottom'),
      ) || 0;
      // Subtract layout viewport shrink so WebView adjustResize and --android-ime-bottom never double-count.
      const remainingAndroidIme = Math.max(0, Math.round(androidImeRaw - layoutShrink));
      const rawKeyboard = Math.max(vvInset, remainingAndroidIme);
      const keyboard = rawKeyboard > 40 ? rawKeyboard : 0;
      document.documentElement.style.setProperty('--vv-keyboard-inset', `${keyboard}px`);

      if ((vv && vv.offsetTop > 0) || document.documentElement.scrollTop > 0 || document.body.scrollTop > 0 || (mainLayerRef.current && mainLayerRef.current.scrollTop > 0)) {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
        if (mainLayerRef.current) mainLayerRef.current.scrollTop = 0;
      }

      if (keyboard > 0 && keyboard !== prevKeyboard) {
        window.requestAnimationFrame(() => {
          const active = document.activeElement;
          if (!(active instanceof HTMLElement)) return;
          if (!active.matches('.mobile-app-shell .block-editable, .mobile-app-shell .cell-editable')) return;
          const anchor = window.getSelection()?.anchorNode;
          const el = anchor instanceof Element ? anchor : anchor?.parentElement;
          const target = (el && active.contains(el) ? el : active);
          target.scrollIntoView({ block: 'nearest' });
        });
      }
      if (prevKeyboard > 40 && keyboard === 0) lastKeyboardHideAtRef.current = performance.now();
      prevKeyboard = keyboard;
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.addEventListener('mynote:android-insets', syncViewport);
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('mynote:android-insets', syncViewport);
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      document.documentElement.style.removeProperty('--vv-keyboard-inset');
    };
  }, []);

  const sectionById = useMemo(() => new Map(sections.map((s) => [s.id, s])), [sections]);
  const blocksByPage = useMemo(() => {
    const map = new Map<string, Block[]>();
    for (const b of blocks) {
      const list = map.get(b.pageId);
      if (list) list.push(b);
      else map.set(b.pageId, [b]);
    }
    for (const list of map.values()) {
      list.sort(compareMobileBlocks);
    }
    return map;
  }, [blocks]);

  const counts = useMemo(() => {
    if ((screen === 'editor' || editorClosing) && !drawerOpen) {
      return cachedCountsRef.current;
    }
    let text = 0;
    let ink = 0;
    let todo = 0;
    const bySection: Record<string, number> = {};
    for (const pg of pages) {
      bySection[pg.sectionId] = (bySection[pg.sectionId] ?? 0) + 1;
      const pgBlocks = blocksByPage.get(pg.id) ?? [];
      if ((pg.overlayStrokes?.length ?? 0) > 0 || pgBlocks.some((b) => b.type === 'ink' && (b.ink?.strokes.length ?? 0) > 0)) {
        ink += 1;
      }
      if (pgBlocks.some((b) => b.type === 'text' && b.html.includes('class="todo"'))) todo += 1;
      if (pgBlocks.some((b) => b.type === 'text' && htmlToText(b.html).trim().length > 0)) text += 1;
    }
    const next = {
      all: pages.length,
      text,
      ink,
      todo,
      favorites: favoritePageIds.filter((id) => pages.some((p) => p.id === id)).length,
      bySection,
    };
    cachedCountsRef.current = next;
    return next;
  }, [screen, editorClosing, drawerOpen, pages, blocksByPage, favoritePageIds]);

  const filteredPages = useMemo(() => {
    if (screen === 'editor' || editorClosing) return cachedFilteredPagesRef.current;
    const sorted = pages.slice().sort((a, b) => {
      const aPinned = Boolean(a.pinned);
      const bPinned = Boolean(b.pinned);
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (aPinned && bPinned) return (b.pinnedAt ?? b.updatedAt) - (a.pinnedAt ?? a.updatedAt);
      return b.updatedAt - a.updatedAt;
    });
    const next = sorted.filter((pg) => {
      if (filter.kind === 'all') return true;
      if (filter.kind === 'favorites') return favoritePageIds.includes(pg.id);
      if (filter.kind === 'section') return pg.sectionId === filter.sectionId;
      const pgBlocks = blocksByPage.get(pg.id) ?? [];
      if (filter.kind === 'ink') {
        return (pg.overlayStrokes?.length ?? 0) > 0 || pgBlocks.some((b) => b.type === 'ink' && (b.ink?.strokes.length ?? 0) > 0);
      }
      if (filter.kind === 'todo') return pgBlocks.some((b) => b.type === 'text' && b.html.includes('class="todo"'));
      return pgBlocks.some((b) => b.type === 'text' && htmlToText(b.html).trim().length > 0);
    });
    cachedFilteredPagesRef.current = next;
    return next;
  }, [screen, editorClosing, pages, filter, favoritePageIds, blocksByPage]);

  const visiblePages = useMemo(() => filteredPages.slice(0, visibleLimit), [filteredPages, visibleLimit]);

  const groupedTimeline = useMemo(() => {
    const nowMs = Date.now();
    const totals = new Map<string, number>();
    for (const pg of filteredPages) {
      const label = pg.pinned ? '已置顶' : timelineGroupLabel(pg.updatedAt, nowMs);
      totals.set(label, (totals.get(label) ?? 0) + 1);
    }
    const groups: { label: string; totalCount: number; items: Page[]; isPinnedGroup?: boolean }[] = [];
    const indexByLabel = new Map<string, number>();
    for (const pg of visiblePages) {
      const isPinned = Boolean(pg.pinned);
      const label = isPinned ? '已置顶' : timelineGroupLabel(pg.updatedAt, nowMs);
      let idx = indexByLabel.get(label);
      if (idx === undefined) {
        idx = groups.length;
        indexByLabel.set(label, idx);
        groups.push({ label, totalCount: totals.get(label) ?? 0, items: [], isPinnedGroup: isPinned });
      }
      groups[idx].items.push(pg);
    }
    return groups;
  }, [filteredPages, visiblePages]);

  const activeFilterTitle = useMemo(() => {
    if (filter.kind === 'all') return '全部笔记';
    if (filter.kind === 'text') return '文本笔记';
    if (filter.kind === 'ink') return '手写笔记';
    if (filter.kind === 'todo') return '待办笔记';
    if (filter.kind === 'favorites') return '收藏夹';
    return sectionById.get(filter.sectionId)?.name ?? '未分类';
  }, [filter, sectionById]);

  const currentPage = useMemo(
    () => pages.find((p) => p.id === currentPageId) ?? null,
    [pages, currentPageId],
  );
  const currentPageSection = useMemo(
    () => (currentPage ? sectionById.get(currentPage.sectionId) : undefined),
    [sectionById, currentPage],
  );
  const pageBlocks = useMemo(
    () => (currentPage ? (blocksByPage.get(currentPage.id) ?? []) : []),
    [blocksByPage, currentPage],
  );
  const menuBlock = blockMenuId ? pageBlocks.find((block) => block.id === blockMenuId) : undefined;
  const editInk = inkSession?.kind === 'edit' ? pageBlocks.find((block) => block.id === inkSession.blockId)?.ink ?? undefined : undefined;
  const sectionLocked = Boolean(currentPageSection?.lockHash && !unlockedIds.includes(currentPageSection.id));
  const currentPageLocked = isPageLocked(currentPage ?? undefined, currentPageSection, unlockedIds);
  const currentLockHint = sectionLocked ? currentPageSection?.lockHint : currentPage?.lockHint;
  const historyOpen = Boolean(currentPage && historyPageId === currentPage.id);
  const hasAnyLock = useMemo(
    () => pages.some((item) => Boolean(item.lockHash)) || sections.some((item) => Boolean(item.lockHash)),
    [pages, sections],
  );
  const characterCount = useMemo(
    () => screen === 'editor' && !currentPageLocked ? countNoteCharacters(pageBlocks) : null,
    [screen, currentPageLocked, pageBlocks],
  );
  const currentOverlayPreview = useMemo(
    () => (currentPageLocked ? null : buildOverlayPreview(currentPage?.overlayStrokes)),
    [currentPageLocked, currentPage?.overlayStrokes],
  );



  useEffect(() => {
    titleComposingRef.current = false;
    setTitleDraft(editableTitleValue(currentPage?.title));
  }, [currentPage?.id]);

  useEffect(() => {
    if (!currentPage) {
      setTitleDraft('');
      return;
    }
    if (!titleComposingRef.current && document.activeElement !== titleInputRef.current) {
      setTitleDraft(editableTitleValue(currentPage.title));
    }
  }, [currentPage?.title, currentPage]);

  useEffect(() => {
    if (screen !== 'editor' || !currentPage) {
      activeLockSessionRef.current = null;
      return;
    }
    const prev = activeLockSessionRef.current;
    if (prev && prev.pageId !== currentPage.id) {
      const state = useStore.getState();
      const prevPage = state.pages.find((p) => p.id === prev.pageId);
      if (prevPage?.lockHash && state.unlockedIds.includes(prevPage.id)) {
        state.lockTarget(prevPage.id, { silent: true });
      }
      if (prev.sectionId !== currentPage.sectionId) {
        const prevSec = state.sections.find((s) => s.id === prev.sectionId);
        if (prevSec?.lockHash && state.unlockedIds.includes(prevSec.id)) {
          state.lockTarget(prevSec.id, { silent: true });
        }
      }
    }
    activeLockSessionRef.current = { pageId: currentPage.id, sectionId: currentPage.sectionId };
  }, [screen, currentPage?.id, currentPage?.sectionId]);

  const commitTitleDraft = useCallback(() => {
    if (!currentPage || currentPageLocked) return;
    const normalized = titleDraft.trim() || '未命名页面';
    if (normalized !== currentPage.title) {
      renamePage(currentPage.id, titleDraft);
    }
    setTitleDraft(editableTitleValue(normalized));
  }, [currentPage, currentPageLocked, titleDraft, renamePage]);

  useEffect(() => {
    const layer = mainLayerRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (!layer) return;
    const modalOpen = drawerOpen || homeMoreOpen || editorSheetOpen || Boolean(moveTargetIds) || batchLockOpen || globalSearchOpen || settingsOpen || historyOpen || Boolean(lockPromptTarget) || Boolean(menuBlock && !currentPageLocked && !demoMode) || todosOpen;
    layer.inert = modalOpen;
    if (modalOpen) layer.setAttribute('aria-hidden', 'true');
    else layer.removeAttribute('aria-hidden');
  }, [drawerOpen, homeMoreOpen, editorSheetOpen, moveTargetIds, batchLockOpen, globalSearchOpen, settingsOpen, historyOpen, lockPromptTarget, menuBlock, todosOpen, currentPageLocked, demoMode]);

  useMobileRuntimeEffects({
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
    filteredPagesLength: filteredPages.length,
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
  });

  const selectViewMode = (next: ViewMode) => {
    setViewMode(next);
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      /* noop */
    }
  };

  const dismissTip = () => {
    setTipDismissed(true);
    try {
      localStorage.setItem(TIP_DISMISSED_KEY, '1');
    } catch {
      /* noop */
    }
  };

  const targetSectionForNewPage = (): string | undefined => {
    if (filter.kind === 'section') return filter.sectionId;
    return currentSectionId ?? sections[0]?.id;
  };

  const nextMobileY = () => {
    const current = useStore.getState().blocks.filter((block) => block.pageId === currentPageId).sort(compareMobileBlocks);
    return planFlowInsertion(current[current.length - 1]).y;
  };

  const handleCreateNewNote = (
    mode: 'text' | 'ink' | 'todo',
    originEl?: EventTarget | null,
    options?: { favorite?: boolean },
  ) => {
    const secId = targetSectionForNewPage();
    if (!secId || demoMode) return;
    if (mode === 'ink') {
      if (filter.kind !== 'all' && filter.kind !== 'section' && filter.kind !== 'ink') {
        setFilter({ kind: 'section', sectionId: secId });
      }
      setInkSession({ kind: 'new-note', sectionId: secId });
      return;
    }
    let textId = '';
    flushSync(() => {
      const pageId = createPage(secId, '');
      if (!pageId) return;
      freshEmptyPageIdRef.current = mode === 'text' && !options?.favorite ? pageId : null;
      if (options?.favorite) toggleFavorite(pageId);
      textId = addTextBlock(pageId, 36, 108, mode === 'todo' ? `<p>${todoMarkerHtml()}</p>` : '<p><br></p>', { focus: false, history: false });
      switchToEditor(originEl);
      setIsEditingFocus(true);
    });
    const keepSpecialFilter = (filter.kind === 'todo' && mode === 'todo')
      || (filter.kind === 'favorites' && Boolean(options?.favorite));
    if (filter.kind !== 'all' && filter.kind !== 'section' && !keepSpecialFilter) {
      setFilter({ kind: 'section', sectionId: secId });
    }
    const editable = textId && getBlockEditable(textId);
    if (editable) focusFlowParagraph(editable, 'end');
  };

  const handleEmptyCreate = () => {
    if (demoMode) return;
    if (filter.kind === 'todo') handleCreateNewNote('todo');
    else if (filter.kind === 'ink') handleCreateNewNote('ink');
    else if (filter.kind === 'favorites') handleCreateNewNote('text', undefined, { favorite: true });
    else handleCreateNewNote('text');
  };

  const getBlockEditable = (id: string) => mainLayerRef.current?.querySelector<HTMLElement>(
    `.mobile-flow-item[data-block-id="${CSS.escape(id)}"] .block-editable`,
  );

  const focusFlowParagraph = (editable: HTMLElement, edge: 'start' | 'end') => {
    focusTextBlockEdge(editable, edge);
    const anchor = window.getSelection()?.anchorNode;
    const element = anchor instanceof Element ? anchor : anchor?.parentElement;
    (element && editable.contains(element) ? element : editable).scrollIntoView({ block: 'nearest' });
  };

  const continueWriting = (afterBlockId?: string) => {
    if (!currentPage || currentPageLocked || demoMode || screen !== 'editor') return;
    if (blockMenuId) flushSync(() => setBlockMenuId(null));
    setSelectedObjectId(null);
    const current = useStore.getState().blocks.filter((block) => block.pageId === currentPage.id).sort(compareMobileBlocks);
    let at = afterBlockId ? current.findIndex((block) => block.id === afterBlockId) : current.length - 1;
    if (afterBlockId && at < 0) return;
    // Desktop boxes can share coordinates. Treat that visual stack as one
    // position, so repeated taps re-use the same paragraph after the stack.
    if (afterBlockId) {
      while (current[at + 1] && current[at + 1].x === current[at].x && current[at + 1].y === current[at].y) {
        if (current[at + 1].type === 'text') break;
        at += 1;
      }
    }
    const previous = current[at];
    const next = current[at + 1];
    const reusable = afterBlockId ? next : previous;
    const editable = reusable?.type === 'text' ? getBlockEditable(reusable.id) : null;
    if (editable?.isContentEditable) {
      focusFlowParagraph(editable, afterBlockId ? 'start' : 'end');
      setIsEditingFocus(true);
      return;
    }
    const { x, y } = planFlowInsertion(previous, next);
    // Android WebView only opens its keyboard reliably when focus occurs
    // inside the trusted tap. Render the new paragraph before placing caret.
    let id = '';
    flushSync(() => {
      id = addTextBlock(currentPage.id, x, y, '<p><br></p>', { focus: false, precisePosition: true });
    });
    const created = id && getBlockEditable(id);
    if (created) focusFlowParagraph(created, 'start');
  };

  const ensureEditableFocus = () => {
    if (!currentPage || currentPageLocked || demoMode) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (active?.closest('.mobile-app-shell .block-editable, .mobile-app-shell .mobile-table-editable, .mobile-app-shell .cell-editable')) return;
    continueWriting();
  };

  const handleInsertTodo = (savedSelection?: StyleSelection | null) => {
    if (!currentPage || currentPageLocked || demoMode) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.matches('.mobile-app-shell .block-editable')) {
      // Restore the cached/last text caret when the toolbar received focus.
      // When there is none, continue in the actual last editable paragraph.
      if (!restoreStyleSelectionFocus(savedSelection ?? null, currentPage.id, mainLayerRef.current)) {
        const anchor = window.getSelection()?.anchorNode;
        const owner = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest<HTMLElement>('.mobile-flow-item .block-editable');
        if (owner?.isContentEditable && mainLayerRef.current?.contains(owner)) owner.focus({ preventScroll: true });
        else continueWriting();
      }
    }
    const editable = document.activeElement;
    if (editable instanceof HTMLElement && editable.matches('.mobile-app-shell .block-editable')) insertTodoMarkerAtLine(editable);
  };

  const handleDeleteBlock = (id: string) => {
    const state = useStore.getState();
    const page = state.pages.find((p) => p.id === state.currentPageId);
    if (!page || page.id !== currentPageId || state.demoMode || isPageLocked(page, state.sections.find((s) => s.id === page.sectionId), state.unlockedIds)) return;
    if (!state.blocks.some((block) => block.id === id && block.pageId === page.id)) return;
    setBlockMenuId(null);
    setSelectedObjectId(null);
    deleteBlock(id, { toast: false });
    // Prune redundant empty text blocks left behind after deleting an object (e.g. audio card)
    const after = useStore.getState();
    const remaining = after.blocks.filter((b) => b.pageId === page.id);
    if (remaining.length > 1) {
      const emptyTexts = remaining.filter(
        (b) => b.type === 'text' && !htmlToText(b.html).trim() && !/<(img|table|pre|hr|math-field)\b/i.test(b.html),
      );
      const hasNonEmpty = remaining.length > emptyTexts.length;
      const toPrune = hasNonEmpty ? emptyTexts : emptyTexts.slice(1);
      for (const b of toPrune) {
        after.discardBlock(b.id);
      }
    }
    notify('已删除，可点顶部「撤销」恢复');
  };

  const openInkMode = (blockId?: string, preCapturedAnchor?: FlowInsertionAnchor) => {
    if (!currentPage || currentPageLocked || demoMode) return;
    const anchor = !blockId ? (preCapturedAnchor ?? captureFlowInsertion(mainLayerRef.current)) : undefined;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setBlockMenuId(null);
    setSelectedObjectId(null);
    setInkSession({ kind: blockId ? 'edit' : 'insert', pageId: currentPage.id, blockId, anchor });
  };

  const finishInkMode = (ink?: InkData, resumeText = false) => {
    const session = inkSession;
    if (!session) return;
    let textId = '';
    let insertionId: string | undefined;
    let edge: 'start' | 'end' = 'start';
    flushSync(() => {
      setInkSession(null);
      const state = useStore.getState();
      if (state.demoMode) return;
      if (session.kind === 'new-note') {
        const section = state.sections.find((item) => item.id === session.sectionId);
        if ((!ink && !resumeText) || !section || isSectionLocked(section, state.unlockedIds)) return;
        const pageId = state.createPage(section.id, '');
        if (!pageId) return;
        if (ink) {
          insertionId = state.addInkBlock(pageId, 36, 108, ink, { history: false });
          if (resumeText) textId = state.addTextBlock(pageId, 36, 108 + ink.height + 24, '<p><br></p>', { focus: false, history: false });
        } else textId = state.addTextBlock(pageId, 36, 108, '<p><br></p>', { focus: false, history: false });
        switchToEditor();
        return;
      }
      const page = state.pages.find((item) => item.id === session.pageId);
      if (!page || page.id !== state.currentPageId || isPageLocked(page, state.sections.find((s) => s.id === page.sectionId), state.unlockedIds)) return;
      if (session.kind === 'edit') {
        const block = state.blocks.find((entry) => entry.id === session.blockId && entry.pageId === page.id && entry.type === 'ink');
        if (block && ink && ink !== block.ink) state.updateBlock(block.id, { ink });
        insertionId = block?.id;
        return;
      }
      const { prior, next, split, caretBlock, position } = locateFlowInsertion(state.blocks.filter((entry) => entry.pageId === page.id), session.anchor);
      if (!ink) {
        textId = caretBlock?.type === 'text' ? caretBlock.id : '';
        edge = 'end';
        return;
      }
      state.pushSnapshot('insert');
      if (split) state.updateBlock(prior.id, { html: split.head }, { history: false });
      insertionId = state.addInkBlock(page.id, position.x, position.y, ink, { precisePosition: true, history: false });
      const inserted = useStore.getState().blocks.find((item) => item.id === insertionId);
      if (split || (resumeText && next?.type !== 'text')) {
        const tail = planFlowInsertion(inserted, next);
        textId = state.addTextBlock(page.id, tail.x, tail.y, split?.tail ?? '<p><br></p>', { focus: false, precisePosition: true, history: false });
      } else if (resumeText && next?.type === 'text') textId = next.id;
    });
    if (resumeText) {
      const editable = textId && getBlockEditable(textId);
      const boundary = session.kind === 'insert' ? session.anchor?.boundary : undefined;
      if (editable && !ink && boundary?.host === editable && editable.contains(boundary.cursor.commonAncestorContainer)) {
        editable.focus({ preventScroll: true });
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(boundary.cursor);
        editable.scrollIntoView({ block: 'nearest' });
      } else if (editable) focusFlowParagraph(editable, edge);
      else if (session.kind !== 'new-note') continueWriting(insertionId);
    } else if (insertionId) {
      document.querySelector(`.mobile-flow-item[data-block-id="${CSS.escape(insertionId)}"]`)?.scrollIntoView({ block: 'nearest' });
    }
  };

  const insertMobileTable = (preCapturedAnchor?: FlowInsertionAnchor) => {
    if (!currentPage || currentPageLocked || demoMode) return;
    const anchor = preCapturedAnchor ?? captureFlowInsertion(mainLayerRef.current);
    const state = useStore.getState();
    const { prior, next, split, position } = locateFlowInsertion(state.blocks.filter((item) => item.pageId === currentPage.id), anchor);
    let id = '';
    flushSync(() => {
      state.pushSnapshot('insert');
      if (split) state.updateBlock(prior.id, { html: split.head }, { history: false });
      id = addTableBlock(currentPage.id, position.x, position.y, 2, 2, { width: INSERTED_TABLE_WIDTH, focus: false, precisePosition: true, history: false });
      if (split) {
        const table = useStore.getState().blocks.find((item) => item.id === id);
        const tail = planFlowInsertion(table, next);
        addTextBlock(currentPage.id, tail.x, tail.y, split.tail, { focus: false, precisePosition: true, history: false });
      }
    });
    const table = mainLayerRef.current?.querySelector<HTMLElement>(`.mobile-flow-item[data-block-id="${CSS.escape(id)}"] .mobile-table-editable`);
    const first = table?.querySelector<HTMLElement>('.cell-editable');
    if (first && table) {
      table.focus({ preventScroll: true });
      window.getSelection()?.collapse(first, 0);
      first.scrollIntoView({ block: 'nearest' });
    }
  };

  const handleDoneEditing = () => {
    commitTitleDraft();
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    active?.blur();
    window.getSelection()?.removeAllRanges();
    clearUndoHistory();
    setIsEditingFocus(false);
    setStandaloneTableFocused(false);
  };

  const insertInlineImageIntoNote = (file: File) => {
    if (!currentPage || currentPageLocked || demoMode) return;
    const savedSelection = pendingImageSelectionRef.current;
    pendingImageSelectionRef.current = null;
    let editable: HTMLElement | null = null;
    let range: Range | null = null;
    if (usableStyleSelection(savedSelection, currentPage.id, mainLayerRef.current)) {
      editable = savedSelection.host;
      range = resolveStyleRange(savedSelection, currentPage.id, mainLayerRef.current);
    }
    if (!editable) {
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      editable = activeEl?.closest<HTMLElement>('.mobile-app-shell .block-editable') ?? null;
    }
    if (!editable) {
      const current = useStore.getState().blocks
        .filter((b) => b.pageId === currentPage.id)
        .sort(compareMobileBlocks);
      const lastBlock = current[current.length - 1];
      if (lastBlock?.type === 'text') {
        editable = getBlockEditable(lastBlock.id) ?? null;
      }
      if (!editable) {
        let newTextId = '';
        flushSync(() => {
          newTextId = addTextBlock(currentPage.id, 36, nextMobileY(), '<p><br></p>', { focus: false, precisePosition: true });
        });
        editable = newTextId ? (getBlockEditable(newTextId) ?? null) : null;
      }
    }
    if (!editable) return;
    window.dispatchEvent(new CustomEvent('mynote:inline-image', {
      detail: { element: editable, file, appendToBlock: true, range },
    }));
  };

  const insertMobileAttachment = async (file: File) => {
    if (!currentPage || currentPageLocked || demoMode) return;
    const targetPageId = currentPage.id;
    if (!isAudioAttachment(file.name, file.type)) {
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const activeEditable = activeEl?.closest<HTMLElement>('.cell-editable, .block-editable') ?? null;
      if (activeEditable && activeEditable.isConnected) {
        pendingAttachmentAnchorRef.current = undefined;
        await insertInlineAttachmentIntoEditable(activeEditable, file, { pageId: targetPageId });
        return;
      }
    }
    const anchor = pendingAttachmentAnchorRef.current ?? captureFlowInsertion(mainLayerRef.current);
    pendingAttachmentAnchorRef.current = undefined;
    const state = useStore.getState();
    const pageBlocks = state.blocks.filter((item) => item.pageId === targetPageId);
    const { prior, next, split, position } = locateFlowInsertion(pageBlocks, anchor);
    const priorHtmlBeforeSplit = split && prior ? prior.html : null;
    state.pushSnapshot('insert');
    if (split && prior) state.updateBlock(prior.id, { html: split.head }, { history: false });
    const id = await addAttachmentBlock(
      targetPageId,
      position.x,
      position.y,
      file,
      file.name,
      file.type,
      undefined,
      { precisePosition: true, history: false },
    );
    if (!id) {
      if (split && prior && priorHtmlBeforeSplit !== null) {
        useStore.getState().updateBlock(prior.id, { html: priorHtmlBeforeSplit }, { history: false });
      }
      return;
    }
    if (split) {
      const inserted = useStore.getState().blocks.find((item) => item.id === id);
      const tail = planFlowInsertion(inserted, next);
      addTextBlock(targetPageId, tail.x, tail.y, split.tail, { focus: false, precisePosition: true, history: false });
    }
  };

  const handleCreateNotebook = async () => {
    const name = await promptDialog({
      title: '新建笔记本',
      message: '输入笔记本名称',
      placeholder: '例如：工作笔记',
      confirmLabel: '创建',
    });
    if (name && name.trim()) createNotebook(name.trim());
  };

  const handleCreateSection = async (notebookId?: string) => {
    const name = await promptDialog({
      title: '新建分区',
      message: '输入分区名称',
      placeholder: '例如：生活灵感',
      confirmLabel: '创建',
    });
    if (name && name.trim()) {
      if (notebookId) selectNotebook(notebookId);
      const id = createSection(name.trim());
      if (id) {
        selectSection(id);
        setFilter({ kind: 'section', sectionId: id });
      }
    }
  };

  const handleRenameNotebook = async (notebook: typeof notebooks[number]) => {
    const next = await promptDialog({
      title: '重命名笔记本',
      message: `修改“${notebook.name}”的名称`,
      defaultValue: notebook.name,
      confirmLabel: '保存',
    });
    if (next && next.trim()) renameNotebook(notebook.id, next.trim());
  };

  const handleDeleteNotebook = async (notebook: typeof notebooks[number]) => {
    if (notebooks.length <= 1) {
      notify('至少保留一个笔记本');
      return;
    }
    const nbSecIds = new Set(sections.filter((s) => s.notebookId === notebook.id).map((s) => s.id));
    const pageCountInNb = pages.filter((p) => nbSecIds.has(p.sectionId)).length;
    const ok = await confirmDialog({
      title: `删除笔记本“${notebook.name}”？`,
      message: pageCountInNb > 0
        ? `该笔记本下共有 ${pageCountInNb} 篇笔记，删除后笔记将移入回收站。`
        : '删除后该笔记本及其分区将被移除。',
      confirmLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    deleteNotebook(notebook.id);
    if (filter.kind === 'section' && nbSecIds.has(filter.sectionId)) {
      setFilter({ kind: 'all' });
    }
  };

  const handleRenameSection = async (section: Section) => {
    const next = await promptDialog({
      title: '重命名分区',
      message: `修改“${section.name}”的名称`,
      defaultValue: section.name,
      confirmLabel: '保存',
    });
    if (next && next.trim()) renameSection(section.id, next.trim());
  };

  const handleDeleteSection = async (section: Section) => {
    const siblingSections = sections.filter((s) => s.notebookId === section.notebookId);
    if (siblingSections.length <= 1) {
      notify('每个笔记本至少保留一个分区');
      return;
    }
    const pageCountInSec = pages.filter((p) => p.sectionId === section.id).length;
    const ok = await confirmDialog({
      title: `删除分区“${section.name}”？`,
      message: pageCountInSec > 0
        ? `该分区下共有 ${pageCountInSec} 篇笔记，删除后笔记将移入回收站。`
        : '确定要删除这个空分区吗？',
      confirmLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    deleteSection(section.id);
    if (filter.kind === 'section' && filter.sectionId === section.id) {
      setFilter({ kind: 'all' });
    }
  };

  const handleExportMarkdown = async () => {
    if (!currentPage || currentPageLocked) return;
    commitTitleDraft();
    try {
      const pkg = await exportPageMarkdownPackage(currentPage, blocks);
      await downloadBlob(pkg.filename, pkg.blob);
      notify(pkg.hasMedia ? `已导出 Markdown 资源包 ${pkg.filename}` : `已导出 ${pkg.filename}`);
    } catch (err) {
      notify(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
    setEditorSheetOpen(false);
  };

  const closeSwipeRow = useCallback((id?: string | null) => {
    const targetId = id ?? openSwipeId;
    if (!targetId) return;
    closingSwipeIdsRef.current.add(targetId);
    swipeRowRefs.current.get(targetId)?.scrollTo({ left: 0, behavior: 'smooth' });
    setOpenSwipeId((cur) => (cur === targetId ? null : cur));
    window.setTimeout(() => {
      closingSwipeIdsRef.current.delete(targetId);
    }, 420);
  }, [openSwipeId]);

  const cancelCardLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  }, []);

  const startCardLongPress = useCallback((pageId: string, clientX: number, clientY: number) => {
    cancelCardLongPress();
    pressOriginRef.current = { x: clientX, y: clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      suppressCardClickRef.current = true;
      closeSwipeRow();
      setSelectMode(true);
      setSelectedPageIds((prev) => {
        const next = new Set(prev);
        next.add(pageId);
        return next;
      });
    }, 440);
  }, [cancelCardLongPress, closeSwipeRow]);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedPageIds(new Set());
  }, []);

  const toggleSelectPage = useCallback((pageId: string) => {
    setSelectedPageIds((prev) => {
      const next = new Set(prev);
      if (next.has(pageId)) next.delete(pageId);
      else next.add(pageId);
      if (next.size === 0) setSelectMode(false);
      return next;
    });
  }, []);

  const handleSharePages = async (ids: string[]) => {
    const selected = pages.filter((p) => ids.includes(p.id));
    if (selected.length === 0) return;
    const unlockedPages = selected.filter((pg) => !isPageLocked(pg, sectionById.get(pg.sectionId), unlockedIds));
    if (unlockedPages.length === 0) {
      notify('选中的笔记已锁定，请先解锁后再分享');
      return;
    }
    const parts = unlockedPages.map((pg) => {
      const pgBlocks = blocksByPage.get(pg.id) ?? [];
      const body = pgBlocks.map(blockToText).filter(Boolean).join('\n');
      return `${pg.title || '未命名页面'}${body ? `\n\n${body}` : ''}`;
    });
    const combinedText = parts.join('\n\n────────\n\n');
    const title = unlockedPages.length === 1 ? (unlockedPages[0].title || '未命名页面') : `星月笔记（${unlockedPages.length} 篇）`;
    const skippedNotice = unlockedPages.length < selected.length ? `（已跳过 ${selected.length - unlockedPages.length} 篇锁定笔记）` : '';

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text: combinedText });
        exitSelectMode();
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(combinedText);
        notify(`已复制笔记内容到剪贴板，可粘贴分享${skippedNotice}`);
        exitSelectMode();
        return;
      } catch {
        /* fall through to file download */
      }
    }

    if (unlockedPages.length === 1) {
      try {
        const pkg = await exportPageMarkdownPackage(unlockedPages[0], blocks);
        await downloadBlob(pkg.filename, pkg.blob);
        notify(`已导出分享文件 ${pkg.filename}${skippedNotice}`);
        exitSelectMode();
        return;
      } catch (err) {
        notify(`分享失败：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
    const blob = new Blob([combinedText], { type: 'text/plain;charset=utf-8' });
    await downloadBlob('星月笔记分享.txt', blob);
    notify(`已导出分享文本${skippedNotice}`);
    exitSelectMode();
  };

  const handleBatchDeletePages = async (ids: string[]) => {
    if (ids.length === 0 || demoMode) return;
    const ok = await confirmDialog({
      title: '移入回收站',
      message: ids.length === 1
        ? `确定将“${pages.find((p) => p.id === ids[0])?.title || '未命名页面'}”移入回收站吗？`
        : `确定将选中的 ${ids.length} 篇笔记移入回收站吗？`,
      confirmLabel: '移入回收站',
    });
    if (!ok) return;
    await deletePages(ids);
    exitSelectMode();
    closeSwipeRow();
  };

  const openBatchLockSheet = () => {
    setBatchLockPwd('');
    setBatchLockConfirm('');
    setBatchLockHint('');
    setBatchLockError('');
    setBatchLockOpen(true);
  };

  const submitBatchLock = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!batchLockPwd.trim()) {
      setBatchLockError('请输入密码');
      return;
    }
    if (batchLockPwd.length < 2) {
      setBatchLockError('密码长度至少为 2 位');
      return;
    }
    if (batchLockPwd !== batchLockConfirm) {
      setBatchLockError('两次输入的密码不一致');
      return;
    }
    setBatchLockSubmitting(true);
    try {
      await lockPagesBatch([...selectedPageIds], batchLockPwd, batchLockHint);
      setBatchLockOpen(false);
      exitSelectMode();
    } catch (err) {
      setBatchLockError(err instanceof Error ? err.message : '设置密码锁失败');
    } finally {
      setBatchLockSubmitting(false);
    }
  };

  const handleDeleteCurrentPage = async () => {
    if (!currentPage || currentPageLocked || demoMode) return;
    setEditorSheetOpen(false);
    const ok = await confirmDialog({
      title: '删除页面',
      message: `确定将“${currentPage.title || '未命名页面'}”移入回收站吗？`,
      confirmLabel: '移入回收站',
    });
    if (!ok) return;
    deletePage(currentPage.id);
    closeToList(currentPage.title);
  };

  const summarizePageCard = (pg: Page): PageCardMeta => {
    const sec = sectionById.get(pg.sectionId);
    const pgBlocks = blocksByPage.get(pg.id);
    const locked = isPageLocked(pg, sec, unlockedIds);
    const accentColor = sec?.color || 'var(--accent)';
    const sectionName = sec?.name || '未分类';
    const cached = summaryCacheRef.current.get(pg);
    if (
      cached
      && cached.blocksRef === pgBlocks
      && cached.locked === locked
      && cached.meta.accentColor === accentColor
      && cached.meta.sectionName === sectionName
    ) {
      return cached.meta;
    }
    const meta = computePageCardMeta(pg, sec, pgBlocks, unlockedIds);
    summaryCacheRef.current.set(pg, { blocksRef: pgBlocks, locked, meta });
    return meta;
  };

  return (
    <div
      className={`mobile-app-shell ${demoMode ? 'is-demo' : ''}`}
      onContextMenu={(event) => {
        if (event.defaultPrevented) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, textarea, [contenteditable="true"], [contenteditable=""]')) return;
        event.preventDefault();
      }}
    >
      <div ref={mainLayerRef} className="mobile-main-layer">
      {demoMode && (
        <div className="demo-banner" role="status">
          只读演示模式：本地存储不可用，刷新后内容会丢失。
        </div>
      )}
      <SaveStatus />
      <ConflictBanner />

      {trashOpen ? (
        <MobileTrash />
      ) : (
        <>
          <MobileHomeStage
            homeStageRef={homeStageRef}
            listScrollRef={listScrollRef}
            loadMoreSentinelRef={loadMoreSentinelRef}
            homeSwipeRef={homeSwipeRef}
            swipeRowRefs={swipeRowRefs}
            closingSwipeIdsRef={closingSwipeIdsRef}
            suppressCardClickRef={suppressCardClickRef}
            pressOriginRef={pressOriginRef}
            returnToSearchRef={returnToSearchRef}
            screen={screen}
            editorClosing={editorClosing}
            selectMode={selectMode}
            drawerOpen={drawerOpen}
            globalSearchOpen={globalSearchOpen}
            homeMoreOpen={homeMoreOpen}
            openSwipeId={openSwipeId}
            setOpenSwipeId={setOpenSwipeId}
            closeSwipeRow={closeSwipeRow}
            setDrawerOpen={setDrawerOpen}
            exitSelectMode={exitSelectMode}
            selectedPageIds={selectedPageIds}
            setSelectedPageIds={setSelectedPageIds}
            filteredPages={filteredPages}
            activeFilterTitle={activeFilterTitle}
            setGlobalSearchQuery={setGlobalSearchQuery}
            setGlobalSearchOpen={setGlobalSearchOpen}
            setHomeMoreOpen={setHomeMoreOpen}
            demoMode={demoMode}
            viewMode={viewMode}
            selectViewMode={selectViewMode}
            filter={filter}
            setFilter={setFilter}
            tipDismissed={tipDismissed}
            toggleSettings={toggleSettings}
            dismissTip={dismissTip}
            handleEmptyCreate={handleEmptyCreate}
            groupedTimeline={groupedTimeline}
            summarizePageCard={summarizePageCard}
            favoritePageIds={favoritePageIds}
            toggleSelectPage={toggleSelectPage}
            selectPage={selectPage}
            setIsEditingFocus={setIsEditingFocus}
            switchToEditor={switchToEditor}
            startCardLongPress={startCardLongPress}
            cancelCardLongPress={cancelCardLongPress}
            toggleFavorite={toggleFavorite}
            setMoveTargetIds={setMoveTargetIds}
            togglePagePin={togglePagePin}
            handleBatchDeletePages={handleBatchDeletePages}
            visibleLimit={visibleLimit}
            setVisibleLimit={setVisibleLimit}
            pages={pages}
            handleSharePages={handleSharePages}
            openBatchLockSheet={openBatchLockSheet}
            setPagesFavorite={setPagesFavorite}
            setPagesPinned={setPagesPinned}
            handleCreateNewNote={handleCreateNewNote}
          />
          <MobileEditorStage
            editorStageRef={editorStageRef}
            editorScrollRef={editorScrollRef}
            titleInputRef={titleInputRef}
            imageTapAtRef={imageTapAtRef}
            titleComposingRef={titleComposingRef}
            galleryInputRef={galleryInputRef}
            cameraInputRef={cameraInputRef}
            attachmentInputRef={attachmentInputRef}
            screen={screen}
            editorClosing={editorClosing}
            openFlip={openFlip}
            zoomOrigin={zoomOrigin}
            currentPage={currentPage}
            currentPageSection={currentPageSection}
            currentPageLocked={currentPageLocked}
            sectionLocked={sectionLocked}
            currentLockHint={currentLockHint}
            demoMode={demoMode}
            setScreen={setScreen}
            isEditingFocus={isEditingFocus}
            setIsEditingFocus={setIsEditingFocus}
            standaloneTableFocused={standaloneTableFocused}
            setStandaloneTableFocused={setStandaloneTableFocused}
            selectedObjectId={selectedObjectId}
            setSelectedObjectId={setSelectedObjectId}
            setBlockMenuId={setBlockMenuId}
            titleDraft={titleDraft}
            setTitleDraft={setTitleDraft}
            commitTitleDraft={commitTitleDraft}
            closeToList={closeToList}
            undoCount={undoStack.length}
            redoCount={redoStack.length}
            undo={undo}
            redo={redo}
            inNoteSearchOpen={inNoteSearchOpen}
            setInNoteSearchOpen={setInNoteSearchOpen}
            inNoteSearchQuery={inNoteSearchQuery}
            setInNoteSearchQuery={setInNoteSearchQuery}
            inNoteSearchMatchCount={inNoteSearchMatchCount}
            inNoteSearchMatchIndex={inNoteSearchMatchIndex}
            setInNoteSearchMatchIndex={setInNoteSearchMatchIndex}
            inNoteSearchAutoFocus={inNoteSearchAutoFocus}
            setInNoteSearchAutoFocus={setInNoteSearchAutoFocus}
            handleDoneEditing={handleDoneEditing}
            setEditorSheetOpen={setEditorSheetOpen}
            characterCount={characterCount}
            setMoveTargetIds={setMoveTargetIds}
            lockTarget={lockTarget}
            unlockTarget={unlockTarget}
            unlockPassword={unlockPassword}
            setUnlockPassword={setUnlockPassword}
            unlockError={unlockError}
            setUnlockError={setUnlockError}
            currentOverlayPreview={currentOverlayPreview}
            pageBlocks={pageBlocks}
            handleDeleteBlock={handleDeleteBlock}
            openInkMode={openInkMode}
            continueWriting={continueWriting}
            handleInsertTodo={handleInsertTodo}
            insertMobileTable={insertMobileTable}
            onPickImageGallery={(saved) => {
              pendingImageSelectionRef.current = saved ?? null;
              galleryInputRef.current?.click();
            }}
            onTakePhoto={(saved) => {
              pendingImageSelectionRef.current = saved ?? null;
              cameraInputRef.current?.click();
            }}
            onPickAttachment={(anchor) => {
              pendingAttachmentAnchorRef.current = anchor;
              attachmentInputRef.current?.click();
            }}
            openLinkPicker={openLinkPicker}
            ensureEditableFocus={ensureEditableFocus}
          />
        </>
      )}

      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) insertInlineImageIntoNote(file);
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) insertInlineImageIntoNote(file);
        }}
      />
      <input
        ref={attachmentInputRef}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file && currentPage && !currentPageLocked && !demoMode) {
            void insertMobileAttachment(file);
          }
        }}
      />

      </div>

      {historyOpen && currentPage && (
        <MobileVersionHistory
          key={currentPage.id}
          pageId={currentPage.id}
          onRetry={() => {
            const state = useStore.getState();
            state.closeHistoryPage();
            state.openInlineHistory(currentPage.id);
          }}
        />
      )}

      <MobileDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        filter={filter}
        onSelectFilter={setFilter}
        notebooks={notebooks}
        sections={sections}
        counts={counts}
        onCreateNotebook={() => { void handleCreateNotebook(); }}
        onRenameNotebook={(nb) => { void handleRenameNotebook(nb); }}
        onDeleteNotebook={(nb) => { void handleDeleteNotebook(nb); }}
        onCreateSection={(nbId) => { void handleCreateSection(nbId); }}
        onRenameSection={(sec) => { void handleRenameSection(sec); }}
        onDeleteSection={(sec) => { void handleDeleteSection(sec); }}
        onOpenTrash={() => toggleTrash(true)}
        onOpenSettings={() => toggleSettings(true)}
      />

      <MobileBottomSheet open={homeMoreOpen} onClose={() => setHomeMoreOpen(false)} ariaLabel="首页更多操作">
          <button type="button" className="mobile-sheet-item" onClick={() => { setHomeMoreOpen(false); setTodosOpen(true); }}>
          <ListTodoIcon size={18} /> 待办汇总
        </button>
        <button type="button" className="mobile-sheet-item" onClick={() => { setHomeMoreOpen(false); toggleSettings(true); }}>
          <FluentIcon icon={Settings24Regular} size={18} /> 设置、主题色与同步
        </button>
        <button type="button" className="mobile-sheet-item" onClick={() => { setHomeMoreOpen(false); toggleTrash(true); }}>
          <FluentIcon icon={Delete24Regular} size={18} /> 回收站
        </button>
        {hasAnyLock && (
          <button
            type="button"
            className="mobile-sheet-item"
            disabled={unlockedIds.length === 0}
            title={unlockedIds.length > 0 ? '立即锁定全部已解锁的受保护分节和页面' : '受保护内容均已锁定'}
            onClick={() => {
              setHomeMoreOpen(false);
              lockAllProtected();
            }}
          >
            <FluentIcon icon={LockClosed24Regular} size={18} /> 全部锁定受保护内容
          </button>
        )}
      </MobileBottomSheet>

      <MobileBlockActionSheet
        menuBlock={menuBlock}
        currentPageLocked={currentPageLocked}
        demoMode={demoMode}
        onClose={() => setBlockMenuId(null)}
        onContinueWriting={continueWriting}
        onOpenInkMode={openInkMode}
        onDeleteBlock={handleDeleteBlock}
      />

      <MobileEditorMoreSheet
        open={editorSheetOpen}
        currentPage={currentPage}
        currentPageSection={currentPageSection}
        currentPageLocked={currentPageLocked}
        demoMode={demoMode}
        favoritePageIds={favoritePageIds}
        unlockedIds={unlockedIds}
        hasAnyLock={hasAnyLock}
        onClose={() => setEditorSheetOpen(false)}
        onToggleFavorite={toggleFavorite}
        onTogglePagePin={togglePagePin}
        onOpenInlineHistory={openInlineHistory}
        onStartMovePage={(pid) => setMoveTargetIds([pid])}
        onExportMarkdown={handleExportMarkdown}
        onLockTarget={lockTarget}
        onOpenLockPrompt={openLockPrompt}
        onLockAllProtected={lockAllProtected}
        onDeleteCurrentPage={() => { void handleDeleteCurrentPage(); }}
      />

      <MobileMoveSectionSheet
        moveTargetIds={moveTargetIds}
        notebooks={notebooks}
        sections={sections}
        pages={pages}
        unlockedIds={unlockedIds}
        demoMode={demoMode}
        onClose={() => setMoveTargetIds(null)}
        onSelectDestination={(notebook, sec) => {
          if (moveTargetIds && moveTargetIds.length === 1 && screen === 'editor' && currentPage?.id === moveTargetIds[0]) {
            const state = useStore.getState();
            const topCount = state.pages.filter((p) => p.sectionId === sec.id && !p.parentId).length;
            if (state.currentPageId !== currentPage.id || !movePage({ pageId: currentPage.id, targetSectionId: sec.id, targetParentId: null, index: topCount })) return;
            if (filter.kind === 'section') setFilter({ kind: 'section', sectionId: sec.id });
            notify(`已移至「${notebook.name} / ${sec.name}」`);
          } else if (moveTargetIds) {
            const moved = movePagesToSection(moveTargetIds, sec.id);
            if (moved > 0) {
              notify(`已将 ${moved} 篇笔记移至「${notebook.name} / ${sec.name}」`);
            }
            if (selectMode) exitSelectMode();
          }
          setMoveTargetIds(null);
        }}
      />

      <MobileBatchLockSheet
        open={batchLockOpen}
        count={selectedPageIds.size}
        password={batchLockPwd}
        confirm={batchLockConfirm}
        hint={batchLockHint}
        error={batchLockError}
        submitting={batchLockSubmitting}
        onClose={() => setBatchLockOpen(false)}
        onChangePassword={(v) => { setBatchLockPwd(v); setBatchLockError(''); }}
        onChangeConfirm={(v) => { setBatchLockConfirm(v); setBatchLockError(''); }}
        onChangeHint={setBatchLockHint}
        onSubmit={(e) => { void submitBatchLock(e); }}
      />

      <MobileGlobalSearch
        open={globalSearchOpen}
        query={globalSearchQuery}
        onChangeQuery={setGlobalSearchQuery}
        onClose={() => {
          returnToSearchRef.current = false;
          setGlobalSearchOpen(false);
        }}
        onOpenNote={(pageId, blockId, queryText) => {
          returnToSearchRef.current = true;
          setGlobalSearchOpen(false);
          selectPage(pageId);
          setIsEditingFocus(false);
          setSearchJumpBlockId(blockId);
          if (queryText.trim()) {
            setInNoteSearchQuery(queryText);
            setInNoteSearchMatchIndex(0);
            setInNoteSearchAutoFocus(false);
            setInNoteSearchOpen(true);
          } else {
            setInNoteSearchOpen(false);
            setInNoteSearchQuery('');
          }
          switchToEditor();
        }}
      />
      {todosOpen && (
        <TodoSummary
          mobile
          onClose={() => setTodosOpen(false)}
          onSelectTodo={(pageId, blockId) => {
            setTodosOpen(false);
            selectPage(pageId);
            setIsEditingFocus(false);
            setSearchJumpBlockId(blockId);
            switchToEditor();
          }}
        />
      )}
      <LockPromptDialog />
      <PageLinkPicker />
      <MobileSettings open={settingsOpen} onClose={closeSettings} />
      {inkSession && <MobileInkMode initialInk={editInk} onCancel={() => setInkSession(null)}
        onCommit={(ink) => finishInkMode(ink)} onReturnToText={(ink) => finishInkMode(ink, true)} />}
      <GlobalVoiceRecorderPill
        variant="mobile"
        currentPageId={currentPage?.id ?? null}
        forceShow={Boolean(screen !== 'editor' || trashOpen || historyOpen || currentPageLocked || settingsOpen || globalSearchOpen)}
        onReturnToRecordingPage={(targetPageId) => {
          if (trashOpen) toggleTrash(false);
          if (historyOpen) useStore.getState().closeHistoryPage();
          if (settingsOpen) closeSettings();
          if (globalSearchOpen) setGlobalSearchOpen(false);
          selectPage(targetPageId);
          switchToEditor();
        }}
      />
      <ImageLightbox />
      <EquationEditorGate />
      <InlineAttachmentController />
      <ConfirmDialog />
      <Toast />
    </div>
  );
}
