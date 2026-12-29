import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findAnchorBlockForStroke,
  hasDynamicPressure,
  hitStroke,
  hitStrokeIndex,
  pointInPolygon,
  scaleStroke,
  shiftAnchoredStrokes,
  smoothStrokeSvgPath,
  strokeInsideLasso,
  strokeIntersectsBox,
  strokesBoundingBox,
  translateStroke,
} from './inkGeometry.ts';
import type { Block, InkStroke } from './types.ts';

test('smoothStrokeSvgPath generates quadratic Bezier curves and pressure detection works', () => {
  const path = smoothStrokeSvgPath([[0, 0], [10, 20], [30, 10], [50, 40]]);
  assert.ok(path.startsWith('M 0.0 0.0'));
  assert.ok(path.includes('Q 10.0 20.0 20.0 15.0'));
  assert.ok(path.endsWith('L 50.0 40.0'));

  assert.equal(hasDynamicPressure({ tool: 'pen', color: '#000', width: 3, points: [[0, 0], [10, 10]], pressures: [0.5, 0.5] }), false);
  assert.equal(hasDynamicPressure({ tool: 'pen', color: '#000', width: 3, points: [[0, 0], [10, 10]], pressures: [0.2, 0.9] }), true);
});

test('ellipse hit testing, lasso containment, and translation behave accurately', () => {
  const ellipse: InkStroke = { tool: 'ellipse', color: '#0078d4', width: 3, points: [[100, 100], [200, 180]] };
  assert.equal(hitStroke(ellipse, 150, 100), true);
  assert.equal(hitStroke(ellipse, 150, 140), false);

  const lasso: [number, number][] = [[80, 80], [220, 80], [220, 200], [80, 200]];
  assert.equal(pointInPolygon([150, 140], lasso), true);
  assert.equal(strokeInsideLasso(ellipse, lasso), true);

  const moved = translateStroke(ellipse, 25, -10);
  assert.deepEqual(moved.points, [[125, 90], [225, 170]]);
});

test('overlay stroke anchors to overlapping block and shifts when block moves', () => {
  const imgBlock: Block = {
    id: 'blk-img',
    pageId: 'pg-1',
    type: 'image',
    x: 100,
    y: 120,
    width: 300,
    height: 200,
    html: '',
    table: null,
    image: { assetId: 'ast-1', naturalWidth: 300, naturalHeight: 200, width: 300, caption: '' },
    z: 2,
    bg: null,
    updatedAt: 1000,
  };
  const stroke: InkStroke = { tool: 'ellipse', color: '#c42b1c', width: 3, points: [[140, 150], [260, 240]] };
  const anchorId = findAnchorBlockForStroke(stroke, [imgBlock]);
  assert.equal(anchorId, 'blk-img');

  const anchored = { ...stroke, anchorBlockId: anchorId };
  const shifted = shiftAnchoredStrokes([anchored], new Map([['blk-img', { dx: 40, dy: -20 }]]));
  assert.deepEqual(shifted?.[0].points, [[180, 130], [300, 220]]);
});

test('scaleStroke, strokesBoundingBox, strokeIntersectsBox, and hitStrokeIndex work accurately', () => {
  const rect: InkStroke = { tool: 'rect', color: '#1b1b1b', width: 2, points: [[100, 100], [200, 160]] };
  const pen: InkStroke = { tool: 'pen', color: '#0078d4', width: 4, points: [[300, 200], [340, 220]] };

  const scaled = scaleStroke(rect, 100, 100, 2, 1.5);
  assert.deepEqual(scaled.points, [[100, 100], [300, 190]]);

  const box = strokesBoundingBox([rect, pen], [0, 1]);
  assert.ok(box && box.x < 100 && box.y < 100 && box.w > 240 && box.h > 120);

  assert.equal(strokeIntersectsBox(rect, { x: 90, y: 90, w: 40, h: 40 }), true);
  assert.equal(strokeIntersectsBox(pen, { x: 90, y: 90, w: 40, h: 40 }), false);

  assert.equal(hitStrokeIndex([rect, pen], 320, 210), 1);
  assert.equal(hitStrokeIndex([rect, pen], 150, 100), 0);
  assert.equal(hitStrokeIndex([rect, pen], 10, 10), -1);
});
