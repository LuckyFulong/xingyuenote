import type React from 'react';
import { copyImageAssetToClipboard, copyImageBlobToClipboard } from '../../assets';
import { useStore } from '../../store';
import {
  BLOCK_INDENT_STEP,
  changeIndentSelection,
  convertLineToInlineTableAtCaret,
  extractCodeBlockText,
  insertPlainTextInCodeBlock,
  isVisuallyEmpty,
  outdentSelectionLineStart,
} from '../../editor';
import {
  filterSlashCommands,
  insertTimestampAtCaret,
  tryApplyMarkdownEnterRule,
  tryApplyMarkdownSpaceRule,
  tryAutoLinkBeforeCaret,
} from '../../inputRules';
import {
  cellPosition,
  cellsInRect,
  insertTableColumn,
  insertTableRow,
  selectionRect,
  tableColumnCount,
  tableGrid,
  tableRows,
} from '../../tableSelection';
import {
  commitCellFormulaIfNeeded,
  recalculateInlineTable,
  remapInlineTableFormulasForColMutation,
  remapInlineTableFormulasForRowMutation,
  syncInlineTableCoordinateLabels,
} from '../../tableFormula';
import {
  adjacentTableCell,
  caretAtCellBoundary,
  caretAtTextEdge,
  type TableArrowDirection,
} from '../../tableNavigation';
import {
  placeCaretAfterTodo,
  removeTodoMarker,
  todoImmediatelyBeforeCaret,
  todoMarkerHtml,
  TODO_MARKER_SELECTOR,
} from '../../todoMarker';
import {
  normalizeDirectInlineRuns,
  tableToTsv,
  type InlineImageSelection,
  type InlineTableSelection,
} from './textBlockDomHelpers';
import type { MobileTableGrip } from './MobileTableChrome';
import type { Block } from '../../types';

export interface TextBlockKeyDownContext<TSlash extends { query: string; index: number }> {
  event: React.KeyboardEvent<HTMLDivElement>;
  blockId: string;
  mobile: boolean;
  ref: React.RefObject<HTMLDivElement>;
  lastWritten: React.MutableRefObject<string | null>;
  isComposingRef: React.MutableRefObject<boolean>;
  tableSelRef: React.MutableRefObject<InlineTableSelection | null>;
  mobileGrip: MobileTableGrip | null;
  setMobileGrip: (grip: MobileTableGrip | null) => void;
  slashMenu: TSlash | null;
  setSlashMenu: React.Dispatch<React.SetStateAction<TSlash | null>>;
  executeSlashCommand: (id: string) => void;
  imageSel: InlineImageSelection | null;
  setImageSel: (sel: InlineImageSelection | null) => void;
  selectTable: (sel: InlineTableSelection | null) => void;
  toggleTodo: (marker: HTMLElement) => void;
  commitContent: (host: HTMLElement, immediate?: boolean) => void;
  serialize: (host: HTMLElement) => string;
  updateBlock: (id: string, patch: Partial<Block>) => void;
  exitContainerToParagraph: (container: HTMLElement) => void;
  deleteTodoBeforeCaret: (host: HTMLElement) => boolean;
  clearActiveCode?: () => void;
  syncOutlineFolding: () => void;
  isFormulaEditing: () => boolean;
  confirmFormulaEdit: (moveBelow?: boolean) => boolean;
  cancelFormulaEdit: () => boolean;
  beginFormulaEditOnCell: (cell: HTMLTableCellElement, table: HTMLTableElement) => boolean;
}

export function handleTextBlockKeyDown<TSlash extends { query: string; index: number }>({
  event,
  blockId,
  mobile,
  ref,
  lastWritten,
  isComposingRef,
  tableSelRef,
  mobileGrip,
  setMobileGrip,
  slashMenu,
  setSlashMenu,
  executeSlashCommand,
  imageSel,
  setImageSel,
  selectTable,
  toggleTodo,
  commitContent,
  serialize,
  updateBlock,
  exitContainerToParagraph,
  deleteTodoBeforeCaret,
  clearActiveCode,
  syncOutlineFolding,
  isFormulaEditing,
  confirmFormulaEdit,
  cancelFormulaEdit,
  beginFormulaEditOnCell,
}: TextBlockKeyDownContext<TSlash>) {
  if (event.nativeEvent.isComposing || event.keyCode === 229 || isComposingRef.current) return;
  if (event.key === 'Escape' && isFormulaEditing()) {
    event.preventDefault();
    event.stopPropagation();
    cancelFormulaEdit();
    return;
  }
  if (mobile && mobileGrip && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    setMobileGrip(null);
    return;
  }
  const key = event.key.toLowerCase();
  const focusedMarker = event.target instanceof Element ? event.target.closest<HTMLElement>(TODO_MARKER_SELECTOR) : null;
  if (focusedMarker && (key === ' ' || key === 'enter' || key === 'backspace' || key === 'delete')) {
    event.preventDefault();
    event.stopPropagation();
    if (key === ' ' || key === 'enter') {
      toggleTodo(focusedMarker);
    } else {
      const host = event.currentTarget;
      host.focus({ preventScroll: true });
      if (removeTodoMarker(focusedMarker)) commitContent(host, true);
    }
    return;
  }
  if (mobile && (event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
    event.preventDefault();
    event.stopPropagation();
    const state = useStore.getState();
    if (key === 'y' || event.shiftKey) state.redo();
    else state.undo();
    return;
  }
  if (slashMenu) {
    const items = filterSlashCommands(slashMenu.query, mobile);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setSlashMenu(null);
      return;
    }
    if (event.key === 'ArrowDown' && items.length > 0) {
      event.preventDefault();
      setSlashMenu((cur) => (cur ? { ...cur, index: (cur.index + 1) % items.length } : null));
      return;
    }
    if (event.key === 'ArrowUp' && items.length > 0) {
      event.preventDefault();
      setSlashMenu((cur) => (cur ? { ...cur, index: (cur.index - 1 + items.length) % items.length } : null));
      return;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && items.length > 0) {
      event.preventDefault();
      const chosen = items[Math.min(slashMenu.index, items.length - 1)];
      if (chosen) executeSlashCommand(chosen.id);
      return;
    }
  }
  if (event.key === 'Escape') {
    if (imageSel) {
      event.preventDefault();
      event.stopPropagation();
      setImageSel(null);
      return;
    }
    if (tableSelRef.current) {
      event.preventDefault();
      event.stopPropagation();
      selectTable(null);
      return;
    }
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    event.currentTarget.blur();
    return;
  }
  if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
    if (key === 'd') { event.preventDefault(); insertTimestampAtCaret('date'); return; }
    if (key === 't') { event.preventDefault(); insertTimestampAtCaret('time'); return; }
    if (key === 'f') { event.preventDefault(); insertTimestampAtCaret('datetime'); return; }
  }
  const currentTable = tableSelRef.current;
  const nativeSelection = window.getSelection();
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (key === 'c' || key === 'x')
    && !imageSel && currentTable && currentTable.table.isConnected && nativeSelection?.isCollapsed) {
    const table = currentTable.table;
    const grid = tableGrid(table);
    const rect = selectionRect(grid, currentTable.anchor, currentTable.focus);
    const picked = cellsInRect(grid, rect);
    const allCells = tableRows(table).flatMap((row) =>
      Array.from(row.cells).filter((candidate) => candidate.closest('table') === table),
    );
    const wholeTable = picked.length === allCells.length;
    if (picked.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      const copy = table.cloneNode(false) as HTMLTableElement;
      copy.removeAttribute('data-inline-table-id');
      copy.removeAttribute('data-width');
      copy.removeAttribute('data-resize-title');
      copy.removeAttribute('data-coords-visible');
      const oldGroup = table.querySelector(':scope > colgroup');
      if (oldGroup) {
        const group = oldGroup.cloneNode(false) as HTMLElement;
        Array.from(oldGroup.children).slice(rect.left, rect.right + 1).forEach((col) => group.appendChild(col.cloneNode(true)));
        copy.appendChild(group);
      }
      const stripTempAttrs = (el: HTMLElement) => {
        el.removeAttribute('data-table-picked');
        el.removeAttribute('data-col-label');
        el.removeAttribute('data-row-label');
        el.removeAttribute('data-formula-editing');
        el.removeAttribute('data-formula-ref-pick');
        el.style.removeProperty('--row-label-offset');
        if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
      };
      const body = copy.createTBody();
      for (let r = rect.top; r <= rect.bottom; r++) {
        const sourceRow = tableRows(table)[r];
        if (!sourceRow) continue;
        const rowCopy = sourceRow.cloneNode(false) as HTMLTableRowElement;
        Array.from(sourceRow.cells).filter((cell) => cell.closest('table') === table).forEach((cell) => {
          if (!picked.includes(cell)) return;
          const clone = cell.cloneNode(true) as HTMLTableCellElement;
          stripTempAttrs(clone);
          clone.querySelectorAll<HTMLElement>('[data-table-picked], [data-col-label], [data-row-label], [data-formula-editing], [data-formula-ref-pick]').forEach(stripTempAttrs);
          rowCopy.appendChild(clone);
        });
        body.appendChild(rowCopy);
      }
      copy.querySelectorAll<HTMLImageElement>('img[data-asset-id]').forEach((img) => img.removeAttribute('src'));
      const tableHtml = copy.outerHTML;
      const tsv = tableToTsv(copy as HTMLTableElement);
      useStore.getState().copyTable(tableHtml, tsv);
      useStore.getState().notify(`已复制 ${picked.length} 个单元格`);
      if (key === 'x') {
        const host = ref.current;
        if (wholeTable) {
          table.remove();
          selectTable(null);
          if (host && isVisuallyEmpty(host.innerHTML)) {
            host.innerHTML = '<p><br></p>';
          }
        } else {
          picked.forEach((cell) => {
            cell.innerHTML = '<br>';
            cell.removeAttribute('data-formula');
            cell.removeAttribute('data-formula-value');
            cell.removeAttribute('data-formula-active');
            cell.removeAttribute('data-formula-editing');
          });
          recalculateInlineTable(table, null);
        }
        if (host) commitContent(host, true);
      }
      return;
    }
  }

  // Multi-cell Delete / Backspace clears every selected inline table cell (and its formulas) in one undoable step.
  if (!event.ctrlKey && !event.metaKey && !event.altKey
    && (event.key === 'Delete' || event.key === 'Backspace')
    && !imageSel && !isFormulaEditing()) {
    const host = ref.current;
    let targetTable: HTMLTableElement | null = null;
    let targetGrid: HTMLTableCellElement[][] | null = null;
    let targetRect: ReturnType<typeof selectionRect> | null = null;
    let targetPicked: HTMLTableCellElement[] = [];

    if (currentTable && currentTable.table.isConnected && host?.contains(currentTable.table)) {
      const grid = tableGrid(currentTable.table);
      const rect = selectionRect(grid, currentTable.anchor, currentTable.focus);
      const picked = cellsInRect(grid, rect);
      const selStartEl = nativeSelection?.rangeCount
        ? (nativeSelection.anchorNode instanceof Element ? nativeSelection.anchorNode : nativeSelection.anchorNode?.parentElement)
        : null;
      const selEndEl = nativeSelection?.rangeCount
        ? (nativeSelection.focusNode instanceof Element ? nativeSelection.focusNode : nativeSelection.focusNode?.parentElement)
        : null;
      const selStartCell = selStartEl?.closest<HTMLTableCellElement>('td, th') ?? null;
      const selEndCell = selEndEl?.closest<HTMLTableCellElement>('td, th') ?? null;
      const hasIntraCellTextSelection = Boolean(
        nativeSelection
        && !nativeSelection.isCollapsed
        && selStartCell
        && selStartCell === selEndCell
        && selStartCell.closest('table') === currentTable.table,
      );
      if (picked.length > 1 && !hasIntraCellTextSelection) {
        targetTable = currentTable.table;
        targetGrid = grid;
        targetRect = rect;
        targetPicked = picked;
      }
    }

    if (!targetTable && host && nativeSelection && !nativeSelection.isCollapsed && nativeSelection.rangeCount > 0) {
      const startEl = nativeSelection.anchorNode instanceof Element ? nativeSelection.anchorNode : nativeSelection.anchorNode?.parentElement;
      const endEl = nativeSelection.focusNode instanceof Element ? nativeSelection.focusNode : nativeSelection.focusNode?.parentElement;
      const startCell = startEl?.closest<HTMLTableCellElement>('td, th') ?? null;
      const endCell = endEl?.closest<HTMLTableCellElement>('td, th') ?? null;
      const startTable = startCell?.closest<HTMLTableElement>('table.inline-table') ?? null;
      const endTable = endCell?.closest<HTMLTableElement>('table.inline-table') ?? null;
      if (startCell && endCell && startCell !== endCell && startTable && startTable === endTable && host.contains(startTable)) {
        const grid = tableGrid(startTable);
        const startPos = cellPosition(grid, startCell);
        const endPos = cellPosition(grid, endCell);
        if (startPos && endPos) {
          const rect = selectionRect(grid, startPos, endPos);
          const picked = cellsInRect(grid, rect);
          if (picked.length > 1) {
            targetTable = startTable;
            targetGrid = grid;
            targetRect = rect;
            targetPicked = picked;
          }
        }
      }
    }

    if (targetTable && targetGrid && targetRect && targetPicked.length > 1) {
      event.preventDefault();
      event.stopPropagation();
      targetPicked.forEach((cell) => {
        cell.innerHTML = '<br>';
        cell.removeAttribute('data-formula');
        cell.removeAttribute('data-formula-value');
        cell.removeAttribute('data-formula-active');
        cell.removeAttribute('data-formula-editing');
      });
      recalculateInlineTable(targetTable, null);
      const topLeft = targetGrid[targetRect.top]?.[targetRect.left];
      if (topLeft && host) {
        host.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(topLeft);
        range.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      if (host) commitContent(host, true);
      return;
    }
  }

  // Shift+Arrow extends or shrinks an active multi-cell selection along the grid.
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
    && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
    && !imageSel && !isFormulaEditing()
    && currentTable && currentTable.table.isConnected && ref.current?.contains(currentTable.table)) {
    const table = currentTable.table;
    const grid = tableGrid(table);
    const rect = selectionRect(grid, currentTable.anchor, currentTable.focus);
    const picked = cellsInRect(grid, rect);
    if (picked.length > 1) {
      event.preventDefault();
      event.stopPropagation();
      const maxRow = Math.max(0, grid.length - 1);
      const maxCol = Math.max(0, tableColumnCount(grid) - 1);
      const dr = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      const dc = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      const startCell = grid[currentTable.focus.row]?.[currentTable.focus.col];
      let nextRow = currentTable.focus.row + dr;
      let nextCol = currentTable.focus.col + dc;
      while (nextRow >= 0 && nextRow <= maxRow && nextCol >= 0 && nextCol <= maxCol
        && grid[nextRow]?.[nextCol] && grid[nextRow][nextCol] === startCell) {
        nextRow += dr;
        nextCol += dc;
      }
      nextRow = Math.max(0, Math.min(maxRow, nextRow));
      nextCol = Math.max(0, Math.min(maxCol, nextCol));
      selectTable({ table, anchor: currentTable.anchor, focus: { row: nextRow, col: nextCol } });
      return;
    }
  }
  // A picked picture owns Ctrl+C / Ctrl+X, ahead of the box itself.
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && imageSel) {
    if (key === 'c' || key === 'x') {
      event.preventDefault();
      event.stopPropagation();
      const img = imageSel.el;
      useStore.getState().copyImage(img.outerHTML);
      const assetId = img.dataset.assetId;
      if (assetId) {
        void copyImageAssetToClipboard(assetId).catch(() => {
          /* Clipboard images need permission; the internal copy still works. */
        });
      } else if (img.src.startsWith('blob:') || img.src.startsWith('data:')) {
        void (async () => {
          try {
            const blob = await fetch(img.src).then((r) => r.blob());
            await copyImageBlobToClipboard(blob);
          } catch {
            /* Clipboard images need permission; the internal copy still works. */
          }
        })();
      }
      if (key === 'x') {
        img.remove();
        setImageSel(null);
        const host = ref.current;
        if (host) {
          lastWritten.current = serialize(host);
          updateBlock(blockId, { html: lastWritten.current });
        }
      }
      return;
    }
  }

  // Markdown-style Space triggers (# , - , 1. , [] , > , !>) at start of line, plus auto-linking typed URLs
  if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && ref.current) {
    if (tryApplyMarkdownSpaceRule(ref.current)) {
      event.preventDefault();
      setSlashMenu(null);
      return;
    }
    tryAutoLinkBeforeCaret(ref.current);
  }

  // Markdown-style Enter triggers (--- , ```lang), auto-linking typed URLs, or Enter on to-do line
  if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
    if (ref.current && tryApplyMarkdownEnterRule(ref.current)) {
      event.preventDefault();
      setSlashMenu(null);
      return;
    }
    if (ref.current) tryAutoLinkBeforeCaret(ref.current);
    const selection = window.getSelection();
    const node = selection?.anchorNode ?? null;
    const el = node instanceof Element ? node : node?.parentElement ?? null;
    const line = el?.closest('div, p, li, h1, h2, h3, h4, h5, h6, td, th');
    const host = ref.current;
    if (line && host && line !== host && !line.matches('.callout-body, .callout-box, .toggle-box') && line.querySelector(TODO_MARKER_SELECTOR)) {
      event.preventDefault();
      document.execCommand('insertParagraph');
      const existing = new Set(host.querySelectorAll(TODO_MARKER_SELECTOR));
      document.execCommand('insertHTML', false, todoMarkerHtml());
      const marker = Array.from(host.querySelectorAll<HTMLElement>(TODO_MARKER_SELECTOR)).find((todo) => !existing.has(todo));
      if (marker) placeCaretAfterTodo(marker);
      commitContent(host);
      return;
    }
  }

  const selection = window.getSelection();
  const caretNode = selection?.anchorNode ?? null;
  const caretElement = caretNode instanceof Element ? caretNode : caretNode?.parentElement ?? null;

  // Inside <pre class="code-block">: Tab / Shift+Tab indent/outdent, Shift+Enter exits below.
  const codePre = caretElement?.closest<HTMLPreElement>('pre.code-block');
  if (codePre && ref.current?.contains(codePre)) {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (key === 'b' || key === 'i' || key === 'u')) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const codeEl = caretElement?.closest('code') ?? codePre.querySelector('code') ?? codePre;
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (event.shiftKey) {
        if (range && codeEl.contains(range.startContainer)) {
          const probe = document.createRange();
          probe.selectNodeContents(codeEl);
          probe.setEnd(range.startContainer, range.startOffset);
          const startIdx = probe.toString().length;
          probe.setEnd(range.endContainer, range.endOffset);
          const endIdx = probe.toString().length;
          const raw = codeEl.textContent ?? '';
          const lineStart = raw.lastIndexOf('\n', Math.max(0, startIdx - 1)) + 1;
          const slice = raw.slice(lineStart, endIdx);
          let removedBeforeStart = 0;
          let totalRemoved = 0;
          const updated = slice.replace(/^( {1,2}|\t)/gm, (m, _g, offset) => {
            totalRemoved += m.length;
            if (offset === 0) removedBeforeStart = m.length;
            return '';
          });
          if (totalRemoved > 0) {
            const nextText = raw.slice(0, lineStart) + updated + raw.slice(endIdx);
            codeEl.textContent = nextText;
            if (nextText.length === 0 || nextText.endsWith('\n')) {
              codeEl.appendChild(document.createElement('br'));
            }
            const textNode = codeEl.firstChild;
            if (selection) {
              const nextRange = document.createRange();
              if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                const maxLen = textNode.textContent?.length ?? 0;
                const nextStart = Math.max(lineStart, startIdx - removedBeforeStart);
                const nextEnd = Math.max(nextStart, endIdx - totalRemoved);
                nextRange.setStart(textNode, Math.min(nextStart, maxLen));
                nextRange.setEnd(textNode, Math.min(nextEnd, maxLen));
              } else {
                nextRange.setStart(codeEl, 0);
                nextRange.collapse(true);
              }
              selection.removeAllRanges();
              selection.addRange(nextRange);
            }
            const host = ref.current;
            if (host) {
              lastWritten.current = serialize(host);
              updateBlock(blockId, { html: lastWritten.current });
            }
          }
        }
      } else {
        if (range && codeEl.contains(range.startContainer)) {
          const probe = document.createRange();
          probe.selectNodeContents(codeEl);
          probe.setEnd(range.startContainer, range.startOffset);
          const startIdx = probe.toString().length;
          probe.setEnd(range.endContainer, range.endOffset);
          const endIdx = probe.toString().length;
          const raw = codeEl.textContent ?? '';
          const lineStart = raw.lastIndexOf('\n', Math.max(0, startIdx - 1)) + 1;
          if (!range.collapsed && (raw.slice(startIdx, endIdx).includes('\n') || startIdx === lineStart)) {
            const slice = raw.slice(lineStart, endIdx);
            const updated = slice.replace(/^/gm, '  ');
            const addedTotal = updated.length - slice.length;
            const nextText = raw.slice(0, lineStart) + updated + raw.slice(endIdx);
            codeEl.textContent = nextText;
            if (nextText.endsWith('\n')) {
              codeEl.appendChild(document.createElement('br'));
            }
            const textNode = codeEl.firstChild;
            if (textNode && textNode.nodeType === Node.TEXT_NODE && selection) {
              const maxLen = textNode.textContent?.length ?? 0;
              const nextRange = document.createRange();
              nextRange.setStart(textNode, Math.min(startIdx + 2, maxLen));
              nextRange.setEnd(textNode, Math.min(endIdx + addedTotal, maxLen));
              selection.removeAllRanges();
              selection.addRange(nextRange);
            }
            const host = ref.current;
            if (host) {
              lastWritten.current = serialize(host);
              updateBlock(blockId, { html: lastWritten.current });
            }
            return;
          }
        }
        if (insertPlainTextInCodeBlock(codePre, '  ')) {
          const host = ref.current;
          if (host) {
            lastWritten.current = serialize(host);
            updateBlock(blockId, { html: lastWritten.current });
          }
        }
      }
      return;
    }
    if (event.key === 'Enter' && (event.shiftKey || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      exitContainerToParagraph(codePre);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (insertPlainTextInCodeBlock(codePre, '\n')) {
        const host = ref.current;
        if (host) {
          lastWritten.current = serialize(host);
          updateBlock(blockId, { html: lastWritten.current });
        }
      }
      return;
    }
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (selection && range && codePre.contains(range.startContainer) && codePre.contains(range.endContainer)) {
        const beforeProbe = document.createRange();
        beforeProbe.selectNodeContents(codePre);
        beforeProbe.setEnd(range.startContainer, range.startOffset);
        const beforeEmpty = beforeProbe.toString().replace(/\u200b/g, '').length === 0;
        if (!range.collapsed) {
          const afterProbe = document.createRange();
          afterProbe.selectNodeContents(codePre);
          afterProbe.setStart(range.endContainer, range.endOffset);
          const afterEmpty = afterProbe.toString().replace(/\u200b/g, '').length === 0;
          if (beforeEmpty && afterEmpty) {
            event.preventDefault();
            codePre.innerHTML = '<code><br></code>';
            const newCode = codePre.querySelector('code');
            if (newCode) {
              const nextRange = document.createRange();
              nextRange.setStart(newCode, 0);
              nextRange.collapse(true);
              selection.removeAllRanges();
              selection.addRange(nextRange);
            }
            const host = ref.current;
            if (host) {
              lastWritten.current = serialize(host);
              updateBlock(blockId, { html: lastWritten.current });
            }
            return;
          }
        } else if (event.key === 'Backspace' && beforeEmpty) {
          event.preventDefault();
          if (extractCodeBlockText(codePre) === '') {
            const prev = codePre.previousElementSibling;
            const next = codePre.nextElementSibling;
            const host = ref.current;
            useStore.getState().pushSnapshot('structure');
            codePre.remove();
            clearActiveCode?.();
            if (host) {
              if (isVisuallyEmpty(host.innerHTML)) {
                host.innerHTML = '<p><br></p>';
              }
              const target = (
                prev && host.contains(prev)
                  ? prev
                  : next && host.contains(next)
                    ? next
                    : host.firstElementChild
              ) as HTMLElement | null;
              if (target) {
                const nextRange = document.createRange();
                nextRange.selectNodeContents(target);
                nextRange.collapse(!(prev && target === prev));
                selection.removeAllRanges();
                selection.addRange(nextRange);
              }
              lastWritten.current = serialize(host);
              updateBlock(blockId, { html: lastWritten.current });
            }
          }
          return;
        }
      }
    }
  }

  // Guard Callout structure: Enter in head jumps to body; Backspace at body start won't merge into head; Shift+Enter exits.
  const calloutBox = caretElement?.closest<HTMLDivElement>('div.callout-box');
  if (calloutBox && ref.current?.contains(calloutBox)) {
    const head = caretElement?.closest('.callout-head');
    const body = calloutBox.querySelector<HTMLElement>('.callout-body');
    if (head) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        let target = body?.querySelector<HTMLElement>('p, div, li') ?? body;
        if (body && !target) {
          const p = document.createElement('p');
          p.innerHTML = '<br>';
          body.appendChild(p);
          target = p;
        }
        if (target && selection) {
          const r = document.createRange();
          r.selectNodeContents(target);
          r.collapse(true);
          selection.removeAllRanges();
          selection.addRange(r);
        }
        return;
      }
      if (event.key === 'Backspace' && selection?.isCollapsed && !todoImmediatelyBeforeCaret(event.currentTarget)) {
        const range = selection.rangeCount ? selection.getRangeAt(0) : null;
        if (range) {
          const probe = document.createRange();
          probe.selectNodeContents(head);
          probe.setEnd(range.startContainer, range.startOffset);
          if (probe.toString().length === 0) {
            event.preventDefault();
            return;
          }
        }
      }
    }
    if (event.key === 'Enter' && (event.shiftKey || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      exitContainerToParagraph(calloutBox);
      return;
    }
    if (event.key === 'Backspace' && body && selection?.isCollapsed && body.contains(caretElement) && !todoImmediatelyBeforeCaret(event.currentTarget)) {
      const firstBodyChild = body.firstElementChild ?? body;
      const range = selection.rangeCount ? selection.getRangeAt(0) : null;
      if (range && firstBodyChild.contains(range.startContainer)) {
        const probe = document.createRange();
        probe.selectNodeContents(firstBodyChild);
        probe.setEnd(range.startContainer, range.startOffset);
        if (probe.toString().replace(/\u200b/g, '').length === 0 && !firstBodyChild.querySelector('img, .inline-equation')) {
          event.preventDefault();
          return;
        }
      }
    }
  }

  // Toggle box keyboard UX: Enter in title expands and jumps into content; Shift+Enter exits below.
  const toggleBox = caretElement?.closest<HTMLDivElement>('div.toggle-box');
  if (toggleBox && ref.current?.contains(toggleBox)) {
    if (event.key === 'Enter' && (event.shiftKey || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      exitContainerToParagraph(toggleBox);
      return;
    }
    const inTitle = caretElement?.closest('.toggle-summary');
    if (inTitle && event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      toggleBox.setAttribute('data-collapsed', 'false');
      const content = toggleBox.querySelector<HTMLElement>('.toggle-content');
      let target = content?.querySelector<HTMLElement>('p, div, li') ?? content;
      if (content && !target) {
        const p = document.createElement('p');
        p.innerHTML = '<br>';
        content.appendChild(p);
        target = p;
      }
      if (target && selection) {
        const r = document.createRange();
        r.selectNodeContents(target);
        r.collapse(true);
        selection.removeAllRanges();
        selection.addRange(r);
      }
      const host = ref.current;
      if (host) {
        lastWritten.current = serialize(host);
        updateBlock(blockId, { html: lastWritten.current });
      }
      return;
    }
  }

  // Pressing Enter on an empty line at the end of a blockquote exits into a normal paragraph.
  const quoteEl = caretElement?.closest<HTMLElement>('blockquote');
  if (quoteEl && ref.current?.contains(quoteEl) && event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
    const lineEl = caretElement?.closest<HTMLElement>('p, div, blockquote') ?? quoteEl;
    const isLineEmpty = isVisuallyEmpty(lineEl.innerHTML);
    const isLastInQuote = lineEl === quoteEl || lineEl === quoteEl.lastElementChild;
    if (isLineEmpty && isLastInQuote && selection?.isCollapsed) {
      event.preventDefault();
      const after = document.createElement('p');
      after.innerHTML = '<br>';
      if (lineEl !== quoteEl && quoteEl.children.length > 1) {
        lineEl.remove();
      } else if (lineEl === quoteEl) {
        quoteEl.remove();
      }
      if (quoteEl.isConnected) quoteEl.after(after);
      else {
        const host = ref.current;
        host?.appendChild(after);
      }
      const r = document.createRange();
      r.selectNodeContents(after);
      r.collapse(true);
      selection.removeAllRanges();
      selection.addRange(r);
      const host = ref.current;
      if (host) {
        lastWritten.current = serialize(host);
        updateBlock(blockId, { html: lastWritten.current });
      }
      return;
    }
  }
  const cell = caretElement?.closest<HTMLTableCellElement>('td, th');
  const arrowDirection: TableArrowDirection | null = event.key === 'ArrowUp'
    ? 'up'
    : event.key === 'ArrowDown'
      ? 'down'
      : event.key === 'ArrowLeft'
        ? 'left'
        : event.key === 'ArrowRight'
          ? 'right'
          : null;
  if (cell && arrowDirection && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const table = cell.closest<HTMLTableElement>('table.inline-table');
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (table && ref.current?.contains(table) && selection && range && selection.isCollapsed && range.collapsed) {
      const grid = tableGrid(table);
      const pos = cellPosition(grid, cell);
      if (pos && caretAtCellBoundary(cell, range, arrowDirection)) {
        const target = adjacentTableCell(grid, pos, arrowDirection);
        if (target) {
          event.preventDefault();
          event.stopPropagation();
          const targetRange = document.createRange();
          targetRange.selectNodeContents(target.cell);
          targetRange.collapse(arrowDirection === 'up' || arrowDirection === 'left');
          selection.removeAllRanges();
          selection.addRange(targetRange);
          const current = tableSelRef.current?.table === table ? tableSelRef.current : null;
          if (current) selectTable({ table, anchor: target.pos, focus: target.pos });
          target.cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          return;
        }
        const atStart = caretAtTextEdge(cell, range, 'start');
        const atEnd = caretAtTextEdge(cell, range, 'end');
        const tableRowList = tableRows(table);
        if (arrowDirection === 'up' && pos.row === 0 && pos.col === 0 && atStart) {
          event.preventDefault();
          const host = ref.current;
          if (!host) return;
          let previous = table.previousSibling;
          while (previous && previous.nodeType === Node.TEXT_NODE && !previous.textContent?.trim()) {
            previous = previous.previousSibling;
          }
          let paragraph = previous instanceof HTMLParagraphElement ? previous : null;
          if (!paragraph) {
            paragraph = document.createElement('p');
            paragraph.innerHTML = '<br>';
            table.parentNode?.insertBefore(paragraph, table);
            lastWritten.current = serialize(host);
            updateBlock(blockId, { html: lastWritten.current });
          }
          const caret = document.createRange();
          caret.selectNodeContents(paragraph);
          caret.collapse(false);
          selection?.removeAllRanges();
          selection?.addRange(caret);
          host.focus();
          return;
        }
        if (arrowDirection === 'down' && pos.row === tableRowList.length - 1 && atEnd) {
          const sibling = table.nextSibling;
          if (!sibling?.textContent?.trim()) event.preventDefault();
        }
      }
    }
  }

  // Desktop keyboard behavior predates the mobile native input path.
  if (!mobile && event.key === 'Backspace' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
    && deleteTodoBeforeCaret(event.currentTarget)) {
    event.preventDefault();
    return;
  }

  // Backspace at the very start of an indented line/list item steps the indent back cleanly.
  if (event.key === 'Backspace' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
    && (!mobile || !todoImmediatelyBeforeCaret(event.currentTarget))) {
    const host = ref.current;
    if (host && outdentSelectionLineStart(host, false)) {
      event.preventDefault();
      lastWritten.current = serialize(host);
      updateBlock(blockId, { html: lastWritten.current });
      syncOutlineFolding();
      return;
    }
  }

  // F2 on an inline table formula cell enters formula editing mode (Excel-style).
  if (event.key === 'F2' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && cell) {
    const table = cell.closest<HTMLTableElement>('table.inline-table');
    if (table && cell.hasAttribute('data-formula')) {
      event.preventDefault();
      event.stopPropagation();
      beginFormulaEditOnCell(cell, table);
      return;
    }
  }

  // OneNote-style Ctrl+Enter inside any table cell inserts a new row directly below.
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && cell) {
    const table = cell.closest<HTMLTableElement>('table');
    const hostEl = ref.current;
    if (table && hostEl) {
      event.preventDefault();
      if (isFormulaEditing()) confirmFormulaEdit(false);
      else commitCellFormulaIfNeeded(cell);
      const grid = tableGrid(table);
      const pos = cellPosition(grid, cell);
      const insertAt = pos ? pos.row + cell.rowSpan : tableRows(table).length;
      const newRow = insertTableRow(table, insertAt);
      remapInlineTableFormulasForRowMutation(table, insertAt, 1);
      recalculateInlineTable(table, null);
      if (table.classList.contains('inline-table')) syncInlineTableCoordinateLabels(table, hostEl);
      lastWritten.current = serialize(hostEl);
      updateBlock(blockId, { html: lastWritten.current });
      const firstCell = newRow?.cells[0] as HTMLTableCellElement | undefined;
      if (firstCell) {
        const range = document.createRange();
        range.selectNodeContents(firstCell);
        range.collapse(true);
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      return;
    }
  }

  // Enter inside an inline table cell that is actively editing a formula commits and evaluates it immediately.
  if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && cell) {
    const rawCell = (cell.textContent ?? '').replace(/\u200b/g, '').trim();
    if (isFormulaEditing() || rawCell.startsWith('=') || rawCell.startsWith('＝')) {
      const table = cell.closest<HTMLTableElement>('table.inline-table');
      const hostEl = ref.current;
      if (table && hostEl) {
        event.preventDefault();
        if (confirmFormulaEdit(true)) return;
        commitCellFormulaIfNeeded(cell);
        recalculateInlineTable(table, null);
        lastWritten.current = serialize(hostEl);
        updateBlock(blockId, { html: lastWritten.current });
        const grid = tableGrid(table);
        const pos = cellPosition(grid, cell);
        const below = pos ? grid[pos.row + 1]?.[pos.col] : undefined;
        if (below) {
          const range = document.createRange();
          range.selectNodeContents(below);
          range.collapse(false);
          selection?.removeAllRanges();
          selection?.addRange(range);
          selectTable({ table, anchor: { row: pos!.row + 1, col: pos!.col }, focus: { row: pos!.row + 1, col: pos!.col } });
        }
        return;
      }
    }
  }

  if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
  const host = ref.current;
  if (!host) return;
  const el = caretElement;
  if (!el) return;

  // Tab on a bullet/numbered list nests the list, the way OneNote does (even inside table cells).
  if (el.closest('li')) {
    event.preventDefault();
    const changed = changeIndentSelection(event.shiftKey ? -BLOCK_INDENT_STEP : BLOCK_INDENT_STEP, false);
    if (changed) {
      lastWritten.current = serialize(host);
      updateBlock(blockId, { html: lastWritten.current });
      syncOutlineFolding();
    }
    return;
  }

  // Tab inside an inline table:
  // - OneNote-style: in the last column, pressing Tab mid-text splits the remainder into a new column;
  //   in a single-row table, pressing Tab after text at the end of the last cell adds a new column.
  // - Otherwise hops to the next cell; Tab at the last cell of a multi-row table appends a new row.
  if (cell) {
    const table = cell.closest<HTMLTableElement>('table');
    if (!table) return;
    event.preventDefault();
    const committedFormula = isFormulaEditing() ? confirmFormulaEdit(false) : commitCellFormulaIfNeeded(cell);

    if (!event.shiftKey && !committedFormula && selection?.rangeCount && selection.isCollapsed) {
      const grid = tableGrid(table);
      const pos = cellPosition(grid, cell);
      const rows = tableRows(table);
      const colCount = Math.max(1, ...grid.map((r) => r.length));
      const nextCol = pos ? pos.col + cell.colSpan : -1;
      const isLastColInRow = Boolean(pos && nextCol >= colCount);
      const hasVisibleNode = (node: Node) => {
        const text = (node.textContent ?? '').replace(/\u200b/g, '').trim();
        return text.length > 0 || (
          (node instanceof Element || node instanceof DocumentFragment)
            ? Boolean(node.querySelector('img, .inline-equation, .todo, .semantic-tag'))
            : false
        );
      };
      const trimLeadingEmptyBlocks = (frag: DocumentFragment) => {
        while (
          frag.firstElementChild
          && /^(P|DIV)$/.test(frag.firstElementChild.tagName)
          && !hasVisibleNode(frag.firstElementChild)
        ) {
          frag.firstElementChild.remove();
        }
      };
      const rightCell = pos && !isLastColInRow ? grid[pos.row]?.[nextCol] : undefined;
      const canSpillIntoRightCell = Boolean(
        rightCell && rightCell !== cell && rightCell.rowSpan === 1 && !hasVisibleNode(rightCell),
      );
      const caretRange = selection.getRangeAt(0);
      if (pos && (isLastColInRow || canSpillIntoRightCell) && cell.contains(caretRange.startContainer)) {
        const beforeRange = document.createRange();
        beforeRange.selectNodeContents(cell);
        beforeRange.setEnd(caretRange.startContainer, caretRange.startOffset);
        const afterRange = document.createRange();
        afterRange.selectNodeContents(cell);
        afterRange.setStart(caretRange.startContainer, caretRange.startOffset);
        const hasBefore = hasVisibleNode(beforeRange.cloneContents());
        const hasAfter = hasVisibleNode(afterRange.cloneContents());

        // Case A: Any row & column whose right neighbor is empty -> split remainder right into that cell.
        if (hasBefore && hasAfter && canSpillIntoRightCell && rightCell) {
          const afterFrag = afterRange.extractContents();
          trimLeadingEmptyBlocks(afterFrag);
          if (!hasVisibleNode(cell)) cell.innerHTML = '<br>';
          rightCell.innerHTML = '';
          rightCell.appendChild(afterFrag);
          if (!hasVisibleNode(rightCell)) rightCell.innerHTML = '<br>';
          recalculateInlineTable(table, null);
          if (table.classList.contains('inline-table')) syncInlineTableCoordinateLabels(table, host);
          lastWritten.current = serialize(host);
          updateBlock(blockId, { html: lastWritten.current });
          const nextRange = document.createRange();
          nextRange.selectNodeContents(rightCell);
          nextRange.collapse(true);
          selection.removeAllRanges();
          selection.addRange(nextRange);
          return;
        }

        // Case B: Rightmost column of ANY row (mid-text), or single-row end-of-cell quick column add.
        const shouldAddCol = isLastColInRow && ((hasBefore && hasAfter) || (rows.length === 1 && hasBefore && !hasAfter));
        if (shouldAddCol) {
          const afterFrag = hasAfter ? afterRange.extractContents() : null;
          if (afterFrag) trimLeadingEmptyBlocks(afterFrag);
          if (!hasVisibleNode(cell)) cell.innerHTML = '<br>';
          insertTableColumn(table, nextCol);
          remapInlineTableFormulasForColMutation(table, nextCol, 1);
          const newCell = tableGrid(table)[pos.row]?.[nextCol];
          if (newCell) {
            if (afterFrag) {
              newCell.innerHTML = '';
              newCell.appendChild(afterFrag);
              if (!hasVisibleNode(newCell)) newCell.innerHTML = '<br>';
            }
            recalculateInlineTable(table, null);
            if (table.classList.contains('inline-table')) syncInlineTableCoordinateLabels(table, host);
            lastWritten.current = serialize(host);
            updateBlock(blockId, { html: lastWritten.current });
            const nextRange = document.createRange();
            nextRange.selectNodeContents(newCell);
            nextRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(nextRange);
            return;
          }
        }
      }
    }

    const cells = Array.from(table.querySelectorAll<HTMLTableCellElement>('td, th'))
      .filter((candidate) => candidate.closest('table') === table);
    const index = cells.indexOf(cell);
    let target: HTMLTableCellElement | undefined = cells[index + (event.shiftKey ? -1 : 1)];
    let addedRow = false;
    if (!target && !event.shiftKey && index === cells.length - 1) {
      const newRow = insertTableRow(table, tableRows(table).length);
      target = newRow?.cells[0] as HTMLTableCellElement | undefined;
      addedRow = Boolean(target);
    }
    const recalced = recalculateInlineTable(table, null);
    if (addedRow || committedFormula || recalced) {
      if (table.classList.contains('inline-table')) syncInlineTableCoordinateLabels(table, host);
      lastWritten.current = serialize(host);
      updateBlock(blockId, { html: lastWritten.current });
    }
    if (!target) return;
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
    return;
  }

  // OneNote-style Tab behavior:
  // - In the middle/end of a paragraph (non-Shift, collapsed caret after text): convert line to a 1x2 inline table.
  // - At the start of a paragraph (or Shift+Tab / selection): indent or outdent the current paragraph.
  event.preventDefault();
  normalizeDirectInlineRuns(host);
  if (!event.shiftKey && convertLineToInlineTableAtCaret(host)) {
    lastWritten.current = serialize(host);
    updateBlock(blockId, { html: lastWritten.current });
    syncOutlineFolding();
    return;
  }
  const changed = changeIndentSelection(event.shiftKey ? -BLOCK_INDENT_STEP : BLOCK_INDENT_STEP, false);
  if (changed) {
    lastWritten.current = serialize(host);
    updateBlock(blockId, { html: lastWritten.current });
    syncOutlineFolding();
  }
}
