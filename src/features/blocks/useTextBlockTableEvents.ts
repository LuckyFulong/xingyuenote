import { useEffect } from 'react';
import type React from 'react';
import { useStore } from '../../store';
import { isVisuallyEmpty } from '../../editor';
import {
  cellPosition,
  cellsInRect,
  deleteTableColumn,
  deleteTableRow,
  insertTableColumn,
  insertTableRow,
  selectionRect,
  tableColumnCount,
  tableGrid,
  tableRows,
  type CellRect,
} from '../../tableSelection';
import { compareSortValues, parseSortValue } from '../../tableSort';
import { applyTableStylePreset, isValidTableStylePreset, readInlineTableStyle, writeInlineTableStyle } from '../../tableStyles';
import { applyCellTextAction } from '../../tableCellFormatting';
import {
  colIndexToLetters,
  colLettersToIndex,
  getColumnFormulas,
  normalizeFormulaInput,
  recalculateInlineTable,
  remapInlineTableFormulasForColMutation,
  remapInlineTableFormulasForRowMutation,
  remapInlineTableFormulasForRowOrder,
  setColumnFormula,
  syncInlineTableCoordinateLabels,
} from '../../tableFormula';
import type { Block } from '../../types';
import type { MobileTableGrip } from './MobileTableChrome';
import {
  caretCellInTable,
  inlineAxisRange,
  inlineMergeNeighbor,
  readTableSelectionFormat,
  type InlineTableSelection,
} from './textBlockDomHelpers';

export interface UseTextBlockTableEventsParams {
  blockId: string;
  mobile: boolean;
  editorRef: React.RefObject<HTMLDivElement>;
  tableSelRef: React.MutableRefObject<InlineTableSelection | null>;
  lastWritten: React.MutableRefObject<string | null>;
  updateBlock: (id: string, patch: Partial<Block>) => void;
  copyPickedTableCells: (table: HTMLTableElement, rect: CellRect, picked: HTMLTableCellElement[]) => void;
  pasteCellsIntoTable: (
    table: HTMLTableElement,
    grid: HTMLTableCellElement[][],
    rect: CellRect | null,
    cell: HTMLTableCellElement,
  ) => Promise<void>;
  selectTable: (next: InlineTableSelection | null) => void;
  serialize: (host: HTMLElement) => string;
  focusMobileInlineCell: (cell: HTMLTableCellElement) => void;
  commitContent: (host: HTMLElement, flush?: boolean) => void;
  clearFormulaEditVisuals?: () => void;
  confirmFormulaEdit?: (moveBelow?: boolean) => boolean;
}

export function useTextBlockTableEvents({
  blockId,
  mobile,
  editorRef,
  tableSelRef,
  lastWritten,
  updateBlock,
  copyPickedTableCells,
  pasteCellsIntoTable,
  selectTable,
  serialize,
  focusMobileInlineCell,
  commitContent,
  clearFormulaEditVisuals,
  confirmFormulaEdit,
}: UseTextBlockTableEventsParams) {
  useEffect(() => {
    const onTableAction = (event: Event) => {
      const detail = (event as CustomEvent<{ action?: string; inlineTableId?: string; grip?: MobileTableGrip }>).detail;
      if (!detail?.action || !detail.inlineTableId) return;
      const table = Array.from(editorRef.current?.querySelectorAll<HTMLTableElement>('table.inline-table') ?? [])
        .find((candidate) => candidate.dataset.inlineTableId === detail.inlineTableId);
      if (!table) return;
      const activeCell = caretCellInTable(table);
      const current = tableSelRef.current?.table === table ? tableSelRef.current : null;
      const grid = tableGrid(table);
      const axisRect = detail.grip ? inlineAxisRange(grid, detail.grip) : null;
      const rect = axisRect ?? (current ? selectionRect(grid, current.anchor, current.focus) : null);
      const picked = rect ? cellsInRect(grid, rect) : [];
      const cell = (current && grid[current.anchor.row]?.[current.anchor.col])
        || activeCell || grid[0]?.[0];
      const rows = tableRows(table);
      const pos = cell ? cellPosition(grid, cell) : null;
      const row = pos?.row ?? 0;
      const col = pos?.col ?? 0;
      const top = rect?.top ?? row;
      const bottom = rect?.bottom ?? row + (cell?.rowSpan ?? 1) - 1;
      const left = rect?.left ?? col;
      const right = rect?.right ?? col + (cell?.colSpan ?? 1) - 1;
      const action = detail.action;
      if (action === 'selectTable') {
        const totalRows = grid.length;
        const totalCols = tableColumnCount(grid);
        if (totalRows > 0 && totalCols > 0) {
          selectTable({
            table,
            anchor: { row: 0, col: 0 },
            focus: { row: totalRows - 1, col: totalCols - 1 },
          });
          const host = editorRef.current;
          const firstCell = grid[0]?.[0];
          if (host && firstCell) {
            host.focus({ preventScroll: true });
            const range = document.createRange();
            range.selectNodeContents(firstCell);
            range.collapse(true);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
        }
        return;
      }
      const structureChanged = ['addRowAbove', 'addRow', 'appendRowEnd', 'delRow', 'addColLeft', 'addCol', 'appendColEnd', 'delCol'].includes(action);
      if (['clearCells', 'cutCells', 'deleteTable'].includes(action)
        || action.startsWith('setColFormula:')
        || action.startsWith('setCellFormula:')) {
        clearFormulaEditVisuals?.();
      } else if (structureChanged || ['sortAsc', 'sortDesc', 'merge', 'mergeRight', 'mergeDown', 'split'].includes(action)) {
        confirmFormulaEdit?.(false);
      }
      const needsUndoSnapshot = structureChanged
        || ['cutCells', 'clearCells', 'insertSumBelow', 'insertAvgBelow', 'merge', 'mergeRight', 'mergeDown', 'split', 'sortAsc', 'sortDesc'].includes(action)
        || action.startsWith('setColFormula:')
        || action.startsWith('setCellFormula:');
      if (action === 'deleteTable') {
        useStore.getState().pushSnapshot('delete-table');
        const fallback = table.nextElementSibling ?? table.previousElementSibling;
        table.remove();
        selectTable(null);
        const host = editorRef.current;
        if (host) {
          if (isVisuallyEmpty(host.innerHTML)) {
            host.innerHTML = '<p><br></p>';
          }
          lastWritten.current = serialize(host);
          updateBlock(blockId, { html: lastWritten.current });
          const target = (fallback && host.contains(fallback) ? fallback : host.firstElementChild) as HTMLElement | null;
          if (target) {
            host.focus({ preventScroll: true });
            const range = document.createRange();
            range.selectNodeContents(target);
            range.collapse(true);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
        }
        useStore.getState().notify('已删除整个表格（Ctrl+Z 可撤销）');
        return;
      }
      if (action === 'copyCells') {
        if (rect && picked.length > 0) copyPickedTableCells(table, rect, picked);
        return;
      }
      if (action === 'cutCells' || action === 'clearCells') {
        if (!rect || picked.length === 0) return;
        if (action === 'cutCells') copyPickedTableCells(table, rect, picked);
        const allCells = rows.flatMap((tr) => Array.from(tr.cells).filter((candidate) => candidate.closest('table') === table));
        const wholeTable = picked.length === allCells.length;
        if (action === 'cutCells' && wholeTable) {
          table.remove();
          selectTable(null);
          const host = editorRef.current;
          if (host) {
            if (isVisuallyEmpty(host.innerHTML)) {
              host.innerHTML = '<p><br></p>';
            }
            commitContent(host, true);
          }
          return;
        }
        picked.forEach((target) => {
          target.innerHTML = '<br>';
          target.removeAttribute('data-formula');
          target.removeAttribute('data-formula-value');
          target.removeAttribute('data-formula-active');
          target.removeAttribute('data-formula-editing');
        });
      } else if (action === 'pasteCells') {
        if (!cell) return;
        void pasteCellsIntoTable(table, grid, rect, cell);
        return;
      } else if (action === 'addRowAbove' || action === 'addRow' || action === 'appendRowEnd') {
        const insertRowAt = action === 'appendRowEnd' ? rows.length : action === 'addRowAbove' ? top : bottom + 1;
        insertTableRow(table, insertRowAt);
        remapInlineTableFormulasForRowMutation(table, insertRowAt, 1);
      } else if (action === 'delRow') {
        const last = rect?.bottom ?? row;
        if (last - top + 1 >= rows.length) return;
        for (let r = last; r >= top; r -= 1) {
          deleteTableRow(table, r);
          remapInlineTableFormulasForRowMutation(table, r, -1);
        }
      } else if (action === 'addColLeft' || action === 'addCol' || action === 'appendColEnd') {
        const colCount = tableColumnCount(grid);
        const insertAt = action === 'appendColEnd' ? colCount : action === 'addColLeft' ? left : right + 1;
        insertTableColumn(table, insertAt);
        remapInlineTableFormulasForColMutation(table, insertAt, 1);
      } else if (action === 'delCol') {
        const last = rect?.right ?? col;
        const totalCols = tableColumnCount(grid);
        if (totalCols <= 1 || last - left + 1 >= totalCols) return;
        for (let c = last; c >= left; c -= 1) {
          deleteTableColumn(table, c);
          remapInlineTableFormulasForColMutation(table, c, -1);
        }
      } else if (action === 'insertSumBelow' || action === 'insertAvgBelow') {
        const fnName = action === 'insertSumBelow' ? 'SUM' : 'AVG';
        const label = fnName === 'SUM' ? '求和' : '平均';
        const isBlank = (c?: HTMLTableCellElement | null) =>
          !c || (!(c.textContent ?? '').replace(/\u200b/g, '').trim() && !c.hasAttribute('data-formula'));
        const colCount = Math.max(0, ...grid.map((r) => r.length));
        const applyFormulaTo = (targetRow: number, targetCol: number, formula: string): string | null => {
          const g = tableGrid(table);
          const targetCell = g[targetRow]?.[targetCol];
          if (!targetCell) return null;
          targetCell.setAttribute('data-formula', formula);
          targetCell.textContent = formula;
          return `${colIndexToLetters(targetCol)}${targetRow + 1}`;
        };

        const writtenRefs: string[] = [];
        if (top === bottom && right > left) {
          // Single-row horizontal selection: write to last blank cell if empty, else right neighbor.
          const lastBlank = isBlank(grid[top]?.[right]);
          const endDataCol = lastBlank ? right - 1 : right;
          const targetCol = lastBlank ? right : right + 1;
          if (targetCol >= colCount) {
            insertTableColumn(table, colCount);
          }
          const formula = `=${fnName}(${colIndexToLetters(left)}${top + 1}:${colIndexToLetters(endDataCol)}${top + 1})`;
          const refLabel = applyFormulaTo(top, targetCol, formula);
          if (refLabel) writtenRefs.push(refLabel);
        } else if (left === right && bottom > top) {
          // Single-column vertical selection: write to last blank cell if empty, else cell below.
          const lastBlank = isBlank(grid[bottom]?.[left]);
          const endDataRow = lastBlank ? bottom - 1 : bottom;
          const targetRow = lastBlank ? bottom : bottom + 1;
          if (targetRow >= rows.length) {
            insertTableRow(table, rows.length);
          }
          const formula = `=${fnName}(${colIndexToLetters(left)}${top + 1}:${colIndexToLetters(left)}${endDataRow + 1})`;
          const refLabel = applyFormulaTo(targetRow, left, formula);
          if (refLabel) writtenRefs.push(refLabel);
        } else {
          // Multi-row & multi-column rectangle:
          // 1) If rightmost column is all blank -> fill row totals into rightmost column.
          // 2) Else if bottommost row is all blank -> fill column totals into bottommost row.
          // 3) Else -> fill column totals into row below (adding a row if needed).
          const rightColBlank = Array.from({ length: bottom - top + 1 }, (_, i) => grid[top + i]?.[right]).every(isBlank);
          const bottomRowBlank = Array.from({ length: right - left + 1 }, (_, i) => grid[bottom]?.[left + i]).every(isBlank);
          if (rightColBlank && right > left) {
            for (let r = top; r <= bottom; r += 1) {
              const formula = `=${fnName}(${colIndexToLetters(left)}${r + 1}:${colIndexToLetters(right - 1)}${r + 1})`;
              const refLabel = applyFormulaTo(r, right, formula);
              if (refLabel) writtenRefs.push(refLabel);
            }
          } else if (bottomRowBlank && bottom > top) {
            for (let c = left; c <= right; c += 1) {
              const formula = `=${fnName}(${colIndexToLetters(c)}${top + 1}:${colIndexToLetters(c)}${bottom})`;
              const refLabel = applyFormulaTo(bottom, c, formula);
              if (refLabel) writtenRefs.push(refLabel);
            }
          } else {
            const targetRow = bottom + 1;
            if (targetRow >= rows.length) {
              insertTableRow(table, rows.length);
            }
            for (let c = left; c <= right; c += 1) {
              const formula = `=${fnName}(${colIndexToLetters(c)}${top + 1}:${colIndexToLetters(c)}${bottom + 1})`;
              const refLabel = applyFormulaTo(targetRow, c, formula);
              if (refLabel) writtenRefs.push(refLabel);
            }
          }
        }

        recalculateInlineTable(table);
        if (writtenRefs.length === 1) {
          const g = tableGrid(table);
          const singleRef = writtenRefs[0];
          const match = /^([A-Z]+)(\d+)$/.exec(singleRef);
          const val = match ? (g[Number(match[2]) - 1]?.[colLettersToIndex(match[1])]?.getAttribute('data-formula-value') ?? '') : '';
          useStore.getState().notify(`已在 ${singleRef} 写入${label}公式${val ? `（${val}）` : ''}`);
        } else if (writtenRefs.length > 1) {
          useStore.getState().notify(`已在 ${writtenRefs[0]}–${writtenRefs[writtenRefs.length - 1]} 写入 ${writtenRefs.length} 项${label}公式`);
        }
      } else if (action.startsWith('setColFormula:')) {
        const rest = action.slice('setColFormula:'.length);
        const sep = rest.indexOf(':');
        if (sep > 0) {
          const colIdx = Number(rest.slice(0, sep));
          const expr = rest.slice(sep + 1).trim();
          if (Number.isInteger(colIdx) && colIdx >= 0) {
            setColumnFormula(table, colIdx, expr || null);
            if (!expr) {
              const hasHeader = table.classList.contains('has-header') && rows.length > 1;
              const startBodyRow = hasHeader ? 1 : 0;
              const latestGrid = tableGrid(table);
              const seen = new Set<HTMLTableCellElement>();
              for (let r = startBodyRow; r < latestGrid.length; r += 1) {
                const targetCell = latestGrid[r]?.[colIdx];
                if (!targetCell || seen.has(targetCell)) continue;
                seen.add(targetCell);
                if (targetCell.hasAttribute('data-formula')) continue;
                const rawText = (targetCell.textContent ?? '').replace(/\u200b/g, '').trim();
                const isError = targetCell.getAttribute('data-formula-active') === 'error';
                if (isError || rawText.startsWith('=') || rawText.startsWith('＝')) {
                  targetCell.innerHTML = '<br>';
                }
                targetCell.removeAttribute('data-formula-value');
                targetCell.removeAttribute('data-formula-active');
                targetCell.removeAttribute('data-formula-editing');
              }
            }
            recalculateInlineTable(table, null);
            syncInlineTableCoordinateLabels(table, editorRef.current);
            const colLabel = colIndexToLetters(colIdx);
            useStore.getState().notify(
              expr
                ? `已为 ${colLabel} 列设置公式：${normalizeFormulaInput(expr)}`
                : `已清除 ${colLabel} 列公式（已保留现有数值，不再自动重算）`,
            );
          }
        }
      } else if (action.startsWith('setCellFormula:')) {
        const expr = action.slice('setCellFormula:'.length).trim();
        if (expr) {
          if (cell) {
            const normalized = normalizeFormulaInput(expr);
            cell.removeAttribute('data-formula-editing');
            cell.setAttribute('data-formula', normalized);
            cell.textContent = normalized;
            recalculateInlineTable(table, null);
            useStore.getState().notify(`已在 ${colIndexToLetters(col)}${row + 1} 设置公式：${normalized}`);
          }
        } else {
          const targets = picked.length > 0 ? picked : (cell ? [cell] : []);
          const withFormula = targets.filter((t) => t.hasAttribute('data-formula'));
          const clearTargets = withFormula.length > 0
            ? withFormula
            : (cell && (cell.hasAttribute('data-formula-active') || cell.hasAttribute('data-formula-value')) ? [cell] : []);
          clearTargets.forEach((target) => {
            const rawText = (target.textContent ?? '').replace(/\u200b/g, '').trim();
            const isError = target.getAttribute('data-formula-active') === 'error';
            if (isError || rawText.startsWith('=') || rawText.startsWith('＝')) {
              target.innerHTML = '<br>';
            }
            target.removeAttribute('data-formula');
            target.removeAttribute('data-formula-value');
            target.removeAttribute('data-formula-active');
            target.removeAttribute('data-formula-editing');
          });
          recalculateInlineTable(table, null);
          const colFormulasNow = getColumnFormulas(table);
          const cellRefLabel = `${colIndexToLetters(col)}${row + 1}`;
          if (clearTargets.length > 1) {
            useStore.getState().notify(`已清除 ${clearTargets.length} 个单元格的公式`);
          } else if (colFormulasNow[col]) {
            useStore.getState().notify(`已清除 ${cellRefLabel} 单元格公式（当前仍受 ${colIndexToLetters(col)} 列整列公式控制）`);
          } else {
            useStore.getState().notify(`已清除 ${cellRefLabel} 公式（已保留当前数值）`);
          }
        }
      } else if (action === 'rowTaller' || action === 'rowShorter') {
        const scale = useStore.getState().zoom || 1;
        for (const target of rows.slice(top, bottom + 1)) {
          const height = Number(target.dataset.rowHeight || target.getBoundingClientRect().height / scale);
          const next = Math.max(22, Math.round(height + (action === 'rowTaller' ? 6 : -6)));
          target.dataset.rowHeight = String(next);
          target.style.height = `${next}px`;
          Array.from(target.cells).forEach((c) => { c.style.height = `${next}px`; });
        }
      } else if (action === 'mergeRight' || action === 'mergeDown') {
        if (cell) {
          const neighbor = inlineMergeNeighbor(grid, cell, action);
          if (neighbor) {
            const rowSpan = action === 'mergeDown' ? Math.max(cell.rowSpan, 1) + Math.max(neighbor.rowSpan, 1) : cell.rowSpan;
            const colSpan = action === 'mergeRight' ? Math.max(cell.colSpan, 1) + Math.max(neighbor.colSpan, 1) : cell.colSpan;
            const neighborContent = Array.from(neighbor.childNodes);
            if (neighborContent.length === 1 && neighborContent[0] instanceof HTMLBRElement && !neighborContent[0].attributes.length) neighborContent.length = 0;
            if (neighborContent.length) {
              if (isVisuallyEmpty(cell.innerHTML)) cell.replaceChildren(...neighborContent);
              else cell.append(document.createElement('br'), ...neighborContent);
            }
            cell.rowSpan = rowSpan;
            cell.colSpan = colSpan;
            cell.removeAttribute('data-formula');
            cell.removeAttribute('data-formula-value');
            cell.removeAttribute('data-formula-active');
            cell.removeAttribute('data-formula-editing');
            neighbor.remove();
          }
        }
      } else if (action === 'split') {
        const split = picked.length > 0 ? picked : cell ? [cell] : [];
        const positions = rows.map((r) => Array.from(r.cells, (node) => ({ node, col: cellPosition(grid, node)?.col ?? 0 })));
        const blanks: { row: number; col: number; tag: 'td' | 'th' }[] = [];
        split.forEach((target) => {
          if (target.rowSpan <= 1 && target.colSpan <= 1) return;
          const start = cellPosition(grid, target);
          if (!start) return;
          for (let r = 0; r < target.rowSpan; r++) {
            for (let c = 0; c < target.colSpan; c++) {
              if (r || c) blanks.push({ row: start.row + r, col: start.col + c, tag: target.tagName === 'TH' ? 'th' : 'td' });
            }
          }
          target.removeAttribute('rowspan');
          target.removeAttribute('colspan');
        });
        blanks.sort((a, b) => a.row - b.row || a.col - b.col).forEach(({ row: r, col: c, tag }) => {
          const fresh = document.createElement(tag);
          fresh.innerHTML = '<br>';
          rows[r]?.insertBefore(fresh, positions[r]?.find((item) => item.col > c)?.node ?? null);
        });
      } else if (action === 'merge') {
        if (rect && picked.length > 1) {
          const first = grid[rect.top][rect.left];
          picked.filter((target) => target !== first).forEach((target) => {
            const content = Array.from(target.childNodes);
            if (content.length === 1 && content[0] instanceof HTMLBRElement && !content[0].attributes.length) content.length = 0;
            if (content.length) {
              if (isVisuallyEmpty(first.innerHTML)) first.replaceChildren(...content);
              else first.append(document.createElement('br'), ...content);
            }
            target.remove();
          });
          first.rowSpan = rect.bottom - rect.top + 1;
          first.colSpan = rect.right - rect.left + 1;
          first.removeAttribute('data-formula');
          first.removeAttribute('data-formula-value');
          first.removeAttribute('data-formula-active');
          first.removeAttribute('data-formula-editing');
        }
      } else if (action === 'sortAsc' || action === 'sortDesc') {
        const merged = rows.some((tr) => Array.from(tr.cells).some((td) => td.rowSpan > 1 || td.colSpan > 1));
        if (merged) {
          useStore.getState().notify('包含合并单元格的表格暂不支持排序');
          return;
        }
        const sortRows = tableRows(table);
        const hasHeader = table.classList.contains('has-header') && sortRows.length > 1;
        const bodyRows = hasHeader ? sortRows.slice(1) : [...sortRows];
        const sortColumn = detail.grip?.axis === 'column' ? detail.grip.index : col;
        if (bodyRows.length < 2) {
          useStore.getState().notify('表格没有足够的行可排序');
          return;
        }
        if (!Number.isInteger(sortColumn) || sortColumn < 0) {
          useStore.getState().notify('当前列无法排序');
          return;
        }
        const parent = table.tBodies[0] ?? bodyRows[0]?.parentElement;
        if (!parent) return;
        const direction = action === 'sortAsc' ? 'asc' : 'desc';
        const editingCell = Array.from(table.querySelectorAll<HTMLTableCellElement>('[data-formula-editing="true"]'))
          .find((candidate) => candidate.closest('table') === table) ?? null;
        recalculateInlineTable(table, editingCell);
        const oldRowIndexByTr = new Map<HTMLTableRowElement, number>();
        sortRows.forEach((tr, rowIdx) => oldRowIndexByTr.set(tr, rowIdx));
        const selectedCell = (current ? grid[current.anchor.row]?.[current.anchor.col] : undefined) ?? cell;
        const readRowValue = (tr: HTMLTableRowElement) => {
          const cells = Array.from(tr.cells).filter((candidate) => candidate.closest('table') === table);
          const target = cells[sortColumn];
          if (!target) return '';
          if (target.hasAttribute('data-formula-editing')) {
            return (target.getAttribute('data-formula-value') ?? '').replace(/\u200b/g, '').trim();
          }
          return (target.textContent ?? '').replace(/\u200b/g, '').trim();
        };
        const decorated = bodyRows.map((tr, index) => ({
          tr,
          index,
          value: parseSortValue(readRowValue(tr)),
        }));
        decorated.sort(
          (a, b) => compareSortValues(a.value, b.value, direction) || a.index - b.index,
        );
        decorated.forEach((item) => parent.appendChild(item.tr));
        const nextRows = tableRows(table);
        const oldToNewRow1Based = new Map<number, number>();
        nextRows.forEach((tr, newIdx) => {
          const oldIdx = oldRowIndexByTr.get(tr);
          if (oldIdx !== undefined && oldIdx !== newIdx) {
            oldToNewRow1Based.set(oldIdx + 1, newIdx + 1);
          }
        });
        if (oldToNewRow1Based.size > 0) {
          remapInlineTableFormulasForRowOrder(table, oldToNewRow1Based);
        }
        const nextGrid = tableGrid(table);
        if (current && selectedCell && table.contains(selectedCell)) {
          const moved = cellPosition(nextGrid, selectedCell);
          if (moved) {
            selectTable({ table, anchor: moved, focus: moved });
          }
        }
        useStore.getState().notify(
          `已按第 ${sortColumn + 1} 列${direction === 'asc' ? '升序' : '降序'}排列（${bodyRows.length} 行）`,
        );
      } else if (action === 'copyCsv' || action === 'copyMarkdown') {
        const cleanCell = (c: HTMLTableCellElement) => (c.textContent ?? '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
        let output = '';
        if (action === 'copyCsv') {
          const csvCell = (val: string) => (/[",\n]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val);
          output = rows.map((tr) => Array.from(tr.cells).map((c) => csvCell(cleanCell(c))).join(',')).join('\n');
        } else {
          const colMax = Math.max(1, ...rows.map((tr) => tr.cells.length));
          const mdLines = rows.map((tr) => `| ${Array.from({ length: colMax }, (_, i) => cleanCell(tr.cells[i] ?? document.createElement('td')).replace(/\|/g, '\\|')).join(' | ')} |`);
          if (mdLines.length > 0) {
            const sep = `| ${Array.from({ length: colMax }, () => '---').join(' | ')} |`;
            mdLines.splice(1, 0, sep);
          }
          output = mdLines.join('\n');
        }
        void navigator.clipboard?.writeText(output).then(() => {
          useStore.getState().notify(action === 'copyCsv' ? '已复制为 CSV' : '已复制为 Markdown 表格');
        }).catch(() => {
          useStore.getState().notify('复制失败，请检查剪贴板权限');
        });
        return;
      } else if (action === 'header') {
        const currentStyle = readInlineTableStyle(table);
        const nextStyle = { ...currentStyle, header: !currentStyle.header };
        writeInlineTableStyle(table, nextStyle);
        window.dispatchEvent(new CustomEvent('mynote:table-style-state', { detail: nextStyle }));
      } else if (action === 'bandedRows') {
        const currentStyle = readInlineTableStyle(table);
        const nextStyle = { ...currentStyle, bandedRows: !currentStyle.bandedRows };
        writeInlineTableStyle(table, nextStyle);
        window.dispatchEvent(new CustomEvent('mynote:table-style-state', { detail: nextStyle }));
      } else if (action === 'firstCol') {
        const currentStyle = readInlineTableStyle(table);
        const nextStyle = { ...currentStyle, firstCol: !currentStyle.firstCol };
        writeInlineTableStyle(table, nextStyle);
        window.dispatchEvent(new CustomEvent('mynote:table-style-state', { detail: nextStyle }));
      } else if (action.startsWith('tableStyle:')) {
        const rawPreset = action.slice('tableStyle:'.length);
        if (isValidTableStylePreset(rawPreset)) {
          const nextStyle = applyTableStylePreset(readInlineTableStyle(table), rawPreset);
          writeInlineTableStyle(table, nextStyle);
          window.dispatchEvent(new CustomEvent('mynote:table-style-state', { detail: nextStyle }));
        }
      } else if (action === 'tableAlignLeft' || action === 'tableAlignCenter' || action === 'tableAlignRight') {
        const align = action === 'tableAlignLeft' ? 'left' : action === 'tableAlignCenter' ? 'center' : 'right';
        table.style.marginLeft = align === 'left' ? '0' : 'auto';
        table.style.marginRight = align === 'right' ? '0' : 'auto';
      } else if (action.startsWith('fill:')) {
        const color = action.slice(5);
        (picked.length ? picked : cell ? [cell] : []).forEach((target) => { target.style.backgroundColor = color; });
      } else if (action.startsWith('align')) {
        const targets = picked.length ? picked : cell ? [cell] : [];
        const align = action.endsWith('Left') ? 'left' : action.endsWith('Center') ? 'center' : action.endsWith('Right') ? 'right' : null;
        if (align) {
          targets.forEach((target) => {
            target.style.textAlign = align;
            // Clear conflicting inline text-align on child blocks (e.g. from prior execCommand or pasted HTML).
            target.querySelectorAll<HTMLElement>('p, div, h1, h2, h3, h4, h5, h6, blockquote, li').forEach((child) => {
              if (child.closest('td, th') === target && child.style.textAlign) {
                child.style.removeProperty('text-align');
              }
            });
          });
        }
        const vertical = action === 'alignTop' ? 'top' : action === 'alignMiddle' ? 'middle' : action === 'alignBottom' ? 'bottom' : null;
        if (vertical) targets.forEach((target) => { target.style.verticalAlign = vertical; });
        if (current) {
          const nextFormat = readTableSelectionFormat(current);
          window.dispatchEvent(new CustomEvent('mynote:table-format-state', { detail: nextFormat }));
        }
      } else if (action === 'borderDashed') {
        table.style.setProperty('--inline-border-style', table.style.getPropertyValue('--inline-border-style') === 'dashed' ? 'solid' : 'dashed');
      } else if (action.startsWith('borderColor:')) {
        table.style.setProperty('--inline-border-color', action.slice(12));
      } else if (action.startsWith('border')) {
        const size = Number(action.slice('border'.length));
        table.style.setProperty('--inline-border-width', `${size}px`);
      } else if (applyCellTextAction(picked.length ? picked : cell ? [cell] : [], action)) {
        if (current) {
          const nextFormat = readTableSelectionFormat(current);
          window.dispatchEvent(new CustomEvent('mynote:table-format-state', { detail: nextFormat }));
        }
      }
      if (structureChanged || ((current || mobile) && ['merge', 'split', 'mergeRight', 'mergeDown'].includes(action))) {
        const nextGrid = tableGrid(table);
        const nextRow = Math.min(row, nextGrid.length - 1);
        const nextCol = Math.min(col, (nextGrid[nextRow]?.length ?? 1) - 1);
        const target = (cell && table.contains(cell) && cell) || nextGrid[nextRow]?.[nextCol];
        if (current) {
          const nextPosition = target ? cellPosition(nextGrid, target) : null;
          selectTable(nextPosition ? { table, anchor: nextPosition, focus: nextPosition } : null);
        }
        if (mobile && target) {
          focusMobileInlineCell(target);
        } else if (structureChanged && target) {
          editorRef.current?.focus({ preventScroll: true });
          const range = document.createRange();
          range.selectNodeContents(target);
          range.collapse(false);
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(range);
        }
      }
      recalculateInlineTable(table);
      const host = editorRef.current;
      if (host) {
        if (current) syncInlineTableCoordinateLabels(table, host);
        if (mobile || needsUndoSnapshot) commitContent(host, true);
        else {
          lastWritten.current = serialize(host);
          updateBlock(blockId, { html: lastWritten.current });
        }
      }
    };
    window.addEventListener('mynote:table-action', onTableAction);
    return () => window.removeEventListener('mynote:table-action', onTableAction);
  }, [blockId, mobile, updateBlock]);
}
