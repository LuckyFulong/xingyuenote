import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, InkStroke } from './types';
import { computeInsertSpaceShift, layoutBlocks } from './layout.ts';

const block = (id: string, x: number, y: number, positionLocked = false): Block => ({
  id, pageId: 'p', type: 'text', x, y, width: 100, height: null, html: '', table: null,
  z: 1, bg: null, updatedAt: 0, positionLocked,
});

test('vertical alignment uses measured automatic block heights', () => {
  const blocks = [block('a', 10, 10), block('b', 200, 100)];
  const sizes = { a: { width: 100, height: 40 }, b: { width: 100, height: 100 } };
  const aligned = layoutBlocks(blocks, ['a', 'b'], 'middle', sizes);
  assert.deepEqual(aligned.map((item) => item.y), [85, 55]);
});

test('distribution excludes locked blocks and keeps movable endpoints fixed', () => {
  const blocks = [block('a', 0, 0), block('locked', 10, 40, true), block('b', 20, 100), block('c', 30, 260)];
  const sizes = Object.fromEntries(blocks.map((item) => [item.id, { width: 100, height: item.id === 'b' ? 40 : 20 }]));
  const result = layoutBlocks(blocks, blocks.map((item) => item.id), 'distribute-vertical', sizes);
  assert.equal(result.find((item) => item.id === 'locked')?.y, 40);
  assert.deepEqual(result.filter((item) => item.id !== 'locked').map((item) => item.y), [0, 120, 260]);
});

test('insert space shifts unlocked blocks and below-split overlay strokes together', () => {
  const blocks = [block('above', 20, 40), block('below', 20, 200), block('locked', 20, 240, true)];
  const strokes: InkStroke[] = [
    { color: '#000', width: 2, tool: 'pen', points: [[10, 60], [50, 90]] },
    { color: '#000', width: 2, tool: 'pen', points: [[10, 210], [50, 250]] },
    { color: '#000', width: 2, tool: 'pen', anchorBlockId: 'below', points: [[10, 140], [50, 220]] },
  ];

  const down = computeInsertSpaceShift(blocks, strokes, 150, 120);
  assert.equal(down.deltaY, 120);
  assert.deepEqual(down.movedBlocks, [{ id: 'below', y: 320 }]);
  assert.deepEqual(down.movedStrokeIndices, [1, 2]);

  const up = computeInsertSpaceShift(blocks, strokes, 150, -300);
  assert.equal(up.deltaY, -140);
  assert.deepEqual(up.movedBlocks, [{ id: 'below', y: 60 }]);
});
