import * as db from '../../db';
import {
  clearAssetUrlCache,
  decryptAssetsForUnlock,
  encryptAssetsForLock,
  rewriteBlockAssetIds,
} from '../../assets';
import {
  clearAllSessionLockKeys,
  clearSessionLockKey,
  decryptBlockFromRest,
  deriveEncryptionKey,
  encryptBlockAtRest,
  extractBlockAssetIds,
  generateSalt,
  getSessionLockKey,
  hashPassword,
  isBlockEncrypted,
  isPageLocked,
  resolveLockTargetId,
  setSessionLockKey,
  verifyPassword,
} from '../../security';
import type { Block, Page, Section } from '../../types';

function collectTargetAndSharedAssets(allBlocks: readonly Block[], targetPageIds: ReadonlySet<string>) {
  const targetAssetIds = new Set<string>();
  const outsideAssetIds = new Set<string>();
  for (const b of allBlocks) {
    const ids = extractBlockAssetIds(b);
    if (targetPageIds.has(b.pageId)) {
      for (const astId of ids) targetAssetIds.add(astId);
    } else {
      for (const astId of ids) outsideAssetIds.add(astId);
    }
  }
  const sharedAssetIds = new Set<string>();
  for (const astId of targetAssetIds) {
    if (outsideAssetIds.has(astId)) sharedAssetIds.add(astId);
  }
  return { targetAssetIds, sharedAssetIds };
}
import {
  ACCENT_AUTO_ROTATE_KEY,
  ACCENT_LAST_ROTATED_KEY,
  ACCENT_ROTATE_HOURS_KEY,
  applyAccent,
  applyChromeStyle,
  applyTheme,
  HIGHLIGHT_KEY,
  MAX_ZOOM,
  MIN_ZOOM,
  OUTLINE_KEY,
  PAPER_KEY,
  pickNextRandomAccent,
  writeFlag,
  writeTimestamp,
  ZOOM_KEY,
} from '../helpers';
import { storeRuntime } from '../runtime';
import {
  computeEnsureNarrowDrawerOpen,
  computeLeaveMindmapPatch,
  computeSmartSidebarToggle,
  computeToggleMindmap,
  computeTogglePagePanel,
  computeToggleRail,
} from '../sidebarState';
import type { EditorState, StoreGet, StoreSet } from '../types';

type WorkspaceSliceKeys =
  | 'notify'
  | 'setTheme'
  | 'setAccent'
  | 'setChromeStyle'
  | 'setAccentAutoRotate'
  | 'setAccentRotateIntervalHours'
  | 'maybeRotateAccent'
  | 'setHighlightColor'
  | 'setPaper'
  | 'setZoom'
  | 'setOutlineNumbering'
  | 'setDrawMode'
  | 'setInsertSpaceMode'
  | 'setDrawTool'
  | 'setDrawColor'
  | 'setDrawWidth'
  | 'setGuides'
  | 'openLightbox'
  | 'closeLightbox'
  | 'openLinkPicker'
  | 'toggleSearch'
  | 'setSearchScope'
  | 'setSearchQuery'
  | 'setSearchMatchIndex'
  | 'setSearchPageMatchCount'
  | 'setSearchPageMatches'
  | 'bumpSearchScrollTick'
  | 'setSearchJumpBlockId'
  | 'toggleFind'
  | 'toggleTagSummary'
  | 'toggleTodos'
  | 'toggleAiPanel'
  | 'toggleCalendar'
  | 'toggleGraph'
  | 'toggleGallery'
  | 'toggleMindmap'
  | 'toggleOutline'
  | 'toggleReadMode'
  | 'openSplitPage'
  | 'closeSplitPage'
  | 'setQuickNoteMode'
  | 'setFormatPainter'
  | 'clearFormatPainter'
  | 'openLockPrompt'
  | 'setTargetLock'
  | 'lockPagesBatch'
  | 'clearTargetLock'
  | 'unlockTarget'
  | 'lockTarget'
  | 'lockAllProtected'
  | 'toggleSettings'
  | 'toggleTrash'
  | 'toggleRail'
  | 'toggleSectionPanel'
  | 'togglePagePanel'
  | 'toggleTrashSidebar'
  | 'toggleSidebarSmart'
  | 'ensureNarrowDrawerPanels'
  | 'markConflict'
  | 'dismissConflict'
  | 'setImporting'
  | 'commitImportBatch';

export function createWorkspaceSlice(set: StoreSet, get: StoreGet): Pick<EditorState, WorkspaceSliceKeys> {
  return {
    notify(message) {
      set({ toast: message });
      if (storeRuntime.toastTimer) clearTimeout(storeRuntime.toastTimer);
      const isUndoable = message.includes('已删除内容块') || message.includes('移至回收站') || message.includes('移入回收站');
      storeRuntime.toastTimer = setTimeout(() => set({ toast: null }), isUndoable ? 4500 : 2400);
    },

    setTheme(theme) {
      const resolvedTheme = applyTheme(theme);
      set({ theme, resolvedTheme });
    },

    setAccent(accent) {
      const now = Date.now();
      applyAccent(accent);
      writeTimestamp(ACCENT_LAST_ROTATED_KEY, now);
      set({ accent, accentLastRotatedAt: now });
    },

    setChromeStyle(style) {
      const next = applyChromeStyle(style);
      set({ chromeStyle: next });
    },

    setAccentAutoRotate(enabled) {
      writeFlag(ACCENT_AUTO_ROTATE_KEY, enabled);
      const now = Date.now();
      if (enabled && !get().accentLastRotatedAt) {
        writeTimestamp(ACCENT_LAST_ROTATED_KEY, now);
        set({ accentAutoRotate: enabled, accentLastRotatedAt: now });
      } else {
        set({ accentAutoRotate: enabled });
      }
    },

    setAccentRotateIntervalHours(hours) {
      try {
        localStorage.setItem(ACCENT_ROTATE_HOURS_KEY, String(hours));
      } catch {
        /* noop */
      }
      set({ accentRotateIntervalHours: hours });
    },

    maybeRotateAccent(force = false) {
      const { accentAutoRotate, accentRotateIntervalHours, accentLastRotatedAt, accent } = get();
      if (!force && !accentAutoRotate) return false;
      const now = Date.now();
      if (!force && accentLastRotatedAt === 0) {
        writeTimestamp(ACCENT_LAST_ROTATED_KEY, now);
        set({ accentLastRotatedAt: now });
        return false;
      }
      const intervalMs = accentRotateIntervalHours * 3600 * 1000;
      if (!force && accentLastRotatedAt > 0 && now - accentLastRotatedAt < intervalMs) return false;
      const next = pickNextRandomAccent(accent);
      applyAccent(next);
      writeTimestamp(ACCENT_LAST_ROTATED_KEY, now);
      set({ accent: next, accentLastRotatedAt: now });
      return true;
    },

    setHighlightColor(color) {
      if (!/^#[0-9a-f]{6}$/i.test(color)) return;
      try {
        localStorage.setItem(HIGHLIGHT_KEY, color);
      } catch {
        /* noop */
      }
      set({ highlightColor: color });
    },

    setPaper(paper) {
      try {
        localStorage.setItem(PAPER_KEY, paper);
      } catch {
        /* noop */
      }
      set({ paper });
    },

    setZoom(zoom) {
      const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100));
      try {
        localStorage.setItem(ZOOM_KEY, String(clamped));
      } catch {
        /* noop */
      }
      set({ zoom: clamped });
    },

    setOutlineNumbering(on) {
      writeFlag(OUTLINE_KEY, on);
      set({ outlineNumbering: on });
    },

    setDrawMode(on) {
      set({ drawMode: on, ...(on ? { insertSpaceMode: false } : {}) });
    },

    setInsertSpaceMode(on, mode) {
      if (on && get().demoMode) return;
      set({
        insertSpaceMode: on,
        ...(mode ? { spaceAdjustMode: mode } : {}),
        ...(on ? { drawMode: false } : {}),
      });
    },

    setDrawTool(drawTool) {
      set({ drawTool });
    },

    setDrawColor(drawColor) {
      set({ drawColor });
    },

    setDrawWidth(drawWidth) {
      set({ drawWidth });
    },

    setGuides(x, y) {
      const current = get().guides;
      if (current.x === x && current.y === y) return;
      set({ guides: { x, y } });
    },

    openLightbox(assetId) {
      set({ lightbox: assetId });
    },

    closeLightbox() {
      set({ lightbox: null });
    },

    openLinkPicker(open, caretPos = null) {
      set({ linkPicker: open, linkCaretPos: open ? caretPos : null });
    },

    toggleSearch(open, scope) {
      const next = open ?? !get().searchOpen;
      set({
        searchOpen: next,
        ...(next
          ? {
            tagSummaryOpen: false,
            todosOpen: false,
            aiPanelOpen: false,
            calendarOpen: false,
            ...(scope ? { searchScope: scope } : {}),
          }
          : {
            searchQuery: '',
            searchPageMatchCount: 0,
            searchPageMatches: [],
            searchJumpBlockId: null,
            searchScope: 'all',
          }),
      });
    },

    setSearchScope(scope) {
      set({ searchScope: scope });
    },

    setSearchQuery(query) {
      set({ searchQuery: query, searchMatchIndex: 0 });
    },

    setSearchMatchIndex(index) {
      set({ searchMatchIndex: Math.max(0, index) });
    },

    setSearchPageMatchCount(count) {
      set({ searchPageMatchCount: Math.max(0, count) });
    },

    setSearchPageMatches(items) {
      set({ searchPageMatches: items, searchPageMatchCount: items.length });
    },

    bumpSearchScrollTick() {
      set((s) => ({ searchScrollTick: s.searchScrollTick + 1 }));
    },

    setSearchJumpBlockId(blockId) {
      set({ searchJumpBlockId: blockId });
    },

    toggleFind(open) {
      set({ findOpen: open ?? !get().findOpen });
    },

    toggleTagSummary(open) {
      const next = open ?? !get().tagSummaryOpen;
      set({ tagSummaryOpen: next, ...(next ? { searchOpen: false, todosOpen: false, aiPanelOpen: false, calendarOpen: false } : {}) });
    },

    toggleTodos(open) {
      const next = open ?? !get().todosOpen;
      set({ todosOpen: next, ...(next ? { searchOpen: false, tagSummaryOpen: false, aiPanelOpen: false, calendarOpen: false } : {}) });
    },

    toggleAiPanel(open) {
      const next = open ?? !get().aiPanelOpen;
      set({ aiPanelOpen: next, ...(next ? { searchOpen: false, tagSummaryOpen: false, todosOpen: false, calendarOpen: false } : {}) });
    },

    toggleCalendar(open) {
      const next = open ?? !get().calendarOpen;
      set({ calendarOpen: next, ...(next ? { searchOpen: false, tagSummaryOpen: false, todosOpen: false, aiPanelOpen: false } : {}) });
    },

    toggleGraph(open) {
      const next = open ?? !get().graphOpen;
      set({ graphOpen: next });
      if (next) void get().ensureAllBlocksLoaded();
    },

    toggleGallery(open) {
      const next = open ?? !get().galleryOpen;
      if (next) {
        set({
          galleryOpen: true,
          trashOpen: false,
          ...computeLeaveMindmapPatch(get()),
          mindmapOpen: false,
        });
      } else {
        set({ galleryOpen: false });
      }
      if (next) void get().ensureAllBlocksLoaded();
    },

    toggleMindmap(open) {
      const patch = computeToggleMindmap(get(), open);
      if (Object.keys(patch).length > 0) set(patch);
    },

    toggleOutline(open) {
      set({ outlineOpen: open ?? !get().outlineOpen });
    },

    toggleReadMode(open) {
      const next = open ?? !get().readMode;
      set({
        readMode: next,
        ...(next ? { drawMode: false, insertSpaceMode: false, formatPainter: null, selection: [] } : {}),
      });
    },

    openSplitPage(pageId) {
      if (!pageId) {
        set({ splitPageId: null });
        return;
      }
      if (!get().pages.some((p) => p.id === pageId)) return;
      set({ splitPageId: pageId });
      void get().ensureAllBlocksLoaded();
    },

    closeSplitPage() {
      if (get().splitPageId) set({ splitPageId: null });
    },

    setQuickNoteMode(quickNoteMode) {
      try { localStorage.setItem('mynote.quickNoteMode', quickNoteMode); } catch { /* noop */ }
      set({ quickNoteMode });
    },

    setFormatPainter(formatPainter) {
      set({ formatPainter });
    },

    clearFormatPainter() {
      if (get().formatPainter) set({ formatPainter: null });
    },

    openLockPrompt(lockPromptTarget) {
      set({ lockPromptTarget });
    },

    async setTargetLock(kind, id, password, hint = '') {
      const salt = generateSalt();
      const lockHash = await hashPassword(password, salt);
      const encKey = await deriveEncryptionKey(password, salt);
      const trimmedHint = hint.trim() || undefined;
      await get().ensureAllBlocksLoaded();
      if (kind === 'section') {
        const target = get().sections.find((s) => s.id === id);
        if (!target) return;
        setSessionLockKey(id, encKey);
        const updated: Section = { ...target, lockHash, lockSalt: salt, lockHint: trimmedHint, encryptionVersion: 1 };
        set((state) => ({
          sections: state.sections.map((s) => (s.id === id ? updated : s)),
          unlockedIds: state.unlockedIds.includes(id) ? state.unlockedIds : [...state.unlockedIds, id],
          lockPromptTarget: null,
        }));
        db.persistPut('sections', updated);
        // Encrypt all existing blocks & attachments under this section (excluding pages that already have their own page lock)
        const pageIds = new Set(get().pages.filter((p) => p.sectionId === id && !p.lockHash).map((p) => p.id));
        const { targetAssetIds, sharedAssetIds } = collectTargetAndSharedAssets(get().blocks, pageIds);
        const remap = await encryptAssetsForLock(targetAssetIds, id, encKey, sharedAssetIds);
        if (remap.size > 0) {
          set((state) => ({
            blocks: state.blocks.map((b) => (pageIds.has(b.pageId) ? rewriteBlockAssetIds(b, remap) : b)),
          }));
        }
        for (const block of get().blocks) {
          if (pageIds.has(block.pageId)) {
            const encrypted = await encryptBlockAtRest(block, id, encKey);
            db.persistPut('blocks', encrypted);
          }
        }
        get().notify('分节已启用 AES-256-GCM 加密密码锁（含附件加密）');
      } else {
        const target = get().pages.find((p) => p.id === id);
        if (!target) return;
        setSessionLockKey(id, encKey);
        const updated: Page = { ...target, lockHash, lockSalt: salt, lockHint: trimmedHint, encryptionVersion: 1 };
        set((state) => ({
          pages: state.pages.map((p) => (p.id === id ? updated : p)),
          unlockedIds: state.unlockedIds.includes(id) ? state.unlockedIds : [...state.unlockedIds, id],
          lockPromptTarget: null,
        }));
        db.persistPut('pages', updated);
        const pageIds = new Set([id]);
        const { targetAssetIds, sharedAssetIds } = collectTargetAndSharedAssets(get().blocks, pageIds);
        const remap = await encryptAssetsForLock(targetAssetIds, id, encKey, sharedAssetIds);
        if (remap.size > 0) {
          set((state) => ({
            blocks: state.blocks.map((b) => (b.pageId === id ? rewriteBlockAssetIds(b, remap) : b)),
          }));
        }
        for (const block of get().blocks) {
          if (block.pageId === id) {
            const encrypted = await encryptBlockAtRest(block, id, encKey);
            db.persistPut('blocks', encrypted);
          }
        }
        get().notify('页面已启用 AES-256-GCM 加密密码锁（含附件加密）');
      }
    },

    async lockPagesBatch(ids, password, hint = '') {
      const state = get();
      if (state.demoMode || ids.length === 0) return { locked: 0, skipped: 0 };
      await get().ensureAllBlocksLoaded();
      const trimmedHint = hint.trim() || undefined;
      const idSet = new Set(ids);
      const targets = get().pages.filter((p) => idSet.has(p.id));
      let locked = 0;
      let skipped = 0;
      const updatedMap = new Map<string, Page>();
      const keyMap = new Map<string, CryptoKey>();
      const newlyUnlocked: string[] = [];
      for (const target of targets) {
        if (target.lockHash) {
          skipped += 1;
          continue;
        }
        const salt = generateSalt();
        const lockHash = await hashPassword(password, salt);
        const encKey = await deriveEncryptionKey(password, salt);
        const updated: Page = { ...target, lockHash, lockSalt: salt, lockHint: trimmedHint, encryptionVersion: 1 };
        setSessionLockKey(target.id, encKey);
        keyMap.set(target.id, encKey);
        updatedMap.set(target.id, updated);
        newlyUnlocked.push(target.id);
        locked += 1;
      }
      if (locked > 0) {
        set((cur) => ({
          pages: cur.pages.map((p) => updatedMap.get(p.id) ?? p),
          unlockedIds: Array.from(new Set([...cur.unlockedIds, ...newlyUnlocked])),
        }));
        for (const updated of updatedMap.values()) {
          db.persistPut('pages', updated);
        }
        for (const [pageId, key] of keyMap.entries()) {
          const pageIds = new Set([pageId]);
          const { targetAssetIds, sharedAssetIds } = collectTargetAndSharedAssets(get().blocks, pageIds);
          const remap = await encryptAssetsForLock(targetAssetIds, pageId, key, sharedAssetIds);
          if (remap.size > 0) {
            set((cur) => ({
              blocks: cur.blocks.map((b) => (b.pageId === pageId ? rewriteBlockAssetIds(b, remap) : b)),
            }));
          }
        }
        for (const block of get().blocks) {
          const key = keyMap.get(block.pageId);
          if (key) {
            const encrypted = await encryptBlockAtRest(block, block.pageId, key);
            db.persistPut('blocks', encrypted);
          }
        }
      }
      if (locked > 0 && skipped > 0) {
        get().notify(`已为 ${locked} 篇笔记启用 AES-256-GCM 加密锁（${skipped} 篇已有锁已跳过）`);
      } else if (locked > 0) {
        get().notify(`已为 ${locked} 篇笔记启用 AES-256-GCM 加密锁`);
      } else if (skipped > 0) {
        get().notify('选中的笔记均已设置密码锁');
      }
      return { locked, skipped };
    },

    clearTargetLock(kind, id) {
      const key = getSessionLockKey(id);
      if (kind === 'section') {
        const target = get().sections.find((s) => s.id === id);
        if (!target) return;
        const updated: Section = { ...target };
        delete updated.lockHash;
        delete updated.lockSalt;
        delete updated.lockHint;
        delete updated.encryptionVersion;
        const pageIds = new Set(get().pages.filter((p) => p.sectionId === id && !p.lockHash).map((p) => p.id));
        const { targetAssetIds } = collectTargetAndSharedAssets(get().blocks, pageIds);
        clearSessionLockKey(id);
        set((state) => ({
          sections: state.sections.map((s) => (s.id === id ? updated : s)),
          unlockedIds: state.unlockedIds.filter((x) => x !== id),
          lockPromptTarget: null,
        }));
        db.persistPut('sections', updated);
        // Re-persist unlocked plaintext blocks & decrypt attachments so disk/cloud no longer stays encrypted after removing protection
        for (const block of get().blocks) {
          if (pageIds.has(block.pageId) && !isBlockEncrypted(block)) {
            db.persistPut('blocks', block);
          }
        }
        if (key && targetAssetIds.size > 0) {
          void decryptAssetsForUnlock(targetAssetIds, id, key).catch(() => {});
        }
        get().notify('已移除分节密码保护并解密内容与附件');
      } else {
        const target = get().pages.find((p) => p.id === id);
        if (!target) return;
        const updated: Page = { ...target };
        delete updated.lockHash;
        delete updated.lockSalt;
        delete updated.lockHint;
        delete updated.encryptionVersion;
        const { targetAssetIds } = collectTargetAndSharedAssets(get().blocks, new Set([id]));
        clearSessionLockKey(id);
        set((state) => ({
          pages: state.pages.map((p) => (p.id === id ? updated : p)),
          unlockedIds: state.unlockedIds.filter((x) => x !== id),
          lockPromptTarget: null,
        }));
        db.persistPut('pages', updated);
        for (const block of get().blocks) {
          if (block.pageId === id && !isBlockEncrypted(block)) {
            db.persistPut('blocks', block);
          }
        }
        if (key && targetAssetIds.size > 0) {
          void decryptAssetsForUnlock(targetAssetIds, id, key).catch(() => {});
        }
        get().notify('已移除页面密码保护并解密内容与附件');
      }
    },

    async unlockTarget(kind, id, password) {
      const target = kind === 'section'
        ? get().sections.find((s) => s.id === id)
        : get().pages.find((p) => p.id === id);
      if (!target?.lockHash || !target.lockSalt) return true;
      const ok = await verifyPassword(password, target.lockSalt, target.lockHash);
      if (!ok) return false;
      const encKey = await deriveEncryptionKey(password, target.lockSalt);
      setSessionLockKey(id, encKey);
      await get().ensureAllBlocksLoaded();
      const affectedPageIds = kind === 'section'
        ? new Set(get().pages.filter((p) => p.sectionId === id && !p.lockHash).map((p) => p.id))
        : new Set([id]);
      const decryptedMap = new Map<string, Block>();
      const legacyPlainBlocks: Block[] = [];
      for (const block of get().blocks) {
        if (!affectedPageIds.has(block.pageId)) continue;
        if (isBlockEncrypted(block) && block.encrypted?.lockTargetId === id) {
          try {
            decryptedMap.set(block.id, await decryptBlockFromRest(block, encKey));
          } catch {
            // Fail closed on tampered or mismatched ciphertext
          }
        } else if (!isBlockEncrypted(block)) {
          legacyPlainBlocks.push(block);
        }
      }
      set((state) => ({
        blocks: decryptedMap.size > 0
          ? state.blocks.map((b) => decryptedMap.get(b.id) ?? b)
          : state.blocks,
        unlockedIds: state.unlockedIds.includes(id) ? state.unlockedIds : [...state.unlockedIds, id],
      }));
      // Transparently upgrade legacy unencrypted attachments on locked notes to AES-256-GCM (.enc)
      const { targetAssetIds, sharedAssetIds } = collectTargetAndSharedAssets(get().blocks, affectedPageIds);
      const assetRemap = targetAssetIds.size > 0
        ? await encryptAssetsForLock(targetAssetIds, id, encKey, sharedAssetIds)
        : new Map<string, string>();
      if (assetRemap.size > 0) {
        set((state) => ({
          blocks: state.blocks.map((b) => (affectedPageIds.has(b.pageId) ? rewriteBlockAssetIds(b, assetRemap) : b)),
        }));
        for (const block of get().blocks) {
          if (affectedPageIds.has(block.pageId) && !isBlockEncrypted(block)) {
            const encrypted = await encryptBlockAtRest(block, id, encKey);
            db.persistPut('blocks', encrypted);
          }
        }
      }
      // Transparently upgrade legacy unencrypted locked notes (v0 -> v1 AES-256-GCM at rest)
      if (legacyPlainBlocks.length > 0 || !target.encryptionVersion) {
        if (kind === 'section') {
          const upgraded: Section = { ...(target as Section), encryptionVersion: 1 };
          set((state) => ({ sections: state.sections.map((s) => (s.id === id ? upgraded : s)) }));
          db.persistPut('sections', upgraded);
        } else {
          const upgraded: Page = { ...(target as Page), encryptionVersion: 1 };
          set((state) => ({ pages: state.pages.map((p) => (p.id === id ? upgraded : p)) }));
          db.persistPut('pages', upgraded);
        }
        for (const plainBlock of legacyPlainBlocks) {
          const finalBlock = assetRemap.size > 0 ? rewriteBlockAssetIds(plainBlock, assetRemap) : plainBlock;
          const encrypted = await encryptBlockAtRest(finalBlock, id, encKey);
          db.persistPut('blocks', encrypted);
        }
      }
      get().notify(kind === 'section' ? '分节已解锁' : '页面已解锁');
      return true;
    },

    lockTarget(id, options) {
      const key = getSessionLockKey(id);
      const stateSnap = get();
      const sectionById = new Map(stateSnap.sections.map((s) => [s.id, s]));
      const pageById = new Map(stateSnap.pages.map((p) => [p.id, p]));
      if (key) {
        const toScrub = stateSnap.blocks.filter((b) => {
          if (isBlockEncrypted(b)) return false;
          const page = pageById.get(b.pageId);
          const sec = page ? sectionById.get(page.sectionId) : undefined;
          return resolveLockTargetId(page, sec) === id;
        });
        if (toScrub.length > 0) {
          void Promise.all(toScrub.map((b) => encryptBlockAtRest(b, id, key))).then((encryptedList) => {
            const encMap = new Map(encryptedList.map((b) => [b.id, b]));
            set((s) => ({
              blocks: s.blocks.map((b) => encMap.get(b.id) ?? b),
            }));
            for (const enc of encryptedList) db.persistPut('blocks', enc);
          }).catch(() => {});
        }
      }
      clearSessionLockKey(id);
      clearAssetUrlCache();
      set((state) => {
        const unlockedIds = state.unlockedIds.filter((x) => x !== id);
        const curPage = state.pages.find((p) => p.id === state.currentPageId);
        const curSection = curPage ? state.sections.find((s) => s.id === curPage.sectionId) : undefined;
        const curLocked = isPageLocked(curPage, curSection, unlockedIds);
        const histPage = state.pages.find((p) => p.id === state.historyPageId);
        const histSection = histPage ? state.sections.find((s) => s.id === histPage.sectionId) : undefined;
        const histLocked = isPageLocked(histPage, histSection, unlockedIds);
        return {
          unlockedIds,
          ...(curLocked ? { selection: [], focusBlockId: null, findOpen: false } : {}),
          ...(histLocked ? { historyPageId: null, historyRevisions: [], selectedRevisionId: null } : {}),
        };
      });
      if (!options?.silent) get().notify('已立即锁定并清除内存密钥');
    },

    lockAllProtected(options) {
      const stateSnap = get();
      const sectionById = new Map(stateSnap.sections.map((s) => [s.id, s]));
      const pageById = new Map(stateSnap.pages.map((p) => [p.id, p]));
      const scrubJobs: Array<Promise<Block>> = [];
      for (const b of stateSnap.blocks) {
        if (isBlockEncrypted(b)) continue;
        const page = pageById.get(b.pageId);
        const sec = page ? sectionById.get(page.sectionId) : undefined;
        const targetId = resolveLockTargetId(page, sec);
        if (!targetId) continue;
        const key = getSessionLockKey(targetId);
        if (key) scrubJobs.push(encryptBlockAtRest(b, targetId, key));
      }
      if (scrubJobs.length > 0) {
        void Promise.all(scrubJobs).then((encryptedList) => {
          const encMap = new Map(encryptedList.map((b) => [b.id, b]));
          set((s) => ({
            blocks: s.blocks.map((b) => encMap.get(b.id) ?? b),
          }));
          for (const enc of encryptedList) db.persistPut('blocks', enc);
        }).catch(() => {});
      }
      clearAllSessionLockKeys();
      clearAssetUrlCache();
      set((state) => {
        const curPage = state.pages.find((p) => p.id === state.currentPageId);
        const curSection = curPage ? state.sections.find((s) => s.id === curPage.sectionId) : undefined;
        const curLocked = isPageLocked(curPage, curSection, []);
        const histPage = state.pages.find((p) => p.id === state.historyPageId);
        const histSection = histPage ? state.sections.find((s) => s.id === histPage.sectionId) : undefined;
        const histLocked = isPageLocked(histPage, histSection, []);
        return {
          unlockedIds: [],
          ...(curLocked ? { selection: [], focusBlockId: null, findOpen: false } : {}),
          ...(histLocked ? { historyPageId: null, historyRevisions: [], selectedRevisionId: null } : {}),
        };
      });
      if (!options?.silent) {
        get().notify('已锁定所有受密码保护的内容并清除内存密钥');
      }
    },

    toggleSettings(open) {
      set({ settingsOpen: open ?? !get().settingsOpen });
    },

    toggleTrash(open, focusId = null) {
      const next = open ?? !get().trashOpen;
      if (next) {
        set({
          trashOpen: true,
          trashFocusId: focusId,
          trashSidebarOpen: true,
          settingsOpen: false,
          galleryOpen: false,
          ...computeLeaveMindmapPatch(get()),
          mindmapOpen: false,
        });
      } else {
        set({
          trashOpen: false,
          trashFocusId: null,
        });
      }
    },

    toggleRail(open) {
      const patch = computeToggleRail(get(), open);
      if (Object.keys(patch).length > 0) set(patch);
    },

    toggleSectionPanel() {
      set({ sectionPanelOpen: !get().sectionPanelOpen });
    },

    togglePagePanel(open) {
      const patch = computeTogglePagePanel(get(), open);
      if (Object.keys(patch).length > 0) set(patch);
    },

    toggleTrashSidebar(open) {
      set({ trashSidebarOpen: open ?? !get().trashSidebarOpen });
    },

    toggleSidebarSmart(isSidebarLayout) {
      const patch = computeSmartSidebarToggle(get(), isSidebarLayout);
      if (Object.keys(patch).length > 0) set(patch);
    },

    ensureNarrowDrawerPanels(isSidebarLayout) {
      const patch = computeEnsureNarrowDrawerOpen(get(), isSidebarLayout);
      if (Object.keys(patch).length > 0) set(patch);
    },

    markConflict(pageIds) {
      if (get().conflict) return;
      const current = get().currentPageId;
      // A write to another page is not a conflict for the page being edited.
      if (pageIds && pageIds.length > 0 && (!current || !pageIds.includes(current))) return;
      set({ conflict: true });
    },

    dismissConflict() {
      set({ conflict: false });
    },

    setImporting(active) {
      set({ importing: active });
    },

    commitImportBatch(batch) {
      if (get().demoMode) return;
      const addSections = batch.sections ?? [];
      const addPages = batch.pages ?? [];
      const addBlocks = batch.blocks ?? [];
      const updatedPages = batch.updatedPages ?? [];
      if (addSections.length === 0 && addPages.length === 0 && addBlocks.length === 0 && updatedPages.length === 0) {
        return;
      }
      const patchMap = updatedPages.length > 0
        ? new Map(updatedPages.map((u) => [u.id, u.patch]))
        : null;
      const persistedUpdatedPages: Page[] = [];
      set((state) => {
        let nextPages = state.pages;
        if (patchMap) {
          nextPages = nextPages.map((p) => {
            const patch = patchMap.get(p.id);
            if (!patch) return p;
            const merged = { ...p, ...patch };
            persistedUpdatedPages.push(merged);
            return merged;
          });
        }
        if (addPages.length > 0) {
          nextPages = nextPages === state.pages ? [...state.pages, ...addPages] : [...nextPages, ...addPages];
        }
        return {
          ...(addSections.length > 0 ? { sections: [...state.sections, ...addSections] } : {}),
          ...(nextPages !== state.pages ? { pages: nextPages } : {}),
          ...(addBlocks.length > 0 ? { blocks: [...state.blocks, ...addBlocks] } : {}),
        };
      });
      for (const sec of addSections) db.persistPut('sections', sec);
      for (const pg of addPages) db.persistPut('pages', pg);
      for (const pg of persistedUpdatedPages) db.persistPut('pages', pg);
      for (const blk of addBlocks) db.persistPut('blocks', blk);
    },
  };
}
