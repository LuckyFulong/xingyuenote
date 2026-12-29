import type { TableData } from '../../types.ts';

export interface TableRegionBounds {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface TableRegionNumericStats {
  totalCells: number;
  nonEmptyCount: number;
  numericCount: number;
  sum: number;
  avg: number;
  min: number;
  max: number;
}

const HTML_ENTITY_DECODE: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

function cellHtmlToPlain(html: string): string {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (m) => HTML_ENTITY_DECODE[m] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses a numeric cell string (supporting commas, currency symbols, and percent).
 * Returns null if the cell does not represent a clean finite number.
 */
export function parseNumericCellValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let normalized = trimmed
    .replace(/[,_\s]/g, '')
    .replace(/^[¥$€£￥]+/, '')
    .replace(/[¥$€£￥]+$/, '');
  let isPercent = false;
  if (normalized.endsWith('%')) {
    isPercent = true;
    normalized = normalized.slice(0, -1);
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return null;
  const num = Number(normalized);
  if (!Number.isFinite(num)) return null;
  return isPercent ? num / 100 : num;
}

/** Computes count, non-empty count, sum, avg, min, and max for a table cell selection. */
export function computeRegionNumericStats(
  table: TableData,
  region: TableRegionBounds,
): TableRegionNumericStats {
  const r1 = Math.max(0, Math.min(region.r1, region.r2));
  const r2 = Math.min(table.rows.length - 1, Math.max(region.r1, region.r2));
  const colCount = table.rows[0]?.length ?? 0;
  const c1 = Math.max(0, Math.min(region.c1, region.c2));
  const c2 = Math.min(colCount - 1, Math.max(region.c1, region.c2));

  let totalCells = 0;
  let nonEmptyCount = 0;
  let numericCount = 0;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;

  for (let r = r1; r <= r2; r += 1) {
    const row = table.rows[r];
    if (!row) continue;
    for (let c = c1; c <= c2; c += 1) {
      totalCells += 1;
      const text = cellHtmlToPlain(row[c] ?? '');
      if (!text) continue;
      nonEmptyCount += 1;
      const num = parseNumericCellValue(text);
      if (num !== null) {
        numericCount += 1;
        sum += num;
        if (num < min) min = num;
        if (num > max) max = num;
      }
    }
  }

  return {
    totalCells,
    nonEmptyCount,
    numericCount,
    sum,
    avg: numericCount > 0 ? sum / numericCount : 0,
    min: numericCount > 0 ? min : 0,
    max: numericCount > 0 ? max : 0,
  };
}

/** Formats a computed numeric stat cleanly without floating-point noise. */
export function formatStatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) < 1e-12) return '0';
  const rounded = Math.round(value * 1e6) / 1e6;
  return String(rounded);
}
