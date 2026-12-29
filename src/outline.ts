import type { Block } from './types';

export interface OutlineEntry {
  blockId: string;
  level: number;
  label: string;
  text: string;
  /** Position of this heading inside its text block (0 for the first one). */
  index: number;
}

const HEADING_RE = /<h([1-6])[\s>]/i;

/** Heading level of a text block (first heading element wins). */
export function blockHeadingLevel(block: Block): number | null {
  if (block.type !== 'text' || !block.html) return null;
  const match = HEADING_RE.exec(block.html);
  return match ? Number(match[1]) : null;
}

/**
 * Multi-level numbering (1 / 1.1 / 1.1.1) for heading blocks.
 *
 * Blocks are ordered by canvas position, not by creation time — that is what
 * "the first heading on the page" means to someone reading a freeform canvas.
 */
export function computeOutline(blocks: Block[]): Map<string, OutlineEntry[]> {
  const map = new Map<string, OutlineEntry[]>();
  const sorted = [...blocks].sort((a, b) => a.y - b.y || a.x - b.x);
  const counters = [0, 0, 0, 0, 0, 0];

  for (const block of sorted) {
    const headings = headingItems(block);
    if (headings.length === 0) continue;
    const entries: OutlineEntry[] = [];
    headings.forEach(({ level, text }, index) => {
      counters[level - 1] += 1;
      for (let i = level; i < 6; i += 1) counters[i] = 0;
      const parts = counters.slice(0, level);
      // A page may open with an h2; skip leading empty levels so it reads "1".
      const label = parts.filter((n) => n > 0).join('.');
      if (label) entries.push({ blockId: block.id, level, label, text, index });
    });
    if (entries.length) map.set(block.id, entries);
  }

  return map;
}

export function headingItems(block: Block): { level: number; text: string }[] {
  if (block.type !== 'text' || !block.html || !HEADING_RE.test(block.html)) return [];
  if (typeof DOMParser === 'undefined') {
    return [...block.html.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi)].map((match) => ({
      level: Number(match[1]),
      text: match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() || '无标题',
    }));
  }
  const doc = new DOMParser().parseFromString(block.html, 'text/html');
  return Array.from(doc.body.querySelectorAll('h1, h2, h3, h4, h5, h6'))
    .map((heading) => ({
      level: Number(heading.tagName.slice(1)),
      text: (heading.textContent ?? '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim() || '无标题',
    }));
}

/** Heading levels in document order, so every heading in a block gets a number. */
export function headingLevels(block: Block): number[] {
  return headingItems(block).map((item) => item.level);
}

/** Flat heading list used by the outline/navigation panel. */
export function outlineEntries(blocks: Block[]): OutlineEntry[] {
  const map = computeOutline(blocks);
  return [...map.values()].flat().sort((a, b) => {
    const blockA = blocks.find((x) => x.id === a.blockId);
    const blockB = blocks.find((x) => x.id === b.blockId);
    return (blockA?.y ?? 0) - (blockB?.y ?? 0) || (blockA?.x ?? 0) - (blockB?.x ?? 0);
  });
}
