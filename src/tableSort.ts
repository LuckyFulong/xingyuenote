import type { TableData } from './types';

export type SortDirection = 'asc' | 'desc';
export type SortValueKind = 'numeric' | 'text' | 'blank';

export interface SortValue {
  kind: SortValueKind;
  text: string;
  number: number | null;
}

export type SortTableResult =
  | { ok: true; table: TableData; changed: boolean; sortedCount: number }
  | { ok: false; reason: 'merged' | 'invalid-column' | 'no-rows' };

const ZERO_WIDTH_RE = /\u200b/g;
const NUMERIC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Plain cell text extracted from stored cell HTML without needing a DOM. */
export function cellHtmlToText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, code: string) => {
      const lower = code.toLowerCase();
      if (lower === 'nbsp') return ' ';
      if (lower === 'amp') return '&';
      if (lower === 'lt') return '<';
      if (lower === 'gt') return '>';
      if (lower === 'quot') return '"';
      if (lower === 'apos') return "'";
      const numeric = lower.startsWith('#x')
        ? Number.parseInt(lower.slice(2), 16)
        : lower.startsWith('#') ? Number.parseInt(lower.slice(1), 10) : Number.NaN;
      if (Number.isFinite(numeric) && numeric > 0 && numeric <= 0x10ffff) {
        return String.fromCodePoint(numeric);
      }
      return full;
    })
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSortValue(raw: string): SortValue {
  const text = raw.replace(ZERO_WIDTH_RE, '').trim();
  if (!text) return { kind: 'blank', text: '', number: null };
  const compact = text.replace(/[\s\u00a0\u3000]/g, '').replace(/[,，]/g, '');
  if (NUMERIC_RE.test(compact)) {
    const number = Number(compact);
    if (Number.isFinite(number)) return { kind: 'numeric', text, number };
  }
  return { kind: 'text', text, number: null };
}

const KIND_RANK: Record<SortValueKind, number> = { numeric: 0, text: 1, blank: 2 };

/**
 * Numbers first, then text, blanks always last regardless of direction.
 * Equal values compare as 0 so callers can keep a stable original order.
 */
export function compareSortValues(a: SortValue, b: SortValue, direction: SortDirection): number {
  if (a.kind !== b.kind) return KIND_RANK[a.kind] - KIND_RANK[b.kind];
  if (a.kind === 'blank') return 0;
  const sign = direction === 'asc' ? 1 : -1;
  if (a.kind === 'numeric') {
    const diff = (a.number ?? 0) - (b.number ?? 0);
    return diff === 0 ? 0 : diff * sign;
  }
  const cmp = a.text.localeCompare(b.text, 'zh-CN', { numeric: true, sensitivity: 'base' });
  return cmp === 0 ? 0 : cmp * sign;
}

/**
 * Sort a standalone TableData block by one logical column, keeping header rows
 * and moving row heights / cell background / alignment metadata with the rows.
 */
export function sortTableDataByColumn(
  table: TableData,
  column: number,
  direction: SortDirection,
): SortTableResult {
  const rows = table.rows;
  if (rows.length === 0) return { ok: false, reason: 'no-rows' };
  const hasMerged = Object.values(table.spans ?? {}).some((span) => span.rowSpan > 1 || span.colSpan > 1);
  if (hasMerged) return { ok: false, reason: 'merged' };

  const col = Math.trunc(column);
  const width = Math.max(...rows.map((row) => row.length));
  if (!Number.isFinite(col) || col < 0 || col >= width) return { ok: false, reason: 'invalid-column' };

  const headerCount = table.header && rows.length > 1 ? 1 : 0;
  const bodyLength = rows.length - headerCount;
  if (bodyLength < 2) return { ok: true, table, changed: false, sortedCount: bodyLength };

  const decorated = Array.from({ length: bodyLength }, (_, offset) => {
    const oldIndex = headerCount + offset;
    return {
      oldIndex,
      offset,
      value: parseSortValue(cellHtmlToText(rows[oldIndex]?.[col] ?? '')),
    };
  });
  const sorted = [...decorated].sort(
    (a, b) => compareSortValues(a.value, b.value, direction) || a.offset - b.offset,
  );
  const changed = sorted.some((item, index) => item.oldIndex !== decorated[index].oldIndex);
  if (!changed) return { ok: true, table, changed: false, sortedCount: bodyLength };

  const nextRows = [
    ...(headerCount ? [rows[0]] : []),
    ...sorted.map((item) => rows[item.oldIndex]),
  ];

  const oldToNew = new Map<number, number>();
  if (headerCount) oldToNew.set(0, 0);
  sorted.forEach((item, index) => oldToNew.set(item.oldIndex, headerCount + index));

  let nextHeights: (number | undefined)[] | undefined;
  if (table.rowHeights) {
    nextHeights = new Array<number | undefined>(nextRows.length).fill(undefined);
    table.rowHeights.forEach((height, oldRow) => {
      const newRow = oldToNew.get(oldRow);
      if (newRow !== undefined) nextHeights![newRow] = height;
    });
  }

  const remapStyles = <T,>(source: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (!source) return source;
    const next: Record<string, T> = {};
    for (const [key, value] of Object.entries(source)) {
      const [rowText, colText] = key.split(':');
      const oldRow = Number(rowText);
      const cellCol = Number(colText);
      if (!Number.isInteger(oldRow) || !Number.isInteger(cellCol)) continue;
      const newRow = oldToNew.get(oldRow);
      if (newRow === undefined) continue;
      next[`${newRow}:${cellCol}`] = value;
    }
    return Object.keys(next).length > 0 ? next : undefined;
  };

  const nextTable: TableData = {
    ...table,
    rows: nextRows,
    ...(table.rowHeights ? { rowHeights: nextHeights } : {}),
    ...(table.cellBg ? { cellBg: remapStyles(table.cellBg) } : {}),
    ...(table.cellAlign ? { cellAlign: remapStyles(table.cellAlign) } : {}),
  };
  return { ok: true, table: nextTable, changed: true, sortedCount: bodyLength };
}
