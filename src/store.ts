import { create } from 'zustand';
import * as db from './db';
import {
  ACCENT_AUTO_ROTATE_KEY,
  ACCENT_LAST_ROTATED_KEY,
  FAVORITE_KEY,
  LAST_PAGE_KEY,
  OUTLINE_KEY,
  RECENT_KEY,
  readAccent,
  readAccentRotateHours,
  readChromeStyle,
  readFlag,
  readHighlightColor,
  readPaper,
  readStringList,
  readStringMap,
  readTheme,
  readTimestamp,
  readZoom,
  resolveTheme,
} from './store/helpers';
import { getUiPreferences } from './features/settings/uiPreferences';
import { createBlocksSlice } from './store/slices/blocksSlice';
import { createHistorySlice } from './store/slices/historySlice';
import { createNotebookSlice } from './store/slices/notebookSlice';
import { createSyncPersistenceSlice } from './store/slices/syncPersistenceSlice';
import { createWorkspaceSlice } from './store/slices/workspaceSlice';
import type { EditorState } from './store/types';

export { exportArchivedHistoryJSON, exportFullBackupJSON, exportSnapshotJSON } from './snapshotExports';
export { MAX_ZOOM, MIN_ZOOM } from './store/helpers';
export type { AccentRotateHours, AccentTheme, ChromeStyle, DrawTool, EditorState, ResolvedTheme, Theme } from './store/types';

export const useStore = create<EditorState>()((set, get) => ({
  ready: false,
  notebooks: [],
  sections: [],
  pages: [],
  blocks: [],
  currentNotebookId: null,
  currentSectionId: null,
  currentPageId: null,
  theme: readTheme(),
  resolvedTheme: resolveTheme(readTheme()),
  accent: readAccent(),
  chromeStyle: readChromeStyle(),
  accentAutoRotate: readFlag(ACCENT_AUTO_ROTATE_KEY, true),
  accentRotateIntervalHours: readAccentRotateHours(),
  accentLastRotatedAt: readTimestamp(ACCENT_LAST_ROTATED_KEY, 0),
  paper: readPaper(),
  zoom: readZoom(),
  outlineNumbering: readFlag(OUTLINE_KEY, true),
  highlightColor: readHighlightColor(),
  focusBlockId: null,
  flashBlockId: null,
  flashAssetId: null,
  selection: [],
  dragOrigins: null,
  undoStack: [],
  redoStack: [],
  trash: [],
  historyPageId: null,
  historyRevisions: [],
  selectedRevisionId: null,
  historyLoading: false,
  historyError: null,
  lastPageBySection: readStringMap(LAST_PAGE_KEY),
  recentPageIds: readStringList(RECENT_KEY),
  favoritePageIds: readStringList(FAVORITE_KEY),
  clipboard: [],
  clipboardImage: null,
  clipboardTable: null,
  clipboardTableText: null,
  clipboardTableSynced: false,
  clipboardSource: 'text',
  guides: { x: null, y: null },
  insertSpaceMode: false,
  spaceAdjustMode: 'insert',
  drawMode: false,
  drawTool: 'pen',
  drawColor: '#2563EB',
  drawWidth: 3,
  lightbox: null,
  linkPicker: false,
  linkCaretPos: null,
  searchOpen: false,
  searchScope: 'all',
  searchQuery: '',
  searchMatchIndex: 0,
  searchPageMatchCount: 0,
  searchPageMatches: [],
  searchScrollTick: 0,
  searchJumpBlockId: null,
  settingsOpen: false,
  trashOpen: false,
  trashFocusId: null,
  findOpen: false,
  tagSummaryOpen: false,
  todosOpen: false,
  aiPanelOpen: false,
  calendarOpen: false,
  graphOpen: false,
  galleryOpen: false,
  mindmapOpen: false,
  outlineOpen: false,
  readMode: getUiPreferences().defaultReadModeOnLaunch,
  splitPageId: null,
  navHistory: [],
  navHistoryIndex: -1,
  quickNoteMode: (() => {
    try { return localStorage.getItem('mynote.quickNoteMode') === 'new' ? 'new' : 'daily'; } catch { return 'daily'; }
  })(),
  formatPainter: null,
  unlockedIds: [],
  lockPromptTarget: null,
  railOpen: true,
  sectionPanelOpen: true,
  pagePanelOpen: true,
  trashSidebarOpen: true,
  sidebarLastExpanded: { railOpen: true, pagePanelOpen: true },
  mindmapSavedPagePanelOpen: null,
  toast: null,
  bootError: null,
  demoMode: false,
  conflict: false,
  replacing: false,
  importing: false,
  blocksHydrated: false,
  mobileScreenRequest: null,

  ...createSyncPersistenceSlice(set, get),
  ...createNotebookSlice(set, get),
  ...createBlocksSlice(set, get),
  ...createHistorySlice(set, get),
  ...createWorkspaceSlice(set, get),
}));

/** Selectors used across the UI. */
export const selectCurrentSectionPages = (state: EditorState) =>
  state.pages.filter((p) => p.sectionId === state.currentSectionId).sort((a, b) => a.order - b.order);

export const selectCurrentPageBlocks = (state: EditorState) =>
  state.blocks.filter((b) => b.pageId === state.currentPageId);

/* Debug handle used by the end-to-end smoke tests. */
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as unknown as { __mynote?: unknown }).__mynote = { store: useStore, db };
}
