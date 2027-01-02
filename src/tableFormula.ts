import { tableGrid, tableRows } from './tableSelection.ts';

/** Convert 0-based column index to Excel-style column letters (0 -> A, 25 -> Z, 26 -> AA). */
export function colIndexToLetters(index: number): string {
  let n = Math.floor(index);
  if (n < 0) return 'A';
  let result = '';
  while (n >= 0) {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

/** Convert Excel-style column letters to 0-based index (A -> 0, Z -> 25, AA -> 26). */
export function colLettersToIndex(letters: string): number {
  const upper = letters.trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(upper)) return -1;
  let result = 0;
  for (let i = 0; i < upper.length; i += 1) {
    result = result * 26 + (upper.charCodeAt(i) - 64);
  }
  return result - 1;
}

/** Parse a cell's display text into a finite number (supports commas, currency symbols, percent). */
export function parseInlineNumeric(raw: string): number | null {
  const trimmed = raw.replace(/\u200b/g, '').trim();
  if (!trimmed) return null;
  let normalized = trimmed
    .replace(/[,，_\s]/g, '')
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

/** Format a numeric formula result cleanly without floating-point noise. */
export function formatFormulaNumber(value: number): string {
  if (!Number.isFinite(value)) return '#除零';
  if (Math.abs(value) < 1e-12) return '0';
  const rounded = Math.round(value * 1e6) / 1e6;
  return String(rounded);
}

/** Normalize user-entered formula text (handles full-width symbols and optional leading '='). */
export function normalizeFormulaInput(raw: string): string {
  const trimmed = raw
    .replace(/\u200b/g, '')
    .replace(/＝/g, '=')
    .replace(/＋/g, '+')
    .replace(/－/g, '-')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',')
    .replace(/：/g, ':')
    .trim();
  if (!trimmed) return '';
  return trimmed.startsWith('=') ? trimmed : `=${trimmed}`;
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '^' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' }
  | { type: 'colon' };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && i + 1 < expr.length && /\d/.test(expr[i + 1]))) {
      let start = i;
      while (i < expr.length && /[\d.]/.test(expr[i])) i += 1;
      let val = Number(expr.slice(start, i));
      if (expr[i] === '%') {
        val /= 100;
        i += 1;
      }
      if (!Number.isFinite(val)) throw new Error('#公式错误');
      tokens.push({ type: 'num', value: val });
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let start = i;
      while (i < expr.length && /[a-zA-Z0-9]/.test(expr[i])) i += 1;
      tokens.push({ type: 'ident', value: expr.slice(start, i).toUpperCase() });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i += 1;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'colon' });
      i += 1;
      continue;
    }
    throw new Error('#公式错误');
  }

  // Insert implicit '*' for patterns like 0.5A, 2(A1+B1), (A+B)(C+D), A(B+1) is NOT implicit (function call).
  const expanded: Token[] = [];
  for (let idx = 0; idx < tokens.length; idx += 1) {
    const prev = expanded[expanded.length - 1];
    const curr = tokens[idx];
    if (prev) {
      const prevIsVal = prev.type === 'num' || prev.type === 'rparen';
      const currStartsVal = curr.type === 'ident' || curr.type === 'lparen' || curr.type === 'num';
      if (prevIsVal && currStartsVal) {
        expanded.push({ type: 'op', value: '*' });
      }
    }
    expanded.push(curr);
  }
  return expanded;
}

export interface FormulaEvalContext {
  row: number;
  col: number;
  rowCount: number;
  colCount: number;
  hasHeader: boolean;
  /** Resolve a cell's numeric value (null if empty/non-numeric). */
  getCellNumber: (r: number, c: number) => number | null;
  /** Check if a cell has any non-empty content or formula. */
  hasCellContent: (r: number, c: number) => boolean;
}

export interface FormulaEvalResult {
  ok: boolean;
  value?: number;
  text: string;
  /** True when all referenced cells were blank (so a column formula should stay blank). */
  allInputsEmpty?: boolean;
}

const CELL_REF_RE = /^([A-Z]{1,3})(\d+)$/;
const COL_REF_RE = /^([A-Z]{1,3})$/;

/** Evaluate a formula string like "=A2*B2", "=0.5A", "=SUM(ABOVE)" against a table context. */
export function evaluateFormulaExpression(rawFormula: string, ctx: FormulaEvalContext): FormulaEvalResult {
  const normalized = normalizeFormulaInput(rawFormula);
  if (!normalized.startsWith('=')) return { ok: false, text: '#公式错误' };
  const body = normalized.slice(1).trim();
  if (!body) return { ok: false, text: '#公式错误' };
  if (/#引用|#REF!/i.test(body)) return { ok: false, text: '#引用错误' };

  let tokens: Token[];
  try {
    tokens = tokenize(body);
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : '#公式错误' };
  }
  if (tokens.length === 0) return { ok: false, text: '#公式错误' };

  let pos = 0;
  let referencedAnyCell = false;
  let nonEmptyInputCount = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const resolveSingleRef = (ident: string): { r: number; c: number } | null => {
    const cellMatch = CELL_REF_RE.exec(ident);
    if (cellMatch) {
      const c = colLettersToIndex(cellMatch[1]);
      const r = Number(cellMatch[2]) - 1;
      if (c >= 0 && r >= 0) return { r, c };
      return null;
    }
    const colMatch = COL_REF_RE.exec(ident);
    if (colMatch) {
      const c = colLettersToIndex(colMatch[1]);
      if (c >= 0) return { r: ctx.row, c };
    }
    return null;
  };

  const readCellNumeric = (r: number, c: number): number => {
    referencedAnyCell = true;
    if (r < 0 || r >= ctx.rowCount || c < 0 || c >= ctx.colCount) return 0;
    if (ctx.hasCellContent(r, c)) nonEmptyInputCount += 1;
    return ctx.getCellNumber(r, c) ?? 0;
  };

  const collectDirectionValues = (dir: string): number[] => {
    const values: number[] = [];
    referencedAnyCell = true;
    const minRow = ctx.hasHeader ? 1 : 0;
    if (dir === 'ABOVE') {
      for (let r = minRow; r < ctx.row; r += 1) {
        if (ctx.hasCellContent(r, ctx.col)) {
          const n = ctx.getCellNumber(r, ctx.col);
          if (n !== null) {
            nonEmptyInputCount += 1;
            values.push(n);
          }
        }
      }
    } else if (dir === 'BELOW') {
      for (let r = ctx.row + 1; r < ctx.rowCount; r += 1) {
        if (ctx.hasCellContent(r, ctx.col)) {
          const n = ctx.getCellNumber(r, ctx.col);
          if (n !== null) {
            nonEmptyInputCount += 1;
            values.push(n);
          }
        }
      }
    } else if (dir === 'LEFT') {
      for (let c = 0; c < ctx.col; c += 1) {
        if (ctx.hasCellContent(ctx.row, c)) {
          const n = ctx.getCellNumber(ctx.row, c);
          if (n !== null) {
            nonEmptyInputCount += 1;
            values.push(n);
          }
        }
      }
    } else if (dir === 'RIGHT') {
      for (let c = ctx.col + 1; c < ctx.colCount; c += 1) {
        if (ctx.hasCellContent(ctx.row, c)) {
          const n = ctx.getCellNumber(ctx.row, c);
          if (n !== null) {
            nonEmptyInputCount += 1;
            values.push(n);
          }
        }
      }
    }
    return values;
  };

  const collectRangeValues = (startIdent: string, endIdent: string): number[] => {
    const a = resolveSingleRef(startIdent);
    const b = resolveSingleRef(endIdent);
    if (!a || !b) throw new Error('#公式错误');
    const r1 = Math.max(0, Math.min(a.r, b.r));
    const r2 = Math.min(ctx.rowCount - 1, Math.max(a.r, b.r));
    const c1 = Math.max(0, Math.min(a.c, b.c));
    const c2 = Math.min(ctx.colCount - 1, Math.max(a.c, b.c));
    const values: number[] = [];
    referencedAnyCell = true;
    for (let r = r1; r <= r2; r += 1) {
      for (let c = c1; c <= c2; c += 1) {
        if (ctx.hasCellContent(r, c)) {
          const n = ctx.getCellNumber(r, c);
          if (n !== null) {
            nonEmptyInputCount += 1;
            values.push(n);
          }
        }
      }
    }
    return values;
  };

  const parseExpression = (): number => {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek() as { value: string }).value.match(/^[+-]$/)) {
      const op = (consume() as { type: 'op'; value: '+' | '-' }).value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parsePower();
    while (peek()?.type === 'op' && (peek() as { value: string }).value.match(/^[*/]$/)) {
      const op = (consume() as { type: 'op'; value: '*' | '/' }).value;
      const right = parsePower();
      if (op === '/') {
        if (Math.abs(right) < 1e-15) throw new Error('#除零');
        left /= right;
      } else {
        left *= right;
      }
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek()?.type === 'op' && (peek() as { value: string }).value === '^') {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    const tok = peek();
    if (tok?.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      consume();
      const v = parseUnary();
      return tok.value === '-' ? -v : v;
    }
    return parsePrimary();
  };

  const parseFunctionCall = (fnName: string): number => {
    consume(); // '('
    const values: number[] = [];
    if (peek()?.type !== 'rparen') {
      while (true) {
        const cur = peek();
        const next = tokens[pos + 1];
        if (cur?.type === 'ident' && ['ABOVE', 'BELOW', 'LEFT', 'RIGHT'].includes(cur.value) && (next?.type === 'comma' || next?.type === 'rparen')) {
          consume();
          values.push(...collectDirectionValues(cur.value));
        } else if (cur?.type === 'ident' && next?.type === 'colon' && tokens[pos + 2]?.type === 'ident') {
          const startId = (consume() as { type: 'ident'; value: string }).value;
          consume(); // ':'
          const endId = (consume() as { type: 'ident'; value: string }).value;
          values.push(...collectRangeValues(startId, endId));
        } else {
          values.push(parseExpression());
        }
        if (peek()?.type === 'comma') {
          consume();
          continue;
        }
        break;
      }
    }
    if (peek()?.type !== 'rparen') throw new Error('#公式错误');
    consume(); // ')'

    switch (fnName) {
      case 'SUM':
        return values.reduce((acc, v) => acc + v, 0);
      case 'AVG':
      case 'AVERAGE':
        return values.length > 0 ? values.reduce((acc, v) => acc + v, 0) / values.length : 0;
      case 'MIN':
        return values.length > 0 ? Math.min(...values) : 0;
      case 'MAX':
        return values.length > 0 ? Math.max(...values) : 0;
      case 'COUNT':
        return values.length;
      case 'ROUND': {
        const val = values[0] ?? 0;
        const digits = Math.max(0, Math.min(8, Math.round(values[1] ?? 0)));
        const factor = Math.pow(10, digits);
        return Math.round(val * factor) / factor;
      }
      default:
        throw new Error('#公式错误');
    }
  };

  const parsePrimary = (): number => {
    const tok = peek();
    if (!tok) throw new Error('#公式错误');
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'lparen') {
      consume();
      const val = parseExpression();
      if (peek()?.type !== 'rparen') throw new Error('#公式错误');
      consume();
      return val;
    }
    if (tok.type === 'ident') {
      consume();
      if (peek()?.type === 'lparen') {
        return parseFunctionCall(tok.value);
      }
      const ref = resolveSingleRef(tok.value);
      if (!ref) throw new Error('#公式错误');
      return readCellNumeric(ref.r, ref.c);
    }
    throw new Error('#公式错误');
  };

  try {
    const value = parseExpression();
    if (pos < tokens.length) throw new Error('#公式错误');
    if (!Number.isFinite(value)) return { ok: false, text: '#除零' };
    return {
      ok: true,
      value,
      text: formatFormulaNumber(value),
      allInputsEmpty: referencedAnyCell && nonEmptyInputCount === 0,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '#公式错误';
    return { ok: false, text: msg.startsWith('#') ? msg : '#公式错误' };
  }
}

/* ---------------- Inline HTML table DOM integration ---------------- */

export function getColumnFormulas(table: HTMLTableElement): Record<number, string> {
  const raw = table.getAttribute('data-col-formulas');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<number, string> = {};
    for (const [key, val] of Object.entries(parsed)) {
      const col = Number(key);
      if (Number.isInteger(col) && col >= 0 && typeof val === 'string' && val.trim()) {
        out[col] = normalizeFormulaInput(val);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function setColumnFormula(table: HTMLTableElement, col: number, formula: string | null): void {
  const map = getColumnFormulas(table);
  const cleaned = formula ? normalizeFormulaInput(formula) : '';
  if (cleaned) {
    map[col] = cleaned;
  } else {
    delete map[col];
  }
  const keys = Object.keys(map);
  if (keys.length === 0) {
    table.removeAttribute('data-col-formulas');
  } else {
    table.setAttribute('data-col-formulas', JSON.stringify(map));
  }
}

/** Shift column formula indices when columns are inserted or deleted. */
export function shiftColumnFormulas(table: HTMLTableElement, atCol: number, delta: 1 | -1): void {
  const current = getColumnFormulas(table);
  const entries = Object.entries(current);
  if (entries.length === 0) return;
  const next: Record<number, string> = {};
  for (const [k, expr] of entries) {
    const c = Number(k);
    if (delta === -1 && c === atCol) continue;
    const shifted = c >= atCol ? c + delta : c;
    if (shifted >= 0) next[shifted] = expr;
  }
  if (Object.keys(next).length === 0) {
    table.removeAttribute('data-col-formulas');
  } else {
    table.setAttribute('data-col-formulas', JSON.stringify(next));
  }
}

const CELL_REF_PRESERVE_CASE_RE = /^([A-Za-z]{1,3})(\d+)$/;

function parseCellRowRef(ident: string): { col: string; row: number } | null {
  const match = CELL_REF_PRESERVE_CASE_RE.exec(ident);
  if (!match) return null;
  const row = Number(match[2]);
  if (!Number.isInteger(row) || row < 1) return null;
  return { col: match[1], row };
}

function remapIdentRow(ident: string, rowMap: ReadonlyMap<number, number>): { text: string; changed: boolean } {
  const parsed = parseCellRowRef(ident);
  if (!parsed) return { text: ident, changed: false };
  const mapped = rowMap.get(parsed.row);
  if (mapped === undefined || !Number.isInteger(mapped) || mapped < 1 || mapped === parsed.row) {
    return { text: ident, changed: false };
  }
  return { text: `${parsed.col}${mapped}`, changed: true };
}

/**
 * Rewrite 1-based row numbers in cell references inside a formula after rows are reordered.
 * - Same-row ranges (e.g. `C2:D2`) and standalone cell refs (including implicit multiply like `0.5A2`) follow `rowMap`.
 * - Multi-row ranges (e.g. `B2:B4`, `C2:D5`) are preserved verbatim so aggregates do not shrink or invert.
 * - Column-only refs (`A`, `0.5A`), function names (`SUM`), and direction keywords (`ABOVE`) stay untouched.
 */
export function remapFormulaRowRefs(rawFormula: string, rowMap: ReadonlyMap<number, number>): string {
  if (rowMap.size === 0 || !rawFormula.trim()) return rawFormula;
  const normalized = normalizeFormulaInput(rawFormula);
  if (!normalized.startsWith('=')) return rawFormula;

  let out = '=';
  let changed = false;
  let i = 1;
  const len = normalized.length;

  const skipWhitespace = (from: number): number => {
    let idx = from;
    while (idx < len && /\s/.test(normalized[idx])) idx += 1;
    return idx;
  };

  while (i < len) {
    const ch = normalized[i];
    if (/\d/.test(ch) || (ch === '.' && i + 1 < len && /\d/.test(normalized[i + 1]))) {
      const start = i;
      while (i < len && /[\d.]/.test(normalized[i])) i += 1;
      if (normalized[i] === '%') i += 1;
      out += normalized.slice(start, i);
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      const start1 = i;
      while (i < len && /[a-zA-Z0-9]/.test(normalized[i])) i += 1;
      const ident1 = normalized.slice(start1, i);
      const afterIdent1 = skipWhitespace(i);
      if (normalized[afterIdent1] === '(') {
        // Function name: copy verbatim.
        out += ident1;
        continue;
      }
      if (normalized[afterIdent1] === ':') {
        const start2 = skipWhitespace(afterIdent1 + 1);
        if (start2 < len && /[a-zA-Z]/.test(normalized[start2])) {
          let end2 = start2;
          while (end2 < len && /[a-zA-Z0-9]/.test(normalized[end2])) end2 += 1;
          const ident2 = normalized.slice(start2, end2);
          const afterIdent2 = skipWhitespace(end2);
          if (normalized[afterIdent2] !== '(') {
            const ref1 = parseCellRowRef(ident1);
            const ref2 = parseCellRowRef(ident2);
            const between = normalized.slice(i, start2);
            if (ref1 && ref2 && ref1.row !== ref2.row) {
              // Multi-row vertical / 2D range: keep endpoints verbatim so the span stays intact.
              out += `${ident1}${between}${ident2}`;
            } else {
              const r1 = remapIdentRow(ident1, rowMap);
              const r2 = remapIdentRow(ident2, rowMap);
              if (r1.changed || r2.changed) changed = true;
              out += `${r1.text}${between}${r2.text}`;
            }
            i = end2;
            continue;
          }
        }
      }
      const remapped = remapIdentRow(ident1, rowMap);
      if (remapped.changed) changed = true;
      out += remapped.text;
      continue;
    }
    out += ch;
    i += 1;
  }

  return changed ? out : rawFormula;
}

/** Rewrite cell and column formulas in a direct inline table after a row permutation. */
export function remapInlineTableFormulasForRowOrder(
  table: HTMLTableElement,
  oldToNewRow1Based: ReadonlyMap<number, number>,
): boolean {
  if (oldToNewRow1Based.size === 0) return false;
  let changed = false;
  for (const tr of tableRows(table)) {
    const cells = Array.from(tr.cells).filter((c) => c.closest('table') === table);
    for (const cell of cells) {
      const formula = cell.getAttribute('data-formula');
      if (!formula) continue;
      const next = remapFormulaRowRefs(formula, oldToNewRow1Based);
      if (next !== formula) {
        cell.setAttribute('data-formula', next);
        changed = true;
      }
    }
  }
  const colFormulas = getColumnFormulas(table);
  const colEntries = Object.entries(colFormulas);
  if (colEntries.length > 0) {
    let colChanged = false;
    const nextColFormulas: Record<number, string> = {};
    for (const [k, expr] of colEntries) {
      const col = Number(k);
      const nextExpr = remapFormulaRowRefs(expr, oldToNewRow1Based);
      nextColFormulas[col] = nextExpr;
      if (nextExpr !== expr) colChanged = true;
    }
    if (colChanged) {
      table.setAttribute('data-col-formulas', JSON.stringify(nextColFormulas));
      changed = true;
    }
  }
  return changed;
}

const DIRECTION_KEYWORDS = new Set(['ABOVE', 'BELOW', 'LEFT', 'RIGHT']);

function skipFormulaWhitespace(source: string, from: number): number {
  let idx = from;
  while (idx < source.length && /\s/.test(source[idx])) idx += 1;
  return idx;
}

interface ParsedColOrCellRef {
  colLetters: string;
  colIdx: number;
  rowSuffix: string;
  isLower: boolean;
}

function parseColOrCellRef(ident: string): ParsedColOrCellRef | null {
  const cellMatch = CELL_REF_PRESERVE_CASE_RE.exec(ident);
  if (cellMatch) {
    const colLetters = cellMatch[1];
    const colIdx = colLettersToIndex(colLetters);
    if (colIdx < 0) return null;
    return { colLetters, colIdx, rowSuffix: cellMatch[2], isLower: colLetters === colLetters.toLowerCase() };
  }
  if (/^[A-Za-z]{1,3}$/.test(ident) && !DIRECTION_KEYWORDS.has(ident.toUpperCase())) {
    const colIdx = colLettersToIndex(ident);
    if (colIdx < 0) return null;
    return { colLetters: ident, colIdx, rowSuffix: '', isLower: ident === ident.toLowerCase() };
  }
  return null;
}

function formatColLetters(idx: number, isLower: boolean): string {
  const letters = colIndexToLetters(idx);
  return isLower ? letters.toLowerCase() : letters;
}

/**
 * Shift 1-based row references after inserting (`delta = 1`) or deleting (`delta = -1`) a row.
 * Ranges expand/shrink when mutated inside their span; deleted single refs become `#引用`.
 */
export function remapFormulaRefsForRowMutation(rawFormula: string, atRow1Based: number, delta: 1 | -1): string {
  if (!rawFormula.trim() || !Number.isInteger(atRow1Based) || atRow1Based < 1) return rawFormula;
  const normalized = normalizeFormulaInput(rawFormula);
  if (!normalized.startsWith('=')) return rawFormula;

  const shiftRowIdent = (ident: string): { text: string; changed: boolean } => {
    const parsed = parseCellRowRef(ident);
    if (!parsed) return { text: ident, changed: false };
    if (delta === 1) {
      if (parsed.row >= atRow1Based) return { text: `${parsed.col}${parsed.row + 1}`, changed: true };
      return { text: ident, changed: false };
    }
    if (parsed.row > atRow1Based) return { text: `${parsed.col}${parsed.row - 1}`, changed: true };
    if (parsed.row === atRow1Based) return { text: '#引用', changed: true };
    return { text: ident, changed: false };
  };

  let out = '=';
  let changed = false;
  let i = 1;
  const len = normalized.length;

  while (i < len) {
    const ch = normalized[i];
    if (/\d/.test(ch) || (ch === '.' && i + 1 < len && /\d/.test(normalized[i + 1]))) {
      const start = i;
      while (i < len && /[\d.]/.test(normalized[i])) i += 1;
      if (normalized[i] === '%') i += 1;
      out += normalized.slice(start, i);
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      const start1 = i;
      while (i < len && /[a-zA-Z0-9]/.test(normalized[i])) i += 1;
      const ident1 = normalized.slice(start1, i);
      const afterIdent1 = skipFormulaWhitespace(normalized, i);
      if (normalized[afterIdent1] === '(') {
        out += ident1;
        continue;
      }
      if (normalized[afterIdent1] === ':') {
        const start2 = skipFormulaWhitespace(normalized, afterIdent1 + 1);
        if (start2 < len && /[a-zA-Z]/.test(normalized[start2])) {
          let end2 = start2;
          while (end2 < len && /[a-zA-Z0-9]/.test(normalized[end2])) end2 += 1;
          const ident2 = normalized.slice(start2, end2);
          const afterIdent2 = skipFormulaWhitespace(normalized, end2);
          if (normalized[afterIdent2] !== '(') {
            const ref1 = parseCellRowRef(ident1);
            const ref2 = parseCellRowRef(ident2);
            const between = normalized.slice(i, start2);
            if (ref1 && ref2) {
              const minR = Math.min(ref1.row, ref2.row);
              const maxR = Math.max(ref1.row, ref2.row);
              const firstIsMin = ref1.row <= ref2.row;
              if (delta === 1) {
                if (atRow1Based <= minR) {
                  out += `${ref1.col}${ref1.row + 1}${between}${ref2.col}${ref2.row + 1}`;
                  changed = true;
                } else if (atRow1Based <= maxR) {
                  const n1 = firstIsMin ? ref1.row : ref1.row + 1;
                  const n2 = firstIsMin ? ref2.row + 1 : ref2.row;
                  out += `${ref1.col}${n1}${between}${ref2.col}${n2}`;
                  changed = true;
                } else {
                  out += `${ident1}${between}${ident2}`;
                }
              } else if (atRow1Based < minR) {
                out += `${ref1.col}${ref1.row - 1}${between}${ref2.col}${ref2.row - 1}`;
                changed = true;
              } else if (atRow1Based <= maxR) {
                if (minR === maxR) {
                  out += '#引用';
                } else {
                  const n1 = firstIsMin ? ref1.row : ref1.row - 1;
                  const n2 = firstIsMin ? ref2.row - 1 : ref2.row;
                  out += `${ref1.col}${n1}${between}${ref2.col}${n2}`;
                }
                changed = true;
              } else {
                out += `${ident1}${between}${ident2}`;
              }
            } else {
              const r1 = shiftRowIdent(ident1);
              const r2 = shiftRowIdent(ident2);
              if (r1.changed || r2.changed) changed = true;
              out += `${r1.text}${between}${r2.text}`;
            }
            i = end2;
            continue;
          }
        }
      }
      const remapped = shiftRowIdent(ident1);
      if (remapped.changed) changed = true;
      out += remapped.text;
      continue;
    }
    out += ch;
    i += 1;
  }

  return changed ? out : rawFormula;
}

/**
 * Shift 0-based column references (both cell refs like `B2` and column-only refs like `=A*B` / `=0.5A`)
 * after inserting (`delta = 1`) or deleting (`delta = -1`) a column.
 * Ranges expand/shrink when mutated inside their span; deleted single refs become `#引用`.
 */
export function remapFormulaRefsForColMutation(rawFormula: string, atCol0Based: number, delta: 1 | -1): string {
  if (!rawFormula.trim() || !Number.isInteger(atCol0Based) || atCol0Based < 0) return rawFormula;
  const normalized = normalizeFormulaInput(rawFormula);
  if (!normalized.startsWith('=')) return rawFormula;

  const shiftColIdent = (ident: string): { text: string; changed: boolean } => {
    const parsed = parseColOrCellRef(ident);
    if (!parsed) return { text: ident, changed: false };
    if (delta === 1) {
      if (parsed.colIdx >= atCol0Based) {
        return { text: `${formatColLetters(parsed.colIdx + 1, parsed.isLower)}${parsed.rowSuffix}`, changed: true };
      }
      return { text: ident, changed: false };
    }
    if (parsed.colIdx > atCol0Based) {
      return { text: `${formatColLetters(parsed.colIdx - 1, parsed.isLower)}${parsed.rowSuffix}`, changed: true };
    }
    if (parsed.colIdx === atCol0Based) return { text: '#引用', changed: true };
    return { text: ident, changed: false };
  };

  let out = '=';
  let changed = false;
  let i = 1;
  const len = normalized.length;

  while (i < len) {
    const ch = normalized[i];
    if (/\d/.test(ch) || (ch === '.' && i + 1 < len && /\d/.test(normalized[i + 1]))) {
      const start = i;
      while (i < len && /[\d.]/.test(normalized[i])) i += 1;
      if (normalized[i] === '%') i += 1;
      out += normalized.slice(start, i);
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      const start1 = i;
      while (i < len && /[a-zA-Z0-9]/.test(normalized[i])) i += 1;
      const ident1 = normalized.slice(start1, i);
      const afterIdent1 = skipFormulaWhitespace(normalized, i);
      if (normalized[afterIdent1] === '(') {
        out += ident1;
        continue;
      }
      if (normalized[afterIdent1] === ':') {
        const start2 = skipFormulaWhitespace(normalized, afterIdent1 + 1);
        if (start2 < len && /[a-zA-Z]/.test(normalized[start2])) {
          let end2 = start2;
          while (end2 < len && /[a-zA-Z0-9]/.test(normalized[end2])) end2 += 1;
          const ident2 = normalized.slice(start2, end2);
          const afterIdent2 = skipFormulaWhitespace(normalized, end2);
          if (normalized[afterIdent2] !== '(') {
            const p1 = parseColOrCellRef(ident1);
            const p2 = parseColOrCellRef(ident2);
            const between = normalized.slice(i, start2);
            if (p1 && p2) {
              const minC = Math.min(p1.colIdx, p2.colIdx);
              const maxC = Math.max(p1.colIdx, p2.colIdx);
              const firstIsMin = p1.colIdx <= p2.colIdx;
              if (delta === 1) {
                if (atCol0Based <= minC) {
                  out += `${formatColLetters(p1.colIdx + 1, p1.isLower)}${p1.rowSuffix}${between}${formatColLetters(p2.colIdx + 1, p2.isLower)}${p2.rowSuffix}`;
                  changed = true;
                } else if (atCol0Based <= maxC) {
                  const c1 = firstIsMin ? p1.colIdx : p1.colIdx + 1;
                  const c2 = firstIsMin ? p2.colIdx + 1 : p2.colIdx;
                  out += `${formatColLetters(c1, p1.isLower)}${p1.rowSuffix}${between}${formatColLetters(c2, p2.isLower)}${p2.rowSuffix}`;
                  changed = true;
                } else {
                  out += `${ident1}${between}${ident2}`;
                }
              } else if (atCol0Based < minC) {
                out += `${formatColLetters(p1.colIdx - 1, p1.isLower)}${p1.rowSuffix}${between}${formatColLetters(p2.colIdx - 1, p2.isLower)}${p2.rowSuffix}`;
                changed = true;
              } else if (atCol0Based <= maxC) {
                if (minC === maxC) {
                  out += '#引用';
                } else {
                  const c1 = firstIsMin ? p1.colIdx : p1.colIdx - 1;
                  const c2 = firstIsMin ? p2.colIdx - 1 : p2.colIdx;
                  out += `${formatColLetters(c1, p1.isLower)}${p1.rowSuffix}${between}${formatColLetters(c2, p2.isLower)}${p2.rowSuffix}`;
                }
                changed = true;
              } else {
                out += `${ident1}${between}${ident2}`;
              }
            } else {
              const r1 = shiftColIdent(ident1);
              const r2 = shiftColIdent(ident2);
              if (r1.changed || r2.changed) changed = true;
              out += `${r1.text}${between}${r2.text}`;
            }
            i = end2;
            continue;
          }
        }
      }
      const remapped = shiftColIdent(ident1);
      if (remapped.changed) changed = true;
      out += remapped.text;
      continue;
    }
    out += ch;
    i += 1;
  }

  return changed ? out : rawFormula;
}

/** Rewrite cell and column formulas in a direct inline table after inserting/deleting a row. */
export function remapInlineTableFormulasForRowMutation(
  table: HTMLTableElement,
  atRow0Based: number,
  delta: 1 | -1,
): boolean {
  const atRow1Based = atRow0Based + 1;
  let changed = false;
  for (const tr of tableRows(table)) {
    const cells = Array.from(tr.cells).filter((c) => c.closest('table') === table);
    for (const cell of cells) {
      const formula = cell.getAttribute('data-formula');
      if (!formula) continue;
      const next = remapFormulaRefsForRowMutation(formula, atRow1Based, delta);
      if (next !== formula) {
        cell.setAttribute('data-formula', next);
        changed = true;
      }
    }
  }
  const colFormulas = getColumnFormulas(table);
  const colEntries = Object.entries(colFormulas);
  if (colEntries.length > 0) {
    let colChanged = false;
    const nextColFormulas: Record<number, string> = {};
    for (const [k, expr] of colEntries) {
      const col = Number(k);
      const nextExpr = remapFormulaRefsForRowMutation(expr, atRow1Based, delta);
      nextColFormulas[col] = nextExpr;
      if (nextExpr !== expr) colChanged = true;
    }
    if (colChanged) {
      table.setAttribute('data-col-formulas', JSON.stringify(nextColFormulas));
      changed = true;
    }
  }
  return changed;
}

/** Shift column-formula keys and rewrite column refs across a direct inline table after inserting/deleting a column. */
export function remapInlineTableFormulasForColMutation(
  table: HTMLTableElement,
  atCol0Based: number,
  delta: 1 | -1,
): boolean {
  const beforeColMap = table.getAttribute('data-col-formulas');
  shiftColumnFormulas(table, atCol0Based, delta);
  let changed = table.getAttribute('data-col-formulas') !== beforeColMap;

  for (const tr of tableRows(table)) {
    const cells = Array.from(tr.cells).filter((c) => c.closest('table') === table);
    for (const cell of cells) {
      const formula = cell.getAttribute('data-formula');
      if (!formula) continue;
      const next = remapFormulaRefsForColMutation(formula, atCol0Based, delta);
      if (next !== formula) {
        cell.setAttribute('data-formula', next);
        changed = true;
      }
    }
  }
  const colFormulas = getColumnFormulas(table);
  const colEntries = Object.entries(colFormulas);
  if (colEntries.length > 0) {
    let colChanged = false;
    const nextColFormulas: Record<number, string> = {};
    for (const [k, expr] of colEntries) {
      const col = Number(k);
      const nextExpr = remapFormulaRefsForColMutation(expr, atCol0Based, delta);
      nextColFormulas[col] = nextExpr;
      if (nextExpr !== expr) colChanged = true;
    }
    if (colChanged) {
      table.setAttribute('data-col-formulas', JSON.stringify(nextColFormulas));
      changed = true;
    }
  }
  return changed;
}

function readRawCellText(cell: HTMLTableCellElement): string {
  return (cell.textContent ?? '').replace(/\u200b/g, '').trim();
}

export interface FormulaEditSnapshot {
  text: string;
  formula: string | null;
  value: string | null;
  active: string | null;
}

/**
 * Decide whether clicking another cell in the same table should insert/replace
 * a cell reference (Excel-style) rather than committing the formula and moving focus.
 *
 * Returns true only when:
 * 1. The text before the caret ends with an operator/delimiter expecting a cell
 *    reference (`=`, `+`, `-`, `*`, `/`, `(`, `,`, `:`), OR
 * 2. The user *just* clicked a cell reference and hasn't typed yet, so clicking
 *    another cell replaces that just-picked reference (lets users fix a misclick).
 */
export function shouldFormulaPickCellReference(beforeCaret: string, justPickedRef: boolean): boolean {
  const cleaned = beforeCaret.replace(/\u200b/g, '');
  const trimmedStart = cleaned.trimStart();
  if (!trimmedStart.startsWith('=') && !trimmedStart.startsWith('＝')) return false;
  const trimmedEnd = cleaned.trimEnd();
  if (/[=＝+\-*×/÷(（,，:]$/.test(trimmedEnd)) return true;
  if (justPickedRef && /(?:[A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?)$/i.test(trimmedEnd)) return true;
  return false;
}

/** Restore a cell to its exact pre-edit state when the user cancels formula editing (Esc / ×). */
export function cancelCellFormulaEditing(cell: HTMLTableCellElement, snapshot: FormulaEditSnapshot): void {
  cell.textContent = snapshot.text;
  if (snapshot.formula !== null) cell.setAttribute('data-formula', snapshot.formula);
  else cell.removeAttribute('data-formula');
  if (snapshot.value !== null) cell.setAttribute('data-formula-value', snapshot.value);
  else cell.removeAttribute('data-formula-value');
  if (snapshot.active !== null) cell.setAttribute('data-formula-active', snapshot.active);
  else cell.removeAttribute('data-formula-active');
}

/** Reveal the raw formula text inside a cell when the user begins editing it. */
export function revealCellFormulaForEditing(cell: HTMLTableCellElement): boolean {
  const formula = cell.getAttribute('data-formula')?.trim();
  if (!formula) return false;
  if (readRawCellText(cell) !== formula) {
    cell.textContent = formula;
  }
  return true;
}

/** Commit any `=...` formula typed in a cell, or clear `data-formula` if replaced with plain text. */
export function commitCellFormulaIfNeeded(cell: HTMLTableCellElement): boolean {
  const raw = readRawCellText(cell);
  const prevFormula = cell.getAttribute('data-formula')?.trim() ?? '';
  const prevValue = cell.getAttribute('data-formula-value')?.trim() ?? '';
  if (raw === '=' || raw === '＝') {
    // Bare "=" with no expression: cancel cleanly rather than saving a broken formula.
    if (prevFormula) {
      cell.textContent = prevValue;
      return false;
    }
    cell.textContent = '';
    cell.removeAttribute('data-formula');
    cell.removeAttribute('data-formula-value');
    cell.removeAttribute('data-formula-active');
    return true;
  }
  if (raw.startsWith('=') || raw.startsWith('＝')) {
    const normalized = normalizeFormulaInput(raw);
    if (normalized !== prevFormula) {
      cell.setAttribute('data-formula', normalized);
      return true;
    }
    return false;
  }
  if (prevFormula) {
    if (raw === prevValue) {
      // User focused and left without altering the displayed result.
      return false;
    }
    cell.removeAttribute('data-formula');
    cell.removeAttribute('data-formula-value');
    cell.removeAttribute('data-formula-active');
    return true;
  }
  return false;
}

function clearStaleFormulaAttrs(cell: HTMLTableCellElement): boolean {
  const hadActive = cell.hasAttribute('data-formula-active');
  const hadValue = cell.hasAttribute('data-formula-value');
  if (!hadActive && !hadValue) return false;
  const wasError = cell.getAttribute('data-formula-active') === 'error';
  if (wasError && readRawCellText(cell).startsWith('#')) {
    cell.innerHTML = '<br>';
  }
  cell.removeAttribute('data-formula-active');
  cell.removeAttribute('data-formula-value');
  return true;
}

/**
 * Recalculate all cell-level and column-level formulas inside an inline `<table>`.
 * Skips mutating `editingCell` so the user's active typing is never overwritten.
 */
export function recalculateInlineTable(
  table: HTMLTableElement,
  editingCell?: HTMLTableCellElement | null,
): boolean {
  const grid = tableGrid(table);
  const rowCount = grid.length;
  if (rowCount === 0) return false;
  const colCount = Math.max(0, ...grid.map((r) => r.length));
  if (colCount === 0) return false;

  const hasHeader = table.classList.contains('has-header') && rowCount > 1;
  const colFormulas = getColumnFormulas(table);
  const hasAnyColFormula = Object.keys(colFormulas).length > 0;

  let hasAnyFormula = hasAnyColFormula;
  if (!hasAnyFormula) {
    for (let r = 0; r < rowCount && !hasAnyFormula; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        if (grid[r]?.[c]?.hasAttribute('data-formula')) {
          hasAnyFormula = true;
          break;
        }
      }
    }
  }
  if (!hasAnyFormula) {
    let cleared = false;
    const seen = new Set<HTMLTableCellElement>();
    for (let r = 0; r < rowCount; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        const cell = grid[r]?.[c];
        if (!cell || cell === editingCell || seen.has(cell)) continue;
        seen.add(cell);
        if (clearStaleFormulaAttrs(cell)) cleared = true;
      }
    }
    return cleared;
  }

  const startBodyRow = hasHeader ? 1 : 0;
  const cache = new Map<string, number | null>();
  const visiting = new Set<string>();
  const resultMap = new Map<HTMLTableCellElement, { text: string; active: 'true' | 'error' | null }>();

  const getEffectiveFormula = (r: number, c: number): { formula: string; isColumn: boolean } | null => {
    const cell = grid[r]?.[c];
    if (!cell) return null;
    const own = cell.getAttribute('data-formula')?.trim();
    if (own) return { formula: own, isColumn: false };
    if (r >= startBodyRow && cell.tagName !== 'TH' && colFormulas[c]) {
      return { formula: colFormulas[c], isColumn: true };
    }
    return null;
  };

  const evalCell = (r: number, c: number): number | null => {
    const key = `${r}:${c}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    const cell = grid[r]?.[c];
    if (!cell) return null;
    const eff = getEffectiveFormula(r, c);
    if (!eff) {
      const val = parseInlineNumeric(readRawCellText(cell));
      cache.set(key, val);
      return val;
    }
    if (visiting.has(key)) {
      throw new Error('#循环');
    }
    visiting.add(key);
    try {
      const res = evaluateFormulaExpression(eff.formula, {
        row: r,
        col: c,
        rowCount,
        colCount,
        hasHeader,
        getCellNumber: (rr, cc) => evalCell(rr, cc),
        hasCellContent: (rr, cc) => {
          const target = grid[rr]?.[cc];
          if (!target) return false;
          if (target.hasAttribute('data-formula')) return true;
          if (getEffectiveFormula(rr, cc)) return evalCell(rr, cc) !== null;
          return readRawCellText(target).length > 0;
        },
      });
      if (res.ok && res.allInputsEmpty && eff.isColumn) {
        cache.set(key, null);
        resultMap.set(cell, { text: '', active: null });
        return null;
      }
      if (!res.ok) {
        cache.set(key, null);
        resultMap.set(cell, { text: res.text, active: 'error' });
        if (res.text === '#循环' && visiting.size > 1) {
          throw new Error('#循环');
        }
        return null;
      }
      const num = res.value ?? 0;
      cache.set(key, num);
      resultMap.set(cell, { text: res.text, active: 'true' });
      return num;
    } catch (err) {
      const msg = err instanceof Error && err.message.startsWith('#') ? err.message : '#循环';
      cache.set(key, null);
      resultMap.set(cell, { text: msg, active: 'error' });
      if (msg === '#循环' && visiting.size > 1) {
        throw new Error('#循环');
      }
      return null;
    } finally {
      visiting.delete(key);
    }
  };

  let changed = false;
  for (let r = 0; r < rowCount; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      const cell = grid[r]?.[c];
      if (!cell) continue;
      if (getEffectiveFormula(r, c)) {
        evalCell(r, c);
      } else if (cell !== editingCell) {
        if (clearStaleFormulaAttrs(cell)) changed = true;
      }
    }
  }

  for (const [cell, outcome] of resultMap) {
    if (cell === editingCell) continue;
    const prevText = readRawCellText(cell);
    if (outcome.text === '') {
      if (prevText !== '') {
        cell.innerHTML = '<br>';
        changed = true;
      }
      cell.removeAttribute('data-formula-value');
      cell.removeAttribute('data-formula-active');
    } else {
      if (prevText !== outcome.text) {
        cell.textContent = outcome.text;
        changed = true;
      }
      cell.setAttribute('data-formula-value', outcome.text);
      if (outcome.active) cell.setAttribute('data-formula-active', outcome.active);
      else cell.removeAttribute('data-formula-active');
    }
  }
  return changed;
}

/** Apply lightweight A/B/C and 1/2/3 coordinate labels onto an active inline table. */
export function syncInlineTableCoordinateLabels(table: HTMLTableElement | null, host: HTMLElement | null): void {
  if (!host) return;
  host.querySelectorAll<HTMLTableElement>('table.inline-table[data-coords-visible]').forEach((t) => {
    if (t !== table) {
      t.removeAttribute('data-coords-visible');
      t.querySelectorAll('[data-col-label]').forEach((el) => el.removeAttribute('data-col-label'));
      t.querySelectorAll<HTMLElement>('[data-row-label]').forEach((el) => {
        el.removeAttribute('data-row-label');
        el.style.removeProperty('--row-label-offset');
      });
    }
  });
  if (!table || !table.isConnected) return;
  table.setAttribute('data-coords-visible', 'true');
  const rows = tableRows(table);
  const colFormulas = getColumnFormulas(table);
  const tableRect = table.getBoundingClientRect();
  const scale = table.offsetWidth > 0 && tableRect.width > 0 ? tableRect.width / table.offsetWidth : 1;
  rows.forEach((tr, r) => {
    const cells = Array.from(tr.cells).filter((c) => c.closest('table') === table);
    const rowLabelCell = cells.find((cell) => (cell.rowSpan || 1) <= 1) ?? cells[0];
    let logicalCol = 0;
    cells.forEach((cell) => {
      const span = Math.max(1, cell.colSpan || 1);
      if (r === 0) {
        const rangeLabel = span > 1
          ? `${colIndexToLetters(logicalCol)}–${colIndexToLetters(logicalCol + span - 1)}`
          : colIndexToLetters(logicalCol);
        let hasColFormulaInSpan = false;
        for (let c = logicalCol; c < logicalCol + span; c += 1) {
          if (colFormulas[c]) {
            hasColFormulaInSpan = true;
            break;
          }
        }
        const label = hasColFormulaInSpan ? `${rangeLabel} fx` : rangeLabel;
        cell.setAttribute('data-col-label', label);
      } else {
        cell.removeAttribute('data-col-label');
      }
      if (cell === rowLabelCell) {
        cell.setAttribute('data-row-label', String(r + 1));
        const offsetPx = Math.max(0, Math.round((cell.getBoundingClientRect().left - tableRect.left) / (scale || 1)));
        if (offsetPx > 0) {
          cell.style.setProperty('--row-label-offset', `${offsetPx}px`);
        } else {
          cell.style.removeProperty('--row-label-offset');
        }
      } else {
        cell.removeAttribute('data-row-label');
        cell.style.removeProperty('--row-label-offset');
      }
      logicalCol += span;
    });
  });
}
