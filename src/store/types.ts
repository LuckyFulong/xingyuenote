import type * as db from '../db';
import type { prepareBackup } from '../backup';
import type { HistoryEntry } from '../history';
import type { PageRevision } from '../pageRevisions';
import type { PageTemplate } from '../pageTemplates';
import type { AudioAttachmentMeta, Block, BlockConnector, FormatPaintStyle, InkData, InkStroke, InkTool, Notebook, Page, PaperStyle, Section, TableData, TrashItem } from '../types';

export type Theme = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type AccentTheme = 'blue' | 'mint' | 'coral' | 'graphite' | 'violet' | 'gold';
export type ChromeStyle = 'clean' | 'mica' | 'silk';
export type AccentRotateHours = 4 | 8 | 12 | 24;
export type DrawTool = InkTool | 'lasso' | 'eraser';
export type QuickNoteMode = 'daily' | 'new';

export interface EditorState {
  ready: boolean;
  notebooks: Notebook[];
  sections: Section[];
  pages: Page[];
  blocks: Block[];

  currentNotebookId: string | null;
  currentSectionId: string | null;
  currentPageId: string | null;

  theme: Theme;
  resolvedTheme: ResolvedTheme;
  accent: AccentTheme;
  chromeStyle: ChromeStyle;
  accentAutoRotate: boolean;
  accentRotateIntervalHours: AccentRotateHours;
  accentLastRotatedAt: number;
  paper: PaperStyle;
  zoom: number;
  outlineNumbering: boolean;
  /** Last colour picked in the highlighter palette (Ctrl+Shift+H uses it). */
  highlightColor: string;

  focusBlockId: string | null;
  flashBlockId: string | null;
  flashAssetId: string | null;

  /** Ids of the blocks picked on the canvas (marquee or click). */
  selection: string[];
  /** Positions captured at drag start, keyed by block id. */
  dragOrigins: Record<string, { x: number; y: number }> | null;

  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  trash: TrashItem[];
  /** Page whose inline sidebar version history is open, if any. */
  historyPageId: string | null;
  historyRevisions: PageRevision[];
  selectedRevisionId: string | null;
  historyLoading: boolean;
  historyError: string | null;
  /** Notebook/section -> last visited page, so switching back resumes there. */
  lastPageBySection: Record<string, string>;
  /** Most recently opened pages, newest first. */
  recentPageIds: string[];
  /** Pages the user pinned as favourites. */
  favoritePageIds: string[];
  /** Blocks copied with Ctrl+C / Ctrl+X, pasted with Ctrl+V. */
  clipboard: Block[];
  /** A single picture lifted out of a text box by Ctrl+C / Ctrl+X. */
  clipboardImage: string | null;
  clipboardTable: string | null;
  clipboardTableText: string | null;
  clipboardTableSynced: boolean;
  /**
   * What the last copy put on the clipboard: whole boxes, one picture, or
   * text copied natively inside an editor. Decides what Ctrl+V should paste.
   */
  clipboardSource: 'blocks' | 'image' | 'table' | 'text';

  guides: { x: number | null; y: number | null };
  insertSpaceMode: boolean;
  spaceAdjustMode: 'insert' | 'collapse';
  drawMode: boolean;
  drawTool: DrawTool;
  drawColor: string;
  drawWidth: number;
  lightbox: string | null;
  linkPicker: boolean;
  linkCaretPos: { x: number; y: number } | null;

  searchOpen: boolean;
  searchScope: 'all' | 'page';
  searchQuery: string;
  searchMatchIndex: number;
  searchPageMatchCount: number;
  searchPageMatches: {
    index: number;
    blockId: string;
    kind: 'text' | 'image';
    snippet: string;
    label?: string;
    assetId?: string;
    assetHitIndex?: number;
  }[];
  searchScrollTick: number;
  searchJumpBlockId: string | null;
  settingsOpen: boolean;
  trashOpen: boolean;
  trashFocusId: string | null;
  findOpen: boolean;
  tagSummaryOpen: boolean;
  todosOpen: boolean;
  aiPanelOpen: boolean;
  calendarOpen: boolean;
  graphOpen: boolean;
  galleryOpen: boolean;
  mindmapOpen: boolean;
  outlineOpen: boolean;
  readMode: boolean;
  splitPageId: string | null;
  navHistory: string[];
  navHistoryIndex: number;
  quickNoteMode: QuickNoteMode;
  formatPainter: { style: FormatPaintStyle; locked: boolean } | null;
  unlockedIds: string[];
  lockPromptTarget: { kind: 'page' | 'section'; id: string; mode: 'set' | 'change' | 'clear' } | null;
  railOpen: boolean;
  sectionPanelOpen: boolean;
  pagePanelOpen: boolean;
  trashSidebarOpen: boolean;
  sidebarLastExpanded: { railOpen: boolean; pagePanelOpen: boolean };
  mindmapSavedPagePanelOpen: boolean | null;
  toast: string | null;
  bootError: string | null;
  /** Storage is unavailable; the app is showing an in-memory demo notebook. */
  demoMode: boolean;
  conflict: boolean;
  replacing: boolean;
  importing: boolean;
  blocksHydrated: boolean;
  mobileScreenRequest: { pageId: string; blockId?: string | null; nonce: number } | null;

  init: (afterReplace?: boolean) => Promise<void>;
  ensureAllBlocksLoaded: () => Promise<void>;
  notify: (message: string) => void;

  // navigation
  selectNotebook: (id: string) => void;
  selectSection: (id: string) => void;
  selectPage: (id: string) => void;
  navigateBack: () => void;
  navigateForward: () => void;
  openDailyNote: () => string | null;
  openQuickNote: (mode?: QuickNoteMode) => string | null;
  requestMobileOpenPage: (pageId: string, blockId?: string | null) => void;
  toggleFavorite: (id: string) => void;
  setPagesFavorite: (ids: string[], favorite: boolean) => void;
  togglePagePin: (id: string) => void;
  setPagesPinned: (ids: string[], pinned: boolean) => void;
  updatePageTags: (ids: string[], tags: string[], mode?: 'add' | 'remove' | 'set') => number;
  openInlineHistory: (id: string) => void;
  selectHistoryRevision: (revisionId: string | null) => void;
  closeHistoryPage: () => void;
  enterDemoMode: () => void;

  // structure
  createNotebook: (name?: string) => string;
  createSection: (name?: string, options?: { silent?: boolean; skipDefaultPage?: boolean; notebookId?: string }) => string;
  createPage: (sectionId?: string, title?: string, options?: { silent?: boolean }) => string;
  createSubPage: (parentId: string, title?: string, options?: { silent?: boolean }) => string;
  setPageCollapsed: (id: string, collapsed: boolean) => void;
  movePage: (params: {
    pageId: string;
    targetSectionId: string;
    targetParentId: string | null;
    index: number;
  }) => boolean;
  movePages: (params: {
    pageIds: string[];
    targetSectionId: string;
    targetParentId: string | null;
    index: number;
  }) => number;
  renameNotebook: (id: string, name: string) => void;
  renameSection: (id: string, name: string) => void;
  moveSectionToNotebook: (sectionId: string, targetNotebookId: string) => boolean;
  reorderSection: (sectionId: string, direction: 'prev' | 'next') => boolean;
  reorderSections: (notebookId: string, orderedSectionIds: string[]) => boolean;
  applySectionPageStructure: (
    sectionId: string,
    entries: Array<{ pageId: string; parentId: string | null; order: number }>,
  ) => boolean;
  setSectionColor: (id: string, color: string) => void;
  setSectionDefaultTemplate: (id: string, templateId: string | undefined) => void;
  renamePage: (id: string, title: string) => void;
  setPageDate: (id: string, timestamp: number) => void;
  deleteNotebook: (id: string) => void;
  deleteSection: (id: string) => void;
  deletePage: (id: string) => void;
  deletePages: (ids: string[]) => Promise<number>;
  movePagesToSection: (ids: string[], targetSectionId: string) => number;
  duplicatePage: (id: string) => void;
  restorePageRevision: (pageId: string, revisionId: string) => Promise<boolean>;
  deletePageRevision: (pageId: string, revisionId: string) => Promise<boolean>;
  clearPageRevisions: (pageId: string) => Promise<number>;

  // blocks
  addTextBlock: (pageId: string, x: number, y: number, html?: string, options?: { focus?: boolean; precisePosition?: boolean; history?: boolean; width?: number }) => string;
  addTableBlock: (pageId: string, x: number, y: number, rows?: number, cols?: number, options?: { width?: number; focus?: boolean; precisePosition?: boolean; history?: boolean }) => string;
  addImageBlock: (pageId: string, x: number, y: number, blob: Blob, name: string) => Promise<string>;
  addAttachmentBlock: (
    pageId: string,
    x: number,
    y: number,
    blob: Blob,
    name: string,
    mime?: string,
    audio?: AudioAttachmentMeta,
    options?: {
      precisePosition?: boolean;
      history?: boolean;
      select?: boolean;
      preStaged?: { sha256: string; ext: string; size: number };
    },
  ) => Promise<string>;
  addInkBlock: (pageId: string, x: number, y: number, ink?: InkData, options?: { precisePosition?: boolean; history?: boolean }) => string;
  applyRichTemplate: (pageId: string, template: PageTemplate, baseY?: number) => string;
  addLinkBlock: (pageId: string, x: number, y: number, targetPageId: string, title: string, options?: { history?: boolean }) => string;
  updateBlock: (id: string, patch: Partial<Block>, options?: { history?: boolean }) => void;
  applyBatchBlockReplace: (updates: { id: string; html?: string; table?: TableData }[], label?: string) => void;
  deleteBlock: (id: string, options?: { toast?: boolean }) => void;
  /** Drop an empty box with no trace: not in trash, not in undo history. */
  discardBlock: (id: string) => void;
  /** Silently remove unedited ephemeral empty text boxes from memory without DB writes or sync dirtying. */
  pruneEphemeralBlocks: (pageId?: string) => void;
  bringToFront: (id: string, options?: { history?: boolean }) => void;
  bringSelectionToFront: () => void;
  consumeFocus: () => void;
  clearFlash: () => void;
  locateBlock: (blockId: string, options?: { assetId?: string }) => void;

  // selection + dragging
  selectBlock: (id: string | null, additive?: boolean) => void;
  selectMany: (ids: string[]) => void;
  clearSelection: () => void;
  beginDrag: (ids: string[], options?: { history?: boolean }) => void;
  applyDrag: (dx: number, dy: number) => void;
  endDrag: () => void;
  resizeBlock: (id: string, width: number) => void;
  resizeBlockHeight: (id: string, height: number | null) => void;
  /** Layout-only vertical moves (auto-avoidance), merged into the undo step. */
  shiftBlocks: (updates: { id: string; y: number }[]) => void;
  applyVerticalSpace: (
    pageId: string,
    blockUpdates: { id: string; y: number }[],
    nextStrokes?: InkStroke[] | null,
    options?: { persist?: boolean },
  ) => void;
  nudgeSelection: (dx: number, dy: number) => void;
  alignSelection: (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom', sizes?: Record<string, { width: number; height: number }>) => void;
  distributeSelection: (axis: 'horizontal' | 'vertical', sizes?: Record<string, { width: number; height: number }>) => void;
  sendToBack: (id: string, options?: { history?: boolean }) => void;
  sendSelectionToBack: () => void;
  setSelectionBg: (bg: string | null) => void;
  deleteSelection: () => void;
  duplicateSelection: () => void;
  copySelection: () => void;
  cutSelection: () => void;
  pasteClipboard: (point?: { x: number; y: number }) => void;
  pasteBlocks: (blocks: Block[], point?: { x: number; y: number }) => void;
  setClipboardSource: (source: 'blocks' | 'image' | 'table' | 'text') => void;
  /** Lift one inline picture into the clipboard (Ctrl+C on a picked image). */
  copyImage: (outerHtml: string) => void;
  copyTable: (outerHtml: string, plainText?: string) => void;

  // history
  pushSnapshot: (label: string, scopeKey?: string) => void;
  undo: () => void;
  redo: () => void;
  clearUndoHistory: () => void;

  // trash
  restoreTrash: (id: string) => Promise<void>;
  purgeTrash: (id: string) => Promise<void>;
  restoreTrashMany: (ids: string[]) => Promise<void>;
  purgeTrashMany: (ids: string[]) => Promise<void>;
  emptyTrash: () => void;

  // ui
  setTheme: (theme: Theme) => void;
  setAccent: (accent: AccentTheme) => void;
  setChromeStyle: (style: ChromeStyle) => void;
  setAccentAutoRotate: (enabled: boolean) => void;
  setAccentRotateIntervalHours: (hours: AccentRotateHours) => void;
  maybeRotateAccent: (force?: boolean) => boolean;
  setHighlightColor: (color: string) => void;
  setPaper: (paper: PaperStyle) => void;
  setZoom: (zoom: number) => void;
  setOutlineNumbering: (on: boolean) => void;
  addPageOverlayStroke: (pageId: string, stroke: InkStroke) => void;
  updatePageOverlayStrokes: (pageId: string, strokes: InkStroke[], options?: { history?: boolean }) => void;
  addPageConnector: (pageId: string, connector: Omit<BlockConnector, 'id'> & { id?: string }) => string | null;
  updatePageConnector: (pageId: string, connectorId: string, patch: Partial<Omit<BlockConnector, 'id'>>) => void;
  deletePageConnector: (pageId: string, connectorId: string) => void;
  setPageConnectors: (pageId: string, connectors: BlockConnector[], options?: { history?: boolean }) => void;
  setDrawMode: (on: boolean) => void;
  setInsertSpaceMode: (on: boolean, mode?: 'insert' | 'collapse') => void;
  setDrawTool: (tool: DrawTool) => void;
  setDrawColor: (color: string) => void;
  setDrawWidth: (width: number) => void;
  setGuides: (x: number | null, y: number | null) => void;
  openLightbox: (assetId: string) => void;
  closeLightbox: () => void;
  openLinkPicker: (open: boolean, caretPos?: { x: number; y: number } | null) => void;
  toggleSearch: (open?: boolean, scope?: 'all' | 'page') => void;
  setSearchScope: (scope: 'all' | 'page') => void;
  setSearchQuery: (query: string) => void;
  setSearchMatchIndex: (index: number) => void;
  setSearchPageMatchCount: (count: number) => void;
  setSearchPageMatches: (items: EditorState['searchPageMatches']) => void;
  bumpSearchScrollTick: () => void;
  setSearchJumpBlockId: (blockId: string | null) => void;
  toggleFind: (open?: boolean) => void;
  toggleTagSummary: (open?: boolean) => void;
  toggleTodos: (open?: boolean) => void;
  toggleAiPanel: (open?: boolean) => void;
  toggleCalendar: (open?: boolean) => void;
  toggleGraph: (open?: boolean) => void;
  toggleGallery: (open?: boolean) => void;
  toggleMindmap: (open?: boolean) => void;
  toggleOutline: (open?: boolean) => void;
  toggleReadMode: (open?: boolean) => void;
  openSplitPage: (pageId: string | null) => void;
  closeSplitPage: () => void;
  setQuickNoteMode: (mode: QuickNoteMode) => void;
  setFormatPainter: (painter: { style: FormatPaintStyle; locked: boolean } | null) => void;
  clearFormatPainter: () => void;
  openLockPrompt: (target: { kind: 'page' | 'section'; id: string; mode: 'set' | 'change' | 'clear' } | null) => void;
  setTargetLock: (kind: 'page' | 'section', id: string, password: string, hint?: string) => Promise<void>;
  lockPagesBatch: (ids: string[], password: string, hint?: string) => Promise<{ locked: number; skipped: number }>;
  clearTargetLock: (kind: 'page' | 'section', id: string) => void;
  unlockTarget: (kind: 'page' | 'section', id: string, password: string) => Promise<boolean>;
  lockTarget: (id: string, options?: { silent?: boolean }) => void;
  lockAllProtected: (options?: { silent?: boolean }) => void;
  toggleSettings: (open?: boolean) => void;
  toggleTrash: (open?: boolean, focusId?: string | null) => void;
  toggleRail: (open?: boolean) => void;
  toggleSectionPanel: () => void;
  togglePagePanel: (open?: boolean) => void;
  toggleTrashSidebar: (open?: boolean) => void;
  toggleSidebarSmart: (isSidebarLayout: boolean) => void;
  ensureNarrowDrawerPanels: (isSidebarLayout: boolean) => void;
  markConflict: (pageIds?: string[]) => void;
  dismissConflict: () => void;
  setImporting: (active: boolean) => void;
  commitImportBatch: (batch: {
    sections?: Section[];
    pages?: Page[];
    blocks?: Block[];
    updatedPages?: Array<{ id: string; patch: Partial<Page> }>;
  }) => void;

  // data
  exportJSON: () => Promise<string>;
  exportFullJSON: () => Promise<string>;
  importJSON: (
    raw: string,
    prepared?: Awaited<ReturnType<typeof prepareBackup>>,
    onProgress?: (progress: import('../backup').BackupImportProgress) => void,
  ) => Promise<void>;
  applySyncMerge: (snapshot: db.Snapshot, newAssets: import('../types').Asset[], expectedGeneration: number, customTemplates?: PageTemplate[]) => Promise<void>;
  resetToSeed: () => Promise<void>;
  wipeAllLocalNotes: () => Promise<void>;
  restoreArchive: (id: string) => Promise<void>;
}

export type StoreSet = (partial: Partial<EditorState> | ((state: EditorState) => Partial<EditorState>)) => void;
export type StoreGet = () => EditorState;
