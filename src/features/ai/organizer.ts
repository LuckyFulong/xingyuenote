import type { Block, Page, Section } from '../../types.ts';
import { tokenizeForBm25 } from './retriever.ts';

export interface DuplicateGroup {
  reason: string;
  similarity: number;
  pages: { id: string; title: string; sectionId: string }[];
}

export interface LibraryHealthReport {
  scannedCount: number;
  skippedLockedCount: number;
  untitledPages: { id: string; title: string; sectionId: string }[];
  emptyPages: { id: string; title: string; sectionId: string }[];
  untaggedPages: { id: string; title: string; sectionId: string }[];
  longPages: { id: string; title: string; sectionId: string; blockCount: number; charCount: number }[];
  duplicateGroups: DuplicateGroup[];
}

const UNTITLED_RE = /^(无标题页面?|未命名(页面)?|new page|untitled)$/i;

function isPageOrSectionLocked(page: Page, section: Section | undefined, unlocked: Set<string>): boolean {
  return Boolean((section?.lockHash && !unlocked.has(section.id)) || (page.lockHash && !unlocked.has(page.id)));
}

function defaultBlockText(block: Block): string {
  if (block.type === 'image') return (block.image?.caption ?? '').trim();
  if (block.type === 'attachment') return (block.attachment?.name ?? '').trim();
  if (block.type === 'ink') return 'ink';
  const raw = block.type === 'table' && block.table
    ? block.table.rows.map((r) => r.join(' ')).join(' ')
    : (block.html ?? '');
  return raw.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) {
    if (b.has(t)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Scans unlocked pages for duplicates, untitled pages, empty pages, untagged pages, and overly long pages.
 * Locked pages and sections fail closed and are never inspected.
 */
export function findDuplicatesAndOrphans({
  sections,
  pages,
  blocks,
  unlockedIds = [],
  longBlockThreshold = 6,
  longCharThreshold = 1800,
  similarityThreshold = 0.65,
  blockToPlainText = defaultBlockText,
}: {
  sections: readonly Section[];
  pages: readonly Page[];
  blocks: readonly Block[];
  unlockedIds?: readonly string[];
  longBlockThreshold?: number;
  longCharThreshold?: number;
  similarityThreshold?: number;
  blockToPlainText?: (block: Block) => string;
}): LibraryHealthReport {
  const unlocked = new Set(unlockedIds);
  const sectionMap = new Map(sections.map((s) => [s.id, s]));
  const blocksByPage = new Map<string, Block[]>();
  for (const b of blocks) {
    const list = blocksByPage.get(b.pageId);
    if (list) list.push(b);
    else blocksByPage.set(b.pageId, [b]);
  }

  let skippedLockedCount = 0;
  const untitledPages: LibraryHealthReport['untitledPages'] = [];
  const emptyPages: LibraryHealthReport['emptyPages'] = [];
  const untaggedPages: LibraryHealthReport['untaggedPages'] = [];
  const longPages: LibraryHealthReport['longPages'] = [];
  const signatures: { page: Page; normTitle: string; tokens: Set<string>; textLen: number }[] = [];

  for (const page of pages) {
    const section = sectionMap.get(page.sectionId);
    if (isPageOrSectionLocked(page, section, unlocked)) {
      skippedLockedCount += 1;
      continue;
    }

    const trimmedTitle = page.title.trim();
    if (!trimmedTitle || UNTITLED_RE.test(trimmedTitle)) {
      untitledPages.push({ id: page.id, title: page.title, sectionId: page.sectionId });
    }

    const pageBlocks = blocksByPage.get(page.id) ?? [];
    const texts = pageBlocks.map((b) => blockToPlainText(b).trim()).filter(Boolean);
    const charCount = texts.join('').length;

    if (texts.length === 0) {
      emptyPages.push({ id: page.id, title: page.title, sectionId: page.sectionId });
    }
    if (!page.tags || page.tags.length === 0) {
      untaggedPages.push({ id: page.id, title: page.title, sectionId: page.sectionId });
    }
    if (pageBlocks.length >= longBlockThreshold || charCount >= longCharThreshold) {
      longPages.push({
        id: page.id,
        title: page.title,
        sectionId: page.sectionId,
        blockCount: pageBlocks.length,
        charCount,
      });
    }

    const normTitle = trimmedTitle.toLowerCase().replace(/\s+/g, '');
    const tokens = new Set(tokenizeForBm25(`${page.title} ${texts.join(' ')}`));
    signatures.push({ page, normTitle, tokens, textLen: charCount });
  }

  const duplicateGroups: DuplicateGroup[] = [];
  const seenPairs = new Set<string>();
  for (let i = 0; i < signatures.length; i++) {
    for (let j = i + 1; j < signatures.length; j++) {
      const a = signatures[i];
      const b = signatures[j];
      const pairKey = `${a.page.id}|${b.page.id}`;
      if (seenPairs.has(pairKey)) continue;

      const sameTitle = a.normTitle.length > 0 && !UNTITLED_RE.test(a.page.title.trim()) && a.normTitle === b.normTitle;
      const sim = (a.textLen >= 10 && b.textLen >= 10) ? jaccard(a.tokens, b.tokens) : 0;

      if (sameTitle || sim >= similarityThreshold) {
        seenPairs.add(pairKey);
        duplicateGroups.push({
          reason: sameTitle ? '标题相同' : '内容高度相似',
          similarity: sameTitle ? 1 : Number(sim.toFixed(2)),
          pages: [
            { id: a.page.id, title: a.page.title, sectionId: a.page.sectionId },
            { id: b.page.id, title: b.page.title, sectionId: b.page.sectionId },
          ],
        });
      }
    }
  }

  return {
    scannedCount: signatures.length,
    skippedLockedCount,
    untitledPages,
    emptyPages,
    untaggedPages,
    longPages,
    duplicateGroups,
  };
}
