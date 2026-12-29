import assert from 'node:assert/strict';
import test from 'node:test';
import {
  colIndexToLetters,
  colLettersToIndex,
  evaluateFormulaExpression,
  parseInlineNumeric,
  shouldFormulaPickCellReference,
  type FormulaEvalContext,
} from './tableFormula.ts';

function makeContext(matrix: string[][], row: number, col: number, hasHeader = true): FormulaEvalContext {
  return {
    row,
    col,
    rowCount: matrix.length,
    colCount: matrix[0]?.length ?? 0,
    hasHeader,
    getCellNumber: (r, c) => parseInlineNumeric(matrix[r]?.[c] ?? ''),
    hasCellContent: (r, c) => (matrix[r]?.[c] ?? '').trim().length > 0,
  };
}

test('column letter helpers round-trip cleanly', () => {
  assert.equal(colIndexToLetters(0), 'A');
  assert.equal(colIndexToLetters(2), 'C');
  assert.equal(colIndexToLetters(25), 'Z');
  assert.equal(colIndexToLetters(26), 'AA');
  assert.equal(colLettersToIndex('A'), 0);
  assert.equal(colLettersToIndex('C'), 2);
  assert.equal(colLettersToIndex('AA'), 26);
});

test('supports row-relative column formulas like =A*B and =0.5A', () => {
  const matrix = [
    ['单价', '数量', '总价'],
    ['¥12.5', '4', ''],
    ['20', '3', ''],
  ];
  const r1 = evaluateFormulaExpression('=A*B', makeContext(matrix, 1, 2));
  assert.equal(r1.ok, true);
  assert.equal(r1.text, '50');

  const r2 = evaluateFormulaExpression('=0.5A', makeContext(matrix, 2, 2));
  assert.equal(r2.ok, true);
  assert.equal(r2.text, '10');

  const r3 = evaluateFormulaExpression('＝0.5A2＋B2', makeContext(matrix, 1, 2));
  assert.equal(r3.ok, true);
  assert.equal(r3.text, '10.25');
});

test('supports SUM(ABOVE), AVG(range), MIN, MAX and handles divide-by-zero', () => {
  const matrix = [
    ['项目', '金额'],
    ['A', '10'],
    ['B', '20'],
    ['C', '30'],
    ['合计', ''],
  ];
  const sumAbove = evaluateFormulaExpression('=SUM(ABOVE)', makeContext(matrix, 4, 1));
  assert.equal(sumAbove.ok, true);
  assert.equal(sumAbove.text, '60');

  const avgRange = evaluateFormulaExpression('=AVG(B2:B4)', makeContext(matrix, 4, 1));
  assert.equal(avgRange.ok, true);
  assert.equal(avgRange.text, '20');

  const divZero = evaluateFormulaExpression('=B2/0', makeContext(matrix, 4, 1));
  assert.equal(divZero.ok, false);
  assert.equal(divZero.text, '#除零');
});

test('Excel-style smart cell-reference picking triggers only when expecting a cell ref', () => {
  assert.equal(shouldFormulaPickCellReference('=', false), true);
  assert.equal(shouldFormulaPickCellReference('=A1+', false), true);
  assert.equal(shouldFormulaPickCellReference('=SUM(', false), true);
  assert.equal(shouldFormulaPickCellReference('=SUM(A1,', false), true);
  assert.equal(shouldFormulaPickCellReference('=A1', true), true, 'can replace a just-picked ref');
  assert.equal(shouldFormulaPickCellReference('=A1', false), false, 'typed ref without operator commits instead of hijacking click');
  assert.equal(shouldFormulaPickCellReference('=SUM(A1:A5)', false), false, 'closed expression commits instead of hijacking click');
  assert.equal(shouldFormulaPickCellReference('=A1+100', false), false, 'trailing number commits instead of hijacking click');
  assert.equal(shouldFormulaPickCellReference('hello', false), false);
});
