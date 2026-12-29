import type React from 'react';
import { useStore } from '../../store';
import { externalHref, isLinkClickSuppressedBySelection, resolveInternalLinkTarget, scrollToInternalAnchor } from '../../links';
import { openExternalUrl } from '../../platform';
import type { TableData } from '../../types';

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

/** Keep surviving spans, content and formatting aligned after a mobile deletion. */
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

export function followCellLink(
  event: React.MouseEvent,
  options?: { mobile?: boolean; readOnly?: boolean; onMobileLinkTap?: (anchor: HTMLAnchorElement) => void },
) {
  const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
  if (!anchor) return;
  if (isLinkClickSuppressedBySelection(anchor)) return;

  const internal = resolveInternalLinkTarget(anchor);
  const external = internal ? null : externalHref(anchor);
  if (!internal && !external) return;

  event.preventDefault();
  if (!options?.mobile && !options?.readOnly && event.altKey) return;

  if (options?.mobile && !options?.readOnly && options.onMobileLinkTap) {
    options.onMobileLinkTap(anchor);
    return;
  }

  const store = useStore.getState();
  if (internal) {
    if (store.pages.some((p) => p.id === internal.pageId)) {
      store.selectPage(internal.pageId);
      scrollToInternalAnchor(internal.anchorId, internal.blockId);
    } else {
      store.notify('链接目标页面已被删除');
    }
    return;
  }
  if (external) {
    void openExternalUrl(external).then((ok) => {
      if (!ok) store.notify('无法打开外部链接，请检查系统默认浏览器设置');
    });
  }
}

export function mobileCellContaining(host: HTMLElement, node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement;
  const cell = element?.closest<HTMLElement>('.cell-editable');
  return cell?.parentElement?.hasAttribute('data-coord') && host.contains(cell) ? cell : null;
}

export function mobileCellCoord(cell: HTMLElement | null): CellCoord | null {
  const coord = cell?.parentElement?.dataset.coord;
  if (!coord) return null;
  const [r, c] = coord.split(':').map(Number);
  return { r, c };
}

export function keepMobileCellVisible(cell: HTMLElement, host: HTMLElement) {
  const bounds = host.getBoundingClientRect();
  const rect = cell.getBoundingClientRect();
  if (rect.left < bounds.left) host.scrollLeft += rect.left - bounds.left;
  else if (rect.right > bounds.right) host.scrollLeft += rect.right - bounds.right;

  const scroller = host.closest<HTMLElement>('.mobile-editor-scroll');
  if (!scroller) return;
  const scrollBounds = scroller.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = Math.max(scrollBounds.top, viewport?.offsetTop ?? 0);
  const bottom = Math.min(scrollBounds.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
  if (rect.top < top + 6 || rect.height + 12 > bottom - top) scroller.scrollTop += rect.top - top - 6;
  else if (rect.bottom > bottom - 6) scroller.scrollTop += rect.bottom - bottom + 6;
}
