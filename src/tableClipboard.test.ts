import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isMultiCellMatrix, matrixCellHtml, parseClipboardMatrix } from './tableClipboard.ts';

test('parseClipboardMatrix parses tab-separated rows and single-column lines', () => {
  const tsv = parseClipboardMatrix('', 'A\tB\nC\tD\n');
  assert.deepEqual(tsv, { rows: [['A', 'B'], ['C', 'D']], fromHtml: false });
  assert.equal(isMultiCellMatrix(tsv), true);

  const single = parseClipboardMatrix('', '第一行\n第二行');
  assert.deepEqual(single, { rows: [['第一行'], ['第二行']], fromHtml: false });
  assert.equal(isMultiCellMatrix(single), true);
});

test('parseClipboardMatrix parses Markdown pipe tables and comma rows', () => {
  const md = parseClipboardMatrix('', '| Name | Score |\n| --- | --- |\n| A | 5 |\n| B | 20 |');
  assert.deepEqual(md, { rows: [['Name', 'Score'], ['A', '5'], ['B', '20']], fromHtml: false });

  const csv = parseClipboardMatrix('', 'A,B\n1,2');
  assert.deepEqual(csv, { rows: [['A', 'B'], ['1', '2']], fromHtml: false });
});

test('parseClipboardMatrix returns null for blank text and treats a single value as one cell', () => {
  assert.equal(parseClipboardMatrix('', '   \n'), null);
  const one = parseClipboardMatrix('', 'hello');
  assert.deepEqual(one, { rows: [['hello']], fromHtml: false });
  assert.equal(isMultiCellMatrix(one), false);
});

test('matrixCellHtml escapes markup and preserves line breaks', () => {
  assert.equal(matrixCellHtml('<b>A & B</b>'), '&lt;b&gt;A &amp; B&lt;/b&gt;');
  assert.equal(matrixCellHtml('a\nb'), 'a<br>b');
  assert.equal(matrixCellHtml(''), '<br>');
});
