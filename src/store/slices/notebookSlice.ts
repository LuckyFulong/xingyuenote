import * as db from '../../db';
import { cloneBlock } from '../../history';
import { renameInternalLinks } from '../../links';
import { getAllPageTemplates, insertTemplateIntoPage } from '../../pageTemplates';
import { isPageLocked, isSectionLocked } from '../../security';
import { tableBlockToDocument } from '../../tableDocument';
import { SECTION_COLORS, type Block, type Notebook, type Page, type Section, type StructureTrashItem } from '../../types';
import { nextOrder, uid } from '../../utils';
import {
  FAVORITE_KEY,
  LAST_PAGE_ID_KEY,
  LAST_PAGE_KEY,
  RECENT_KEY,
  writeStringList,
  writeStringMap,
} from '../helpers';
import { clearPendingPageTouchTimer } from '../runtime';
import type { EditorState, StoreGet, StoreSet } from '../types';

export async function deleteStructure(
  kind: StructureTrashItem['kind'],
  id: string,
  set: StoreSet,
  get: StoreGet,
) {
  const state = get();
  if (state.replacing) return;
  set({ replacing: true });
  try {
    clearPendingPageTouchTimer();
    await db.flush();
    const s = get();
    const notebook = kind === 'notebook' ? s.notebooks.find((n) => n.id === id) : undefined;
    const section = kind === 'section' ? s.sections.find((x) => x.id === id) : undefined;
    const page = kind === 'page' ? s.pages.find((x) => x.id === id) : undefined;
    if (!notebook && !section && !page) return;
    const sections = notebook ? s.sections.filter((x) => x.notebookId === id) : section ? [section] : [];
    const sectionIds = new Set(sections.map((x) => x.id));
    const pageIds = new Set(page ? [page.id] : s.pages.filter((x) => sectionIds.has(x.sectionId)).map((x) => x.id));
    if (page) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const p of s.pages) {
          if (p.parentId && pageIds.has(p.parentId) && !pageIds.has(p.id)) {
            pageIds.add(p.id);
            changed = true;
          }
        }
      }
    }
    const sectionById = new Map(s.sections.map((sec) => [sec.id, sec]));
    const hasLockedSection = sections.some((sec) => isSectionLocked(sec, s.unlockedIds));
    const hasLockedPage = s.pages.some((p) => pageIds.has(p.id) && isPageLocked(p, sectionById.get(p.sectionId), s.unlockedIds));
    if (hasLockedSection || hasLockedPage) {
      s.notify('请先解锁受密码保护的内容后再删除');
      return;
    }
    const item: StructureTrashItem = {
      kind,
      id: uid('tr'),
      rootId: id,
      title: notebook?.name ?? section?.name ?? page!.title,
      deletedAt: Date.now(),
      notebooks: notebook ? [notebook] : [],
      sections,
      pages: s.pages.filter((x) => pageIds.has(x.id)),
      blocks: s.blocks.filter((x) => pageIds.has(x.pageId)),
    };
    await db.trashStructure(item);
    const remainingNotebooks = s.notebooks.filter((x) => x.id !== notebook?.id);
    set({
      notebooks: remainingNotebooks,
      sections: s.sections.filter((x) => !sectionIds.has(x.id)),
      pages: s.pages.filter((x) => !pageIds.has(x.id)),
      blocks: s.blocks.filter((x) => !pageIds.has(x.pageId)),
      trash: [item, ...s.trash],
      undoStack: [],
      redoStack: [],
      selection: [],
    });
    const next = get();
    if (!next.notebooks.some((n) => n.id === next.currentNotebookId)) {
      if (remainingNotebooks[0]) next.selectNotebook(remainingNotebooks[0].id);
      else set({ currentNotebookId: null, currentSectionId: null, currentPageId: null });
    } else if (!next.sections.some((x) => x.id === next.currentSectionId)) {
      const first = next.sections.find((x) => x.notebookId === next.currentNotebookId);
      if (first) next.selectSection(first.id);
      else set({ currentSectionId: null, currentPageId: null });
    } else if (!next.pages.some((x) => x.id === next.currentPageId)) {
      set({ currentPageId: next.pages.find((x) => x.sectionId === next.currentSectionId)?.id ?? null });
    }
    get().notify('已移至最近删除');
  } catch (error) {
    get().notify(`删除失败：${(error as Error).message}`);
  } finally {
    set({ replacing: false });
  }
}

export async function restoreStructureItem(
  item: StructureTrashItem,
  set: StoreSet,
  get: StoreGet,
): Promise<boolean> {
  if (get().replacing) return false;
  set({ replacing: true });
  try {
    await db.flush();
    const s = get();
    if (item.kind === 'section' && !s.notebooks.some((n) => n.id === item.sections[0]?.notebookId)) {
      throw new Error('原笔记本不存在，请先恢复原笔记本');
    }
    let pagesToRestore = item.pages;
    if (item.kind === 'page') {
      const root = item.pages.find((p) => p.id === item.rootId);
      if (!root) throw new Error('原页面不存在');
      let targetSectionId = root.sectionId;
      if (root.parentId && !item.pages.some((x) => x.id === root.parentId)) {
        const liveParent = s.pages.find((x) => x.id === root.parentId);
        if (!liveParent) throw new Error('原父页面不存在，请先恢复父页面');
        targetSectionId = liveParent.sectionId;
      }
      if (!s.sections.some((x) => x.id === targetSectionId)) throw new Error('原分节不存在，请先恢复原分节');
      if (targetSectionId !== root.sectionId) {
        pagesToRestore = item.pages.map((p) => ({ ...p, sectionId: targetSectionId }));
      }
    }
    await db.restoreStructure(item);
    set({
      notebooks: [...s.notebooks, ...item.notebooks],
      sections: [...s.sections, ...item.sections],
      pages: [...s.pages, ...pagesToRestore],
      blocks: [...s.blocks, ...item.blocks.map(tableBlockToDocument)],
      trash: s.trash.filter((x) => x.id !== item.id),
    });
    if (item.kind === 'notebook') get().selectNotebook(item.rootId);
    else if (item.kind === 'section') get().selectSection(item.rootId);
    else get().selectPage(item.rootId);
    get().notify('已恢复');
    return true;
  } catch (error) {
    get().notify(`恢复失败：${(error as Error).message}`);
    return false;
  } finally {
    set({ replacing: false });
  }
}

type NotebookSliceKeys =
  | 'selectNotebook'
  | 'selectSection'
  | 'selectPage'
  | 'navigateBack'
  | 'navigateForward'
  | 'openDailyNote'
  | 'openQuickNote'
  | 'requestMobileOpenPage'
  | 'toggleFavorite'
  | 'setPagesFavorite'
  | 'togglePagePin'
  | 'setPagesPinned'
  | 'updatePageTags'
  | 'openInlineHistory'
  | 'selectHistoryRevision'
  | 'closeHistoryPage'
  | 'createNotebook'
  | 'createSection'
  | 'createPage'
  | 'createSubPage'
  | 'setPageCollapsed'
  | 'movePage'
  | 'movePages'
  | 'renameNotebook'
  | 'renameSection'
  | 'moveSectionToNotebook'
  | 'reorderSection'
  | 'reorderSections'
  | 'applySectionPageStructure'
  | 'setSectionColor'
  | 'setSectionDefaultTemplate'
  | 'renamePage'
  | 'setPageDate'
  | 'deleteNotebook'
  | 'deleteSection'
  | 'deletePage'
  | 'deletePages'
  | 'movePagesToSection'
  | 'duplicatePage'
  | 'restorePageRevision'
  | 'deletePageRevision'
  | 'clearPageRevisions';

export function createNotebookSlice(set: StoreSet, get: StoreGet): Pick<EditorState, NotebookSliceKeys> {
  return {
    selectNotebook(id) {
      const { sections, pages, lastPageBySection } = get();
      const notebookSections = sections
        .filter((s) => s.notebookId === id)
        .sort((a, b) => a.order - b.order);
      const section = notebookSections[0];
      // Resume where this notebook was last left, not at its first page.
      let targetSection = section;
      let remembered: Page | undefined;
      for (const candidate of notebookSections) {
        const page = pages.find((p) => p.id === lastPageBySection[candidate.id]);
        if (page) {
          targetSection = candidate;
          remembered = page;
          break;
        }
      }
      const firstPage = remembered
        ?? pages
          .filter((p) => p.sectionId === targetSection?.id)
          .sort((a, b) => a.order - b.order)[0];
      set({
        currentNotebookId: id,
        currentSectionId: targetSection?.id ?? null,
        currentPageId: firstPage?.id ?? null,
        trashOpen: false,
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        undoStack: [],
        redoStack: [],
        ...(get().historyPageId && get().historyPageId !== firstPage?.id
          ? { historyPageId: null, historyRevisions: [], selectedRevisionId: null }
          : {}),
      });
    },

    selectSection(id) {
      const section = get().sections.find((s) => s.id === id);
      if (!section) return;
      const currentPage = get().pages.find((p) => p.id === get().currentPageId);
      if (id === get().currentSectionId && currentPage?.sectionId === id) {
        if (get().trashOpen || get().galleryOpen) set({ trashOpen: false, galleryOpen: false });
        return;
      }
      const remembered = get().lastPageBySection[id];
      const firstPage = get().pages.find((p) => p.id === remembered && p.sectionId === id)
        ?? get().pages.filter((p) => p.sectionId === id).sort((a, b) => a.order - b.order)[0];
      set({
        currentNotebookId: section.notebookId,
        currentSectionId: id,
        currentPageId: firstPage?.id ?? null,
        trashOpen: false,
        galleryOpen: false,
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        undoStack: [],
        redoStack: [],
        ...(get().historyPageId && get().historyPageId !== firstPage?.id
          ? { historyPageId: null, historyRevisions: [], selectedRevisionId: null }
          : {}),
      });
    },

    selectPage(id) {
      const state = get();
      const page = state.pages.find((p) => p.id === id);
      if (!page) return;
      const lastPageBySection = { ...state.lastPageBySection, [page.sectionId]: id };
      const recentPageIds = [id, ...state.recentPageIds.filter((pageId) => pageId !== id)].slice(0, 12);
      writeStringMap(LAST_PAGE_KEY, lastPageBySection);
      writeStringList(RECENT_KEY, recentPageIds);
      try { localStorage.setItem(LAST_PAGE_ID_KEY, id); } catch { /* noop */ }
      if (state.currentPageId === id) {
        set({ lastPageBySection, recentPageIds, trashOpen: false, galleryOpen: false });
        return;
      }
      if (state.currentPageId) {
        get().pruneEphemeralBlocks(state.currentPageId);
      }
      // Update back/forward browser-style page navigation history
      let baseHistory = state.navHistory.slice(0, state.navHistoryIndex + 1);
      if (baseHistory.length === 0 && state.currentPageId) {
        baseHistory = [state.currentPageId];
      }
      const navHistory = baseHistory[baseHistory.length - 1] === id
        ? baseHistory
        : [...baseHistory, id].slice(-50);
      const navHistoryIndex = navHistory.length - 1;
      const section = state.sections.find((s) => s.id === page.sectionId);
      set({
        currentPageId: id,
        currentSectionId: page.sectionId,
        currentNotebookId: section?.notebookId ?? state.currentNotebookId,
        trashOpen: false,
        galleryOpen: false,
        undoStack: [],
        redoStack: [],
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        lastPageBySection,
        recentPageIds,
        navHistory,
        navHistoryIndex,
        ...(state.historyPageId && state.historyPageId !== id
          ? { historyPageId: null, historyRevisions: [], selectedRevisionId: null }
          : {}),
      });
    },

    navigateBack() {
      const state = get();
      const pageSet = new Set(state.pages.map((p) => p.id));
      let idx = state.navHistoryIndex - 1;
      while (idx >= 0 && !pageSet.has(state.navHistory[idx])) idx -= 1;
      if (idx < 0) return;
      const targetId = state.navHistory[idx];
      const page = state.pages.find((p) => p.id === targetId);
      if (!page) return;
      const section = state.sections.find((s) => s.id === page.sectionId);
      const lastPageBySection = { ...state.lastPageBySection, [page.sectionId]: targetId };
      writeStringMap(LAST_PAGE_KEY, lastPageBySection);
      try { localStorage.setItem(LAST_PAGE_ID_KEY, targetId); } catch { /* noop */ }
      set({
        currentPageId: targetId,
        currentSectionId: page.sectionId,
        currentNotebookId: section?.notebookId ?? state.currentNotebookId,
        navHistoryIndex: idx,
        trashOpen: false,
        undoStack: [],
        redoStack: [],
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        lastPageBySection,
      });
    },

    navigateForward() {
      const state = get();
      const pageSet = new Set(state.pages.map((p) => p.id));
      let idx = state.navHistoryIndex + 1;
      while (idx < state.navHistory.length && !pageSet.has(state.navHistory[idx])) idx += 1;
      if (idx >= state.navHistory.length) return;
      const targetId = state.navHistory[idx];
      const page = state.pages.find((p) => p.id === targetId);
      if (!page) return;
      const section = state.sections.find((s) => s.id === page.sectionId);
      const lastPageBySection = { ...state.lastPageBySection, [page.sectionId]: targetId };
      writeStringMap(LAST_PAGE_KEY, lastPageBySection);
      try { localStorage.setItem(LAST_PAGE_ID_KEY, targetId); } catch { /* noop */ }
      set({
        currentPageId: targetId,
        currentSectionId: page.sectionId,
        currentNotebookId: section?.notebookId ?? state.currentNotebookId,
        navHistoryIndex: idx,
        trashOpen: false,
        undoStack: [],
        redoStack: [],
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        lastPageBySection,
      });
    },

    openDailyNote() {
      const state = get();
      if (state.demoMode) {
        state.notify('演示模式下无法创建每日笔记');
        return null;
      }
      state.toggleSettings(false);
      state.toggleTrash(false);
      if (state.readMode) state.toggleReadMode(false);
      const currentSec = state.sections.find(
        (sec) => sec.id === state.currentSectionId && !isSectionLocked(sec, state.unlockedIds),
      );
      let targetSection: Section | undefined = currentSec ?? state.sections
        .filter((sec) => sec.notebookId === state.currentNotebookId && !isSectionLocked(sec, state.unlockedIds))
        .sort((a, b) => a.order - b.order)[0];
      if (!targetSection) {
        const newSecId = state.createSection('日常记录');
        if (newSecId) {
          targetSection = get().sections.find((sec) => sec.id === newSecId);
        }
      }
      if (!targetSection) return null;
      if (targetSection.id !== get().currentSectionId) {
        get().selectSection(targetSection.id);
      }
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const existing = get().pages.find(
        (p) => p.sectionId === targetSection!.id && p.title === dateStr && !isPageLocked(p, targetSection, get().unlockedIds),
      );
      if (existing) {
        get().selectPage(existing.id);
        const existingBlocks = get().blocks.filter((b) => b.pageId === existing.id);
        const textBlocks = existingBlocks.filter((b) => b.type === 'text').sort((a, b) => a.y - b.y || a.x - b.x);
        if (textBlocks.length === 0) {
          get().addTextBlock(existing.id, 48, 36, '<p><br></p>', { focus: true });
        } else {
          set({ focusBlockId: textBlocks[textBlocks.length - 1].id });
        }
        get().notify('已打开今日笔记');
        return existing.id;
      }
      const pageId = get().createPage(targetSection.id, dateStr);
      if (!pageId) return null;
      get().addTextBlock(pageId, 48, 36, '<p><br></p>', { focus: true });
      get().notify('已新建今日每日笔记');
      return pageId;
    },

    openQuickNote(mode) {
      const state = get();
      if (state.demoMode) {
        state.notify('演示模式下无法创建快速笔记');
        return null;
      }
      state.toggleSettings(false);
      state.toggleTrash(false);
      if (state.readMode) state.toggleReadMode(false);
      const effectiveMode = mode ?? state.quickNoteMode;
      const quickSectionName = '快速笔记';
      let quickSection = state.sections.find(
        (sec) => sec.notebookId === state.currentNotebookId && sec.name === quickSectionName && !isSectionLocked(sec, state.unlockedIds),
      ) ?? state.sections.find(
        (sec) => sec.name === quickSectionName && !isSectionLocked(sec, state.unlockedIds),
      );
      if (!quickSection) {
        const newSecId = state.createSection(quickSectionName);
        if (newSecId) {
          quickSection = get().sections.find((sec) => sec.id === newSecId);
        }
      }
      if (quickSection) {
        if (quickSection.notebookId !== get().currentNotebookId) {
          get().selectNotebook(quickSection.notebookId);
        }
        get().selectSection(quickSection.id);
      }
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      if (effectiveMode === 'daily' && quickSection) {
        const dailyTitle = `${dateStr} 快速笔记`;
        const existing = get().pages.find(
          (p) => p.sectionId === quickSection!.id && p.title === dailyTitle && !isPageLocked(p, quickSection, get().unlockedIds),
        );
        if (existing) {
          get().selectPage(existing.id);
          const existingBlocks = get().blocks.filter((b) => b.pageId === existing.id);
          const bottomY = existingBlocks.reduce((m, b) => Math.max(m, b.y + (b.height ?? 100)), 24);
          get().addTextBlock(existing.id, 48, bottomY + 18, `<p><strong>${timeStr}</strong> </p>`, { focus: true });
          get().notify('已打开今日快速笔记，直接输入即可');
          return existing.id;
        }
        const pageId = get().createPage(quickSection.id, dailyTitle);
        if (!pageId) return null;
        get().addTextBlock(pageId, 48, 36, `<p><strong>${timeStr}</strong> </p>`, { focus: true });
        get().notify('已创建今日快速笔记，直接输入即可');
        return pageId;
      }
      const pageId = get().createPage(quickSection?.id, `快速笔记 ${dateStr} ${timeStr}`);
      if (!pageId) return null;
      get().addTextBlock(pageId, 48, 36, '<p><br></p>', { focus: true });
      get().notify('已新建快速笔记，直接输入即可');
      return pageId;
    },

    requestMobileOpenPage(pageId, blockId = null) {
      const nonce = (get().mobileScreenRequest?.nonce ?? 0) + 1;
      get().selectPage(pageId);
      set({
        mobileScreenRequest: { pageId, blockId, nonce },
        ...(blockId ? { flashBlockId: blockId } : {}),
      });
    },

    toggleFavorite(id) {
      const current = get().favoritePageIds;
      const favoritePageIds = current.includes(id)
        ? current.filter((pageId) => pageId !== id)
        : [id, ...current];
      writeStringList(FAVORITE_KEY, favoritePageIds);
      set({ favoritePageIds });
      get().notify(favoritePageIds.includes(id) ? '已收藏页面' : '已取消收藏');
    },

    setPagesFavorite(ids, favorite) {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const current = get().favoritePageIds;
      const favoritePageIds = favorite
        ? [...ids.filter((id) => !current.includes(id)), ...current]
        : current.filter((id) => !idSet.has(id));
      writeStringList(FAVORITE_KEY, favoritePageIds);
      set({ favoritePageIds });
      get().notify(favorite ? `已收藏 ${ids.length} 篇笔记` : `已取消收藏 ${ids.length} 篇笔记`);
    },

    togglePagePin(id) {
      const state = get();
      if (state.demoMode) return;
      const target = state.pages.find((p) => p.id === id);
      if (!target) return;
      const nextPinned = !target.pinned;
      const now = Date.now();
      const updated: Page = { ...target };
      if (nextPinned) {
        updated.pinned = true;
        updated.pinnedAt = now;
      } else {
        delete updated.pinned;
        delete updated.pinnedAt;
      }
      set({ pages: state.pages.map((p) => (p.id === id ? updated : p)) });
      db.persistPut('pages', updated);
      state.notify(nextPinned ? '已置顶笔记' : '已取消置顶');
    },

    setPagesPinned(ids, pinned) {
      const state = get();
      if (state.demoMode || ids.length === 0) return;
      const idSet = new Set(ids);
      const now = Date.now();
      const updatedPages: Page[] = [];
      const nextPages = state.pages.map((p, idx) => {
        if (!idSet.has(p.id)) return p;
        const updated: Page = { ...p };
        if (pinned) {
          updated.pinned = true;
          updated.pinnedAt = now + idx;
        } else {
          delete updated.pinned;
          delete updated.pinnedAt;
        }
        updatedPages.push(updated);
        return updated;
      });
      if (updatedPages.length === 0) return;
      set({ pages: nextPages });
      for (const pg of updatedPages) db.persistPut('pages', pg);
      state.notify(pinned ? `已置顶 ${updatedPages.length} 篇笔记` : `已取消置顶 ${updatedPages.length} 篇笔记`);
    },

    updatePageTags(ids, tags, mode = 'add') {
      const state = get();
      if (state.demoMode || ids.length === 0) return 0;
      const cleanTags = Array.from(new Set(tags.map((t) => t.trim().replace(/^#+/, '')).filter(Boolean)));
      const idSet = new Set(ids);
      const updatedPages: Page[] = [];
      const now = Date.now();
      const nextPages = state.pages.map((p) => {
        if (!idSet.has(p.id)) return p;
        const current = p.tags ?? [];
        let nextTags: string[];
        if (mode === 'set') {
          nextTags = cleanTags;
        } else if (mode === 'remove') {
          const removeSet = new Set(cleanTags);
          nextTags = current.filter((t) => !removeSet.has(t));
        } else {
          nextTags = Array.from(new Set([...current, ...cleanTags]));
        }
        const same = nextTags.length === current.length && nextTags.every((t, i) => t === current[i]);
        if (same) return p;
        const updated: Page = { ...p, updatedAt: now };
        if (nextTags.length > 0) updated.tags = nextTags;
        else delete updated.tags;
        updatedPages.push(updated);
        return updated;
      });
      if (!updatedPages.length) return 0;
      set({ pages: nextPages });
      for (const updated of updatedPages) db.persistPut('pages', updated);
      return updatedPages.length;
    },

    openInlineHistory(id) {
      const state = get();
      if (state.historyPageId === id) {
        state.closeHistoryPage();
        return;
      }
      const page = state.pages.find((p) => p.id === id);
      const section = page ? state.sections.find((s) => s.id === page.sectionId) : undefined;
      if (isPageLocked(page, section, state.unlockedIds)) {
        state.notify('请先解锁页面后再查看历史版本');
        return;
      }
      if (state.currentPageId !== id) state.selectPage(id);
      set({
        historyPageId: id,
        historyRevisions: [],
        selectedRevisionId: null,
        historyLoading: true,
        historyError: null,
        pagePanelOpen: true,
        mindmapSavedPagePanelOpen: null,
        selection: [],
        focusBlockId: null,
      });
      void db.flush().catch(() => {}).finally(() => {
        void db.loadPageRevisions(id).then((entries) => {
          if (get().historyPageId !== id) return;
          const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt);
          set({
            historyRevisions: sorted,
            selectedRevisionId: sorted[0]?.id ?? null,
            historyLoading: false,
            historyError: null,
          });
        }).catch((error: unknown) => {
          if (get().historyPageId !== id) return;
          const message = error instanceof Error ? error.message : String(error);
          set({
            historyRevisions: [],
            selectedRevisionId: null,
            historyLoading: false,
            historyError: message,
          });
          get().notify(`读取历史版本失败：${message}`);
        });
      });
    },

    selectHistoryRevision(revisionId) {
      set({ selectedRevisionId: revisionId });
    },

    closeHistoryPage() {
      set({
        historyPageId: null,
        historyRevisions: [],
        selectedRevisionId: null,
        historyLoading: false,
        historyError: null,
      });
    },

    createNotebook(name) {
      const id = uid('nb');
      const notebook: Notebook = {
        id,
        name: name || '新笔记本',
        color: SECTION_COLORS[0],
        order: nextOrder(get().notebooks),
        createdAt: Date.now(),
      };
      const section: Section = {
        id: uid('sec'),
        notebookId: id,
        name: '新建分节',
        color: SECTION_COLORS[0],
        order: 1,
      };
      const page: Page = {
        id: uid('pg'),
        sectionId: section.id,
        title: '未命名页面',
        order: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      set({
        notebooks: [...get().notebooks, notebook],
        sections: [...get().sections, section],
        pages: [...get().pages, page],
        currentNotebookId: id,
        currentSectionId: section.id,
        currentPageId: page.id,
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        undoStack: [],
        redoStack: [],
        trashOpen: false,
        historyPageId: null,
        historyRevisions: [],
        selectedRevisionId: null,
      });
      db.persistPut('notebooks', notebook);
      db.persistPut('sections', section);
      db.persistPut('pages', page);
      get().selectPage(page.id);
      return id;
    },

    createSection(name, options) {
      const notebookId = options?.notebookId || get().currentNotebookId;
      if (!notebookId) {
        if (!options?.silent) get().notify('请先选择一个笔记本');
        return '';
      }
      const siblings = get().sections.filter((s) => s.notebookId === notebookId);
      const section: Section = {
        id: uid('sec'),
        notebookId,
        name: name || '新建分节',
        color: SECTION_COLORS[siblings.length % SECTION_COLORS.length],
        order: nextOrder(siblings),
      };
      const skipDefaultPage = Boolean(options?.skipDefaultPage);
      const page: Page | null = skipDefaultPage
        ? null
        : {
            id: uid('pg'),
            sectionId: section.id,
            title: '未命名页面',
            order: 1,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
      if (options?.silent) {
        set({
          sections: [...get().sections, section],
          ...(page ? { pages: [...get().pages, page] } : {}),
        });
        db.persistPut('sections', section);
        if (page) db.persistPut('pages', page);
        return section.id;
      }
      set({
        sections: [...get().sections, section],
        ...(page ? { pages: [...get().pages, page] } : {}),
        currentSectionId: section.id,
        currentPageId: page?.id ?? null,
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        undoStack: [],
        redoStack: [],
        trashOpen: false,
        historyPageId: null,
        historyRevisions: [],
        selectedRevisionId: null,
      });
      db.persistPut('sections', section);
      if (page) {
        db.persistPut('pages', page);
        get().selectPage(page.id);
      }
      return section.id;
    },

    createPage(sectionId, title, options) {
      const target = sectionId ?? get().currentSectionId;
      if (!target) {
        if (!options?.silent) get().notify('请先选择一个分节');
        return '';
      }
      const section = get().sections.find((s) => s.id === target);
      const defaultTpl = !options?.silent && title === undefined && section?.defaultTemplateId
        ? getAllPageTemplates().find((t) => t.id === section.defaultTemplateId && t.id !== 'blank')
        : undefined;
      const siblings = get().pages.filter((p) => p.sectionId === target);
      const page: Page = {
        id: uid('pg'),
        sectionId: target,
        title: title || defaultTpl?.title || '未命名页面',
        order: nextOrder(siblings),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      if (options?.silent) {
        set({ pages: [...get().pages, page] });
        db.persistPut('pages', page);
        return page.id;
      }
      set({
        pages: [...get().pages, page],
        ...(section ? { currentNotebookId: section.notebookId } : {}),
        currentPageId: page.id,
        currentSectionId: target,
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        undoStack: [],
        redoStack: [],
        trashOpen: false,
        galleryOpen: false,
        historyPageId: null,
        historyRevisions: [],
        selectedRevisionId: null,
      });
      db.persistPut('pages', page);
      get().selectPage(page.id);
      if (defaultTpl) insertTemplateIntoPage(defaultTpl, page.id, 80, get());
      return page.id;
    },

    /** All page ids in the subtree rooted at `rootId`, including it. */
    createSubPage(parentId, title, options) {
      const parent = get().pages.find((p) => p.id === parentId);
      if (!parent) return '';
      const siblings = get().pages.filter(
        (p) => p.sectionId === parent.sectionId && (p.parentId ?? null) === parentId,
      );
      const page: Page = {
        id: uid('pg'),
        sectionId: parent.sectionId,
        parentId,
        title: title || '未命名子页面',
        order: nextOrder(siblings),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      if (options?.silent) {
        set({
          pages: [
            ...get().pages.map((p) => (p.id === parentId ? { ...p, collapsed: false } : p)),
            page,
          ],
        });
        db.persistPut('pages', page);
        const refreshed = get().pages.find((p) => p.id === parentId);
        if (refreshed) db.persistPut('pages', refreshed);
        return page.id;
      }
      set({
        pages: [
          ...get().pages.map((p) => (p.id === parentId ? { ...p, collapsed: false } : p)),
          page,
        ],
        currentPageId: page.id,
        currentSectionId: parent.sectionId,
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        undoStack: [],
        redoStack: [],
        trashOpen: false,
        historyPageId: null,
        historyRevisions: [],
        selectedRevisionId: null,
      });
      db.persistPut('pages', page);
      const refreshed = get().pages.find((p) => p.id === parentId);
      if (refreshed) db.persistPut('pages', refreshed);
      get().selectPage(page.id);
      return page.id;
    },

    setPageCollapsed(id, collapsed) {
      const next = get().pages.map((p) => (p.id === id ? { ...p, collapsed } : p));
      set({ pages: next });
      const target = next.find((p) => p.id === id);
      if (target) db.persistPut('pages', target);
    },

    movePage({ pageId, targetSectionId, targetParentId, index }) {
      const state = get();
      const pages = state.pages;
      const page = pages.find((p) => p.id === pageId);
      if (state.demoMode || !page || targetParentId === pageId) return false;
      const sectionById = new Map(state.sections.map((s) => [s.id, s]));
      const sourceSection = sectionById.get(page.sectionId);
      const targetSection = sectionById.get(targetSectionId);
      if (!targetSection) return false;
      if (isPageLocked(page, sourceSection, state.unlockedIds)) {
        state.notify('请先解锁后再移动受密码保护的页面');
        return false;
      }
      if (targetSectionId !== page.sectionId && isSectionLocked(targetSection, state.unlockedIds)) {
        state.notify('目标分节已锁定，请先解锁后再移入');
        return false;
      }

      // Collect the subtree so children travel with their parent.
      const subtree = new Set<string>([pageId]);
      const queue = [pageId];
      while (queue.length > 0) {
        const current = queue.shift() as string;
        for (const candidate of pages) {
          if (candidate.parentId === current && !subtree.has(candidate.id)) {
            subtree.add(candidate.id);
            queue.push(candidate.id);
          }
        }
      }
      // Refuse to drop a page inside its own subtree.
      if (targetParentId && subtree.has(targetParentId)) return false;

      const siblings = pages
        .filter(
          (p) =>
            p.id !== pageId &&
            !subtree.has(p.id) &&
            p.sectionId === targetSectionId &&
            (p.parentId ?? null) === targetParentId,
        )
        .sort((a, b) => a.order - b.order);

      const at = Math.max(0, Math.min(index, siblings.length));
      const ordered = [...siblings.slice(0, at), page, ...siblings.slice(at)];
      const orderMap = new Map(ordered.map((p, i) => [p.id, i + 1]));

      const next = pages.map((p) => {
        if (p.id === pageId) {
          return {
            ...p,
            sectionId: targetSectionId,
            parentId: targetParentId,
            order: orderMap.get(p.id) ?? p.order,
          };
        }
        // The subtree follows its parent into the new section.
        if (subtree.has(p.id)) return { ...p, sectionId: targetSectionId };
        const order = orderMap.get(p.id);
        return order === undefined ? p : { ...p, order };
      });

      const currentMoved = state.currentPageId && subtree.has(state.currentPageId) && page.sectionId !== targetSectionId;
      if (currentMoved && state.currentPageId) {
        const lastPageBySection = { ...state.lastPageBySection, [targetSectionId]: state.currentPageId };
        if (subtree.has(lastPageBySection[page.sectionId] ?? '')) delete lastPageBySection[page.sectionId];
        set({ pages: next, currentNotebookId: targetSection.notebookId, currentSectionId: targetSectionId, lastPageBySection });
        try { localStorage.setItem(LAST_PAGE_KEY, JSON.stringify(lastPageBySection)); } catch { /* noop */ }
      } else {
        set({ pages: next });
      }
      for (const changed of next) {
        if (changed.id === pageId || subtree.has(changed.id) || orderMap.has(changed.id)) {
          db.persistPut('pages', changed);
        }
      }
      return true;
    },

    movePages({ pageIds, targetSectionId, targetParentId, index }) {
      const state = get();
      if (state.demoMode || pageIds.length === 0) return 0;
      const sectionById = new Map(state.sections.map((s) => [s.id, s]));
      const targetSection = sectionById.get(targetSectionId);
      if (!targetSection) return 0;
      const pages = state.pages;
      const pageById = new Map(pages.map((p) => [p.id, p]));

      // Deduplicate while preserving caller order
      const uniqueIds: string[] = [];
      const seen = new Set<string>();
      for (const id of pageIds) {
        if (!seen.has(id) && pageById.has(id)) {
          seen.add(id);
          uniqueIds.push(id);
        }
      }
      if (uniqueIds.length === 0) return 0;

      // Keep only top-most selected roots (descendants travel automatically with their parent)
      const rootIds = uniqueIds.filter((id) => {
        let cur = pageById.get(id)?.parentId;
        while (cur) {
          if (seen.has(cur)) return false;
          cur = pageById.get(cur)?.parentId;
        }
        return true;
      });

      let skippedLocked = 0;
      const movableRoots: Page[] = [];
      for (const rootId of rootIds) {
        const page = pageById.get(rootId)!;
        const sourceSection = sectionById.get(page.sectionId);
        if (isPageLocked(page, sourceSection, state.unlockedIds)) {
          skippedLocked += 1;
          continue;
        }
        if (targetSectionId !== page.sectionId && isSectionLocked(targetSection, state.unlockedIds)) {
          state.notify('目标分节已锁定，请先解锁后再移入');
          return 0;
        }
        movableRoots.push(page);
      }
      if (movableRoots.length === 0) {
        if (skippedLocked > 0) state.notify('请先解锁后再移动受密码保护的页面');
        return 0;
      }

      // Collect the union of subtrees for all movable roots
      const rootSet = new Set(movableRoots.map((p) => p.id));
      const allSubtrees = new Set<string>(rootSet);
      const queue = [...rootSet];
      while (queue.length > 0) {
        const current = queue.shift() as string;
        for (const candidate of pages) {
          if (candidate.parentId === current && !allSubtrees.has(candidate.id)) {
            allSubtrees.add(candidate.id);
            queue.push(candidate.id);
          }
        }
      }

      // Refuse to drop into any selected page or its descendant
      if (targetParentId && allSubtrees.has(targetParentId)) return 0;

      const siblings = pages
        .filter(
          (p) =>
            !allSubtrees.has(p.id) &&
            p.sectionId === targetSectionId &&
            (p.parentId ?? null) === targetParentId,
        )
        .sort((a, b) => a.order - b.order);

      const at = Math.max(0, Math.min(index, siblings.length));
      const ordered = [...siblings.slice(0, at), ...movableRoots, ...siblings.slice(at)];
      const orderMap = new Map(ordered.map((p, i) => [p.id, i + 1]));

      const changed: Page[] = [];
      const next = pages.map((p) => {
        if (rootSet.has(p.id)) {
          const updated: Page = {
            ...p,
            sectionId: targetSectionId,
            parentId: targetParentId,
            order: orderMap.get(p.id) ?? p.order,
          };
          changed.push(updated);
          return updated;
        }
        if (allSubtrees.has(p.id)) {
          if (p.sectionId === targetSectionId) return p;
          const updated: Page = { ...p, sectionId: targetSectionId };
          changed.push(updated);
          return updated;
        }
        const order = orderMap.get(p.id);
        if (order === undefined || order === p.order) return p;
        const updated: Page = { ...p, order };
        changed.push(updated);
        return updated;
      });

      const currentPage = state.currentPageId ? pageById.get(state.currentPageId) : undefined;
      const currentMovedSection = Boolean(
        currentPage && allSubtrees.has(currentPage.id) && currentPage.sectionId !== targetSectionId,
      );
      if (currentMovedSection && currentPage) {
        const lastPageBySection = { ...state.lastPageBySection, [targetSectionId]: currentPage.id };
        if (allSubtrees.has(lastPageBySection[currentPage.sectionId] ?? '')) {
          delete lastPageBySection[currentPage.sectionId];
        }
        set({
          pages: next,
          currentNotebookId: targetSection.notebookId,
          currentSectionId: targetSectionId,
          lastPageBySection,
        });
        try { localStorage.setItem(LAST_PAGE_KEY, JSON.stringify(lastPageBySection)); } catch { /* noop */ }
      } else {
        set({ pages: next });
      }
      for (const item of changed) db.persistPut('pages', item);
      if (skippedLocked > 0) {
        state.notify(`已移动 ${movableRoots.length} 篇页面，跳过 ${skippedLocked} 篇已锁定页面`);
      }
      return movableRoots.length;
    },

    renameNotebook(id, name) {
      const next = get().notebooks.map((n) =>
        n.id === id ? { ...n, name: name.trim() || n.name } : n,
      );
      set({ notebooks: next });
      const target = next.find((n) => n.id === id);
      if (target) db.persistPut('notebooks', target);
    },

    renameSection(id, name) {
      const next = get().sections.map((s) =>
        s.id === id ? { ...s, name: name.trim() || s.name } : s,
      );
      set({ sections: next });
      const target = next.find((s) => s.id === id);
      if (target) db.persistPut('sections', target);
    },

    moveSectionToNotebook(sectionId, targetNotebookId) {
      const state = get();
      const section = state.sections.find((s) => s.id === sectionId);
      const targetNotebook = state.notebooks.find((n) => n.id === targetNotebookId);
      if (!section || !targetNotebook || section.notebookId === targetNotebookId) return false;
      const maxOrder = state.sections
        .filter((s) => s.notebookId === targetNotebookId)
        .reduce((max, s) => Math.max(max, s.order), -1);
      const updated = { ...section, notebookId: targetNotebookId, order: maxOrder + 1 };
      const nextSections = state.sections.map((s) => (s.id === sectionId ? updated : s));
      if (state.currentSectionId === sectionId) {
        set({ sections: nextSections, currentNotebookId: targetNotebookId });
      } else {
        set({ sections: nextSections });
      }
      db.persistPut('sections', updated);
      state.notify(`已将分节「${section.name}」移动到「${targetNotebook.name}」`);
      return true;
    },

    reorderSection(sectionId, direction) {
      const state = get();
      const section = state.sections.find((s) => s.id === sectionId);
      if (!section) return false;
      const siblings = state.sections
        .filter((s) => s.notebookId === section.notebookId)
        .sort((a, b) => a.order - b.order);
      const idx = siblings.findIndex((s) => s.id === sectionId);
      const swapIdx = direction === 'prev' ? idx - 1 : idx + 1;
      if (idx === -1 || swapIdx < 0 || swapIdx >= siblings.length) return false;
      const reordered = [...siblings];
      [reordered[idx], reordered[swapIdx]] = [reordered[swapIdx], reordered[idx]];
      const orderMap = new Map(reordered.map((s, i) => [s.id, i]));
      const changed: typeof state.sections = [];
      const nextSections = state.sections.map((s) => {
        const nextOrder = orderMap.get(s.id);
        if (nextOrder === undefined || nextOrder === s.order) return s;
        const updated = { ...s, order: nextOrder };
        changed.push(updated);
        return updated;
      });
      set({ sections: nextSections });
      for (const item of changed) db.persistPut('sections', item);
      return true;
    },

    reorderSections(notebookId, orderedSectionIds) {
      const state = get();
      if (state.demoMode) return false;
      const siblings = state.sections
        .filter((s) => s.notebookId === notebookId)
        .sort((a, b) => a.order - b.order);
      if (siblings.length < 2) return false;

      const siblingMap = new Map(siblings.map((s) => [s.id, s]));
      const seen = new Set<string>();
      const ordered: typeof siblings = [];
      for (const sid of orderedSectionIds) {
        const hit = siblingMap.get(sid);
        if (hit && !seen.has(sid)) {
          seen.add(sid);
          ordered.push(hit);
        }
      }
      for (const s of siblings) {
        if (!seen.has(s.id)) ordered.push(s);
      }

      const orderMap = new Map(ordered.map((s, i) => [s.id, i]));
      const changed: typeof state.sections = [];
      const nextSections = state.sections.map((s) => {
        const nextOrder = orderMap.get(s.id);
        if (nextOrder === undefined || nextOrder === s.order) return s;
        const updated = { ...s, order: nextOrder };
        changed.push(updated);
        return updated;
      });
      if (changed.length === 0) return false;
      set({ sections: nextSections });
      for (const item of changed) db.persistPut('sections', item);
      return true;
    },

    applySectionPageStructure(sectionId, entries) {
      const state = get();
      if (state.demoMode || entries.length === 0) return false;
      const section = state.sections.find((s) => s.id === sectionId);
      if (!section) return false;
      if (isSectionLocked(section, state.unlockedIds)) {
        state.notify('分节已锁定，请先解锁后再整理目录结构');
        return false;
      }

      const sectionPages = state.pages.filter((p) => p.sectionId === sectionId);
      const sectionPageMap = new Map(sectionPages.map((p) => [p.id, p]));

      // Build sanitized parent + order map (fail-closed on locked pages & break any cycles)
      const proposed = new Map<string, { parentId: string | null; order: number }>();
      for (const item of entries) {
        const pg = sectionPageMap.get(item.pageId);
        if (!pg) continue;
        if (isPageLocked(pg, section, state.unlockedIds)) continue;
        let nextParent = item.parentId && sectionPageMap.has(item.parentId) && item.parentId !== pg.id
          ? item.parentId
          : null;
        if (nextParent) {
          const parentPg = sectionPageMap.get(nextParent);
          if (!parentPg || isPageLocked(parentPg, section, state.unlockedIds)) {
            nextParent = null;
          }
        }
        proposed.set(pg.id, {
          parentId: nextParent,
          order: Number.isFinite(item.order) ? Math.max(1, Math.round(item.order)) : pg.order,
        });
      }
      if (proposed.size === 0) return false;

      // Cycle guard: walk ancestors and detach any node whose chain loops back to itself
      const resolveParent = (id: string): string | null =>
        proposed.has(id) ? proposed.get(id)!.parentId : (sectionPageMap.get(id)?.parentId ?? null);

      for (const [id, spec] of proposed.entries()) {
        if (!spec.parentId) continue;
        const visited = new Set<string>([id]);
        let cur: string | null = spec.parentId;
        while (cur) {
          if (visited.has(cur)) {
            spec.parentId = null;
            break;
          }
          visited.add(cur);
          cur = resolveParent(cur);
        }
      }

      const changed: typeof state.pages = [];
      const nextPages = state.pages.map((p) => {
        const spec = proposed.get(p.id);
        if (!spec) return p;
        const curParent = p.parentId ?? null;
        if (curParent === spec.parentId && p.order === spec.order) return p;
        const updated = { ...p, parentId: spec.parentId, order: spec.order };
        changed.push(updated);
        return updated;
      });
      if (changed.length === 0) return false;

      set({ pages: nextPages });
      for (const item of changed) db.persistPut('pages', item);
      return true;
    },

    setSectionColor(id, color) {
      const next = get().sections.map((s) => (s.id === id ? { ...s, color } : s));
      set({ sections: next });
      const target = next.find((s) => s.id === id);
      if (target) db.persistPut('sections', target);
    },

    setSectionDefaultTemplate(id, templateId) {
      const next = get().sections.map((s) => {
        if (s.id !== id) return s;
        const updated = { ...s };
        if (templateId && templateId !== 'blank') updated.defaultTemplateId = templateId;
        else delete updated.defaultTemplateId;
        return updated;
      });
      set({ sections: next });
      const target = next.find((s) => s.id === id);
      if (target) db.persistPut('sections', target);
    },

    renamePage(id, title) {
      const finalTitle = title.trim() || '未命名页面';
      const page = get().pages.find((p) => p.id === id);
      if (page && page.title === finalTitle) return;

      // Keep internal link labels pointing at this page in sync.
      const touched: Block[] = [];
      const linkedBefore: Block[] = [];
      const nextBlocks = get().blocks.map((block) => {
        let html = block.html;
        let table = block.table;
        let changed = false;
        if (html && html.includes('data-page-id')) {
          const next = renameInternalLinks(html, id, finalTitle);
          if (next !== html) { html = next; changed = true; }
        }
        if (table) {
          let tableChanged = false;
          const rows = table.rows.map((row) => row.map((cell) => {
            if (!cell.includes('data-page-id')) return cell;
            const next = renameInternalLinks(cell, id, finalTitle);
            if (next !== cell) tableChanged = true;
            return next;
          }));
          if (tableChanged) { table = { ...table, rows }; changed = true; }
        }
        if (!changed) return block;
        if (block.pageId !== id) linkedBefore.push(cloneBlock(block));
        const updated: Block = { ...block, html, table, updatedAt: Date.now() };
        touched.push(updated);
        return updated;
      });

      if (get().currentPageId === id) {
        get().pushSnapshot('title');
        if (linkedBefore.length > 0) {
          const stack = get().undoStack;
          if (stack.length > 0) {
            const top = stack[stack.length - 1];
            set({
              undoStack: [...stack.slice(0, -1), { ...top, linkedBlocks: linkedBefore }],
            });
          }
        }
      }

      const nextPages = get().pages.map((p) =>
        p.id === id ? { ...p, title: finalTitle, updatedAt: Date.now() } : p,
      );
      set({ pages: nextPages, blocks: nextBlocks });

      const target = nextPages.find((p) => p.id === id);
      if (target) db.persistPut('pages', target);
      touched.forEach((block) => db.persistPut('blocks', block));
    },

    /** The page's date line is user-editable, the way OneNote lets you retitle it. */
    setPageDate(id, timestamp) {
      const page = get().pages.find((p) => p.id === id);
      if (!page || !Number.isFinite(timestamp) || page.createdAt === timestamp) return;
      if (get().currentPageId === id) get().pushSnapshot('date');
      const next: Page = { ...page, createdAt: timestamp, updatedAt: Date.now() };
      set({ pages: get().pages.map((p) => (p.id === id ? next : p)) });
      db.persistPut('pages', next);
    },

    deleteNotebook(id) {
      void deleteStructure('notebook', id, set, get);
    },

    deleteSection(id) {
      void deleteStructure('section', id, set, get);
    },

    deletePage(id) {
      void deleteStructure('page', id, set, get);
    },

    async deletePages(ids) {
      const state = get();
      if (state.demoMode || state.replacing || ids.length === 0) return 0;
      const selectedSet = new Set(ids);
      const sectionById = new Map(state.sections.map((s) => [s.id, s]));
      const pageById = new Map(state.pages.map((p) => [p.id, p]));
      // Only delete top-most selected roots (avoid double-deleting a child whose ancestor is also selected)
      const rootIds = ids.filter((id) => {
        let cur = pageById.get(id)?.parentId;
        while (cur) {
          if (selectedSet.has(cur)) return false;
          cur = pageById.get(cur)?.parentId;
        }
        return Boolean(pageById.get(id));
      });
      if (rootIds.length === 0) return 0;
      set({ replacing: true });
      let deletedCount = 0;
      let skippedLocked = 0;
      try {
        clearPendingPageTouchTimer();
        await db.flush();
        for (const rootId of rootIds) {
          const s = get();
          const root = s.pages.find((p) => p.id === rootId);
          if (!root) continue;
          const pageIds = new Set<string>([root.id]);
          let changed = true;
          while (changed) {
            changed = false;
            for (const p of s.pages) {
              if (p.parentId && pageIds.has(p.parentId) && !pageIds.has(p.id)) {
                pageIds.add(p.id);
                changed = true;
              }
            }
          }
          const hasLocked = s.pages.some((p) => pageIds.has(p.id) && isPageLocked(p, sectionById.get(p.sectionId), s.unlockedIds));
          if (hasLocked) {
            skippedLocked += 1;
            continue;
          }
          const item: StructureTrashItem = {
            kind: 'page',
            id: uid('tr'),
            rootId,
            title: root.title,
            deletedAt: Date.now(),
            notebooks: [],
            sections: [],
            pages: s.pages.filter((x) => pageIds.has(x.id)),
            blocks: s.blocks.filter((x) => pageIds.has(x.pageId)),
          };
          await db.trashStructure(item);
          const remainingPages = s.pages.filter((x) => !pageIds.has(x.id));
          const nextCurrentPageId = pageIds.has(s.currentPageId ?? '')
            ? (remainingPages.find((x) => x.sectionId === s.currentSectionId)?.id ?? null)
            : s.currentPageId;
          set({
            pages: remainingPages,
            blocks: s.blocks.filter((x) => !pageIds.has(x.pageId)),
            trash: [item, ...s.trash],
            currentPageId: nextCurrentPageId,
            undoStack: [],
            redoStack: [],
            selection: [],
          });
          deletedCount += 1;
        }
        if (deletedCount > 0 && skippedLocked > 0) {
          get().notify(`已移入回收站 ${deletedCount} 篇，跳过 ${skippedLocked} 篇已锁定笔记`);
        } else if (deletedCount > 0) {
          get().notify(`已将 ${deletedCount} 篇笔记移至回收站`);
        } else if (skippedLocked > 0) {
          get().notify('选中的笔记受密码保护，请先解锁后再删除');
        }
        return deletedCount;
      } catch (error) {
        get().notify(`删除失败：${(error as Error).message}`);
        return deletedCount;
      } finally {
        set({ replacing: false });
      }
    },

    movePagesToSection(ids, targetSectionId) {
      const state = get();
      if (state.demoMode || ids.length === 0) return 0;
      const targetSection = state.sections.find((s) => s.id === targetSectionId);
      if (!targetSection) return 0;
      if (isSectionLocked(targetSection, state.unlockedIds)) {
        state.notify('目标分节已锁定，请先解锁后再移入');
        return 0;
      }
      const idSet = new Set(ids);
      const pageById = new Map(state.pages.map((p) => [p.id, p]));
      const roots = ids.filter((id) => {
        let cur = pageById.get(id)?.parentId;
        while (cur) {
          if (idSet.has(cur)) return false;
          cur = pageById.get(cur)?.parentId;
        }
        return Boolean(pageById.get(id));
      });
      let moved = 0;
      for (const rootId of roots) {
        const current = get().pages.find((p) => p.id === rootId);
        if (!current || current.sectionId === targetSectionId) continue;
        const topCount = get().pages.filter((p) => p.sectionId === targetSectionId && !p.parentId).length;
        if (get().movePage({ pageId: rootId, targetSectionId, targetParentId: null, index: topCount })) {
          moved += 1;
        }
      }
      if (moved > 0) {
        get().notify(
          moved === 1
            ? `已移动到「${targetSection.name}」`
            : `已将 ${moved} 篇页面移动到「${targetSection.name}」`,
        );
      }
      return moved;
    },

    duplicatePage(id) {
      const state = get();
      const page = state.pages.find((p) => p.id === id);
      if (!page) return;
      const section = state.sections.find((s) => s.id === page.sectionId);
      if (isPageLocked(page, section, state.unlockedIds)) {
        state.notify('请先解锁后再复制页面');
        return;
      }
      const siblings = get().pages.filter((p) => p.sectionId === page.sectionId);
      const newPage: Page = {
        ...page,
        id: uid('pg'),
        title: `${page.title} 副本`,
        order: nextOrder(siblings),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const newBlocks: Block[] = get()
        .blocks.filter((b) => b.pageId === id)
        .map((b) => ({ ...cloneBlock(b), id: uid('blk'), pageId: newPage.id, updatedAt: Date.now() }));
      set({
        pages: [...get().pages, newPage],
        blocks: [...get().blocks, ...newBlocks],
        currentPageId: newPage.id,
        selection: [],
        dragOrigins: null,
        focusBlockId: null,
        undoStack: [],
        redoStack: [],
      });
      db.persistPut('pages', newPage);
      newBlocks.forEach((b) => db.persistPut('blocks', b));
    },

    async restorePageRevision(pageId, revisionId) {
      if (get().replacing) return false;
      set({ replacing: true });
      try {
        if (get().currentPageId !== pageId) get().selectPage(pageId);
        clearPendingPageTouchTimer();
        await db.flush();
        // Keep the pre-restore blocks on the undo stack so Ctrl+Z can come back.
        get().pushSnapshot('history');
        const restored = await db.restorePageRevision(pageId, revisionId);
        set({
          pages: get().pages.map((page) => (page.id === pageId ? restored.page : page)),
          blocks: [...get().blocks.filter((block) => block.pageId !== pageId), ...restored.blocks.map(tableBlockToDocument)],
          selection: [],
          focusBlockId: null,
        });
        get().selectPage(pageId);
        get().notify('已恢复页面版本');
        return true;
      } catch (error) {
        get().notify(`恢复失败：${(error as Error).message}`);
        return false;
      } finally {
        set({ replacing: false });
      }
    },

    async deletePageRevision(pageId, revisionId) {
      try {
        await db.deletePageRevision(pageId, revisionId);
        const remaining = get().historyRevisions.filter((r) => r.id !== revisionId);
        const nextSelected = get().selectedRevisionId === revisionId ? (remaining[0]?.id ?? null) : get().selectedRevisionId;
        set({ historyRevisions: remaining, selectedRevisionId: nextSelected });
        void db.cleanupOrphanAssets().catch(() => {});
        get().notify('已删除该历史版本');
        return true;
      } catch (error) {
        get().notify(`删除历史版本失败：${(error as Error).message}`);
        return false;
      }
    },

    async clearPageRevisions(pageId) {
      try {
        const removed = await db.clearPageRevisions(pageId);
        if (get().historyPageId === pageId) {
          set({ historyRevisions: [], selectedRevisionId: null });
        }
        const freedAssets = await db.cleanupOrphanAssets().catch(() => 0);
        get().notify(
          removed > 0
            ? (freedAssets > 0 ? `已清空 ${removed} 个历史版本，并释放 ${freedAssets} 项闲置资源` : `已清空 ${removed} 个历史版本`)
            : '当前页面没有可清空的历史版本',
        );
        return removed;
      } catch (error) {
        get().notify(`清空历史版本失败：${(error as Error).message}`);
        return 0;
      }
    },
  };
}
