import type { Block, InkStroke } from './types.ts';

/** Quadratic midpoint Bezier SVG path for smooth freehand pen & highlighter strokes. */
export function smoothStrokeSvgPath(points: readonly [number, number][]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const [x, y] = points[0];
    return `M ${x.toFixed(1)} ${y.toFixed(1)} L ${(x + 0.1).toFixed(1)} ${(y + 0.1).toFixed(1)}`;
  }
  if (points.length === 2) {
    const [[x0, y0], [x1, y1]] = points;
    return `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  const parts: string[] = [`M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`];
  for (let i = 1; i < points.length - 1; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    parts.push(`Q ${x1.toFixed(1)} ${y1.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`);
  }
  const last = points[points.length - 1];
  parts.push(`L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`);
  return parts.join(' ');
}

export function hasDynamicPressure(stroke: InkStroke): boolean {
  const p = stroke.pressures;
  if (!p || p.length !== stroke.points.length || p.length < 2) return false;
  let min = 1;
  let max = 0;
  for (const v of p) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return max - min > 0.08;
}

export function pressureWidthAt(baseWidth: number, pressure: number): number {
  const clamped = Math.max(0.15, Math.min(1, pressure));
  return Math.max(0.8, baseWidth * (0.45 + clamped * 1.1));
}

export function arrowHeadPoints(from: [number, number], to: [number, number], size: number): string {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const a1 = angle - Math.PI / 6;
  const a2 = angle + Math.PI / 6;
  const x1 = to[0] - size * Math.cos(a1);
  const y1 = to[1] - size * Math.sin(a1);
  const x2 = to[0] - size * Math.cos(a2);
  const y2 = to[1] - size * Math.sin(a2);
  return `${x1.toFixed(1)},${y1.toFixed(1)} ${to[0].toFixed(1)},${to[1].toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

export function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function hitStroke(stroke: InkStroke, x: number, y: number, radius = 14): boolean {
  const pts = stroke.points;
  if (pts.length === 0) return false;
  if (stroke.tool === 'rect' && pts.length >= 2) {
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    const left = Math.min(x0, x1);
    const right = Math.max(x0, x1);
    const top = Math.min(y0, y1);
    const bottom = Math.max(y0, y1);
    return (
      distanceToSegment(x, y, left, top, right, top) <= radius
      || distanceToSegment(x, y, right, top, right, bottom) <= radius
      || distanceToSegment(x, y, right, bottom, left, bottom) <= radius
      || distanceToSegment(x, y, left, bottom, left, top) <= radius
    );
  }
  if (stroke.tool === 'ellipse' && pts.length >= 2) {
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const rx = Math.max(4, Math.abs(x1 - x0) / 2);
    const ry = Math.max(4, Math.abs(y1 - y0) / 2);
    const nx = (x - cx) / rx;
    const ny = (y - cy) / ry;
    const dist = Math.hypot(nx, ny);
    const tol = radius / Math.min(rx, ry);
    return Math.abs(dist - 1) <= tol + 0.15;
  }
  if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= radius;
  for (let i = 1; i < pts.length; i++) {
    if (distanceToSegment(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= radius) return true;
  }
  return false;
}

export function hitStrokeIndex(strokes: readonly InkStroke[], x: number, y: number, radius = 12): number {
  for (let i = strokes.length - 1; i >= 0; i--) {
    if (hitStroke(strokes[i], x, y, radius)) return i;
  }
  return -1;
}

export function strokeBounds(stroke: InkStroke): { minX: number; minY: number; maxX: number; maxY: number } {
  const pts = stroke.points;
  if (pts.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function strokesBoundingBox(
  strokes: readonly InkStroke[],
  indices: readonly number[],
): { x: number; y: number; w: number; h: number } | null {
  if (indices.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const idx of indices) {
    const s = strokes[idx];
    if (!s || s.points.length === 0) continue;
    const b = strokeBounds(s);
    const pad = (s.tool === 'highlighter' ? s.width * 1.75 : s.width / 2) + 2;
    if (b.minX - pad < minX) minX = b.minX - pad;
    if (b.minY - pad < minY) minY = b.minY - pad;
    if (b.maxX + pad > maxX) maxX = b.maxX + pad;
    if (b.maxY + pad > maxY) maxY = b.maxY + pad;
  }
  if (!Number.isFinite(minX)) return null;
  return {
    x: minX,
    y: minY,
    w: Math.max(12, maxX - minX),
    h: Math.max(12, maxY - minY),
  };
}

export function strokeIntersectsBox(
  stroke: InkStroke,
  box: { x: number; y: number; w: number; h: number },
): boolean {
  if (stroke.points.length === 0) return false;
  const b = strokeBounds(stroke);
  const bx2 = box.x + box.w;
  const by2 = box.y + box.h;
  if (b.maxX < box.x || b.minX > bx2 || b.maxY < box.y || b.minY > by2) return false;
  if (stroke.tool === 'rect' || stroke.tool === 'ellipse') return true;
  if (stroke.points.some(([px, py]) => px >= box.x && px <= bx2 && py >= box.y && py <= by2)) return true;
  // Also catch segments crossing straight through the marquee box
  const centerX = (b.minX + b.maxX) / 2;
  const centerY = (b.minY + b.maxY) / 2;
  return centerX >= box.x && centerX <= bx2 && centerY >= box.y && centerY <= by2;
}

export function pointInPolygon(pt: [number, number], poly: readonly [number, number][]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  const [px, py] = pt;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function strokeInsideLasso(stroke: InkStroke, lasso: readonly [number, number][]): boolean {
  if (stroke.points.length === 0 || lasso.length < 3) return false;
  const b = strokeBounds(stroke);
  const center: [number, number] = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  if (pointInPolygon(center, lasso)) return true;
  let insideCount = 0;
  for (const pt of stroke.points) {
    if (pointInPolygon(pt, lasso)) insideCount += 1;
  }
  return insideCount >= Math.max(1, Math.ceil(stroke.points.length * 0.4));
}

export function translateStroke(stroke: InkStroke, dx: number, dy: number): InkStroke {
  return {
    ...stroke,
    points: stroke.points.map(([x, y]) => [Number((x + dx).toFixed(1)), Number((y + dy).toFixed(1))]),
  };
}

export function scaleStroke(
  stroke: InkStroke,
  originX: number,
  originY: number,
  sx: number,
  sy: number,
): InkStroke {
  return {
    ...stroke,
    points: stroke.points.map(([x, y]) => [
      Number((originX + (x - originX) * sx).toFixed(1)),
      Number((originY + (y - originY) * sy).toFixed(1)),
    ]),
  };
}

/**
 * Finds the topmost block whose bounding box contains the stroke's center or start point,
 * so full-canvas annotations stay attached to images, tables, or text boxes when moved.
 */
export function findAnchorBlockForStroke(stroke: InkStroke, blocks: readonly Block[]): string | undefined {
  if (stroke.points.length === 0) return undefined;
  const b = strokeBounds(stroke);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const start = stroke.points[0];
  const sorted = blocks.slice().sort((a, b2) => b2.z - a.z);
  for (const blk of sorted) {
    const h = blk.height ?? 140;
    const hitPoint = (px: number, py: number) =>
      px >= blk.x - 8 && px <= blk.x + blk.width + 8 && py >= blk.y - 8 && py <= blk.y + h + 8;
    if (hitPoint(cx, cy) || hitPoint(start[0], start[1])) return blk.id;
  }
  return undefined;
}

export function shiftAnchoredStrokes(
  strokes: readonly InkStroke[] | undefined,
  deltas: ReadonlyMap<string, { dx: number; dy: number }>,
): InkStroke[] | undefined {
  if (!strokes || strokes.length === 0 || deltas.size === 0) return strokes ? [...strokes] : undefined;
  let changed = false;
  const next = strokes.map((s) => {
    if (!s.anchorBlockId) return s;
    const d = deltas.get(s.anchorBlockId);
    if (!d || (d.dx === 0 && d.dy === 0)) return s;
    changed = true;
    return translateStroke(s, d.dx, d.dy);
  });
  return changed ? next : [...strokes];
}
