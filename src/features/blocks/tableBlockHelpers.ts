import type React from 'react';
import { useStore } from '../../store';
import { externalHref, isLinkClickSuppressedBySelection, resolveInternalLinkTarget, scrollToInternalAnchor } from '../../links';
import { openExternalUrl } from '../../platform';
import type { CellCoord } from './tableBlockGeometry';
export {
  expandTableRegionForSpans,
  normaliseRegion,
  removeMobileTableAxis,
  shiftCellMap,
  type CellCoord,
  type CellRegion,
} from './tableBlockGeometry';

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
