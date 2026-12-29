import type { ConnectorSide } from './types.ts';

export interface BlockRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface BezierConnectorGeometry {
  path: string;
  fromPt: Point2D;
  toPt: Point2D;
  midPt: Point2D;
  startArrowPoints: string;
  endArrowPoints: string;
}

export const CONNECTOR_SIDES: readonly ConnectorSide[] = ['top', 'right', 'bottom', 'left'];

export function getSideNormal(side: ConnectorSide): { dx: number; dy: number } {
  switch (side) {
    case 'top':
      return { dx: 0, dy: -1 };
    case 'right':
      return { dx: 1, dy: 0 };
    case 'bottom':
      return { dx: 0, dy: 1 };
    case 'left':
      return { dx: -1, dy: 0 };
  }
}

export function getAnchorPoint(rect: BlockRect, side: ConnectorSide): Point2D {
  switch (side) {
    case 'top':
      return { x: rect.x + rect.width / 2, y: rect.y };
    case 'right':
      return { x: rect.x + rect.width, y: rect.y + rect.height / 2 };
    case 'bottom':
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height };
    case 'left':
      return { x: rect.x, y: rect.y + rect.height / 2 };
  }
}

export function inferOppositeSide(fromPt: Point2D, toPt: Point2D): ConnectorSide {
  const dx = toPt.x - fromPt.x;
  const dy = toPt.y - fromPt.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? 'left' : 'right';
  }
  return dy >= 0 ? 'top' : 'bottom';
}

function buildArrowTriangle(tip: Point2D, dirX: number, dirY: number, length = 10, halfWidth = 4.6): string {
  const mag = Math.hypot(dirX, dirY) || 1;
  const ux = dirX / mag;
  const uy = dirY / mag;
  const baseX = tip.x - ux * length;
  const baseY = tip.y - uy * length;
  const px = -uy * halfWidth;
  const py = ux * halfWidth;
  const x1 = (baseX + px).toFixed(1);
  const y1 = (baseY + py).toFixed(1);
  const x2 = (baseX - px).toFixed(1);
  const y2 = (baseY - py).toFixed(1);
  return `${tip.x.toFixed(1)},${tip.y.toFixed(1)} ${x1},${y1} ${x2},${y2}`;
}

export function computeBezierConnector(
  fromPt: Point2D,
  fromSide: ConnectorSide,
  toPt: Point2D,
  toSide: ConnectorSide,
  options?: { startArrow?: boolean; endArrow?: boolean },
): BezierConnectorGeometry {
  const n1 = getSideNormal(fromSide);
  const n2 = getSideNormal(toSide);
  const dist = Math.hypot(toPt.x - fromPt.x, toPt.y - fromPt.y);
  const offset = Math.max(36, Math.min(180, dist * 0.42));

  const c1: Point2D = { x: fromPt.x + n1.dx * offset, y: fromPt.y + n1.dy * offset };
  const c2: Point2D = { x: toPt.x + n2.dx * offset, y: toPt.y + n2.dy * offset };

  // Trim curve tips slightly when an arrowhead is present so the stroke doesn't poke past the triangle tip.
  const trimStart = options?.startArrow ? 6 : 0;
  const trimEnd = options?.endArrow ? 6 : 0;

  const startDirX = c1.x - fromPt.x;
  const startDirY = c1.y - fromPt.y;
  const startMag = Math.hypot(startDirX, startDirY) || 1;
  const p0: Point2D = {
    x: fromPt.x + (startDirX / startMag) * trimStart,
    y: fromPt.y + (startDirY / startMag) * trimStart,
  };

  const endDirX = toPt.x - c2.x;
  const endDirY = toPt.y - c2.y;
  const endMag = Math.hypot(endDirX, endDirY) || 1;
  const p3: Point2D = {
    x: toPt.x - (endDirX / endMag) * trimEnd,
    y: toPt.y - (endDirY / endMag) * trimEnd,
  };

  const path = `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${c1.x.toFixed(1)} ${c1.y.toFixed(1)}, ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}, ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`;

  // Exact cubic Bezier midpoint at t = 0.5
  const midPt: Point2D = {
    x: 0.125 * fromPt.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * toPt.x,
    y: 0.125 * fromPt.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * toPt.y,
  };

  // Arrow at `fromPt` points opposite to outgoing normal (into the source block)
  const startArrowPoints = buildArrowTriangle(fromPt, -startDirX, -startDirY);
  // Arrow at `toPt` points along incoming tangent (into the target block)
  const endArrowPoints = buildArrowTriangle(toPt, endDirX, endDirY);

  return {
    path,
    fromPt,
    toPt,
    midPt,
    startArrowPoints,
    endArrowPoints,
  };
}

export interface SnapAnchorMatch {
  blockId: string;
  side: ConnectorSide;
  point: Point2D;
}

export function findNearestBlockAnchor(
  rects: readonly BlockRect[],
  point: Point2D,
  excludeBlockId: string,
  snapRadius = 34,
): SnapAnchorMatch | null {
  let best: (SnapAnchorMatch & { dist: number }) | null = null;

  for (const rect of rects) {
    if (rect.id === excludeBlockId) continue;

    // 1. Check direct proximity to any of the 4 anchor points
    for (const side of CONNECTOR_SIDES) {
      const anchor = getAnchorPoint(rect, side);
      const dist = Math.hypot(point.x - anchor.x, point.y - anchor.y);
      if (dist <= snapRadius && (!best || dist < best.dist)) {
        best = { blockId: rect.id, side, point: anchor, dist };
      }
    }

    // 2. If cursor is inside (or within 10px of) the block body, snap to its closest edge
    const pad = 10;
    if (
      point.x >= rect.x - pad
      && point.x <= rect.x + rect.width + pad
      && point.y >= rect.y - pad
      && point.y <= rect.y + rect.height + pad
    ) {
      for (const side of CONNECTOR_SIDES) {
        const anchor = getAnchorPoint(rect, side);
        const dist = Math.hypot(point.x - anchor.x, point.y - anchor.y);
        if (!best || dist < best.dist) {
          best = { blockId: rect.id, side, point: anchor, dist };
        }
      }
    }
  }

  return best ? { blockId: best.blockId, side: best.side, point: best.point } : null;
}
