import { dispatchStructuralInput, placeCaretAfterTodo, TODO_MARKER_SELECTOR } from '../../todoMarker';

export const MOBILE_TABLE_WRAPPER = '[data-mobile-inline-table-scroll]';
const STRUCTURE = `table, img, figure, pre, hr, blockquote, .callout-box, .toggle-box, ${MOBILE_TABLE_WRAPPER}`;
const LINE = 'p, h1, h2, h3, h4, h5, h6';
const BOX_BODY = `td, th, li, blockquote, .callout-body, .toggle-content, [contenteditable="true"]`;
const EDITABLE_LINE = `${LINE}, div:not(.callout-box, .callout-head, .callout-body, .toggle-box, .toggle-summary, .toggle-content, ${MOBILE_TABLE_WRAPPER})`;

export function emptyTextParagraph() {
  const p = document.createElement('p');
  p.append(document.createElement('br'));
  return p;
}

function edgeContent(container: Node, end: boolean): Node | null {
  const nodes = Array.from(container.childNodes);
  if (end) nodes.reverse();
  return nodes.find((node) => node instanceof Element || (node instanceof Text && /[^\s\u200b]/.test(node.data))) ?? null;
}

function edgeLeaf(node: Node, end: boolean): Node {
  if (!(node instanceof Element) || node.matches(`${STRUCTURE}, ${TODO_MARKER_SELECTOR}, [contenteditable="false"]`)) return node;
  const child = edgeContent(node, end);
  return child && !(child instanceof HTMLBRElement) ? edgeLeaf(child, end) : node;
}

function focusEdge(host: HTMLElement, target: Node, end: boolean) {
  host.focus({ preventScroll: true });
  const leaf = edgeLeaf(target, end);
  if (leaf instanceof HTMLElement && leaf.matches(TODO_MARKER_SELECTOR)) {
    placeCaretAfterTodo(leaf, false);
  } else {
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(!end);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
}

function isStructureEdge(target: Node, end: boolean) {
  const edge = edgeLeaf(target, end);
  return edge instanceof Element && edge.matches(`${STRUCTURE}, [contenteditable="false"]`) && !edge.matches(TODO_MARKER_SELECTOR);
}

/** Focus an existing editable edge, or create an outside paragraph next to an atom. */
export function focusTextBlockEdge(host: HTMLElement, edge: 'start' | 'end') {
  if (!host.isContentEditable) return;
  const end = edge === 'end';
  let target = edgeContent(host, end);
  if (target && !isStructureEdge(target, end)) {
    focusEdge(host, target instanceof HTMLBRElement ? host : target, end);
    return;
  }
  target = emptyTextParagraph();
  if (end) host.append(target);
  else host.prepend(target);
  focusEdge(host, target, false);
  dispatchStructuralInput(host);
}

/** Continue in the next paragraph; an image inside a line doesn't split that line. */
export function continueBelowInlineStructure(host: HTMLElement, structure: HTMLElement) {
  if (!host.contains(structure)) return false;
  let line: HTMLElement | null = null;
  if (structure instanceof HTMLImageElement) {
    const boundary = structure.closest<HTMLElement>(BOX_BODY);
    const candidate = structure.closest<HTMLElement>(`${EDITABLE_LINE}, figure`);
    if (candidate && candidate !== boundary && boundary?.contains(candidate)) {
      line = candidate;
    } else if (boundary) {
      // Older content can contain a picture inside inline formatting, without
      // a paragraph. Put the next paragraph beside the run, never in a span.
      let run: HTMLElement = structure;
      while (run.parentElement && run.parentElement !== boundary) run = run.parentElement;
      line = run;
    }
  }
  const tableWrap = structure instanceof HTMLTableElement && structure.parentElement?.matches(MOBILE_TABLE_WRAPPER) ? structure.parentElement : null;
  const anchor = tableWrap ?? (line && host.contains(line) ? line : structure);
  let next = anchor.nextSibling;
  while (next instanceof Text && !/[^\s\u200b]/.test(next.data)) next = next.nextSibling;
  if (next instanceof HTMLElement && next.matches(EDITABLE_LINE) && !isStructureEdge(next, false)) {
    focusEdge(host, next, false);
    return false;
  }
  const fresh = emptyTextParagraph();
  anchor.after(fresh);
  focusEdge(host, fresh, false);
  return true;
}

/** Remove only the requested DOM atom. Keep siblings/outer paragraph in place. */
export function removeInlineStructure(host: HTMLElement, structure: HTMLElement) {
  if (structure instanceof HTMLTableElement && structure.parentElement?.matches(MOBILE_TABLE_WRAPPER)) {
    structure = structure.parentElement;
  }
  const parent = structure.parentElement;
  if (!parent || !host.contains(structure)) return;
  if (structure instanceof HTMLImageElement && parent !== host) {
    const offset = Array.from(parent.childNodes).indexOf(structure);
    structure.remove();
    if (!parent.hasChildNodes()) parent.append(document.createElement('br'));
    host.focus({ preventScroll: true });
    window.getSelection()?.collapse(parent, Math.min(offset, parent.childNodes.length));
    return;
  }

  const next = structure.nextElementSibling;
  const previous = structure.previousElementSibling;
  if (next?.matches(EDITABLE_LINE) && !isStructureEdge(next, false)) {
    structure.remove();
    focusEdge(host, next, false);
  } else if (previous?.matches(EDITABLE_LINE) && !isStructureEdge(previous, true)) {
    structure.remove();
    focusEdge(host, previous, true);
  } else {
    const fresh = emptyTextParagraph();
    structure.replaceWith(fresh);
    focusEdge(host, fresh, false);
  }
}
