import type { Block, InkStroke } from './types';

export type BlockSize = { width: number; height: number };
export type SelectionLayout = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'distribute-horizontal' | 'distribute-vertical';

/** Calculate selected block positions using measured rendered dimensions. Locked blocks anchor the layout. */
export function layoutBlocks(
  blocks: Block[],
  selectedIds: string[],
  operation: SelectionLayout,
  sizes: Record<string, BlockSize> = {},
): Block[] {
  const selected = blocks.filter((block) => selectedIds.includes(block.id) && !block.positionLocked);
  const movable = selected;
  const widthOf = (block: Block) => sizes[block.id]?.width ?? block.width;
  const heightOf = (block: Block) => sizes[block.id]?.height ?? block.height ?? 0;
  if (operation.startsWith('distribute-')) {
    if (movable.length < 3) return blocks;
    const horizontal = operation === 'distribute-horizontal';
    const ordered = [...movable].sort((a, b) => horizontal ? a.x - b.x : a.y - b.y);
    const extent = (block: Block) => horizontal ? widthOf(block) : heightOf(block);
    const start = horizontal ? ordered[0].x : ordered[0].y;
    const last = ordered[ordered.length - 1];
    const end = (horizontal ? last.x : last.y) + extent(last);
    const gap = (end - start - ordered.reduce((sum, block) => sum + extent(block), 0)) / (ordered.length - 1);
    let cursor = start;
    const positions = new Map<string, number>();
    for (const block of ordered) {
      if (!block.positionLocked) positions.set(block.id, Math.max(0, Math.round(cursor)));
      cursor += extent(block) + gap;
    }
    if (![...positions].some(([id, value]) => value !== (horizontal ? blocks.find((b) => b.id === id)!.x : blocks.find((b) => b.id === id)!.y))) return blocks;
    return blocks.map((block) => {
      const pos = positions.get(block.id);
      if (pos === undefined) return block;
      return horizontal ? { ...block, x: pos, updatedAt: Date.now() } : { ...block, y: pos, updatedAt: Date.now() };
    });
  }
  if (selected.length < 2 || movable.length === 0) return blocks;
  const minX = Math.min(...selected.map((b) => b.x));
  const maxX = Math.max(...selected.map((b) => b.x + widthOf(b)));
  const minY = Math.min(...selected.map((b) => b.y));
  const maxY = Math.max(...selected.map((b) => b.y + heightOf(b)));
  return blocks.map((block) => {
    if (!selectedIds.includes(block.id) || block.positionLocked) return block;
    let x = block.x;
    let y = block.y;
    if (operation === 'left') x = minX;
    else if (operation === 'right') x = maxX - widthOf(block);
    else if (operation === 'center') x = (minX + maxX) / 2 - widthOf(block) / 2;
    else if (operation === 'top') y = minY;
    else if (operation === 'bottom') y = maxY - heightOf(block);
    else y = (minY + maxY) / 2 - heightOf(block) / 2;
    x = Math.max(0, Math.round(x));
    y = Math.max(0, Math.round(y));
    return x === block.x && y === block.y ? block : { ...block, x, y, updatedAt: Date.now() };
  });
}

/**
 * Compute OneNote-style vertical space insertion/collapse at `splitY`:
 * unlocked blocks and overlay strokes at or below `splitY` shift together by
 * `deltaY`, clamped so nothing moves above `y = 0`.
 */
export function computeInsertSpaceShift(
  blocks: readonly Pick<Block, 'id' | 'y' | 'positionLocked'>[],
  strokes: readonly InkStroke[],
  splitY: number,
  requestedDeltaY: number,
): {
  deltaY: number;
  movedBlocks: { id: string; y: number }[];
  movedStrokeIndices: number[];
} {
  const safeSplit = Math.max(0, Math.round(splitY));
  const candidateBlocks = blocks.filter((b) => !b.positionLocked && b.y >= safeSplit);
  const movedBlockIds = new Set(candidateBlocks.map((b) => b.id));

  const strokeMinY = (stroke: InkStroke): number =>
    stroke.points.reduce((min, pt) => Math.min(min, pt[1]), Infinity);

  const movedStrokeIndices: number[] = [];
  let minTargetY = Infinity;
  for (const b of candidateBlocks) {
    minTargetY = Math.min(minTargetY, b.y);
  }
  strokes.forEach((stroke, idx) => {
    if (stroke.points.length === 0) return;
    const minY = strokeMinY(stroke);
    if (minY >= safeSplit || (stroke.anchorBlockId && movedBlockIds.has(stroke.anchorBlockId))) {
      movedStrokeIndices.push(idx);
      minTargetY = Math.min(minTargetY, minY);
    }
  });

  let deltaY = Math.round(requestedDeltaY);
  if (deltaY < 0) {
    const floorDelta = minTargetY < Infinity ? -minTargetY : -safeSplit;
    deltaY = Math.max(deltaY, -safeSplit, floorDelta);
  }

  return {
    deltaY,
    movedBlocks: candidateBlocks.map((b) => ({ id: b.id, y: Math.max(0, Math.round(b.y + deltaY)) })),
    movedStrokeIndices,
  };
}
