import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchOcrBoxes,
  normalizeOcrText,
  ocrTextToHtml,
  parseOcrBoxes,
  rotateOcrBoxes90Cw,
  serializeOcrBoxes,
} from './imageOcr.ts';

test('normalizeOcrText collapses CJK spaces while preserving Latin word spacing and paragraphs', () => {
  const raw = '星 月 笔 记   OCR 测 试\r\nHello   world from WinRT\r\n\r\n\r\n第 二 段 文 字';
  assert.equal(
    normalizeOcrText(raw),
    '星月笔记 OCR 测试\nHello world from WinRT\n\n第二段文字',
  );
});

test('ocrTextToHtml escapes markup and wraps lines in paragraphs', () => {
  assert.equal(
    ocrTextToHtml('第一行 <script>\n\n第二行 & 备注'),
    '<p>第一行 &lt;script&gt;</p><p><br></p><p>第二行 &amp; 备注</p>',
  );
  assert.equal(ocrTextToHtml('   '), '<p><br></p>');
});

test('matchOcrBoxes computes sub-line rects and transforms through crop regions', () => {
  const boxes = [
    { text: '星月笔记全文搜索测试', x: 0.1, y: 0.2, w: 0.5, h: 0.1 },
  ];
  const hits = matchOcrBoxes(boxes, '全文搜索');
  assert.equal(hits.length, 1);
  assert.ok(hits[0].x > 0.25 && hits[0].x < 0.35);
  assert.ok(hits[0].w > 0.15 && hits[0].w < 0.25);

  const cropped = matchOcrBoxes(boxes, '全文搜索', { x: 0.2, y: 0.1, w: 0.4, h: 0.4 });
  assert.equal(cropped.length, 1);
  assert.ok(cropped[0].x >= 0 && cropped[0].x <= 1);
  assert.ok(cropped[0].y >= 0 && cropped[0].y <= 1);

  const outsideCrop = matchOcrBoxes(boxes, '全文搜索', { x: 0.7, y: 0.7, w: 0.2, h: 0.2 });
  assert.equal(outsideCrop.length, 0);
});

test('serializeOcrBoxes and parseOcrBoxes round-trip cleanly with optional words', () => {
  const boxes = [
    {
      text: '新型电极',
      x: 0.5,
      y: 0.6,
      w: 0.2,
      h: 0.05,
      words: [
        { text: '新', x: 0.5, y: 0.6, w: 0.05, h: 0.05 },
        { text: '型', x: 0.55, y: 0.6, w: 0.05, h: 0.05 },
        { text: '电', x: 0.6, y: 0.6, w: 0.05, h: 0.05 },
        { text: '极', x: 0.65, y: 0.6, w: 0.05, h: 0.05 },
      ],
    },
  ];
  const raw = serializeOcrBoxes(boxes);
  const parsed = parseOcrBoxes(raw);
  assert.deepEqual(parsed, boxes);

  const hits = matchOcrBoxes(parsed, '电极');
  assert.equal(hits.length, 1);
  assert.ok(Math.abs(hits[0].x - 0.6) < 0.001);
  assert.ok(Math.abs(hits[0].w - 0.1) < 0.001);
});

test('matchOcrBoxes finds multiple occurrences and space-collapsed CJK+number matches', () => {
  const boxes = [
    {
      text: '发烧测试 发烧记录',
      x: 0.05,
      y: 0.2,
      w: 0.6,
      h: 0.1,
      words: [
        { text: '发', x: 0.05, y: 0.2, w: 0.05, h: 0.1 },
        { text: '烧', x: 0.1, y: 0.2, w: 0.05, h: 0.1 },
        { text: '测', x: 0.15, y: 0.2, w: 0.05, h: 0.1 },
        { text: '试', x: 0.2, y: 0.2, w: 0.05, h: 0.1 },
        { text: '发', x: 0.35, y: 0.2, w: 0.05, h: 0.1 },
        { text: '烧', x: 0.4, y: 0.2, w: 0.05, h: 0.1 },
        { text: '记', x: 0.45, y: 0.2, w: 0.05, h: 0.1 },
        { text: '录', x: 0.5, y: 0.2, w: 0.05, h: 0.1 },
      ],
    },
    {
      text: '39 度',
      x: 0.1,
      y: 0.5,
      w: 0.2,
      h: 0.1,
      words: [
        { text: '39', x: 0.1, y: 0.5, w: 0.08, h: 0.1 },
        { text: '度', x: 0.2, y: 0.5, w: 0.08, h: 0.1 },
      ],
    },
  ];
  const feverHits = matchOcrBoxes(boxes, '发烧');
  assert.equal(feverHits.length, 2);
  assert.ok(Math.abs(feverHits[0].x - 0.05) < 0.001);
  assert.ok(Math.abs(feverHits[0].w - 0.1) < 0.001);
  assert.ok(Math.abs(feverHits[1].x - 0.35) < 0.001);
  assert.ok(Math.abs(feverHits[1].w - 0.1) < 0.001);

  const tempHits = matchOcrBoxes(boxes, '39度');
  assert.equal(tempHits.length, 1);
  assert.ok(Math.abs(tempHits[0].x - 0.1) < 0.001);
  assert.ok(Math.abs(tempHits[0].w - 0.18) < 0.001);
});

test('rotateOcrBoxes90Cw transforms line and word bounding boxes accurately', () => {
  const boxes = [
    {
      text: 'AB',
      x: 0.1,
      y: 0.2,
      w: 0.4,
      h: 0.1,
      words: [
        { text: 'A', x: 0.1, y: 0.2, w: 0.2, h: 0.1 },
        { text: 'B', x: 0.3, y: 0.2, w: 0.2, h: 0.1 },
      ],
    },
  ];
  const rotated = rotateOcrBoxes90Cw(boxes);
  assert.deepEqual(rotated, [
    {
      text: 'AB',
      x: 0.7,
      y: 0.1,
      w: 0.1,
      h: 0.4,
      words: [
        { text: 'A', x: 0.7, y: 0.1, w: 0.1, h: 0.2 },
        { text: 'B', x: 0.7, y: 0.3, w: 0.1, h: 0.2 },
      ],
    },
  ]);
});

test('matchOcrBoxes attaches per-hit line context and sorts multi-column rows left-to-right', () => {
  const boxes = [
    { text: '右列发烧提示', x: 0.55, y: 0.299, w: 0.3, h: 0.05 },
    { text: '左列发烧记录', x: 0.15, y: 0.304, w: 0.3, h: 0.05 },
    { text: '第二行发烧复诊', x: 0.15, y: 0.52, w: 0.35, h: 0.05 },
  ];
  const hits = matchOcrBoxes(boxes, '发烧');
  assert.equal(hits.length, 3);
  assert.equal(hits[0].lineText, '左列发烧记录');
  assert.equal(hits[0].matchIndex, 2);
  assert.equal(hits[0].matchLength, 2);
  assert.equal(hits[1].lineText, '右列发烧提示');
  assert.equal(hits[1].matchIndex, 2);
  assert.equal(hits[1].matchLength, 2);
  assert.equal(hits[2].lineText, '第二行发烧复诊');
  assert.equal(hits[2].matchIndex, 3);
  assert.equal(hits[2].matchLength, 2);
});
