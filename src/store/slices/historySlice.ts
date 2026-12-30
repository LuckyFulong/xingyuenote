import * as db from '../../db';
import { cloneBlock, cloneBlocks, MERGE_WINDOW_MS, trimHistoryStack, type HistoryEntry } from '../../history';
import type { StructureTrashItem, TrashItem } from '../../types';
import { storeRuntime } from '../runtime';
import type { EditorState, StoreGet, StoreSet } from '../types';
import { restoreStructureItem } from './notebookSlice';

type HistorySliceKeys =
  | 'pushSnapshot'
  | 'undo'
  | 'redo'
  | 'clearUndoHistory'
  | 'restoreTrash'
  | 'purgeTrash'
  | 'restoreTrashMany'
  | 'purgeTrashMany'
  | 'emptyTrash';

export function createHistorySlice(set: StoreSet, get: StoreGet): Pick<EditorState, HistorySliceKeys> {
  return {
    pushSnapshot(label, scopeKey) {
      const { blocks, currentPageId, undoStack } = get();
      if (!currentPageId) return;

      const now = Date.now();
      const scope = scopeKey ?? currentPageId;
      if (
        label === 'typing'
        && storeRuntime.lastSnapshotLabel === 'typing'
        && storeRuntime.lastSnapshotScope === scope
        && now - storeRuntime.lastSnapshotAt < MERGE_WINDOW_MS
      ) {
        storeRuntime.lastSnapshotAt = now;
        return;
      }
      storeRuntime.lastSnapshotAt = now;
      storeRuntime.lastSnapshotLabel = label;
      storeRuntime.lastSnapshotScope = scope;

      const pageBlocks = blocks.filter((b) => b.pageId === currentPageId);
      const page = get().pages.find((candidate) => candidate.id === currentPageId);
      const entry: HistoryEntry = {
        pageId: currentPageId,
        blocks: cloneBlocks(pageBlocks),
        label,
        page: page ? structuredClone(page) : undefined,
      };
      set({ undoStack: trimHistoryStack([...undoStack, entry]), redoStack: [] });
    },

    undo() {
      const { undoStack, redoStack, blocks, currentPageId, pages, trash } = get();
      const entry = undoStack[undoStack.length - 1];
      if (!entry || !currentPageId || entry.pageId !== currentPageId) {
        if (undoStack.length) set({ undoStack: [], redoStack: [] });
        return;
      }

      const currentBlocks = blocks.filter((b) => b.pageId === entry.pageId);
      const currentPage = pages.find((page) => page.id === entry.pageId);
      const removedTrash = entry.trashAdded?.length
        ? trash.filter((item) => entry.trashAdded!.includes(item.id))
        : [];
      const linkedRestoreIds = new Set((entry.linkedBlocks ?? []).map((b) => b.id));
      const currentLinked = linkedRestoreIds.size > 0
        ? cloneBlocks(blocks.filter((b) => linkedRestoreIds.has(b.id)))
        : undefined;
      const redoEntry: HistoryEntry = {
        pageId: entry.pageId,
        blocks: cloneBlocks(currentBlocks),
        label: entry.label,
        page: currentPage ? structuredClone(currentPage) : undefined,
        ...(currentLinked?.length ? { linkedBlocks: currentLinked } : {}),
        trashRemoved: removedTrash.length ? removedTrash.map((item) => structuredClone(item)) : undefined,
      };
      const restored = cloneBlocks(entry.blocks);
      const restoredLinkedMap = new Map((entry.linkedBlocks ?? []).map((b) => [b.id, cloneBlock(b)]));
      const nextPages = entry.page
        ? pages.map((page) => (page.id === entry.pageId ? structuredClone(entry.page!) : page))
        : pages;
      const nextTrash = removedTrash.length
        ? trash.filter((item) => !entry.trashAdded!.includes(item.id))
        : trash;

      const nextAllBlocks = [
        ...blocks
          .filter((b) => b.pageId !== entry.pageId)
          .map((b) => restoredLinkedMap.get(b.id) ?? b),
        ...restored,
      ];
      set({
        undoStack: undoStack.slice(0, -1),
        redoStack: trimHistoryStack([...redoStack, redoEntry]),
        blocks: nextAllBlocks,
        pages: nextPages,
        trash: nextTrash,
        focusBlockId: null,
      });
      storeRuntime.lastSnapshotLabel = '';
      db.replacePageBlocks(currentBlocks, restored);
      for (const lb of restoredLinkedMap.values()) db.persistPut('blocks', lb);
      if (entry.page) db.persistPut('pages', entry.page);
      if (removedTrash.length) void db.removeTrash(removedTrash.map((item) => item.id));
    },

    redo() {
      const { undoStack, redoStack, blocks, currentPageId, pages, trash } = get();
      const entry = redoStack[redoStack.length - 1];
      if (!entry || !currentPageId || entry.pageId !== currentPageId) {
        if (redoStack.length) set({ redoStack: [] });
        return;
      }

      const currentBlocks = blocks.filter((b) => b.pageId === entry.pageId);
      const currentPage = pages.find((page) => page.id === entry.pageId);
      const restoredTrash = entry.trashRemoved ?? [];
      const linkedRestoreIds = new Set((entry.linkedBlocks ?? []).map((b) => b.id));
      const currentLinked = linkedRestoreIds.size > 0
        ? cloneBlocks(blocks.filter((b) => linkedRestoreIds.has(b.id)))
        : undefined;
      const undoEntry: HistoryEntry = {
        pageId: entry.pageId,
        blocks: cloneBlocks(currentBlocks),
        label: entry.label,
        page: currentPage ? structuredClone(currentPage) : undefined,
        ...(currentLinked?.length ? { linkedBlocks: currentLinked } : {}),
        trashAdded: restoredTrash.length ? restoredTrash.map((item) => item.id) : undefined,
      };
      const restored = cloneBlocks(entry.blocks);
      const restoredLinkedMap = new Map((entry.linkedBlocks ?? []).map((b) => [b.id, cloneBlock(b)]));
      const nextPages = entry.page
        ? pages.map((page) => (page.id === entry.pageId ? structuredClone(entry.page!) : page))
        : pages;
      const nextTrash = restoredTrash.length
        ? [
          ...restoredTrash.map((item) => structuredClone(item)),
          ...trash.filter((item) => !restoredTrash.some((restoredItem) => restoredItem.id === item.id)),
        ]
        : trash;

      const nextAllBlocks = [
        ...blocks
          .filter((b) => b.pageId !== entry.pageId)
          .map((b) => restoredLinkedMap.get(b.id) ?? b),
        ...restored,
      ];
      set({
        redoStack: redoStack.slice(0, -1),
        undoStack: trimHistoryStack([...undoStack, undoEntry]),
        blocks: nextAllBlocks,
        pages: nextPages,
        trash: nextTrash,
        focusBlockId: null,
      });
      storeRuntime.lastSnapshotLabel = '';
      db.replacePageBlocks(currentBlocks, restored);
      for (const lb of restoredLinkedMap.values()) db.persistPut('blocks', lb);
      if (entry.page) db.persistPut('pages', entry.page);
      restoredTrash.forEach((item) => db.persistPut('trash', item));
    },

    clearUndoHistory() {
      storeRuntime.lastSnapshotLabel = '';
      storeRuntime.lastSnapshotScope = '';
      set({ undoStack: [], redoStack: [] });
    },

    async restoreTrash(id) {
      const item = get().trash.find((t) => t.id === id);
      if (!item) return;
      if ('title' in item) { await restoreStructureItem(item, set, get); return; }
      if (get().replacing) return;
      set({ replacing: true });
      try {
        await db.flush();
        const page = get().pages.find((p) => p.id === item.pageId);
        if (!page) throw new Error('原页面不存在，请先恢复原页面');
        await db.restoreBlock(item);
        set({ blocks: [...get().blocks, cloneBlock(item.block)], trash: get().trash.filter((t) => t.id !== id) });
        get().selectPage(page.id);
        get().notify('已恢复内容块');
      } catch (error) {
        get().notify(`恢复失败：${(error as Error).message}`);
      } finally {
        set({ replacing: false });
      }
    },

    async purgeTrash(id) {
      if (get().replacing) return;
      set({ replacing: true });
      try {
        await db.flush();
        const items = get().trash.filter((item) => item.id === id);
        const deadPageIds = items.flatMap((item) => ('pages' in item ? item.pages.map((p) => p.id) : []));
        await db.removeTrash([id], { knownDeadPageIds: deadPageIds });
        set({ trash: get().trash.filter((t) => t.id !== id) });
        void db.cleanupOrphanAssets().catch(() => {});
      } catch (error) {
        get().notify(`删除失败：${(error as Error).message}`);
      } finally {
        set({ replacing: false });
      }
    },

    async emptyTrash() {
      if (get().replacing) return;
      set({ replacing: true });
      try {
        await db.flush();
        const items = get().trash;
        const ids = items.map((item) => item.id);
        const deadPageIds = items.flatMap((item) => ('pages' in item ? item.pages.map((p) => p.id) : []));
        await db.removeTrash(ids, { clearAll: true, knownDeadPageIds: deadPageIds });
        set({ trash: [] });
        void db.cleanupOrphanAssets().catch(() => {});
        get().notify('已清空最近删除');
      } catch (error) {
        get().notify(`清空失败：${(error as Error).message}`);
      } finally {
        set({ replacing: false });
      }
    },

    async restoreTrashMany(ids) {
      const trash = get().trash;
      const selectedItems = ids
        .map((id) => trash.find((item) => item.id === id))
        .filter((item): item is TrashItem => Boolean(item));
      if (selectedItems.length === 0) return;

      const kindRank = (item: TrashItem) => {
        if (!('title' in item)) return 3;
        if (item.kind === 'notebook') return 0;
        if (item.kind === 'section') return 1;
        return 2;
      };

      const pageItems = selectedItems.filter((item): item is StructureTrashItem => 'title' in item && item.kind === 'page');
      const pageItemByPageId = new Map<string, string>();
      for (const item of pageItems) {
        for (const p of item.pages) pageItemByPageId.set(p.id, item.id);
      }
      const pageOrder = new Map<string, number>();
      const depthOfPageItem = (item: StructureTrashItem, seen = new Set<string>()): number => {
        if (pageOrder.has(item.id)) return pageOrder.get(item.id)!;
        if (seen.has(item.id)) return 0;
        seen.add(item.id);
        const root = item.pages.find((p) => p.id === item.rootId);
        const parentTrashId = root?.parentId ? pageItemByPageId.get(root.parentId) : undefined;
        const parentItem = parentTrashId ? pageItems.find((p) => p.id === parentTrashId) : undefined;
        const depth = parentItem ? 1 + depthOfPageItem(parentItem, seen) : 0;
        pageOrder.set(item.id, depth);
        return depth;
      };
      for (const item of pageItems) depthOfPageItem(item);

      const ordered = [...selectedItems].sort((a, b) => {
        const rankDiff = kindRank(a) - kindRank(b);
        if (rankDiff !== 0) return rankDiff;
        if ('title' in a && a.kind === 'page' && 'title' in b && b.kind === 'page') {
          return (pageOrder.get(a.id) ?? 0) - (pageOrder.get(b.id) ?? 0);
        }
        return 0;
      });

      let succeeded = 0;
      let failed = 0;
      for (const item of ordered) {
        if ('title' in item) {
          const ok = await restoreStructureItem(item, set, get);
          if (ok) succeeded += 1;
          else failed += 1;
        } else {
          const beforeCount = get().trash.length;
          await get().restoreTrash(item.id);
          if (get().trash.length < beforeCount) succeeded += 1;
          else failed += 1;
        }
      }
      if (ordered.length > 1) {
        get().notify(failed === 0 ? `已恢复 ${succeeded} 项` : `已恢复 ${succeeded} 项，${failed} 项未能恢复`);
      }
    },

    async purgeTrashMany(ids) {
      if (get().replacing || ids.length === 0) return;
      set({ replacing: true });
      try {
        await db.flush();
        const setIds = new Set(ids);
        const items = get().trash.filter((item) => setIds.has(item.id));
        const deadPageIds = items.flatMap((item) => ('pages' in item ? item.pages.map((p) => p.id) : []));
        await db.removeTrash([...setIds], {
          clearAll: items.length === get().trash.length,
          knownDeadPageIds: deadPageIds,
        });
        set({ trash: get().trash.filter((item) => !setIds.has(item.id)) });
        void db.cleanupOrphanAssets().catch(() => {});
        get().notify(`已彻底删除 ${items.length} 项`);
      } catch (error) {
        get().notify(`删除失败：${(error as Error).message}`);
      } finally {
        set({ replacing: false });
      }
    },
  };
}
