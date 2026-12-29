export interface CellPosition { row: number; col: number }
export interface CellRect { top: number; left: number; bottom: number; right: number }

/** Expand row/column spans into logical grid coordinates. */
export function tableGrid(table: HTMLTableElement): HTMLTableCellElement[][] {
  const grid: HTMLTableCellElement[][] = [];
  // HTMLTableElement.rows includes rows from descendant nested tables. Keep
  // the grid scoped to rows and cells owned directly by this table.
  const rows = Array.from(table.querySelectorAll('tr')).filter(
    (row) => row.closest('table') === table,
  );
  rows.forEach((row, r) => {
    grid[r] ??= [];
    let c = 0;
    Array.from(row.cells).filter((cell) => cell.closest('table') === table).forEach((cell) => {
      const rowSpan = Math.max(1, cell.rowSpan || 1);
      const colSpan = Math.max(1, cell.colSpan || 1);
      while (grid[r][c]) c++;
      for (let y = r; y < r + rowSpan; y++) {
        grid[y] ??= [];
        for (let x = c; x < c + colSpan; x++) grid[y][x] = cell;
      }
      c += colSpan;
    });
  });
  return grid;
}

/** True logical column count across all rows of an expanded table grid. */
export function tableColumnCount(grid: HTMLTableCellElement[][] | null | undefined): number {
  if (!grid || grid.length === 0) return 0;
  let maxCols = 0;
  for (const row of grid) {
    if (row && row.length > maxCols) maxCols = row.length;
  }
  return maxCols;
}

/** Rows owned by this table only (HTMLTableElement.rows includes nested tables). */
export function tableRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.querySelectorAll('tr')).filter((row) => row.closest('table') === table);
}

function insertCellAt(row: HTMLTableRowElement, grid: HTMLTableCellElement[][], rowIndex: number, col: number): HTMLTableCellElement {
  const next = grid[rowIndex]?.slice(col).find((candidate) => {
    if (!candidate || candidate.parentElement !== row) return false;
    const position = cellPosition(grid, candidate);
    return position !== null && position.col >= col;
  });
  const cell = row.insertCell(next ? Array.from(row.cells).indexOf(next) : -1);
  cell.innerHTML = '<br>';
  return cell;
}

/** Insert a logical row at `at`, extending spans which cross the boundary. */
export function insertTableRow(table: HTMLTableElement, at: number): HTMLTableRowElement | null {
  const rows = tableRows(table);
  if (!rows.length) return null;
  const grid = tableGrid(table);
  const index = Math.max(0, Math.min(at, rows.length));
  const reference = rows[Math.min(index, rows.length - 1)];
  const fresh = table.insertRow(reference.rowIndex + (index < rows.length ? 0 : 1));
  const width = Math.max(0, ...grid.map((row) => row.length));
  for (let col = 0; col < width; col++) {
    const above = index > 0 ? grid[index - 1]?.[col] : undefined;
    if (above && cellPosition(grid, above)!.row < index && cellPosition(grid, above)!.row + above.rowSpan > index) {
      if (col === cellPosition(grid, above)!.col) above.rowSpan += 1;
      continue;
    }
    insertCellAt(fresh, grid, index, col);
  }
  return fresh;
}

/** Delete a logical row; spans are reduced and anchored cells are removed. */
export function deleteTableRow(table: HTMLTableElement, at: number): boolean {
  const rows = tableRows(table);
  if (rows.length <= 1 || at < 0 || at >= rows.length) return false;
  const grid = tableGrid(table);
  const row = rows[at];
  const nextRow = rows[at + 1];
  const cells = new Set(grid[at] ?? []);
  cells.forEach((cell) => {
    const pos = cellPosition(grid, cell);
    if (!pos) return;
    if (pos.row === at) {
      if (cell.rowSpan > 1 && nextRow) {
        cell.rowSpan -= 1;
        const next = grid[at + 1]?.slice(pos.col).find((candidate) => candidate?.parentElement === nextRow && cellPosition(grid, candidate)!.col > pos.col);
        nextRow.insertBefore(cell, next ?? null);
      } else cell.remove();
    }
    else if (pos.row < at) cell.rowSpan = Math.max(1, cell.rowSpan - 1);
  });
  row.remove();
  return true;
}

function syncColgroupOnInsert(table: HTMLTableElement, at: number) {
  const group = table.querySelector(':scope > colgroup');
  if (!group) return;
  const cols = Array.from(group.children).filter((c): c is HTMLElement => c.tagName === 'COL');
  if (cols.length === 0) return;
  const parsed = cols.map((c) => Number.parseFloat(c.style.width) || (100 / cols.length));
  const avg = parsed.reduce((sum, w) => sum + w, 0) / parsed.length;
  parsed.splice(Math.max(0, Math.min(at, parsed.length)), 0, avg);
  const total = parsed.reduce((sum, w) => sum + w, 0) || 100;
  group.replaceChildren(...parsed.map((w) => {
    const col = table.ownerDocument.createElement('col');
    col.style.width = `${(w / total * 100).toFixed(2)}%`;
    return col;
  }));
}

function syncColgroupOnDelete(table: HTMLTableElement, at: number) {
  const group = table.querySelector(':scope > colgroup');
  if (!group) return;
  const cols = Array.from(group.children).filter((c): c is HTMLElement => c.tagName === 'COL');
  if (at < 0 || at >= cols.length || cols.length <= 1) return;
  const parsed = cols.map((c) => Number.parseFloat(c.style.width) || (100 / cols.length));
  parsed.splice(at, 1);
  const total = parsed.reduce((sum, w) => sum + w, 0) || 100;
  group.replaceChildren(...parsed.map((w) => {
    const col = table.ownerDocument.createElement('col');
    col.style.width = `${(w / total * 100).toFixed(2)}%`;
    return col;
  }));
}

/** Insert a logical column at `at`, extending spans which cross it. */
export function insertTableColumn(table: HTMLTableElement, at: number): void {
  const rows = tableRows(table);
  const grid = tableGrid(table);
  const width = Math.max(0, ...grid.map((row) => row.length));
  const boundary = Math.max(0, Math.min(at, width));
  const extended = new Set<HTMLTableCellElement>();
  for (let r = 0; r < rows.length; r++) {
    const left = boundary > 0 ? grid[r]?.[boundary - 1] : undefined;
    const right = grid[r]?.[boundary];
    if (left && left === right) {
      if (!extended.has(left)) left.colSpan += 1;
      extended.add(left);
    } else if (left && right && left !== right) {
      // A row span may occupy one side of the boundary. Preserve its original
      // extent and insert into this row's own DOM cell sequence at the boundary.
      insertCellAt(rows[r], grid, r, boundary);
    } else {
      // For an occupied single side, keep the existing merged cell intact;
      // adding a cell in this row creates the new logical slot around it.
      insertCellAt(rows[r], grid, r, boundary);
    }
  }
  syncColgroupOnInsert(table, boundary);
}

/** Delete a logical column, preserving cells that span across the boundary. */
export function deleteTableColumn(table: HTMLTableElement, at: number): boolean {
  const grid = tableGrid(table);
  const width = tableColumnCount(grid);
  if (width <= 1 || at < 0 || at >= width) return false;
  const cells = new Set(grid.map((row) => row[at]).filter(Boolean));
  cells.forEach((cell) => {
    const pos = cellPosition(grid, cell);
    if (!pos) return;
    if (pos.col === at) {
      if (cell.colSpan > 1) cell.colSpan -= 1;
      else cell.remove();
    } else cell.colSpan = Math.max(1, cell.colSpan - 1);
  });
  syncColgroupOnDelete(table, at);
  return true;
}

export function cellPosition(grid: HTMLTableCellElement[][], cell: HTMLTableCellElement): CellPosition | null {
  for (let row = 0; row < grid.length; row++) {
    const col = grid[row].indexOf(cell);
    if (col !== -1) return { row, col };
  }
  return null;
}

/** Expand a selection until it includes every intersecting merged cell. */
export function selectionRect(grid: HTMLTableCellElement[][], a: CellPosition, b: CellPosition): CellRect {
  const rect = { top: Math.min(a.row, b.row), left: Math.min(a.col, b.col), bottom: Math.max(a.row, b.row), right: Math.max(a.col, b.col) };
  let changed = true;
  while (changed) {
    changed = false;
    for (let r = rect.top; r <= rect.bottom; r++) for (let c = rect.left; c <= rect.right; c++) {
      const cell = grid[r]?.[c];
      if (!cell) continue;
      const start = cellPosition(grid, cell)!;
      const rowSpan = Math.max(1, cell.rowSpan || 1);
      const colSpan = Math.max(1, cell.colSpan || 1);
      const next = { top: Math.min(rect.top, start.row), left: Math.min(rect.left, start.col), bottom: Math.max(rect.bottom, start.row + rowSpan - 1), right: Math.max(rect.right, start.col + colSpan - 1) };
      if (next.top !== rect.top || next.left !== rect.left || next.bottom !== rect.bottom || next.right !== rect.right) { Object.assign(rect, next); changed = true; }
    }
  }
  return rect;
}

export function cellsInRect(grid: HTMLTableCellElement[][], rect: CellRect): HTMLTableCellElement[] {
  const cells = new Set<HTMLTableCellElement>();
  for (let r = rect.top; r <= rect.bottom; r++) for (let c = rect.left; c <= rect.right; c++) {
    if (grid[r]?.[c]) cells.add(grid[r][c]);
  }
  return [...cells];
}
