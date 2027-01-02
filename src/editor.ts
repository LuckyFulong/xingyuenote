/** Helpers for driving the contenteditable-based rich text editor. */
import { equationAlignment, makeEquationsStatic, renderStaticEquationElement, setEquationAlignment } from './equation.ts';
import { normalizeInlineAttachmentElement } from './inlineAttachmentDom.ts';
import { normalizeSemanticTag } from './semanticTags.ts';
import { cellPosition, insertTableColumn, insertTableRow, tableGrid, tableRows } from './tableSelection.ts';
import { recalculateInlineTable } from './tableFormula.ts';
import { isValidTableStylePreset } from './tableStyles.ts';
import { normalizeTodoMarkers, TODO_MARKER_SELECTOR } from './todoMarker.ts';
import { appendPasteSource, stripClipboardHtmlHeader } from './pasteSource.ts';
import type { FormatPaintStyle } from './types';

/** Legacy but still universally supported editing primitives. */
export function exec(command: string, value?: string): boolean {
  try {
    return document.execCommand(command, false, value);
  } catch {
    return false;
  }
}

export function queryCmdState(command: string): boolean {
  try {
    return document.queryCommandState(command);
  } catch {
    return false;
  }
}

export function setStyleWithCSS(on: boolean) {
  try {
    document.execCommand('styleWithCSS', false, on ? 'true' : 'false');
  } catch {
    /* noop */
  }
}

const EDITOR = '.block-editable[contenteditable="true"], .cell-editable[contenteditable="true"]';

export function editorForRange(range: Range): HTMLElement | null {
  const start = range.startContainer;
  const host = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>(EDITOR);
  return host?.isConnected && host.contains(range.endContainer) ? host : null;
}

export function currentEditorRange(): Range | null {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  return range && editorForRange(range) ? range : null;
}

function unwrapSpanIfBare(el: HTMLElement | null) {
  if (!el || el.tagName !== 'SPAN') return;
  if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
  if (el.attributes.length === 0) {
    const parent = el.parentNode;
    if (!parent) return;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    el.remove();
  }
}

function styledText(text: Text, styles: Record<string, string>) {
  const entries = Object.entries(styles);
  const hasNonEmpty = entries.some(([, value]) => Boolean(value));
  const clearingColorOnly = !hasNonEmpty && entries.every(([key]) => key === 'color');
  const parent = text.parentElement;
  const reuse = parent?.tagName === 'SPAN' && parent.childNodes.length === 1
    && [...parent.attributes].every(({ name }) => name === 'style');
  if (clearingColorOnly) {
    if (reuse && parent) {
      parent.style.removeProperty('color');
      unwrapSpanIfBare(parent);
    }
    return;
  }
  const span = reuse ? parent : document.createElement('span');
  for (const [key, value] of entries) {
    if (value) span.style.setProperty(key, value);
    else span.style.removeProperty(key);
  }
  if (reuse) return;
  text.replaceWith(span);
  span.append(text);
}

function isEditableText(node: Node, host: HTMLElement): boolean {
  const parent = node.parentElement;
  return Boolean(node.textContent && parent?.closest('[contenteditable]') === host
    && !parent.closest('.inline-equation, script, style'));
}

function editorText(root: HTMLElement, host: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => isEditableText(node, host) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
  });
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

const EDITABLE_BLOCK_SELECTOR = 'p, div, li, h1, h2, h3, h4, h5, h6, blockquote, td, th';

function closestEditableBlock(node: Node, host: HTMLElement): HTMLElement | null {
  let el = node instanceof Element ? node : node.parentElement;
  while (el && el !== host) {
    if (el instanceof HTMLElement && el.matches(EDITABLE_BLOCK_SELECTOR)) return el;
    el = el.parentElement;
  }
  return null;
}

function hasRenderableText(el: HTMLElement): boolean {
  if ((el.textContent ?? '').replace(/\u200b/g, '').trim().length > 0) return true;
  return Boolean(el.querySelector('img, table, .inline-equation, hr'));
}

function applyBlockFontSize(block: HTMLElement, size: string) {
  if (size) block.style.setProperty('font-size', size);
  else block.style.removeProperty('font-size');
  if (!block.getAttribute('style')?.trim()) block.removeAttribute('style');
}

/** Style text runs without reparenting paragraphs, list items or table cells. */
export function applyInlineStyle(styles: Record<string, string>, allowCollapsed = true): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  const sel = window.getSelection();
  if (!range || !host || !sel) return false;
  const fontSize = 'font-size' in styles ? styles['font-size'] : null;

  if (range.collapsed) {
    if (!allowCollapsed || (range.startContainer instanceof Text && !isEditableText(range.startContainer, host))) return false;
    const block = closestEditableBlock(range.startContainer, host) ?? host;
    if (fontSize !== null && !hasRenderableText(block)) applyBlockFontSize(block, fontSize);
    const text = document.createTextNode('\u200b');
    range.insertNode(text);
    styledText(text, styles);
    sel.collapse(text, 1);
  } else {
    const backward = sel.anchorNode === range.endContainer && sel.anchorOffset === range.endOffset;
    const root = range.commonAncestorContainer;
    const textNodes = root instanceof Text ? (isEditableText(root, host) ? [root] : []) : editorText(root as HTMLElement, host);
    const runs = new Map<Text, { start: number; end: number }>();
    for (const text of textNodes) {
      if (!range.intersectsNode(text)) continue;
      const start = range.startContainer === text ? range.startOffset : 0;
      const end = range.endContainer === text ? range.endOffset : text.length;
      if (start < end) runs.set(text, { start, end });
    }
    if (!runs.size) return false;

    const blockFontTargets = new Set<HTMLElement>();
    if (fontSize !== null) {
      const touchedBlocks = new Set<HTMLElement>();
      for (const text of runs.keys()) touchedBlocks.add(closestEditableBlock(text, host) ?? host);
      for (const block of touchedBlocks) {
        const texts = editorText(block, host).filter((node) => (node.textContent ?? '').replace(/\u200b/g, '').trim().length > 0);
        const fullySelected = texts.length > 0 && texts.every((node) => {
          const run = runs.get(node);
          return Boolean(run && run.start === 0 && run.end === node.length);
        });
        if (fullySelected) blockFontTargets.add(block);
      }
    }

    const liftStyleProperty = (cssProp: 'background-color' | 'color') => {
      const previous = new Map<Text, string>();
      const styledAncestor = (el: HTMLElement | null) => {
        for (; el && el !== host; el = el.parentElement) {
          if (cssProp === 'background-color') {
            if (el.tagName === 'SPAN' && el.style.backgroundColor) return el;
          } else if (
            (el.tagName === 'SPAN' && el.style.color)
            || (el.tagName === 'FONT' && el.hasAttribute('color'))
          ) {
            return el;
          }
        }
        return null;
      };
      const readVal = (el: HTMLElement) =>
        cssProp === 'background-color'
          ? el.style.backgroundColor
          : (el.style.color || el.getAttribute('color') || '');

      const ancestors = new Set<HTMLElement>();
      for (const text of runs.keys()) {
        for (let el = styledAncestor(text.parentElement); el; el = styledAncestor(el.parentElement)) ancestors.add(el);
      }
      for (const ancestor of ancestors) {
        for (const text of editorText(ancestor, host)) {
          const nearest = styledAncestor(text.parentElement);
          if (nearest && ancestors.has(nearest)) previous.set(text, readVal(nearest));
        }
      }
      for (const ancestor of ancestors) {
        if (ancestor.tagName === 'FONT' && cssProp === 'color') {
          ancestor.removeAttribute('color');
          const parent = ancestor.parentNode;
          if (parent && ancestor.attributes.length === 0) {
            while (ancestor.firstChild) parent.insertBefore(ancestor.firstChild, ancestor);
            ancestor.remove();
          }
        } else {
          ancestor.style.removeProperty(cssProp);
          unwrapSpanIfBare(ancestor);
        }
      }
      for (const [text, val] of previous) {
        if (!runs.has(text) && val) styledText(text, { [cssProp]: val });
      }
      return previous;
    };

    const prevBg = 'background-color' in styles ? liftStyleProperty('background-color') : new Map<Text, string>();
    const prevColor = 'color' in styles ? liftStyleProperty('color') : new Map<Text, string>();

    const selected: Text[] = [];
    for (const [text, { start, end }] of runs) {
      const oldBg = prevBg.get(text);
      const oldColor = prevColor.get(text);
      if (end < text.length) {
        const tail = text.splitText(end);
        const restore: Record<string, string> = {};
        if (oldBg) restore['background-color'] = oldBg;
        if (oldColor) restore.color = oldColor;
        if (Object.keys(restore).length) styledText(tail, restore);
      }
      const fragment = start ? text.splitText(start) : text;
      if (start) {
        const restore: Record<string, string> = {};
        if (oldBg) restore['background-color'] = oldBg;
        if (oldColor) restore.color = oldColor;
        if (Object.keys(restore).length) styledText(text, restore);
      }
      styledText(fragment, styles);
      selected.push(fragment);
    }
    const first = selected[0], last = selected[selected.length - 1];
    if (backward) sel.setBaseAndExtent(last, last.length, first, 0);
    else sel.setBaseAndExtent(first, 0, last, last.length);
    if (fontSize !== null) {
      for (const block of blockFontTargets) applyBlockFontSize(block, fontSize);
    }
  }

  // This edits the DOM directly, so no `input` event fires on its own and the
  // change would never be saved. Tell the host editor to persist it.
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** Remove inline font-size overrides on heading/paragraph blocks so block-level typography takes effect. */
export function clearBlockFontSizeOverrides(blocks: Iterable<HTMLElement>): boolean {
  let changed = false;
  for (const block of blocks) {
    if (block.style.fontSize) {
      block.style.removeProperty('font-size');
      if (!block.getAttribute('style')?.trim()) block.removeAttribute('style');
      changed = true;
    }
    const styledChildren = Array.from(block.querySelectorAll<HTMLElement>('[style], font[size]'));
    for (const child of styledChildren) {
      if (child.style.fontSize) {
        child.style.removeProperty('font-size');
        changed = true;
      }
      if (child.tagName === 'FONT' && child.hasAttribute('size')) {
        child.removeAttribute('size');
        changed = true;
      }
      if (!child.getAttribute('style')?.trim()) child.removeAttribute('style');
      if (child.tagName === 'SPAN') {
        unwrapSpanIfBare(child);
      } else if (child.tagName === 'FONT' && child.attributes.length === 0) {
        const parent = child.parentNode;
        if (parent) {
          while (child.firstChild) parent.insertBefore(child.firstChild, child);
          child.remove();
        }
      }
    }
  }
  return changed;
}

export function formatBlock(tag: string) {
  setStyleWithCSS(false);
  exec('formatBlock', `<${tag}>`);
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  if (!range || !host) return;
  const blocks = new Set<HTMLElement>();
  const startBlock = closestEditableBlock(range.startContainer, host);
  const endBlock = closestEditableBlock(range.endContainer, host);
  if (startBlock) blocks.add(startBlock);
  if (endBlock) blocks.add(endBlock);
  for (const candidate of Array.from(host.querySelectorAll<HTMLElement>(EDITABLE_BLOCK_SELECTOR))) {
    if (range.intersectsNode(candidate)) blocks.add(candidate);
  }
  if (blocks.size > 0 && clearBlockFontSizeOverrides(blocks)) {
    host.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

/** Toggle blockquote on the active selection/paragraph, even when nested <p> is present. */
export function toggleBlockquote(): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  if (!range || !host) return false;
  const anchorEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const cell = anchorEl?.closest('td, th');
  const rawQuote = anchorEl?.closest('blockquote');
  const quote = rawQuote && (!cell || cell.contains(rawQuote)) ? rawQuote : null;
  if (quote && host.contains(quote)) {
    const sel = window.getSelection();
    const frag = document.createDocumentFragment();
    const children = Array.from(quote.childNodes);
    const hasBlockChildren = children.some(
      (n) => n instanceof Element && /^(P|DIV|H[1-6]|UL|OL|PRE|BLOCKQUOTE)$/i.test(n.tagName),
    );
    let focusTarget: Node | null = null;
    if (hasBlockChildren) {
      for (const child of children) {
        frag.appendChild(child);
        if (!focusTarget) focusTarget = child;
      }
    } else {
      const p = document.createElement('p');
      if (children.length) p.append(...children);
      else p.innerHTML = '<br>';
      frag.appendChild(p);
      focusTarget = p;
    }
    quote.replaceWith(frag);
    if (sel && focusTarget) {
      const next = document.createRange();
      next.selectNodeContents(focusTarget);
      next.collapse(false);
      sel.removeAllRanges();
      sel.addRange(next);
    }
    host.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  formatBlock('blockquote');
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

const HTML_TO_TEXT_DOC = typeof DOMParser !== 'undefined' ? new DOMParser() : null;

/** Strip markup down to searchable plain text. */
export function htmlToText(html: string): string {
  if (!html) return '';
  if (!HTML_TO_TEXT_DOC) return html.replace(/<[^>]*>/g, ' ');
  const doc = HTML_TO_TEXT_DOC.parseFromString(html, 'text/html');
  return (doc.body.textContent || '').replace(/\u200b/g, '');
}

export function isVisuallyEmpty(html: string): boolean {
  if (!html) return true;
  if (
    /<(img|hr|table|iframe|video|pre)/i.test(html)
    || /class="[^"]*(?:inline-equation|todo|semantic-tag|callout-box|toggle-box|code-block)/.test(html)
  ) {
    return false;
  }
  return htmlToText(html).replace(/\u00a0/g, ' ').trim() === '';
}

/**
 * Chrome's `insertUnorderedList` can leave `<p><ul>…</ul></p>` behind. That is
 * invalid block nesting: the next load re-parses it and inserts empty
 * paragraphs, moving the whole box. Lift lists out before storing the HTML.
 */
export function normalizeListNesting(root: HTMLElement): boolean {
  let changed = false;
  for (const list of Array.from(root.querySelectorAll<HTMLElement>('p > ul, p > ol'))) {
    const paragraph = list.parentElement;
    if (!paragraph) continue;
    const outsideText = Array.from(paragraph.childNodes)
      .filter((node) => node !== list)
      .map((node) => node.textContent ?? '')
      .join('')
      .replace(/\u200B/g, '')
      .trim();
    if (!outsideText && paragraph.children.length === 1) paragraph.replaceWith(list);
    else paragraph.insertAdjacentElement('afterend', list);
    changed = true;
  }
  return changed;
}

export const BLOCK_INDENT_STEP = 40;
const INDENT_LINE_SELECTOR = 'p, div, h1, h2, h3, h4, h5, h6, blockquote';

interface SavedDomSelection {
  anchorNode: Node;
  anchorOffset: number;
  focusNode: Node;
  focusOffset: number;
}

function saveDomSelection(): SavedDomSelection | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.anchorNode || !selection.focusNode) return null;
  return {
    anchorNode: selection.anchorNode,
    anchorOffset: selection.anchorOffset,
    focusNode: selection.focusNode,
    focusOffset: selection.focusOffset,
  };
}

function restoreDomSelection(saved: SavedDomSelection | null) {
  if (!saved?.anchorNode.isConnected || !saved.focusNode.isConnected) return;
  const clamp = (node: Node, offset: number) =>
    Math.min(offset, node.nodeType === Node.TEXT_NODE ? (node.textContent?.length ?? 0) : node.childNodes.length);
  try {
    window.getSelection()?.setBaseAndExtent(
      saved.anchorNode,
      clamp(saved.anchorNode, saved.anchorOffset),
      saved.focusNode,
      clamp(saved.focusNode, saved.focusOffset),
    );
  } catch {
    /* noop */
  }
}

/** Resolve the innermost line element for Tab, Backspace and the ribbon buttons without climbing into sibling wrappers. */
export function indentTargetLine(node: Node, host: HTMLElement): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;
  if (!el || !host.contains(el)) return null;
  let cur: HTMLElement | null = el instanceof HTMLElement ? el : el.parentElement;
  while (cur && cur !== host) {
    if (
      cur.matches(INDENT_LINE_SELECTOR)
      && !cur.classList.contains('callout-box')
      && !cur.classList.contains('callout-body')
      && !cur.classList.contains('toggle-box')
      && !cur.classList.contains('toggle-content')
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/** If the caret is in a bare <br>-separated line directly inside host, wrap only that line in a <div>. */
function ensureCaretLineElement(range: Range, host: HTMLElement): HTMLElement | null {
  const existing = indentTargetLine(range.startContainer, host);
  if (existing) return existing;
  const saved = saveDomSelection();
  let directChild: Node | null = range.startContainer;
  if (directChild === host) {
    const idx = Math.max(0, Math.min(range.startOffset, host.childNodes.length - 1));
    directChild = host.childNodes[idx] ?? null;
  } else {
    while (directChild && directChild.parentNode !== host) directChild = directChild.parentNode;
  }
  if (!directChild || directChild.nodeName === 'BR') return null;

  let first: Node = directChild;
  while (first.previousSibling && first.previousSibling.nodeName !== 'BR') {
    if (first.previousSibling instanceof HTMLElement && first.previousSibling.matches(INDENT_LINE_SELECTOR)) break;
    first = first.previousSibling;
  }
  const nodesToWrap: Node[] = [];
  for (let n: Node | null = first; n; n = n.nextSibling) {
    if (n.nodeName === 'BR') break;
    if (n instanceof HTMLElement && n.matches(INDENT_LINE_SELECTOR)) break;
    nodesToWrap.push(n);
  }
  if (nodesToWrap.length === 0) return null;

  const wrapper = document.createElement('div');
  host.insertBefore(wrapper, nodesToWrap[0]);
  for (const n of nodesToWrap) wrapper.appendChild(n);
  if (wrapper.nextSibling?.nodeName === 'BR') {
    wrapper.nextSibling.parentNode?.removeChild(wrapper.nextSibling);
  }
  restoreDomSelection(saved);
  return wrapper;
}

/**
 * When outdenting a paragraph whose own marginLeft is 0, if an ancestor wrapper inside host
 * holds a shared marginLeft for multiple sibling paragraphs, push that margin down onto each
 * sibling first so outdenting only affects the targeted paragraph.
 */
function pushDownSharedWrapperIndent(line: HTMLElement, host: HTMLElement): void {
  let ancestor = line.parentElement;
  while (ancestor && ancestor !== host) {
    const ancestorIndent = Number.parseFloat(ancestor.style.marginLeft) || 0;
    if (ancestorIndent > 0 && ancestor.matches(INDENT_LINE_SELECTOR)) {
      const blockChildren = Array.from(ancestor.children).filter(
        (child): child is HTMLElement => child instanceof HTMLElement && child.matches(INDENT_LINE_SELECTOR),
      );
      if (blockChildren.length > 1) {
        for (const child of blockChildren) {
          const childIndent = Number.parseFloat(child.style.marginLeft) || 0;
          child.style.marginLeft = `${Math.min(400, childIndent + ancestorIndent)}px`;
        }
        ancestor.style.removeProperty('margin-left');
        if (!ancestor.getAttribute('style')?.trim()) ancestor.removeAttribute('style');
        return;
      }
    }
    ancestor = ancestor.parentElement;
  }
}

function indentListItem(li: HTMLLIElement): boolean {
  const list = li.parentElement;
  if (!list || !list.matches('ul, ol')) return false;
  let previous = li.previousElementSibling;
  while (previous && previous.tagName !== 'LI') previous = previous.previousElementSibling;
  if (!(previous instanceof HTMLLIElement)) return false;
  const tag = list.tagName.toLowerCase();
  let sublist = Array.from(previous.children).find(
    (child): child is HTMLElement => child.matches('ul, ol') && child.tagName.toLowerCase() === tag,
  ) ?? null;
  if (!sublist) {
    sublist = document.createElement(tag);
    const type = list.getAttribute('type');
    if (type) sublist.setAttribute('type', type);
    const style = list.getAttribute('style');
    if (style) sublist.setAttribute('style', style);
    previous.appendChild(sublist);
  }
  const saved = saveDomSelection();
  sublist.appendChild(li);
  restoreDomSelection(saved);
  return true;
}

function outdentListItem(li: HTMLLIElement): boolean {
  const list = li.parentElement;
  if (!list || !list.matches('ul, ol')) return false;
  const parent = list.parentElement;
  if (!parent) return false;
  const saved = saveDomSelection();
  if (parent.tagName === 'LI') {
    const outer = parent.parentElement;
    if (!outer || !outer.matches('ul, ol')) return false;
    outer.insertBefore(li, parent.nextSibling);
    if (!list.querySelector(':scope > li')) list.remove();
    restoreDomSelection(saved);
    return true;
  }
  if (parent.matches('ul, ol')) {
    // Legacy/Chrome-indented lists can have a nested <ul> as a sibling of <li>.
    parent.insertBefore(li, list.nextSibling);
    if (!list.querySelector(':scope > li')) list.remove();
    restoreDomSelection(saved);
    return true;
  }
  return false;
}

function caretAtElementStart(element: HTMLElement, range: Range): boolean {
  try {
    const probe = document.createRange();
    probe.selectNodeContents(element);
    probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString().replace(/\u200b/g, '').length === 0
      && !element.querySelector('img, .inline-equation');
  } catch {
    return range.startContainer === element && range.startOffset === 0;
  }
}

/** Indent/outdent the current list item or paragraph; shared by ribbon, Tab and mobile toolbar. */
export function changeIndentSelection(delta: number, emitInput = true): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  if (!range || !host) return false;
  const anchorEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const anchorLi = anchorEl?.closest<HTMLLIElement>('li');
  if (anchorLi && host.contains(anchorLi)) {
    const items = new Set<HTMLLIElement>([anchorLi]);
    if (!range.collapsed) {
      const endEl = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
      const endLi = endEl?.closest<HTMLLIElement>('li');
      if (endLi && endLi !== anchorLi && host.contains(endLi)) items.add(endLi);
    }
    let changed = false;
    for (const li of items) {
      if (delta > 0 ? indentListItem(li) : outdentListItem(li)) changed = true;
    }
    if (changed && emitInput) host.dispatchEvent(new Event('input', { bubbles: true }));
    return changed;
  }
  const lines = new Set<HTMLElement>();
  const startLine = range.collapsed
    ? ensureCaretLineElement(range, host)
    : indentTargetLine(range.startContainer, host);
  if (startLine) lines.add(startLine);
  if (!range.collapsed) {
    const endLine = indentTargetLine(range.endContainer, host);
    if (endLine) lines.add(endLine);
    host.querySelectorAll<HTMLElement>(INDENT_LINE_SELECTOR).forEach((candidate) => {
      if (candidate === host || !range.intersectsNode(candidate)) return;
      // Only include leaf/innermost line blocks, never outer wrapper divs containing child blocks.
      if (candidate.querySelector(INDENT_LINE_SELECTOR)) return;
      lines.add(candidate);
    });
  }
  let changed = false;
  for (const line of lines) {
    if (delta < 0 && (Number.parseFloat(line.style.marginLeft) || 0) <= 0) {
      pushDownSharedWrapperIndent(line, host);
    }
    const current = Number.parseFloat(line.style.marginLeft) || 0;
    const next = Math.min(400, Math.max(0, current + delta));
    if (next === current) continue;
    if (next <= 0) {
      line.style.removeProperty('margin-left');
      if (!line.getAttribute('style')?.trim()) line.removeAttribute('style');
    } else {
      line.style.marginLeft = `${next}px`;
    }
    changed = true;
  }
  if (changed && emitInput) host.dispatchEvent(new Event('input', { bubbles: true }));
  return changed;
}

/**
 * OneNote-style Tab-to-Table: when pressing Tab in the middle or end of a paragraph
 * (with non-empty content before the caret), convert the current paragraph into a
 * 1x2 inline table with text before the caret in column 1 and text after in column 2,
 * placing the caret in column 2. Returns false if the caret is at the start of the line
 * (so caller falls back to paragraph indentation).
 */
function findAdjacentInlineTable(
  line: Element,
  direction: 'prev' | 'next',
): { table: HTMLTableElement; container: Element } | null {
  let sib: ChildNode | null = direction === 'prev' ? line.previousSibling : line.nextSibling;
  while (sib && sib.nodeType === Node.TEXT_NODE && !sib.textContent?.trim()) {
    sib = direction === 'prev' ? sib.previousSibling : sib.nextSibling;
  }
  if (!(sib instanceof HTMLElement)) return null;
  if (sib instanceof HTMLTableElement && sib.classList.contains('inline-table')) {
    return { table: sib, container: sib };
  }
  if (sib.classList.contains('inline-table-wrap')) {
    const inner = sib.querySelector<HTMLTableElement>(':scope > table.inline-table');
    if (inner) return { table: inner, container: sib };
  }
  return null;
}

function ownedTableRows(table: HTMLTableElement): HTMLTableRowElement[] {
  return Array.from(table.querySelectorAll<HTMLTableRowElement>('tr'))
    .filter((row) => row.closest('table') === table);
}

function effectiveRowCols(row: HTMLTableRowElement): number {
  let count = 0;
  for (const child of Array.from(row.children)) {
    if (child.tagName === 'TD' || child.tagName === 'TH') {
      count += Math.max(1, (child as HTMLTableCellElement).colSpan || 1);
    }
  }
  return count;
}

function tableColumnCount(table: HTMLTableElement): number {
  const rows = ownedTableRows(table);
  return Math.max(1, ...rows.map(effectiveRowCols));
}

function padRowToCols(row: HTMLTableRowElement, targetCols: number): void {
  while (effectiveRowCols(row) < targetCols) {
    const cell = document.createElement('td');
    cell.innerHTML = '<br>';
    row.appendChild(cell);
  }
}

function ensureTableColumns(table: HTMLTableElement, targetCols: number): void {
  for (const row of ownedTableRows(table)) {
    padRowToCols(row, targetCols);
  }
  const colgroup = table.querySelector(':scope > colgroup');
  if (colgroup) {
    const cols = Array.from(colgroup.children).filter((c): c is HTMLElement => c.tagName === 'COL');
    if (cols.length < targetCols) {
      const usesPct = cols.some((c) => c.style.width.trim().endsWith('%'));
      while (colgroup.children.length < targetCols) {
        colgroup.appendChild(document.createElement('col'));
      }
      if (usesPct) {
        const nextCols = Array.from(colgroup.children).filter((c): c is HTMLElement => c.tagName === 'COL');
        const even = `${(100 / nextCols.length).toFixed(2)}%`;
        for (const col of nextCols) col.style.width = even;
      }
    }
  }
}

function ensureTableBody(table: HTMLTableElement): HTMLTableSectionElement {
  if (table.tBodies.length > 0) return table.tBodies[0];
  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  return tbody;
}

export function convertLineToInlineTableAtCaret(host: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.startContainer)) return false;

  const anchorEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!anchorEl) return false;
  if (anchorEl.closest('li, td, th, pre.code-block, .callout-box, .toggle-box')) return false;

  const line = ensureCaretLineElement(range, host);
  if (!line || line === host) return false;

  // Measure whether there is meaningful content before the caret on this line.
  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(line);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const beforeClone = beforeRange.cloneContents();
  beforeClone.querySelectorAll('.todo, .semantic-tag').forEach((n) => n.remove());
  const hasVisibleBefore = (beforeClone.textContent ?? '').replace(/\u200b/g, '').trim().length > 0
    || Boolean(beforeClone.querySelector('img, .inline-equation'));
  if (!hasVisibleBefore) return false;

  const afterRange = document.createRange();
  afterRange.selectNodeContents(line);
  afterRange.setStart(range.startContainer, range.startOffset);

  const beforeFrag = beforeRange.extractContents();
  const afterFrag = afterRange.extractContents();

  const tr = document.createElement('tr');
  const td1 = document.createElement('td');
  const td2 = document.createElement('td');

  td1.appendChild(beforeFrag);
  if (!td1.textContent?.replace(/\u200b/g, '').trim() && !td1.querySelector('img, .inline-equation, .todo, .semantic-tag')) {
    td1.innerHTML = '<br>';
  }

  td2.appendChild(afterFrag);
  const td2HasContent = Boolean(
    td2.textContent?.replace(/\u200b/g, '').trim()
    || td2.querySelector('img, .inline-equation, .todo, .semantic-tag'),
  );
  if (!td2HasContent) {
    td2.innerHTML = '<br>';
  }

  tr.appendChild(td1);
  tr.appendChild(td2);

  const prevAdj = findAdjacentInlineTable(line, 'prev');
  const nextAdj = findAdjacentInlineTable(line, 'next');

  if (prevAdj) {
    const targetCols = Math.max(
      2,
      tableColumnCount(prevAdj.table),
      nextAdj ? tableColumnCount(nextAdj.table) : 0,
    );
    ensureTableColumns(prevAdj.table, targetCols);
    padRowToCols(tr, targetCols);
    const body = ensureTableBody(prevAdj.table);
    body.appendChild(tr);
    line.remove();

    if (nextAdj && nextAdj.table !== prevAdj.table) {
      for (const movingRow of ownedTableRows(nextAdj.table)) {
        padRowToCols(movingRow, targetCols);
        body.appendChild(movingRow);
      }
      nextAdj.container.remove();
    }

    if (!prevAdj.container.nextSibling && prevAdj.container.parentNode === host) {
      const trailing = document.createElement('p');
      trailing.innerHTML = '<br>';
      host.appendChild(trailing);
    }
  } else if (nextAdj) {
    const targetCols = Math.max(2, tableColumnCount(nextAdj.table));
    ensureTableColumns(nextAdj.table, targetCols);
    padRowToCols(tr, targetCols);
    if (nextAdj.table.tHead && nextAdj.table.tHead.rows.length > 0) {
      nextAdj.table.tHead.insertBefore(tr, nextAdj.table.tHead.firstChild);
    } else {
      const body = ensureTableBody(nextAdj.table);
      body.insertBefore(tr, body.firstChild);
    }
    line.remove();
  } else {
    const table = document.createElement('table');
    table.className = 'inline-table';
    table.style.width = '520px';
    const tbody = document.createElement('tbody');
    tbody.appendChild(tr);
    table.appendChild(tbody);

    const parent = line.parentNode;
    if (!parent) return false;
    parent.insertBefore(table, line);
    line.remove();

    // Ensure a trailing paragraph exists if the table is the last child of host so users can click below it.
    if (!table.nextSibling && parent === host) {
      const trailing = document.createElement('p');
      trailing.innerHTML = '<br>';
      parent.appendChild(trailing);
    }
  }

  const nextRange = document.createRange();
  nextRange.selectNodeContents(td2);
  nextRange.collapse(true);
  selection.removeAllRanges();
  selection.addRange(nextRange);
  return true;
}

/** Backspace at the start of an indented line/list item steps one level back. */
export function outdentSelectionLineStart(host: HTMLElement, emitInput = true): boolean {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.startContainer)) return false;
  const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!el || el.closest('pre.code-block')) return false;
  const li = el.closest<HTMLLIElement>('li');
  if (li && host.contains(li)) {
    const list = li.parentElement;
    if (!list || !list.matches('ul, ol')) return false;
    const parent = list.parentElement;
    const nested = Boolean(parent && (parent.tagName === 'LI' || parent.matches('ul, ol')));
    if (!nested || !caretAtElementStart(li, range)) return false;
    if (!outdentListItem(li)) return false;
    if (emitInput) host.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  if (el.closest('td, th')) return false;
  const line = indentTargetLine(range.startContainer, host);
  if (!line) return false;
  const current = Number.parseFloat(line.style.marginLeft) || 0;
  if (current <= 0 || !caretAtElementStart(line, range)) return false;
  const next = Math.max(0, current - BLOCK_INDENT_STEP);
  if (next <= 0) {
    line.style.removeProperty('margin-left');
    if (!line.getAttribute('style')?.trim()) line.removeAttribute('style');
  } else {
    line.style.marginLeft = `${next}px`;
  }
  if (emitInput) host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** Keep plain-text paste from dragging foreign markup into a block. */
export function plainTextFromClipboard(event: ClipboardEvent): string | null {
  const data = event.clipboardData;
  if (!data) return null;
  const html = data.getData('text/html');
  if (html) return null; // let the browser handle rich paste
  const text = data.getData('text/plain');
  return text || null;
}

/** Ctrl+Shift+V: paste literal text at the caret, without foreign markup. */
export function insertPlainTextAtCaret(text: string): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  const selection = window.getSelection();
  if (!range || !host || !selection) return false;
  host.focus({ preventScroll: true });
  selection.removeAllRanges();
  selection.addRange(range);
  const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const codePre = startEl?.closest<HTMLPreElement>('pre.code-block');
  if (codePre && host.contains(codePre)) {
    const ok = insertPlainTextInCodeBlock(codePre, text);
    if (ok) host.dispatchEvent(new Event('input', { bubbles: true }));
    return ok;
  }
  const ok = exec('insertText', text);
  if (ok) host.dispatchEvent(new Event('input', { bubbles: true }));
  return ok;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const ALLOWED_TAGS = new Set([
  'B', 'I', 'U', 'S', 'STRIKE', 'DEL', 'SUP', 'SUB', 'MARK', 'STRONG', 'EM', 'SPAN', 'P', 'BR', 'DIV',
  'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'A', 'CODE', 'PRE', 'HR',
  'IMG', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH', 'COLGROUP', 'COL',
]);

/** Executable/embedded containers must lose their whole subtree, not unfold it. */
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED']);

export interface ParsedInternalLink {
  pageId: string;
  blockId?: string;
  anchorId?: string;
}

function safeDecodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Build the canonical internal hash href preserving page, block, and paragraph anchor. */
export function buildInternalLinkHref(
  pageId: string,
  blockId?: string | null,
  anchorId?: string | null,
): string {
  let href = `#page/${encodeURIComponent(pageId)}`;
  if (blockId) {
    href += `/block/${encodeURIComponent(blockId)}`;
    if (anchorId) href += `/anchor/${encodeURIComponent(anchorId)}`;
  }
  return href;
}

/**
 * Parse an internal page/block/paragraph link from either a `#page/...` hash
 * or a full local/app URL carrying that hash (e.g. copied as plain text).
 */
export function parseInternalLinkHref(value: string | null | undefined): ParsedInternalLink | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  let fragment = '';
  if (trimmed.startsWith('#page/')) {
    fragment = trimmed.slice(1);
  } else if (/^(?:mynote|xingyuenote):\/\/page\//i.test(trimmed)) {
    fragment = trimmed.replace(/^(?:mynote|xingyuenote):\/\//i, '');
  } else {
    const hashIdx = trimmed.indexOf('#page/');
    if (hashIdx < 0) return null;
    const prefix = trimmed.slice(0, hashIdx);
    const isLocalAppOrigin = /^(?:(?:https?|tauri|capacitor|app):\/\/(?:tauri\.localhost|localhost|127\.0\.0\.1)(?::\d+)?)(?:\/|$)/i.test(prefix);
    let isSameOrigin = false;
    if (!isLocalAppOrigin && typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      try {
        isSameOrigin = new URL(trimmed).origin === window.location.origin;
      } catch {
        isSameOrigin = false;
      }
    }
    if (!isLocalAppOrigin && !isSameOrigin) return null;
    fragment = trimmed.slice(hashIdx + 1);
  }
  const match = /^page\/([^/#?\s]+)(?:\/block\/([^/#?\s]+)(?:\/anchor\/([^/#?\s]+))?)?$/i.exec(fragment);
  if (!match) return null;
  const pageId = safeDecodeSegment(match[1]).trim();
  if (!pageId) return null;
  const blockId = match[2] ? safeDecodeSegment(match[2]).trim() : undefined;
  const anchorId = match[3] ? safeDecodeSegment(match[3]).trim() : undefined;
  return {
    pageId,
    ...(blockId ? { blockId } : {}),
    ...(anchorId ? { anchorId } : {}),
  };
}

/**
 * High-risk schemes that must never be accepted as note links or passed to the OS launcher
 * (XSS/script schemes, browser internals, and Windows LOLBin / shell-execution protocols).
 */
const BLOCKED_LINK_SCHEMES = new Set([
  'javascript',
  'vbscript',
  'jscript',
  'livescript',
  'data',
  'blob',
  'about',
  'chrome',
  'edge',
  'view-source',
  'filesystem',
  'jar',
  'shell',
  'cmd',
  'powershell',
  'pwsh',
  'wscript',
  'cscript',
  'mshta',
  'reg',
  'hcp',
  'ms-msdt',
  'search-ms',
  'search',
  'ms-officecmd',
  'ms-cxh',
  'ms-appinstaller',
  'ms-word',
  'ms-excel',
  'ms-powerpoint',
  'ms-visio',
  'ms-access',
  'ms-project',
  'ms-publisher',
]);

/**
 * Allow safe desktop app deep-link protocols (e.g. `pdfnote://...`, `zotero://...`,
 * `obsidian://...`, `onenote:...`) while rejecting script/OS-exploit schemes.
 */
export function isAllowedCustomAppUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return false;
  const match = /^([a-z][a-z0-9+.-]{1,31}):(\/\/|(?=[/a-z0-9]))/i.exec(trimmed);
  if (!match) return false;
  const scheme = match[1].toLowerCase();
  if (match[2] !== '//' && scheme !== 'onenote') return false;
  if (BLOCKED_LINK_SCHEMES.has(scheme)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === `${scheme}:`;
  } catch {
    return false;
  }
}

/** Only addresses that are safe to keep in a note (and in an exported file). */
export function safeLinkHref(value: string | null | undefined): string | null {
  if (!value) return null;
  const href = value.trim();
  if (!href) return null;
  if (href.startsWith('#')) return href;
  if (/^(https?:|mailto:|file:\/\/)/i.test(href)) return href;
  if (isAllowedCustomAppUrl(href)) return href;
  if (href.startsWith('//')) return `https:${href}`;
  if (/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#].*)?$/i.test(href)) return `https://${href}`;
  return null;
}

const ALLOWED_STYLE_PROPS = [
  'color',
  'background-color',
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-decoration-line',
  'text-align',
  'vertical-align',
  'display',
  'margin-left',
  'margin-right',
  'width',
  'height',
  'transform',
  'transform-origin',
  '--inline-border-width',
  '--inline-border-color',
  '--inline-border-style',
];

/** Attributes a pasted <img> is allowed to keep. */
const IMG_ATTRS = new Set(['src', 'data-asset-id', 'data-rotation', 'data-ocr-text', 'data-ocr-boxes', 'data-caption', 'alt', 'title', 'style', 'width', 'height']);

/** Whether a pasted CSS color represents default dark body ink that breaks dark mode. */
function isDefaultDarkInkColor(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (!v) return false;
  if (v === 'black' || v === 'windowtext' || v === 'inherit' || v === 'initial' || v === 'currentcolor' || v === 'auto') {
    return true;
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v);
  if (hex) {
    const h = hex[1];
    const r = Number.parseInt(h.length === 3 ? h[0] + h[0] : h.slice(0, 2), 16);
    const g = Number.parseInt(h.length === 3 ? h[1] + h[1] : h.slice(2, 4), 16);
    const b = Number.parseInt(h.length === 3 ? h[2] + h[2] : h.slice(4, 6), 16);
    return Math.max(r, g, b) <= 68 && Math.max(r, g, b) - Math.min(r, g, b) <= 18;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(v);
  if (rgb) {
    const [r, g, b] = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    return Math.max(r, g, b) <= 68 && Math.max(r, g, b) - Math.min(r, g, b) <= 18;
  }
  return false;
}

/**
 * Sanitize external clipboard HTML and strip default dark ink colors so pasted
 * regular text automatically adapts to both light and dark themes.
 */
export function sanitizePastedHtml(html: string): string {
  const cleaned = sanitizeHtml(html);
  if (!HTML_TO_TEXT_DOC) return cleaned;
  const doc = HTML_TO_TEXT_DOC.parseFromString(`<div>${cleaned}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return cleaned;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[style], font[color]'))) {
    if (el.tagName === 'FONT' && isDefaultDarkInkColor(el.getAttribute('color') ?? '')) {
      el.removeAttribute('color');
    }
    if (el.style.color && isDefaultDarkInkColor(el.style.color)) {
      el.style.removeProperty('color');
      if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
    }
    if (el.tagName === 'SPAN' && el.attributes.length === 0) {
      const parent = el.parentNode;
      if (parent) {
        while (el.firstChild) parent.insertBefore(el.firstChild, el);
        el.remove();
      }
    }
  }
  return root.innerHTML;
}

/** Clear inline text color so the selection uses automatic theme-adaptive text color. */
export function clearInlineTextColor(): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  const sel = window.getSelection();
  if (!range || !host || !sel) return false;
  if (range.collapsed) {
    let cur = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement) as HTMLElement | null;
    while (cur && cur !== host) {
      if ((cur.tagName === 'SPAN' && cur.style.color) || (cur.tagName === 'FONT' && cur.hasAttribute('color'))) {
        if (cur.tagName === 'FONT') cur.removeAttribute('color');
        else cur.style.removeProperty('color');
        unwrapSpanIfBare(cur);
      }
      cur = cur.parentElement;
    }
    host.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return applyInlineStyle({ color: '' }, false);
}

/** Clean pasted markup so foreign styles do not leak into a block. */
export function sanitizeHtml(html: string): string {
  if (!HTML_TO_TEXT_DOC) return escapeHtml(html);
  const doc = HTML_TO_TEXT_DOC.parseFromString(html, 'text/html');

  const walk = (root: Element) => {
    for (const child of Array.from(root.children)) {
      if (DROP_TAGS.has(child.tagName)) {
        child.remove();
        continue;
      }
      if (child.matches('span.inline-equation[data-latex]')) {
        const latex = child.getAttribute('data-latex') ?? '';
        const size = Number.parseFloat((child as HTMLElement).style.fontSize);
        const align = equationAlignment(child.getAttribute('data-align'));
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = 'inline-equation';
        setEquationAlignment(child as HTMLElement, align);
        if (Number.isFinite(size) && size >= 8 && size <= 200) (child as HTMLElement).style.fontSize = `${size}px`;
        child.setAttribute('data-latex', latex);
        child.setAttribute('contenteditable', 'false');
        child.setAttribute('title', '点击编辑公式');
        renderStaticEquationElement(child as HTMLElement, latex);
        continue;
      }
      if (child.matches('span.inline-attachment[data-asset-id]')) {
        if (!normalizeInlineAttachmentElement(child)) child.remove();
        continue;
      }
      if (child.matches('span.semantic-tag[data-semantic-tag]') && normalizeSemanticTag(child)) continue;
      if (child.tagName === 'PRE' && (child.classList.contains('code-block') || child.hasAttribute('data-lang'))) {
        const rawLang = child.getAttribute('data-lang') ?? 'plaintext';
        const lang = /^[a-z0-9_+#-]{1,24}$/i.test(rawLang) ? rawLang : 'plaintext';
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = 'code-block';
        child.setAttribute('data-lang', lang);
        walk(child);
        continue;
      }
      if (child.tagName === 'DIV' && child.classList.contains('callout-box')) {
        const rawKind = child.getAttribute('data-callout') ?? 'info';
        const kind = /^(info|tip|warn|important)$/.test(rawKind) ? rawKind : 'info';
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = 'callout-box';
        child.setAttribute('data-callout', kind);
        walk(child);
        continue;
      }
      if (child.tagName === 'DIV' && (child.classList.contains('callout-head') || child.classList.contains('callout-body'))) {
        const cls = child.classList.contains('callout-head') ? 'callout-head' : 'callout-body';
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = cls;
        walk(child);
        if (cls === 'callout-head') {
          const text = child.textContent?.trim() ?? '';
          const legacy = CALLOUT_VARIANTS.find((v) => text === `${v.icon} ${v.label}`);
          if (legacy) child.textContent = legacy.label;
        }
        continue;
      }
      if (child.tagName === 'DIV' && (child.classList.contains('toggle-box') || child.hasAttribute('data-toggle'))) {
        const collapsed = child.getAttribute('data-collapsed') === 'true';
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = 'toggle-box';
        child.setAttribute('data-toggle', 'true');
        child.setAttribute('data-collapsed', collapsed ? 'true' : 'false');
        walk(child);
        continue;
      }
      if (child.tagName === 'DIV' && (child.classList.contains('toggle-summary') || child.classList.contains('toggle-content'))) {
        const cls = child.classList.contains('toggle-summary') ? 'toggle-summary' : 'toggle-content';
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = cls;
        walk(child);
        continue;
      }
      if (child.tagName === 'SPAN' && (child.classList.contains('toggle-arrow') || child.classList.contains('toggle-title'))) {
        const cls = child.classList.contains('toggle-arrow') ? 'toggle-arrow' : 'toggle-title';
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = cls;
        walk(child);
        continue;
      }
      if (child.matches('span.todo')) {
        const checked = child.getAttribute('data-checked') === 'true';
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        child.className = 'todo';
        child.setAttribute('data-checked', checked ? 'true' : 'false');
        child.setAttribute('contenteditable', 'false');
        if (child.childNodes.length) {
          child.after(...Array.from(child.childNodes));
          walk(root);
          return;
        }
        continue;
      }
      if (!ALLOWED_TAGS.has(child.tagName)) {
        // Unknown wrapper: keep its contents rather than dropping the subtree.
        child.replaceWith(...Array.from(child.childNodes));
        walk(root);
        return;
      }

      if (child.tagName === 'IMG') {
        for (const attr of Array.from(child.attributes)) {
          if (!IMG_ATTRS.has(attr.name)) child.removeAttribute(attr.name);
        }
        const imgStyle = child.getAttribute('style');
        if (imgStyle) {
          const safeDecls = imgStyle
            .split(';')
            .map((decl) => decl.trim())
            .filter(Boolean)
            .map((decl) => {
              const colon = decl.indexOf(':');
              if (colon < 0) return '';
              const prop = decl.slice(0, colon).trim().toLowerCase();
              const value = decl.slice(colon + 1).trim();
              if (!value || value.length > 128 || /url\s*\(|expression\s*\(|@import|javascript:|\\/i.test(value)) {
                return '';
              }
              if (prop === 'width' || prop === 'height' || prop === 'max-width') {
                const pxMatch = /^(\d+(?:\.\d+)?)px$/i.exec(value);
                if (pxMatch) return `${prop}: ${Math.min(4096, Math.round(Number.parseFloat(pxMatch[1])))}px`;
                if (/^(?:100%|auto)$/i.test(value)) return `${prop}: ${value.toLowerCase()}`;
                return '';
              }
              if (prop === 'transform' && /^rotate\((?:90|180|270)deg\)$/i.test(value.replace(/\s+/g, ''))) {
                return `transform: ${value.toLowerCase()}`;
              }
              if (prop === 'transform-origin' && /^(?:center(?:\s+center)?)$/i.test(value)) {
                return `transform-origin: ${value.toLowerCase()}`;
              }
              return '';
            })
            .filter(Boolean);
          if (safeDecls.length > 0) child.setAttribute('style', safeDecls.join('; '));
          else child.removeAttribute('style');
        }
        const assetId = child.getAttribute('data-asset-id')?.trim() ?? '';
        if (assetId && /^[a-z0-9_-]{1,128}$/i.test(assetId)) {
          child.setAttribute('data-asset-id', assetId);
        } else {
          child.removeAttribute('data-asset-id');
        }
        const src = child.getAttribute('src') ?? '';
        // Internal images may carry only data-asset-id (src is hydrated from vault/IDB);
        // remote/data images are kept and absorbed into assets by the caller.
        if (src && !/^(https?:|blob:|data:image\/)/i.test(src)) child.removeAttribute('src');
        if (!child.getAttribute('src') && !child.getAttribute('data-asset-id')) child.remove();
        continue;
      }

      const hadTableHeader = child.tagName === 'TABLE' && child.classList.contains('has-header');
      const hadTableStyle = child.tagName === 'TABLE' ? child.getAttribute('data-table-style') : null;
      const hadBandedRows = child.tagName === 'TABLE' && child.getAttribute('data-banded-rows') === 'true';
      const hadFirstCol = child.tagName === 'TABLE' && child.getAttribute('data-first-col') === 'true';
      const parsedAnchorInternal = child.tagName === 'A' ? parseInternalLinkHref(child.getAttribute('href')) : null;
      for (const attr of Array.from(child.attributes)) {
        if (
          child.tagName === 'A'
          && ['data-page-id', 'data-block-id', 'data-anchor-id'].includes(attr.name)
          && (parsedAnchorInternal || child.getAttribute('data-page-id'))
        ) continue;
        if (child.tagName === 'SPAN' && attr.name === 'data-paragraph-anchor' && attr.value === 'true' && /^paragraph-[\w-]+$/.test(child.id)) continue;
        if (child.tagName === 'SPAN' && attr.name === 'id' && child.getAttribute('data-paragraph-anchor') === 'true' && /^paragraph-[\w-]+$/.test(attr.value)) continue;
        if (attr.name === 'data-outline-collapsed' && attr.value === 'true' && /^(P|DIV|H[1-6]|BLOCKQUOTE|LI)$/.test(child.tagName)) continue;
        if (child.tagName === 'TABLE' && (attr.name === 'data-col-formulas' && attr.value.length <= 4096 || attr.name === 'data-width' && /^\d{2,4}$/.test(attr.value))) continue;
        if ((child.tagName === 'TD' || child.tagName === 'TH') && ['data-formula', 'data-formula-value', 'data-formula-active'].includes(attr.name) && attr.value.length <= 512) continue;
        if (child.tagName === 'COL' && (attr.name === 'width' || attr.name === 'span')) continue;
        if (attr.name === 'bgcolor' && ['TABLE', 'TR', 'TD', 'TH'].includes(child.tagName)) continue;
        if (child.tagName === 'OL' && attr.name === 'start' && /^[1-9]\d*$/.test(attr.value)) continue;
        if (attr.name !== 'style' && attr.name !== 'href' && attr.name !== 'colspan' && attr.name !== 'rowspan') {
          child.removeAttribute(attr.name);
        }
      }
      if (child.tagName === 'A') {
        const pageId = child.getAttribute('data-page-id')?.trim() || parsedAnchorInternal?.pageId || '';
        if (pageId) {
          const blockId = child.getAttribute('data-block-id')?.trim() || parsedAnchorInternal?.blockId || '';
          const anchorId = child.getAttribute('data-anchor-id')?.trim() || parsedAnchorInternal?.anchorId || '';
          child.setAttribute('data-page-id', pageId);
          if (blockId) child.setAttribute('data-block-id', blockId);
          else child.removeAttribute('data-block-id');
          if (anchorId) child.setAttribute('data-anchor-id', anchorId);
          else child.removeAttribute('data-anchor-id');
          child.setAttribute('href', buildInternalLinkHref(pageId, blockId || null, anchorId || null));
        } else {
          const href = child.getAttribute('href');
          const safe = safeLinkHref(href);
          if (safe) child.setAttribute('href', safe);
          else child.removeAttribute('href');
        }
      }
      if (child.tagName === 'COL' && child.hasAttribute('width')) {
        const width = Number.parseFloat(child.getAttribute('width') ?? '');
        if (Number.isFinite(width) && width > 0) (child as HTMLElement).style.width = `${width}px`;
        child.removeAttribute('width');
      }
      if (['TABLE', 'TR', 'TD', 'TH'].includes(child.tagName) && child.hasAttribute('bgcolor')) {
        const color = child.getAttribute('bgcolor') ?? '';
        if (color) (child as HTMLElement).style.backgroundColor = color;
        child.removeAttribute('bgcolor');
      }
      const style = child.getAttribute('style');
      if (style) {
        const kept = style
          .split(';')
          .map((decl) => decl.trim())
          .filter(Boolean)
          .map((decl) => {
            const colon = decl.indexOf(':');
            if (colon < 0) return decl;
            const prop = decl.slice(0, colon).trim().toLowerCase();
            let value = decl.slice(colon + 1).trim();
            // Reject unsafe CSS payloads or excessive values from imported/pasted HTML.
            if (value.length > 512 || /url\s*\(|expression\s*\(|@import|javascript:/i.test(value)) {
              return '';
            }
            // Office/Excel use the shorthand for a plain fill colour.
            if (prop === 'background' && !/url\(|gradient/i.test(value)) {
              return `background-color: ${value}`;
            }
            // Office/Excel express cell widths and row heights in points.
            const points = /^(\d+(?:\.\d+)?)pt$/i.exec(value);
            if (points && (prop === 'width' || prop === 'height')) {
              const px = Math.min(4096, Math.round(Number.parseFloat(points[1]) * 4 / 3));
              return `${prop}: ${px}px`;
            }
            if (prop === 'width' || prop === 'height') {
              const pxMatch = /^(\d+(?:\.\d+)?)px$/i.exec(value);
              if (pxMatch) {
                value = `${Math.min(4096, Math.round(Number.parseFloat(pxMatch[1])))}px`;
              }
            }
            return `${prop}: ${value}`;
          })
          .filter((decl) => {
            const colon = decl.indexOf(':');
            const prop = decl.slice(0, Math.max(0, colon)).trim().toLowerCase();
            const value = colon >= 0 ? decl.slice(colon + 1).trim().toLowerCase() : '';
            if (!prop || !ALLOWED_STYLE_PROPS.includes(prop)) return false;
            if (prop === 'transform' && !/^rotate\((?:90|180|270)deg\)$/.test(value.replace(/\s+/g, ''))) return false;
            if (prop === 'transform-origin' && value !== 'center center' && value !== 'center') return false;
            // Drop negative margins (e.g., Word/OneNote -5.4pt table offsets) and non-auto table margins.
            if (prop === 'margin-left' && value.startsWith('-')) return false;
            if ((prop === 'margin-left' || prop === 'margin-right') && child.tagName === 'TABLE' && value !== 'auto') return false;
            return true;
          });
        if (kept.length) child.setAttribute('style', kept.join('; '));
        else child.removeAttribute('style');
      }
      walk(child);
      if (child.tagName === 'TABLE') {
        child.classList.add('inline-table');
        if (hadTableHeader) child.classList.add('has-header');
        if (isValidTableStylePreset(hadTableStyle) && hadTableStyle !== 'default') {
          child.setAttribute('data-table-style', hadTableStyle);
        }
        if (hadBandedRows) child.setAttribute('data-banded-rows', 'true');
        if (hadFirstCol) child.setAttribute('data-first-col', 'true');
        normalizeSanitizedTable(child as HTMLTableElement);
      }
    }
  };

  walk(doc.body);
  return doc.body.innerHTML;
}

/** Parse a CSS length (px, pt, or min(Npx, 100%)) into pixels. */
export function parsePreferredTableWidth(raw: string | null | undefined, fallback = 520): number {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  const minMatch = /^min\(\s*(\d+(?:\.\d+)?)(pt|px)\s*,\s*100%\s*\)$/i.exec(trimmed);
  if (minMatch) {
    const val = Number.parseFloat(minMatch[1]) * (minMatch[2].toLowerCase() === 'pt' ? 4 / 3 : 1);
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  }
  const direct = /^(\d+(?:\.\d+)?)(pt|px)?$/i.exec(trimmed);
  if (direct) {
    const val = Number.parseFloat(direct[1]) * (direct[2]?.toLowerCase() === 'pt' ? 4 / 3 : 1);
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  }
  return fallback;
}

/** Extract the widest inline table width from sanitized HTML so new canvas blocks can wrap it. */
export function extractMaxInlineTableWidth(html: string): number | null {
  if (!html || !/<table\b/i.test(html)) return null;
  let maxWidth: number | null = null;
  const tableTagRe = /<table\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = tableTagRe.exec(html)) !== null) {
    const tag = match[0];
    const dataWidth = /\bdata-width\s*=\s*["'](\d+(?:\.\d+)?)["']/i.exec(tag);
    if (dataWidth) {
      const w = Number.parseFloat(dataWidth[1]);
      if (Number.isFinite(w) && w > 0) {
        maxWidth = maxWidth === null ? Math.round(w) : Math.max(maxWidth, Math.round(w));
        continue;
      }
    }
    const styleWidth = /\bwidth\s*:\s*(?:min\(\s*)?(\d+(?:\.\d+)?)px/i.exec(tag);
    if (styleWidth) {
      const w = Number.parseFloat(styleWidth[1]);
      if (Number.isFinite(w) && w > 0) {
        maxWidth = maxWidth === null ? Math.round(w) : Math.max(maxWidth, Math.round(w));
      }
    }
  }
  return maxWidth;
}

function normalizeSanitizedTable(tableEl: HTMLTableElement): void {
  const directRows = Array.from(tableEl.querySelectorAll('tr')).filter(
    (tr) => tr.closest('table') === tableEl,
  );
  // Build logical occupancy grid to find exact column count and single-column cell widths.
  const occupied: boolean[][] = [];
  let colCount = 0;
  const cellPxWidths: number[] = [];
  for (let r = 0; r < directRows.length; r += 1) {
    occupied[r] ??= [];
    let c = 0;
    const cells = Array.from(directRows[r].children).filter(
      (el): el is HTMLTableCellElement => el.tagName === 'TD' || el.tagName === 'TH',
    );
    for (const cell of cells) {
      while (occupied[r][c]) c += 1;
      const colSpan = Math.max(1, Number.parseInt(cell.getAttribute('colspan') ?? '1', 10) || 1);
      const rowSpan = Math.max(1, Number.parseInt(cell.getAttribute('rowspan') ?? '1', 10) || 1);
      if (colSpan === 1 && !cellPxWidths[c]) {
        const px = parsePreferredTableWidth(cell.style.width, 0);
        if (px > 0) cellPxWidths[c] = px;
      }
      // Strip fixed cell widths so display:table never overrides colgroup or overflows its box.
      if (cell.style.width) cell.style.removeProperty('width');
      if (cell.style.minWidth) cell.style.removeProperty('min-width');
      if (cell.style.maxWidth) cell.style.removeProperty('max-width');
      for (let dr = 0; dr < rowSpan; dr += 1) {
        occupied[r + dr] ??= [];
        for (let dc = 0; dc < colSpan; dc += 1) {
          occupied[r + dr][c + dc] = true;
        }
      }
      colCount = Math.max(colCount, c + colSpan);
      c += colSpan;
    }
  }
  if (colCount === 0) colCount = 1;

  // Expand existing <colgroup> (including Excel <col span="N">).
  const existingGroup = tableEl.querySelector(':scope > colgroup');
  const colPxWidths: number[] = [];
  const colPctWidths: number[] = [];
  if (existingGroup) {
    const rawCols = Array.from(existingGroup.children).filter(
      (el): el is HTMLElement => el.tagName === 'COL',
    );
    for (const col of rawCols) {
      const span = Math.max(1, Math.min(64, Number.parseInt(col.getAttribute('span') ?? '1', 10) || 1));
      const rawW = col.style.width.trim();
      const pctMatch = /^(\d+(?:\.\d+)?)%$/.exec(rawW);
      const px = pctMatch ? 0 : parsePreferredTableWidth(rawW, 0);
      const pct = pctMatch ? Number.parseFloat(pctMatch[1]) : 0;
      for (let i = 0; i < span; i += 1) {
        colPxWidths.push(px);
        colPctWidths.push(pct);
      }
    }
  }

  // Merge <col> widths with single-column cell widths and normalize to colCount percentage cols.
  const mergedPx: number[] = Array.from({ length: colCount }, (_, idx) => {
    const fromCol = colPxWidths[idx] ?? 0;
    if (fromCol > 0) return fromCol;
    return cellPxWidths[idx] ?? 0;
  });
  const hasPx = mergedPx.some((w) => w > 0);
  const hasPct = !hasPx && colPctWidths.slice(0, colCount).some((w) => w > 0);

  let weights: number[];
  if (hasPx) {
    const known = mergedPx.filter((w) => w > 0);
    const avg = known.reduce((s, w) => s + w, 0) / known.length;
    weights = mergedPx.map((w) => (w > 0 ? w : avg));
  } else if (hasPct) {
    const slice = colPctWidths.slice(0, colCount);
    const known = slice.filter((w) => w > 0);
    const avg = known.reduce((s, w) => s + w, 0) / known.length;
    weights = Array.from({ length: colCount }, (_, idx) => (slice[idx] > 0 ? slice[idx] : avg));
  } else {
    weights = Array.from({ length: colCount }, () => 1);
  }

  // Enforce a sensible minimum column share so no column collapses to a hairline sliver.
  const rawTotal = weights.reduce((s, w) => s + w, 0) || colCount;
  const minWeight = (rawTotal / colCount) * 0.25;
  const floored = weights.map((w) => Math.max(w, minWeight));
  const finalTotal = floored.reduce((s, w) => s + w, 0) || colCount;

  const colgroup = existingGroup ?? tableEl.ownerDocument.createElement('colgroup');
  colgroup.replaceChildren(
    ...floored.map((w) => {
      const col = tableEl.ownerDocument.createElement('col');
      col.style.width = `${(w / finalTotal * 100).toFixed(2)}%`;
      return col;
    }),
  );
  if (!existingGroup) {
    tableEl.prepend(colgroup);
  }

  // Determine preferred table width and bind with CSS min(preferred, 100%) so shrinking the box shrinks the table.
  const explicitWidth = parsePreferredTableWidth(tableEl.getAttribute('data-width') || tableEl.style.width, 0);
  const sumPx = hasPx ? Math.round(weights.reduce((s, w) => s + w, 0)) : 0;
  const naturalWidth = sumPx > 0
    ? sumPx
    : (explicitWidth > 0 ? explicitWidth : Math.max(520, colCount * 110));
  const preferredWidth = Math.max(240, Math.min(960, Math.round(naturalWidth)));
  tableEl.setAttribute('data-width', String(preferredWidth));
  tableEl.style.width = `min(${preferredWidth}px, 100%)`;
  tableEl.style.maxWidth = '100%';
}

/** Parse Markdown pipe-table or multi-row TSV plain text into an inline HTML table. */
export function plainTextTableToHtml(text: string): string | null {
  const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (lines.length < 2) return null;

  // 1. Markdown pipe table: header | separator (|---|) | rows
  const splitPipeRow = (line: string): string[] | null => {
    const trimmed = line.trim();
    if (!trimmed.includes('|')) return null;
    const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
    return inner.split('|').map((cell) => cell.trim());
  };
  const sepRow = splitPipeRow(lines[1]);
  const isMarkdownSep = Boolean(
    sepRow && sepRow.length >= 2 && sepRow.every((cell) => /^:?-{2,}:?$/.test(cell)),
  );
  if (isMarkdownSep && sepRow) {
    const headerCells = splitPipeRow(lines[0]);
    if (headerCells && headerCells.length >= 2) {
      const colCount = Math.max(headerCells.length, sepRow.length);
      const dataRows = lines.slice(2).map((l) => splitPipeRow(l)).filter((r): r is string[] => Boolean(r));
      const allRows = [headerCells, ...dataRows];
      const body = allRows
        .map((row) => `<tr>${Array.from({ length: colCount }, (_, c) => `<td>${escapeHtml(row[c] ?? '') || '<br>'}</td>`).join('')}</tr>`)
        .join('');
      return `<table class="inline-table has-header" style="width: 520px"><tbody>${body}</tbody></table>`;
    }
  }

  // 2. Multi-row TSV (e.g. Excel / Sheets plain text copy)
  if (lines.every((line) => line.includes('\t'))) {
    const parsed = lines.map((line) => line.split('\t'));
    const colCount = Math.max(...parsed.map((r) => r.length));
    if (colCount >= 2) {
      const body = parsed
        .map((row) => `<tr>${Array.from({ length: colCount }, (_, c) => `<td>${escapeHtml(row[c] ?? '') || '<br>'}</td>`).join('')}</tr>`)
        .join('');
      return `<table class="inline-table" style="width: 520px"><tbody>${body}</tbody></table>`;
    }
  }

  return null;
}

/** Build default inline table HTML matching Ribbon/slash-menu table insertion. */
export function buildInlineTableHtml(
  rows = 3,
  cols = 3,
  options?: { header?: boolean; width?: number },
): string {
  const safeRows = Math.max(1, Math.min(32, Math.round(rows)));
  const safeCols = Math.max(1, Math.min(16, Math.round(cols)));
  const header = options?.header ?? true;
  const width = options?.width ?? 520;
  const body = Array.from(
    { length: safeRows },
    () => `<tr>${Array.from({ length: safeCols }, () => '<td><br></td>').join('')}</tr>`,
  ).join('');
  return `<table class="inline-table${header ? ' has-header' : ''}" style="width: ${width}px"><tbody>${body}</tbody></table><p><br></p>`;
}

/** Build a populated inline table HTML string from a 2D cell matrix (plain text or safe cell strings). */
export function buildInlineTableHtmlFromMatrix(
  matrix: readonly (readonly string[])[],
  options?: { header?: boolean; width?: number; rawHtml?: boolean },
): string {
  if (!matrix.length) return buildInlineTableHtml(2, 2, options);
  const colCount = Math.max(1, ...matrix.map((r) => r.length));
  const header = options?.header ?? true;
  const width = options?.width ?? Math.min(840, Math.max(360, colCount * 140));
  const body = matrix
    .map((row) => {
      const cells = Array.from({ length: colCount }, (_, ci) => {
        const raw = row[ci] ?? '';
        if (!raw) return '<td><br></td>';
        const content = options?.rawHtml ? raw : escapeHtml(raw).replace(/\n/g, '<br>');
        return `<td>${content}</td>`;
      }).join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<table class="inline-table${header ? ' has-header' : ''}" style="width: ${width}px"><tbody>${body}</tbody></table><p><br></p>`;
}

/**
 * Insert sanitized HTML containing a `<table>` at the current caret inside
 * `.block-editable`. Uses DOM range insertion because Chrome's `insertHTML`
 * can drop `<table>` wrappers inside empty paragraphs/editors.
 */
export function insertTableHtmlAtCaret(html: string): boolean {
  const selection = window.getSelection();
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  if (!selection || !range || !host) return false;
  const cleaned = sanitizeHtml(html);
  const template = document.createElement('template');
  template.innerHTML = cleaned;
  const tableEl = template.content.querySelector('table');
  if (!tableEl) return false;

  const anchorEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const activeCell = anchorEl?.closest<HTMLTableCellElement>('td, th');
  const activeTable = activeCell?.closest<HTMLTableElement>('table.inline-table');

  // If pasting inside an existing standalone TableBlock cell, insert inline text instead of nesting <table>.
  if (host.classList.contains('cell-editable')) {
    const pastedRows = tableRows(tableEl);
    const flatText = pastedRows
      .map((tr) => Array.from(tr.cells).map((c) => (c.textContent ?? '').trim()).join('\t'))
      .join('\n');
    if (flatText) {
      document.execCommand('insertText', false, flatText);
      host.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  // If pasting inside an existing inline table cell, populate cells starting at (row, col).
  if (activeCell && activeTable && host.contains(activeTable)) {
    const pastedRows = tableRows(tableEl).map((tr) =>
      Array.from(tr.cells).filter((c) => c.closest('table') === tableEl),
    );
    if (pastedRows.length === 1 && pastedRows[0].length === 1) {
      const singleHtml = pastedRows[0][0].innerHTML;
      document.execCommand('insertHTML', false, singleHtml === '<br>' ? '' : singleHtml);
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    const startGrid = tableGrid(activeTable);
    const startPos = cellPosition(startGrid, activeCell);
    if (startPos && pastedRows.length > 0) {
      const needRows = startPos.row + pastedRows.length;
      const maxCols = Math.max(...pastedRows.map((r) => r.length));
      const needCols = startPos.col + maxCols;
      while (tableRows(activeTable).length < needRows) insertTableRow(activeTable, tableRows(activeTable).length);
      let curColCount = Math.max(0, ...tableGrid(activeTable).map((r) => r.length));
      while (curColCount < needCols) {
        insertTableColumn(activeTable, curColCount);
        curColCount += 1;
      }
      const grid = tableGrid(activeTable);
      const written = new Set<HTMLTableCellElement>();
      pastedRows.forEach((cells, rOff) => {
        cells.forEach((srcCell, cOff) => {
          const dst = grid[startPos.row + rOff]?.[startPos.col + cOff];
          if (!dst || dst.closest('table') !== activeTable || written.has(dst)) return;
          written.add(dst);
          dst.removeAttribute('data-formula');
          dst.removeAttribute('data-formula-value');
          dst.removeAttribute('data-formula-active');
          dst.removeAttribute('data-formula-editing');
          dst.innerHTML = srcCell.innerHTML || '<br>';
        });
      });
      recalculateInlineTable(activeTable, null);
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
  }

  // When inside an empty paragraph <p><br></p> at root, replace the empty paragraph so <table> isn't trapped in <p>.
  range.deleteContents();
  const emptyParagraph = anchorEl?.closest('p');
  const shouldReplaceEmptyP = Boolean(
    emptyParagraph
    && emptyParagraph.parentElement === host
    && (emptyParagraph.textContent ?? '').trim() === '',
  );

  const frag = document.createDocumentFragment();
  const trailing = document.createElement('p');
  trailing.innerHTML = '<br>';
  const insertedNodes = Array.from(template.content.childNodes);
  insertedNodes.forEach((n) => frag.appendChild(n));
  if (!tableEl.nextElementSibling) frag.appendChild(trailing);

  if (shouldReplaceEmptyP && emptyParagraph) {
    emptyParagraph.replaceWith(frag);
  } else {
    range.insertNode(frag);
  }

  const nextCaret = document.createRange();
  const focusTarget = tableEl.querySelector('td, th') ?? trailing;
  nextCaret.selectNodeContents(focusTarget);
  nextCaret.collapse(true);
  selection.removeAllRanges();
  selection.addRange(nextCaret);
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** Detect whether clipboard carries text/HTML structure beyond a bare single image. */
export function clipboardHasRichContent(data: DataTransfer | null): boolean {
  if (!data) return false;
  const plain = data.getData('text/plain');
  if (plain.trim().length > 0) return true;
  const html = data.getData('text/html');
  if (!html || !HTML_TO_TEXT_DOC) return false;
  const doc = HTML_TO_TEXT_DOC.parseFromString(html, 'text/html');
  doc.body.querySelectorAll('style, script, meta, title').forEach((node) => node.remove());
  if (doc.body.querySelector('table')) return true;
  if ((doc.body.textContent ?? '').replace(/\u200b/g, '').trim().length > 0) return true;
  return doc.body.querySelectorAll('img').length > 1;
}

/** Detect local file/cid image references that browsers block scripts from reading. */
export function hasUnreadableLocalImages(html: string): boolean {
  if (!html) return false;
  return /<(?:img|v:imagedata)\b[^>]*src\s*=\s*["']?(?:file:|cid:|webkit-fake-url:)/i.test(html);
}

export function insertPastedClipboard(
  payload: { html: string; text: string },
  options?: { sourceUrl?: string | null },
) {
  const { html, text } = payload;
  if (!html && !text) return;
  if (html) {
    const clean = appendPasteSource(sanitizePastedHtml(stripClipboardHtmlHeader(html)), options?.sourceUrl ?? null);
    if (/<table\b/i.test(clean) && insertTableHtmlAtCaret(clean)) return;
    document.execCommand('insertHTML', false, clean);
    return;
  }
  if (!text) return;
  const tableFromPlain = plainTextTableToHtml(text);
  if (tableFromPlain && insertTableHtmlAtCaret(tableFromPlain)) return;
  // A pasted address becomes a real link, the way OneNote behaves — a plain
  // URL sitting in the text is inert and cannot be opened.
  const { html: linked, hasLink } = textToHtml(text);
  if (hasLink) document.execCommand('insertHTML', false, linked);
  else document.execCommand('insertText', false, text);
}

export function handleSmartPaste(event: {
  clipboardData: DataTransfer | null;
  preventDefault: () => void;
}, options?: { sourceUrl?: string | null }) {
  const data = event.clipboardData;
  if (!data) return;
  const html = data.getData('text/html');
  const text = data.getData('text/plain');
  if (!html && !text) return;
  event.preventDefault();
  insertPastedClipboard({ html, text }, options);
}

const URL_PATTERN = /(?:(?:https?:\/\/|www\.[a-z0-9-]+\.[a-z0-9-]+)[^\s<>"'）】，。；：！？、]*|(?:tauri|capacitor|app):\/\/localhost[^\s<>"'）】，。；：！？、]*#page\/[^\s<>"'）】，。；：！？、]+|(?:mynote|xingyuenote):\/\/page\/[^\s<>"'）】，。；：！？、]+|#page\/[a-z0-9_%-]+(?:\/block\/[a-z0-9_%-]+(?:\/anchor\/[a-z0-9_%-]+)?)?)/gi;
const TRAILING_LINK_PUNCT = /[.,;:!?，。；：！？、]+$/;

function trimMatchedLinkToken(raw: string): { token: string; suffix: string } {
  let token = raw;
  const punct = TRAILING_LINK_PUNCT.exec(token);
  if (punct) token = token.slice(0, -punct[0].length);
  while (token.endsWith(')') && (token.match(/\(/g)?.length ?? 0) < (token.match(/\)/g)?.length ?? 0)) {
    token = token.slice(0, -1);
  }
  while (token.endsWith(']') && (token.match(/\[/g)?.length ?? 0) < (token.match(/\]/g)?.length ?? 0)) {
    token = token.slice(0, -1);
  }
  return { token, suffix: raw.slice(token.length) };
}

/** Escape plain text and turn any internal or external URL inside it into an anchor. */
export function textToHtml(text: string): { html: string; hasLink: boolean } {
  let hasLink = false;
  const html = text
    .split(/\r?\n/)
    .map((line) => {
      URL_PATTERN.lastIndex = 0;
      let out = '';
      let cursor = 0;
      let match: RegExpExecArray | null;
      while ((match = URL_PATTERN.exec(line)) !== null) {
        const start = match.index;
        const raw = match[0];
        out += escapeHtml(line.slice(cursor, start));
        cursor = start + raw.length;
        const { token, suffix } = trimMatchedLinkToken(raw);
        const internal = parseInternalLinkHref(token);
        if (internal) {
          hasLink = true;
          const href = buildInternalLinkHref(internal.pageId, internal.blockId, internal.anchorId);
          const attrs = [
            'class="internal-link"',
            `data-page-id="${escapeHtml(internal.pageId)}"`,
            ...(internal.blockId ? [`data-block-id="${escapeHtml(internal.blockId)}"`] : []),
            ...(internal.anchorId ? [`data-anchor-id="${escapeHtml(internal.anchorId)}"`] : []),
            `href="${escapeHtml(href)}"`,
          ].join(' ');
          const label = internal.anchorId ? '段落链接' : '页面链接';
          out += `<a ${attrs}>${label}</a>${escapeHtml(suffix)}`;
          continue;
        }
        const safe = safeLinkHref(token);
        if (safe && !safe.startsWith('#')) {
          hasLink = true;
          out += `<a class="external-link" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(token)}</a>${escapeHtml(suffix)}`;
        } else {
          out += escapeHtml(raw);
        }
      }
      out += escapeHtml(line.slice(cursor));
      return out;
    })
    .join('<br>');
  return { html, hasLink };
}

/** True when the string is nothing but a single http(s) or www URL. */
export function isSingleUrl(text: string): boolean {
  const trimmed = text.trim();
  if (!/^(?:https?:\/\/|www\.)/i.test(trimmed)) return false;
  if (parseInternalLinkHref(trimmed)) return false;
  const match = trimmed.match(/^(?:https?:\/\/|www\.[a-z0-9-]+\.[a-z0-9-]+)[^\s<>"'）】，。；：！？、]*$/i);
  return Boolean(match);
}


export const FONT_SIZES = [
  8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 26, 28, 32, 36, 42, 48, 56, 72,
];
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 144;

export const FONT_OPTIONS: { label: string; value: string }[] = [
  { label: '默认字体', value: '' },
  { label: '鸿蒙黑体', value: '"HarmonyOS Sans SC", "HarmonyOS Sans"' },
  { label: '霞鹜文楷', value: '"LXGW WenKai Screen", "LXGW WenKai"' },
  { label: '思源黑体', value: '"Noto Sans SC", "Source Han Sans SC"' },
  { label: '思源宋体', value: '"Noto Serif SC", "Source Han Serif SC"' },
  { label: 'Segoe UI', value: '"Segoe UI Variable Text", "Segoe UI"' },
  { label: '微软雅黑', value: '"Microsoft YaHei UI", "Microsoft YaHei"' },
  { label: '等线', value: 'DengXian' },
  { label: '宋体', value: 'SimSun' },
  { label: '黑体', value: 'SimHei' },
  { label: '楷体', value: 'KaiTi' },
  { label: 'Times New Roman', value: '"Times New Roman", Times' },
  { label: 'Arial', value: 'Arial, Helvetica' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Consolas 等宽', value: 'Consolas, "Courier New", monospace' },
];

export const SWATCHES = [
  '#000000',
  '#3B3B3B',
  '#6E6E6E',
  '#9A9A9A',
  '#C8C8C8',
  '#FFFFFF',
  '#C42B1C',
  '#E81123',
  '#EF6950',
  '#FF8C00',
  '#F5C518',
  '#498205',
  '#00B294',
  '#00A4EF',
  '#0078D4',
  '#0067C0',
  '#3A4EE0',
  '#6B69D6',
  '#8764B8',
  '#C239B3',
  '#E3008C',
];

export const HIGHLIGHTS = [
  'transparent',
  '#FFF3B0',
  '#FFE08A',
  '#FFD8B1',
  '#FFCFE3',
  '#E7D3FF',
  '#CFE4FF',
  '#C9F0E4',
  '#D8F5C8',
  '#E9E9E9',
  '#FFC7CE',
  '#BFE0FF',
];

export const CODE_LANGUAGES: { value: string; label: string }[] = [
  { value: 'plaintext', label: '纯文本' },
  { value: 'typescript', label: 'TypeScript / JS' },
  { value: 'python', label: 'Python' },
  { value: 'html', label: 'HTML / XML' },
  { value: 'css', label: 'CSS' },
  { value: 'json', label: 'JSON' },
  { value: 'sql', label: 'SQL' },
  { value: 'bash', label: 'Shell / Bash' },
];

export const CALLOUT_VARIANTS: { value: 'info' | 'tip' | 'warn' | 'important'; label: string; icon: string }[] = [
  { value: 'info', label: '提示说明', icon: '💡' },
  { value: 'tip', label: '实用技巧', icon: '✅' },
  { value: 'warn', label: '注意事项', icon: '⚠️' },
  { value: 'important', label: '核心结论', icon: '📌' },
];

export function toggleInlineCode(): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  const sel = window.getSelection();
  if (!range || !host || !sel) return false;

  const anchorEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const endEl = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  // Never nest inline <code> inside a <pre> code block.
  if (anchorEl?.closest('pre') || endEl?.closest('pre')) return false;

  const startCode = anchorEl?.closest('code');
  const endCode = endEl?.closest('code');

  if (startCode && host.contains(startCode) && !startCode.closest('pre') && (range.collapsed || startCode === endCode)) {
    const fullText = startCode.textContent ?? '';
    if (range.collapsed) {
      // Unwrap the whole <code> and keep caret at the corresponding character offset.
      const probe = document.createRange();
      probe.selectNodeContents(startCode);
      probe.setEnd(range.startContainer, range.startOffset);
      const offset = probe.toString().length;
      const text = document.createTextNode(fullText);
      startCode.replaceWith(text);
      const next = document.createRange();
      next.setStart(text, Math.min(offset, text.length));
      next.collapse(true);
      sel.removeAllRanges();
      sel.addRange(next);
    } else {
      const beforeRange = document.createRange();
      beforeRange.selectNodeContents(startCode);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      const before = beforeRange.toString();

      const afterRange = document.createRange();
      afterRange.selectNodeContents(startCode);
      afterRange.setStart(range.endContainer, range.endOffset);
      const after = afterRange.toString();

      const selected = range.toString();
      const frag = document.createDocumentFragment();
      if (before) {
        const preCode = document.createElement('code');
        preCode.textContent = before;
        frag.appendChild(preCode);
      }
      const plain = document.createTextNode(selected);
      frag.appendChild(plain);
      if (after) {
        const postCode = document.createElement('code');
        postCode.textContent = after;
        frag.appendChild(postCode);
      }
      startCode.replaceWith(frag);
      const next = document.createRange();
      next.selectNodeContents(plain);
      sel.removeAllRanges();
      sel.addRange(next);
    }
    host.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  const code = document.createElement('code');
  if (range.collapsed) {
    // Use ZWSP inside <code> so typing replaces nothing and avoids literal placeholder text.
    const text = document.createTextNode('\u200b');
    code.appendChild(text);
    range.insertNode(code);
    const next = document.createRange();
    next.setStart(text, 1);
    next.collapse(true);
    sel.removeAllRanges();
    sel.addRange(next);
  } else {
    const content = range.extractContents();
    const raw = (content.textContent ?? '').replace(/\u200b/g, '');
    if (!raw) return false;
    code.textContent = raw;
    range.insertNode(code);
    const next = document.createRange();
    next.selectNodeContents(code);
    sel.removeAllRanges();
    sel.addRange(next);
  }
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function insertStructuralElement(
  node: HTMLElement,
  focusTarget: HTMLElement | null,
  options: { collapseToEnd?: boolean; avoidNestSelector?: string } = {},
): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  const sel = window.getSelection();
  if (!range || !host || !sel) return false;

  const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const outerContainer = options.avoidNestSelector ? startEl?.closest<HTMLElement>(options.avoidNestSelector) : null;
  const blockParent = outerContainer && host.contains(outerContainer)
    ? outerContainer
    : startEl?.closest<HTMLElement>('p, div, h1, h2, h3, h4, h5, h6, blockquote, li, pre');

  if (blockParent && blockParent !== host && host.contains(blockParent) && !blockParent.closest('td, th')) {
    const canReplace = isVisuallyEmpty(blockParent.innerHTML)
      && !blockParent.classList.contains('callout-box')
      && !blockParent.classList.contains('callout-body')
      && !blockParent.classList.contains('callout-head')
      && !blockParent.classList.contains('toggle-box')
      && !blockParent.classList.contains('toggle-content');
    if (canReplace) blockParent.replaceWith(node);
    else blockParent.after(node);
  } else {
    range.collapse(false);
    range.insertNode(node);
  }
  // Ensure a trailing paragraph exists so users can continue typing below structured blocks.
  if (!node.nextElementSibling) {
    const after = document.createElement('p');
    after.innerHTML = '<br>';
    node.after(after);
  }
  const target = focusTarget ?? node;
  const nextRange = document.createRange();
  nextRange.selectNodeContents(target);
  nextRange.collapse(!options.collapseToEnd);
  sel.removeAllRanges();
  sel.addRange(nextRange);
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function extractCodeContainerText(container: Node): string {
  const nodes = Array.from(container.childNodes);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    if (child.nodeType === 3) {
      out += child.textContent ?? '';
    } else if (child.nodeType === 1) {
      const el = child as Element;
      const tag = el.tagName?.toUpperCase() ?? '';
      if (tag === 'BR') {
        // Ignore a single trailing sentinel <br> kept purely for caret placement.
        if (i < nodes.length - 1) out += '\n';
      } else if (tag === 'CODE' || tag === 'DIV' || tag === 'P') {
        if (i > 0) {
          const prev = nodes[i - 1];
          const prevEndsWithNewline = prev.nodeType === 3 && (prev.textContent ?? '').endsWith('\n');
          if (!prevEndsWithNewline) out += '\n';
        }
        out += extractCodeContainerText(el);
      } else {
        out += extractCodeContainerText(el);
      }
    }
  }
  return out;
}

/**
 * Extract plain text from a `<pre class="code-block">`, handling both a single
 * `<code>` child (with a trailing sentinel `<br>`) and legacy blocks that were
 * split into multiple sibling `<code>` elements on Enter.
 */
export function extractCodeBlockText(pre: Element): string {
  const childCodes = Array.from(pre.childNodes).filter(
    (node): node is Element => node.nodeType === 1 && (node as Element).tagName?.toUpperCase() === 'CODE',
  );
  if (childCodes.length > 1) {
    return childCodes.map((code) => extractCodeContainerText(code)).join('\n').replace(/\u200b/g, '');
  }
  if (childCodes.length === 1) {
    return extractCodeContainerText(childCodes[0]).replace(/\u200b/g, '');
  }
  return extractCodeContainerText(pre).replace(/\u200b/g, '');
}

/**
 * Insert plain text (including newlines) inside a `<pre class="code-block">`
 * without letting Chromium split the `<code>` container into sibling nodes.
 */
export function insertPlainTextInCodeBlock(codePre: HTMLPreElement, rawText: string): boolean {
  const text = rawText.replace(/\r\n?/g, '\n');
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!selection || !range || !codePre.contains(range.startContainer)) return false;

  let codeEl = (
    (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest('code')
    ?? codePre.querySelector('code')
  );
  if (!codeEl) {
    codeEl = document.createElement('code');
    codePre.appendChild(codeEl);
  }

  range.deleteContents();
  if (range.startContainer === codePre) {
    range.selectNodeContents(codeEl);
    range.collapse(false);
  }

  const node = document.createTextNode(text);
  range.insertNode(node);

  const scopeEl = codeEl.contains(node) ? codeEl : codePre;
  if (text.endsWith('\n')) {
    const probe = document.createRange();
    probe.setStartAfter(node);
    probe.setEnd(scopeEl, scopeEl.childNodes.length);
    if (probe.toString().length === 0 && !probe.cloneContents().querySelector('br')) {
      node.after(document.createElement('br'));
    }
  }

  const next = document.createRange();
  next.setStartAfter(node);
  next.collapse(true);
  selection.removeAllRanges();
  selection.addRange(next);
  return true;
}

export function insertCodeBlock(lang = 'plaintext'): boolean {
  const range = currentEditorRange();
  if (!range) return false;
  const selected = range.collapsed ? '' : range.toString();
  if (!range.collapsed) range.deleteContents();
  const pre = document.createElement('pre');
  pre.className = 'code-block';
  pre.setAttribute('data-lang', lang);
  const code = document.createElement('code');
  if (selected) code.textContent = selected;
  else code.innerHTML = '<br>';
  pre.appendChild(code);
  return insertStructuralElement(pre, code, { collapseToEnd: Boolean(selected), avoidNestSelector: 'pre.code-block' });
}

export function insertCalloutBox(kind: 'info' | 'tip' | 'warn' | 'important' = 'info'): boolean {
  const range = currentEditorRange();
  if (!range) return false;
  const meta = CALLOUT_VARIANTS.find((v) => v.value === kind) ?? CALLOUT_VARIANTS[0];
  const selected = range.collapsed ? '' : range.toString();
  if (!range.collapsed) range.deleteContents();
  const box = document.createElement('div');
  box.className = 'callout-box';
  box.setAttribute('data-callout', kind);
  const head = document.createElement('div');
  head.className = 'callout-head';
  head.textContent = meta.label;
  const body = document.createElement('div');
  body.className = 'callout-body';
  const p = document.createElement('p');
  if (selected) p.textContent = selected;
  else p.innerHTML = '<br>';
  body.appendChild(p);
  box.append(head, body);
  return insertStructuralElement(box, p, { collapseToEnd: Boolean(selected), avoidNestSelector: '.callout-box' });
}

export function insertToggleBox(): boolean {
  const range = currentEditorRange();
  if (!range) return false;
  const selected = range.collapsed ? '' : range.toString();
  if (!range.collapsed) range.deleteContents();
  const box = document.createElement('div');
  box.className = 'toggle-box';
  box.setAttribute('data-toggle', 'true');
  box.setAttribute('data-collapsed', 'false');
  const summary = document.createElement('div');
  summary.className = 'toggle-summary';
  const arrow = document.createElement('span');
  arrow.className = 'toggle-arrow';
  const title = document.createElement('span');
  title.className = 'toggle-title';
  if (selected) title.textContent = selected;
  else title.innerHTML = '<br>';
  summary.append(arrow, title);
  const content = document.createElement('div');
  content.className = 'toggle-content';
  const p = document.createElement('p');
  p.innerHTML = '<br>';
  content.appendChild(p);
  box.append(summary, content);
  return insertStructuralElement(box, selected ? p : title, { collapseToEnd: Boolean(selected) });
}

export function insertHorizontalRule(): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  if (!range || !host) return false;
  const hr = document.createElement('hr');
  const p = document.createElement('p');
  p.innerHTML = '<br>';
  const sel = window.getSelection();
  range.collapse(false);
  range.insertNode(hr);
  hr.after(p);
  if (sel) {
    const next = document.createRange();
    next.setStart(p, 0);
    next.collapse(true);
    sel.removeAllRanges();
    sel.addRange(next);
  }
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

export function captureFormatPaintStyle(): FormatPaintStyle | null {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  if (!range || !host) return null;
  const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!el) return null;
  const style = getComputedStyle(el);
  const textDeco = style.textDecorationLine || style.textDecoration || '';
  const bgEl = el.closest<HTMLElement>('span[style*="background-color"], mark');
  const highlight = bgEl ? getComputedStyle(bgEl).backgroundColor : 'transparent';
  const htmlEl = el instanceof HTMLElement ? el : null;
  return {
    fontFamily: htmlEl?.style.fontFamily || style.fontFamily || '',
    fontSize: htmlEl?.style.fontSize || style.fontSize || '15px',
    color: style.color || '',
    highlight: highlight && highlight !== 'rgba(0, 0, 0, 0)' ? highlight : 'transparent',
    bold: Number.parseInt(style.fontWeight, 10) >= 600 || style.fontWeight === 'bold' || Boolean(el.closest('b, strong')),
    italic: style.fontStyle === 'italic' || Boolean(el.closest('i, em')),
    underline: textDeco.includes('underline') || Boolean(el.closest('u')),
    strike: textDeco.includes('line-through') || Boolean(el.closest('s, strike, del')),
    sup: Boolean(el.closest('sup')),
    sub: Boolean(el.closest('sub')),
  };
}

export function applyFormatPaintStyle(paint: FormatPaintStyle): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  if (!range || !host || range.collapsed) return false;
  const toggleFlag = (cmd: string, want: boolean) => {
    const active = queryCmdState(cmd);
    if (active !== want) exec(cmd);
  };
  toggleFlag('bold', paint.bold);
  toggleFlag('italic', paint.italic);
  toggleFlag('underline', paint.underline);
  toggleFlag('strikeThrough', paint.strike);
  toggleFlag('superscript', paint.sup);
  toggleFlag('subscript', paint.sub);
  applyInlineStyle({
    'font-family': paint.fontFamily,
    'font-size': paint.fontSize,
    color: paint.color,
    'background-color': paint.highlight === 'transparent' ? 'transparent' : paint.highlight,
  }, false);
  return true;
}

/** Serialize a live `.block-editable` element to clean persistent HTML. */
export function serializeRichTextElement(el: HTMLElement): string {
  const clone = el.cloneNode(true) as HTMLElement;
  makeEquationsStatic(clone);
  normalizeTodoMarkers(clone, false);
  clone.querySelectorAll(TODO_MARKER_SELECTOR).forEach((marker) => {
    for (const attribute of ['tabindex', 'role', 'aria-checked', 'aria-label']) marker.removeAttribute(attribute);
  });
  clone.querySelectorAll('[data-mobile-inline-table-scroll]').forEach((wrap) => wrap.replaceWith(...Array.from(wrap.childNodes)));
  clone.querySelectorAll('.inline-table-resize-handle').forEach((handle) => handle.remove());
  clone.querySelectorAll('[data-table-picked]').forEach((cell) => cell.removeAttribute('data-table-picked'));
  clone.querySelectorAll('[data-col-label]').forEach((cell) => cell.removeAttribute('data-col-label'));
  clone.querySelectorAll<HTMLElement>('[data-row-label]').forEach((cell) => {
    cell.removeAttribute('data-row-label');
    cell.style.removeProperty('--row-label-offset');
    if (!cell.getAttribute('style')?.trim()) cell.removeAttribute('style');
  });
  clone.querySelectorAll('[data-formula-ref-pick]').forEach((cell) => cell.removeAttribute('data-formula-ref-pick'));
  clone.querySelectorAll('[data-formula-editing]').forEach((cell) => cell.removeAttribute('data-formula-editing'));
  clone.querySelectorAll('[data-outline-label]').forEach((heading) => heading.removeAttribute('data-outline-label'));
  clone.querySelectorAll('[data-outline-hidden]').forEach((node) => node.removeAttribute('data-outline-hidden'));
  clone.querySelectorAll<HTMLTableElement>('table.inline-table').forEach((table) => {
    if (table.dataset.width) table.style.width = `${table.dataset.width}px`;
    table.removeAttribute('data-width');
    table.removeAttribute('data-resize-title');
    table.removeAttribute('data-coords-visible');
  });
  clone.querySelectorAll('[data-search-hit], [data-search-current], [data-ocr-active]').forEach((node) => {
    node.removeAttribute('data-search-hit');
    node.removeAttribute('data-search-current');
    node.removeAttribute('data-ocr-active');
  });
  clone.querySelectorAll('img[data-asset-id]').forEach((img) => img.removeAttribute('src'));
  normalizeListNesting(clone);
  return clone.innerHTML;
}
