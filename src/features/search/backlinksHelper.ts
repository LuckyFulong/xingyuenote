import { isPageLocked } from '../../security.ts';
import type { Block, Page, Section } from '../../types.ts';

export interface BacklinkEntry {
  page: Page;
  blockId: string;
  excerpt: string;
  locked: boolean;
}

const ENTITY_MAP: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

function stripTagsToText(html: string): string {
  return html
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (m) => ENTITY_MAP[m] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts a compact context snippet (~80 chars) surrounding the `<a ... data-page-id="targetId">...</a>` link.
 */
export function extractLinkContextExcerpt(html: string, targetPageId: string, maxLen = 84): string {
  const token = `data-page-id="${targetPageId}"`;
  const tokenPos = html.indexOf(token);
  if (tokenPos < 0) return '';

  const openTagStart = html.lastIndexOf('<a', tokenPos);
  const closeTagEnd = html.indexOf('</a>', tokenPos);
  if (openTagStart < 0 || closeTagEnd < 0) {
    const plain = stripTagsToText(html);
    return plain.length > maxLen ? `${plain.slice(0, maxLen - 1)}…` : plain;
  }

  const before = stripTagsToText(html.slice(0, openTagStart));
  const anchorText = stripTagsToText(html.slice(openTagStart, closeTagEnd + 4));
  const after = stripTagsToText(html.slice(closeTagEnd + 4));

  const combined = [before, anchorText, after].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  if (combined.length <= maxLen) return combined;

  const anchorStart = before ? before.length + 1 : 0;
  const halfBudget = Math.max(18, Math.floor((maxLen - anchorText.length) / 2));
  const start = Math.max(0, anchorStart - halfBudget);
  const end = Math.min(combined.length, anchorStart + anchorText.length + halfBudget);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < combined.length ? '…' : '';
  return `${prefix}${combined.slice(start, end).trim()}${suffix}`;
}

/**
 * Finds all pages linking to `currentPageId`, along with the citing block id and context excerpt.
 * Locked source pages are fail-closed: their body excerpt is hidden until unlocked.
 */
export function extractBacklinkEntries(
  currentPageId: string | null,
  pages: readonly Page[],
  sections: readonly Section[],
  blocks: readonly Block[],
  unlockedIds: readonly string[],
): BacklinkEntry[] {
  if (!currentPageId) return [];
  const token = `data-page-id="${currentPageId}"`;
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const sectionById = new Map(sections.map((s) => [s.id, s]));
  const seenPages = new Set<string>();
  const entries: BacklinkEntry[] = [];

  for (const block of blocks) {
    if (block.pageId === currentPageId || seenPages.has(block.pageId)) continue;
    const html =
      block.type === 'table' && block.table
        ? block.table.rows.map((row) => row.join(' ')).join(' ')
        : block.html;
    if (!html || !html.includes(token)) continue;
    const page = pageById.get(block.pageId);
    if (!page) continue;
    seenPages.add(page.id);
    const section = sectionById.get(page.sectionId);
    const locked = isPageLocked(page, section, unlockedIds);
    entries.push({
      page,
      blockId: block.id,
      excerpt: locked ? '已锁定页面，解锁后可查看引用上下文' : extractLinkContextExcerpt(html, currentPageId),
      locked,
    });
  }
  return entries;
}
