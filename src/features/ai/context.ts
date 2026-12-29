import type { Block, Page, Section } from '../../types';
import type { AiNoteContext } from './types';

export interface ExtractAiContextInput {
  page: Page | undefined;
  section?: Section;
  blocks: readonly Block[];
  selectedBlockIds?: readonly string[];
  selectedText?: string;
  unlockedIds?: readonly string[];
  maxChars?: number;
  blockToPlainText?: (block: Block) => string;
}

function defaultBlockPlainText(block: Block): string {
  if (block.type === 'image') return (block.image?.caption ?? '').trim();
  if (block.type === 'attachment') return (block.attachment?.name ?? '').trim();
  if (block.type === 'ink') return '';
  const rawHtml = block.type === 'table' && block.table
    ? block.table.rows.map((row) => row.join(' ')).join('\n')
    : (block.html ?? '');
  return rawHtml
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts bounded plain-text context from a page for AI commands.
 * Locked pages and sections fail closed and never expose body content.
 */
export function extractAiPageContext({
  page,
  section,
  blocks,
  selectedBlockIds = [],
  selectedText,
  unlockedIds = [],
  maxChars = 12000,
  blockToPlainText = defaultBlockPlainText,
}: ExtractAiContextInput): AiNoteContext {
  if (!page) {
    return { pageId: '', pageTitle: '', text: '', blockIds: [], truncated: false, locked: false };
  }

  const unlocked = new Set(unlockedIds);
  const locked = Boolean((section?.lockHash && !unlocked.has(section.id)) || (page.lockHash && !unlocked.has(page.id)));
  if (locked) {
    return {
      pageId: page.id,
      pageTitle: page.title,
      text: '',
      blockIds: [],
      truncated: false,
      locked: true,
    };
  }

  const selectedSet = new Set(selectedBlockIds);
  const pageBlocks = blocks
    .filter((b) => b.pageId === page.id)
    .sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const scopedBlocks = selectedSet.size > 0
    ? pageBlocks.filter((b) => selectedSet.has(b.id))
    : pageBlocks;

  const parts: string[] = [];
  const blockIds: string[] = [];
  let length = 0;
  let truncated = false;

  for (const block of scopedBlocks) {
    const chunk = blockToPlainText(block).trim();
    if (!chunk) continue;
    if (length + chunk.length > maxChars) {
      const remaining = Math.max(0, maxChars - length);
      if (remaining > 0) parts.push(chunk.slice(0, remaining));
      blockIds.push(block.id);
      truncated = true;
      break;
    }
    parts.push(chunk);
    blockIds.push(block.id);
    length += chunk.length + 1;
  }

  return {
    pageId: page.id,
    pageTitle: page.title,
    text: parts.join('\n'),
    ...(selectedText?.trim() ? { selectedText: selectedText.trim() } : {}),
    blockIds,
    truncated,
    locked: false,
  };
}
