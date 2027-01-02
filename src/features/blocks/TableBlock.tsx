import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ArrowEnterLeft24Regular, Copy24Regular, LinkDismiss24Regular, Open24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { handleSmartPaste } from '../../editor';
import { externalHref, resolveInternalLinkTarget, scrollToInternalAnchor } from '../../links';
import { openExternalUrl } from '../../platform';
import { clamp } from '../../utils';
import {
  BLOCK_GAP,
  TABLE_BORDER_COLORS,
} from '../../types';
import type { Block, CellAlign, TableData } from '../../types';
import type { TableFillState } from './CellFillPalette';
import { MobileTableChrome, type MobileTableAction, type MobileTableGrip } from './MobileTableChrome';
import { transformCellHtml } from '../../tableCellFormatting';
import { caretAtCellBoundary, type TableArrowDirection } from '../../tableNavigation';
import { sortTableDataByColumn, type SortDirection } from '../../tableSort';
import { applyTableStylePreset, isValidTableStylePreset, readTableDataStyle, type TableStylePresetId } from '../../tableStyles';
import {
  expandTableRegionForSpans,
  followCellLink,
  keepMobileCellVisible,
  mobileCellContaining,
  mobileCellCoord,
  normaliseRegion,
  removeMobileTableAxis,
  shiftCellMap,
  type CellCoord,
  type CellRegion,
} from './tableBlockHelpers';
import { computeRegionNumericStats, formatStatNumber } from './tableStats';
import { TableBlockToolbar } from './TableBlockToolbar';
import '../../tableToolbar.css';

const MIN_COL = 48;
const MOBILE_FIT_WIDTH = 320;

function Cell({
  html,
  coord,
  picked,
  align,
  readOnly,
  onChange,
  onActivate,
  onStartPick,
  onKeyDown,
}: {
  html: string;
  coord: string;
  picked: boolean;
  align?: CellAlign;
  readOnly?: boolean;
  onChange: (html: string) => void;
  onActivate: (event: React.PointerEvent | React.FocusEvent) => void;
  onStartPick: (event: React.PointerEvent) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastWritten = useRef<string | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (lastWritten.current === html) return;
    if (el.innerHTML !== html) el.innerHTML = html;
    lastWritten.current = html;
  }, [html]);

  return (
    <div
      ref={ref}
      className={`cell-editable ${picked ? 'is-picked' : ''}`}
      contentEditable={!readOnly}
      suppressContentEditableWarning
      spellCheck={false}
      style={{
        textAlign: align?.h,
      }}
      onFocus={readOnly ? undefined : onActivate}
      onPointerDown={readOnly ? undefined : (event) => {
        if (event.button !== 0) return;
        // Shift-click extends the cell rectangle, not the text selection.
        if (event.shiftKey) {
          event.preventDefault();
          window.getSelection()?.removeAllRanges();
        }
        onActivate(event);
        onStartPick(event);
      }}
      onKeyDown={readOnly ? undefined : onKeyDown}
      onClick={(event) => followCellLink(event, { mobile: false, readOnly })}
      onDoubleClick={(event) => {
        const img = (event.target as HTMLElement | null)?.closest<HTMLImageElement>('img[data-asset-id]');
        if (!img) return;
        const assetId = img.dataset.assetId;
        if (!assetId) return;
        event.preventDefault();
        event.stopPropagation();
        useStore.getState().openLightbox(assetId);
      }}
      onInput={readOnly ? undefined : (event) => {
        const next = event.currentTarget.innerHTML;
        lastWritten.current = next;
        onChange(next);
      }}
      onPaste={readOnly ? undefined : handleSmartPaste}
    />
  );
}

/** Mobile cells inherit editability from the table's single persistent host. */
function MobileCell({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const cell = ref.current;
    // Do not replace the native text nodes after input, including IME updates.
    const next = html || '<br>';
    if (cell && cell.innerHTML !== next) cell.innerHTML = next;
  }, [html]);
  return <div ref={ref} className="cell-editable" />;
}



export function TableBlock({ block, mobile = false, readOnly = false, onDeleteTable }: {
  block: Block;
  mobile?: boolean;
  readOnly?: boolean;
  onDeleteTable?: () => void;
}) {
  const updateBlock = useStore((s) => s.updateBlock);
  const demoMode = useStore((s) => s.demoMode);
  const readMode = useStore((s) => s.readMode);
  const isReadOnly = demoMode || readOnly || (!mobile && readMode);
  const zoom = useStore((s) => s.zoom);
  const table = block.table;

  const [anchor, setAnchor] = useState({ r: 0, c: 0 });
  const [cellFocus, setCellFocus] = useState({ r: 0, c: 0 });
  /** False while the caret lives outside this table — hides the highlight. */
  const [isActive, setIsActive] = useState(false);
  const rawRegion = normaliseRegion(anchor, cellFocus);
  const region = table ? expandTableRegionForSpans(table, rawRegion) : rawRegion;
  const [draftWidths, setDraftWidths] = useState<number[] | null>(null);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [alignPickerOpen, setAlignPickerOpen] = useState(false);
  const [borderPickerOpen, setBorderPickerOpen] = useState(false);
  const [mobileGrip, setMobileGrip] = useState<MobileTableGrip | null>(null);
  const [mobileTable, setMobileTable] = useState<HTMLTableElement | null>(null);
  const [mobileLinkBubble, setMobileLinkBubble] = useState<{
    anchor: HTMLAnchorElement;
    x: number;
    y: number;
    href: string;
    text: string;
    isInternal: boolean;
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const mobileEditorRef = useRef<HTMLDivElement>(null);
  const mobilePointerAt = useRef(-Infinity);
  const mobileInputCell = useRef<HTMLElement | null>(null);
  const composingCell = useRef<HTMLElement | null>(null);
  const colorAnchor = useRef<HTMLButtonElement>(null);
  const alignAnchor = useRef<HTMLButtonElement>(null);
  const borderAnchor = useRef<HTMLButtonElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const mobileActionCommit = useRef(false);

  const widths = draftWidths ?? table?.colWidths ?? [];
  const offsets = useMemo(() => {
    const result: number[] = [];
    let acc = 0;
    for (const w of widths) {
      result.push(acc);
      acc += w;
    }
    return result;
  }, [widths]);

  /** Bounding box of the picked rectangle, in canvas units, for the outline. */
  const [frameBox, setFrameBox] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    if (mobile) return;
    const wrap = wrapRef.current;
    const toolbar = toolbarRef.current;
    if (!wrap || !toolbar) return;
    const viewport = wrap.closest('.canvas-scroll');
    const place = () => {
      const scale = zoom || 1;
      const box = wrap.getBoundingClientRect();
      const bounds = viewport?.getBoundingClientRect();
      const left = Math.max(0, bounds?.left ?? 0);
      const top = Math.max(0, bounds?.top ?? 0);
      const right = Math.min(window.innerWidth, bounds?.right ?? window.innerWidth);
      const bottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
      const onScreen = box.right > left && box.left < right && box.bottom > top && box.top < bottom;
      toolbar.style.visibility = onScreen ? 'visible' : 'hidden';
      if (!onScreen) return;
      const margin = 8;
      toolbar.style.maxWidth = `${Math.max(0, right - left - 2 * margin) / scale}px`;
      const measured = toolbar.getBoundingClientRect();
      const x = Math.max(left + margin, Math.min(box.left + 12, right - measured.width - margin));
      const below = box.bottom + 6;
      const preferredY = below + measured.height <= bottom - margin ? below : box.top - measured.height - 6;
      const y = Math.max(top + margin, Math.min(preferredY, bottom - measured.height - margin));
      toolbar.style.left = `${(x - box.left) / scale}px`;
      toolbar.style.top = `${(y - box.top) / scale}px`;
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    const observer = new ResizeObserver(place);
    observer.observe(wrap);
    observer.observe(toolbar);
    if (viewport) observer.observe(viewport);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [mobile, isActive, table, draftWidths, zoom, block.x, block.y]);

  useLayoutEffect(() => {
    if (mobile) return;
    const wrap = wrapRef.current;
    if (!isActive || !wrap) {
      setFrameBox(null);
      return;
    }
    const startCell = wrap.querySelector<HTMLElement>(
      `[data-coord="${region.r1}:${region.c1}"]`,
    );
    const endCell = wrap.querySelector<HTMLElement>(`[data-coord="${region.r2}:${region.c2}"]`);
    if (!startCell || !endCell) {
      setFrameBox(null);
      return;
    }
    const scale = useStore.getState().zoom || 1;
    const wrapRect = wrap.getBoundingClientRect();
    const startRect = startCell.getBoundingClientRect();
    const endRect = endCell.getBoundingClientRect();
    const next = {
      x: (startRect.left - wrapRect.left) / scale,
      y: (startRect.top - wrapRect.top) / scale,
      w: (endRect.right - startRect.left) / scale,
      h: (endRect.bottom - startRect.top) / scale,
    };
    setFrameBox((current) =>
      current &&
      Math.abs(current.x - next.x) < 0.5 &&
      Math.abs(current.y - next.y) < 0.5 &&
      Math.abs(current.w - next.w) < 0.5 &&
      Math.abs(current.h - next.h) < 0.5
        ? current
        : next,
    );
  }, [mobile, isActive, region.r1, region.c1, region.r2, region.c2, table, draftWidths]);

  /** Cells hidden underneath a merged anchor. */
  const covered = useMemo(() => {
    const hidden = new Set<string>();
    const spans = table?.spans ?? {};
    for (const [key, span] of Object.entries(spans)) {
      const [r, c] = key.split(':').map(Number);
      for (let dr = 0; dr < span.rowSpan; dr += 1) {
        for (let dc = 0; dc < span.colSpan; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          hidden.add(`${r + dr}:${c + dc}`);
        }
      }
    }
    return hidden;
  }, [table?.spans]);

  let pickedVisibleCount = 0;
  let canSplitInRegion = false;
  for (let r = region.r1; r <= region.r2; r += 1) {
    for (let c = region.c1; c <= region.c2; c += 1) {
      const key = `${r}:${c}`;
      if (!covered.has(key)) {
        pickedVisibleCount += 1;
        const span = table?.spans?.[key];
        if (span && (span.rowSpan > 1 || span.colSpan > 1)) canSplitInRegion = true;
      }
    }
  }

  const anchorKey = `${anchor.r}:${anchor.c}`;
  useEffect(() => {
    if (!isActive || !table) return;
    window.dispatchEvent(new CustomEvent('mynote:table-selection-state', {
      detail: {
        canMerge: pickedVisibleCount > 1,
        canSplit: canSplitInRegion,
      },
    }));
  }, [isActive, table, pickedVisibleCount, canSplitInRegion]);

  const fill = table?.cellBg?.[anchorKey] ?? 'transparent';
  let fillColor: string | undefined = fill;
  for (let r = region.r1; r <= region.r2 && fillColor; r += 1) {
    for (let c = region.c1; c <= region.c2; c += 1) {
      const key = `${r}:${c}`;
      if (!covered.has(key) && (table?.cellBg?.[key] ?? 'transparent') !== fill) {
        fillColor = undefined;
        break;
      }
    }
  }
  useEffect(() => {
    if (isActive) {
      window.dispatchEvent(new CustomEvent<TableFillState>('mynote:table-fill-state', { detail: { targetId: block.id, color: fillColor } }));
    }
  }, [block.id, fillColor, isActive]);

  useEffect(() => {
    const host = mobileEditorRef.current;
    if (!mobile || !host) return;
    const trackCaret = () => {
      if (document.activeElement !== host) return;
      const coord = mobileCellCoord(mobileCellContaining(host, window.getSelection()?.focusNode ?? null));
      if (!coord) return;
      setAnchor((current) => current.r === coord.r && current.c === coord.c ? current : coord);
      setCellFocus((current) => current.r === coord.r && current.c === coord.c ? current : coord);
    };
    const guardEdit = (event: InputEvent) => {
      mobileInputCell.current = null;
      // Browser undo is scoped to the whole shared host and may replay edits
      // against a different cell after a row/column change. Use notebook undo.
      if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
        event.preventDefault();
        const state = useStore.getState();
        if (event.inputType === 'historyUndo') state.undo();
        else state.redo();
        return;
      }
      // Chromium reports the range a deletion would consume, even when
      // the selection is collapsed. Do not let shared-host edits cross
      // React-owned cell boundaries (e.g. Select all + Backspace).
      const selection = window.getSelection();
      const ranges = event.getTargetRanges?.() ?? [];
      const start = mobileCellContaining(host, ranges[0]?.startContainer ?? selection?.anchorNode ?? null);
      const end = mobileCellContaining(host, ranges[0]?.endContainer ?? selection?.focusNode ?? null);
      if (!start || start !== end || ranges.length > 1) {
        event.preventDefault();
        return;
      }
      mobileInputCell.current = start;
    };
    document.addEventListener('selectionchange', trackCaret);
    host.addEventListener('beforeinput', guardEdit);
    return () => {
      document.removeEventListener('selectionchange', trackCaret);
      host.removeEventListener('beforeinput', guardEdit);
    };
  }, [mobile, Boolean(table)]);

  if (!table) return null;

  const spanAt = (r: number, c: number) => table.spans?.[`${r}:${c}`];

  const rows = table.rows;
  const colCount = rows[0]?.length ?? 0;
  const rowCount = rows.length;
  const totalWidth = widths.reduce((a, b) => a + b, 0);

  const regionSize = (region.r2 - region.r1 + 1) * (region.c2 - region.c1 + 1);
  const regionStats = useMemo(
    () => (isActive && regionSize > 1 ? computeRegionNumericStats(table, region) : null),
    [isActive, regionSize, table, region],
  );
  const writeStatResult = (kind: 'sum' | 'avg') => {
    if (!regionStats || regionStats.numericCount === 0) return;
    const valueStr = formatStatNumber(kind === 'sum' ? regionStats.sum : regionStats.avg);
    const targetRow = region.r2 + 1;
    const targetCol = region.c1;
    const nextRows = table.rows.map((r) => [...r]);
    if (targetRow >= nextRows.length) {
      nextRows.push(Array.from({ length: colCount }, () => ''));
    }
    nextRows[targetRow][targetCol] = valueStr;
    commit({ ...table, rows: nextRows });
    useStore.getState().notify(`已将${kind === 'sum' ? '求和' : '平均值'}（${valueStr}）写入 R${targetRow + 1}C${targetCol + 1}`);
  };
  const cellAlign = table.cellAlign?.[anchorKey];
  const isPicked = (r: number, c: number) =>
    !mobile && isActive && r >= region.r1 && r <= region.r2 && c >= region.c1 && c <= region.c2;
  /** Every table write also pins the block width to the column total, so the
   *  block's resize grip always sits exactly on the table's right edge. */
  const commit = (next: TableData, extraWidth?: number) => {
    const width =
      extraWidth ?? next.colWidths.reduce((a, b) => a + b, 0);
    if (mobileActionCommit.current) useStore.getState().pushSnapshot('structure');
    updateBlock(block.id, { table: next, width }, mobileActionCommit.current ? { history: false } : undefined);
  };

  const sortByColumn = (column: number, direction: SortDirection) => {
    if (!table) return;
    const result = sortTableDataByColumn(table, column, direction);
    if (!result.ok) {
      useStore.getState().notify(
        result.reason === 'merged'
          ? '包含合并单元格的表格暂不支持排序'
          : result.reason === 'invalid-column'
            ? '当前列无法排序'
            : '表格没有可排序的行',
      );
      return;
    }
    if (result.changed) commit(result.table);
    useStore.getState().notify(
      result.changed
        ? `已按第 ${column + 1} 列${direction === 'asc' ? '升序' : '降序'}排列（${result.sortedCount} 行）`
        : '该列目前已经有序',
    );
  };

  const alignTableBlock = (align: 'left' | 'center' | 'right') => {
    const surface = wrapRef.current?.closest<HTMLElement>('.canvas-surface');
    const scale = useStore.getState().zoom || 1;
    const pageWidth = (surface?.getBoundingClientRect().width ?? 0) / scale;
    const x = align === 'left' ? 0 : align === 'center' ? Math.max(0, (pageWidth - totalWidth) / 2) : Math.max(0, pageWidth - totalWidth);
    updateBlock(block.id, { x });
  };

  const removeSelectedRows = () => {
    if (region.r1 === 0 && region.r2 === rowCount - 1) return;
    const next = removeMobileTableAxis(table, 0, region.r1, region.r2 - region.r1 + 1);
    commit(next);
    if (!mobile) {
      const clampedR = Math.min(region.r1, next.rows.length - 1);
      setAnchor({ r: clampedR, c: Math.min(region.c1, (next.rows[0]?.length ?? 1) - 1) });
      setCellFocus({ r: clampedR, c: Math.min(region.c1, (next.rows[0]?.length ?? 1) - 1) });
    }
  };

  const removeSelectedColumns = () => {
    if (region.c1 === 0 && region.c2 === colCount - 1) return;
    const next = removeMobileTableAxis(table, 1, region.c1, region.c2 - region.c1 + 1);
    commit(next, next.colWidths.reduce((a, b) => a + b, 0));
    if (!mobile) {
      const clampedC = Math.min(region.c1, next.colWidths.length - 1);
      setAnchor({ r: Math.min(region.r1, next.rows.length - 1), c: clampedC });
      setCellFocus({ r: Math.min(region.r1, next.rows.length - 1), c: clampedC });
    }
  };

  const setCell = (r: number, c: number, html: string) => {
    const nextRows = rows.map((row, ri) =>
      ri === r ? row.map((cell, ci) => (ci === c ? html : cell)) : row,
    );
    commit({ ...table, rows: nextRows });
  };

  const insertCellMetadata = (axis: 0 | 1, at: number) => {
    const spanAxis = axis === 0 ? 'rowSpan' : 'colSpan';
    return {
      cellBg: shiftCellMap(table.cellBg, axis, at),
      cellAlign: shiftCellMap(table.cellAlign, axis, at),
      spans: shiftCellMap(table.spans, axis, at, (span, offset) =>
        offset < span[spanAxis] ? { ...span, [spanAxis]: span[spanAxis] + 1 } : span),
    };
  };

  const keepSelectionAfterInsert = (axis: 'r' | 'c', at: number) => {
    const shift = (cell: { r: number; c: number }) => cell[axis] < at ? cell : { ...cell, [axis]: cell[axis] + 1 };
    const next = shift(anchor);
    setAnchor(next);
    setCellFocus(shift(cellFocus));
    if (!mobile && next !== anchor && wrapRef.current?.contains(document.activeElement)) {
      requestAnimationFrame(() => focusCellAt(next.r, next.c));
    }
  };

  const insertRow = (at: number) => {
    const blank = Array.from({ length: colCount }, () => '');
    const nextRows = [...rows];
    nextRows.splice(at, 0, blank);
    const rowHeights = table.rowHeights && [...table.rowHeights];
    rowHeights?.splice(at, 0, undefined);
    commit({ ...table, ...insertCellMetadata(0, at), rows: nextRows, rowHeights });
    keepSelectionAfterInsert('r', at);
  };

  const removeRow = (at: number) => {
    if (rowCount <= 1) return;
    commit({ ...table, rows: rows.filter((_, ri) => ri !== at) });
  };

  const insertColumn = (at: number) => {
    const nextRows = rows.map((row) => {
      const copy = [...row];
      copy.splice(at, 0, '');
      return copy;
    });
    const nextWidths = [...table.colWidths];
    nextWidths.splice(at, 0, 120);
    commit(
      { ...table, ...insertCellMetadata(1, at), rows: nextRows, colWidths: nextWidths },
      nextWidths.reduce((a, b) => a + b, 0),
    );
    keepSelectionAfterInsert('c', at);
  };

  const rowAbove = region.r1;
  const rowBelow = Math.max(region.r2 + 1, anchor.r + (spanAt(anchor.r, anchor.c)?.rowSpan ?? 1));
  const columnLeft = region.c1;
  const columnRight = Math.max(region.c2 + 1, anchor.c + (spanAt(anchor.r, anchor.c)?.colSpan ?? 1));

  const removeColumn = (at: number) => {
    if (colCount <= 1) return;
    const nextRows = rows.map((row) => row.filter((_, ci) => ci !== at));
    const nextWidths = table.colWidths.filter((_, ci) => ci !== at);
    commit(
      { ...table, rows: nextRows, colWidths: nextWidths },
      nextWidths.reduce((a, b) => a + b, 0),
    );
  };

  const toggleHeader = () => commit({ ...table, header: !table.header });
  const toggleBandedRows = () => commit({ ...table, bandedRows: !table.bandedRows });
  const toggleFirstCol = () => commit({ ...table, firstCol: !table.firstCol });
  const applyStylePreset = (preset: TableStylePresetId) => {
    const next = applyTableStylePreset(readTableDataStyle(table), preset);
    commit({
      ...table,
      stylePreset: next.preset === 'default' ? undefined : next.preset,
      header: next.header,
      bandedRows: next.bandedRows || undefined,
      firstCol: next.firstCol || undefined,
    });
  };

  /** Merge every picked cell into the top-left one, combining content and clearing covered cells. */
  const mergeRegion = (regionToMerge = region) => {
    const region = regionToMerge;
    if (region.r1 === region.r2 && region.c1 === region.c2) return;
    const spans = { ...(table.spans ?? {}) };
    const nextRows = rows.map((row) => [...row]);
    const parts: string[] = [];
    for (let r = region.r1; r <= region.r2; r += 1) {
      for (let c = region.c1; c <= region.c2; c += 1) {
        delete spans[`${r}:${c}`];
        const html = (nextRows[r]?.[c] ?? '').trim();
        if (html && html !== '<br>') parts.push(html);
        if (r !== region.r1 || c !== region.c1) nextRows[r][c] = '';
      }
    }
    nextRows[region.r1][region.c1] = parts.join('<br>');
    spans[`${region.r1}:${region.c1}`] = {
      rowSpan: region.r2 - region.r1 + 1,
      colSpan: region.c2 - region.c1 + 1,
    };
    commit({ ...table, rows: nextRows, spans });
    setCellFocus({ r: region.r1, c: region.c1 });
    setAnchor({ r: region.r1, c: region.c1 });
  };

  const splitCell = () => {
    const spans = { ...(table.spans ?? {}) };
    let changed = false;
    for (let r = region.r1; r <= region.r2; r += 1) {
      for (let c = region.c1; c <= region.c2; c += 1) {
        const key = `${r}:${c}`;
        if (spans[key]) {
          delete spans[key];
          changed = true;
        }
      }
    }
    if (changed) commit({ ...table, spans });
  };

  const copyWholeTable = () => {
    const rowsHtml = table.rows.map((row) => `<tr>${row.map((cell) => `<td>${cell || '<br>'}</td>`).join('')}</tr>`).join('');
    const html = `<table><tbody>${rowsHtml}</tbody></table>`;
    const text = table.rows.map((row) => row.map((cell) => {
      const probe = document.createElement('div');
      probe.innerHTML = cell;
      return (probe.textContent ?? '').trim();
    }).join('\t')).join('\n');
    useStore.getState().copyTable(html, text);
  };

  const paintCell = (color: string) => {
    const nextBg = { ...(table.cellBg ?? {}) };
    for (let r = region.r1; r <= region.r2; r += 1) {
      for (let c = region.c1; c <= region.c2; c += 1) {
        const key = `${r}:${c}`;
        if (color === 'transparent') delete nextBg[key];
        else nextBg[key] = color;
      }
    }
    commit({ ...table, cellBg: nextBg });
  };

  /** Apply horizontal and/or vertical alignment to every picked cell. */
  const setCellAlign = (patch: CellAlign) => {
    const next = { ...(table.cellAlign ?? {}) };
    for (let r = region.r1; r <= region.r2; r += 1) {
      for (let c = region.c1; c <= region.c2; c += 1) {
        const key = `${r}:${c}`;
        next[key] = { ...(next[key] ?? {}), ...patch };
      }
    }
    commit({ ...table, cellAlign: next });
    setAlignPickerOpen(false);
  };

  const setBorder = (size: number, color: string, dashed?: boolean) => {
    commit({ ...table, border: { size, color, dashed } });
  };

  /** Grow or shrink every row covered by the current cell selection. */
  const nudgeRowHeight = (delta: number) => {
    const heights = [...(table.rowHeights ?? [])];
    const rows = wrapRef.current?.querySelectorAll('tr');
    for (let row = region.r1; row <= region.r2; row += 1) {
      const current = heights[row] ?? ((rows?.[row]?.getBoundingClientRect().height ?? 32) / (useStore.getState().zoom || 1));
      heights[row] = Math.max(22, Math.round(current + delta));
    }
    commit({ ...table, rowHeights: heights });
  };

  /** Move the caret into a cell, replacing whatever was selected. */
  const focusCellAt = (r: number, c: number, edge: 'start' | 'end' = 'end') => {
    const el = wrapRef.current?.querySelector<HTMLElement>(
      `[data-coord="${r}:${c}"] .cell-editable`,
    );
    if (!el) return;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(edge === 'start');
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  /** Next cell in reading order, skipping cells hidden under a merge. */
  const nextCell = (r: number, c: number, forward: boolean): { r: number; c: number } | null => {
    let index = r * colCount + c + (forward ? 1 : -1);
    while (index >= 0 && index < rowCount * colCount) {
      const rr = Math.floor(index / colCount);
      const cc = index % colCount;
      if (!covered.has(`${rr}:${cc}`)) return { r: rr, c: cc };
      index += forward ? 1 : -1;
    }
    return null;
  };

  /** Adjacent visible cell in an arrow-key direction, skipping covered merge slots. */
  const nextCellInDirection = (r: number, c: number, direction: TableArrowDirection): { r: number; c: number } | null => {
    const [dr, dc] = direction === 'up'
      ? [-1, 0]
      : direction === 'down'
        ? [1, 0]
        : direction === 'left'
          ? [0, -1]
          : [0, 1];
    let rr = r;
    let cc = c;
    for (let step = 0; step < Math.max(rowCount, colCount); step += 1) {
      rr += dr;
      cc += dc;
      if (rr < 0 || rr >= rowCount || cc < 0 || cc >= colCount) return null;
      if (!covered.has(`${rr}:${cc}`)) return { r: rr, c: cc };
    }
    return null;
  };

  /** Is the caret sitting at the very start/end of this cell's text? */
  const caretAtEdge = (cellEl: HTMLElement, edge: 'start' | 'end'): boolean => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const probe = document.createRange();
    probe.selectNodeContents(cellEl);
    try {
      if (edge === 'end') probe.setStart(range.endContainer, range.endOffset);
      else probe.setEnd(range.startContainer, range.startOffset);
    } catch {
      return false;
    }
    return probe.toString().trim() === '';
  };

  /**
   * OneNote lets the caret leave a table: ↓ on the last row drops a paragraph
   * below it, ↑ on the first row opens one above. Both land in a text box.
   */
  const insertParagraphNear = (where: 'above' | 'below') => {
    const state = useStore.getState();
    const height = wrapRef.current?.offsetHeight ?? 120;
    const TEXT_ROOM = 72;

    if (where === 'below') {
      state.addTextBlock(block.pageId, block.x, block.y + height + BLOCK_GAP);
      return;
    }

    // Push the table (and anything under it) down, then type into the gap.
    state.pushSnapshot('insert');
    const below = state.blocks.filter(
      (b) => b.pageId === block.pageId && b.y >= block.y && b.id !== block.id,
    );
    state.updateBlock(block.id, { y: block.y + TEXT_ROOM });
    below.forEach((b) => state.updateBlock(b.id, { y: b.y + TEXT_ROOM }));
    state.addTextBlock(block.pageId, block.x, block.y);
  };

  const mobileSelectionCell = () => {
    const host = mobileEditorRef.current;
    return host ? mobileCellContaining(host, window.getSelection()?.focusNode ?? null) : null;
  };

  const saveMobileCell = (candidate: HTMLElement | null) => {
    const host = mobileEditorRef.current;
    const coord = mobileCellCoord(candidate);
    if (!host || !candidate || !host.contains(candidate) || !coord) return;
    // IME input can be delivered several times before the next render. Merge
    // with the newest table data so one cell never clobbers another edit.
    const latest = useStore.getState().blocks.find((item) => item.id === block.id)?.table;
    const html = candidate.innerHTML === '<br>' ? '' : candidate.innerHTML;
    if (!latest || latest.rows[coord.r]?.[coord.c] === undefined || latest.rows[coord.r][coord.c] === html) return;
    const nextRows = latest.rows.map((row, r) => r === coord.r ? row.map((cell, c) => c === coord.c ? html : cell) : row);
    commit({ ...latest, rows: nextRows });
  };

  const focusMobileCell = (coord: CellCoord, keepCaret = false, reveal = true) => {
    const host = mobileEditorRef.current;
    if (!host) return;
    const cells = Array.from(host.querySelectorAll<HTMLTableCellElement>('.rich-table > tbody > tr > [data-coord]'));
    const target = cells.find((cell) => {
      const [r, c] = (cell.dataset.coord ?? '').split(':').map(Number);
      return r <= coord.r && coord.r < r + cell.rowSpan && c <= coord.c && coord.c < c + cell.colSpan;
    });
    const cell = target?.querySelector<HTMLElement>(':scope > .cell-editable')
      ?? host.querySelector<HTMLElement>('.cell-editable');
    const next = mobileCellCoord(cell);
    if (!cell || !next) return;
    const selection = window.getSelection();
    const caretInside = keepCaret && selection?.isCollapsed && mobileSelectionCell() === cell;
    if (document.activeElement !== host) host.focus({ preventScroll: true });
    if (!caretInside || mobileSelectionCell() !== cell) {
      const range = document.createRange();
      range.selectNodeContents(cell);
      range.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    setAnchor(next);
    setCellFocus(next);
    setIsActive(true);
    if (reveal) keepMobileCellVisible(cell.parentElement ?? cell, host);
  };

  const mobileAxisRegion = mobileGrip?.axis === 'row' ? { r1: mobileGrip.index, r2: mobileGrip.index, c1: 0, c2: colCount - 1 }
    : mobileGrip?.axis === 'column' ? { r1: 0, r2: rowCount - 1, c1: mobileGrip.index, c2: mobileGrip.index } : null;
  const mobileSpans = Object.entries(table.spans ?? {}).filter(([coord, span]) => {
    if (!mobileAxisRegion) return false;
    const [r, c] = coord.split(':').map(Number);
    return r <= mobileAxisRegion.r2 && c <= mobileAxisRegion.c2
      && r + span.rowSpan > mobileAxisRegion.r1 && c + span.colSpan > mobileAxisRegion.c1;
  });
  const mobileFormattingCoords = new Set(mobileSpans.map(([key]) => key));
  if (mobileAxisRegion) {
    for (let r = mobileAxisRegion.r1; r <= mobileAxisRegion.r2; r++) {
      for (let c = mobileAxisRegion.c1; c <= mobileAxisRegion.c2; c++) {
        const key = `${r}:${c}`;
        if (!covered.has(key)) mobileFormattingCoords.add(key);
      }
    }
  }
  const mobileFill = table.cellBg?.[mobileFormattingCoords.values().next().value ?? ''] ?? 'transparent';
  const isUniformMobileFill = Array.from(mobileFormattingCoords).every((key) => (table.cellBg?.[key] ?? 'transparent') === mobileFill);
  // A row can only merge horizontally, and a column vertically. Don't
  // silently include cells from another row/column when there is a span.
  const canMergeMobile = Boolean(mobileAxisRegion && mobileGrip && mobileGrip.axis !== 'table' &&
    (mobileGrip.axis === 'row' ? colCount > 1 : rowCount > 1) &&
    mobileSpans.every(([, span]) => mobileGrip.axis === 'row' ? span.rowSpan === 1 : span.colSpan === 1) &&
    !mobileSpans.some(([, span]) => mobileGrip.axis === 'row' ? span.colSpan >= colCount : span.rowSpan >= rowCount));

  const applyMobileTool = (action: MobileTableAction) => {
    const grip = mobileGrip;
    if (!grip) return;
    if (action === 'delete') return onDeleteTable?.();
    if (action === 'copy') return copyWholeTable();
    if (action === 'sortAsc' || action === 'sortDesc') {
      const coord = mobileCellCoord(mobileSelectionCell()) ?? anchor;
      const column = grip.axis === 'column' ? grip.index : coord.c;
      sortByColumn(column, action === 'sortAsc' ? 'asc' : 'desc');
      setMobileGrip(null);
      return;
    }
    if (composingCell.current) return;
    const coord = mobileCellCoord(mobileSelectionCell()) ?? anchor;
    const next = { ...coord };
    const before = action === 'before';
    const remove = action === 'remove';
    const structural = before || action === 'after' || remove;
    const wantsCaret = structural || action === 'merge' || action === 'split' || action === 'header';
    // Render changed cells before restoring the caret, while still within the
    // pointer gesture. Normal swatch changes needn't modify selection at all.
    mobileActionCommit.current = true;
    try { flushSync(() => {
      if (structural && grip.axis !== 'table') {
        const axis = grip.axis === 'row' ? 'r' : 'c';
        const count = grip.axis === 'row' ? rowCount : colCount;
        if (remove) {
          if (count <= 1) return;
          commit(removeMobileTableAxis(table, axis === 'r' ? 0 : 1, grip.index, 1));
          if (next[axis] > grip.index) next[axis] -= 1;
          else next[axis] = Math.min(next[axis], count - 2);
          setMobileGrip(null);
        } else {
          const index = before ? grip.index : grip.index + 1;
          if (axis === 'r') insertRow(index);
          else insertColumn(index);
          if (next[axis] >= index) next[axis] += 1;
          if (before) setMobileGrip({ ...grip, index: grip.index + 1 });
        }
      } else if (action === 'header') {
        toggleHeader();
      } else if (action === 'bandedRows') {
        toggleBandedRows();
      } else if (action === 'firstCol') {
        toggleFirstCol();
      } else if (action.startsWith('tableStyle:')) {
        const rawPreset = action.slice('tableStyle:'.length);
        if (isValidTableStylePreset(rawPreset)) applyStylePreset(rawPreset);
      } else if (action === 'merge' && canMergeMobile && mobileAxisRegion) {
        mergeRegion(mobileAxisRegion);
      } else if (action === 'split' && mobileSpans.length) {
        const spans = { ...table.spans };
        mobileSpans.forEach(([key]) => { delete spans[key]; });
        commit({ ...table, spans });
      } else if (action.startsWith('fill:') && mobileAxisRegion) {
        const color = action.slice(5);
        const next = { ...table.cellBg };
        mobileFormattingCoords.forEach((key) => {
          if (color === 'transparent') delete next[key];
          else next[key] = color;
        });
        commit({ ...table, cellBg: next });
      } else if (action.startsWith('align') && mobileAxisRegion) {
        const align = action.slice(5).toLowerCase();
        const patch = ['left', 'center', 'right'].includes(align) ? { h: align as CellAlign['h'] } : { v: align as CellAlign['v'] };
        const next = { ...table.cellAlign };
        mobileFormattingCoords.forEach((key) => { next[key] = { ...next[key], ...patch }; });
        commit({ ...table, cellAlign: next });
      } else if (action.startsWith('border')) {
        const { size = 1, color = TABLE_BORDER_COLORS[0], dashed } = table.border ?? {};
        if (action === 'borderDashed') setBorder(size, color, !dashed);
        else if (action.startsWith('borderColor:')) setBorder(size, action.slice(12), dashed);
        else setBorder(Number(action.slice(6)), color, dashed);
      }
    }); } finally { mobileActionCommit.current = false; }
    if (wantsCaret) focusMobileCell(next, !structural, false);
  };

  const handleCellKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, r: number, c: number) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      window.getSelection()?.removeAllRanges();
      event.currentTarget.blur();
      return;
    }
    const arrowDirection: TableArrowDirection | null = event.key === 'ArrowUp'
      ? 'up'
      : event.key === 'ArrowDown'
        ? 'down'
        : event.key === 'ArrowLeft'
          ? 'left'
          : event.key === 'ArrowRight'
            ? 'right'
            : null;
    if (arrowDirection && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0 && selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        if (caretAtCellBoundary(event.currentTarget, range, arrowDirection)) {
          const target = nextCellInDirection(r, c, arrowDirection);
          if (target) {
            event.preventDefault();
            event.stopPropagation();
            setIsActive(true);
            setAnchor(target);
            setCellFocus(target);
            focusCellAt(
              target.r,
              target.c,
              arrowDirection === 'up' || arrowDirection === 'left' ? 'start' : 'end',
            );
            wrapRef.current
              ?.querySelector<HTMLElement>(`[data-coord="${target.r}:${target.c}"]`)
              ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            return;
          }
        }
      }
    }
    const key = event.key.toLowerCase();
    // Multi-cell Delete / Backspace clears every selected visible cell in one undoable step.
    if (!event.ctrlKey && !event.metaKey && !event.altKey
      && (event.key === 'Delete' || event.key === 'Backspace')
      && pickedVisibleCount > 1) {
      const sel = window.getSelection();
      const hasIntraCellTextSelection = Boolean(
        sel && !sel.isCollapsed
        && event.currentTarget.contains(sel.anchorNode)
        && event.currentTarget.contains(sel.focusNode),
      );
      if (!hasIntraCellTextSelection) {
        event.preventDefault();
        event.stopPropagation();
        const nextRows = rows.map((row) => [...row]);
        for (let rr = region.r1; rr <= region.r2; rr += 1) {
          for (let cc = region.c1; cc <= region.c2; cc += 1) {
            if (!covered.has(`${rr}:${cc}`) && nextRows[rr]) nextRows[rr][cc] = '';
          }
        }
        mobileActionCommit.current = true;
        try {
          commit({ ...table, rows: nextRows });
        } finally {
          mobileActionCommit.current = false;
        }
        return;
      }
    }
    if ((event.ctrlKey || event.metaKey) && (key === 'c' || key === 'x')) {
      event.preventDefault();
      event.stopPropagation();
      const table = block.table;
      if (!table) return;
      const r1 = Math.min(anchor.r, cellFocus.r);
      const r2 = Math.max(anchor.r, cellFocus.r);
      const c1 = Math.min(anchor.c, cellFocus.c);
      const c2 = Math.max(anchor.c, cellFocus.c);
      const rowsHtml: string[] = [];
      const tsv: string[] = [];
      let pickedCount = 0;
      for (let row = r1; row <= r2; row += 1) {
        const cells: string[] = [];
        const texts: string[] = [];
        for (let col = c1; col <= c2; col += 1) {
          if (covered.has(`${row}:${col}`)) continue;
          const html = table.rows[row]?.[col] ?? '';
          cells.push(`<td>${html || '<br>'}</td>`);
          const probe = document.createElement('div');
          probe.innerHTML = html;
          texts.push((probe.textContent ?? '').trim());
          pickedCount += 1;
        }
        rowsHtml.push(`<tr>${cells.join('')}</tr>`);
        tsv.push(texts.join('\t'));
      }
      if (pickedCount === 0) return;
      const html = `<table><tbody>${rowsHtml.join('')}</tbody></table>`;
      const info = useStore.getState();
      info.copyTable(html, tsv.join('\n'));
      info.notify(`已复制 ${pickedCount} 个单元格`);
      if (key === 'x') {
        const nextRows = rows.map((row) => [...row]);
        for (let row = r1; row <= r2; row += 1) {
          for (let col = c1; col <= c2; col += 1) {
            if (!covered.has(`${row}:${col}`) && nextRows[row]) nextRows[row][col] = '';
          }
        }
        commit({ ...table, rows: nextRows });
      }
      return;
    }
    // Leaving the table vertically.
    if (event.key === 'ArrowDown' && r === rowCount - 1 && caretAtEdge(event.currentTarget, 'end')) {
      event.preventDefault();
      insertParagraphNear('below');
      return;
    }
    if (
      event.key === 'ArrowUp' &&
      r === 0 &&
      c === 0 &&
      caretAtEdge(event.currentTarget, 'start')
    ) {
      event.preventDefault();
      insertParagraphNear('above');
      return;
    }

    // Shift + arrows grow the picked rectangle instead of moving the caret.
    if (event.shiftKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const next = { ...cellFocus };
      if (event.key === 'ArrowUp') next.r = Math.max(0, cellFocus.r - 1);
      if (event.key === 'ArrowDown') next.r = Math.min(rowCount - 1, cellFocus.r + 1);
      if (event.key === 'ArrowLeft') next.c = Math.max(0, cellFocus.c - 1);
      if (event.key === 'ArrowRight') next.c = Math.min(colCount - 1, cellFocus.c + 1);
      setCellFocus(next);
      return;
    }

    if (event.key === 'Tab' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      window.getSelection()?.removeAllRanges();
      event.currentTarget.blur();
      insertParagraphNear('below');
      return;
    }

    if (event.key === 'Tab') {
      event.preventDefault();
      const forward = !event.shiftKey;
      const target = nextCell(r, c, forward);
      if (target) {
        focusCellAt(target.r, target.c);
        setAnchor({ r: target.r, c: target.c });
        setCellFocus({ r: target.r, c: target.c });
        return;
      }
      if (!forward) return;
      if (covered.has(`${r}:${c}`)) return;
      insertRow(rowCount);
      const nextIndex = rowCount * colCount;
      setTimeout(() => {
        focusCellAt(Math.floor(nextIndex / colCount), nextIndex % colCount);
        setAnchor({ r: Math.floor(nextIndex / colCount), c: nextIndex % colCount });
        setCellFocus({ r: Math.floor(nextIndex / colCount), c: nextIndex % colCount });
      }, 0);
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      insertRow(r + 1);
    }
  };

  /**
   * Dragging that leaves the starting cell becomes a rectangle selection,
   * the way Excel behaves. Staying inside one cell still selects text.
   *
   * The press itself is prevented: otherwise the browser starts its own text
   * drag-select, and clearing the ranges mid-drag does not stop it from
   * painting the highlight again on release.
   */
  const startPickDrag = (event: React.PointerEvent, r: number, c: number) => {
    if (event.shiftKey) {
      event.preventDefault();
      window.getSelection()?.removeAllRanges();
      requestAnimationFrame(() => focusCellAt(r, c));
      return;
    }

    event.preventDefault();
    window.getSelection()?.removeAllRanges();

    const onMove = (moveEvent: PointerEvent) => {
      const under = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
      const cell = (under as HTMLElement | null)?.closest('[data-coord]') as HTMLElement | null;
      if (!cell) return;
      const [rr, cc] = (cell.dataset.coord ?? '').split(':').map(Number);
      if (!Number.isFinite(rr) || !Number.isFinite(cc)) return;
      setCellFocus({ r: rr, c: cc });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      // Keep focus inside the table even after a multi-cell drag so Delete clears cells rather than deleting the block.
      focusCellAt(r, c);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  /** Keep the latest handlers reachable from the ribbon's table tab. */
  const ribbonActions = useRef<(action: string) => void>(() => {});
  ribbonActions.current = (action) => {
    switch (action) {
      case 'addRowAbove':
        insertRow(rowAbove);
        break;
      case 'addRow':
        insertRow(rowBelow);
        break;
      case 'delRow':
        removeSelectedRows();
        break;
      case 'addColLeft':
        insertColumn(columnLeft);
        break;
      case 'addCol':
        insertColumn(columnRight);
        break;
      case 'delCol':
        removeSelectedColumns();
        break;
      case 'deleteTable':
        onDeleteTable?.();
        break;
      case 'rowTaller':
        nudgeRowHeight(6);
        break;
      case 'rowShorter':
        nudgeRowHeight(-6);
        break;
      case 'tableAlignLeft': alignTableBlock('left'); break;
      case 'tableAlignCenter': alignTableBlock('center'); break;
      case 'tableAlignRight': alignTableBlock('right'); break;
      case 'sortAsc':
        sortByColumn(anchor.c, 'asc');
        break;
      case 'sortDesc':
        sortByColumn(anchor.c, 'desc');
        break;
      case 'merge':
        mergeRegion();
        break;
      case 'split':
        splitCell();
        break;
      case 'alignLeft':
        setCellAlign({ h: 'left' });
        break;
      case 'alignCenter':
        setCellAlign({ h: 'center' });
        break;
      case 'alignRight':
        setCellAlign({ h: 'right' });
        break;
      case 'alignTop':
        setCellAlign({ v: 'top' });
        break;
      case 'alignMiddle':
        setCellAlign({ v: 'middle' });
        break;
      case 'alignBottom':
        setCellAlign({ v: 'bottom' });
        break;
      case 'border0':
        setBorder(0, table.border?.color ?? TABLE_BORDER_COLORS[0], table.border?.dashed);
        break;
      case 'border1':
        setBorder(1, table.border?.color ?? TABLE_BORDER_COLORS[0], table.border?.dashed);
        break;
      case 'border2':
        setBorder(2, table.border?.color ?? TABLE_BORDER_COLORS[0], table.border?.dashed);
        break;
      case 'border3':
        setBorder(3, table.border?.color ?? TABLE_BORDER_COLORS[0], table.border?.dashed);
        break;
      case 'header':
        toggleHeader();
        break;
      case 'bandedRows':
        toggleBandedRows();
        break;
      case 'firstCol':
        toggleFirstCol();
        break;
      default:
        if (action.startsWith('tableStyle:')) {
          const rawPreset = action.slice('tableStyle:'.length);
          if (isValidTableStylePreset(rawPreset)) applyStylePreset(rawPreset);
        } else if (action.startsWith('fill:')) {
          paintCell(action.slice(5));
        } else if (
          ['bold', 'italic', 'underline', 'strikeThrough', 'superscript', 'subscript', 'clearFormat'].includes(action)
          || action.startsWith('highlight:')
          || action.startsWith('textColor:')
          || action.startsWith('fontSize:')
          || action.startsWith('fontFamily:')
        ) {
          const nextRows = table.rows.map((row) => [...row]);
          const nextBg = action === 'clearFormat' ? { ...(table.cellBg ?? {}) } : table.cellBg;
          const rStart = isActive ? region.r1 : 0;
          const rEnd = isActive ? region.r2 : rowCount - 1;
          const cStart = isActive ? region.c1 : 0;
          const cEnd = isActive ? region.c2 : colCount - 1;
          for (let r = rStart; r <= rEnd; r += 1) {
            for (let c = cStart; c <= cEnd; c += 1) {
              if (covered.has(`${r}:${c}`)) continue;
              nextRows[r][c] = transformCellHtml(nextRows[r][c] ?? '', action);
              if (action === 'clearFormat' && nextBg) delete nextBg[`${r}:${c}`];
            }
          }
          commit({ ...table, rows: nextRows, cellBg: nextBg });
        }
        break;
    }
  };

  /* Highlight follows the focus: any pointer press or focus move outside the
     table clears it, the way Excel drops the selection when you click away. */
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && wrapRef.current?.contains(target)) return;
      // Clicking the ribbon or its portaled popovers keeps the table live.
      if (target?.closest('.ribbon, .popover, .table-fill-swatches, .context-menu')) return;
      setIsActive(false);
      if (mobile) {
        setMobileGrip(null);
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest('.ribbon, .popover, .table-fill-swatches, .context-menu')) return;
      const inside = wrapRef.current?.contains(event.target as Node) ?? false;
      setIsActive((current) => (current === inside ? current : inside));
      if (mobile && !inside) {
        setMobileGrip(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [mobile]);

  useEffect(() => {
    if (!isActive) {
      window.dispatchEvent(new CustomEvent('mynote:table-block-active', { detail: null }));
      return;
    }
    const count = (region.r2 - region.r1 + 1) * (region.c2 - region.c1 + 1);
    window.dispatchEvent(new CustomEvent('mynote:table-block-active', {
      detail: { blockId: block.id, selectedCount: count },
    }));
    window.dispatchEvent(new CustomEvent('mynote:table-style-state', {
      detail: readTableDataStyle(table),
    }));
  }, [isActive, block.id, region.r1, region.c1, region.r2, region.c2, table.header, table.stylePreset, table.bandedRows, table.firstCol]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ action?: string; blockId?: string; inlineTableId?: string }>).detail;
      if (!detail?.action || detail.inlineTableId || detail.blockId !== block.id) return;
      ribbonActions.current(detail.action);
    };
    window.addEventListener('mynote:table-action', handler);
    return () => window.removeEventListener('mynote:table-action', handler);
  }, []);

  const startColResize = (event: React.PointerEvent, index: number) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const origin = table.colWidths[index];
    let latest = [...table.colWidths];

    const onMove = (moveEvent: PointerEvent) => {
      const scale = useStore.getState().zoom || 1;
      latest = table.colWidths.map((w, i) =>
        i === index ? clamp(Math.round(origin + (moveEvent.clientX - startX) / scale), MIN_COL, 800) : w,
      );
      setDraftWidths(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDraftWidths(null);
      commit(
        { ...table, colWidths: latest },
        latest.reduce((a, b) => a + b, 0),
      );
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const fitMobile = mobile && colCount <= 2 && totalWidth <= MOBILE_FIT_WIDTH;
  const grid = (
      <table
        ref={mobile ? setMobileTable : undefined}
        className={`rich-table${table.header ? ' has-header' : ''}`}
        data-table-style={table.stylePreset && table.stylePreset !== 'default' ? table.stylePreset : undefined}
        data-banded-rows={table.bandedRows ? 'true' : undefined}
        data-first-col={table.firstCol ? 'true' : undefined}
        aria-label={mobile ? '表格内容' : undefined}
        style={
          {
            width: fitMobile ? '100%' : totalWidth,
            '--tbl-border-w': `${table.border?.size ?? 1}px`,
            '--tbl-border-c': table.border?.color ?? 'var(--table-border)',
            '--tbl-border-style': table.border?.dashed ? 'dashed' : 'solid',
          } as React.CSSProperties
        }
      >
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} style={{ width: fitMobile && totalWidth > 0 ? `${w / totalWidth * 100}%` : w }} />
          ))}
        </colgroup>
        <tbody>
          {rows.map((row, ri) => {
            const isHeader = table.header && ri === 0;
            const rowHeight = table.rowHeights?.[ri];
            return (
              <tr key={ri} className={isHeader ? 'is-header' : ''} style={rowHeight ? { height: rowHeight } : undefined}>
                {row.map((cell, ci) => {
                  if (covered.has(`${ri}:${ci}`)) return null;
                  const span = spanAt(ri, ci);
                  const key = `${ri}:${ci}`;
                  const Tag = isHeader ? 'th' : 'td';
                  const bg = table.cellBg?.[key];
                  const align = table.cellAlign?.[key];
                  return (
                    <Tag
                      key={ci}
                      className="table-cell"
                      data-coord={key}
                      rowSpan={span?.rowSpan && span.rowSpan > 1 ? span.rowSpan : undefined}
                      colSpan={span?.colSpan && span.colSpan > 1 ? span.colSpan : undefined}
                      data-merged={span ? 'true' : undefined}
                      data-picked={isPicked(ri, ci) ? 'true' : undefined}
                      style={{
                        background: bg,
                        textAlign: align?.h,
                        verticalAlign: align?.v,
                      }}
                    >
                      {mobile ? <MobileCell html={cell} /> : <Cell
                        html={cell}
                        coord={key}
                        picked={isPicked(ri, ci)}
                        align={align}
                        readOnly={isReadOnly}
                        onChange={(html) => setCell(ri, ci, html)}
                        onActivate={(event) => {
                          if (isReadOnly) return;
                          setIsActive(true);
                          // Focus follows a click; it must not shift the rectangle.
                          if (event.type !== 'pointerdown') return;
                          const next = { r: ri, c: ci };
                          const withShift = 'shiftKey' in event && event.shiftKey;
                          if (withShift) {
                            setCellFocus(next);
                          } else {
                            setAnchor(next);
                            setCellFocus(next);
                          }
                        }}
                        onStartPick={(event) => { if (!isReadOnly) startPickDrag(event, ri, ci); }}
                        onKeyDown={(event) => { if (!isReadOnly) handleCellKeyDown(event, ri, ci); }}
                      />}
                    </Tag>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
  );

  if (mobile) {
    return (
      <div className="mobile-table-block" ref={wrapRef} data-active={!isReadOnly && isActive ? 'true' : undefined}>
        {!isReadOnly && isActive && mobileTable && <MobileTableChrome frameRef={wrapRef} table={mobileTable} grip={mobileGrip}
          onGrip={setMobileGrip} onAction={applyMobileTool} revision={table} fill={isUniformMobileFill ? mobileFill : undefined} border={table.border}
          header={Boolean(table.header)} styleState={readTableDataStyle(table)} canMerge={canMergeMobile} canSplit={mobileSpans.length > 0} canDelete={Boolean(onDeleteTable)} />}

        <div ref={mobileEditorRef} className="table-wrap mobile-table-editable" contentEditable={!isReadOnly} suppressContentEditableWarning spellCheck={false}
          aria-label="编辑表格"
           onPointerDown={() => { mobilePointerAt.current = performance.now(); setMobileGrip(null); }}
          onFocus={(event) => {
            if (performance.now() - mobilePointerAt.current < 750) return;
            const host = event.currentTarget;
            // When Tab or the app focuses the host itself, establish an
            // insertion point only if the caller/native action didn't do so.
            queueMicrotask(() => {
              if (document.activeElement === host && !mobileSelectionCell()) focusMobileCell(anchor, true, false);
            });
          }}
          onBlur={(event) => {
            if (event.relatedTarget instanceof Node && wrapRef.current?.contains(event.relatedTarget)) return;
             setIsActive(false);
             setMobileGrip(null);
          }}
          onClick={(event) => {
            mobilePointerAt.current = -Infinity;
            followCellLink(event, {
              mobile: true,
              readOnly: isReadOnly,
              onMobileLinkTap: (anchor) => {
                const rect = anchor.getBoundingClientRect();
                const internal = resolveInternalLinkTarget(anchor);
                const href = internal ? (anchor.getAttribute('href') ?? '') : (externalHref(anchor) ?? anchor.getAttribute('href') ?? '');
                const bubbleWidth = internal ? 188 : 232;
                const bubbleHeight = 86;
                const x = Math.max(12, Math.min(rect.left, window.innerWidth - bubbleWidth - 12));
                const preferBelow = rect.bottom + 8 + bubbleHeight <= window.innerHeight - 16;
                const y = preferBelow
                  ? Math.max(12, rect.bottom + 8)
                  : Math.max(12, rect.top - bubbleHeight - 8);
                setMobileLinkBubble({
                  anchor,
                  x,
                  y,
                  href,
                  text: anchor.textContent ?? '',
                  isInternal: Boolean(internal),
                });
              },
            });
            if (event.defaultPrevented) return;
            const target = event.target instanceof Element ? event.target.closest('[data-coord]') : null;
            const cell = target?.querySelector<HTMLElement>(':scope > .cell-editable') ?? null;
             const coord = mobileCellCoord(cell);
             if (coord) setIsActive(true);
            const selection = window.getSelection();
            const nativeCell = mobileSelectionCell();
            // Native touch already positioned the caret in populated cells.
            // Chromium can instead leave it at the table boundary on a truly
            // empty or padded cell; only repair that missing caret.
            if (coord && nativeCell !== cell && (selection?.isCollapsed
              || (!nativeCell && !mobileCellContaining(event.currentTarget, selection?.anchorNode ?? null)))) {
              focusMobileCell(coord, false, false);
            }
          }}
           onInput={() => {
             setMobileGrip(null);
            saveMobileCell(mobileInputCell.current ?? composingCell.current ?? mobileSelectionCell());
            mobileInputCell.current = null;
          }}
          onCompositionStart={() => { composingCell.current = mobileSelectionCell(); }}
          onCompositionEnd={() => {
            saveMobileCell(composingCell.current ?? mobileSelectionCell());
            composingCell.current = null;
          }}
          onPaste={(event) => {
            const selection = window.getSelection();
            const cell = mobileSelectionCell();
            if (!cell || (selection?.anchorNode && !cell.contains(selection.anchorNode))) {
              event.preventDefault();
              return;
            }
            const html = event.clipboardData.getData('text/html');
            if (/<table\b/i.test(html)) {
              // Grid fragments belong in the cell as text, not as nested React-owned tables.
              event.preventDefault();
              const pasted = new DOMParser().parseFromString(html, 'text/html');
              const text = event.clipboardData.getData('text/plain') || Array.from(pasted.querySelectorAll('tr'), (row) =>
                Array.from(row.children, (child) => child.textContent ?? '').join('\t')).join('\n');
              document.execCommand('insertText', false, text);
              return;
            }
            handleSmartPaste(event);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || composingCell.current) return;
             if (event.key === 'Escape' && mobileGrip) {
              event.preventDefault();
              event.stopPropagation();
               setMobileGrip(null);
              return;
            }
             if (event.key !== 'Tab' || event.ctrlKey || event.metaKey) return;
             setMobileGrip(null);
            const coord = mobileCellCoord(mobileSelectionCell());
            const target = coord && nextCell(coord.r, coord.c, !event.shiftKey);
            if (!target) return; // Tab can leave the editor at either edge.
            event.preventDefault();
            event.stopPropagation();
            focusMobileCell(target);
          }}
        >
          {grid}
        </div>
        {mobileLinkBubble && createPortal(
          <>
            <div
              className="menu-scrim text-selection-menu-scrim"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setMobileLinkBubble(null)}
            />
            <div
              className="context-menu text-selection-menu link-context-menu is-mobile-bubble"
              role="menu"
              aria-label="链接操作"
              style={{ position: 'fixed', left: mobileLinkBubble.x, top: mobileLinkBubble.y, right: 'auto' }}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.preventDefault()}
            >
              <div className="mobile-link-bubble-url" title={mobileLinkBubble.isInternal ? mobileLinkBubble.text : mobileLinkBubble.href}>
                {mobileLinkBubble.isInternal ? (mobileLinkBubble.text.trim() || '内部页面链接') : mobileLinkBubble.href}
              </div>
              <div className="mobile-link-bubble-actions">
                <button
                  className="menu-item"
                  onClick={() => {
                    if (mobileLinkBubble.isInternal) {
                      const target = resolveInternalLinkTarget(mobileLinkBubble.anchor);
                      const store = useStore.getState();
                      if (target && store.pages.some((p) => p.id === target.pageId)) {
                        store.selectPage(target.pageId);
                        scrollToInternalAnchor(target.anchorId, target.blockId);
                      } else {
                        store.notify('链接目标页面已被删除');
                      }
                    } else {
                      const href = externalHref(mobileLinkBubble.anchor);
                      if (href) {
                        void openExternalUrl(href).then((ok) => {
                          if (!ok) useStore.getState().notify('无法打开外部链接，请检查系统默认浏览器设置');
                        });
                      }
                    }
                    setMobileLinkBubble(null);
                  }}
                >
                  <FluentIcon icon={Open24Regular} size={13} /> 打开
                </button>
                {!mobileLinkBubble.isInternal && (
                  <button
                    className="menu-item"
                    onClick={() => {
                      if (mobileLinkBubble.href) {
                        void navigator.clipboard?.writeText(mobileLinkBubble.href)
                          .then(() => useStore.getState().notify('链接地址已复制'))
                          .catch(() => {});
                      }
                      setMobileLinkBubble(null);
                    }}
                  >
                    <FluentIcon icon={Copy24Regular} size={13} /> 复制
                  </button>
                )}
                <button
                  className="menu-item danger"
                  onClick={() => {
                    const cell = mobileLinkBubble.anchor.closest<HTMLElement>('.cell-editable');
                    const frag = document.createDocumentFragment();
                    while (mobileLinkBubble.anchor.firstChild) frag.appendChild(mobileLinkBubble.anchor.firstChild);
                    mobileLinkBubble.anchor.replaceWith(frag);
                    if (cell) saveMobileCell(cell);
                    setMobileLinkBubble(null);
                  }}
                >
                  <FluentIcon icon={LinkDismiss24Regular} size={13} /> 取消链接
                </button>
              </div>
            </div>
          </>,
          document.body,
        )}
      </div>
    );
  }

  return (
    <div
      className="table-wrap"
      ref={wrapRef}
      style={{ width: totalWidth }}
      data-active={!isReadOnly && isActive ? 'true' : undefined}
    >
      <div className="table-grid-stage" style={{ position: 'relative' }}>
        {grid}
        {!isReadOnly && (
          <>
            <button
              type="button"
              className="table-edge-add table-edge-add--row"
              contentEditable={false}
              aria-label="在末尾添加一行"
              title="在末尾添加一行"
              style={{ left: 0, right: 0, bottom: -16 }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertRow(rowCount)}
            >
              <span className="table-edge-plus-dot" aria-hidden="true">
                <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <path d="M6 2.5v7M2.5 6h7" />
                </svg>
              </span>
            </button>
            <button
              type="button"
              className="table-edge-add table-edge-add--col"
              contentEditable={false}
              aria-label="在末尾添加一列"
              title="在末尾添加一列"
              style={{ top: 0, bottom: 0, right: -16 }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertColumn(colCount)}
            >
              <span className="table-edge-plus-dot" aria-hidden="true">
                <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <path d="M6 2.5v7M2.5 6h7" />
                </svg>
              </span>
            </button>
          </>
        )}
      </div>

      {!isReadOnly && (
        <div className="table-exit-bar" contentEditable={false} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 18, fontSize: 11, color: 'var(--muted)' }}>
          <span>Tab 下一格（末格加行）· Ctrl+Tab 或 Esc 离开表格</span>
          <button
            type="button"
            className="btn compact"
            aria-label="离开表格"
            title="离开表格并在下方插入段落 (Ctrl+Tab 或 Esc)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              window.getSelection()?.removeAllRanges();
              insertParagraphNear('below');
            }}
          >
            <FluentIcon icon={ArrowEnterLeft24Regular} size={13} /> 离开表格
          </button>
        </div>
      )}
      {!isReadOnly && regionStats && regionStats.nonEmptyCount > 0 && (
        <div className="table-selection-stats" contentEditable={false} onMouseDown={(e) => e.preventDefault()}>
          <span className="table-stat-chip">非空 {regionStats.nonEmptyCount}</span>
          {regionStats.numericCount > 0 && (
            <>
              <span className="table-stat-chip">求和 <strong>{formatStatNumber(regionStats.sum)}</strong></span>
              <span className="table-stat-chip">均值 <strong>{formatStatNumber(regionStats.avg)}</strong></span>
              <button type="button" className="table-stat-write" title="将求和写入选区下方单元格" onClick={() => writeStatResult('sum')}>写入和</button>
              <button type="button" className="table-stat-write" title="将平均值写入选区下方单元格" onClick={() => writeStatResult('avg')}>写入均</button>
            </>
          )}
        </div>
      )}

      {!isReadOnly && frameBox && (
        <div
          className="table-region-frame"
          style={{
            left: frameBox.x,
            top: frameBox.y,
            width: frameBox.w,
            height: frameBox.h,
          }}
        />
      )}

      {!isReadOnly && (
        <div className="col-resizers" contentEditable={false}>
          {offsets.map((left, i) => (
            <div
              key={i}
              className="col-resizer"
              style={{ left: left + widths[i] - 3 }}
              onPointerDown={(e) => startColResize(e, i)}
            />
          ))}
        </div>
      )}

      {!isReadOnly && (
        <TableBlockToolbar
          toolbarRef={toolbarRef}
          table={table}
          anchor={anchor}
        cellFocus={cellFocus}
        region={region}
        regionSize={regionSize}
        rowCount={rowCount}
        colCount={colCount}
        rowAbove={rowAbove}
        rowBelow={rowBelow}
        columnLeft={columnLeft}
        columnRight={columnRight}
        fillColor={fillColor}
        cellAlign={cellAlign}
        colorAnchor={colorAnchor}
        alignAnchor={alignAnchor}
        borderAnchor={borderAnchor}
        colorPickerOpen={colorPickerOpen}
        setColorPickerOpen={setColorPickerOpen}
        alignPickerOpen={alignPickerOpen}
        setAlignPickerOpen={setAlignPickerOpen}
        borderPickerOpen={borderPickerOpen}
        setBorderPickerOpen={setBorderPickerOpen}
        copyWholeTable={copyWholeTable}
        sortByColumn={sortByColumn}
        insertRow={insertRow}
        insertColumn={insertColumn}
        removeSelectedRows={removeSelectedRows}
        removeSelectedColumns={removeSelectedColumns}
        nudgeRowHeight={nudgeRowHeight}
        mergeRegion={() => mergeRegion()}
        splitCell={splitCell}
        paintCell={paintCell}
        clearCellFormat={() => ribbonActions.current('clearFormat')}
        setCellAlign={setCellAlign}
        setBorder={setBorder}
        styleState={readTableDataStyle(table)}
        onSelectStylePreset={applyStylePreset}
        toggleHeader={toggleHeader}
        toggleBandedRows={toggleBandedRows}
        toggleFirstCol={toggleFirstCol}
        onDeleteTable={onDeleteTable}
      />
      )}
    </div>
  );
}
