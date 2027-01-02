import type { TableData } from '../../types.ts';

export interface CellCoord {
  r: number;
  c: number;
}

/** Inclusive rectangle of picked cells, already normalised top-left → bottom-right. */
export interface CellRegion {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export function normaliseRegion(a: { r: number; c: number }, b: { r: number; c: number }): CellRegion {
  return {
    r1: Math.min(a.r, b.r),
    c1: Math.min(a.c, b.c),
    r2: Math.max(a.r, b.r),
    c2: Math.max(a.c, b.c),
  };
}

/** Expand a standalone table region until it fully contains every intersecting merged cell. */
export function expandTableRegionForSpans(table: Pick<TableData, 'rows' | 'spans'>, raw: CellRegion): CellRegion {
  const rowCount = table.rows.length;
  const colCount = table.rows[0]?.length ?? 0;
  if (rowCount === 0 || colCount === 0 || !table.spans) return raw;
  const rect: CellRegion = {
    r1: Math.max(0, Math.min(rowCount - 1, raw.r1)),
    c1: Math.max(0, Math.min(colCount - 1, raw.c1)),
    r2: Math.max(0, Math.min(rowCount - 1, raw.r2)),
    c2: Math.max(0, Math.min(colCount - 1, raw.c2)),
  };
  const spanEntries = Object.entries(table.spans)
    .map(([key, span]) => {
      const [r, c] = key.split(':').map(Number);
      if (!Number.isInteger(r) || !Number.isInteger(c)) return null;
      const rowSpan = Math.max(1, span.rowSpan || 1);
      const colSpan = Math.max(1, span.colSpan || 1);
      if (rowSpan <= 1 && colSpan <= 1) return null;
      return { r1: r, c1: c, r2: r + rowSpan - 1, c2: c + colSpan - 1 };
    })
    .filter((entry): entry is CellRegion => entry !== null);
  let changed = true;
  while (changed) {
    changed = false;
    for (const span of spanEntries) {
      const intersects = span.r1 <= rect.r2 && span.r2 >= rect.r1 && span.c1 <= rect.c2 && span.c2 >= rect.c1;
      if (!intersects) continue;
      const nextR1 = Math.min(rect.r1, span.r1);
      const nextC1 = Math.min(rect.c1, span.c1);
      const nextR2 = Math.max(rect.r2, span.r2);
      const nextC2 = Math.max(rect.c2, span.c2);
      if (nextR1 !== rect.r1 || nextC1 !== rect.c1 || nextR2 !== rect.r2 || nextC2 !== rect.c2) {
        rect.r1 = nextR1;
        rect.c1 = nextC1;
        rect.r2 = nextR2;
        rect.c2 = nextC2;
        changed = true;
      }
    }
  }
  return rect;
}

export function shiftCellMap<T>(
  entries: Record<string, T> | undefined,
  axis: 0 | 1,
  at: number,
  expand?: (value: T, offset: number) => T,
): Record<string, T> | undefined {
  if (!entries) return entries;
  return Object.fromEntries(Object.entries(entries).map(([coord, value]) => {
    const position = coord.split(':').map(Number);
    const offset = at - position[axis];
    if (offset <= 0) position[axis] += 1;
    return [position.join(':'), offset > 0 && expand ? expand(value, offset) : value];
  }));
}

/** Keep surviving spans, content and formatting aligned after a row/column deletion. */
export function removeMobileTableAxis(table: TableData, axis: 0 | 1, at: number, count: number): TableData {
  const end = at + count;
  const remap = (key: string) => {
    const pos = key.split(':').map(Number);
    if (pos[axis] >= at && pos[axis] < end) return null;
    if (pos[axis] >= end) pos[axis] -= count;
    return pos.join(':');
  };
  const remapStyles = <T,>(styles: Record<string, T> | undefined) => {
    const next: Record<string, T> = {};
    Object.entries(styles ?? {}).forEach(([key, value]) => {
      const target = remap(key);
      if (target !== null) next[target] = value;
    });
    return next;
  };
  const outside = (_: unknown, i: number) => i < at || i >= end;
  const rows = axis === 0 ? table.rows.filter(outside).map((row) => [...row]) : table.rows.map((row) => row.filter(outside));
  const cellBg = remapStyles(table.cellBg);
  const cellAlign = remapStyles(table.cellAlign);
  const spans: NonNullable<TableData['spans']> = {};
  const spanAxis = axis === 0 ? 'rowSpan' : 'colSpan';
  for (const [key, span] of Object.entries(table.spans ?? {})) {
    const pos = key.split(':').map(Number);
    const spanEnd = pos[axis] + span[spanAxis];
    const remaining = span[spanAxis] - Math.max(0, Math.min(spanEnd, end) - Math.max(pos[axis], at));
    if (remaining === 0) continue;
    const updated = { ...span, [spanAxis]: remaining };
    let target = remap(key);
    if (target === null) {
      const [r, c] = pos;
      pos[axis] = at;
      target = pos.join(':');
      rows[pos[0]][pos[1]] = table.rows[r][c];
      const bg = table.cellBg?.[key];
      const align = table.cellAlign?.[key];
      if (bg !== undefined) cellBg[target] = bg;
      if (align !== undefined) cellAlign[target] = align;
    }
    if (updated.rowSpan > 1 || updated.colSpan > 1) spans[target] = updated;
  }
  return {
    ...table,
    rows,
    spans,
    cellBg,
    cellAlign,
    colWidths: axis === 1 ? table.colWidths.filter(outside) : table.colWidths,
    rowHeights: axis === 0 ? table.rowHeights?.filter(outside) : table.rowHeights,
  };
}
