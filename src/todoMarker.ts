/** The editable anchor is outside the atomic checkbox and is never task text. */
const CARET_ANCHOR = '\u200b';
export const TODO_MARKER_SELECTOR = 'span.todo';
export const STRUCTURAL_INPUT = 'mynote:structural-input';

const LINE_SELECTOR = 'p, div, li, h1, h2, h3, h4, h5, h6, td, th, blockquote';

export function todoMarkerHtml(checked = false): string {
  return `<span class="todo" data-checked="${checked}" contenteditable="false"></span>${CARET_ANCHOR}`;
}

export function createTodoMarker(checked = false): HTMLSpanElement {
  const marker = document.createElement('span');
  marker.className = 'todo';
  marker.dataset.checked = String(checked);
  marker.contentEditable = 'false';
  return marker;
}

export function dispatchStructuralInput(host: HTMLElement) {
  host.dispatchEvent(new CustomEvent('input', { bubbles: true, detail: STRUCTURAL_INPUT }));
}

/** Upgrade legacy markers in place, without replacing live selection nodes. */
export function normalizeTodoMarkers(host: HTMLElement, accessible = true) {
  host.querySelectorAll<HTMLSpanElement>(TODO_MARKER_SELECTOR).forEach((marker) => {
    const checked = String(marker.dataset.checked === 'true');
    if (marker.dataset.checked !== checked) marker.dataset.checked = checked;
    if (marker.contentEditable !== 'false') marker.contentEditable = 'false';
    if (marker.childNodes.length) marker.after(...Array.from(marker.childNodes));
    const next = marker.nextSibling;
    if (!(next instanceof Text) || !next.length) marker.after(document.createTextNode(CARET_ANCHOR));
    if (!accessible) return;
    if (marker.getAttribute('role') !== 'checkbox') marker.setAttribute('role', 'checkbox');
    if (marker.getAttribute('aria-checked') !== checked) marker.setAttribute('aria-checked', checked);
    if (!marker.hasAttribute('aria-label')) marker.setAttribute('aria-label', '待办事项');
    if (marker.tabIndex !== 0) marker.tabIndex = 0;
  });
}

export function placeCaretAfterTodo(marker: HTMLElement, ensureAnchor = true): boolean {
  const selection = window.getSelection();
  if (!selection || !marker.isConnected) return false;
  let next = marker.nextSibling;
  if (ensureAnchor && (!(next instanceof Text) || !next.length)) {
    next = document.createTextNode(CARET_ANCHOR);
    marker.after(next);
  }
  const caret = document.createRange();
  if (next instanceof Text) caret.setStart(next, /^\u200b*/.exec(next.data)?.[0].length ?? 0);
  else caret.setStartAfter(marker);
  caret.collapse(true);
  selection.removeAllRanges();
  selection.addRange(caret);
  return true;
}

function lineForNode(host: HTMLElement, node: Node) {
  const element = node instanceof Element ? node : node.parentElement;
  const line = element?.closest<HTMLElement>(LINE_SELECTOR);
  return line && host.contains(line) ? line : host;
}

export function todoInLine(host: HTMLElement, node: Node): HTMLElement | null {
  const line = lineForNode(host, node);
  return Array.from(line.querySelectorAll<HTMLElement>(TODO_MARKER_SELECTOR))
    .find((marker) => lineForNode(host, marker) === line) ?? null;
}

export function removeTodoMarker(marker: HTMLElement): boolean {
  const parent = marker.parentNode;
  if (!parent) return false;
  const next = marker.nextSibling;
  const caret = document.createRange();
  caret.setStartBefore(marker);
  caret.collapse(true);
  marker.remove();
  if (next instanceof Text) {
    const length = /^\u200b+/.exec(next.data)?.[0].length ?? 0;
    if (length) next.deleteData(0, length);
    if (!next.length) next.remove();
    else caret.setStart(next, 0);
  }
  if (parent instanceof HTMLElement && !parent.hasChildNodes()) parent.append(document.createElement('br'));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(caret);
  return true;
}

export function todoImmediatelyBeforeCaret(host: HTMLElement): HTMLElement | null {
  const selection = window.getSelection();
  const caret = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!caret?.collapsed || !host.contains(caret.startContainer)) return null;

  const line = lineForNode(host, caret.startContainer);
  const atElement = caret.startContainer instanceof Element ? caret.startContainer : caret.startContainer.parentElement;
  const insideTodo = atElement?.closest<HTMLElement>(TODO_MARKER_SELECTOR);
  if (insideTodo && host.contains(insideTodo)) return insideTodo;

  const markers = Array.from(line.querySelectorAll<HTMLElement>(TODO_MARKER_SELECTOR)).reverse();
  for (const marker of markers) {
    if (lineForNode(host, marker) !== line) continue;
    const between = document.createRange();
    between.setStartAfter(marker);
    between.collapse(true);
    // Range.setEnd() alone would collapse a reversed range, mistaking a checkbox
    // AFTER the caret for one before it and deleting the wrong marker.
    if (between.compareBoundaryPoints(Range.START_TO_START, caret) > 0) continue;
    between.setEnd(caret.startContainer, caret.startOffset);
    if (between.toString().replace(/\u200b/g, '')) continue;
    if (between.cloneContents().querySelector('br, img, hr, table, .todo, .inline-equation, [contenteditable="false"]')) continue;
    return marker;
  }
  return null;
}

/** Toolbar toggle: change only the marker, preserving words and selected text. */
export function insertTodoMarkerAtLine(host: HTMLElement): boolean {
  if (!host.isContentEditable) return false;
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  if (range && (!host.contains(range.startContainer) || !host.contains(range.endContainer))) return false;
  const line = range ? lineForNode(host, range.startContainer) : host;
  const existing = todoInLine(host, range?.startContainer ?? host);
  if (existing) {
    removeTodoMarker(existing);
  } else {
    const marker = createTodoMarker();
    const anchor = document.createTextNode(CARET_ANCHOR);
    if (line !== host || !range) line.prepend(marker, anchor);
    else {
      range.collapse(true);
      const items = document.createDocumentFragment();
      items.append(marker, anchor);
      range.insertNode(items);
    }
    if (!selection || selection.isCollapsed) placeCaretAfterTodo(marker);
  }
  dispatchStructuralInput(host);
  return true;
}
