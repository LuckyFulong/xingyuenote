import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../store';
import { BLOCK_INDENT_STEP, CALLOUT_VARIANTS, changeIndentSelection, CODE_LANGUAGES, clipboardHasRichContent, convertLineToInlineTableAtCaret, exec, extractCodeBlockText, FONT_OPTIONS, FONT_SIZES, handleSmartPaste, hasUnreadableLocalImages, insertPastedClipboard, insertPlainTextAtCaret, insertPlainTextInCodeBlock, isVisuallyEmpty, outdentSelectionLineStart, parsePreferredTableWidth, plainTextTableToHtml, sanitizePastedHtml, serializeRichTextElement, SWATCHES, textToHtml } from '../../editor';
import { clearCodeHighlightsInHost, measureCodeLineHeights, syncCodeHighlightsInHost } from './codeHighlight';
import { looksLikeMarkdown, markdownToHtml } from '../../markdownImport';
import { getUiPreferences } from '../settings/uiPreferences';
import { setToastAction } from '../../shared/ui/toastAction';
import { extractSourceUrlFromHtml, normalizePastedSourceUrl, stripClipboardHtmlHeader } from '../../pasteSource';
import { applySlashCommand, filterSlashCommands, insertTimestampAtCaret, tryApplyMarkdownEnterRule, tryApplyMarkdownSpaceRule, tryAutoLinkBeforeCaret } from '../../inputRules';
import { buildInternalLinkHref, externalHref, isDangerousLocalExecutable, isLinkClickSuppressedBySelection, makeExternalLink, normalizeLocalPathToFileUrl, refreshLinkStyles, resolveInternalLinkTarget, scrollToInternalAnchor } from '../../links';
import { isLocalFileUrl, isTauriRuntime, openExternalUrl, readNativeClipboardPayload, readNativeClipboardSourceUrl } from '../../platform';
import { createAsset, acquireAssetPreviewUrl, copyImageAssetToClipboard, peekCachedAssetPreviewUrl, releaseAssetPreviewUrl, imageBlobFromClipboard } from '../../assets';
import { fetchImageBlobForPaste, resolveLocalImagesInPastedHtml } from '../../pastedImages';
import { safeId } from '../../utils';
import { deleteAsset } from '../../db';
import type { Block, TableData } from '../../types';
import { readInlineTableStyle } from '../../tableStyles';
import type { OutlineEntry } from '../../outline';
import {
  AlignBottom24Regular,
  AlignCenterHorizontal24Regular,
  AlignTop24Regular,
  ArrowEnterLeft24Regular,
  ArrowMaximize24Regular,
  ArrowRotateClockwise24Regular,
  ArrowSortDown24Regular,
  ArrowSortUp24Regular,
  Checkmark24Regular,
  ChevronDown24Regular,
  ChevronRight24Regular,
  ClipboardPaste24Regular,
  Copy24Regular,
  Cut24Regular,
  Delete24Regular,
  Dismiss24Regular,
  DocumentCode24Regular,
  DocumentTable24Regular,
  Edit24Regular,
  LinkDismiss24Regular,
  MoreHorizontal24Regular,
  Open24Regular,
  Table24Regular,
  TableSettings24Regular,
  TextAlignCenter24Regular,
  TextAlignLeft24Regular,
  TextAlignRight24Regular,
  TextBold24Regular,
  TextFont24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { cellPosition, cellsInRect, deleteTableColumn, deleteTableRow, insertTableColumn, insertTableRow, selectionRect, tableColumnCount, tableGrid, tableRows } from '../../tableSelection';
import type { CellPosition, CellRect } from '../../tableSelection';
import { isMultiCellMatrix, matrixCellHtml, parseClipboardMatrix } from '../../tableClipboard';
import { adjacentTableCell, caretAtCellBoundary, caretAtTextEdge, type TableArrowDirection } from '../../tableNavigation';
import { compareSortValues, parseSortValue } from '../../tableSort';
import { combineTextFormats, readTextFormat } from '../../textFormatting';
import { applyCellTextAction, clearSelectionFormatting } from '../../tableCellFormatting';
import {
  cancelCellFormulaEditing,
  colIndexToLetters,
  commitCellFormulaIfNeeded,
  parseInlineNumeric,
  recalculateInlineTable,
  revealCellFormulaForEditing,
  shouldFormulaPickCellReference,
  syncInlineTableCoordinateLabels,
  type FormulaEditSnapshot,
} from '../../tableFormula';
import { ClearFormatIcon } from '../../shared/ui/ToolbarIcons';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { Popover } from '../../shared/ui/Popover';
import { CalloutIcon } from './CalloutIcon';
import { CellFillPalette, type TableFillState } from './CellFillPalette';
import { TextSelectionToolbar } from './TextSelectionToolbar';
import {
  ColorToolbarIcon, DeleteColumnIcon, DeleteRowIcon, InsertColumnLeftIcon, InsertColumnRightIcon,
  InsertRowAboveIcon, InsertRowBelowIcon, TableMergeIcon, TableSplitIcon, ToolbarIcon,
} from '../../shared/ui/ToolbarIcons';
import '../../tableToolbar.css';
import { normalizeTodoMarkers, placeCaretAfterTodo, removeTodoMarker, STRUCTURAL_INPUT, todoImmediatelyBeforeCaret, todoMarkerHtml, TODO_MARKER_SELECTOR } from '../../todoMarker';
import { continueBelowInlineStructure, emptyTextParagraph, MOBILE_TABLE_WRAPPER, removeInlineStructure } from './textBlockEditing';
import { MobileTableChrome, type MobileTableAction, type MobileTableGrip } from './MobileTableChrome';
import {
  caretCellInTable,
  columnBoundary,
  hydrateMobileInlineTables,
  inlineAxisRange,
  inlineMergeNeighbor,
  MOBILE_INLINE_LABELS,
  MOBILE_INLINE_TARGET,
  mobileInlineKind,
  mobileInlineTableFor,
  normalizeDirectInlineRuns,
  normalizeInlineTableElement,
  isOutlineLine,
  readTableSelectionFormat,
  tableToTsv,
  type InlineImageSelection,
  type InlineTableSelection,
  type OutlineFoldHandle,
} from './textBlockDomHelpers';
import { readSystemClipboardPayload } from './textBlockClipboard';
import {
  TextBlockOverlays,
  type ActiveDividerChromeState,
} from './TextBlockOverlays';
import { handleTextBlockKeyDown } from './textBlockKeyDown';
import { InlineTableEdgeHandles, TextBlockInlineTableToolbar } from './TextBlockInlineTableToolbar';
import { TextBlockContextMenus } from './TextBlockContextMenus';
import { useTextBlockTableEvents } from './useTextBlockTableEvents';
import './TextBlockMobile.css';

/**
 * A block of rich text. The contenteditable DOM is written imperatively so
 * React re-renders never reset the caret while typing.
 *
 * Images pasted here stay *inside* the box (OneNote's model): they are stored
 * as `<img data-asset-id>` and their blob URL is re-attached on every render,
 * because blob URLs die with the tab.
 */
export function TextBlock({ block, outlineLabels, mobile = false, readOnly = false }: { block: Block; outlineLabels?: OutlineEntry[]; mobile?: boolean; readOnly?: boolean }) {
  const updateBlock = useStore((s) => s.updateBlock);
  const pageIdsKey = useStore((s) => s.pages.map((p) => p.id).join('\0'));
  const demoMode = useStore((s) => s.demoMode);
  const readMode = useStore((s) => s.readMode);
  const isReadOnly = demoMode || readOnly || (!mobile && readMode);
  const ref = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tableToolbarRef = useRef<HTMLDivElement>(null);
  const lastWritten = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const blurTimerRef = useRef<number | null>(null);
  const pastingCountRef = useRef(0);
  const imageInsertQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [mobileInline, setMobileInline] = useState<{ el: HTMLElement; top: number } | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileActionRef = useRef<HTMLButtonElement>(null);
  const [mobileTable, setMobileTable] = useState<HTMLTableElement | null>(null);
  const [mobileGrip, setMobileGrip] = useState<MobileTableGrip | null>(null);
  const mobileChromePressedAt = useRef(-Infinity);
  const imgTapGuardRef = useRef(-Infinity);
  const lastImgTapRef = useRef<{ el: HTMLImageElement; at: number } | null>(null);

  const activateMobileInline = (target: Element | null) => {
    const host = ref.current;
    const wrap = wrapRef.current;
    if (!mobile || !host || !wrap) return;
    const el = target?.closest<HTMLElement>(MOBILE_INLINE_TARGET);
    if (!el || !host.contains(el)) {
      setMobileInline(null);
      return;
    }
    const top = el.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
    setMobileInline((current) => current?.el === el && current.top === top ? current : { el, top });
  };

  useEffect(() => { setMobileMenuOpen(false); }, [mobileInline?.el]);

  useEffect(() => {
    if (!mobile || demoMode) return;
    const host = ref.current;
    const fromSelection = () => {
      if (document.activeElement !== host || performance.now() - mobileChromePressedAt.current < 700) return;
      const anchor = window.getSelection()?.anchorNode;
      const element = anchor instanceof Element ? anchor : anchor?.parentElement ?? null;
      const table = mobileInlineTableFor(element);
      // Android may temporarily put the native caret at the rich editor root
      // while targeting a sibling button. Do not unmount a pending grip tap.
      // An actual exit is handled by the outside pointer/focus or keyboard.
      if (table && host?.contains(table)) setMobileTable(table);
    };
    const fromPointer = (event: PointerEvent) => {
      const node = event.target;
      if (!(node instanceof Element)) return;
      if (node.closest('.mobile-table-chrome') && wrapRef.current?.contains(node)) {
        mobileChromePressedAt.current = performance.now();
        return;
      }
      mobileChromePressedAt.current = -Infinity;
      const table = host?.contains(node) ? mobileInlineTableFor(node) : null;
      if (table && table === mobileTable) {
        setMobileGrip(null);
      } else {
        setMobileTable(null);
        setMobileGrip(null);
      }
    };
    const fromFocus = (event: FocusEvent) => {
      const node = event.target;
      if (node === host || (node instanceof Element && node.closest('.mobile-table-chrome') && wrapRef.current?.contains(node))) return;
      if ((node === document.body || node === document.documentElement) && performance.now() - mobileChromePressedAt.current < 700) return;
      setMobileGrip(null);
      setMobileTable(null);
    };
    document.addEventListener('selectionchange', fromSelection);
    document.addEventListener('pointerdown', fromPointer, true);
    document.addEventListener('focusin', fromFocus, true);
    return () => {
      document.removeEventListener('selectionchange', fromSelection);
      document.removeEventListener('pointerdown', fromPointer, true);
      document.removeEventListener('focusin', fromFocus, true);
    };
  }, [mobile, demoMode, mobileTable]);

  useEffect(() => {
    if (!mobileInline) return;
    const clear = (event: MouseEvent) => {
      if (!(event.target instanceof Node)) return;
      if (ref.current?.contains(event.target) || mobileActionRef.current?.contains(event.target)) return;
      if (event.target instanceof Element && event.target.closest('.mobile-inline-menu, .popover-scrim')) return;
      setMobileInline(null);
    };
    window.addEventListener('click', clear, true);
    return () => window.removeEventListener('click', clear, true);
  }, [mobileInline]);

  useLayoutEffect(() => {
    const target = mobileInline?.el;
    const wrap = wrapRef.current;
    if (!target || !wrap || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const top = target.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
      setMobileInline((current) => current?.el === target && current.top !== top ? { el: target, top } : current);
    });
    observer.observe(target);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [mobileInline?.el]);

  const pointerCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    pointerCleanupRef.current?.();
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
  }, []);
  const [imageSel, setImageSel] = useState<InlineImageSelection | null>(null);
  const [tableSel, setTableSel] = useState<InlineTableSelection | null>(null);
  const [cellAlignOpen, setCellAlignOpen] = useState(false);
  const [tableAlignOpen, setTableAlignOpen] = useState(false);
  const [fontMenuOpen, setFontMenuOpen] = useState(false);
  const [sizeMenuOpen, setSizeMenuOpen] = useState(false);
  const [colorMenuOpen, setColorMenuOpen] = useState(false);
  const [fillMenuOpen, setFillMenuOpen] = useState(false);
  const [toolbarAnchor, setToolbarAnchor] = useState<{ x: number; y: number } | null>(null);
  const [toolbarPosition, setToolbarPosition] = useState<{ x: number; y: number } | null>(null);
  const [tableToolbarOpen, setTableToolbarOpen] = useState(false);
  const [extendingSelection, setExtendingSelection] = useState(false);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number; inTableCell?: boolean; inCodeBlock?: boolean } | null>(null);
  const [caretMenu, setCaretMenu] = useState<{ x: number; y: number; inTableCell?: boolean; multiCellCount?: number; canSplitCell?: boolean; inCodeBlock?: boolean } | null>(null);
  const [inlineImageMenu, setInlineImageMenu] = useState<{ img: HTMLImageElement; x: number; y: number } | null>(null);
  const [linkMenu, setLinkMenu] = useState<{
    anchor: HTMLAnchorElement;
    x: number;
    y: number;
    href: string;
    text: string;
    isInternal: boolean;
  } | null>(null);
  const [editLinkDialog, setEditLinkDialog] = useState<{
    anchor: HTMLAnchorElement;
    x: number;
    y: number;
    url: string;
    text: string;
    error: string;
  } | null>(null);
  const [activeCode, setActiveCode] = useState<{ el: HTMLPreElement; top: number; left: number; width: number; lang: string; lineNumbers: boolean } | null>(null);
  const [codeOverlays, setCodeOverlays] = useState<Array<{ el: HTMLPreElement; lang: string; lineNumbers: boolean; top: number; left: number; width: number; height: number; lineHeights: number[] }>>([]);
  const [copiedCode, setCopiedCode] = useState(false);
  const [activeCallout, setActiveCallout] = useState<{ el: HTMLDivElement; top: number; left: number; width: number; kind: 'info' | 'tip' | 'warn' | 'important' } | null>(null);
  const [calloutMenuOpen, setCalloutMenuOpen] = useState(false);
  const [activeDivider, setActiveDivider] = useState<ActiveDividerChromeState | null>(null);
  const [slashMenu, setSlashMenu] = useState<{
    query: string;
    x: number;
    y: number;
    index: number;
    node: Text;
    start: number;
    end: number;
  } | null>(null);

  useEffect(() => {
    setCalloutMenuOpen(false);
  }, [activeCallout?.el]);

  useEffect(() => {
    const dismiss = () => {
      setLinkMenu(null);
      setEditLinkDialog(null);
      setSlashMenu(null);
    };
    window.addEventListener('mynote:dismiss-context-menus', dismiss);
    return () => window.removeEventListener('mynote:dismiss-context-menus', dismiss);
  }, []);

  useEffect(() => {
    if (!linkMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLinkMenu(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [linkMenu]);

  useEffect(() => {
    if (!calloutMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest('.callout-chrome')) return;
      setCalloutMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCalloutMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [calloutMenuOpen]);
  const [outlineFolds, setOutlineFolds] = useState<OutlineFoldHandle[]>([]);
  const contextRange = useRef<Range | null>(null);
  const tableSelRef = useRef<InlineTableSelection | null>(null);
  const tableContextRange = useRef<Range | null>(null);
  const fontAnchor = useRef<HTMLButtonElement>(null);
  const sizeAnchor = useRef<HTMLButtonElement>(null);
  const colorAnchor = useRef<HTMLButtonElement>(null);
  const fillAnchor = useRef<HTMLButtonElement>(null);
  const cellAlignAnchor = useRef<HTMLButtonElement>(null);
  const tableAlignAnchor = useRef<HTMLButtonElement>(null);
  const closeTableMenus = () => {
    setCellAlignOpen(false);
    setTableAlignOpen(false);
    setFontMenuOpen(false);
    setSizeMenuOpen(false);
    setColorMenuOpen(false);
    setFillMenuOpen(false);
  };
  const formulaEditRef = useRef<{
    cell: HTMLTableCellElement;
    table: HTMLTableElement;
    snapshot: FormulaEditSnapshot;
    justPickedRef: boolean;
  } | null>(null);
  const [formulaBar, setFormulaBar] = useState<{
    left: number;
    top: number;
    cellRef: string;
    awaitingPick: boolean;
  } | null>(null);

  const readCellCaretPrefix = (hostCell: HTMLTableCellElement): string => {
    const raw = (hostCell.textContent ?? '').replace(/\u200b/g, '');
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && hostCell.contains(sel.anchorNode)) {
      const r = document.createRange();
      r.selectNodeContents(hostCell);
      r.setEnd(sel.anchorNode!, sel.anchorOffset);
      return r.toString().replace(/\u200b/g, '');
    }
    return raw;
  };

  const updateFormulaBarFor = (cell: HTMLTableCellElement, table: HTMLTableElement, justPickedRef: boolean) => {
    const hostWrap = wrapRef.current;
    if (!hostWrap || !cell.isConnected || !table.isConnected) {
      setFormulaBar(null);
      return;
    }
    const scale = useStore.getState().zoom || 1;
    const wrapRect = hostWrap.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    const grid = tableGrid(table);
    const pos = cellPosition(grid, cell);
    const cellRef = pos ? `${colIndexToLetters(pos.col)}${pos.row + 1}` : 'fx';
    const left = Math.max(0, (cellRect.left - wrapRect.left) / scale);
    const aboveTop = (cellRect.top - wrapRect.top) / scale - 34;
    const top = aboveTop >= 0 ? aboveTop : (cellRect.bottom - wrapRect.top) / scale + 6;
    const awaitingPick = shouldFormulaPickCellReference(readCellCaretPrefix(cell), justPickedRef);
    setFormulaBar({ left, top, cellRef, awaitingPick });
  };

  const clearFormulaEditVisuals = () => {
    const active = formulaEditRef.current;
    if (active) {
      active.cell.removeAttribute('data-formula-editing');
      if (active.table.isConnected) {
        active.table.querySelectorAll('[data-formula-ref-pick]').forEach((el) => el.removeAttribute('data-formula-ref-pick'));
      }
      formulaEditRef.current = null;
    }
    setFormulaBar(null);
  };

  const confirmFormulaEdit = (moveBelow = false): boolean => {
    const active = formulaEditRef.current;
    if (!active) return false;
    clearFormulaEditVisuals();
    if (active.cell.isConnected) {
      const committed = commitCellFormulaIfNeeded(active.cell);
      const recalced = active.table.isConnected ? recalculateInlineTable(active.table, null) : false;
      if ((committed || recalced) && ref.current) {
        commitContent(ref.current);
      }
      if (moveBelow && active.table.isConnected) {
        const grid = tableGrid(active.table);
        const pos = cellPosition(grid, active.cell);
        const below = pos ? grid[pos.row + 1]?.[pos.col] : undefined;
        if (below) {
          const range = document.createRange();
          range.selectNodeContents(below);
          range.collapse(false);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          selectTable({ table: active.table, anchor: { row: pos!.row + 1, col: pos!.col }, focus: { row: pos!.row + 1, col: pos!.col } });
        }
      }
    }
    return true;
  };

  const cancelFormulaEdit = (): boolean => {
    const active = formulaEditRef.current;
    if (!active) return false;
    clearFormulaEditVisuals();
    if (active.cell.isConnected) {
      cancelCellFormulaEditing(active.cell, active.snapshot);
      if (active.table.isConnected) {
        recalculateInlineTable(active.table, null);
      }
      if (ref.current) {
        commitContent(ref.current);
      }
      const range = document.createRange();
      range.selectNodeContents(active.cell);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    return true;
  };

  const beginFormulaEdit = (
    cell: HTMLTableCellElement,
    table: HTMLTableElement,
    options?: { reveal?: boolean; prevTextOverride?: string },
  ): boolean => {
    if (formulaEditRef.current?.cell === cell) {
      updateFormulaBarFor(cell, table, formulaEditRef.current.justPickedRef);
      return true;
    }
    if (formulaEditRef.current) {
      confirmFormulaEdit(false);
    }
    const snapshot: FormulaEditSnapshot = {
      text: options?.prevTextOverride !== undefined ? options.prevTextOverride : (cell.textContent ?? ''),
      formula: cell.getAttribute('data-formula'),
      value: cell.getAttribute('data-formula-value'),
      active: cell.getAttribute('data-formula-active'),
    };
    if (options?.reveal) {
      revealCellFormulaForEditing(cell);
      const range = document.createRange();
      range.selectNodeContents(cell);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    cell.setAttribute('data-formula-editing', 'true');
    formulaEditRef.current = { cell, table, snapshot, justPickedRef: false };
    updateFormulaBarFor(cell, table, false);
    return true;
  };

  const syncActiveFormulaCell = (nextCell: HTMLTableCellElement | null) => {
    if (formulaEditRef.current && formulaEditRef.current.cell !== nextCell) {
      confirmFormulaEdit(false);
    }
  };
  const selectTable = (selection: InlineTableSelection | null) => {
    const previous = tableSelRef.current;
    tableSelRef.current = selection;
    setTableSel(selection);
    const singleCell = selection && selection.anchor.row === selection.focus.row && selection.anchor.col === selection.focus.col
      ? (tableGrid(selection.table)[selection.anchor.row]?.[selection.anchor.col] ?? null)
      : null;
    syncActiveFormulaCell(singleCell);
    if (!mobile) {
      syncInlineTableCoordinateLabels(selection?.table ?? null, ref.current);
    }
    if (!selection) {
      setTableToolbarOpen(false);
      tableContextRange.current = null;
      setToolbarAnchor(null);
      closeTableMenus();
      window.dispatchEvent(new CustomEvent('mynote:table-format-state', { detail: null }));
      const targetId = previous?.table.dataset.inlineTableId;
      if (targetId) window.dispatchEvent(new CustomEvent<TableFillState>('mynote:table-fill-state', { detail: { targetId, color: null } }));
    }
  };

  const anchorToolbar = (clientX: number, clientY: number) => {
    setToolbarAnchor({ x: clientX, y: clientY });
  };

  const copyPickedTableCells = (table: HTMLTableElement, rect: CellRect, picked: HTMLTableCellElement[]) => {
    if (picked.length === 0) return false;
    const sourceRows = tableRows(table);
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
    for (let r = rect.top; r <= rect.bottom; r += 1) {
      const sourceRow = sourceRows[r];
      if (!sourceRow) continue;
      const rowCopy = sourceRow.cloneNode(false) as HTMLTableRowElement;
      Array.from(sourceRow.cells).filter((candidate) => candidate.closest('table') === table).forEach((cell) => {
        if (!picked.includes(cell)) return;
        const clone = cell.cloneNode(true) as HTMLTableCellElement;
        stripTempAttrs(clone);
        clone.querySelectorAll<HTMLElement>('[data-table-picked], [data-col-label], [data-row-label], [data-formula-editing], [data-formula-ref-pick]').forEach(stripTempAttrs);
        rowCopy.appendChild(clone);
      });
      body.appendChild(rowCopy);
    }
    copy.querySelectorAll<HTMLImageElement>('img[data-asset-id]').forEach((img) => img.removeAttribute('src'));
    const state = useStore.getState();
    state.copyTable(copy.outerHTML, tableToTsv(copy as HTMLTableElement));
    state.notify(`已复制 ${picked.length} 个单元格`);
    return true;
  };

  const pasteCellsIntoTable = async (
    table: HTMLTableElement,
    grid: HTMLTableCellElement[][],
    rect: CellRect | null,
    targetCell: HTMLTableCellElement,
  ) => {
    const host = ref.current;
    if (!host || !table.isConnected) return;
    const store = useStore.getState();
    const system = await readSystemClipboardPayload();
    let html = system?.html ?? '';
    let text = system?.text ?? '';
    if (!html && !text) {
      if (store.clipboardSource === 'table' && store.clipboardTableText) {
        text = store.clipboardTableText;
      } else if (store.clipboardSource === 'image' && store.clipboardImage) {
        html = store.clipboardImage;
      }
    }
    if (!html && !text) {
      useStore.getState().notify('剪贴板为空或无法读取，请允许剪贴板权限，或按 Ctrl+V 粘贴');
      return;
    }
    const matrix = parseClipboardMatrix(html, text);
    const startRow = rect ? rect.top : 0;
    const startCol = rect ? rect.left : 0;
    const targetPos = cellPosition(grid, targetCell) ?? { row: startRow, col: startCol };
    const commitPaste = (message: string) => {
      recalculateInlineTable(table, null);
      commitContent(host, true);
      useStore.getState().notify(message);
    };

    const clearCellFormulaAttrs = (el: HTMLTableCellElement) => {
      el.removeAttribute('data-formula');
      el.removeAttribute('data-formula-value');
      el.removeAttribute('data-formula-active');
      el.removeAttribute('data-formula-editing');
    };

    if (matrix && isMultiCellMatrix(matrix)) {
      const start = rect ? { row: rect.top, col: rect.left } : targetPos;
      const needRows = start.row + matrix.rows.length;
      const maxCols = Math.max(0, ...matrix.rows.map((r) => r.length));
      const needCols = start.col + maxCols;
      while (tableRows(table).length < needRows) {
        insertTableRow(table, tableRows(table).length);
      }
      let curColCount = tableColumnCount(tableGrid(table));
      while (curColCount < needCols) {
        insertTableColumn(table, curColCount);
        curColCount += 1;
      }
      const nextGrid = tableGrid(table);
      const written = new Set<HTMLTableCellElement>();
      let count = 0;
      matrix.rows.forEach((row, r) => {
        row.forEach((value, c) => {
          const cell = nextGrid[start.row + r]?.[start.col + c];
          if (!cell || cell.closest('table') !== table || written.has(cell)) return;
          written.add(cell);
          clearCellFormulaAttrs(cell);
          cell.innerHTML = matrixCellHtml(value);
          count += 1;
        });
      });
      if (count > 0) {
        commitPaste(`已粘贴 ${count} 个单元格`);
        return;
      }
    } else if (rect && (rect.bottom > rect.top || rect.right > rect.left)) {
      const value = matrix?.rows[0]?.[0] ?? text;
      const selectedCells = cellsInRect(grid, rect);
      const cellHtml = matrixCellHtml(value);
      selectedCells.forEach((cell) => {
        clearCellFormulaAttrs(cell);
        cell.innerHTML = cellHtml;
      });
      if (selectedCells.length > 0) {
        commitPaste(`已粘贴到 ${selectedCells.length} 个单元格`);
        return;
      }
    }

    const saved = tableContextRange.current;
    const selection = window.getSelection();
    let range: Range | null = null;
    if (saved && saved.startContainer.isConnected && table.contains(saved.startContainer)) {
      range = saved.cloneRange();
    } else {
      range = document.createRange();
      range.selectNodeContents(targetCell);
      range.collapse(false);
    }
    host.focus({ preventScroll: true });
    selection?.removeAllRanges();
    selection?.addRange(range);
    insertPastedClipboard({ html, text });
    lastWritten.current = serialize(host);
    updateBlock(block.id, { html: lastWritten.current });
  };

  useLayoutEffect(() => {
    const toolbar = tableToolbarRef.current;
    const wrap = wrapRef.current;
    if (!toolbarAnchor || !toolbar || !wrap) return;
    const position = () => {
      const margin = 8;
      const scroller = wrap.closest('.canvas-scroll');
      const scrollRect = scroller?.getBoundingClientRect();
      const minX = Math.max(margin, (scrollRect?.left ?? 0) + margin);
      const maxRight = Math.min(window.innerWidth - margin, (scrollRect?.right ?? window.innerWidth) - margin);
      const minY = Math.max(margin, (scrollRect?.top ?? 0) + margin);
      const maxBottom = Math.min(window.innerHeight - margin, (scrollRect?.bottom ?? window.innerHeight) - margin);
      toolbar.style.maxWidth = `${Math.max(240, maxRight - minX)}px`;
      const toolbarBounds = toolbar.getBoundingClientRect();
      const maxX = Math.max(minX, maxRight - toolbarBounds.width);
      const maxY = Math.max(minY, maxBottom - toolbarBounds.height);

      const tableEl = tableSel?.table;
      const tableRect = tableEl && tableEl.isConnected ? tableEl.getBoundingClientRect() : null;
      const grid = tableEl && tableEl.isConnected ? tableGrid(tableEl) : null;
      const anchorCell = grid && tableSel ? grid[tableSel.anchor.row]?.[tableSel.anchor.col] : null;
      const cellRect = anchorCell?.getBoundingClientRect() ?? null;

      let rawX = cellRect ? cellRect.left : toolbarAnchor.x;
      let rawY: number;
      if (
        tableRect
        && tableRect.top - toolbarBounds.height - 24 >= minY
        && (!cellRect || cellRect.top - tableRect.top < 220)
      ) {
        rawX = tableRect.left;
        rawY = tableRect.top - toolbarBounds.height - 24;
      } else {
        const refTop = cellRect ? Math.min(cellRect.top, toolbarAnchor.y) : toolbarAnchor.y;
        const aboveCell = refTop - toolbarBounds.height - 10;
        const belowCell = (cellRect?.bottom ?? toolbarAnchor.y) + 12;
        rawY = aboveCell >= minY ? aboveCell : belowCell;
      }
      const x = Math.max(minX, Math.min(rawX, maxX));
      const y = Math.max(minY, Math.min(rawY, maxY));
      setToolbarPosition((current) => current?.x === x && current?.y === y ? current : { x, y });
    };
    position();
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    const observer = new ResizeObserver(position);
    observer.observe(toolbar);
    return () => { observer.disconnect(); window.removeEventListener('scroll', position, true); window.removeEventListener('resize', position); };
  }, [toolbarAnchor, tableSel]);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => { if (event.key === 'Shift') setExtendingSelection(true); };
    const keyUp = (event: KeyboardEvent) => { if (event.key === 'Shift') setExtendingSelection(false); };
    const reset = () => setExtendingSelection(false);
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', reset);
    return () => { window.removeEventListener('keydown', keyDown); window.removeEventListener('keyup', keyUp); window.removeEventListener('blur', reset); };
  }, []);

  const pinnedAssetsRef = useRef<Set<string>>(new Set());

  const syncPinnedAssets = (el: HTMLElement) => {
    const activeIds = new Set<string>();
    el.querySelectorAll<HTMLImageElement>('img[data-asset-id]').forEach((img) => {
      if (img.dataset.assetId) activeIds.add(img.dataset.assetId);
    });
    for (const oldId of Array.from(pinnedAssetsRef.current)) {
      if (!activeIds.has(oldId)) {
        pinnedAssetsRef.current.delete(oldId);
        releaseAssetPreviewUrl(oldId, 'canvas');
      }
    }
    return activeIds;
  };

  useEffect(() => {
    return () => {
      for (const id of pinnedAssetsRef.current) releaseAssetPreviewUrl(id, 'canvas');
      pinnedAssetsRef.current.clear();
    };
  }, []);

  /** Blob URLs are per-session, so they are re-attached from the asset id. */
  const hydrateImages = (el: HTMLElement) => {
    syncPinnedAssets(el);
    el.querySelectorAll<HTMLImageElement>('img[data-asset-id]').forEach((img) => {
      const id = img.dataset.assetId;
      if (!id) return;
      const cachedUrl = peekCachedAssetPreviewUrl(id, 'canvas');
      if (cachedUrl && img.getAttribute('src') !== cachedUrl) {
        img.src = cachedUrl;
      }
      const shouldAcquire = !pinnedAssetsRef.current.has(id);
      if (shouldAcquire) pinnedAssetsRef.current.add(id);
      void acquireAssetPreviewUrl(id, 'canvas').then((url) => {
        if (!shouldAcquire) releaseAssetPreviewUrl(id, 'canvas');
        if (url && img.isConnected && img.dataset.assetId === id) {
          if (img.getAttribute('src') !== url) img.src = url;
        } else if (shouldAcquire && !img.isConnected) {
          pinnedAssetsRef.current.delete(id);
          releaseAssetPreviewUrl(id, 'canvas');
        }
      });
    });
  };

  /** Stored HTML drops the volatile blob URL; the asset id is the truth. */
  const serialize = serializeRichTextElement;

  const commitContent = (host: HTMLElement, structural = false) => {
    normalizeTodoMarkers(host, !demoMode);
    const html = serialize(host);
    if (html === lastWritten.current) return;
    if (structural) useStore.getState().pushSnapshot('structure');
    lastWritten.current = html;
    updateBlock(block.id, { html }, structural ? { history: false } : undefined);
    if (host.querySelector('pre.code-block')) {
      syncCodeHighlightsInHost(host);
      syncCodeVisuals();
    }
  };

  const focusMobileInlineCell = (cell: HTMLTableCellElement) => {
    const host = ref.current;
    if (!host || !host.contains(cell)) return;
    host.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(cell);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  const toggleTodo = (todo: HTMLElement) => {
    if (isReadOnly) return;
    const host = ref.current;
    if (!host || !host.contains(todo)) return;
    todo.dataset.checked = String(todo.dataset.checked !== 'true');
    commitContent(host, true);
  };

  const deleteTodoBeforeCaret = (host: HTMLElement) => {
    const marker = todoImmediatelyBeforeCaret(host);
    if (!marker || !removeTodoMarker(marker)) return false;
    commitContent(host, true);
    return true;
  };

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const htmlChangedFromOutside = lastWritten.current !== block.html;
    if (htmlChangedFromOutside) {
      if (el.innerHTML !== block.html) el.innerHTML = block.html;
      lastWritten.current = block.html;
      normalizeTodoMarkers(el, !demoMode);
      if (mobile) {
        setMobileInline((current) => current && !el.contains(current.el) ? null : current);
        if (mobileTable && !el.contains(mobileTable)) {
          setMobileTable(null);
          setMobileGrip(null);
        }
        setImageSel((current) => current && !el.contains(current.el) ? null : current);
      }
    }
    if (mobile) hydrateMobileInlineTables(el);
    if (htmlChangedFromOutside || el.querySelector('table.inline-table:not([data-inline-table-id])')) {
      el.querySelectorAll<HTMLTableElement>('table.inline-table').forEach((table) => {
        normalizeInlineTableElement(table);
        table.setAttribute('data-resize-title', '拖动右侧边缘调整表格宽度');
        if (!table.dataset.inlineTableId) table.dataset.inlineTableId = safeId('inline');
      });
    }
    if (htmlChangedFromOutside || el.querySelector('img[data-asset-id]:not([src]), img[src^="http"]:not([data-asset-id]), img[src^="data:image/"]:not([data-asset-id])')) {
      hydrateImages(el);
    }
  }, [block.html, demoMode, mobile, mobileTable]);

  useEffect(() => {
    const host = ref.current;
    if (!host || demoMode) return;
    const onBeforeInput = (event: InputEvent) => {
      if (event.defaultPrevented || !event.cancelable || event.isComposing || isComposingRef.current) return;
      if (event.inputType === 'deleteContentBackward' && deleteTodoBeforeCaret(host)) {
        event.preventDefault();
      } else if (mobile && (event.inputType === 'historyUndo' || event.inputType === 'historyRedo')) {
        event.preventDefault();
        const state = useStore.getState();
        if (event.inputType === 'historyUndo') state.undo();
        else state.redo();
      } else if (
        mobile
        && ((event.inputType === 'insertText' && event.data === ' ') || event.inputType === 'insertParagraph')
      ) {
        tryAutoLinkBeforeCaret(host);
      }
    };
    // React's onBeforeInput is not the native InputEvent pipeline on mobile.
    // Use one deletion path on mobile, including physical Backspace.
    host.addEventListener('beforeinput', onBeforeInput);
    return () => host.removeEventListener('beforeinput', onBeforeInput);
  }, [block.id, demoMode, mobile, updateBlock]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const headings = el.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6');
    headings.forEach((heading) => heading.removeAttribute('data-outline-label'));
    outlineLabels?.forEach((entry) => {
      const heading = headings[entry.index];
      if (heading) heading.setAttribute('data-outline-label', entry.label);
    });
  }, [block.html, outlineLabels]);

  useEffect(() => {
    const host = ref.current;
    if (!host || mobile) return;
    host.querySelectorAll('[data-table-picked]').forEach((cell) => cell.removeAttribute('data-table-picked'));
    if (!tableSel?.table.isConnected || !host.contains(tableSel.table)) return;
    const grid = tableGrid(tableSel.table);
    cellsInRect(grid, selectionRect(grid, tableSel.anchor, tableSel.focus)).forEach((cell) => cell.setAttribute('data-table-picked', 'true'));
  }, [tableSel, block.html, mobile]);

  useEffect(() => {
    if (!tableSel) {
      window.dispatchEvent(new CustomEvent('mynote:table-selection-state', { detail: null }));
      return;
    }
    const grid = tableGrid(tableSel.table);
    const rect = selectionRect(grid, tableSel.anchor, tableSel.focus);
    const picked = rect ? cellsInRect(grid, rect) : [];
    const count = picked.length;
    window.dispatchEvent(new CustomEvent('mynote:table-selection-state', {
      detail: {
        canMerge: count > 1,
        canSplit: picked.some((cell) => cell.rowSpan > 1 || cell.colSpan > 1),
        selectedCount: count,
        inlineTableId: tableSel.table.dataset.inlineTableId ?? null,
      },
    }));
    window.dispatchEvent(new CustomEvent('mynote:table-style-state', {
      detail: readInlineTableStyle(tableSel.table),
    }));
  }, [tableSel, block.html]);

  useEffect(() => {
    const clear = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('.inline-table-toolbar, .table-edge-add, .table-edge-select-all, .ribbon, .popover, .text-selection-toolbar, .context-menu')) return;
      if (target?.closest('table.inline-table') === tableSelRef.current?.table) return;
      selectTable(null);
    };
    document.addEventListener('pointerdown', clear);
    return () => document.removeEventListener('pointerdown', clear);
  }, []);

  // Keep each table's preferred width in its HTML, while CSS constrains its
  // rendered width to the text container. This lets it shrink and recover as
  // the container is resized without losing the user's table width.
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    host.querySelectorAll<HTMLTableElement>('table.inline-table').forEach((table) => {
      const preferred = parsePreferredTableWidth(table.dataset.width || table.style.width, 520);
      table.dataset.width = String(preferred);
      table.style.width = `min(${preferred}px, 100%)`;
      table.style.maxWidth = '100%';
    });
  }, [block.html]);

  /* Mark links whose target page was deleted. */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    refreshLinkStyles(el, new Set(pageIdsKey ? pageIdsKey.split('\0') : []));
  }, [pageIdsKey, block.html]);

  useTextBlockTableEvents({
    blockId: block.id,
    mobile,
    editorRef: ref,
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
  });

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const el = ref.current;
    const target = event.target as Element;
    if (mobile) {
      const picture = target.closest('img');
      if (picture && !target.closest('a')) {
        event.preventDefault();
        event.stopPropagation();
        window.getSelection()?.removeAllRanges();
        if (el && document.activeElement === el) el.blur();
        if (isReadOnly) {
          const assetId = picture.dataset.assetId;
          if (assetId) useStore.getState().openLightbox(assetId);
          return;
        }
        measureImage(picture);
        activateMobileInline(picture);
        const now = performance.now();
        const prevTap = lastImgTapRef.current;
        if (prevTap && prevTap.el === picture && now - prevTap.at < 360) {
          lastImgTapRef.current = null;
          const assetId = picture.dataset.assetId;
          if (assetId) useStore.getState().openLightbox(assetId);
        } else {
          lastImgTapRef.current = { el: picture, at: now };
        }
        return;
      }
      if (!isReadOnly) {
        const calloutHead = target.closest<HTMLElement>('.callout-head');
        const calloutBox = calloutHead?.closest<HTMLElement>('.callout-box');
        if (calloutBox && calloutHead && el?.contains(calloutBox)) {
          event.preventDefault();
          event.stopPropagation();
          const curKind = calloutBox.getAttribute('data-callout') || 'info';
          const curIdx = CALLOUT_VARIANTS.findIndex((v) => v.value === curKind);
          const next = CALLOUT_VARIANTS[(curIdx + 1) % CALLOUT_VARIANTS.length];
          const prevLabel = CALLOUT_VARIANTS[curIdx]?.label;
          calloutBox.setAttribute('data-callout', next.value);
          if (!calloutHead.textContent?.trim() || calloutHead.textContent.trim() === prevLabel) {
            calloutHead.textContent = next.label;
          }
          lastWritten.current = serialize(el);
          updateBlock(block.id, { html: lastWritten.current });
          useStore.getState().notify(`提示框已切换为：${next.label}`);
          return;
        }
        activateMobileInline(target);
        const table = mobileInlineTableFor(target);
        setMobileGrip(null);
        setMobileTable(table);
        const cell = target.closest<HTMLTableCellElement>('td, th');
        if (table && cell?.closest('table') === table && !caretCellInTable(table) && window.getSelection()?.isCollapsed) {
          focusMobileInlineCell(cell);
        }
        const continuation = target.closest<HTMLParagraphElement>('p');
        if (!table && continuation?.previousElementSibling?.matches(MOBILE_TABLE_WRAPPER)
          && continuation.matches('p:has(> br:only-child)') && isVisuallyEmpty(continuation.innerHTML)
          && !continuation.contains(window.getSelection()?.anchorNode ?? null)) {
          el?.focus({ preventScroll: true });
          window.getSelection()?.collapse(continuation, 0);
        }
      }
    }

    const equation = target.closest<HTMLElement>('.inline-equation');
    if (equation && el?.contains(equation)) {
      if (isReadOnly || equation.dataset.editing === 'true') return;
      event.preventDefault();
      window.dispatchEvent(new CustomEvent('mynote:equation', { detail: { equation } }));
      return;
    }

    // A picture inside the text gets selected so it can be resized.
    const picture = target.closest('img');
    if (picture) {
      measureImage(picture);
      return;
    }
    setImageSel(null);

    const todo = target.closest<HTMLElement>(TODO_MARKER_SELECTOR);
    if (todo && el?.contains(todo) && !demoMode) {
      event.preventDefault();
      toggleTodo(todo);
      return;
    }

    // A collapsible toggle container expands/collapses on arrow or left edge click.
    const toggleArrow = (event.target as HTMLElement).closest('.toggle-arrow');
    const toggleSummary = (event.target as HTMLElement).closest<HTMLElement>('.toggle-summary');
    const toggleBox = (toggleArrow || toggleSummary)?.closest<HTMLElement>('.toggle-box');
    if (toggleBox && el && (toggleArrow || (toggleSummary && event.clientX - toggleSummary.getBoundingClientRect().left <= 28 * (useStore.getState().zoom || 1)))) {
      event.preventDefault();
      const collapsed = toggleBox.getAttribute('data-collapsed') === 'true';
      toggleBox.setAttribute('data-collapsed', collapsed ? 'false' : 'true');
      lastWritten.current = serialize(el);
      updateBlock(block.id, { html: lastWritten.current });
      return;
    }

    const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
    if (!anchor) return;

    // Do not jump when the user just finished dragging a text selection across this link.
    if (isLinkClickSuppressedBySelection(anchor)) return;

    const internal = resolveInternalLinkTarget(anchor);
    const href = internal ? null : externalHref(anchor);
    if (!internal && !href) return;

    event.preventDefault();

    // Mobile editable mode: open a compact floating bubble (Open / Copy / Edit / Unlink).
    if (mobile && !isReadOnly) {
      const rect = anchor.getBoundingClientRect();
      const bubbleWidth = internal ? 196 : 268;
      const bubbleHeight = 86;
      const x = Math.max(12, Math.min(rect.left, window.innerWidth - bubbleWidth - 12));
      const preferBelow = rect.bottom + 8 + bubbleHeight <= window.innerHeight - 16;
      const y = preferBelow
        ? Math.max(12, rect.bottom + 8)
        : Math.max(12, rect.top - bubbleHeight - 8);
      setSelectionMenu(null);
      setEditLinkDialog(null);
      setLinkMenu({
        anchor,
        x,
        y,
        href: href ?? anchor.getAttribute('href') ?? '',
        text: anchor.textContent ?? '',
        isInternal: Boolean(internal),
      });
      return;
    }

    if (internal) {
      openInternalAnchor(anchor);
      return;
    }
    if (href) {
      const dangerousExec = isLocalFileUrl(href) && isDangerousLocalExecutable(href);
      void openExternalUrl(href).then((ok) => {
        if (!ok) {
          const msg = isLocalFileUrl(href)
            ? (isTauriRuntime() ? '无法打开本地路径，请确认该文件或文件夹存在' : '该链接指向电脑本地路径，请在 PC 端打开')
            : '无法打开外部链接，请检查系统默认浏览器设置';
          useStore.getState().notify(msg);
        } else if (dangerousExec && isTauriRuntime()) {
          useStore.getState().notify('出于安全保护，可执行文件已在资源管理器中定位，请手动确认后运行');
        }
      });
    }
  };

  const openInternalAnchor = (anchor: HTMLAnchorElement) => {
    const store = useStore.getState();
    const target = resolveInternalLinkTarget(anchor);
    if (!target) return;
    if (store.pages.some((p) => p.id === target.pageId)) {
      store.selectPage(target.pageId);
      scrollToInternalAnchor(target.anchorId, target.blockId);
    } else {
      store.notify('链接目标页面已被删除');
    }
  };

  const unwrapAnchor = (anchor: HTMLAnchorElement) => {
    const host = ref.current;
    if (!host || !anchor.isConnected) return;
    useStore.getState().pushSnapshot('format');
    const frag = document.createDocumentFragment();
    let lastMoved: ChildNode | null = null;
    while (anchor.firstChild) {
      lastMoved = anchor.firstChild;
      frag.appendChild(lastMoved);
    }
    anchor.replaceWith(frag);
    if (lastMoved) {
      const sel = window.getSelection();
      const range = document.createRange();
      range.setStartAfter(lastMoved);
      range.collapse(true);
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    lastWritten.current = serialize(host);
    updateBlock(block.id, { html: lastWritten.current }, { history: false });
  };

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (isReadOnly) return;
    const target = event.target as HTMLElement;
    if (mobile) {
      // Leave long-press selection and its copy/paste actions to Android.
      if (target.closest(MOBILE_INLINE_TARGET) && !target.closest('a')) activateMobileInline(target);
      return;
    }
    if (target.closest('.inline-attachment[data-asset-id]')) {
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>('a');
    if (anchor) {
      event.preventDefault();
      const x = Math.max(8, Math.min(event.clientX, window.innerWidth - 188));
      const y = Math.max(8, Math.min(event.clientY, window.innerHeight - 168));
      setSelectionMenu(null);
      setEditLinkDialog(null);
      const internal = resolveInternalLinkTarget(anchor);
      setLinkMenu({
        anchor,
        x,
        y,
        href: internal ? buildInternalLinkHref(internal.pageId, internal.blockId, internal.anchorId) : (externalHref(anchor) ?? anchor.getAttribute('href') ?? ''),
        text: anchor.textContent ?? '',
        isInternal: Boolean(internal),
      });
      return;
    }
    const imgTarget = target.closest('img');
    if (imgTarget && ref.current?.contains(imgTarget)) {
      event.preventDefault();
      event.stopPropagation();
      setLinkMenu(null);
      setSelectionMenu(null);
      setCaretMenu(null);
      setTableToolbarOpen(false);
      measureImage(imgTarget);
      setInlineImageMenu({ img: imgTarget, x: event.clientX, y: event.clientY });
      return;
    }
    const selection = window.getSelection();
    const cellTarget = target.closest<HTMLTableCellElement>('td, th');
    const cellTable = cellTarget?.closest<HTMLTableElement>('table.inline-table');
    if (cellTarget && cellTable && ref.current?.contains(cellTable)) {
      event.preventDefault();
      event.stopPropagation();
      setLinkMenu(null);
      setInlineImageMenu(null);
      setEditLinkDialog(null);
      const grid = tableGrid(cellTable);
      const pos = cellPosition(grid, cellTarget);
      if (!pos) return;
      const current = tableSelRef.current?.table === cellTable ? tableSelRef.current : null;
      const currentRect = current ? selectionRect(grid, current.anchor, current.focus) : null;
      const inside = Boolean(current && currentRect
        && pos.row >= currentRect.top && pos.row <= currentRect.bottom
        && pos.col >= currentRect.left && pos.col <= currentRect.right);

      const hasIntraCellSelection = Boolean(
        selection
        && !selection.isCollapsed
        && selection.toString().trim().length > 0
        && cellTarget.contains(selection.anchorNode)
        && cellTarget.contains(selection.focusNode),
      );
      if (hasIntraCellSelection && selection) {
        const saved = selection.getRangeAt(0).cloneRange();
        contextRange.current = saved;
        tableContextRange.current = saved.cloneRange();
        selectTable({ table: cellTable, anchor: pos, focus: pos });
        setTableToolbarOpen(false);
        setCaretMenu(null);
        const selRect = saved.getBoundingClientRect();
        const menuY = selRect.top < 54
          ? Math.max(event.clientY, Math.round(selRect.bottom + 52))
          : Math.max(event.clientY, Math.round(selRect.top + 4));
        setSelectionMenu({ x: event.clientX, y: menuY, inTableCell: true });
        return;
      }

      const multiCount = inside && current && currentRect ? cellsInRect(grid, currentRect).length : 1;
      if (multiCount <= 1) {
        let range: Range | null = null;
        const caretDoc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
        if (typeof caretDoc.caretRangeFromPoint === 'function') {
          const pointed = caretDoc.caretRangeFromPoint(event.clientX, event.clientY);
          if (pointed && cellTarget.contains(pointed.startContainer)) range = pointed;
        }
        if (!range) {
          range = document.createRange();
          range.selectNodeContents(cellTarget);
          range.collapse(false);
        }
        selection?.removeAllRanges();
        selection?.addRange(range);
        contextRange.current = range.cloneRange();
        tableContextRange.current = range.cloneRange();
        selectTable({ table: cellTable, anchor: pos, focus: pos });
      } else if (current) {
        contextRange.current = null;
        tableContextRange.current = null;
        selectTable(current);
      }

      closeTableMenus();
      setToolbarPosition(null);
      setTableToolbarOpen(true);
      anchorToolbar(event.clientX, event.clientY);
      setSelectionMenu(null);
      setCaretMenu({
        x: event.clientX,
        y: event.clientY + 4,
        inTableCell: true,
        multiCellCount: multiCount,
        canSplitCell: Boolean(cellTarget.rowSpan > 1 || cellTarget.colSpan > 1),
      });
      return;
    }
    const inCodeBlock = Boolean(target.closest('pre.code-block'));
    const hasSelection = Boolean(
      selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)
      && event.currentTarget.contains(selection.focusNode),
    );
    event.preventDefault();
    event.stopPropagation();
    setLinkMenu(null);
    setInlineImageMenu(null);
    if (hasSelection && selection) {
      setCaretMenu(null);
      const saved = selection.getRangeAt(0).cloneRange();
      contextRange.current = saved;
      const selRect = saved.getBoundingClientRect();
      const menuY = !inCodeBlock && selRect.top < 54
        ? Math.max(event.clientY, Math.round(selRect.bottom + 52))
        : event.clientY;
      setSelectionMenu({ x: event.clientX, y: menuY, inCodeBlock });
      return;
    }
    const caretDoc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
    if (typeof caretDoc.caretRangeFromPoint === 'function') {
      const pointed = caretDoc.caretRangeFromPoint(event.clientX, event.clientY);
      if (pointed && event.currentTarget.contains(pointed.startContainer)) {
        event.currentTarget.focus({ preventScroll: true });
        selection?.removeAllRanges();
        selection?.addRange(pointed);
        contextRange.current = pointed.cloneRange();
      }
    } else if (selection?.rangeCount && event.currentTarget.contains(selection.getRangeAt(0).startContainer)) {
      contextRange.current = selection.getRangeAt(0).cloneRange();
    }
    setSelectionMenu(null);
    setCaretMenu({ x: event.clientX, y: event.clientY, inCodeBlock });
  };

  const copyParagraphLink = async (overrideRange?: Range) => {
    const range = overrideRange ?? contextRange.current;
    const host = ref.current;
    if (!range || !host || !range.startContainer.isConnected) return;
    const anchorId = safeId('paragraph');
    const selectedLabel = range.toString().replace(/\u200b/g, '').trim() || '段落链接';
    const marker = document.createElement('span');
    marker.id = anchorId;
    marker.dataset.paragraphAnchor = 'true';
    const startBlock = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest('p, div, h1, h2, h3, h4, h5, h6, blockquote, li, td, th');
    const endBlock = (range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement)?.closest('p, div, h1, h2, h3, h4, h5, h6, blockquote, li, td, th');
    if (startBlock && startBlock === endBlock) {
      marker.append(range.extractContents());
      range.insertNode(marker);
    } else {
      marker.textContent = '\u200b';
      const collapsed = range.cloneRange();
      collapsed.collapse(true);
      collapsed.insertNode(marker);
    }
    const hashHref = buildInternalLinkHref(block.pageId, block.id, anchorId);
    const url = `${window.location.origin}${window.location.pathname}${hashHref}`;
    const link = document.createElement('a');
    link.className = 'internal-link';
    link.dataset.pageId = block.pageId;
    link.dataset.blockId = block.id;
    link.dataset.anchorId = anchorId;
    link.setAttribute('href', hashHref);
    link.textContent = selectedLabel;
    lastWritten.current = serialize(host);
    updateBlock(block.id, { html: lastWritten.current });
    contextRange.current = null;
    setSelectionMenu(null);
    try {
      if (navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([link.outerHTML], { type: 'text/html' }),
          'text/plain': new Blob([url], { type: 'text/plain' }),
        })]);
      } else {
        await navigator.clipboard.writeText(url);
      }
      useStore.getState().notify('段落链接已复制');
    } catch {
      useStore.getState().notify('复制失败，请检查浏览器剪贴板权限');
    }
  };

  /**
   * A box the user clicked on but never typed into disappears when the caret
   * leaves — OneNote's rule, and the reason clicking blank page is safe.
   */
  const handleBlur = () => {
    const el = ref.current;
    syncActiveFormulaCell(null);
    if (pastingCountRef.current > 0) return;
    if (el && !isReadOnly && tryAutoLinkBeforeCaret(el, { restoreSelection: false })) {
      commitContent(el);
    }
    if (!el || !isVisuallyEmpty(el.innerHTML)) return;
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    blurTimerRef.current = window.setTimeout(() => {
      blurTimerRef.current = null;
      if (pastingCountRef.current > 0) return;
      const state = useStore.getState();
      if (state.demoMode || state.trashOpen || state.currentPageId !== block.pageId) return;
      const pageBlocks = state.blocks.filter((b) => b.pageId === block.pageId);
      if (mobile && pageBlocks.length <= 1) return;
      const current = pageBlocks.find((b) => b.id === block.id);
      if (!current || !isVisuallyEmpty(current.html)) return;
      const active = document.activeElement as HTMLElement | null;
      if (el.dataset.equationEditing === 'true') return;
      if (active && active.closest(`[data-block-id="${block.id}"]`)) return;
      state.discardBlock(block.id);
    }, 220);
  };

  /**
   * Insert a picture into this box at the caret. Shared by paste and by
   * dropping a file onto the text, so both behave the same way.
   */
  const insertInlineImage = (file: File, options?: { appendToBlock?: boolean; range?: Range | null }): Promise<boolean> => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    const run = async (): Promise<boolean> => {
      const el = ref.current;
      if (!el || !el.isConnected) return false;
      const appendToBlock = Boolean(options?.appendToBlock);
      const explicitRange = options?.range && options.range.startContainer.isConnected && el.contains(options.range.startContainer)
        ? options.range.cloneRange()
        : null;
      const initialSelection = window.getSelection();
      const initialAnchor = initialSelection?.anchorNode ?? null;
      const liveRange = initialAnchor && el.contains(initialAnchor) && initialSelection?.rangeCount
        ? initialSelection.getRangeAt(0).cloneRange()
        : null;
      const initialRange = explicitRange ?? liveRange;
      const hadCaret = Boolean(initialRange);
      pastingCountRef.current += 1;
      try {
        const asset = await createAsset(file, file.name);
        const url = await acquireAssetPreviewUrl(asset.id, 'canvas');
        const discardAsset = async () => {
          if (url) releaseAssetPreviewUrl(asset.id, 'canvas');
          try { await deleteAsset(asset.id); } catch { /* CAS/reference guard may reject cleanup; never hide the insertion outcome. */ }
        };
        if (!url || !el.isConnected || !ref.current) {
          await discardAsset();
          return false;
        }
        pinnedAssetsRef.current.add(asset.id);

        // Only abort if the user actively focused a different editable block during the async write.
        const active = document.activeElement;
        const focusedAnotherEditable = active instanceof HTMLElement
          && active.isContentEditable
          && !el.contains(active);
        if (hadCaret && !appendToBlock && focusedAnotherEditable) {
          await discardAsset();
          return false;
        }

        const maxWidth = Math.max(160, el.clientWidth - 8);
        const width = Math.round(Math.min(asset.naturalWidth || maxWidth, maxWidth));

        const makeImg = () => {
          const img = document.createElement('img');
          img.dataset.assetId = asset.id;
          img.src = url;
          img.width = width;
          img.style.width = `${width}px`;
          img.style.height = 'auto';
          img.alt = '';
          return img;
        };

        const placeCaretAfter = (node: Node | null) => {
          if (!node || !node.isConnected) return;
          const sel = window.getSelection();
          if (!sel) return;
          const after = document.createRange();
          after.setStartAfter(node);
          after.collapse(true);
          sel.removeAllRanges();
          sel.addRange(after);
        };

        if (appendToBlock) {
          const img = makeImg();
          const selection = window.getSelection();
          if (hadCaret && initialRange?.startContainer.isConnected && el.contains(initialRange.startContainer)) {
            if (document.activeElement !== el) el.focus({ preventScroll: true });
            selection?.removeAllRanges();
            selection?.addRange(initialRange);
            const beforeCount = el.querySelectorAll('img').length;
            const inserted = document.execCommand('insertHTML', false, img.outerHTML);
            if (!inserted || el.querySelectorAll('img').length <= beforeCount) {
              const p = document.createElement('p');
              p.appendChild(img);
              el.appendChild(p);
            }
          } else {
            // If the block only contains an empty placeholder paragraph, reuse it cleanly.
            const last = el.lastElementChild;
            if (el.children.length === 1 && last && isVisuallyEmpty(last.innerHTML)) {
              last.innerHTML = '';
              last.appendChild(img);
            } else {
              const p = document.createElement('p');
              p.appendChild(img);
              el.appendChild(p);
            }
            const trailing = document.createElement('p');
            trailing.innerHTML = '<br>';
            el.appendChild(trailing);
          }

          lastWritten.current = serialize(el);
          updateBlock(block.id, { html: lastWritten.current });
          window.requestAnimationFrame(() => {
            if (!img.isConnected) return;
            measureImage(img);
            activateMobileInline(img);
            img.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          });
          return true;
        }

        // Restore the captured caret when still connected; otherwise fall back to the end of this box
        // so rapid consecutive pastes never silently discard the image and leave an empty box.
        const selection = window.getSelection();
        if (hadCaret && initialRange?.startContainer.isConnected && el.contains(initialRange.startContainer)) {
          if (document.activeElement !== el) el.focus({ preventScroll: true });
          selection?.removeAllRanges();
          selection?.addRange(initialRange);
        } else {
          const anchor = selection?.anchorNode ?? null;
          const inside = anchor ? el.contains(anchor) : false;
          if (!inside || document.activeElement !== el) {
            el.focus({ preventScroll: true });
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            selection?.removeAllRanges();
            selection?.addRange(range);
          }
        }

        const html = `<img data-asset-id="${asset.id}" src="${url}" width="${width}" style="width:${width}px;height:auto" alt="">`;
        const beforeCount = el.querySelectorAll('img').length;
        const inserted = document.execCommand('insertHTML', false, html);
        const imgsAfter = el.querySelectorAll<HTMLImageElement>('img');
        let insertedImg: HTMLImageElement | null = imgsAfter.length > beforeCount ? imgsAfter[imgsAfter.length - 1] : null;
        if (!inserted || !insertedImg) {
          const img = makeImg();
          const liveSel = window.getSelection();
          const liveRange = liveSel && liveSel.rangeCount > 0 && el.contains(liveSel.getRangeAt(0).startContainer)
            ? liveSel.getRangeAt(0)
            : null;
          if (liveRange && !isVisuallyEmpty(el.innerHTML)) {
            liveRange.deleteContents();
            liveRange.insertNode(img);
          } else {
            const last = el.lastElementChild;
            if (el.children.length === 1 && last && isVisuallyEmpty(last.innerHTML)) {
              last.innerHTML = '';
              last.appendChild(img);
            } else {
              const p = document.createElement('p');
              p.appendChild(img);
              el.appendChild(p);
            }
          }
          insertedImg = img;
        }
        placeCaretAfter(insertedImg);

        lastWritten.current = serialize(el);
        updateBlock(block.id, { html: lastWritten.current });
        return true;
      } catch (error) {
        useStore.getState().notify((error as Error).message);
        return false;
      } finally {
        pastingCountRef.current = Math.max(0, pastingCountRef.current - 1);
      }
    };

    const next = imageInsertQueueRef.current.then(run, run);
    imageInsertQueueRef.current = next.then(() => undefined, () => undefined);
    return next;
  };

  /* A picture file dropped onto this text box lands inside it, and external paste helpers can request hydration. */
  useEffect(() => {
    const onInlineImage = (event: Event) => {
      const detail = (event as CustomEvent<{ element: HTMLElement; file: File; appendToBlock?: boolean; range?: Range | null }>).detail;
      if (!detail || detail.element !== ref.current) return;
      void insertInlineImage(detail.file, { appendToBlock: detail.appendToBlock, range: detail.range });
    };
    const onHydrate = (event: Event) => {
      const host = ref.current;
      if (!host || (event.target !== host && !host.contains(event.target as Node | null))) return;
      hydrateImages(host);
      commitContent(host);
    };
    window.addEventListener('mynote:inline-image', onInlineImage);
    const host = ref.current;
    host?.addEventListener('mynote:hydrate-images', onHydrate);
    return () => {
      window.removeEventListener('mynote:inline-image', onInlineImage);
      host?.removeEventListener('mynote:hydrate-images', onHydrate);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * An image pasted into the text goes in at the caret, inside this box —
   * not as a separate picture block. Only an image dropped on empty canvas
   * becomes its own block.
   */
  /**
   * Pasted HTML can carry remote <img src="https://…">. Copying such a page
   * later would break, so pull the bytes in and attach an asset id.
   */
  const absorbRemoteImages = async (el: HTMLElement) => {
    const candidates = Array.from(
      el.querySelectorAll<HTMLImageElement>('img[src^="http"]:not([data-asset-id]), img[src^="data:image/"]:not([data-asset-id])'),
    );
    if (candidates.length === 0) return;
    let changed = false;
    const markMissing = (img: HTMLImageElement) => {
      // Do not keep a hot-linked picture: it breaks offline and pings a third
      // party on every render. Keep the address for reference, show a marker.
      img.dataset.remoteSrc = img.src;
      img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      img.classList.add('remote-image-missing');
      img.alt = '远程图片未能下载';
      img.title = `远程图片未能下载：${img.dataset.remoteSrc}`;
      changed = true;
    };
    for (const img of candidates) {
      try {
        const isRemote = img.src.startsWith('http');
        const blob = await fetchImageBlobForPaste(img.src);
        if (!blob || !blob.type.startsWith('image/')) { if (isRemote) markMissing(img); continue; }
        const asset = await createAsset(blob, 'pasted-image');
        img.dataset.assetId = asset.id;
        const url = await acquireAssetPreviewUrl(asset.id, 'canvas');
        if (url) {
          pinnedAssetsRef.current.add(asset.id);
          img.src = url;
        }
        changed = true;
      } catch {
        // Cross-origin without CORS: keep a placeholder instead of a hot link.
        if (img.src.startsWith('http')) markMissing(img);
      }
    }
    if (changed && el.isConnected && useStore.getState().currentPageId === block.pageId) {
      lastWritten.current = serialize(el);
      updateBlock(block.id, { html: lastWritten.current }, { history: false });
    }
  };

  const handlePaste = async (event: React.ClipboardEvent<HTMLDivElement>) => {
    // React portals bubble events through the component tree; only handle
    // paste events whose DOM target actually belongs to this editable box.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    const selection = window.getSelection();
    const anchorNode = selection?.anchorNode ?? null;
    const anchorEl = anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement ?? null;
    const codePre = anchorEl?.closest<HTMLPreElement>('pre.code-block');
    if (codePre && ref.current?.contains(codePre)) {
      event.preventDefault();
      const plain = event.clipboardData?.getData('text/plain') ?? '';
      if (plain && insertPlainTextInCodeBlock(codePre, plain)) {
        commitContent(ref.current);
      }
      return;
    }
    const rawHtml = event.clipboardData?.getData('text/html') ?? '';
    const plainText = event.clipboardData?.getData('text/plain') ?? '';
    const image = imageBlobFromClipboard(event.clipboardData);
    const rich = clipboardHasRichContent(event.clipboardData);
    const sanitizedRichEmpty = Boolean(image) && !plainText.trim() && isVisuallyEmpty(sanitizePastedHtml(stripClipboardHtmlHeader(rawHtml)));
    // Fill every selected inline table cell when pasting single-value plain text over a multi-cell selection.
    if (!mobile && ref.current && tableSelRef.current?.table.isConnected && ref.current.contains(tableSelRef.current.table)
      && (!image || sanitizedRichEmpty) && plainText) {
      const selTable = tableSelRef.current.table;
      const selGrid = tableGrid(selTable);
      const selRect = selectionRect(selGrid, tableSelRef.current.anchor, tableSelRef.current.focus);
      const picked = cellsInRect(selGrid, selRect);
      const matrix = parseClipboardMatrix(rawHtml, plainText);
      if (picked.length > 1 && !isMultiCellMatrix(matrix)) {
        event.preventDefault();
        const cellHtml = matrixCellHtml(matrix?.rows[0]?.[0] ?? plainText);
        picked.forEach((cell) => {
          cell.removeAttribute('data-formula');
          cell.removeAttribute('data-formula-value');
          cell.removeAttribute('data-formula-active');
          cell.removeAttribute('data-formula-editing');
          cell.innerHTML = cellHtml;
        });
        recalculateInlineTable(selTable, null);
        commitContent(ref.current, true);
        useStore.getState().notify(`已粘贴到 ${picked.length} 个单元格`);
        return;
      }
    }
    if (!image || (rich && !sanitizedRichEmpty)) {
      const hadLocalImg = hasUnreadableLocalImages(rawHtml);
      const finishPaste = (message?: string) => {
        if (ref.current) {
          hydrateImages(ref.current);
          commitContent(ref.current);
        }
        if (message) useStore.getState().notify(message);
        // The inserted markup may reference remote or data-URI pictures that need Asset IDs.
        window.setTimeout(() => {
          if (ref.current) {
            hydrateImages(ref.current);
            void absorbRemoteImages(ref.current);
          }
        }, 30);
      };
      const sourceUrl = extractSourceUrlFromHtml(rawHtml, window.location.origin);
      const needsAsyncDesktopPaste = Boolean(isTauriRuntime() && rawHtml && (!sourceUrl || hadLocalImg));
      if (needsAsyncDesktopPaste) {
        // WebView paste events drop Windows CF_HTML SourceURL headers and block
        // `file:///` image reads; resolve both on the desktop host before inserting.
        event.preventDefault();
        const host = ref.current;
        const savedRange = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
        pastingCountRef.current += 1;
        try {
          const [nativeUrl, localResolved] = await Promise.all([
            sourceUrl ? Promise.resolve(null) : readNativeClipboardSourceUrl(),
            hadLocalImg ? resolveLocalImagesInPastedHtml(rawHtml) : Promise.resolve({ html: rawHtml, resolvedCount: 0, unresolvedCount: 0 }),
          ]);
          if (!host || !host.isConnected) return;
          host.focus({ preventScroll: true });
          const liveSelection = window.getSelection();
          if (savedRange && host.contains(savedRange.startContainer) && host.contains(savedRange.endContainer)) {
            liveSelection?.removeAllRanges();
            liveSelection?.addRange(savedRange);
          }
          const resolvedSource = sourceUrl ?? normalizePastedSourceUrl(nativeUrl, window.location.origin);
          const preparedHtml = localResolved.html;
          const beforeImgCount = host.querySelectorAll('img').length;
          const pastedHasTable = /<table\b/i.test(preparedHtml);
          insertPastedClipboard({ html: preparedHtml, text: plainText }, { sourceUrl: resolvedSource });
          const insertedAnyImg = host.querySelectorAll('img').length > beforeImgCount;
          let attachedClipboardImage = false;
          // Excel/WPS place a fallback bitmap alongside HTML tables; skip it when a table was pasted.
          if (image && !insertedAnyImg && !pastedHasTable) {
            attachedClipboardImage = await insertInlineImage(image);
          }
          const notice = hadLocalImg && localResolved.unresolvedCount > 0 && !attachedClipboardImage
            ? '已粘贴文字；来源应用中的部分本地图片无法读取，若需图片请单独复制粘贴'
            : undefined;
          finishPaste(notice);
        } finally {
          pastingCountRef.current = Math.max(0, pastingCountRef.current - 1);
        }
        return;
      }
      const host = ref.current;
      // Layer 0: Smart paste for single-line Windows/UNC local paths (e.g. Explorer "Copy as path")
      if (!mobile && !rawHtml && plainText && !image && host) {
        const trimmedPath = plainText.trim();
        const localLink = !/[\r\n]/.test(trimmedPath) ? normalizeLocalPathToFileUrl(trimmedPath) : null;
        if (localLink) {
          const builtLinkHtml = makeExternalLink(trimmedPath, localLink.label);
          if (builtLinkHtml) {
            event.preventDefault();
            let insertedNodes: Node[] = [];
            const liveSel = window.getSelection();
            if (liveSel && liveSel.rangeCount > 0 && host.contains(liveSel.getRangeAt(0).startContainer)) {
              const range = liveSel.getRangeAt(0);
              range.deleteContents();
              const frag = range.createContextualFragment(builtLinkHtml);
              insertedNodes = Array.from(frag.childNodes);
              const lastNode = insertedNodes[insertedNodes.length - 1] ?? null;
              range.insertNode(frag);
              if (lastNode && lastNode.isConnected) {
                const caret = document.createRange();
                caret.setStartAfter(lastNode);
                caret.collapse(true);
                liveSel.removeAllRanges();
                liveSel.addRange(caret);
              }
            } else {
              document.execCommand('insertHTML', false, builtLinkHtml);
            }
            const rawPlain = plainText;
            const msg = '已自动转为本地文件链接';
            setToastAction({
              message: msg,
              label: '恢复纯文本',
              onAction: () => {
                const connected = insertedNodes.filter((n) => n.isConnected && host.contains(n));
                if (host.isConnected && connected.length > 0) {
                  const replaceRange = document.createRange();
                  replaceRange.setStartBefore(connected[0]);
                  replaceRange.setEndAfter(connected[connected.length - 1]);
                  replaceRange.deleteContents();
                  const plainNode = document.createTextNode(rawPlain);
                  replaceRange.insertNode(plainNode);
                  commitContent(host);
                } else {
                  useStore.getState().undo();
                }
                useStore.getState().notify('已恢复为纯文本');
              },
            });
            finishPaste(msg);
            return;
          }
        }
      }

      // Layer 1: Smart paste for plain-text Markdown with one-click revert to plain text.
      if (
        !rawHtml
        && plainText
        && !image
        && host
        && getUiPreferences().autoConvertPastedMarkdown
        && looksLikeMarkdown(plainText)
        && !plainTextTableToHtml(plainText)
      ) {
        event.preventDefault();
        const mdHtml = markdownToHtml(plainText);
        let insertedNodes: Node[] = [];
        const liveSel = window.getSelection();
        if (liveSel && liveSel.rangeCount > 0 && host.contains(liveSel.getRangeAt(0).startContainer)) {
          const range = liveSel.getRangeAt(0);
          range.deleteContents();
          const frag = range.createContextualFragment(mdHtml);
          insertedNodes = Array.from(frag.childNodes);
          const lastNode = insertedNodes[insertedNodes.length - 1] ?? null;
          range.insertNode(frag);
          if (lastNode && lastNode.isConnected) {
            const caret = document.createRange();
            caret.setStartAfter(lastNode);
            caret.collapse(true);
            liveSel.removeAllRanges();
            liveSel.addRange(caret);
          }
        } else {
          document.execCommand('insertHTML', false, mdHtml);
        }
        const rawPlain = plainText;
        const msg = '已自动将 Markdown 转为富文本';
        setToastAction({
          message: msg,
          label: '恢复纯文本',
          onAction: () => {
            const connected = insertedNodes.filter((n) => n.isConnected && host.contains(n));
            if (host.isConnected && connected.length > 0) {
              const replaceRange = document.createRange();
              replaceRange.setStartBefore(connected[0]);
              replaceRange.setEndAfter(connected[connected.length - 1]);
              replaceRange.deleteContents();
              const plainFrag = replaceRange.createContextualFragment(textToHtml(rawPlain).html);
              replaceRange.insertNode(plainFrag);
              commitContent(host);
            } else {
              useStore.getState().undo();
            }
            useStore.getState().notify('已恢复为纯文本');
          },
        });
        finishPaste(msg);
        return;
      }
      const beforeImgCount = host ? host.querySelectorAll('img').length : 0;
      const pastedHasTable = /<table\b/i.test(rawHtml);
      handleSmartPaste(event, { sourceUrl });
      const insertedAnyImg = host ? host.querySelectorAll('img').length > beforeImgCount : false;
      if (image && !insertedAnyImg && !pastedHasTable) {
        const ok = await insertInlineImage(image);
        finishPaste(ok ? undefined : (hadLocalImg ? '已粘贴文字；来源应用中的本地图片路径受浏览器沙箱限制，若需图片请单独复制粘贴' : undefined));
        return;
      }
      const localImageNotice = hadLocalImg
        ? '已粘贴文字；来源应用中的本地图片路径受浏览器沙箱限制，若需图片请单独复制粘贴'
        : undefined;
      finishPaste(localImageNotice);
      return;
    }
    event.preventDefault();
    const ok = await insertInlineImage(image);
    if (ok) useStore.getState().notify('图片已插入文本框');
  };

  /** Typing `[[` opens the internal-link page picker. */
  const detectLinkTrigger = (el: HTMLDivElement) => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
    const node = selection.anchorNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) return;
    if (node.parentElement?.closest('pre, code, .inline-equation, a, .callout-head, .toggle-summary')) return;
    const offset = selection.anchorOffset;
    if (offset < 2) return;
    const text = node.textContent ?? '';
    if (text.slice(offset - 2, offset) !== '[[') return;

    const remove = document.createRange();
    remove.setStart(node, offset - 2);
    remove.setEnd(node, offset);
    remove.deleteContents();

    const caret = document.createRange();
    caret.setStart(node, Math.max(0, offset - 2));
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);

    lastWritten.current = el.innerHTML;
    useStore.getState().updateBlock(block.id, { html: el.innerHTML });
    const caretRect = caret.getBoundingClientRect();
    const fallbackRect = (node.parentElement ?? el).getBoundingClientRect();
    const x = caretRect.width > 0 || caretRect.height > 0 ? caretRect.left : fallbackRect.left;
    const y = caretRect.width > 0 || caretRect.height > 0 ? caretRect.bottom : fallbackRect.top + 24;
    useStore.getState().openLinkPicker(true, { x, y });
  };

  /** Typing `/` at line start or after whitespace opens a lightweight quick-insert menu. */
  const detectSlashTrigger = (el: HTMLDivElement) => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
      setSlashMenu(null);
      return;
    }
    let node = sel.anchorNode;
    let offset = sel.anchorOffset;
    if (node && node.nodeType === Node.ELEMENT_NODE && offset > 0) {
      const child = node.childNodes[offset - 1];
      if (child && child.nodeType === Node.TEXT_NODE) {
        node = child;
        offset = child.textContent?.length ?? 0;
      }
    }
    if (!node || node.nodeType !== Node.TEXT_NODE || !el.contains(node)) {
      setSlashMenu(null);
      return;
    }
    const parentEl = node.parentElement;
    if (parentEl?.closest('pre, code, .inline-equation, a, .callout-head, .toggle-summary')) {
      setSlashMenu(null);
      return;
    }
    const before = (node.textContent ?? '').slice(0, offset);
    // Avoid URLs like https://...
    const match = /(?:^|[\s\u00a0])(\/([^\s/]{0,16}))$/.exec(before);
    if (!match || before.includes('://')) {
      setSlashMenu(null);
      return;
    }
    const slashToken = match[1];
    const query = match[2];
    const start = offset - slashToken.length;
    const r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, offset);
    const rect = r.getBoundingClientRect();
    const fallback = (parentEl ?? el).getBoundingClientRect();
    const rawX = rect.width > 0 || rect.height > 0 ? rect.left : fallback.left;
    const rawY = rect.width > 0 || rect.height > 0 ? rect.bottom + 4 : fallback.top + 24;
    const x = Math.max(8, Math.min(rawX, window.innerWidth - 244));
    const y = Math.max(8, Math.min(rawY, window.innerHeight - 280));
    setSlashMenu({ query, x, y, index: 0, node: node as Text, start, end: offset });
  };

  const executeSlashCommand = (cmdId: string) => {
    const host = ref.current;
    const cur = slashMenu;
    if (!host || !cur || !cur.node.isConnected) {
      setSlashMenu(null);
      return;
    }
    const sel = window.getSelection();
    const len = cur.node.textContent?.length ?? 0;
    const start = Math.min(cur.start, len);
    const end = Math.min(cur.end, len);
    const del = document.createRange();
    del.setStart(cur.node, start);
    del.setEnd(cur.node, end);
    del.deleteContents();
    const caret = document.createRange();
    caret.setStart(cur.node, start);
    caret.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(caret);
    setSlashMenu(null);

    const openPicker = () => {
      const r = caret.getBoundingClientRect();
      useStore.getState().openLinkPicker(true, { x: r.left, y: r.bottom });
    };
    useStore.getState().pushSnapshot('structure');
    applySlashCommand(cmdId, host, openPicker, { mobile });
  };

  /** Position the resize frame over the picture, in canvas units. */
  const measureImage = (img: HTMLImageElement) => {
    const host = ref.current;
    if (!host) return;
    const scale = mobile ? 1 : useStore.getState().zoom || 1;
    const hostRect = host.getBoundingClientRect();
    const rect = img.getBoundingClientRect();
    setImageSel({
      el: img,
      x: (rect.left - hostRect.left) / scale,
      y: (rect.top - hostRect.top) / scale,
      w: rect.width / scale,
      h: rect.height / scale,
    });
  };

  /** Drag a corner of an inline picture: width drives height, ratio locked. */
  const startImageResize = (corner: 'se' | 'ne' | 'sw' | 'nw', event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!imageSel) return;
    const img = imageSel.el;

    const startX = event.clientX;
    const startWidth = img.getBoundingClientRect().width / (mobile ? 1 : useStore.getState().zoom || 1);
    const hostWidth = ref.current?.clientWidth ?? 600;

    const onMove = (moveEvent: PointerEvent) => {
      const scale = mobile ? 1 : useStore.getState().zoom || 1;
      const dx = (moveEvent.clientX - startX) / scale;
      const horizontal = corner === 'se' || corner === 'ne' ? dx : -dx;
      const nextWidth = Math.max(32, Math.min(hostWidth, startWidth + horizontal));
      img.style.width = `${Math.round(nextWidth)}px`;
      img.style.height = 'auto';
      measureImage(img);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      const host = ref.current;
      if (host) {
        lastWritten.current = serialize(host);
        updateBlock(block.id, { html: lastWritten.current });
      }
    };

    const el = event.currentTarget as HTMLElement & { setPointerCapture?: (id: number) => void };
    el.setPointerCapture?.(event.pointerId);
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  useEffect(() => {
    if (!imageSel || isReadOnly) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const blockedSelector = 'input, textarea, select, [role="dialog"], .dialog-backdrop, .context-menu, .popover, .find-bar, .search-panel';
      if (target?.closest(blockedSelector) || active?.closest(blockedSelector)) return;

      const host = ref.current;
      const img = imageSel.el;
      if (!host || !host.contains(img)) {
        setImageSel(null);
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      useStore.getState().pushSnapshot('structure');
      const parent = img.parentElement;
      const nextSibling = img.nextSibling;
      const prevSibling = img.previousSibling;
      img.remove();
      setImageSel(null);

      if (parent && parent !== host && host.contains(parent) && parent.childNodes.length === 0) {
        parent.appendChild(document.createElement('br'));
      }
      if (isVisuallyEmpty(host.innerHTML)) {
        host.innerHTML = '<p><br></p>';
      }

      lastWritten.current = serialize(host);
      updateBlock(block.id, { html: lastWritten.current }, { history: false });

      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        if (nextSibling && host.contains(nextSibling)) {
          range.setStartBefore(nextSibling);
        } else if (prevSibling && host.contains(prevSibling)) {
          range.setStartAfter(prevSibling);
        } else if (parent && host.contains(parent)) {
          range.selectNodeContents(parent);
          range.collapse(false);
        } else {
          range.selectNodeContents(host);
          range.collapse(false);
        }
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [imageSel, isReadOnly, block.id, updateBlock]);

  useEffect(() => {
    if (!imageSel) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest('.inline-image-frame, .mobile-inline-anchor, .mobile-inline-menu, .popover-scrim')) return;
      if (target.closest('.ribbon')) return;
      if (target.closest('img') === imageSel.el) return;
      setImageSel(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [imageSel]);

  useEffect(() => {
    if (!imageSel) return;
    const alignImage = (event: Event) => {
      const align = (event as CustomEvent<{ align: 'left' | 'center' | 'right' }>).detail.align;
      const host = ref.current;
      const img = imageSel.el;
      if (!host || !host.contains(img)) return;
      event.preventDefault();
      img.style.display = 'block';
      img.style.marginLeft = align === 'left' ? '0' : 'auto';
      img.style.marginRight = align === 'right' ? '0' : 'auto';
      lastWritten.current = serialize(host);
      updateBlock(block.id, { html: lastWritten.current });
      measureImage(img);
    };
    window.addEventListener('mynote:align-inline-image', alignImage);
    return () => window.removeEventListener('mynote:align-inline-image', alignImage);
  }, [imageSel, block.id, updateBlock]);

  const selectedGrid = tableSel?.table.isConnected ? tableGrid(tableSel.table) : null;
  const selectedRect = tableSel && selectedGrid ? selectionRect(selectedGrid, tableSel.anchor, tableSel.focus) : null;
  const selectedCells = selectedGrid && selectedRect ? cellsInRect(selectedGrid, selectedRect) : [];
  const cellFill = selectedCells[0]?.style.backgroundColor || 'transparent';
  const fillColor = selectedCells.every((cell) => (cell.style.backgroundColor || 'transparent') === cellFill) ? cellFill : undefined;
  const selectedColumnCount = tableColumnCount(selectedGrid);
  const isWholeTableSelected = Boolean(
    selectedGrid && selectedRect
    && selectedGrid.length > 0 && selectedColumnCount > 0
    && (selectedRect.bottom - selectedRect.top + 1) >= selectedGrid.length
    && (selectedRect.right - selectedRect.left + 1) >= selectedColumnCount,
  );
  const selectedNumericStats = (() => {
    if (selectedCells.length < 2) return null;
    const nums: number[] = [];
    for (const c of selectedCells) {
      const n = parseInlineNumeric(c.textContent ?? '');
      if (n !== null) nums.push(n);
    }
    if (nums.length < 2) return null;
    const sum = nums.reduce((a, b) => a + b, 0);
    const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, ''));
    return `和 ${fmt(sum)} · 均 ${fmt(sum / nums.length)}`;
  })();
  const cellAlignment = (property: 'textAlign' | 'verticalAlign', value: string, defaultValue: string) =>
    selectedCells.length > 0 && selectedCells.every((cell) => (cell.style[property] || defaultValue) === value);
  const currentTableFormat = readTableSelectionFormat(tableSel);
  useEffect(() => {
    if (!tableSel) return;
    window.dispatchEvent(new CustomEvent('mynote:table-format-state', { detail: currentTableFormat }));
    const targetId = tableSel.table.dataset.inlineTableId;
    if (targetId) window.dispatchEvent(new CustomEvent<TableFillState>('mynote:table-fill-state', { detail: { targetId, color: fillColor } }));
  }, [tableSel, block.html]);
  const sendTableAction = (action: string) => {
    if (!tableSel?.table.dataset.inlineTableId) return;
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action, inlineTableId: tableSel.table.dataset.inlineTableId } }));
  };

  /** Copy the whole inline table, not just the cell(s) currently selected. */
  const copyWholeTable = () => {
    const table = tableSel?.table;
    if (!table) return;
    const clone = table.cloneNode(true) as HTMLTableElement;
    clone.removeAttribute('data-inline-table-id');
    clone.removeAttribute('data-width');
    clone.removeAttribute('data-resize-title');
    clone.querySelectorAll('[data-table-picked]').forEach((cell) => cell.removeAttribute('data-table-picked'));
    clone.querySelectorAll('.inline-table-resize-handle').forEach((handle) => handle.remove());
    clone.querySelectorAll<HTMLImageElement>('img[data-asset-id]').forEach((img) => img.removeAttribute('src'));
    const html = clone.outerHTML;
    useStore.getState().copyTable(html, tableToTsv(table));
  };

  const syncCodeVisuals = () => {
    const wrap = wrapRef.current;
    const host = ref.current;
    if (!wrap || !host) return;
    syncCodeHighlightsInHost(host);
    const pres = Array.from(host.querySelectorAll<HTMLPreElement>('pre.code-block'));
    if (!pres.length) {
      setCodeOverlays((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const scale = mobile ? 1 : useStore.getState().zoom || 1;
    const wrapRect = wrap.getBoundingClientRect();
    const next = pres.map((pre) => {
      const r = pre.getBoundingClientRect();
      const lang = pre.getAttribute('data-lang') || 'plaintext';
      const lineNumbers = pre.getAttribute('data-line-numbers') === 'true';
      const lineHeights = lineNumbers ? measureCodeLineHeights(pre, extractCodeBlockText(pre)) : [];
      return {
        el: pre,
        lang,
        lineNumbers,
        top: (r.top - wrapRect.top) / scale,
        left: (r.left - wrapRect.left) / scale,
        width: r.width / scale,
        height: r.height / scale,
        lineHeights,
      };
    });
    setCodeOverlays((prev) => {
      if (prev.length !== next.length) return next;
      for (let i = 0; i < prev.length; i++) {
        const a = prev[i];
        const b = next[i];
        if (
          a.el !== b.el
          || a.lang !== b.lang
          || a.lineNumbers !== b.lineNumbers
          || Math.abs(a.top - b.top) >= 0.5
          || Math.abs(a.left - b.left) >= 0.5
          || Math.abs(a.width - b.width) >= 0.5
          || Math.abs(a.height - b.height) >= 0.5
          || a.lineHeights.length !== b.lineHeights.length
          || a.lineHeights.some((h, j) => Math.abs(h - b.lineHeights[j]) >= 0.5)
        ) {
          return next;
        }
      }
      return prev;
    });
  };

  const syncStructuralChromes = (targetEl?: Element | null) => {
    const wrap = wrapRef.current;
    const host = ref.current;
    if (!wrap || !host) return;
    const sel = window.getSelection();
    const caretNode = sel?.rangeCount && host.contains(sel.anchorNode) ? sel.anchorNode : null;
    const caretEl = caretNode ? (caretNode instanceof Element ? caretNode : caretNode.parentElement) : null;
    const pre = (targetEl?.closest<HTMLPreElement>('pre.code-block')) ?? caretEl?.closest<HTMLPreElement>('pre.code-block') ?? null;
    const callout = (targetEl?.closest<HTMLDivElement>('div.callout-box')) ?? caretEl?.closest<HTMLDivElement>('div.callout-box') ?? null;
    const hr = targetEl?.closest<HTMLHRElement>('hr') ?? null;
    const hasPre = Boolean(pre && host.contains(pre));
    const hasCallout = Boolean(callout && host.contains(callout));
    const hasHr = Boolean(hr && host.contains(hr));
    if (!hasPre && !hasCallout && !hasHr) {
      setActiveCode((prev) => (prev === null ? prev : null));
      setActiveCallout((prev) => (prev === null ? prev : null));
      if (targetEl) setActiveDivider((prev) => (prev === null ? prev : null));
      return;
    }
    const scale = useStore.getState().zoom || 1;
    const wrapRect = wrap.getBoundingClientRect();
    if (hasHr && hr) {
      const r = hr.getBoundingClientRect();
      const next: ActiveDividerChromeState = {
        el: hr,
        top: (r.top - wrapRect.top) / scale,
        left: (r.left - wrapRect.left) / scale,
        width: r.width / scale,
        color: hr.style.color || '',
      };
      setActiveDivider((prev) => (
        prev
        && prev.el === next.el
        && Math.abs(prev.top - next.top) < 0.5
        && Math.abs(prev.left - next.left) < 0.5
        && Math.abs(prev.width - next.width) < 0.5
        && prev.color === next.color
          ? prev
          : next
      ));
    } else if (targetEl) {
      setActiveDivider((prev) => (prev === null ? prev : null));
    }
    if (hasPre && pre) {
      const r = pre.getBoundingClientRect();
      const next = {
        el: pre,
        top: (r.top - wrapRect.top) / scale,
        left: (r.left - wrapRect.left) / scale,
        width: r.width / scale,
        lang: pre.getAttribute('data-lang') || 'plaintext',
        lineNumbers: pre.getAttribute('data-line-numbers') === 'true',
      };
      setActiveCode((prev) => (
        prev
        && prev.el === next.el
        && Math.abs(prev.top - next.top) < 0.5
        && Math.abs(prev.left - next.left) < 0.5
        && Math.abs(prev.width - next.width) < 0.5
        && prev.lang === next.lang
        && prev.lineNumbers === next.lineNumbers
          ? prev
          : next
      ));
    } else {
      setActiveCode((prev) => (prev === null ? prev : null));
    }
    if (hasCallout && callout) {
      const r = callout.getBoundingClientRect();
      const rawKind = callout.getAttribute('data-callout') ?? 'info';
      const kind = (['info', 'tip', 'warn', 'important'].includes(rawKind) ? rawKind : 'info') as 'info' | 'tip' | 'warn' | 'important';
      const next = {
        el: callout,
        top: (r.top - wrapRect.top) / scale,
        left: (r.left - wrapRect.left) / scale,
        width: r.width / scale,
        kind,
      };
      setActiveCallout((prev) => (
        prev
        && prev.el === next.el
        && Math.abs(prev.top - next.top) < 0.5
        && Math.abs(prev.left - next.left) < 0.5
        && Math.abs(prev.width - next.width) < 0.5
        && prev.kind === next.kind
          ? prev
          : next
      ));
    } else {
      setActiveCallout((prev) => (prev === null ? prev : null));
    }
  };

  useEffect(() => {
    const pre = activeCode?.el;
    const wrap = wrapRef.current;
    if (!pre || !wrap || typeof ResizeObserver === 'undefined') return;
    const sync = () => {
      if (!pre.isConnected || !wrap.isConnected) return;
      const scale = mobile ? 1 : useStore.getState().zoom || 1;
      const wrapRect = wrap.getBoundingClientRect();
      const r = pre.getBoundingClientRect();
      setActiveCode((prev) => {
        if (!prev || prev.el !== pre) return prev;
        const top = (r.top - wrapRect.top) / scale;
        const left = (r.left - wrapRect.left) / scale;
        const width = r.width / scale;
        if (
          Math.abs(prev.top - top) < 0.5
          && Math.abs(prev.left - left) < 0.5
          && Math.abs(prev.width - width) < 0.5
        ) {
          return prev;
        }
        return { ...prev, top, left, width };
      });
    };
    const observer = new ResizeObserver(sync);
    observer.observe(pre);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [activeCode?.el, mobile]);

  const unwrapCallout = (callout: HTMLElement) => {
    const host = ref.current;
    if (!host || !host.contains(callout)) return;
    const head = callout.querySelector(':scope > .callout-head');
    const headText = head?.textContent?.trim() ?? '';
    const isDefaultHead = CALLOUT_VARIANTS.some((variant) => headText === variant.label || headText === `${variant.icon} ${variant.label}`);
    const nodes: Node[] = [];
    if (head && headText && !isDefaultHead) {
      const title = document.createElement('p');
      const strong = document.createElement('strong');
      strong.append(...Array.from(head.childNodes));
      title.append(strong);
      nodes.push(title);
    }
    for (const child of Array.from(callout.childNodes)) {
      if (child === head) continue;
      if (child instanceof HTMLElement && child.matches('.callout-body')) nodes.push(...Array.from(child.childNodes));
      else nodes.push(child);
    }
    if (!nodes.length) nodes.push(emptyTextParagraph());
    callout.replaceWith(...nodes);
    setActiveCallout(null);
    setCalloutMenuOpen(false);
    if (mobile) {
      host.focus({ preventScroll: true });
      const first = nodes[0];
      window.getSelection()?.collapse(first, 0);
    }
    commitContent(host, true);
  };

  const onMobileInlineAction = (action: 'continue' | 'delete' | 'unwrap' | 'lightbox') => {
    const host = ref.current;
    const target = mobileInline?.el;
    if (!host || !target || !host.contains(target)) return;
    setMobileMenuOpen(false);
    if (action === 'lightbox') {
      if (target instanceof HTMLImageElement && target.dataset.assetId) {
        useStore.getState().openLightbox(target.dataset.assetId);
      }
      return;
    }
    setMobileInline(null);
    if (action === 'continue') {
      if (continueBelowInlineStructure(host, target)) commitContent(host, true);
    } else if (action === 'unwrap') {
      unwrapCallout(target);
    } else {
      removeInlineStructure(host, target);
      if (target instanceof HTMLImageElement) {
        setImageSel(null);
        syncPinnedAssets(host);
      }
      commitContent(host, true);
    }
  };

  const syncOutlineFolding = () => {
    const wrap = wrapRef.current;
    const host = ref.current;
    if (!wrap || !host) return;
    const scale = useStore.getState().zoom || 1;
    const wrapRect = wrap.getBoundingClientRect();
    host.querySelectorAll('[data-outline-hidden]').forEach((node) => node.removeAttribute('data-outline-hidden'));

    const rawHandles: { el: HTMLElement; collapsed: boolean; childCount: number }[] = [];
    const topLines = Array.from(host.children);
    for (let i = 0; i < topLines.length; i++) {
      const line = topLines[i];
      if (!isOutlineLine(line)) continue;
      const myIndent = Number.parseFloat(line.style.marginLeft) || 0;
      const children: HTMLElement[] = [];
      for (let j = i + 1; j < topLines.length; j++) {
        const next = topLines[j];
        if (!isOutlineLine(next)) break;
        const nextIndent = Number.parseFloat(next.style.marginLeft) || 0;
        if (nextIndent <= myIndent) break;
        children.push(next);
      }
      if (children.length > 0) {
        const collapsed = line.getAttribute('data-outline-collapsed') === 'true';
        if (collapsed) children.forEach((child) => child.setAttribute('data-outline-hidden', 'true'));
        if (!line.hasAttribute('data-outline-hidden')) {
          rawHandles.push({ el: line, collapsed, childCount: children.length });
        }
      } else if (line.hasAttribute('data-outline-collapsed')) {
        line.removeAttribute('data-outline-collapsed');
      }
    }

    for (const li of Array.from(host.querySelectorAll<HTMLLIElement>('li'))) {
      if (li.closest('[data-outline-hidden]')) continue;
      const parentLi = li.parentElement?.closest<HTMLLIElement>('li[data-outline-collapsed="true"]');
      if (parentLi && host.contains(parentLi)) continue;
      const subList = li.querySelector(':scope > ul, :scope > ol');
      if (subList) {
        const collapsed = li.getAttribute('data-outline-collapsed') === 'true';
        const childCount = subList.querySelectorAll(':scope > li').length;
        if (childCount > 0) rawHandles.push({ el: li, collapsed, childCount });
      } else if (li.hasAttribute('data-outline-collapsed')) {
        li.removeAttribute('data-outline-collapsed');
      }
    }

    const nextFolds: OutlineFoldHandle[] = rawHandles.map(({ el, collapsed, childCount }) => {
      const isListItem = el.tagName === 'LI';
      const parentList = isListItem ? el.parentElement : null;
      const anchorEl = (isListItem && el.firstElementChild?.matches('p, h1, h2, h3, h4, h5, h6'))
        ? (el.firstElementChild as HTMLElement)
        : el;
      const rect = anchorEl.getBoundingClientRect();
      const horizRect = parentList ? parentList.getBoundingClientRect() : el.getBoundingClientRect();
      const lineHeight = Number.parseFloat(getComputedStyle(anchorEl).lineHeight) || 22;
      return {
        el,
        top: (rect.top - wrapRect.top) / scale + Math.max(0, (lineHeight - 20) / 2),
        left: (horizRect.left - wrapRect.left) / scale - 26,
        collapsed,
        childCount,
      };
    });

    setOutlineFolds((cur) => {
      if (
        cur.length === nextFolds.length
        && cur.every((item, idx) =>
          item.el === nextFolds[idx].el
          && Math.abs(item.top - nextFolds[idx].top) < 0.5
          && Math.abs(item.left - nextFolds[idx].left) < 0.5
          && item.collapsed === nextFolds[idx].collapsed
          && item.childCount === nextFolds[idx].childCount)
      ) {
        return cur;
      }
      return nextFolds;
    });
  };

  useLayoutEffect(() => {
    syncOutlineFolding();
    syncStructuralChromes();
    syncCodeVisuals();
    const host = ref.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      syncOutlineFolding();
      syncStructuralChromes();
      syncCodeVisuals();
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [block.html, block.width]);

  useEffect(() => {
    return () => {
      const host = ref.current;
      if (host) clearCodeHighlightsInHost(host);
    };
  }, []);

  useEffect(() => {
    const onSelectionChange = () => {
      const host = ref.current;
      const sel = window.getSelection();
      const active = document.activeElement;
      if (!host) return;
      if (active?.closest('.code-block-chrome, .callout-chrome, .divider-chrome, .app-select-popover')) return;
      if (sel?.rangeCount && host.contains(sel.anchorNode)) {
        syncStructuralChromes();
      } else if (active !== host && !host.contains(active)) {
        setActiveCode(null);
        setActiveCallout(null);
        setActiveDivider(null);
      }
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exitContainerToParagraph = (container: HTMLElement) => {
    const host = ref.current;
    if (!host) return;
    let next = container.nextElementSibling as HTMLElement | null;
    const isEmptyNextP = Boolean(next && next.tagName === 'P' && isVisuallyEmpty(next.innerHTML));
    if (!isEmptyNextP) {
      const fresh = document.createElement('p');
      fresh.innerHTML = '<br>';
      container.after(fresh);
      next = fresh;
    }
    if (!next) return;
    const r = document.createRange();
    r.selectNodeContents(next);
    r.collapse(true);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
    useStore.getState().pushSnapshot('structure');
    lastWritten.current = serialize(host);
    updateBlock(block.id, { html: lastWritten.current }, { history: false });
    syncStructuralChromes(next);
  };

  const mobileInlineKindNow = mobile && !demoMode && mobileInline?.el.isConnected ? mobileInlineKind(mobileInline.el) : null;
  const mobileInlineLabel = mobileInlineKindNow ? MOBILE_INLINE_LABELS[mobileInlineKindNow] : '';
  const mobileGrid = mobileTable ? tableGrid(mobileTable) : [];
  const mobileRect = mobileGrip ? inlineAxisRange(mobileGrid, mobileGrip) : null;
  const mobilePicked = mobileRect ? cellsInRect(mobileGrid, mobileRect) : [];
  const mobileMerged = mobilePicked.filter((cell) => cell.colSpan > 1 || cell.rowSpan > 1);
  const mobileCanMerge = mobilePicked.length > 1 && mobileMerged.every((cell) =>
    mobileGrip?.axis === 'row' ? cell.rowSpan === 1 : cell.colSpan === 1);
  const mobileFill = mobilePicked[0]?.style.backgroundColor || 'transparent';
  const mobileBorder: TableData['border'] = mobileTable ? {
    size: parseFloat(mobileTable.style.getPropertyValue('--inline-border-width') || '1'),
    color: mobileTable.style.getPropertyValue('--inline-border-color'),
    dashed: mobileTable.style.getPropertyValue('--inline-border-style') === 'dashed',
  } : undefined;
  const mobileTableAction = (action: MobileTableAction) => {
    const host = ref.current;
    if (!host || !mobileTable || !mobileGrip || isComposingRef.current) return;
    if (action === 'delete') {
      removeInlineStructure(host, mobileTable);
      setMobileTable(null);
      setMobileGrip(null);
      commitContent(host, true);
      return;
    }
    if (action === 'copy') {
      const preview = document.createElement('div');
      preview.append(mobileTable.cloneNode(true));
      useStore.getState().copyTable(serialize(preview), tableToTsv(mobileTable));
      return;
    }
    const inlineTableId = mobileTable?.dataset.inlineTableId;
    if (!inlineTableId) return;
    const axis = mobileGrip.axis;
    const mappedAction = action === 'before' ? (axis === 'row' ? 'addRowAbove' : 'addColLeft')
      : action === 'after' ? (axis === 'row' ? 'addRow' : 'addCol')
        : action === 'remove' ? (axis === 'row' ? 'delRow' : 'delCol') : action;
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: mappedAction, inlineTableId, grip: mobileGrip } }));
    if (axis !== 'table' && action === 'before') setMobileGrip({ axis, index: mobileGrip.index + 1 });
    if (action === 'remove') setMobileGrip(null);
  };

  return (
    <div
      className={`text-block-wrap${mobile ? ' is-mobile-text-block' : ''}${mobileInlineKindNow ? ' has-mobile-inline-action' : ''}`}
      ref={wrapRef}
      onMouseLeave={(event) => {
        const next = event.relatedTarget as Element | null;
        if (next?.closest('.code-block-chrome, .callout-chrome, .divider-chrome, .app-select-popover')) return;
        const active = document.activeElement;
        if (active?.closest('.code-block-chrome, .callout-chrome, .divider-chrome, .app-select-popover')) return;
        const host = ref.current;
        const sel = window.getSelection();
        if (host && sel?.rangeCount && host.contains(sel.anchorNode)) {
          syncStructuralChromes();
          return;
        }
        setActiveCode(null);
        setActiveCallout(null);
        setActiveDivider(null);
      }}
    >
    <div
      ref={ref}
      className="block-editable prose"
      contentEditable={!isReadOnly}
      suppressContentEditableWarning
      spellCheck={false}
      data-placeholder={isReadOnly ? '' : '开始输入…'}
      onDragStart={(event) => {
        if (isReadOnly) return;
        const target = event.target as HTMLElement | null;
        const img = target?.closest<HTMLImageElement>('img');
        if (img && event.currentTarget.contains(img)) {
          (event.currentTarget as HTMLElement & { __draggingInlineImg?: HTMLImageElement | null }).__draggingInlineImg = img;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-mynote-inline-img', '1');
        }
      }}
      onDragOver={(event) => {
        if (isReadOnly) return;
        const host = event.currentTarget as HTMLElement & { __draggingInlineImg?: HTMLImageElement | null };
        if (host.__draggingInlineImg) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
        }
      }}
      onDrop={(event) => {
        if (isReadOnly) return;
        const host = event.currentTarget as HTMLElement & { __draggingInlineImg?: HTMLImageElement | null };
        const draggedImg = host.__draggingInlineImg;
        if (draggedImg && host.contains(draggedImg)) {
          event.preventDefault();
          event.stopPropagation();
          host.__draggingInlineImg = null;
          const doc = document as Document & {
            caretRangeFromPoint?: (x: number, y: number) => Range | null;
            caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
          };
          let range: Range | null = null;
          if (typeof doc.caretRangeFromPoint === 'function') {
            range = doc.caretRangeFromPoint(event.clientX, event.clientY);
          } else if (typeof doc.caretPositionFromPoint === 'function') {
            const pos = doc.caretPositionFromPoint(event.clientX, event.clientY);
            if (pos) {
              range = document.createRange();
              range.setStart(pos.offsetNode, pos.offset);
              range.collapse(true);
            }
          }
          if (range && host.contains(range.startContainer) && !draggedImg.contains(range.startContainer)) {
            range.insertNode(draggedImg);
            commitContent(host, true);
            syncStructuralChromes();
          }
          return;
        }
        // Native text drag-and-drop: commit moved text after browser updates DOM.
        window.requestAnimationFrame(() => {
          if (host.isConnected) {
            commitContent(host, false);
            syncStructuralChromes();
          }
        });
      }}
      onDragEnd={(event) => {
        const host = event.currentTarget as HTMLElement & { __draggingInlineImg?: HTMLImageElement | null };
        host.__draggingInlineImg = null;
      }}
      onFocus={(event) => {
        if (blurTimerRef.current !== null) {
          window.clearTimeout(blurTimerRef.current);
          blurTimerRef.current = null;
        }
        if (mobile && performance.now() - imgTapGuardRef.current < 450) {
          imgTapGuardRef.current = -Infinity;
          window.getSelection()?.removeAllRanges();
          event.currentTarget.blur();
          return;
        }
        syncStructuralChromes();
      }}
      onMouseDown={(event) => {
        if (!mobile) return;
        const target = event.target as Element;
        if (target.closest('img') && !target.closest('a, .inline-image-handle')) {
          imgTapGuardRef.current = performance.now();
          event.preventDefault();
        }
      }}
      onTouchStart={(event) => {
        if (!mobile) return;
        const target = event.target as Element;
        if (target.closest('img') && !target.closest('a, .inline-image-handle')) {
          imgTapGuardRef.current = performance.now();
        }
      }}
      onClick={(event) => { handleClick(event); syncStructuralChromes(event.target as Element); }}
      onDoubleClick={(event) => {
        if (mobile) return;
        const target = event.target as HTMLElement;
        const img = target.closest<HTMLImageElement>('img[data-asset-id]');
        if (img && !target.closest('.inline-image-handle, button')) {
          const assetId = img.dataset.assetId;
          if (assetId) {
            event.preventDefault();
            event.stopPropagation();
            useStore.getState().openLightbox(assetId);
            return;
          }
        }
        if (isReadOnly) return;
        const cell = target.closest<HTMLTableCellElement>('td, th');
        const table = cell?.closest<HTMLTableElement>('table.inline-table');
        if (cell && table && cell.hasAttribute('data-formula')) {
          event.preventDefault();
          beginFormulaEdit(cell, table, { reveal: true });
        }
      }}
      onContextMenu={handleContextMenu}
      onPointerMove={(event) => {
        if (mobile || event.pointerType === 'touch' || document.body.classList.contains('is-dragging')) return;
        const target = event.target as HTMLElement;
        syncStructuralChromes(target);
        const table = target.closest<HTMLTableElement>('table.inline-table');
        const resize = table && columnBoundary(table, target, event.clientX, useStore.getState().zoom || 1) >= 0;
        event.currentTarget.classList.toggle('is-column-resize', Boolean(resize));
      }}
      onPointerLeave={(event) => event.currentTarget.classList.remove('is-column-resize')}
      onPointerDown={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest(TODO_MARKER_SELECTOR)) { event.preventDefault(); return; }
        // Neither the drag-selection path nor edge/column resizing should be
        // allowed to acquire touch events from a native editable table cell.
        if (mobile || event.pointerType === 'touch') return;
        const table = target.closest<HTMLTableElement>('table.inline-table');
        if (!table) {
          if (formulaEditRef.current) confirmFormulaEdit(false);
          return;
        }
        if (formulaEditRef.current && formulaEditRef.current.table !== table) {
          confirmFormulaEdit(false);
        }
        if (event.button === 0) {
          setTableToolbarOpen(false);
          closeTableMenus();
          tableContextRange.current = null;
        }
        const rect = table.getBoundingClientRect();
        const zoom = useStore.getState().zoom || 1;
        const nearRightEdge = Math.abs(event.clientX - rect.right) <= 10 * zoom;
        const cell = target.closest<HTMLTableCellElement>('td, th');
        const column = columnBoundary(table, target, event.clientX, zoom);
        const resizeColumn = !nearRightEdge && column >= 0;
        if (!nearRightEdge && !resizeColumn) {
          if (!cell || event.button !== 0 || target.closest('img, a')) return;
          const grid = tableGrid(table);
          const pos = cellPosition(grid, cell);
          if (!pos) return;
          const activeEdit = formulaEditRef.current;
          const caretCell = activeEdit && activeEdit.cell.isConnected && activeEdit.table === table
            ? activeEdit.cell
            : null;
          const caretRaw = caretCell ? (caretCell.textContent ?? '').replace(/\u200b/g, '') : '';
          const beforeBaseCandidate = caretCell ? readCellCaretPrefix(caretCell) : '';
          if (
            activeEdit
            && caretCell
            && caretCell !== cell
            && shouldFormulaPickCellReference(beforeBaseCandidate, activeEdit.justPickedRef)
          ) {
            event.preventDefault();
            event.stopPropagation();
            const baseOffset = beforeBaseCandidate.length;
            const baseText = caretRaw;
            const beforeBase = baseText.slice(0, baseOffset);
            const afterBase = baseText.slice(baseOffset);
            const trailingRefMatch = activeEdit.justPickedRef
              ? /(?:[A-Z]{1,3}\d+(?::[A-Z]{1,3}\d+)?)$/i.exec(beforeBase)
              : null;
            const prefixBefore = trailingRefMatch ? beforeBase.slice(0, beforeBase.length - trailingRefMatch[0].length) : beforeBase;
            activeEdit.justPickedRef = true;

            const clearPickHighlight = () => {
              table.querySelectorAll('[data-formula-ref-pick]').forEach((el) => el.removeAttribute('data-formula-ref-pick'));
            };
            const applyPickedRange = (endPos: CellPosition) => {
              clearPickHighlight();
              const r1 = Math.min(pos.row, endPos.row);
              const r2 = Math.max(pos.row, endPos.row);
              const c1 = Math.min(pos.col, endPos.col);
              const c2 = Math.max(pos.col, endPos.col);
              for (let r = r1; r <= r2; r += 1) {
                for (let c = c1; c <= c2; c += 1) {
                  grid[r]?.[c]?.setAttribute('data-formula-ref-pick', 'true');
                }
              }
              const refStr = r1 === r2 && c1 === c2
                ? `${colIndexToLetters(c1)}${r1 + 1}`
                : `${colIndexToLetters(c1)}${r1 + 1}:${colIndexToLetters(c2)}${r2 + 1}`;
              const nextText = `${prefixBefore}${refStr}${afterBase}`;
              caretCell.textContent = nextText;
              const textNode = caretCell.firstChild;
              if (textNode && textNode.nodeType === Node.TEXT_NODE) {
                const nextPos = prefixBefore.length + refStr.length;
                const range = document.createRange();
                range.setStart(textNode, Math.min(nextPos, textNode.textContent?.length ?? 0));
                range.collapse(true);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
              }
            };

            applyPickedRange(pos);
            updateFormulaBarFor(caretCell, table, true);
            const onFormulaMove = (moveEvent: PointerEvent) => {
              const under = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest<HTMLTableCellElement>('td, th');
              if (!under || under === caretCell || under.closest('table') !== table) return;
              const nextPos = cellPosition(grid, under);
              if (nextPos) applyPickedRange(nextPos);
            };
            const cleanupPick = () => {
              clearPickHighlight();
              window.removeEventListener('pointermove', onFormulaMove);
              window.removeEventListener('pointerup', cleanupPick);
              window.removeEventListener('pointercancel', cleanupPick);
              if (pointerCleanupRef.current === cleanupPick) pointerCleanupRef.current = null;
            };
            pointerCleanupRef.current?.();
            pointerCleanupRef.current = cleanupPick;
            window.addEventListener('pointermove', onFormulaMove);
            window.addEventListener('pointerup', cleanupPick);
            window.addEventListener('pointercancel', cleanupPick);
            return;
          }
          const previous = tableSelRef.current;
          const origin = event.shiftKey && previous?.table === table ? previous.anchor : pos;
          setToolbarAnchor(null);
          setToolbarPosition(null);
          selectTable({ table, anchor: origin, focus: pos });
          if (event.shiftKey) { event.preventDefault(); event.stopPropagation(); }
          let moved = false;
          const onMove = (moveEvent: PointerEvent) => {
            const under = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest<HTMLTableCellElement>('td, th');
            if (!under || under.closest('table') !== table) return;
            const next = cellPosition(grid, under);
            if (!next || (next.row === pos.row && next.col === pos.col && !moved)) return;
            moved = true;
            window.getSelection()?.removeAllRanges();
            selectTable({ table, anchor: origin, focus: next });
          };
          const cleanup = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
          };
          const onUp = (upEvent: PointerEvent) => {
            cleanup();
            if (moved || event.shiftKey) {
              const anchorCell = grid[origin.row]?.[origin.col];
              if (anchorCell) {
                ref.current?.focus({ preventScroll: true });
                const range = document.createRange();
                range.selectNodeContents(anchorCell);
                range.collapse(true);
                window.getSelection()?.removeAllRanges();
                window.getSelection()?.addRange(range);
              }
            }
          };
          pointerCleanupRef.current?.();
          pointerCleanupRef.current = cleanup;
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('pointercancel', onUp);
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startWidth = table.getBoundingClientRect().width / zoom;
        const hostWidth = ref.current?.clientWidth ?? startWidth;
        let columnWidths: number[] | null = null;
        let changed = false;
        const onMove = (moveEvent: PointerEvent) => {
          const scale = useStore.getState().zoom || 1;
          if (Math.abs(moveEvent.clientX - startX) < 1 && !changed) return;
          if (!changed) useStore.getState().pushSnapshot('resize');
          changed = true;
          if (resizeColumn) {
            if (!columnWidths) {
              const count = Math.max(...tableGrid(table).map((row) => row.length));
              let group = table.querySelector<HTMLTableColElement>(':scope > colgroup');
              if (!group) { group = document.createElement('colgroup'); table.prepend(group); }
              while (group.children.length < count) group.appendChild(document.createElement('col'));
              const tableW = table.getBoundingClientRect().width / scale || 520;
              columnWidths = Array.from(group.children).slice(0, count).map((col) => {
                const w = col.getBoundingClientRect().width / scale;
                return w > 0 ? w : tableW / Math.max(1, count);
              });
            }
            if (column < 0 || column >= columnWidths.length - 1) return;
            const widths = [...columnWidths];
            const minDelta = Math.min(0, 20 - widths[column]);
            const maxDelta = Math.max(0, widths[column + 1] - 20);
            const delta = Math.max(minDelta, Math.min(maxDelta, (moveEvent.clientX - startX) / scale));
            widths[column] += delta;
            widths[column + 1] -= delta;
            const group = table.querySelector(':scope > colgroup')!;
            const total = widths.reduce((sum, width) => sum + width, 0) || 100;
            group.replaceChildren(...widths.map((width) => {
              const col = document.createElement('col');
              col.style.width = `${(width / total * 100).toFixed(2)}%`;
              return col;
            }));
          } else {
            const nextWidth = Math.max(40, Math.min(hostWidth, Math.round(startWidth + (moveEvent.clientX - startX) / scale)));
            table.dataset.width = String(nextWidth);
            table.style.width = `min(${nextWidth}px, 100%)`;
            table.style.maxWidth = '100%';
          }
        };
        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
        };
        const onUp = () => {
          cleanup();
          const host = ref.current;
          if (host && changed) {
            lastWritten.current = serialize(host);
            updateBlock(block.id, { html: lastWritten.current }, { history: false });
          }
        };
        pointerCleanupRef.current?.();
        pointerCleanupRef.current = cleanup;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      }}
      onBlur={handleBlur}
      onKeyUp={(event) => {
        syncStructuralChromes();
        if (mobile) {
          if (['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
            const anchor = window.getSelection()?.anchorNode;
            setMobileTable(mobileInlineTableFor(anchor instanceof Element ? anchor : anchor?.parentElement ?? null));
            setMobileGrip(null);
          }
          return;
        }
        if (event.shiftKey || !['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        const node = window.getSelection()?.anchorNode;
        const element = node instanceof Element ? node : node?.parentElement;
        const cell = element?.closest<HTMLTableCellElement>('td, th');
        const table = cell?.closest<HTMLTableElement>('table.inline-table');
        if (!table || !cell || !ref.current?.contains(table)) return;
        const pos = cellPosition(tableGrid(table), cell);
        if (pos) {
          selectTable({ table, anchor: pos, focus: pos });
        }
      }}
      onKeyDown={(event) => {
        if (mobile && event.key === 'Backspace' && !event.nativeEvent.isComposing && ref.current && isVisuallyEmpty(ref.current.innerHTML)) {
          const state = useStore.getState();
          const pageBlocks = state.blocks.filter((b) => b.pageId === block.pageId);
          if (pageBlocks.length > 1) {
            event.preventDefault();
            state.discardBlock(block.id);
            return;
          }
        }
        handleTextBlockKeyDown({
        event,
        blockId: block.id,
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
        clearActiveCode: () => setActiveCode(null),
        syncOutlineFolding,
        isFormulaEditing: () => Boolean(formulaEditRef.current),
        confirmFormulaEdit,
        cancelFormulaEdit,
        beginFormulaEditOnCell: (cell, table) => beginFormulaEdit(cell, table, { reveal: true }),
      });
      }}
      onCompositionStart={() => { isComposingRef.current = true; }}
      onCompositionEnd={(event) => {
        isComposingRef.current = false;
        const el = event.currentTarget;
        commitContent(el);
        detectLinkTrigger(el);
        detectSlashTrigger(el);
        syncStructuralChromes();
      }}
      onInput={(event) => {
        if ((event.nativeEvent as InputEvent).isComposing || isComposingRef.current) return;
        const el = event.currentTarget;
        const selNode = window.getSelection()?.anchorNode;
        const selEl = selNode instanceof Element ? selNode : selNode?.parentElement;
        const activeCell = selEl?.closest<HTMLTableCellElement>('td, th') ?? null;
        const activeTable = activeCell?.closest<HTMLTableElement>('table.inline-table') ?? null;
        if (activeTable && activeCell && el.contains(activeTable)) {
          if (!mobile) {
            const rawText = (activeCell.textContent ?? '').replace(/\u200b/g, '');
            if (rawText.trimStart().startsWith('=') || rawText.trimStart().startsWith('＝')) {
              if (formulaEditRef.current?.cell !== activeCell) {
                beginFormulaEdit(activeCell, activeTable, {
                  reveal: false,
                  prevTextOverride: activeCell.getAttribute('data-formula-value') ?? '',
                });
              } else {
                formulaEditRef.current.justPickedRef = false;
                updateFormulaBarFor(activeCell, activeTable, false);
              }
            } else {
              if (formulaEditRef.current?.cell === activeCell) {
                clearFormulaEditVisuals();
              }
              if (activeCell.hasAttribute('data-formula')
                && rawText.trim() !== (activeCell.getAttribute('data-formula-value')?.trim() ?? '')) {
                activeCell.removeAttribute('data-formula');
                activeCell.removeAttribute('data-formula-value');
                activeCell.removeAttribute('data-formula-active');
              }
            }
          }
          recalculateInlineTable(activeTable, activeCell);
        }
        const structural = (event.nativeEvent as CustomEvent).detail === STRUCTURAL_INPUT;
        commitContent(el, structural);
        if (mobile) setMobileGrip(null);
        detectLinkTrigger(el);
        detectSlashTrigger(el);
        syncStructuralChromes();
      }}
      onPaste={handlePaste}
    />
    {mobile && !demoMode && mobileTable?.isConnected && <MobileTableChrome frameRef={wrapRef} table={mobileTable} grip={mobileGrip}
      onGrip={setMobileGrip} onAction={mobileTableAction} revision={block.html} border={mobileBorder}
      fill={mobilePicked.every((cell) => (cell.style.backgroundColor || 'transparent') === mobileFill) ? mobileFill : undefined}
      header={mobileTable.classList.contains('has-header')} styleState={readInlineTableStyle(mobileTable)} canMerge={mobileCanMerge} canSplit={mobileMerged.length > 0} canDelete />}
    {mobileInlineKindNow && mobileInline && (
      <div className="mobile-inline-anchor" style={{ top: Math.max(44, mobileInline.top) }} contentEditable={false}>
        <button
          type="button"
          ref={mobileActionRef}
          className="mobile-inline-action-trigger"
          aria-label={`${mobileInlineLabel}操作`}
          aria-expanded={mobileMenuOpen}
          data-mobile-menu-close={mobileMenuOpen ? '' : undefined}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => { event.stopPropagation(); setMobileMenuOpen((open) => !open); }}
        ><FluentIcon icon={MoreHorizontal24Regular} size={18} /></button>
        {mobileMenuOpen && <Popover anchorRef={mobileActionRef} onClose={() => setMobileMenuOpen(false)} align="end"
          width={210} ariaLabel={`${mobileInlineLabel}操作`}>
          <div className="mobile-inline-menu" onPointerDown={(event) => event.stopPropagation()}>
            {mobileInlineKindNow === 'image' && mobileInline.el instanceof HTMLImageElement && mobileInline.el.dataset.assetId && (
              <button type="button" data-inline-action="lightbox" onClick={() => onMobileInlineAction('lightbox')}><FluentIcon icon={ArrowMaximize24Regular} size={16} />查看大图</button>
            )}
            <button type="button" data-inline-action="continue" onClick={() => onMobileInlineAction('continue')}><FluentIcon icon={ArrowEnterLeft24Regular} size={16} />在下方继续输入</button>
            {mobileInlineKindNow === 'callout' && <button type="button" data-inline-action="unwrap" onClick={() => onMobileInlineAction('unwrap')}><FluentIcon icon={LinkDismiss24Regular} size={16} />取消提示框（保留内容）</button>}
            <button type="button" className="is-danger" data-inline-action="delete" onClick={() => onMobileInlineAction('delete')}><FluentIcon icon={Delete24Regular} size={16} />{mobileInlineKindNow === 'callout' ? '删除提示框及内容' : `删除${mobileInlineLabel}`}</button>
          </div>
        </Popover>}
      </div>
    )}
    {!mobile && !isReadOnly && formulaBar && (
      <div
        className="table-formula-edit-bar"
        contentEditable={false}
        style={{ left: formulaBar.left, top: formulaBar.top }}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
      >
        <span className="table-formula-edit-badge">{formulaBar.cellRef}</span>
        <span className="table-formula-edit-hint">
          {formulaBar.awaitingPick ? '点选格子插入引用 · Enter 确认 · Esc 取消' : '编辑公式 · Enter 确认 · Esc 取消'}
        </span>
        <span className="table-formula-edit-actions">
          <button
            type="button"
            className="table-formula-edit-btn table-formula-edit-btn--ok"
            title="确认公式 (Enter)"
            aria-label="确认公式"
            onClick={() => confirmFormulaEdit(false)}
          >
            ✓
          </button>
          <button
            type="button"
            className="table-formula-edit-btn table-formula-edit-btn--cancel"
            title="取消编辑 (Esc)"
            aria-label="取消公式编辑"
            onClick={() => cancelFormulaEdit()}
          >
            ×
          </button>
        </span>
      </div>
    )}
    {!mobile && !isReadOnly && tableSel && (
      <InlineTableEdgeHandles
        tableSel={tableSel}
        hostRef={wrapRef}
        extendingSelection={extendingSelection}
        isWholeTableSelected={isWholeTableSelected}
        sendTableAction={sendTableAction}
      />
    )}
    {!mobile && !isReadOnly && tableToolbarOpen && tableSel && selectedRect && toolbarAnchor && (
      <TextBlockInlineTableToolbar
        tableToolbarRef={tableToolbarRef}
        tableSel={tableSel}
        selectedRect={selectedRect}
        selectedCells={selectedCells}
        selectedGrid={selectedGrid}
        selectedColumnCount={selectedColumnCount}
        selectedNumericStats={selectedNumericStats}
        toolbarAnchor={toolbarAnchor}
        toolbarPosition={toolbarPosition}
        extendingSelection={extendingSelection}
        currentTableFormat={currentTableFormat}
        fillColor={fillColor}
        fontAnchor={fontAnchor}
        sizeAnchor={sizeAnchor}
        colorAnchor={colorAnchor}
        fillAnchor={fillAnchor}
        cellAlignAnchor={cellAlignAnchor}
        tableAlignAnchor={tableAlignAnchor}
        fontMenuOpen={fontMenuOpen}
        setFontMenuOpen={setFontMenuOpen}
        sizeMenuOpen={sizeMenuOpen}
        setSizeMenuOpen={setSizeMenuOpen}
        colorMenuOpen={colorMenuOpen}
        setColorMenuOpen={setColorMenuOpen}
        fillMenuOpen={fillMenuOpen}
        setFillMenuOpen={setFillMenuOpen}
        cellAlignOpen={cellAlignOpen}
        setCellAlignOpen={setCellAlignOpen}
        tableAlignOpen={tableAlignOpen}
        setTableAlignOpen={setTableAlignOpen}
        sendTableAction={sendTableAction}
        copyWholeTable={copyWholeTable}
        cellAlignment={cellAlignment}
      />
    )}
    {!isReadOnly && (
      <TextBlockContextMenus
        blockId={block.id}
        mobile={mobile}
        demoMode={demoMode}
        editorRef={ref}
        lastWritten={lastWritten}
        contextRange={contextRange}
        serialize={serialize}
        updateBlock={updateBlock}
        imageSel={imageSel}
        setImageSel={setImageSel}
        startImageResize={startImageResize}
        selectionMenu={selectionMenu}
        setSelectionMenu={setSelectionMenu}
        caretMenu={caretMenu}
        setCaretMenu={setCaretMenu}
        inlineImageMenu={inlineImageMenu}
        setInlineImageMenu={setInlineImageMenu}
        linkMenu={linkMenu}
        setLinkMenu={setLinkMenu}
        setEditLinkDialog={setEditLinkDialog}
        copyParagraphLink={copyParagraphLink}
        openInternalAnchor={openInternalAnchor}
        unwrapAnchor={unwrapAnchor}
        sendTableAction={sendTableAction}
        openTableToolbarAtSelection={() => {
          const cur = tableSelRef.current;
          if (!cur) return;
          const cell = tableGrid(cur.table)[cur.anchor.row]?.[cur.anchor.col];
          const r = cell?.getBoundingClientRect();
          setToolbarPosition(null);
          setTableToolbarOpen(true);
          anchorToolbar(r?.left ?? 120, r?.top ?? 120);
        }}
      />
    )}
    {!mobile && !isReadOnly && <TextSelectionToolbar
      editorRef={ref}
      tableSelected={Boolean(tableSel && (tableSel.anchor.row !== tableSel.focus.row || tableSel.anchor.col !== tableSel.focus.col))}
      imageSelected={Boolean(imageSel)}
      onCopyParagraphLink={(range) => { void copyParagraphLink(range); }}
    />}
    <TextBlockOverlays
      blockId={block.id}
      mobile={mobile}
      readOnly={isReadOnly}
      editorRef={ref}
      lastWritten={lastWritten}
      serialize={serialize}
      updateBlock={updateBlock}
      editLinkDialog={editLinkDialog}
      setEditLinkDialog={setEditLinkDialog}
      unwrapAnchor={unwrapAnchor}
      slashMenu={slashMenu}
      setSlashMenu={setSlashMenu}
      executeSlashCommand={executeSlashCommand}
      activeCode={activeCode}
      setActiveCode={setActiveCode}
      codeOverlays={codeOverlays}
      syncCodeVisuals={syncCodeVisuals}
      copiedCode={copiedCode}
      setCopiedCode={setCopiedCode}
      exitContainerToParagraph={exitContainerToParagraph}
      activeCallout={activeCallout}
      setActiveCallout={setActiveCallout}
      calloutMenuOpen={calloutMenuOpen}
      setCalloutMenuOpen={setCalloutMenuOpen}
      unwrapCallout={unwrapCallout}
      activeDivider={activeDivider}
      setActiveDivider={setActiveDivider}
      outlineFolds={outlineFolds}
      syncOutlineFolding={syncOutlineFolding}
    />
    </div>
  );
}
