import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TableData } from './types.ts';
import {
  cellHtmlToText,
  compareSortValues,
  parseSortValue,
  sortTableDataByColumn,
} from './tableSort.ts';

const table = (patch: Partial<TableData> = {}): TableData => ({
  rows: [
    ['名称', '数量'],
    ['B', '20'],
    ['A', '5'],
    ['C', 'n/a'],
    ['D', ''],
  ],
  colWidths: [200, 100],
  header: true,
  ...patch,
});

test('cellHtmlToText strips markup, line breaks and decodes entities', () => {
  assert.equal(cellHtmlToText('<strong>1,234.5</strong>'), '1,234.5');
  assert.equal(cellHtmlToText('a<br>b'), 'a b');
  assert.equal(cellHtmlToText('<p>&lt;tag&gt; &amp; &nbsp;text</p>'), '<tag> & text');
  assert.equal(cellHtmlToText('&#x4e2d;&#25991;'), '中文');
});

test('parseSortValue recognizes numbers, text and blank cells', () => {
  assert.deepEqual(parseSortValue(' 1,234.5 '), { kind: 'numeric', text: '1,234.5', number: 1234.5 });
  assert.deepEqual(parseSortValue('-3.25'), { kind: 'numeric', text: '-3.25', number: -3.25 });
  assert.equal(parseSortValue('+7').number, 7);
  assert.equal(parseSortValue('n/a').kind, 'text');
  assert.equal(parseSortValue('12%').kind, 'text');
  assert.equal(parseSortValue('\u200b  ').kind, 'blank');
});

test('compareSortValues keeps blanks last in both directions and numbers before text', () => {
  const values = ['', '20', 'n/a', '5', '1,000'];
  const sortedAsc = values.map(parseSortValue).sort((a, b) => compareSortValues(a, b, 'asc'));
  assert.deepEqual(sortedAsc.map((v) => v.kind), ['numeric', 'numeric', 'numeric', 'text', 'blank']);
  assert.deepEqual(sortedAsc.map((v) => v.number ?? v.text), [5, 20, 1000, 'n/a', '']);

  const sortedDesc = values.map(parseSortValue).sort((a, b) => compareSortValues(a, b, 'desc'));
  assert.deepEqual(sortedDesc.map((v) => v.kind), ['numeric', 'numeric', 'numeric', 'text', 'blank']);
  assert.deepEqual(sortedDesc.map((v) => v.number ?? v.text), [1000, 20, 5, 'n/a', '']);
});

test('sortTableDataByColumn keeps header, preserves stability and moves row metadata', () => {
  const input = table({
    rows: [
      ['名称', '数量'],
      ['same-a', '10'],
      ['high', '20'],
      ['same-b', '10'],
      ['low', '5'],
    ],
    rowHeights: [30, 40, 50, 60, 70],
    cellBg: { '0:0': '#eee', '1:1': '#a', '2:1': '#b', '3:1': '#c', '4:1': '#d' },
    cellAlign: { '2:1': { h: 'right' } },
  });
  const asc = sortTableDataByColumn(input, 1, 'asc');
  assert.equal(asc.ok, true);
  if (!asc.ok) return;
  assert.equal(asc.changed, true);
  assert.deepEqual(asc.table.rows, [
    ['名称', '数量'],
    ['low', '5'],
    ['same-a', '10'],
    ['same-b', '10'],
    ['high', '20'],
  ]);
  assert.deepEqual(asc.table.rowHeights, [30, 70, 40, 60, 50]);
  assert.deepEqual(asc.table.cellBg, { '0:0': '#eee', '1:1': '#d', '2:1': '#a', '3:1': '#c', '4:1': '#b' });
  assert.deepEqual(asc.table.cellAlign, { '4:1': { h: 'right' } });

  const desc = sortTableDataByColumn(input, 1, 'desc');
  assert.equal(desc.ok, true);
  if (!desc.ok) return;
  assert.deepEqual(desc.table.rows, [
    ['名称', '数量'],
    ['high', '20'],
    ['same-a', '10'],
    ['same-b', '10'],
    ['low', '5'],
  ]);
});

test('sortTableDataByColumn puts text after numbers and blanks last without a header', () => {
  const input = table({
    header: false,
    rows: [['C', ''], ['9', 'x'], ['A', 'n/a'], ['2', 'y']],
  });
  const result = sortTableDataByColumn(input, 0, 'asc');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.table.rows, [['2', 'y'], ['9', 'x'], ['A', 'n/a'], ['C', '']]);
});

test('sortTableDataByColumn fields missing columns and rejects merged tables', () => {
  assert.deepEqual(sortTableDataByColumn(table(), 2, 'asc'), { ok: false, reason: 'invalid-column' });
  assert.deepEqual(sortTableDataByColumn(table(), -1, 'asc'), { ok: false, reason: 'invalid-column' });
  assert.deepEqual(sortTableDataByColumn(table({ spans: { '1:0': { rowSpan: 2, colSpan: 1 } } }), 1, 'asc'), {
    ok: false,
    reason: 'merged',
  });
  const sameOrder = sortTableDataByColumn(table({
    rows: [['名称', '数量'], ['A', '1'], ['B', '2']],
  }), 1, 'asc');
  assert.equal(sameOrder.ok, true);
  if (sameOrder.ok) assert.equal(sameOrder.changed, false);
});
