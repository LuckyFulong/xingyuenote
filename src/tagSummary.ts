import type { Block, Notebook, Page, Section } from './types';
import { isSemanticTag, SEMANTIC_TAGS, type SemanticTag } from './semanticTags';
import { isPageLocked } from './security';

export type TagSummaryKind = SemanticTag | 'todo-open' | 'todo-done' | 'hashtag';

export interface TagSummaryEntry {
  key: string;
  kind: TagSummaryKind;
  label: string;
  blockId: string;
  pageId: string;
  sectionId: string;
  notebookId: string;
  pageTitle: string;
  crumb: string;
  text: string;
}

const HASHTAG_RE = /(?:^|[\s，。、；：(（])#([\p{L}\p{N}_-]{1,24})/gu;
const HEX_ONLY_RE = /^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function lineAroundNode(anchor: Element, root: DocumentFragment): string {
  const boundary = anchor.closest('div, p, li, td, th, blockquote, pre, h1, h2, h3, h4, h5, h6') ?? root;
  const raw = (boundary.textContent ?? '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
  return raw || '（无文字内容）';
}

export function collectTagSummary(
  blocks: Block[],
  pages: Page[],
  sections: Section[],
  notebooks: Notebook[],
  unlockedIds: readonly string[] = [],
): TagSummaryEntry[] {
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const sectionById = new Map(sections.map((s) => [s.id, s]));
  const notebookById = new Map(notebooks.map((n) => [n.id, n]));
  const result: TagSummaryEntry[] = [];

  for (const block of blocks) {
    const page = pageById.get(block.pageId);
    if (!page) continue;
    const section = sectionById.get(page.sectionId);
    if (isPageLocked(page, section, unlockedIds)) continue;
    const notebook = section && notebookById.get(section.notebookId);
    const crumb = [notebook?.name, section?.name].filter(Boolean).join(' / ');
    const fragments = block.type === 'text' ? [block.html] : block.type === 'table' ? (block.table?.rows.flat() ?? []) : [];
    let idx = 0;

    for (const html of fragments) {
      if (!html) continue;
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const root = tpl.content;

      root.querySelectorAll('.semantic-tag[data-semantic-tag]').forEach((el) => {
        const value = el.getAttribute('data-semantic-tag');
        if (!isSemanticTag(value)) return;
        const meta = SEMANTIC_TAGS[value];
        const line = lineAroundNode(el, root)
          .replace(`${meta.icon} ${meta.label}`, '')
          .trim() || meta.label;
        result.push({
          key: `${block.id}:sem:${idx++}`,
          kind: value,
          label: `${meta.icon} ${meta.label}`,
          blockId: block.id,
          pageId: page.id,
          sectionId: page.sectionId,
          notebookId: section?.notebookId ?? '',
          pageTitle: page.title || '无标题页面',
          crumb,
          text: line,
        });
      });

      root.querySelectorAll('.todo').forEach((el) => {
        const checked = el.getAttribute('data-checked') === 'true';
        const line = lineAroundNode(el, root);
        result.push({
          key: `${block.id}:todo:${idx++}`,
          kind: checked ? 'todo-done' : 'todo-open',
          label: checked ? '已完成待办' : '未完成待办',
          blockId: block.id,
          pageId: page.id,
          sectionId: page.sectionId,
          notebookId: section?.notebookId ?? '',
          pageTitle: page.title || '无标题页面',
          crumb,
          text: line,
        });
      });

      const clone = root.cloneNode(true) as DocumentFragment;
      clone.querySelectorAll('pre').forEach((pre) => pre.remove());
      const plainLines = (clone.textContent ?? '').split(/\n+/);
      for (const line of plainLines) {
        HASHTAG_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = HASHTAG_RE.exec(line)) !== null) {
          const tag = match[1];
          if (!tag || HEX_ONLY_RE.test(tag)) continue;
          result.push({
            key: `${block.id}:hash:${idx++}`,
            kind: 'hashtag',
            label: `#${tag}`,
            blockId: block.id,
            pageId: page.id,
            sectionId: page.sectionId,
            notebookId: section?.notebookId ?? '',
            pageTitle: page.title || '无标题页面',
            crumb,
            text: line.replace(/\u200b/g, '').trim(),
          });
        }
      }
    }
  }

  return result;
}
