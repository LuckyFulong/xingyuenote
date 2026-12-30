import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CANVAS_PREVIEW_MAX_PIXELS,
  CANVAS_PREVIEW_MAX_WIDTH,
  computePreviewDimensions,
  THUMB_PREVIEW_MAX_DIM,
} from './imagePreviewCache.ts';

test('computePreviewDimensions downscales 4K landscape and 1080p photos to 1280px canvas width', () => {
  const fourK = computePreviewDimensions(4000, 3000, 'canvas', 'image/jpeg', 4_500_000);
  assert.deepEqual(fourK, { shouldResize: true, width: 1280, height: 960 });

  const fullHd = computePreviewDimensions(1920, 1080, 'canvas', 'image/png', 280_000);
  assert.deepEqual(fullHd, { shouldResize: true, width: 1280, height: 720 });
});

test('computePreviewDimensions caps normal portrait photos to 1600px height while preserving aspect ratio', () => {
  const portrait = computePreviewDimensions(3000, 4000, 'canvas', 'image/jpeg', 5_000_000);
  assert.deepEqual(portrait, { shouldResize: true, width: 1200, height: 1600 });
});

test('computePreviewDimensions protects tall vertical screenshots by width up to pixel budget', () => {
  // Mobile chat / web long screenshot: 1170 x 3600 (h/w > 2.0, pixels = 4.21M <= 4.5M)
  const tallCrisp = computePreviewDimensions(1170, 3600, 'canvas', 'image/png', 1_200_000);
  assert.equal(tallCrisp.shouldResize, true);
  assert.equal(tallCrisp.width, 1170);
  assert.equal(tallCrisp.height, 3600);

  // Ultra-long screenshot: 1440 x 12000 must stay within pixel cap without shrinking width to unreadable size
  const ultraTall = computePreviewDimensions(1440, 12000, 'canvas', 'image/png', 6_000_000);
  assert.equal(ultraTall.shouldResize, true);
  assert.ok(ultraTall.width <= CANVAS_PREVIEW_MAX_WIDTH);
  assert.ok(ultraTall.width * ultraTall.height <= CANVAS_PREVIEW_MAX_PIXELS + 5000);
  assert.ok(ultraTall.width >= 600, `Expected readable width >= 600, got ${ultraTall.width}`);
});

test('computePreviewDimensions skips animated GIFs, SVGs, and compact small images', () => {
  assert.equal(computePreviewDimensions(2000, 1500, 'canvas', 'image/gif', 2_000_000).shouldResize, false);
  assert.equal(computePreviewDimensions(2000, 1500, 'thumb', 'image/gif', 2_000_000).shouldResize, false);
  assert.equal(computePreviewDimensions(2000, 1500, 'canvas', 'image/svg+xml', 100_000).shouldResize, false);

  const smallShot = computePreviewDimensions(900, 600, 'canvas', 'image/png', 120_000);
  assert.deepEqual(smallShot, { shouldResize: false, width: 900, height: 600 });

  // Heavy uncompressed PNG at <= 1280px still gets transcoded to compact WebP
  const heavyPng = computePreviewDimensions(1200, 800, 'canvas', 'image/png', 1_800_000);
  assert.deepEqual(heavyPng, { shouldResize: true, width: 1200, height: 800 });
});

test('computePreviewDimensions caps gallery/list thumbs at 480px long edge', () => {
  const thumb = computePreviewDimensions(4000, 3000, 'thumb', 'image/jpeg', 4_500_000);
  assert.deepEqual(thumb, { shouldResize: true, width: THUMB_PREVIEW_MAX_DIM, height: 360 });

  const smallThumb = computePreviewDimensions(320, 240, 'thumb', 'image/webp', 25_000);
  assert.deepEqual(smallThumb, { shouldResize: false, width: 320, height: 240 });
});
