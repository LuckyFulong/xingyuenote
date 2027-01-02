import assert from 'node:assert/strict';
import test from 'node:test';
import type { TableData } from '../../types.ts';
import { expandTableRegionForSpans, removeMobileTableAxis } from './tableBlockGeometry.ts';

test('expandTableRegionForSpans expands partial and chained merged-cell selections', () => {
  const table: Pick<TableData, 'rows' | 'spans'> = {
    rows: [
      ['A', 'B', 'C', 'D'],
      ['E', 'F', 'G', 'H'],
      ['I', 'J', 'K', 'L'],
    ],
    spans: {
      '0:0': { rowSpan: 2, colSpan: 2 },
      '1:2': { rowSpan: 2, colSpan: 1 },
    },
  };
  assert.deepEqual(
    expandTableRegionForSpans(table, { r1: 0, c1: 1, r2: 0, c2: 1 }),
    { r1: 0, c1: 0, r2: 1, c2: 1 },
  );
  // Picking (0,1)-(0,2) hits 0:0 (rows 0..1, cols 0..1), which pulls in 1:2 (rows 1..2, col 2).
  assert.deepEqual(
    expandTableRegionForSpans(table, { r1: 0, c1: 1, r2: 0, c2: 2 }),
    { r1: 0, c1: 0, r2: 2, c2: 2 },
  );
  // Picking (1,1)-(1,2) hits both 0:0 (2x2) and 1:2 (2x1), expanding to rows 0..2, cols 0..2.
  assert.deepEqual(
    expandTableRegionForSpans(table, { r1: 1, c1: 1, r2: 1, c2: 2 }),
    { r1: 0, c1: 0, r2: 2, c2: 2 },
  );
});

test('removeMobileTableAxis preserves surviving spans and remaps cellBg/cellAlign on row and col deletion', () => {
  const table: TableData = {
    rows: [
      ['H0', 'H1', 'H2'],
      ['M0', 'R1C1', 'R1C2'],
      ['', 'R2C1', 'R2C2'],
      ['R3C0', 'R3C1', 'R3C2'],
    ],
    colWidths: [100, 110, 120],
    rowHeights: [30, 40, 50, 60],
    header: true,
    spans: {
      '1:0': { rowSpan: 2, colSpan: 1 },
    },
    cellBg: {
      '1:0': '#fee2e2',
      '3:2': '#dbeafe',
    },
    cellAlign: {
      '1:0': { h: 'center' },
      '3:2': { h: 'right' },
    },
  };

  // Delete row 1 (top row of the merged anchor at 1:0): anchor shifts content/style down into row 1 with rowSpan reduced to 1.
  const afterRowDel = removeMobileTableAxis(table, 0, 1, 1);
  assert.equal(afterRowDel.rows.length, 3);
  assert.equal(afterRowDel.rows[1][0], 'M0');
  assert.deepEqual(afterRowDel.spans, {});
  assert.equal(afterRowDel.cellBg?.['1:0'], '#fee2e2');
  assert.equal(afterRowDel.cellBg?.['2:2'], '#dbeafe');
  assert.deepEqual(afterRowDel.cellAlign?.['1:0'], { h: 'center' });
  assert.deepEqual(afterRowDel.cellAlign?.['2:2'], { h: 'right' });
  assert.deepEqual(afterRowDel.rowHeights, [30, 50, 60]);

  // Delete col 2: surviving span at 1:0 stays completely intact.
  const afterColDel = removeMobileTableAxis(table, 1, 2, 1);
  assert.equal(afterColDel.colWidths.length, 2);
  assert.deepEqual(afterColDel.spans, { '1:0': { rowSpan: 2, colSpan: 1 } });
  assert.equal(afterColDel.cellBg?.['1:0'], '#fee2e2');
  assert.equal(afterColDel.cellBg?.['3:2'], undefined);
});
