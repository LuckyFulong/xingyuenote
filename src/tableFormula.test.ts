import assert from 'node:assert/strict';
import test from 'node:test';
import {
  colIndexToLetters,
  colLettersToIndex,
  evaluateFormulaExpression,
  parseInlineNumeric,
  remapFormulaRefsForColMutation,
  remapFormulaRefsForRowMutation,
  remapFormulaRowRefs,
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

test('remapFormulaRowRefs rewrites same-row ranges and single refs while preserving multi-row ranges', () => {
  const move2To4 = new Map([[2, 4], [4, 2]]);
  assert.equal(remapFormulaRowRefs('=SUM(C2:D2)', move2To4), '=SUM(C4:D4)');
  assert.equal(remapFormulaRowRefs('=SUM(C2:C2)', move2To4), '=SUM(C4:C4)');
  assert.equal(remapFormulaRowRefs('=sum( c2 : d2 )', move2To4), '=sum( c4 : d4 )');

  assert.equal(remapFormulaRowRefs('=SUM(B2:B4)', move2To4), '=SUM(B2:B4)');
  assert.equal(remapFormulaRowRefs('=AVG(C2:D5)', move2To4), '=AVG(C2:D5)');
  assert.equal(remapFormulaRowRefs('=SUM(C2:D2)/SUM(E2:E5)', move2To4), '=SUM(C4:D4)/SUM(E2:E5)');

  const move2To3 = new Map([[2, 3]]);
  assert.equal(remapFormulaRowRefs('=0.5A2+B2', move2To3), '=0.5A3+B3');
  assert.equal(remapFormulaRowRefs('=50%A2+2(C2+D2)', move2To3), '=50%A3+2(C3+D3)');
  assert.equal(remapFormulaRowRefs('＝0.5A2＋B2', move2To3), '=0.5A3+B3');
  assert.equal(remapFormulaRowRefs('=B2*E1', move2To3), '=B3*E1');

  const swap2And3 = new Map([[2, 3], [3, 2]]);
  assert.equal(remapFormulaRowRefs('=SUM(C2:D2, C3:D3)', swap2And3), '=SUM(C3:D3, C2:D2)');

  assert.equal(remapFormulaRowRefs('=A*B', swap2And3), '=A*B');
  assert.equal(remapFormulaRowRefs('=0.5A', swap2And3), '=0.5A');
  assert.equal(remapFormulaRowRefs('=SUM(ABOVE)', swap2And3), '=SUM(ABOVE)');
  assert.equal(remapFormulaRowRefs('=AVG(LEFT)', swap2And3), '=AVG(LEFT)');
  assert.equal(remapFormulaRowRefs('=SUM(C2:D2)', new Map()), '=SUM(C2:D2)');
  assert.equal(remapFormulaRowRefs('=SUM(C5:D5)', swap2And3), '=SUM(C5:D5)');
});

test('evaluateFormulaExpression surfaces #引用 and #REF! as #引用错误', () => {
  const ctx = makeContext([['A', 'B'], ['1', '2']], 1, 1);
  assert.deepEqual(evaluateFormulaExpression('=#引用+1', ctx), { ok: false, text: '#引用错误' });
  assert.deepEqual(evaluateFormulaExpression('=SUM(#REF!, B2)', ctx), { ok: false, text: '#引用错误' });
});

test('remapFormulaRefsForRowMutation shifts single refs, expands/shrinks ranges, and marks deleted refs', () => {
  // Insert row at 1-based row 2
  assert.equal(remapFormulaRefsForRowMutation('=B2+C1+D3', 2, 1), '=B3+C1+D4');
  assert.equal(remapFormulaRefsForRowMutation('=SUM(B2:B4)', 2, 1), '=SUM(B3:B5)');
  assert.equal(remapFormulaRefsForRowMutation('=SUM(B1:B4)', 2, 1), '=SUM(B1:B5)');
  assert.equal(remapFormulaRefsForRowMutation('=SUM(B1:B3)', 4, 1), '=SUM(B1:B3)');
  assert.equal(remapFormulaRefsForRowMutation('=A*B', 2, 1), '=A*B');
  assert.equal(remapFormulaRefsForRowMutation('=0.5A', 2, 1), '=0.5A');

  // Delete row at 1-based row 2
  assert.equal(remapFormulaRefsForRowMutation('=B2+C1+D3', 2, -1), '=#引用+C1+D2');
  assert.equal(remapFormulaRefsForRowMutation('=SUM(B3:B5)', 2, -1), '=SUM(B2:B4)');
  assert.equal(remapFormulaRefsForRowMutation('=SUM(B2:B4)', 2, -1), '=SUM(B2:B3)');
  assert.equal(remapFormulaRefsForRowMutation('=SUM(B2:B2)', 2, -1), '=SUM(#引用)');
  assert.equal(remapFormulaRefsForRowMutation('=SUM(B1:B1)', 2, -1), '=SUM(B1:B1)');
});

test('remapFormulaRefsForColMutation shifts cell and column-only refs, expands/shrinks ranges, and marks deleted refs', () => {
  // Insert column at 0-based col 1 (column B)
  assert.equal(remapFormulaRefsForColMutation('=A2+B2+C2', 1, 1), '=A2+C2+D2');
  assert.equal(remapFormulaRefsForColMutation('=A*B', 1, 1), '=A*C');
  assert.equal(remapFormulaRefsForColMutation('=0.5B', 1, 1), '=0.5C');
  assert.equal(remapFormulaRefsForColMutation('=SUM(ABOVE)', 1, 1), '=SUM(ABOVE)');
  assert.equal(remapFormulaRefsForColMutation('=SUM(B2:D2)', 1, 1), '=SUM(C2:E2)');
  assert.equal(remapFormulaRefsForColMutation('=SUM(A2:D2)', 1, 1), '=SUM(A2:E2)');

  // Delete column at 0-based col 1 (column B)
  assert.equal(remapFormulaRefsForColMutation('=A2+B2+C2', 1, -1), '=A2+#引用+B2');
  assert.equal(remapFormulaRefsForColMutation('=A*B+C', 1, -1), '=A*#引用+B');
  assert.equal(remapFormulaRefsForColMutation('=SUM(C2:E2)', 1, -1), '=SUM(B2:D2)');
  assert.equal(remapFormulaRefsForColMutation('=SUM(A2:D2)', 1, -1), '=SUM(A2:C2)');
  assert.equal(remapFormulaRefsForColMutation('=SUM(B2:B2)', 1, -1), '=SUM(#引用)');
  assert.equal(remapFormulaRefsForColMutation('=SUM(LEFT)', 1, -1), '=SUM(LEFT)');
});
