import { cellPosition, type CellPosition } from './tableSelection';

export type TableArrowDirection = 'up' | 'down' | 'left' | 'right';

/** Next visible (non-covered) cell in a logical table grid, skipping merged spans. */
export function adjacentTableCell(
  grid: HTMLTableCellElement[][],
  position: CellPosition,
  direction: TableArrowDirection,
): { cell: HTMLTableCellElement; pos: CellPosition } | null {
  const current = grid[position.row]?.[position.col];
  if (!current) return null;
  let row = position.row;
  let col = position.col;
  const [dr, dc] = direction === 'up'
    ? [-1, 0]
    : direction === 'down'
      ? [1, 0]
      : direction === 'left'
        ? [0, -1]
        : [0, 1];
  const maxSteps = direction === 'up' || direction === 'down'
    ? grid.length
    : Math.max(0, ...grid.map((line) => line.length));
  for (let step = 0; step < maxSteps; step += 1) {
    row += dr;
    col += dc;
    if (row < 0 || row >= grid.length) return null;
    const line = grid[row];
    if (!line || col < 0 || col >= line.length) return null;
    const candidate = line[col];
    if (!candidate || candidate === current) continue;
    const anchor = cellPosition(grid, candidate);
    if (anchor) return { cell: candidate, pos: anchor };
  }
  return null;
}

/** True when nothing but zero-width placeholders sits before/after the caret in this cell. */
export function caretAtTextEdge(cell: HTMLElement, range: Range, edge: 'start' | 'end'): boolean {
  if (!range.collapsed) return false;
  const probe = document.createRange();
  try {
    probe.selectNodeContents(cell);
    if (edge === 'end') probe.setStart(range.endContainer, range.endOffset);
    else probe.setEnd(range.startContainer, range.startOffset);
  } catch {
    return false;
  }
  return probe.toString().replace(/\u200b/g, '').length === 0;
}

function firstTextNode(root: Node): Text | null {
  if (root.nodeType === Node.TEXT_NODE) {
    return (root as Text).data.length > 0 ? (root as Text) : null;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode() as Text | null;
  while (node && node.data.length === 0) node = walker.nextNode() as Text | null;
  return node;
}

function lastTextNode(root: Node): Text | null {
  if (root.nodeType === Node.TEXT_NODE) {
    return (root as Text).data.length > 0 ? (root as Text) : null;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let node = walker.nextNode() as Text | null;
  while (node) {
    if (node.data.length > 0) last = node;
    node = walker.nextNode() as Text | null;
  }
  return last;
}

/** Element-boundary carets can report a zero-size rect; map them to a neighboring text edge. */
function collapsedCaretRange(range: Range): Range {
  const caret = range.cloneRange();
  caret.collapse(true);
  if (caret.startContainer instanceof Element) {
    const container = caret.startContainer;
    const offset = caret.startOffset;
    const child = offset > 0 ? container.childNodes[offset - 1] : container.childNodes[offset];
    const text = child ? (offset > 0 ? lastTextNode(child) : firstTextNode(child)) : null;
    if (text) {
      try {
        const normalized = document.createRange();
        normalized.setStart(text, offset > 0 ? text.data.length : 0);
        normalized.collapse(true);
        return normalized;
      } catch {
        /* keep the original range */
      }
    }
  }
  return caret;
}

function collapsedCaretRect(range: Range): DOMRect | null {
  try {
    const caret = collapsedCaretRange(range);
    const rect = caret.getBoundingClientRect();
    if (rect.height > 0 && (rect.top > 0 || rect.bottom > 0)) return rect;
  } catch {
    /* fall back to text boundary checks below */
  }
  return null;
}

function textRects(range: Range): DOMRect[] {
  try {
    return Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
  } catch {
    return [];
  }
}

function caretOnFirstLine(cell: HTMLElement, range: Range): boolean {
  const caretRect = collapsedCaretRect(range);
  if (!caretRect) return caretAtTextEdge(cell, range, 'start');
  const before = document.createRange();
  before.selectNodeContents(cell);
  try {
    before.setEnd(range.startContainer, range.startOffset);
  } catch {
    return caretAtTextEdge(cell, range, 'start');
  }
  return !textRects(before).some((rect) => rect.bottom <= caretRect.top + 2);
}

function caretOnLastLine(cell: HTMLElement, range: Range): boolean {
  const caretRect = collapsedCaretRect(range);
  if (!caretRect) return caretAtTextEdge(cell, range, 'end');
  const after = document.createRange();
  after.selectNodeContents(cell);
  try {
    after.setStart(range.endContainer, range.endOffset);
  } catch {
    return caretAtTextEdge(cell, range, 'end');
  }
  return !textRects(after).some((rect) => rect.top >= caretRect.bottom - 2);
}

/**
 * Cell-to-cell arrow navigation only triggers on the cell boundary:
 * left/right at the text start/end, up/down on the first/last visual line.
 * Arrows inside multi-line cell text keep their normal caret behavior.
 */
export function caretAtCellBoundary(cell: HTMLElement, range: Range, direction: TableArrowDirection): boolean {
  if (!range.collapsed) return false;
  if (direction === 'left') return caretAtTextEdge(cell, range, 'start');
  if (direction === 'right') return caretAtTextEdge(cell, range, 'end');
  if (direction === 'up') return caretOnFirstLine(cell, range);
  return caretOnLastLine(cell, range);
}
