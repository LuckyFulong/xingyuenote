import { hitStroke, strokesBoundingBox, translateStroke } from '../inkGeometry.ts';
import type { InkData, InkStroke } from '../types.ts';

export type InkPoint = [number, number];
export type InkSize = Pick<InkData, 'width' | 'height'>;

export function inkPointAt(
  x: number,
  y: number,
  frame: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  size: InkSize,
): InkPoint {
  return [
    Math.max(0, Math.min(size.width, (x - frame.left) * size.width / frame.width)),
    Math.max(0, Math.min(size.height, (y - frame.top) * size.height / frame.height)),
  ];
}

/** A quick eraser swipe should also hit ink between reported pointer samples. */
export function eraseInkSweep(strokes: InkStroke[], from: InkPoint, to: InkPoint, radius: number): InkStroke[] {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (radius / 2)));
  let remaining = strokes;
  for (let i = 1; i <= steps && remaining.length > 0; i++) {
    const x = from[0] + dx * i / steps;
    const y = from[1] + dy * i / steps;
    const next = remaining.filter((stroke) => {
      const inkRadius = stroke.width * (stroke.tool === 'highlighter' ? 1.75 : 0.5);
      return !hitStroke(stroke, x, y, radius + inkRadius);
    });
    if (next.length !== remaining.length) remaining = next;
  }
  return remaining;
}

export function prepareMobileInk(size: InkSize, strokes: InkStroke[], existing?: InkData): InkData | undefined {
  const box = strokesBoundingBox(strokes, strokes.map((_, index) => index));
  if (!box) return undefined;

  if (existing) {
    if (strokes === existing.strokes) return existing;
    // Existing blocks retain their origin and only grow if new points go beyond their old edge.
    const continuesPastBottom = strokes.some((stroke) => stroke.points.some(([, y]) => y > existing.height));
    const height = continuesPastBottom ? Math.max(existing.height, Math.ceil(box.y + box.h + 12)) : existing.height;
    return { width: existing.width, height, strokes };
  }

  // The editor is viewport-sized, but a short scribble should not insert a full screen of blank paper.
  // Keep the original width/scale and safely pad both ends of the vertical content.
  const padding = 16;
  const dy = padding - box.y;
  return {
    width: size.width,
    height: Math.max(64, Math.ceil(box.h + padding * 2)),
    strokes: strokes.map((stroke) => translateStroke(stroke, 0, dy)),
  };
}
