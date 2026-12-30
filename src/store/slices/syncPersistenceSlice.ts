import { clearAssetUrlCache, clearPersistentPreviewCache } from '../../assets';
import { prepareBackup } from '../../backup';
import * as db from '../../db';
import { setVaultSpillProgressHook } from '../../sqliteBridge';
import { replaceCustomTemplates } from '../../pageTemplates';
import { buildSeed } from '../../seed';
import { exportFullBackupJSON, exportSnapshotJSON } from '../../snapshotExports';
import { tableBlockToDocument } from '../../tableDocument';
import type { Block } from '../../types';
import { applyAccent, applyChromeStyle, applyTheme, LAST_PAGE_ID_KEY, resolveTheme } from '../helpers';
import { syncNativeSystemBars } from '../../platform';
import { clearPendingPageTouchTimer, flushPendingPageTouch, storeRuntime } from '../runtime';
import type { EditorState, StoreGet, StoreSet } from '../types';

type SyncPersistenceSliceKeys =
  | 'ensureAllBlocksLoaded'
  | 'init'
  | 'enterDemoMode'
  | 'exportJSON'
  | 'exportFullJSON'
  | 'importJSON'
  | 'applySyncMerge'
  | 'resetToSeed'
  | 'wipeAllLocalNotes'
  | 'restoreArchive';

export function createSyncPersistenceSlice(
  set: StoreSet,
  get: StoreGet,
): Pick<EditorState, SyncPersistenceSliceKeys> {
  return {
    ensureAllBlocksLoaded() {
      return storeRuntime.hydrateBlocksPromise ?? Promise.resolve();
    },

    init(afterReplace = false) {
      db.setBeforeFlushHandler(() => flushPendingPageTouch(get, set));
      if (get().replacing && !afterReplace) return Promise.resolve();
      if (storeRuntime.initPromise) return storeRuntime.initPromise;
      if (afterReplace) clearAssetUrlCache();
      storeRuntime.initEpoch += 1;
      const myEpoch = storeRuntime.initEpoch;
      storeRuntime.touchedBlockIdsDuringBoot = new Set<string>();
      storeRuntime.deletedBlockIdsDuringBoot = new Set<string>();
      storeRuntime.hydrateBlocksPromise = null;
      const work = (async () => {
        const resolvedTheme = applyTheme(get().theme);
        const accent = applyAccent(get().accent);
        const chromeStyle = applyChromeStyle(get().chromeStyle);
        set({ resolvedTheme, accent, chromeStyle });
        if (typeof window !== 'undefined' && window.matchMedia && !storeRuntime.mediaListenerAttached) {
          storeRuntime.mediaListenerAttached = true;
          const media = window.matchMedia('(prefers-color-scheme: dark)');
          const onSystemThemeChange = () => {
            if (get().theme !== 'system') return;
            const resolved = resolveTheme('system');
            document.documentElement.dataset.theme = resolved;
            syncNativeSystemBars(resolved === 'dark');
            set({ resolvedTheme: resolved });
          };
          media.addEventListener?.('change', onSystemThemeChange);
        }
        try {
          void db.requestPersistentStorage();

          const meta = await db.loadInitialMetadata();
          const rawTrash = meta.trashCount > 0 ? await db.loadTrash() : [];
          const trash = rawTrash.filter((item) => 'title' in item);
          let snapshot: db.Snapshot;
          let alreadyHydrated = false;
          if (meta.notebooks.length === 0 && db.getGeneration() === 0 && rawTrash.length === 0) {
            snapshot = buildSeed();
            await db.replaceAll(snapshot);
            alreadyHydrated = true;
          } else {
            snapshot = {
              notebooks: meta.notebooks,
              sections: meta.sections,
              pages: meta.pages,
              blocks: [],
            };
          }

          const notebook = snapshot.notebooks.slice().sort((a, b) => a.order - b.order)[0];
          const section = snapshot.sections
            .filter((s) => s.notebookId === notebook?.id)
            .sort((a, b) => a.order - b.order)[0];
          const page = snapshot.pages
            .filter((p) => p.sectionId === section?.id)
            .sort((a, b) => a.order - b.order)[0];

          let storedLastPage: string | null = null;
          try { storedLastPage = localStorage.getItem(LAST_PAGE_ID_KEY); } catch { /* noop */ }
          const rememberedPageId = storedLastPage ?? get().lastPageBySection[section?.id ?? ''] ?? null;
          const rememberedPage = snapshot.pages.find((candidate) => candidate.id === rememberedPageId);
          const rememberedSectionId = rememberedPage?.sectionId;
          const initialPage = rememberedPage
            ?? snapshot.pages
              .filter((candidate) => candidate.sectionId === section?.id)
              .sort((a, b) => a.order - b.order)[0];
          const initialSection = snapshot.sections.find((candidate) => candidate.id === (rememberedSectionId ?? section?.id));
          const initialPageId = initialPage?.id ?? page?.id ?? null;

          if (!alreadyHydrated && initialPageId) {
            snapshot.blocks = await db.loadBlocksForPage(initialPageId);
          }

          set({
            ready: true,
            bootError: null,
            notebooks: snapshot.notebooks,
            sections: snapshot.sections,
            pages: snapshot.pages,
            blocks: snapshot.blocks.map(tableBlockToDocument),
            blocksHydrated: alreadyHydrated,
            trash,
            undoStack: [],
            redoStack: [],
            selection: [],
            dragOrigins: null,
            focusBlockId: null,
            currentNotebookId: initialSection?.notebookId ?? notebook?.id ?? null,
            currentSectionId: initialSection?.id ?? section?.id ?? null,
            currentPageId: initialPageId,
            resolvedTheme,
          });

          if (!alreadyHydrated) {
            const bgHydrate = (async () => {
              try {
                const allBlocks = await db.loadAllBlocks();
                if (storeRuntime.initEpoch !== myEpoch) return;
                const current = get().blocks;
                const currentById = new Map(current.map((b) => [b.id, b]));
                const merged: Block[] = [];
                const seen = new Set<string>();
                for (const b of allBlocks) {
                  if (storeRuntime.deletedBlockIdsDuringBoot.has(b.id)) continue;
                  seen.add(b.id);
                  if (storeRuntime.touchedBlockIdsDuringBoot.has(b.id) && currentById.has(b.id)) {
                    merged.push(currentById.get(b.id)!);
                  } else if (currentById.has(b.id)) {
                    merged.push(currentById.get(b.id)!);
                  } else {
                    merged.push(tableBlockToDocument(b));
                  }
                }
                for (const b of current) {
                  if (!seen.has(b.id) && !storeRuntime.deletedBlockIdsDuringBoot.has(b.id)) merged.push(b);
                }
                set({ blocks: merged, blocksHydrated: true });
              } catch {
                if (storeRuntime.initEpoch === myEpoch) set({ blocksHydrated: true });
              }
            })();
            storeRuntime.hydrateBlocksPromise = bgHydrate;
          }
        } catch (error) {
          console.error('[mynote] init failed', error);
          set({ ready: true, blocksHydrated: true, bootError: (error as Error)?.message ?? String(error) });
        }
      })();
      storeRuntime.initPromise = work;
      void work.finally(() => {
        if (storeRuntime.initPromise === work) storeRuntime.initPromise = null;
      });
      return work;
    },

    enterDemoMode() {
      const snapshot = buildSeed();
      const notebook = snapshot.notebooks.slice().sort((a, b) => a.order - b.order)[0];
      const section = snapshot.sections
        .filter((candidate) => candidate.notebookId === notebook?.id)
        .sort((a, b) => a.order - b.order)[0];
      const page = snapshot.pages
        .filter((candidate) => candidate.sectionId === section?.id)
        .sort((a, b) => a.order - b.order)[0];
      set({
        ready: true,
        bootError: null,
        demoMode: true,
        notebooks: snapshot.notebooks,
        sections: snapshot.sections,
        pages: snapshot.pages,
        blocks: snapshot.blocks.map(tableBlockToDocument),
        trash: [],
        currentNotebookId: notebook?.id ?? null,
        currentSectionId: section?.id ?? null,
        currentPageId: page?.id ?? null,
        undoStack: [],
        redoStack: [],
      });
    },

    async exportJSON() {
      await get().ensureAllBlocksLoaded();
      const { notebooks, sections, pages, blocks } = get();
      return exportSnapshotJSON({ notebooks, sections, pages, blocks });
    },

    async exportFullJSON() {
      await get().ensureAllBlocksLoaded();
      const { notebooks, sections, pages, blocks } = get();
      return exportFullBackupJSON({ notebooks, sections, pages, blocks });
    },

    async importJSON(raw, prepared, onProgress) {
      if (get().replacing) return;
      set({ replacing: true });
      try {
        if (storeRuntime.initPromise) await storeRuntime.initPromise;
        await get().ensureAllBlocksLoaded();
        if (get().bootError) throw new Error(get().bootError!);
        const decoded = prepared ?? await prepareBackup(raw, await db.listAssets(), onProgress);
        const { snapshot, assets, trash, pageRevisions, customTemplates, archives, currentHistoryEpoch } = decoded;
        flushPendingPageTouch(get, set);
        await db.flush();
        const expected = db.getGeneration();
        onProgress?.({ phase: 'saving', label: `正在写入本地数据库与 ${assets.length} 项附件…`, current: 0, total: assets.length, percent: 58 });
        setVaultSpillProgressHook((done, total) => {
          onProgress?.({
            phase: 'saving',
            label: `正在写入本地附件 (${done}/${total})…`,
            current: done,
            total,
            percent: 58 + Math.round((done / Math.max(1, total)) * 34),
          });
        });
        try {
          clearAssetUrlCache();
          await clearPersistentPreviewCache();
          await db.replaceBackupAtGeneration(snapshot, assets, expected, {
            trash,
            pageRevisions,
            archives,
            currentHistoryEpoch,
            customTemplates,
          });
        } finally {
          setVaultSpillProgressHook(null);
        }
        if (customTemplates) replaceCustomTemplates(customTemplates);
        onProgress?.({ phase: 'reloading', label: '正在重新加载笔记本…', percent: 95 });
        await get().init(true);
        await get().ensureAllBlocksLoaded();
        if (get().bootError) throw new Error(`导入已保存，但重新加载失败：${get().bootError}`);
        onProgress?.({ phase: 'reloading', label: '导入完成', percent: 100 });
        get().notify('导入完成');
      } finally {
        setVaultSpillProgressHook(null);
        set({ replacing: false });
      }
    },

    async applySyncMerge(snapshot, newAssets, expectedGeneration, customTemplates) {
      if (get().replacing) throw new Error('正在处理其他操作');
      set({ replacing: true });
      try {
        if (storeRuntime.initPromise) await storeRuntime.initPromise;
        await get().ensureAllBlocksLoaded();
        if (get().bootError) throw new Error(get().bootError!);
        flushPendingPageTouch(get, set);
        await db.flush();
        if (db.getGeneration() !== expectedGeneration) {
          throw new db.GenerationConflictError();
        }
        await db.applyIncrementalSyncAtGeneration(snapshot, newAssets, expectedGeneration, customTemplates);
        if (customTemplates) replaceCustomTemplates(customTemplates);
        const state = get();
        const nextPageExists = snapshot.pages.some((p) => p.id === state.currentPageId);
        const nextSectionExists = snapshot.sections.some((s) => s.id === state.currentSectionId);
        const nextNotebookExists = snapshot.notebooks.some((n) => n.id === state.currentNotebookId);
        const fallbackNotebook = snapshot.notebooks[0]?.id ?? null;
        const fallbackSection = snapshot.sections.find((s) => s.notebookId === (nextNotebookExists ? state.currentNotebookId : fallbackNotebook))?.id ?? snapshot.sections[0]?.id ?? null;
        const fallbackPage = snapshot.pages.find((p) => p.sectionId === (nextSectionExists ? state.currentSectionId : fallbackSection))?.id ?? snapshot.pages[0]?.id ?? null;
        const curPageId = nextPageExists ? state.currentPageId : fallbackPage;
        const prevCurPage = state.pages.find((p) => p.id === curPageId);
        const nextCurPage = snapshot.pages.find((p) => p.id === curPageId);
        const curPageChanged = !nextPageExists || prevCurPage?.updatedAt !== nextCurPage?.updatedAt;
        set({
          notebooks: snapshot.notebooks,
          sections: snapshot.sections,
          pages: snapshot.pages,
          blocks: snapshot.blocks.map(tableBlockToDocument),
          blocksHydrated: true,
          currentNotebookId: nextNotebookExists ? state.currentNotebookId : fallbackNotebook,
          currentSectionId: nextSectionExists ? state.currentSectionId : fallbackSection,
          currentPageId: curPageId,
          ...(curPageChanged ? { undoStack: [], redoStack: [], selection: [], focusBlockId: null } : {}),
        });
      } finally {
        set({ replacing: false });
      }
    },

    async resetToSeed() {
      if (get().replacing) return;
      set({ replacing: true });
      try {
        if (storeRuntime.initPromise) await storeRuntime.initPromise;
        if (get().bootError) throw new Error(get().bootError!);
        const snapshot = buildSeed();
        clearPendingPageTouchTimer();
        await db.flush();
        const expected = db.getGeneration();
        await db.replaceAllAtGeneration(snapshot, expected);
        await get().init(true);
        if (get().bootError) throw new Error(`重置已保存，但重新加载失败：${get().bootError}`);
        get().notify('已重置为空白笔记本');
      } finally {
        set({ replacing: false });
      }
    },

    async wipeAllLocalNotes() {
      if (get().replacing) return;
      set({ replacing: true });
      try {
        if (storeRuntime.initPromise) await storeRuntime.initPromise;
        // Reuse deterministic seed IDs (`我的笔记本` -> `快速笔记` -> `未命名页面`)
        // so quick notes land in the default section and subsequent cloud sync converges
        // cleanly without creating duplicate notebooks or orphan blank pages.
        const freshSnapshot = buildSeed();
        clearPendingPageTouchTimer();
        await db.wipeAllLocalData(freshSnapshot);
        set({ conflict: false });
        await get().init(true);
        get().notify('已清空全部本地笔记与附件，已重置为空白笔记本');
      } finally {
        set({ replacing: false });
      }
    },

    async restoreArchive(id) {
      if (get().replacing) throw new Error('正在处理其他操作');
      set({ replacing: true });
      try {
        if (storeRuntime.initPromise) await storeRuntime.initPromise;
        if (get().bootError) throw new Error(get().bootError!);
        clearPendingPageTouchTimer();
        await db.flush();
        await db.restoreArchive(id);
        await get().init(true);
        if (get().bootError) throw new Error(`归档已恢复，但重新加载失败：${get().bootError}`);
        get().notify('已恢复归档及其页面历史');
      } finally {
        set({ replacing: false });
      }
    },
  };
}
