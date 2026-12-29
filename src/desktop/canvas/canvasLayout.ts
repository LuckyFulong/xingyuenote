import { BLOCK_GAP } from '../../types';
import type { Box } from '../../utils';

export const SNAP = 7;
export const MARQUEE_MIN_DRAG = 5;

export interface TrackedBox extends Box {
  id: string;
  positionLocked?: boolean;
}

/**
 * When a box grows, the boxes below it are pushed down so nothing overlaps —
 * OneNote's behaviour, and the difference between "a pile of boxes" and "a
 * page". Only boxes that really sit under it and share horizontal space move.
 */
export function computeAvoidance(boxes: TrackedBox[], grownIds: string[]): { id: string; y: number }[] {
  const byId = new Map(boxes.map((box) => [box.id, { ...box }]));
  const visited = new Set<string>();
  const queue = grownIds.filter((id) => byId.has(id));
  const moved: { id: string; y: number }[] = [];

  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (visited.has(id)) continue;
    visited.add(id);

    const anchor = byId.get(id);
    if (!anchor) continue;
    const limit = anchor.y + anchor.h + BLOCK_GAP;

    for (const other of byId.values()) {
      if (other.id === id || other.positionLocked || visited.has(other.id)) continue;
      // Only boxes below, and only ones that are actually in the way.
      if (other.y <= anchor.y) continue;
      if (other.y >= limit) continue;
      const horizontalOverlap =
        Math.min(anchor.x + anchor.w, other.x + other.w) - Math.max(anchor.x, other.x);
      if (horizontalOverlap < Math.min(anchor.w, other.w) * 0.25) continue;

      const y = Math.round(limit);
      if (y === other.y) continue;
      other.y = y;
      moved.push({ id: other.id, y });
      queue.push(other.id);
    }
  }

  return moved;
}

export function snapBox(
  moving: Box,
  others: TrackedBox[],
): { dx: number; dy: number; guideX: number | null; guideY: number | null } {
  let dx = 0;
  let dy = 0;
  let guideX: number | null = null;
  let guideY: number | null = null;
  let bestX = SNAP;
  let bestY = SNAP;

  const left = moving.x;
  const right = moving.x + moving.w;
  const top = moving.y;

  for (const other of others) {
    for (const target of [other.x, other.x + other.w]) {
      const toLeft = Math.abs(left - target);
      if (toLeft < bestX) {
        bestX = toLeft;
        dx = target - left;
        guideX = target;
      }
      const toRight = Math.abs(right - target);
      if (toRight < bestX) {
        bestX = toRight;
        dx = target - right;
        guideX = target;
      }
    }
    for (const target of [other.y, other.y + other.h]) {
      const distance = Math.abs(top - target);
      if (distance < bestY) {
        bestY = distance;
        dy = target - top;
        guideY = target;
      }
    }
  }

  return { dx, dy, guideX, guideY };
}
