import type { Block, Notebook, Page, Section } from '../../types.ts';
import { buildPageContextWithImages, createAiImageRegistry } from './imageContext.ts';
import { findDuplicatesAndOrphans } from './organizer.ts';
import { searchNotesForAi } from './retriever.ts';
import { aiMarkdownToNoteHtml, planAppendToPage } from './writeback.ts';

export interface McpServerStatus {
  enabled: boolean;
  allowWrite: boolean;
  running: boolean;
  port: number | null;
  endpoint: string | null;
  token: string;
  lastError: string | null;
  lastRequestAt: number | null;
  lastToolName: string | null;
  pendingCount: number;
}

export interface PendingMcpRequest {
  requestId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  allowWrite: boolean;
}

export interface McpToolExecResult {
  isError: boolean;
  text: string;
}

export interface McpStoreAdapter {
  getSnapshot: () => {
    ready: boolean;
    demoMode: boolean;
    notebooks: readonly Notebook[];
    sections: readonly Section[];
    pages: readonly Page[];
    blocks: readonly Block[];
    unlockedIds: readonly string[];
    currentNotebookId: string | null;
    currentSectionId: string | null;
    currentPageId: string | null;
  };
  ensureAllBlocksLoaded: () => Promise<void>;
  blockToPlainText: (block: Block) => string;
  createSection: (name: string, options?: { silent?: boolean; skipDefaultPage?: boolean; notebookId?: string }) => string | null | undefined;
  renameSection: (id: string, name: string) => void;
  reorderSections: (notebookId: string, orderedSectionIds: string[]) => boolean;
  renamePage: (id: string, title: string) => void;
  movePagesToSection: (ids: string[], targetSectionId: string) => number;
  applySectionPageStructure: (
    sectionId: string,
    entries: Array<{ pageId: string; parentId: string | null; order: number }>,
  ) => boolean;
  updatePageTags: (pageIds: string[], tags: string[], mode: 'add' | 'remove' | 'set') => number;
  createPage: (sectionId?: string, title?: string) => string | null | undefined;
  addTextBlock: (
    pageId: string,
    x: number,
    y: number,
    html: string,
    options?: { focus?: boolean; precisePosition?: boolean; history?: boolean; width?: number },
  ) => string | null | undefined;
  deletePages: (ids: string[]) => Promise<unknown>;
  notify: (msg: string) => void;
}

const WRITE_TOOLS = new Set([
  'create_section',
  'rename_section',
  'reorder_sections',
  'rename_page',
  'move_pages',
  'organize_section_tree',
  'update_page_tags',
  'create_page',
  'append_to_page',
  'trash_pages',
]);

export function isMcpWriteTool(name: string): boolean {
  return WRITE_TOOLS.has(name);
}

function isSecLocked(sec: Section | undefined, unlocked: ReadonlySet<string>): boolean {
  return Boolean(sec?.lockHash && !unlocked.has(sec.id));
}

function isPgLocked(pg: Page, sec: Section | undefined, unlocked: ReadonlySet<string>): boolean {
  return Boolean(isSecLocked(sec, unlocked) || (pg.lockHash && !unlocked.has(pg.id)));
}

function okJson(payload: unknown): McpToolExecResult {
  return { isError: false, text: JSON.stringify(payload, null, 2) };
}

function errText(message: string): McpToolExecResult {
  return { isError: true, text: message };
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
}

/**
 * Pure, testable dispatcher executing a single MCP tool call against the note store.
 * Enforces double defense-in-depth for read-only mode and fail-closed encrypted privacy.
 */
export async function executeMcpToolCall(
  req: PendingMcpRequest,
  api: McpStoreAdapter,
): Promise<McpToolExecResult> {
  const args = req.arguments && typeof req.arguments === 'object' ? req.arguments : {};
  const tool = req.toolName;

  if (isMcpWriteTool(tool) && !req.allowWrite) {
    return errText('当前本地 MCP 通道处于「仅只读模式」，拒绝执行写入或目录修改操作。');
  }

  // Ensure lazy-loaded blocks are hydrated before search/read/health tools run
  if (
    tool === 'search_notes'
    || tool === 'read_page'
    || tool === 'analyze_library_health'
    || (tool === 'list_pages' && args.includeExcerpt === true)
    || tool === 'append_to_page'
  ) {
    await api.ensureAllBlocksLoaded();
  }

  const snap = api.getSnapshot();
  if (!snap.ready) {
    return errText('星月笔记尚未完成初始化，请稍后重试。');
  }
  if (snap.demoMode && isMcpWriteTool(tool)) {
    return errText('当前处于演示模式，不允许通过 MCP 修改数据。');
  }

  const unlocked = new Set(snap.unlockedIds);
  const secMap = new Map(snap.sections.map((s) => [s.id, s]));
  const pageMap = new Map(snap.pages.map((p) => [p.id, p]));
  const unlockedPages = snap.pages.filter((p) => !isPgLocked(p, secMap.get(p.sectionId), unlocked));

  switch (tool) {
    case 'list_workspace': {
      const notebooks = [...snap.notebooks]
        .sort((a, b) => a.order - b.order)
        .map((nb) => {
          const secs = snap.sections
            .filter((s) => s.notebookId === nb.id)
            .sort((a, b) => a.order - b.order)
            .map((s) => {
              const locked = isSecLocked(s, unlocked);
              const secPages = snap.pages.filter((p) => p.sectionId === s.id);
              return {
                id: s.id,
                name: s.name,
                order: s.order,
                locked,
                pageCount: secPages.length,
              };
            });
          return {
            id: nb.id,
            name: nb.name,
            order: nb.order,
            sections: secs,
          };
        });
      const curPage = snap.currentPageId ? pageMap.get(snap.currentPageId) : undefined;
      const curPageSafe = curPage && !isPgLocked(curPage, secMap.get(curPage.sectionId), unlocked);
      return okJson({
        currentNotebookId: snap.currentNotebookId,
        currentSectionId: snap.currentSectionId,
        currentPageId: curPageSafe ? curPage?.id ?? null : null,
        currentPageTitle: curPageSafe ? curPage?.title ?? null : null,
        allowWrite: req.allowWrite,
        notebooks,
      });
    }

    case 'list_pages': {
      const filterNb = asString(args.notebookId);
      const filterSec = asString(args.sectionId);
      const filterTag = asString(args.tag).toLowerCase();
      const includeExcerpt = args.includeExcerpt === true;

      if (filterSec) {
        const sec = secMap.get(filterSec);
        if (!sec) return errText(`未找到分节：${filterSec}`);
        if (isSecLocked(sec, unlocked)) return errText('该分节受密码保护且处于锁定状态，拒绝读取。');
      }

      const list = unlockedPages
        .filter((p) => {
          const sec = secMap.get(p.sectionId);
          if (filterSec && p.sectionId !== filterSec) return false;
          if (filterNb && sec?.notebookId !== filterNb) return false;
          if (filterTag && !(p.tags ?? []).some((t) => t.toLowerCase() === filterTag)) return false;
          return true;
        })
        .sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.order - b.order);

      const blocksByPage = new Map<string, Block[]>();
      if (includeExcerpt) {
        for (const b of snap.blocks) {
          const arr = blocksByPage.get(b.pageId);
          if (arr) arr.push(b);
          else blocksByPage.set(b.pageId, [b]);
        }
      }

      return okJson({
        total: list.length,
        pages: list.map((p) => {
          const sec = secMap.get(p.sectionId);
          const item: Record<string, unknown> = {
            pageId: p.id,
            title: p.title || '无标题页面',
            sectionId: p.sectionId,
            sectionName: sec?.name ?? '',
            notebookId: sec?.notebookId ?? '',
            parentId: p.parentId ?? null,
            order: p.order,
            pinned: Boolean(p.pinned),
            tags: p.tags ?? [],
            updatedAt: p.updatedAt,
          };
          if (includeExcerpt) {
            const txt = (blocksByPage.get(p.id) ?? [])
              .slice()
              .sort((a, b) => (a.y - b.y) || (a.x - b.x))
              .map((b) => api.blockToPlainText(b).trim())
              .filter(Boolean)
              .join(' ')
              .slice(0, 120);
            item.excerpt = txt;
          }
          return item;
        }),
      });
    }

    case 'search_notes': {
      const query = asString(args.query);
      if (!query) return errText('请提供检索关键词 query。');
      const filterNb = asString(args.notebookId);
      const filterSec = asString(args.sectionId);
      const rawLimit = typeof args.limit === 'number' ? Math.round(args.limit) : 8;
      const limit = Math.max(1, Math.min(20, rawLimit));

      const scope = filterSec ? 'section' : filterNb ? 'notebook' : 'all';
      const hits = searchNotesForAi({
        query,
        scope,
        notebooks: snap.notebooks,
        sections: snap.sections,
        pages: snap.pages,
        blocks: snap.blocks,
        currentPageId: snap.currentPageId,
        currentSectionId: filterSec || snap.currentSectionId,
        currentNotebookId: filterNb || snap.currentNotebookId,
        unlockedIds: snap.unlockedIds,
        topK: limit,
        maxSnippetChars: 600,
        blockToPlainText: api.blockToPlainText,
      });

      return okJson({
        query,
        count: hits.length,
        hits: hits.map((h) => ({
          pageId: h.pageId,
          pageTitle: h.pageTitle,
          sectionId: h.sectionId,
          sectionName: h.sectionName,
          notebookName: h.notebookName,
          tags: h.tags,
          score: Number(h.score.toFixed(3)),
          snippet: h.snippet,
        })),
      });
    }

    case 'read_page': {
      const pageId = asString(args.pageId);
      if (!pageId) return errText('请提供 pageId。');
      const page = pageMap.get(pageId);
      if (!page) return errText(`未找到页面：${pageId}`);
      const sec = secMap.get(page.sectionId);
      if (isPgLocked(page, sec, unlocked)) {
        return errText('该页面或其所在分节受密码保护且处于锁定状态，拒绝读取内容。');
      }

      const rawMax = typeof args.maxChars === 'number' ? Math.round(args.maxChars) : 16000;
      const maxChars = Math.max(500, Math.min(40000, rawMax));
      const registry = createAiImageRegistry();
      const ctx = buildPageContextWithImages({
        page,
        blocks: snap.blocks,
        registry,
        maxChars,
      });

      return okJson({
        pageId: page.id,
        title: page.title || '无标题页面',
        sectionId: page.sectionId,
        sectionName: sec?.name ?? '',
        notebookId: sec?.notebookId ?? '',
        parentId: page.parentId ?? null,
        order: page.order,
        pinned: Boolean(page.pinned),
        tags: page.tags ?? [],
        updatedAt: page.updatedAt,
        truncated: ctx.truncated,
        content: ctx.text,
        images: registry.anchors.map((a) => ({
          token: a.token,
          caption: a.caption,
          ocrExcerpt: a.ocrText.slice(0, 200),
          sourceKind: a.sourceKind,
        })),
      });
    }

    case 'analyze_library_health': {
      const report = findDuplicatesAndOrphans({
        sections: snap.sections,
        pages: snap.pages,
        blocks: snap.blocks,
        unlockedIds: snap.unlockedIds,
        blockToPlainText: api.blockToPlainText,
      });
      return okJson({
        scannedCount: report.scannedCount,
        skippedLockedCount: report.skippedLockedCount,
        untitledPages: report.untitledPages.slice(0, 40),
        emptyPages: report.emptyPages.slice(0, 40),
        untaggedPages: report.untaggedPages.slice(0, 40),
        longPages: report.longPages.slice(0, 20),
        duplicateGroups: report.duplicateGroups.slice(0, 20),
      });
    }

    case 'create_section': {
      const name = asString(args.name).slice(0, 48);
      if (!name) return errText('分节名称不能为空。');
      const notebookId = asString(args.notebookId) || snap.currentNotebookId || undefined;
      if (notebookId && !snap.notebooks.some((n) => n.id === notebookId)) {
        return errText(`未找到笔记本：${notebookId}`);
      }
      const newSecId = api.createSection(name, { silent: true, skipDefaultPage: true, notebookId });
      if (!newSecId) return errText('创建分节失败。');
      api.notify(`MCP 已新建分节「${name}」`);
      return okJson({ ok: true, sectionId: newSecId, name, notebookId: notebookId ?? snap.currentNotebookId });
    }

    case 'rename_section': {
      const sectionId = asString(args.sectionId);
      const newName = asString(args.newName).slice(0, 48);
      if (!sectionId || !newName) return errText('请提供 sectionId 和 newName。');
      const sec = secMap.get(sectionId);
      if (!sec) return errText(`未找到分节：${sectionId}`);
      if (isSecLocked(sec, unlocked)) return errText('分节受密码保护，拒绝重命名。');
      const oldName = sec.name;
      api.renameSection(sectionId, newName);
      api.notify(`MCP 已重命名分节「${oldName}」→「${newName}」`);
      return okJson({ ok: true, sectionId, oldName, newName });
    }

    case 'reorder_sections': {
      const notebookId = asString(args.notebookId) || snap.currentNotebookId || '';
      const orderedSectionIds = asStringArray(args.orderedSectionIds);
      if (!notebookId || orderedSectionIds.length < 2) {
        return errText('请提供有效的 notebookId 和至少 2 个分节 ID。');
      }
      const changed = api.reorderSections(notebookId, orderedSectionIds);
      if (changed) api.notify('MCP 已重排笔记本分节顺序');
      return okJson({ ok: true, changed, notebookId, orderedSectionIds });
    }

    case 'rename_page': {
      const pageId = asString(args.pageId);
      const newTitle = asString(args.newTitle).slice(0, 120);
      if (!pageId || !newTitle) return errText('请提供 pageId 和 newTitle。');
      const page = pageMap.get(pageId);
      if (!page) return errText(`未找到页面：${pageId}`);
      if (isPgLocked(page, secMap.get(page.sectionId), unlocked)) {
        return errText('页面或其分节受密码保护，拒绝重命名。');
      }
      const oldTitle = page.title;
      api.renamePage(pageId, newTitle);
      api.notify(`MCP 已重命名页面《${oldTitle || '无标题'}》→《${newTitle}》`);
      return okJson({ ok: true, pageId, oldTitle, newTitle });
    }

    case 'move_pages': {
      const pageIds = asStringArray(args.pageIds);
      const targetSectionId = asString(args.targetSectionId);
      if (pageIds.length === 0 || !targetSectionId) {
        return errText('请提供 pageIds 和 targetSectionId。');
      }
      const targetSec = secMap.get(targetSectionId);
      if (!targetSec) return errText(`未找到目标分节：${targetSectionId}`);
      if (isSecLocked(targetSec, unlocked)) return errText('目标分节受密码保护，拒绝移入。');

      const safeIds = pageIds.filter((pid) => {
        const pg = pageMap.get(pid);
        return Boolean(pg && !isPgLocked(pg, secMap.get(pg.sectionId), unlocked));
      });
      if (safeIds.length === 0) return errText('没有可移动的未锁定页面。');

      const moved = api.movePagesToSection(safeIds, targetSectionId);
      if (moved > 0) api.notify(`MCP 已移动 ${moved} 篇笔记到「${targetSec.name}」`);
      return okJson({ ok: true, movedCount: moved, targetSectionId, targetSectionName: targetSec.name });
    }

    case 'organize_section_tree': {
      const sectionId = asString(args.sectionId);
      const rawPages = Array.isArray(args.pages) ? args.pages : [];
      if (!sectionId || rawPages.length === 0) {
        return errText('请提供 sectionId 和非空 pages 数组。');
      }
      const sec = secMap.get(sectionId);
      if (!sec) return errText(`未找到分节：${sectionId}`);
      if (isSecLocked(sec, unlocked)) return errText('该分节受密码保护，拒绝整理目录结构。');

      const siblingCounters = new Map<string, number>();
      const entries: Array<{ pageId: string; parentId: string | null; order: number }> = [];
      for (const item of rawPages) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as { pageId?: unknown; parentId?: unknown };
        const pageId = asString(rec.pageId);
        if (!pageId) continue;
        const parentId = typeof rec.parentId === 'string' && rec.parentId.trim() ? rec.parentId.trim() : null;
        const key = parentId ?? '__root__';
        const ord = (siblingCounters.get(key) ?? 0) + 1;
        siblingCounters.set(key, ord);
        entries.push({ pageId, parentId, order: ord });
      }
      if (entries.length === 0) return errText('未解析到有效的页面目录项。');

      const changed = api.applySectionPageStructure(sectionId, entries);
      if (changed) api.notify(`MCP 已整理分节「${sec.name}」的页面排序与父子层级`);
      return okJson({ ok: true, changed, sectionId, sectionName: sec.name, appliedCount: entries.length });
    }

    case 'update_page_tags': {
      const pageIds = asStringArray(args.pageIds);
      const tags = asStringArray(args.tags);
      const rawMode = asString(args.mode);
      const mode: 'add' | 'remove' | 'set' = rawMode === 'remove' || rawMode === 'set' ? rawMode : 'add';
      if (pageIds.length === 0) return errText('请提供至少一个 pageId。');
      const safeIds = pageIds.filter((pid) => {
        const pg = pageMap.get(pid);
        return Boolean(pg && !isPgLocked(pg, secMap.get(pg.sectionId), unlocked));
      });
      if (safeIds.length === 0) return errText('没有可修改标签的未锁定页面。');
      const changed = api.updatePageTags(safeIds, tags, mode);
      if (changed > 0) api.notify(`MCP 已更新 ${changed} 篇笔记标签`);
      return okJson({ ok: true, updatedCount: changed, mode, tags });
    }

    case 'create_page': {
      const title = asString(args.title).slice(0, 120);
      if (!title) return errText('页面标题不能为空。');
      const sectionId = asString(args.sectionId) || snap.currentSectionId || undefined;
      if (sectionId) {
        const sec = secMap.get(sectionId);
        if (!sec) return errText(`未找到分节：${sectionId}`);
        if (isSecLocked(sec, unlocked)) return errText('目标分节受密码保护，拒绝新建页面。');
      }
      const markdown = typeof args.markdown === 'string' ? args.markdown : '';
      const tags = asStringArray(args.tags);

      const pageId = api.createPage(sectionId, title);
      if (!pageId) return errText('新建页面失败。');
      if (markdown.trim()) {
        const html = aiMarkdownToNoteHtml(markdown, unlockedPages);
        api.addTextBlock(pageId, 64, 48, html, {
          focus: false,
          precisePosition: true,
          history: false,
          width: 760,
        });
      }
      if (tags.length > 0) {
        api.updatePageTags([pageId], tags, 'add');
      }
      api.notify(`MCP 已新建页面《${title}》`);
      return okJson({ ok: true, pageId, title, sectionId: sectionId ?? snap.currentSectionId });
    }

    case 'append_to_page': {
      const pageId = asString(args.pageId);
      const markdown = typeof args.markdown === 'string' ? args.markdown.trim() : '';
      if (!pageId || !markdown) return errText('请提供 pageId 和非空 markdown 内容。');
      const page = pageMap.get(pageId);
      if (!page) return errText(`未找到页面：${pageId}`);
      if (isPgLocked(page, secMap.get(page.sectionId), unlocked)) {
        return errText('目标页面或其分节受密码保护，拒绝追加内容。');
      }
      const pageBlocks = snap.blocks.filter((b) => b.pageId === pageId);
      const html = aiMarkdownToNoteHtml(markdown, unlockedPages);
      const plan = planAppendToPage(pageBlocks, html);
      const blockId = api.addTextBlock(pageId, plan.x, plan.y, plan.html, {
        focus: false,
        precisePosition: true,
        history: false,
        width: plan.width,
      });
      if (!blockId) return errText('追加内容块失败。');
      api.notify(`MCP 已向《${page.title || '无标题'}》底部追加内容`);
      return okJson({ ok: true, pageId, blockId });
    }

    case 'trash_pages': {
      const pageIds = asStringArray(args.pageIds);
      if (pageIds.length === 0) return errText('请提供要移入回收站的 pageIds。');
      const safeIds = pageIds.filter((pid) => {
        const pg = pageMap.get(pid);
        return Boolean(pg && !isPgLocked(pg, secMap.get(pg.sectionId), unlocked));
      });
      if (safeIds.length === 0) return errText('没有可移入回收站的未锁定页面。');
      await api.deletePages(safeIds);
      api.notify(`MCP 已将 ${safeIds.length} 篇页面移入回收站（可随时恢复）`);
      return okJson({ ok: true, trashedCount: safeIds.length, pageIds: safeIds });
    }

    default:
      return errText(`未知的 MCP 工具：${tool}`);
  }
}

/**
 * Generates standard Streamable HTTP MCP client config JSON ready to paste into
 * Antigravity, Cursor, Cherry Studio, VS Code, or Claude-compatible MCP clients.
 */
export function buildMcpClientConfigJson(endpoint: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        xingyuenote: {
          url: endpoint,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
}
