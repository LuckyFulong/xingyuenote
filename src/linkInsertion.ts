import { currentEditorRange, editorForRange, exec } from './editor';
import { compareMobileBlocks, planFlowInsertion } from './mobile/mobileFlow';
import { useStore } from './store';

/** Last pointer position over the canvas, in surface coordinates. */
export const canvasPointer = { x: 96, y: 96 };

export interface LinkInsertionTarget {
  pageId: string | null;
  range: Range | null;
  blockId: string | undefined;
  x: number;
  y: number;
}

let pendingLinkTarget: LinkInsertionTarget | null = null;

export function setPendingLinkTarget(target: LinkInsertionTarget | null): void {
  pendingLinkTarget = target;
}

export function consumePendingLinkTarget(): LinkInsertionTarget | null {
  const next = pendingLinkTarget;
  pendingLinkTarget = null;
  return next;
}

export function buildLinkTargetFromRange(
  pageId: string,
  blockId: string,
  range: Range,
): LinkInsertionTarget | null {
  const { currentPageId, blocks } = useStore.getState();
  if (!pageId || pageId !== currentPageId) return null;
  const block = blocks.find((item) => item.id === blockId && item.pageId === pageId);
  if (!block) return null;
  return {
    pageId,
    range: range.cloneRange(),
    blockId: block.id,
    x: block.x,
    y: block.y,
  };
}

function fallbackLinkPosition(pageId: string | null): { x: number; y: number } {
  if (pageId && typeof document !== 'undefined' && document.querySelector('.mobile-app-shell')) {
    const ordered = useStore.getState().blocks
      .filter((item) => item.pageId === pageId)
      .sort(compareMobileBlocks);
    return planFlowInsertion(ordered[ordered.length - 1]);
  }
  return { x: canvasPointer.x, y: canvasPointer.y };
}

export function captureLinkTarget(): LinkInsertionTarget {
  const { currentPageId, blocks } = useStore.getState();
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  const active = document.activeElement;
  const isAllowedFocus = Boolean(
    host && (
      active === host
      || active?.closest('.ribbon, .mobile-toolbar-zone, [data-mobile-toolbar-panel]')
      || (host.closest('.mobile-flow-item') && (!active || active === document.body))
    ),
  );
  const id = host && isAllowedFocus
    ? host.closest<HTMLElement>('[data-block-id]')?.dataset.blockId : undefined;
  const block = blocks.find((item) => item.id === id && item.pageId === currentPageId);
  const fallback = block ? { x: block.x, y: block.y } : fallbackLinkPosition(currentPageId);
  return {
    pageId: currentPageId,
    range: block && range ? range.cloneRange() : null,
    blockId: block?.id,
    x: fallback.x,
    y: fallback.y,
  };
}

export function insertLinkAtTarget(target: LinkInsertionTarget, html: string): boolean {
  const state = useStore.getState();
  if (!target.pageId || target.pageId !== state.currentPageId) return false;
  const { range } = target;
  const host = range && editorForRange(range);
  const selection = window.getSelection();
  if (
    host
    && host.isConnected
    && range
    && selection
    && host.closest<HTMLElement>('[data-block-id]')?.dataset.blockId === target.blockId
  ) {
    host.focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
    if (exec('insertHTML', html)) return true;
    try {
      const liveRange = selection.rangeCount ? selection.getRangeAt(0) : range;
      const fragment = liveRange.createContextualFragment(html);
      const lastInserted = fragment.lastChild;
      liveRange.deleteContents();
      liveRange.insertNode(fragment);
      if (lastInserted) {
        const after = document.createRange();
        after.setStartAfter(lastInserted);
        after.collapse(true);
        selection.removeAllRanges();
        selection.addRange(after);
      }
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    } catch {
      /* fall through to creating a text block below */
    }
  }
  const isMobile = typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell'));
  state.addTextBlock(target.pageId, target.x, target.y, html, isMobile ? { precisePosition: true } : undefined);
  return true;
}
