import { BLOCK_GAP, type Block, type BlockType } from '../../types.ts';
import type { AiSearchHit } from './retriever.ts';

export type ReflowMode = 'single-column' | 'two-column' | 'masonry';

export interface LayoutBoxSummary {
  id: string;
  type: BlockType;
  x: number;
  y: number;
  width: number;
  height: number;
  positionLocked: boolean;
  preview: string;
}

export interface LayoutOverlapPair {
  aId: string;
  bId: string;
  overlapArea: number;
}

export interface PageLayoutSummary {
  boxes: LayoutBoxSummary[];
  overlaps: LayoutOverlapPair[];
  lockedCount: number;
}

export interface ReflowUpdate {
  id: string;
  x: number;
  y: number;
  width: number;
}

export interface ReflowPlan {
  mode: ReflowMode;
  updates: ReflowUpdate[];
  skippedLockedIds: string[];
  resolvedOverlaps: number;
}

export interface PlannedBlockDraft {
  type: 'text' | 'table';
  x: number;
  y: number;
  width: number;
  html?: string;
  bg?: string | null;
  tableRows?: string[][];
}

const DEFAULT_FALLBACK_HEIGHT = 120;
const CANVAS_ORIGIN_X = 64;
const CANVAS_ORIGIN_Y = 48;
const COLUMN_GAP = 24;

function stripHtmlPreview(block: Block, maxLen = 40): string {
  if (block.type === 'image') return `[图片] ${(block.image?.caption ?? '').trim()}`.trim();
  if (block.type === 'attachment') return `[附件] ${(block.attachment?.name ?? '').trim()}`.trim();
  if (block.type === 'ink') return '[手写墨迹]';
  const raw = block.type === 'table' && block.table
    ? block.table.rows.map((r) => r.join(' ')).join(' | ')
    : (block.html ?? '');
  const text = raw.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : (text || '（空块）');
}

function resolveHeight(block: Block, measuredHeights?: Record<string, number>): number {
  const measured = measuredHeights?.[block.id];
  if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) {
    return Math.round(measured);
  }
  if (typeof block.height === 'number' && Number.isFinite(block.height) && block.height > 0) {
    return Math.round(block.height);
  }
  return DEFAULT_FALLBACK_HEIGHT;
}

function computeOverlapArea(a: LayoutBoxSummary, b: LayoutBoxSummary): number {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (ox <= 1 || oy <= 1) return 0;
  return Math.round(ox * oy);
}

/**
 * Summarizes canvas block coordinates, effective heights, locked status, and pairwise overlaps.
 */
export function getPageLayoutSummary(
  blocks: readonly Block[],
  measuredHeights?: Record<string, number>,
): PageLayoutSummary {
  const sorted = blocks.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const boxes: LayoutBoxSummary[] = sorted.map((block) => ({
    id: block.id,
    type: block.type,
    x: Math.round(block.x),
    y: Math.round(block.y),
    width: Math.max(120, Math.round(block.width)),
    height: resolveHeight(block, measuredHeights),
    positionLocked: Boolean(block.positionLocked),
    preview: stripHtmlPreview(block),
  }));

  const overlaps: LayoutOverlapPair[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const area = computeOverlapArea(boxes[i], boxes[j]);
      if (area > 0) {
        overlaps.push({ aId: boxes[i].id, bId: boxes[j].id, overlapArea: area });
      }
    }
  }

  return {
    boxes,
    overlaps,
    lockedCount: boxes.filter((b) => b.positionLocked).length,
  };
}

/**
 * Computes a clean, non-overlapping reflow plan for movable blocks.
 * Blocks with `positionLocked: true` are never moved and listed in `skippedLockedIds`.
 */
export function computeReflowLayout(
  blocks: readonly Block[],
  mode: ReflowMode,
  measuredHeights?: Record<string, number>,
  options?: { originX?: number; originY?: number; columnWidth?: number; gap?: number },
): ReflowPlan {
  const before = getPageLayoutSummary(blocks, measuredHeights);
  const originX = options?.originX ?? CANVAS_ORIGIN_X;
  const originY = options?.originY ?? CANVAS_ORIGIN_Y;
  const gap = options?.gap ?? Math.max(BLOCK_GAP, 18);

  const skippedLockedIds = before.boxes.filter((b) => b.positionLocked).map((b) => b.id);
  const movable = before.boxes.filter((b) => !b.positionLocked);
  if (!movable.length) {
    return { mode, updates: [], skippedLockedIds, resolvedOverlaps: 0 };
  }

  const updates: ReflowUpdate[] = [];
  if (mode === 'single-column') {
    const colW = options?.columnWidth ?? 760;
    let curY = originY;
    for (const box of movable) {
      updates.push({ id: box.id, x: originX, y: curY, width: colW });
      curY += box.height + gap;
    }
  } else if (mode === 'two-column') {
    const colW = options?.columnWidth ?? 390;
    const colYs = [originY, originY];
    movable.forEach((box, idx) => {
      const col = idx % 2;
      updates.push({ id: box.id, x: originX + col * (colW + COLUMN_GAP), y: colYs[col], width: colW });
      colYs[col] += box.height + gap;
    });
  } else {
    // masonry: always place the next block in the shortest column
    const colW = options?.columnWidth ?? 380;
    const colYs = [originY, originY];
    for (const box of movable) {
      const col = colYs[0] <= colYs[1] ? 0 : 1;
      updates.push({ id: box.id, x: originX + col * (colW + COLUMN_GAP), y: colYs[col], width: colW });
      colYs[col] += box.height + gap;
    }
  }

  return {
    mode,
    updates,
    skippedLockedIds,
    resolvedOverlaps: before.overlaps.length,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Generates structured canvas blocks for a cross-page overview page.
 */
export function buildOverviewPageBlocks(title: string, hits: readonly AiSearchHit[]): PlannedBlockDraft[] {
  const drafts: PlannedBlockDraft[] = [];
  const headerHtml = `<h2>${escapeHtml(title)}</h2><p>由星月笔记 AI 助手汇总 ${hits.length} 篇相关页面生成。</p>`;
  drafts.push({
    type: 'text',
    x: CANVAS_ORIGIN_X,
    y: CANVAS_ORIGIN_Y,
    width: 800,
    html: headerHtml,
    bg: 'accent',
  });

  if (hits.length > 0) {
    const tableRows: string[][] = [
      ['来源页面', '所属位置', '标签'],
      ...hits.map((h) => [
        escapeHtml(h.pageTitle),
        escapeHtml([h.notebookName, h.sectionName].filter(Boolean).join(' / ') || '未分类'),
        escapeHtml(h.tags.length ? h.tags.map((t) => `#${t}`).join(' ') : '无'),
      ]),
    ];
    drafts.push({
      type: 'table',
      x: CANVAS_ORIGIN_X,
      y: CANVAS_ORIGIN_Y + 120,
      width: 800,
      tableRows,
    });
  }

  let curY = CANVAS_ORIGIN_Y + 120 + Math.max(120, (hits.length + 1) * 40 + 40);
  const colW = 388;
  const colYs = [curY, curY];
  hits.forEach((hit, idx) => {
    const col = idx % 2;
    const body = escapeHtml(hit.snippet || '（暂无正文内容）');
    drafts.push({
      type: 'text',
      x: CANVAS_ORIGIN_X + col * (colW + COLUMN_GAP),
      y: colYs[col],
      width: colW,
      html: `<h3>${escapeHtml(hit.pageTitle)}</h3><p>${body}</p>`,
      bg: idx % 2 === 0 ? null : 'note',
    });
    colYs[col] += Math.max(140, Math.min(280, Math.ceil((hit.snippet.length + 24) / 24) * 24 + 60));
  });

  return drafts;
}
