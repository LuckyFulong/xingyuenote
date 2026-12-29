import { buildZipBlob } from './zip.ts';
import { buildNotebookHtml, buildPageExportHtml, exportPageHtml, exportStamp, missingAssetsForExport, printPage } from './export.ts';
import { createMarkdownBundleCollector, exportPageMarkdownPackage, renderPageMarkdownBody } from './markdownExport.ts';
import { buildDocx } from './wordExport.ts';
import { isPageLocked } from './security.ts';
import { useStore } from './store.ts';
import { download, downloadBlob } from './utils.ts';
import { confirmDialog } from './shared/ui/ConfirmDialog.tsx';
import type { Notebook, Page, Section } from './types.ts';

export type ExportScope = 'page' | 'pages' | 'section' | 'notebook' | 'all';
export type ExportFormat = 'markdown' | 'word' | 'html' | 'pdf';
export type ExportLayout = 'tree' | 'merged';

export interface ExportOptions {
  layout?: ExportLayout;
  numberPrefix?: boolean;
  includeFrontmatter?: boolean;
  skipLocked?: boolean;
}

export interface ScopedExportTarget {
  scope: ExportScope;
  format: ExportFormat;
  pageId?: string;
  pageIds?: string[];
  sectionId?: string;
  notebookId?: string;
  options?: ExportOptions;
}

import {
  buildStaticHtmlIndex,
  buildYamlFrontmatter,
  dedupeExportName,
  formatOrderPrefix,
  safeExportName,
  type HtmlTreeIndexNode,
} from './exportHelpers.ts';

export { buildStaticHtmlIndex, buildYamlFrontmatter, dedupeExportName, formatOrderPrefix, safeExportName };

const enc = new TextEncoder();

interface ExportGroup {
  notebook: Notebook;
  sections: Array<{
    section: Section;
    pages: Page[];
  }>;
}

function buildExportGroups(
  target: ScopedExportTarget,
  state: { notebooks: Notebook[]; sections: Section[]; pages: Page[]; currentNotebookId: string | null; currentSectionId: string | null; currentPageId: string | null },
): { groups: ExportGroup[]; bundleName: string; allTargetPages: Page[] } {
  const sortedNotebooks = [...state.notebooks].sort((a, b) => a.order - b.order);
  const sortedSections = [...state.sections].sort((a, b) => a.order - b.order);
  const sortedPages = [...state.pages].sort((a, b) => a.order - b.order);

  if (target.scope === 'page') {
    const page = sortedPages.find((p) => p.id === (target.pageId ?? state.currentPageId));
    if (!page) return { groups: [], bundleName: '页面', allTargetPages: [] };
    const section = sortedSections.find((s) => s.id === page.sectionId);
    const notebook = sortedNotebooks.find((n) => n.id === section?.notebookId) ?? sortedNotebooks[0];
    if (!section || !notebook) return { groups: [], bundleName: safeExportName(page.title), allTargetPages: [] };
    return {
      groups: [{ notebook, sections: [{ section, pages: [page] }] }],
      bundleName: safeExportName(page.title),
      allTargetPages: [page],
    };
  }

  if (target.scope === 'pages') {
    const idSet = new Set(target.pageIds ?? []);
    const picked = sortedPages.filter((p) => idSet.has(p.id));
    if (picked.length === 0) return { groups: [], bundleName: '已选页面', allTargetPages: [] };
    const groups: ExportGroup[] = [];
    for (const nb of sortedNotebooks) {
      const nbSecs: ExportGroup['sections'] = [];
      for (const sec of sortedSections.filter((s) => s.notebookId === nb.id)) {
        const secPages = picked.filter((p) => p.sectionId === sec.id);
        if (secPages.length > 0) nbSecs.push({ section: sec, pages: secPages });
      }
      if (nbSecs.length > 0) groups.push({ notebook: nb, sections: nbSecs });
    }
    const label = picked.length === 1 ? safeExportName(picked[0].title) : `已选${picked.length}页`;
    return { groups, bundleName: label, allTargetPages: picked };
  }

  if (target.scope === 'section') {
    const section = sortedSections.find((s) => s.id === (target.sectionId ?? state.currentSectionId));
    if (!section) return { groups: [], bundleName: '分节', allTargetPages: [] };
    const notebook = sortedNotebooks.find((n) => n.id === section.notebookId) ?? sortedNotebooks[0];
    const pages = sortedPages.filter((p) => p.sectionId === section.id);
    if (!notebook || pages.length === 0) return { groups: [], bundleName: safeExportName(section.name), allTargetPages: [] };
    return {
      groups: [{ notebook, sections: [{ section, pages }] }],
      bundleName: `${safeExportName(notebook.name)}-${safeExportName(section.name)}`,
      allTargetPages: pages,
    };
  }

  if (target.scope === 'notebook') {
    const notebook = sortedNotebooks.find((n) => n.id === (target.notebookId ?? state.currentNotebookId));
    if (!notebook) return { groups: [], bundleName: '笔记本', allTargetPages: [] };
    const nbSecs: ExportGroup['sections'] = [];
    const allTargetPages: Page[] = [];
    for (const sec of sortedSections.filter((s) => s.notebookId === notebook.id)) {
      const pages = sortedPages.filter((p) => p.sectionId === sec.id);
      if (pages.length > 0) {
        nbSecs.push({ section: sec, pages });
        allTargetPages.push(...pages);
      }
    }
    return {
      groups: nbSecs.length > 0 ? [{ notebook, sections: nbSecs }] : [],
      bundleName: safeExportName(notebook.name),
      allTargetPages,
    };
  }

  // scope === 'all'
  const groups: ExportGroup[] = [];
  const allTargetPages: Page[] = [];
  for (const nb of sortedNotebooks) {
    const nbSecs: ExportGroup['sections'] = [];
    for (const sec of sortedSections.filter((s) => s.notebookId === nb.id)) {
      const pages = sortedPages.filter((p) => p.sectionId === sec.id);
      if (pages.length > 0) {
        nbSecs.push({ section: sec, pages });
        allTargetPages.push(...pages);
      }
    }
    if (nbSecs.length > 0) groups.push({ notebook: nb, sections: nbSecs });
  }
  return { groups, bundleName: `星月笔记-全部笔记本`, allTargetPages };
}

function filterGroupsByAllowedPages(groups: ExportGroup[], allowed: Set<string>): ExportGroup[] {
  const out: ExportGroup[] = [];
  for (const g of groups) {
    const secs = g.sections
      .map((s) => ({ section: s.section, pages: s.pages.filter((p) => allowed.has(p.id)) }))
      .filter((s) => s.pages.length > 0);
    if (secs.length > 0) out.push({ notebook: g.notebook, sections: secs });
  }
  return out;
}

export async function runScopedExport(
  target: ScopedExportTarget,
): Promise<{ exported: boolean; savedPath?: string | null; pageCount: number }> {
  const store = useStore.getState();
  await store.ensureAllBlocksLoaded();
  const latest = useStore.getState();

  const { groups: rawGroups, bundleName, allTargetPages } = buildExportGroups(target, latest);
  if (allTargetPages.length === 0) {
    latest.notify('当前所选范围内没有可导出的页面');
    return { exported: false, pageCount: 0 };
  }

  const sectionById = new Map(latest.sections.map((s) => [s.id, s]));
  const lockedPages = allTargetPages.filter((p) => isPageLocked(p, sectionById.get(p.sectionId), latest.unlockedIds));
  let exportablePages = allTargetPages;

  if (lockedPages.length > 0) {
    if (allTargetPages.length === lockedPages.length) {
      latest.notify(`导出已取消：所选 ${lockedPages.length} 个页面均受密码保护，请先解锁后再导出`);
      return { exported: false, pageCount: 0 };
    }
    if (!target.options?.skipLocked) {
      const skip = await confirmDialog({
        title: '包含加密页面',
        message: `所选范围中有 ${lockedPages.length} 个未解锁的加密页面。是否跳过加密页面，导出其余 ${allTargetPages.length - lockedPages.length} 个页面？`,
        confirmLabel: '跳过并继续导出',
      });
      if (!skip) return { exported: false, pageCount: 0 };
    }
    const lockedSet = new Set(lockedPages.map((p) => p.id));
    exportablePages = allTargetPages.filter((p) => !lockedSet.has(p.id));
  }

  const allowedSet = new Set(exportablePages.map((p) => p.id));
  const groups = filterGroupsByAllowedPages(rawGroups, allowedSet);
  const relevantBlocks = latest.blocks.filter((b) => allowedSet.has(b.pageId));

  try {
    const missing = await missingAssetsForExport(relevantBlocks);
    if (missing.length > 0) {
      latest.notify(`导出已取消：有 ${missing.length} 个图片或附件资源缺失，请先修复后再导出`);
      return { exported: false, pageCount: 0 };
    }
  } catch {
    /* Let export surface storage errors if any. */
  }

  const layout: ExportLayout = target.options?.layout ?? 'tree';
  const numberPrefix = target.options?.numberPrefix ?? true;
  const includeFrontmatter = target.options?.includeFrontmatter ?? true;
  const stamp = exportStamp();

  // Single page shortcut (or PDF print)
  if (target.format === 'pdf') {
    const page = exportablePages[0];
    await printPage(page);
    return { exported: true, pageCount: 1 };
  }

  if (exportablePages.length === 1 && target.scope === 'page') {
    const page = exportablePages[0];
    const group = groups[0];
    const sec = group.sections[0].section;
    const nb = group.notebook;
    const pageBlocks = relevantBlocks.filter((b) => b.pageId === page.id);

    if (target.format === 'html') {
      const prefix = [nb.name, sec.name].filter(Boolean).map((p) => safeExportName(p)).join('-');
      if (page.id === latest.currentPageId && typeof document !== 'undefined' && document.querySelector('.canvas-surface')) {
        const { filename, html } = await exportPageHtml(page, pageBlocks);
        const saved = await download(`${prefix ? `${prefix}-` : ''}${filename}`, html, 'text/html;charset=utf-8');
        latest.notify(saved ? `已保存到：${saved}` : `已导出 HTML：${page.title}`);
        return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: 1 };
      }
      const { html } = await buildNotebookHtml({
        notebook: nb,
        sections: [sec],
        pages: [page],
        blocks: pageBlocks,
      });
      const saved = await download(`${prefix ? `${prefix}-` : ''}${safeExportName(page.title)}-${stamp}.html`, html, 'text/html;charset=utf-8');
      latest.notify(saved ? `已保存到：${saved}` : `已导出 HTML：${page.title}`);
      return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: 1 };
    }
    if (target.format === 'word') {
      const blob = await buildDocx({
        notebook: nb,
        sections: [sec],
        pages: [page],
        blocks: pageBlocks,
        pageId: page.id,
      });
      const name = [nb.name, sec.name, page.title].filter(Boolean).map((p) => safeExportName(p)).join('-');
      const saved = await downloadBlob(`${name}-${stamp}.docx`, blob);
      latest.notify(saved ? `已保存到：${saved}` : `已导出 Word：${page.title}`);
      return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: 1 };
    }
    // Single-page Markdown
    if (includeFrontmatter) {
      const collector = await createMarkdownBundleCollector();
      await collector.collectPageAssets(page, pageBlocks);
      const body = renderPageMarkdownBody(page, pageBlocks, collector.ctx);
      const md = `${buildYamlFrontmatter(page, sec.name, nb.name)}# ${page.title || '未命名页面'}\n\n${body}\n`;
      if (collector.zipEntries.length === 0) {
        const saved = await download(`${safeExportName(page.title)}.md`, md, 'text/markdown;charset=utf-8');
        latest.notify(saved ? `已保存到：${saved}` : `已导出 Markdown：${page.title}`);
        return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: 1 };
      }
      const zipBlob = buildZipBlob([
        { name: `${safeExportName(page.title)}.md`, data: enc.encode(md) },
        ...collector.zipEntries,
      ]);
      const saved = await downloadBlob(`${safeExportName(page.title)}-markdown.zip`, zipBlob);
      latest.notify(saved ? `已保存到：${saved}` : `已导出 Markdown 压缩包：${page.title}`);
      return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: 1 };
    }
    const pkg = await exportPageMarkdownPackage(page, pageBlocks);
    const saved = await downloadBlob(pkg.filename, pkg.blob);
    latest.notify(saved ? `已保存到：${saved}` : `已导出 Markdown：${page.title}`);
    return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: 1 };
  }

  // Multi-page MERGED single-file mode (explicitly requested)
  if (layout === 'merged') {
    const primaryNb = groups[0].notebook;
    const flatSections = groups.length === 1
      ? groups[0].sections.map((s) => s.section)
      : groups.flatMap((g) => g.sections.map((s) => ({
          ...s.section,
          notebookId: primaryNb.id,
          name: `${g.notebook.name} / ${s.section.name}`,
        }))).map((sec, idx) => ({ ...sec, order: idx }));
    const flatPages = groups.flatMap((g) => g.sections.flatMap((s) => s.pages));

    if (target.format === 'html') {
      const { html } = await buildNotebookHtml({
        notebook: groups.length === 1 ? primaryNb : { ...primaryNb, name: bundleName },
        sections: flatSections,
        pages: flatPages,
        blocks: relevantBlocks,
      });
      const saved = await download(`${bundleName}-${stamp}.html`, html, 'text/html;charset=utf-8');
      latest.notify(saved ? `已合并导出 ${flatPages.length} 页到：${saved}` : `已合并导出 ${flatPages.length} 页 HTML`);
      return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: flatPages.length };
    }

    if (target.format === 'word') {
      const blob = await buildDocx({
        notebook: groups.length === 1 ? primaryNb : { ...primaryNb, name: bundleName },
        sections: flatSections,
        pages: flatPages,
        blocks: relevantBlocks,
      });
      const saved = await downloadBlob(`${bundleName}-${stamp}.docx`, blob);
      latest.notify(saved ? `已合并导出 ${flatPages.length} 页到：${saved}` : `已合并导出 ${flatPages.length} 页 Word`);
      return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: flatPages.length };
    }

    // Merged Markdown
    const collector = await createMarkdownBundleCollector();
    for (const p of flatPages) {
      await collector.collectPageAssets(p, relevantBlocks.filter((b) => b.pageId === p.id));
    }
    const parts: string[] = [`# ${bundleName}`];
    for (const g of groups) {
      if (groups.length > 1) parts.push(`## ${g.notebook.name}`);
      for (const s of g.sections) {
        parts.push(`${groups.length > 1 ? '###' : '##'} ${s.section.name}`);
        for (const p of s.pages) {
          parts.push(`${groups.length > 1 ? '####' : '###'} ${p.title || '未命名页面'}`);
          const body = renderPageMarkdownBody(p, relevantBlocks.filter((b) => b.pageId === p.id), collector.ctx);
          if (body) parts.push(body);
        }
      }
    }
    const md = `${parts.join('\n\n')}\n`;
    if (collector.zipEntries.length === 0) {
      const saved = await download(`${bundleName}-${stamp}.md`, md, 'text/markdown;charset=utf-8');
      latest.notify(saved ? `已合并导出 ${flatPages.length} 页到：${saved}` : `已合并导出 ${flatPages.length} 页 Markdown`);
      return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: flatPages.length };
    }
    const zipBlob = buildZipBlob([
      { name: `${bundleName}.md`, data: enc.encode(md) },
      ...collector.zipEntries,
    ]);
    const saved = await downloadBlob(`${bundleName}-markdown-${stamp}.zip`, zipBlob);
    latest.notify(saved ? `已合并导出 ${flatPages.length} 页到：${saved}` : `已合并导出 ${flatPages.length} 页 Markdown`);
    return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: flatPages.length };
  }

  // Multi-page TREE mode (default): every page is its own file inside Notebook/Section/ hierarchy!
  const includeNotebookDir = groups.length > 1 || target.scope === 'notebook' || target.scope === 'all';
  const includeSectionDir = includeNotebookDir || groups[0].sections.length > 1 || target.scope === 'section';
  const depth = (includeNotebookDir ? 1 : 0) + (includeSectionDir ? 1 : 0);
  const relativeAssetPrefix = '../'.repeat(depth);

  const zipEntries: Array<{ name: string; data: Uint8Array }> = [];
  const usedNbDirs = new Set<string>();

  if (target.format === 'markdown') {
    const collector = await createMarkdownBundleCollector();
    for (const p of exportablePages) {
      await collector.collectPageAssets(p, relevantBlocks.filter((b) => b.pageId === p.id));
    }
    const scopedCtx = collector.createScopedCtx(relativeAssetPrefix);

    groups.forEach((g, nbIdx) => {
      const nbDir = includeNotebookDir
        ? dedupeExportName(
            `${formatOrderPrefix(nbIdx, groups.length, numberPrefix)}${safeExportName(g.notebook.name, '笔记本')}`,
            '',
            usedNbDirs,
          )
        : '';
      const usedSecDirs = new Set<string>();
      g.sections.forEach((s, secIdx) => {
        const secDir = includeSectionDir
          ? dedupeExportName(
              `${formatOrderPrefix(secIdx, g.sections.length, numberPrefix)}${safeExportName(s.section.name, '分节')}`,
              '',
              usedSecDirs,
            )
          : '';
        const usedFiles = new Set<string>();
        s.pages.forEach((p, pageIdx) => {
          const fileName = dedupeExportName(
            `${formatOrderPrefix(pageIdx, s.pages.length, numberPrefix)}${safeExportName(p.title, '未命名页面')}`,
            'md',
            usedFiles,
          );
          const pageBlocks = relevantBlocks.filter((b) => b.pageId === p.id);
          const body = renderPageMarkdownBody(p, pageBlocks, scopedCtx);
          const fm = includeFrontmatter ? buildYamlFrontmatter(p, s.section.name, g.notebook.name) : '';
          const md = `${fm}# ${p.title || '未命名页面'}\n\n${body}\n`;
          const fullPath = [nbDir, secDir, fileName].filter(Boolean).join('/');
          zipEntries.push({ name: fullPath, data: enc.encode(md) });
        });
      });
    });

    zipEntries.push(...collector.zipEntries);
    const zipBlob = buildZipBlob(zipEntries);
    const saved = await downloadBlob(`${bundleName}-markdown-${stamp}.zip`, zipBlob);
    latest.notify(saved ? `已按层级导出 ${exportablePages.length} 篇 Markdown 到：${saved}` : `已按层级导出 ${exportablePages.length} 篇 Markdown`);
    return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: exportablePages.length };
  }

  if (target.format === 'word') {
    for (let nbIdx = 0; nbIdx < groups.length; nbIdx += 1) {
      const g = groups[nbIdx];
      const nbDir = includeNotebookDir
        ? dedupeExportName(
            `${formatOrderPrefix(nbIdx, groups.length, numberPrefix)}${safeExportName(g.notebook.name, '笔记本')}`,
            '',
            usedNbDirs,
          )
        : '';
      const usedSecDirs = new Set<string>();
      for (let secIdx = 0; secIdx < g.sections.length; secIdx += 1) {
        const s = g.sections[secIdx];
        const secDir = includeSectionDir
          ? dedupeExportName(
              `${formatOrderPrefix(secIdx, g.sections.length, numberPrefix)}${safeExportName(s.section.name, '分节')}`,
              '',
              usedSecDirs,
            )
          : '';
        const usedFiles = new Set<string>();
        for (let pageIdx = 0; pageIdx < s.pages.length; pageIdx += 1) {
          const p = s.pages[pageIdx];
          const fileName = dedupeExportName(
            `${formatOrderPrefix(pageIdx, s.pages.length, numberPrefix)}${safeExportName(p.title, '未命名页面')}`,
            'docx',
            usedFiles,
          );
          const pageBlocks = relevantBlocks.filter((b) => b.pageId === p.id);
          const docxBlob = await buildDocx({
            notebook: g.notebook,
            sections: [s.section],
            pages: [p],
            blocks: pageBlocks,
            pageId: p.id,
          });
          const fullPath = [nbDir, secDir, fileName].filter(Boolean).join('/');
          zipEntries.push({ name: fullPath, data: new Uint8Array(await docxBlob.arrayBuffer()) });
        }
      }
    }

    const zipBlob = buildZipBlob(zipEntries);
    const saved = await downloadBlob(`${bundleName}-word-${stamp}.zip`, zipBlob);
    latest.notify(saved ? `已按层级导出 ${exportablePages.length} 份 Word 到：${saved}` : `已按层级导出 ${exportablePages.length} 份 Word`);
    return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: exportablePages.length };
  }

  // HTML tree + offline index.html knowledge base!
  const indexTree: HtmlTreeIndexNode[] = [];
  for (let nbIdx = 0; nbIdx < groups.length; nbIdx += 1) {
    const g = groups[nbIdx];
    const nbDir = includeNotebookDir
      ? dedupeExportName(
          `${formatOrderPrefix(nbIdx, groups.length, numberPrefix)}${safeExportName(g.notebook.name, '笔记本')}`,
          '',
          usedNbDirs,
        )
      : '';
    const usedSecDirs = new Set<string>();
    const nbIndexSections: HtmlTreeIndexNode['sections'] = [];
    for (let secIdx = 0; secIdx < g.sections.length; secIdx += 1) {
      const s = g.sections[secIdx];
      const secDir = includeSectionDir
        ? dedupeExportName(
            `${formatOrderPrefix(secIdx, g.sections.length, numberPrefix)}${safeExportName(s.section.name, '分节')}`,
            '',
            usedSecDirs,
          )
        : '';
      const usedFiles = new Set<string>();
      const secIndexPages: HtmlTreeIndexNode['sections'][number]['pages'] = [];
      for (let pageIdx = 0; pageIdx < s.pages.length; pageIdx += 1) {
        const p = s.pages[pageIdx];
        const fileName = dedupeExportName(
          `${formatOrderPrefix(pageIdx, s.pages.length, numberPrefix)}${safeExportName(p.title, '未命名页面')}`,
          'html',
          usedFiles,
        );
        const html = await buildPageExportHtml(p);
        const fullPath = [nbDir, secDir, fileName].filter(Boolean).join('/');
        zipEntries.push({ name: fullPath, data: enc.encode(html) });
        secIndexPages.push({ title: p.title || '未命名页面', href: fullPath, updatedAt: p.updatedAt });
      }
      nbIndexSections.push({ sectionName: s.section.name, pages: secIndexPages });
    }
    indexTree.push({ notebookName: g.notebook.name, sections: nbIndexSections });
  }

  const indexHtml = buildStaticHtmlIndex(bundleName, indexTree);
  zipEntries.unshift({ name: 'index.html', data: enc.encode(indexHtml) });
  const zipBlob = buildZipBlob(zipEntries);
  const saved = await downloadBlob(`${bundleName}-html-${stamp}.zip`, zipBlob);
  latest.notify(saved ? `已导出 ${exportablePages.length} 页离线 HTML 知识库到：${saved}` : `已导出 ${exportablePages.length} 页离线 HTML 知识库`);
  return { exported: true, savedPath: typeof saved === 'string' ? saved : null, pageCount: exportablePages.length };
}
