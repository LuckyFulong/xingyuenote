import type { Block, Page, TrashItem } from './types';

export interface HistoryEntry {
  pageId: string;
  blocks: Block[];
  label: string;
  /** Page metadata (title/date) before the edit, so rename/date edits undo too. */
  page?: Page;
  /** Cross-page blocks updated alongside a page rename, so undo/redo keeps internal link labels in sync. */
  linkedBlocks?: Block[];
  /** Trash rows created by this edit (currently block deletion). */
  trashAdded?: string[];
  /** Trash rows removed while undoing the edit, kept so redo can put them back. */
  trashRemoved?: TrashItem[];
}

export function cloneBlock(block: Block): Block {
  return {
    ...block,
    table: block.table
      ? {
          ...block.table,
          rows: block.table.rows.map((row) => [...row]),
          colWidths: [...block.table.colWidths],
          spans: block.table.spans ? structuredClone(block.table.spans) : undefined,
          cellBg: block.table.cellBg ? { ...block.table.cellBg } : undefined,
          rowHeights: block.table.rowHeights ? [...block.table.rowHeights] : undefined,
          cellAlign: block.table.cellAlign ? structuredClone(block.table.cellAlign) : undefined,
          border: block.table.border ? { ...block.table.border } : undefined,
        }
      : null,
    image: block.image
      ? { ...block.image, crop: block.image.crop ? { ...block.image.crop } : undefined }
      : (block.image ?? null),
    attachment: block.attachment ? { ...block.attachment } : (block.attachment ?? null),
    ink: block.ink
      ? {
          ...block.ink,
          strokes: block.ink.strokes.map((s) => ({
            ...s,
            points: s.points.map((pt) => [...pt] as [number, number]),
            ...(s.pressures ? { pressures: [...s.pressures] } : {}),
          })),
        }
      : (block.ink ?? null),
  };
}

export function cloneBlocks(blocks: Block[]): Block[] {
  return blocks.map(cloneBlock);
}

/** Snapshots kept in memory; each holds one page's blocks. */
export const HISTORY_LIMIT = 60;

/** Approximate memory budget for retained undo/redo snapshots (16 MiB). */
export const HISTORY_BYTE_BUDGET = 16 * 1024 * 1024;

/** Consecutive edits with the same label inside this window merge into one step. */
export const MERGE_WINDOW_MS = 600;

export function estimateHistoryEntryBytes(entry: HistoryEntry): number {
  let bytes = 256;
  for (const b of entry.blocks) {
    bytes += 200 + (b.html?.length ?? 0) * 2;
    if (b.table) {
      for (const row of b.table.rows) {
        for (const cell of row) bytes += cell.length * 2 + 16;
      }
    }
    if (b.ink) {
      for (const s of b.ink.strokes) {
        bytes += 64 + s.points.length * 16 + (s.pressures ? s.pressures.length * 8 : 0);
      }
    }
  }
  if (entry.page?.overlayStrokes) {
    for (const s of entry.page.overlayStrokes) {
      bytes += 64 + s.points.length * 16 + (s.pressures ? s.pressures.length * 8 : 0);
    }
  }
  return bytes;
}

export function trimHistoryStack(
  stack: readonly HistoryEntry[],
  maxCount = HISTORY_LIMIT,
  maxBytes = HISTORY_BYTE_BUDGET,
): HistoryEntry[] {
  const sliced = stack.slice(-maxCount);
  if (sliced.length <= 3) return sliced;
  let total = 0;
  let keepFrom = sliced.length - 1;
  for (let i = sliced.length - 1; i >= 0; i -= 1) {
    const size = estimateHistoryEntryBytes(sliced[i]);
    if (total + size > maxBytes && sliced.length - i > 3) break;
    total += size;
    keepFrom = i;
  }
  return sliced.slice(keepFrom);
}
