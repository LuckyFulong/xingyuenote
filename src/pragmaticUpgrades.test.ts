import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRegionNumericStats, formatStatNumber, parseNumericCellValue } from './features/blocks/tableStats.ts';
import { extractBacklinkEntries, extractLinkContextExcerpt } from './features/search/backlinksHelper.ts';
import { extractBlockPlainText } from './searchIndex.ts';
import type { Block, Page, Section, TableData } from './types.ts';

test('parseNumericCellValue handles currency, commas, and percentages', () => {
  assert.equal(parseNumericCellValue('1,234.5'), 1234.5);
  assert.equal(parseNumericCellValue('¥99.50'), 99.5);
  assert.equal(parseNumericCellValue('25%'), 0.25);
  assert.equal(parseNumericCellValue('abc'), null);
  assert.equal(parseNumericCellValue(''), null);
});

test('computeRegionNumericStats computes non-empty count, sum, avg, min, max', () => {
  const table: TableData = {
    rows: [
      ['项目', '电压(V)', '备注'],
      ['样品A', '1.25', '正常'],
      ['样品B', '1.75', ''],
      ['样品C', '3.00', '偏高'],
    ],
    colWidths: [100, 100, 100],
    header: true,
  };
  const stats = computeRegionNumericStats(table, { r1: 1, c1: 1, r2: 3, c2: 2 });
  assert.equal(stats.totalCells, 6);
  assert.equal(stats.nonEmptyCount, 5);
  assert.equal(stats.numericCount, 3);
  assert.equal(formatStatNumber(stats.sum), '6');
  assert.equal(formatStatNumber(stats.avg), '2');
  assert.equal(stats.min, 1.25);
  assert.equal(stats.max, 3);
});

test('extractBacklinkEntries extracts surrounding context and hides locked page excerpts', () => {
  const sections: Section[] = [
    { id: 'sec1', notebookId: 'nb1', name: '实验', color: '#0078D4', order: 0 },
  ];
  const pages: Page[] = [
    { id: 'p_target', sectionId: 'sec1', title: '催化剂配方', order: 0, createdAt: 1, updatedAt: 1 },
    { id: 'p_open', sectionId: 'sec1', title: '测试记录', order: 1, createdAt: 2, updatedAt: 2 },
    { id: 'p_locked', sectionId: 'sec1', title: '机密复盘', order: 2, lockHash: 'hash', createdAt: 3, updatedAt: 3 },
  ];
  const blocks: Block[] = [
    {
      id: 'b1',
      pageId: 'p_open',
      type: 'text',
      x: 0,
      y: 0,
      width: 400,
      html: '<p>本次测试采用 <a data-page-id="p_target" href="#p_target">催化剂配方</a> 的二号方案，过电位明显下降。</p>',
      table: null,
      z: 1,
      bg: null,
      updatedAt: 10,
    },
    {
      id: 'b2',
      pageId: 'p_locked',
      type: 'text',
      x: 0,
      y: 0,
      width: 400,
      html: '<p>敏感结论见 <a data-page-id="p_target" href="#p_target">催化剂配方</a></p>',
      table: null,
      z: 1,
      bg: null,
      updatedAt: 11,
    },
  ];

  const entries = extractBacklinkEntries('p_target', pages, sections, blocks, []);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].page.id, 'p_open');
  assert.equal(entries[0].blockId, 'b1');
  assert.equal(entries[0].locked, false);
  assert.match(entries[0].excerpt, /催化剂配方/);
  assert.match(entries[0].excerpt, /过电位明显下降/);

  assert.equal(entries[1].page.id, 'p_locked');
  assert.equal(entries[1].locked, true);
  assert.doesNotMatch(entries[1].excerpt, /敏感结论/);
});

test('extractLinkContextExcerpt truncates long paragraphs around the link', () => {
  const longBefore = '前置说明'.repeat(25);
  const longAfter = '后续分析'.repeat(25);
  const html = `<p>${longBefore}<a data-page-id="p1">目标页</a>${longAfter}</p>`;
  const excerpt = extractLinkContextExcerpt(html, 'p1', 60);
  assert.ok(excerpt.includes('目标页'));
  assert.ok(excerpt.length <= 64);
});

test('extractBlockPlainText indexes audio attachment note and marker labels', () => {
  const block: Block = {
    id: 'blk_audio',
    pageId: 'p1',
    type: 'attachment',
    x: 0,
    y: 0,
    width: 380,
    html: '',
    table: null,
    attachment: {
      assetId: 'ast_1',
      name: '语音笔记_20261221.m4a',
      size: 102400,
      mime: 'audio/mp4',
      audio: {
        durationSec: 95,
        note: '质子交换膜氢气复合测试会议纪要',
        markers: [
          { id: 'm1', timeSec: 12, label: '催化剂负载量讨论' },
          { id: 'm2', timeSec: 65, label: '下周复测排期' },
        ],
      },
    },
    z: 1,
    bg: null,
    updatedAt: 100,
  };
  const indexed = extractBlockPlainText(block);
  assert.match(indexed, /质子交换膜氢气复合测试会议纪要/);
  assert.match(indexed, /催化剂负载量讨论/);
  assert.match(indexed, /下周复测排期/);
});

test('decodeCsvBytes decodes UTF-8, UTF-8 BOM, and GBK/GB18030 Chinese CSV without mojibake', async () => {
  const { decodeCsvBytes, parseCsvMatrix } = await import('./tableCsv.ts');
  // UTF-8 with BOM
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('序号,姓名\r\n1,夏博文')]);
  assert.deepEqual(parseCsvMatrix(decodeCsvBytes(utf8Bom)), [['序号', '姓名'], ['1', '夏博文']]);

  // GBK bytes for "姓名,年龄\r\n龙川,32"
  // 姓=0xD0 0xD5, 名=0xC3 0xFB, 年=0xC4 0xEA, 龄=0xC1 0xE4, 龙=0xC1 0xFA, 川=0xB4 0xA8
  const gbkBytes = new Uint8Array([
    0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xc4, 0xea, 0xc1, 0xe4, 0x0d, 0x0a,
    0xc1, 0xfa, 0xb4, 0xa8, 0x2c, 0x33, 0x32,
  ]);
  const decoded = decodeCsvBytes(gbkBytes);
  assert.deepEqual(parseCsvMatrix(decoded), [['姓名', '年龄'], ['龙川', '32']]);
});

test('shortcutsConfig defaults to OneNote bindings and preserves intentionally unset shortcuts', async () => {
  const storage = new Map<string, string>();
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
      removeItem: (k: string) => { storage.delete(k); },
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { dispatchEvent: () => true },
  });
  try {
    const {
      buildDefaultShortcutMap,
      findShortcutConflicts,
      loadShortcuts,
      saveShortcuts,
    } = await import('./features/settings/shortcutsConfig.ts');
    const defaults = buildDefaultShortcutMap();
    assert.equal(defaults.globalSearch, 'Ctrl+E');
    assert.equal(defaults.insertLink, 'Ctrl+K');
    assert.equal(defaults.toggleTodos, 'Ctrl+1');
    assert.equal(defaults.toggleDock, 'Ctrl+Alt+D');

    const cleared = { ...defaults, quickNote: '', toggleTags: '' };
    saveShortcuts(cleared);
    const reloaded = loadShortcuts();
    assert.equal(reloaded.quickNote, '');
    assert.equal(reloaded.toggleTags, '');
    assert.equal(reloaded.globalSearch, 'Ctrl+E');
    assert.deepEqual(findShortcutConflicts(reloaded), {});
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
  }
});
