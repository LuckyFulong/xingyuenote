import assert from 'node:assert/strict';
import test from 'node:test';
import type { InkStroke } from '../types.ts';
import { eraseInkSweep, inkPointAt, prepareMobileInk } from './mobileInkGeometry.ts';

const size = { width: 360, height: 620 };
const lower: InkStroke = { tool: 'pen', color: '#1b1b1b', width: 3, points: [[60, 520], [60, 526]], pressures: [0.2, 0.7] };
const upper: InkStroke = { tool: 'pen', color: '#1b1b1b', width: 3, points: [[90, 500], [90, 507]] };

test('mobile ink maps the pointer to the scaled and scrolled canvas', () => {
  const rect = { left: 12, top: -100, width: 180, height: 310 };
  assert.deepEqual(inkPointAt(102, -20, rect, size), [180, 160]);
  assert.deepEqual(inkPointAt(-4, 300, rect, size), [0, 620]);
});

test('an eraser swipe reaches strokes between samples without mutating the draft', () => {
  const strokes = [lower, upper];
  assert.strictEqual(eraseInkSweep(strokes, [20, 100], [180, 100], 10), strokes);
  assert.deepEqual(eraseInkSweep(strokes, [20, 524], [180, 524], 10), [upper]);
  assert.deepEqual(strokes, [lower, upper]);
});

test('mobile takes no empty ink and crops vertical whitespace without altering color, pressure, or scale', () => {
  assert.equal(prepareMobileInk(size, []), undefined);
  assert.equal(prepareMobileInk(size, [{ ...lower, points: [] }]), undefined);
  const cropped = prepareMobileInk(size, [lower]);
  assert.deepEqual(cropped, {
    width: 360,
    height: 64,
    strokes: [{ ...lower, points: [[60, 19.5], [60, 25.5]] }],
  });
  assert.deepEqual(lower.points[0], [60, 520]);
});

test('editing saved ink retains the origin and dimensions unless new marks continue below it', () => {
  const initial = { width: 360, height: 510, strokes: [upper] };
  assert.strictEqual(prepareMobileInk(size, initial.strokes, initial), initial);
  assert.deepEqual(prepareMobileInk(size, [...initial.strokes], initial), initial);
  const extended = prepareMobileInk(size, [upper, lower], initial);
  assert.ok(extended && extended.height > 526);
  assert.deepEqual(extended.strokes, [upper, lower]);
});
