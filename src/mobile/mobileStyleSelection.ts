import { clearBlockFontSizeOverrides, currentEditorRange, editorForRange, exec, setStyleWithCSS } from '../editor';
import { useStore } from '../store';
import type { FlowInsertionAnchor } from './mobileFlow';

export const MOBILE_TEXT_EDITOR = '.mobile-flow-item .block-editable[contenteditable="true"]';
export const IME_TARGET = 'input:not([type="color"]), textarea, [contenteditable="true"]';

type Point = { node: Node; offset: number; position: number; side: 'left' | 'right' };

export type StyleSelection = {
  pageId: string;
  blockId: string;
  host: HTMLElement;
  start: Point;
  end: Point;
  collapsed: boolean;
  backward: boolean;
};

// Count hard breaks and inline objects as one unit. Plain text offsets alone
// would make several consecutive empty paragraphs indistinguishable.
const ATOMIC = 'br, hr, img, [contenteditable="false"]';
function length(node: Node): number {
  if (node instanceof Text) return node.length;
  if (!(node instanceof Element)) return 0;
  if (node.matches(ATOMIC)) return 1;
  return Array.from(node.childNodes).reduce((total, child) => total + length(child), 0);
}

function logicalPosition(host: HTMLElement, node: Node, offset: number): number {
  let position = node instanceof Text ? offset : Array.from(node.childNodes).slice(0, offset).reduce((sum, child) => sum + length(child), 0);
  for (let current: Node | null = node; current && current !== host; current = current.parentNode) {
    for (let previous = current.previousSibling; previous; previous = previous.previousSibling) position += length(previous);
  }
  return position;
}

function point(host: HTMLElement, node: Node, offset: number): Point {
  return {
    node, offset,
    position: logicalPosition(host, node, offset),
    side: offset === 0 ? 'right' : 'left',
  };
}

function pointAtPosition(host: HTMLElement, position: number, side: Point['side']): [Node, number] {
  let remaining = position;
  let tail: [Node, number] = [host, 0];
  const descend = (parent: Element): [Node, number] | undefined => {
    for (let i = 0; i < parent.childNodes.length; i += 1) {
      const node = parent.childNodes[i];
      if (node instanceof Text && node.length) {
        if (remaining < node.length || (remaining === node.length && side === 'left')) return [node, remaining];
        remaining -= node.length;
        tail = [node, node.length];
      } else if (node instanceof Element) {
        if (node.matches(ATOMIC)) {
          if (remaining === 0) return [parent, i];
          remaining -= 1;
          tail = [parent, i + 1];
          if (remaining === 0 && side === 'left') return tail;
        } else {
          const found = descend(node);
          if (found) return found;
        }
      }
    }
  };
  return descend(host) ?? tail;
}

function matchesHost(host: HTMLElement, pageId: string, blockId: string, shell: Element | null): boolean {
  return Boolean(shell?.contains(host) && host.isConnected && host.matches(MOBILE_TEXT_EDITOR)
    && !host.closest('[inert]') && host.closest('.mobile-flow-item')?.getAttribute('data-block-id') === blockId
    && useStore.getState().currentPageId === pageId);
}

export function usableStyleSelection(saved: StyleSelection | null, pageId: string, shell: Element | null): saved is StyleSelection {
  return Boolean(saved && saved.pageId === pageId && matchesHost(saved.host, pageId, saved.blockId, shell));
}

export function captureStyleSelection(pageId: string, shell: Element | null, fallbackHost?: HTMLElement): StyleSelection | null {
  const selection = window.getSelection();
  let range = currentEditorRange();
  const host = fallbackHost ?? (range && editorForRange(range));
  const blockId = host?.closest('.mobile-flow-item')?.getAttribute('data-block-id');
  if (!host || !blockId || !matchesHost(host, pageId, blockId, shell)) return null;
  if (!range || editorForRange(range) !== host) {
    // A newly focused empty editor may have no Selection yet.
    if (!fallbackHost) return null;
    range = document.createRange();
    range.selectNodeContents(host);
    range.collapse(true);
  }
  return {
    pageId, blockId, host,
    start: point(host, range.startContainer, range.startOffset),
    end: point(host, range.endContainer, range.endOffset),
    collapsed: range.collapsed,
    backward: !range.collapsed && selection?.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset,
  };
}

function resolve(host: HTMLElement, endpoint: Point): [Node, number] {
  const { node, offset } = endpoint;
  if (host.contains(node) && offset <= (node instanceof Text ? node.length : node.childNodes.length)
    && logicalPosition(host, node, offset) === endpoint.position) return [node, offset];
  return pointAtPosition(host, endpoint.position, endpoint.side);
}

function placeSelection(saved: StyleSelection): boolean {
  const selection = window.getSelection();
  if (!selection) return false;
  const [start, startOffset] = resolve(saved.host, saved.start);
  const [end, endOffset] = saved.collapsed ? [start, startOffset] : resolve(saved.host, saved.end);
  try {
    const [anchor, anchorOffset, focus, focusOffset] = saved.backward
      ? [end, endOffset, start, startOffset] as const
      : [start, startOffset, end, endOffset] as const;
    if (selection.anchorNode !== anchor || selection.anchorOffset !== anchorOffset
      || selection.focusNode !== focus || selection.focusOffset !== focusOffset) {
      selection.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
    }
    const range = currentEditorRange();
    return Boolean(range && editorForRange(range) === saved.host);
  } catch {
    return false;
  }
}

export function scrollStyleSelectionIntoView(saved: StyleSelection | null, pageId: string, shell: Element | null): void {
  if (!usableStyleSelection(saved, pageId, shell)) return;
  const [node] = resolve(saved.host, saved.start);
  const target = (node instanceof Element ? node : node.parentElement)?.closest('p, h1, h2, h3, h4, h5, h6, li, blockquote, div') ?? saved.host;
  const element = target instanceof HTMLElement && saved.host.contains(target) ? target : saved.host;
  const scroller = saved.host.closest<HTMLElement>('.mobile-editor-scroll');
  if (!scroller) {
    element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  const styles = getComputedStyle(document.documentElement);
  const safeTop = Number.parseFloat(styles.getPropertyValue('--android-safe-top')) || 0;
  const safeBottom = Number.parseFloat(styles.getPropertyValue('--android-safe-bottom')) || 0;
  const searchOpen = Boolean(saved.host.closest('.mobile-editor-stage.has-innote-search'));
  const topLimit = scrollerRect.top + safeTop + (searchOpen ? 152 : 104);
  const bottomLimit = scrollerRect.bottom - safeBottom - 48;
  let delta = 0;
  if (rect.top < topLimit) delta = rect.top - topLimit;
  else if (rect.bottom > bottomLimit) delta = rect.bottom - bottomLimit;
  if (Math.abs(delta) > 1) scroller.scrollBy({ top: delta, behavior: 'smooth' });
}

type BlockTag = 'p' | 'h1' | 'h2' | 'h3' | 'h4';

function topLevelBlock(host: HTMLElement, node: Node, offset: number): HTMLElement | null {
  let el: Element | null = node instanceof Element ? node : node.parentElement;
  if (el === host) {
    const index = Math.min(offset, Math.max(0, host.childNodes.length - 1));
    const child = host.childNodes[index];
    el = child instanceof Element ? child : child?.parentElement ?? null;
  }
  const block = el?.closest<HTMLElement>('p, h1, h2, h3, h4, h5, h6, div, li, blockquote, pre, td, th');
  return block && host.contains(block) ? block : null;
}

function convertibleTopLevelBlock(host: HTMLElement, block: HTMLElement | null): block is HTMLElement {
  return Boolean(
    block
    && block.parentElement === host
    && block.matches('p, h1, h2, h3, h4, h5, h6, div')
    && !block.matches('.callout-box, .toggle-box'),
  );
}

/**
 * Change the paragraph/heading tag of the current selection and verify the result.
 * Android WebViews occasionally report success from execCommand('formatBlock')
 * while leaving the old heading tag in place; this falls back to a safe DOM
 * replacement of the selected top-level blocks with selection restoration.
 */
export function setStyleBlockTag(host: HTMLElement, tag: BlockTag): boolean {
  const before = currentEditorRange();
  if (!before || editorForRange(before) !== host) return false;
  const selection = window.getSelection();
  const savedStart = point(host, before.startContainer, before.startOffset);
  const savedEnd = point(host, before.endContainer, before.endOffset);
  const savedCollapsed = before.collapsed;
  const savedBackward = Boolean(selection && selection.anchorNode === before.endContainer && selection.anchorOffset === before.endOffset);

  const restoreLogicalSelection = () => {
    if (!selection) return;
    try {
      const [sNode, sOffset] = pointAtPosition(host, savedStart.position, savedStart.side);
      const [eNode, eOffset] = savedCollapsed
        ? [sNode, sOffset] as const
        : pointAtPosition(host, savedEnd.position, savedEnd.side);
      const [anchor, anchorOffset, focus, focusOffset] = savedBackward
        ? [eNode, eOffset, sNode, sOffset] as const
        : [sNode, sOffset, eNode, eOffset] as const;
      selection.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
    } catch { /* runStyleCommand will recover the saved selection */ }
  };

  setStyleWithCSS(false);
  const nativeOk = exec('formatBlock', `<${tag}>`);
  const current = currentEditorRange();
  if (current) {
    const startBlock = topLevelBlock(host, current.startContainer, current.startOffset);
    const endBlock = topLevelBlock(host, current.endContainer, current.endOffset);
    const satisfied = Boolean(
      nativeOk
      && startBlock
      && (tag === 'p' ? startBlock.tagName === 'P' : startBlock.tagName === tag.toUpperCase()),
    );
    if (satisfied && startBlock) {
      const touched = new Set<HTMLElement>([startBlock]);
      if (endBlock) touched.add(endBlock);
      if (convertibleTopLevelBlock(host, startBlock) && convertibleTopLevelBlock(host, endBlock)) {
        const sIdx = Array.prototype.indexOf.call(host.children, startBlock);
        const eIdx = Array.prototype.indexOf.call(host.children, endBlock);
        if (sIdx >= 0 && eIdx >= 0) {
          for (let i = Math.min(sIdx, eIdx); i <= Math.max(sIdx, eIdx); i += 1) {
            const child = host.children[i];
            if (child instanceof HTMLElement) touched.add(child);
          }
        }
      }
      if (clearBlockFontSizeOverrides(touched)) {
        restoreLogicalSelection();
        host.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return true;
    }
  }

  const range = currentEditorRange() ?? before;
  const startBlock = topLevelBlock(host, range.startContainer, range.startOffset);
  const endBlock = topLevelBlock(host, range.endContainer, range.endOffset);
  const startChild = convertibleTopLevelBlock(host, startBlock) ? startBlock : null;
  const endChild = convertibleTopLevelBlock(host, endBlock) ? endBlock : startChild;
  const startIndex = startChild ? Array.prototype.indexOf.call(host.children, startChild) : -1;
  const endIndex = endChild ? Array.prototype.indexOf.call(host.children, endChild) : -1;
  if (startIndex < 0 || endIndex < 0) return false;

  let changed = false;
  for (let i = Math.min(startIndex, endIndex); i <= Math.max(startIndex, endIndex); i += 1) {
    const block = host.children[i];
    if (!(block instanceof HTMLElement) || !convertibleTopLevelBlock(host, block)) continue;
    if (block.tagName === tag.toUpperCase()) {
      if (clearBlockFontSizeOverrides([block])) changed = true;
      continue;
    }
    const replacement = document.createElement(tag);
    for (const attr of Array.from(block.attributes)) replacement.setAttribute(attr.name, attr.value);
    while (block.firstChild) replacement.appendChild(block.firstChild);
    if (!replacement.firstChild) replacement.appendChild(document.createElement('br'));
    clearBlockFontSizeOverrides([replacement]);
    block.replaceWith(replacement);
    changed = true;
  }
  if (!changed) return nativeOk;

  restoreLogicalSelection();
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

export function resolveStyleRange(saved: StyleSelection | null, pageId: string, shell: Element | null): Range | null {
  if (!usableStyleSelection(saved, pageId, shell)) return null;
  const [start, startOffset] = resolve(saved.host, saved.start);
  const [end, endOffset] = saved.collapsed ? [start, startOffset] : resolve(saved.host, saved.end);
  try {
    const range = document.createRange();
    range.setStart(start, startOffset);
    range.setEnd(end, endOffset);
    return range;
  } catch {
    return null;
  }
}

export function flowAnchorFromStyleSelection(
  saved: StyleSelection | null,
  pageId: string,
  shell: Element | null,
): FlowInsertionAnchor | undefined {
  const range = resolveStyleRange(saved, pageId, shell);
  if (!saved || !range) return undefined;
  const host = saved.host;
  let anchor: Node = range.startContainer;
  if (anchor === host) {
    const index = Math.min(range.startOffset, Math.max(0, host.childNodes.length - 1));
    const child = host.childNodes[index];
    if (!child) return { blockId: saved.blockId };
    anchor = child;
  }
  let after = anchor;
  while (after.parentNode && after.parentNode !== host) after = after.parentNode;
  if (after.parentNode !== host) return { blockId: saved.blockId };
  return {
    blockId: saved.blockId,
    boundary: { host, after, cursor: range.cloneRange() },
  };
}

export function restoreStyleSelectionFocus(saved: StyleSelection | null, pageId: string, shell: Element | null): boolean {
  if (!usableStyleSelection(saved, pageId, shell)) return false;
  if (saved.host.getAttribute('inputmode') === 'none') {
    saved.host.removeAttribute('inputmode');
  }
  saved.host.focus({ preventScroll: true });
  return placeSelection(saved);
}

export function runStyleCommand(
  saved: StyleSelection, shell: Element | null, command: (host: HTMLElement) => boolean | void,
  preservePosition: boolean, syncStatus: (selection: StyleSelection | null) => void,
) {
  const { host, pageId } = saved;
  const previousFocus = document.activeElement;
  const inputMode = host.getAttribute('inputmode');
  // Chromium may implicitly focus the editing host when Selection is set or
  // execCommand runs. Suppress the Android input connection's keyboard request
  // before touching Selection and release it again only after the host blurs.
  host.setAttribute('inputmode', 'none');
  let next: StyleSelection | null = null;
  try {
    if (!placeSelection(saved)) return null;
    // Some Android WebViews only execute block/list commands reliably when the
    // editing host owns focus; inputmode="none" keeps the IME suppressed meanwhile.
    if (document.activeElement !== host) host.focus({ preventScroll: true });
    if (!placeSelection(saved)) return null;
    if (command(host) === false) return next = saved;
    if (!usableStyleSelection(saved, pageId, shell)) return null;
    next = captureStyleSelection(pageId, shell);
    if (!next || next.host !== host || next.collapsed !== saved.collapsed || (preservePosition
      && (next.start.position !== saved.start.position || next.end.position !== saved.end.position || next.backward !== saved.backward))) {
      // Native block formatting can replace the Selection's DOM endpoints.
      // Recover inside the original editor, never in a newly focused block.
      next = placeSelection(saved) ? captureStyleSelection(pageId, shell) : null;
    }
    return next;
  } finally {
    syncStatus(next);
    const active = document.activeElement;
    if (active instanceof HTMLElement && host.contains(active)) {
      if (previousFocus instanceof HTMLButtonElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
      else active.blur();
    }
    if (inputMode === null) host.removeAttribute('inputmode');
    else host.setAttribute('inputmode', inputMode);
  }
}
