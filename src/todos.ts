import type { Block, Notebook, Page, Section } from './types';

export interface TodoEntry {
  key: string;
  blockId: string;
  pageId: string;
  title: string;
  crumb: string;
  text: string;
  checked: boolean;
}

/** Read the stored editor HTML without changing or rendering it. */
export function collectTodos(blocks: Block[], pages: Page[], sections: Section[], notebooks: Notebook[]): TodoEntry[] {
  const pageById = new Map(pages.map((page) => [page.id, page]));
  const sectionById = new Map(sections.map((section) => [section.id, section]));
  const notebookById = new Map(notebooks.map((notebook) => [notebook.id, notebook]));
  const result: TodoEntry[] = [];
  for (const block of blocks) {
    const page = pageById.get(block.pageId);
    if (!page) continue;
    const section = sectionById.get(page.sectionId);
    const notebook = section && notebookById.get(section.notebookId);
    const fragments = block.type === 'text' ? [block.html] : block.type === 'table' ? (block.table?.rows.flat() ?? []) : [];
    let index = 0;
    for (const html of fragments) {
      if (!html.includes('todo')) continue;
      // Template contents are inert: resources in stored HTML are not fetched.
      const template = document.createElement('template');
      template.innerHTML = html;
      const root = template.content;
      root.querySelectorAll('.todo').forEach((todo) => {
        const boundary = todo.closest('div, p, li, td, th, blockquote, pre, h1, h2, h3, h4, h5, h6') ?? root;
        const walker = document.createTreeWalker(boundary, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        walker.currentNode = todo;
        let text = '';
        let node: Node | null;
        while ((node = walker.nextNode())) {
          if (todo.contains(node)) continue;
          if (node.nodeType === Node.ELEMENT_NODE) {
            const element = node as Element;
            if (element.matches('.todo, br, div, p, li, tr, td, th, blockquote, pre, h1, h2, h3, h4, h5, h6')) break;
          } else {
            text += node.textContent ?? '';
          }
        }
        result.push({
          key: `${block.id}:${index++}`, blockId: block.id, pageId: page.id,
          title: page.title || '无标题页面',
          crumb: [notebook?.name, section?.name].filter(Boolean).join(' / '),
          text: text.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim() || '（空待办）',
          checked: todo.getAttribute('data-checked') === 'true',
        });
      });
    }
  }
  return result;
}
