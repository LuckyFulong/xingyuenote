/**
 * Shared formatting and clear-format helpers for inline tables (`TextBlock`),
 * standalone table blocks (`TableBlock`), and Ribbon text/cell actions.
 */

const INLINE_FORMAT_TAGS = new Set([
  'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'SUP', 'SUB', 'MARK', 'FONT',
]);

const TEXT_ONLY_STYLE_PROPS = [
  'font-weight',
  'font-style',
  'text-decoration',
  'text-decoration-line',
  'font-size',
  'font-family',
  'color',
];

const CLEAR_STYLE_PROPS = [
  ...TEXT_ONLY_STYLE_PROPS,
  'background-color',
  'background',
];

function unwrapNode(node: Element) {
  const parent = node.parentNode;
  if (!parent) return;
  while (node.firstChild) parent.insertBefore(node.firstChild, node);
  node.remove();
}

function stripInlineStyles(el: HTMLElement) {
  for (const prop of CLEAR_STYLE_PROPS) {
    el.style.removeProperty(prop);
  }
  if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
}

/**
 * Strip text formatting inside an element (`<td>`/`<th>` or temporary wrapper)
 * while preserving links, images, equations, line breaks, and text.
 */
export function clearElementFormatting(root: HTMLElement, clearCellStyles = true) {
  if (clearCellStyles) stripInlineStyles(root);

  // Unwrap inline format wrappers and style-only spans (iterate snapshots bottom-up).
  const elements = Array.from(root.querySelectorAll('*')).reverse();
  for (const el of elements) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.matches('a, img, br, .inline-equation, .todo, .semantic-tag, .code-block, .code-block *, .callout-head, .toggle-arrow')) {
      if (el.matches('a')) stripInlineStyles(el);
      continue;
    }
    if (el.tagName === 'CODE' && !el.closest('pre')) {
      unwrapNode(el);
      continue;
    }
    if (INLINE_FORMAT_TAGS.has(el.tagName)) {
      unwrapNode(el);
      continue;
    }
    if (/^H[1-6]$/.test(el.tagName)) {
      const p = root.ownerDocument.createElement('p');
      while (el.firstChild) p.appendChild(el.firstChild);
      el.replaceWith(p);
      continue;
    }
    stripInlineStyles(el);
    if (el.tagName === 'SPAN') el.removeAttribute('data-highlight');
    if (el.tagName === 'SPAN' && el.attributes.length === 0) {
      unwrapNode(el);
    }
  }
}

/** Clear formatting on the current DOM Range (safe inside both text blocks and table cells). */
export function clearSelectionFormatting() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const anchorNode = range.startContainer;
  const anchorEl = anchorNode instanceof Element ? anchorNode : anchorNode.parentElement;
  const cell = anchorEl?.closest<HTMLTableCellElement>('td, th');
  const host = anchorEl?.closest<HTMLElement>('.block-editable, .cell-editable');
  if (!host) return;

  if (range.collapsed) {
    if (cell) {
      clearElementFormatting(cell, true);
    } else {
      const block = anchorEl?.closest<HTMLElement>('h1, h2, h3, h4, h5, h6, p, li, div');
      if (block && block !== host && host.contains(block)) {
        if (/^H[1-6]$/.test(block.tagName)) {
          const p = document.createElement('p');
          while (block.firstChild) p.appendChild(block.firstChild);
          block.replaceWith(p);
          clearElementFormatting(p, true);
          const next = document.createRange();
          next.selectNodeContents(p);
          next.collapse(false);
          selection.removeAllRanges();
          selection.addRange(next);
        } else {
          clearElementFormatting(block, true);
        }
      }
    }
    host.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }

  // Non-collapsed range: run native removeFormat first, then unwrap tags execCommand misses (mark, sup, sub, s, span).
  document.execCommand('removeFormat');
  const live = selection.rangeCount ? selection.getRangeAt(0) : range;
  const container = live.commonAncestorContainer;
  const root = container instanceof HTMLElement ? container : container.parentElement;
  if (root) {
    for (const el of Array.from(root.querySelectorAll('code, mark, sup, sub, s, strike, del, font, span[style]')).reverse()) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.closest('.inline-equation, .todo, .semantic-tag, pre')) continue;
      if (!live.intersectsNode(el)) continue;
      if (el.tagName === 'SPAN') {
        stripInlineStyles(el);
        if (el.attributes.length === 0) unwrapNode(el);
      } else {
        unwrapNode(el);
      }
    }
  }
  if (cell && cell.contains(live.commonAncestorContainer)) {
    // Only clear text-level styles on the cell itself when all non-empty text in the cell is selected;
    // preserve cell background shading so clearing a word's formatting doesn't wipe the cell fill.
    const texts: Text[] = [];
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if ((node.textContent ?? '').replace(/\u200b/g, '').trim()) texts.push(node as Text);
    }
    const fullySelected = texts.length > 0 && texts.every((text) => {
      if (!live.intersectsNode(text)) return false;
      const textRange = document.createRange();
      textRange.selectNodeContents(text);
      return live.compareBoundaryPoints(Range.START_TO_START, textRange) <= 0
        && live.compareBoundaryPoints(Range.END_TO_END, textRange) >= 0;
    });
    if (fullySelected) {
      for (const prop of TEXT_ONLY_STYLE_PROPS) cell.style.removeProperty(prop);
      if (!cell.getAttribute('style')?.trim()) cell.removeAttribute('style');
    }
  } else if (!cell) {
    const heading = anchorEl?.closest<HTMLElement>('h1, h2, h3, h4, h5, h6');
    if (heading && host.contains(heading)) {
      document.execCommand('formatBlock', false, '<p>');
    }
    for (const block of Array.from(host.querySelectorAll<HTMLElement>('p, div, li, blockquote'))) {
      if (!block.style.fontSize || !live.intersectsNode(block)) continue;
      const texts: Text[] = [];
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node.textContent ?? '').replace(/\u200b/g, '').trim()) texts.push(node as Text);
      }
      const fullySelected = texts.length > 0 && texts.every((text) => {
        if (!live.intersectsNode(text)) return false;
        const textRange = document.createRange();
        textRange.selectNodeContents(text);
        return live.compareBoundaryPoints(Range.START_TO_START, textRange) <= 0
          && live.compareBoundaryPoints(Range.END_TO_END, textRange) >= 0;
      });
      if (fullySelected) {
        block.style.removeProperty('font-size');
        if (!block.getAttribute('style')?.trim()) block.removeAttribute('style');
      }
    }
  }
  host.dispatchEvent(new Event('input', { bubbles: true }));
}

function toggleDecorationLine(targets: HTMLElement[], token: 'underline' | 'line-through') {
  const shouldAdd = targets.some((target) => {
    const computed = getComputedStyle(target).textDecorationLine;
    return !computed.includes(token);
  });
  for (const target of targets) {
    const current = new Set(
      (target.style.textDecorationLine || getComputedStyle(target).textDecorationLine || '')
        .split(/\s+/)
        .filter((part) => part === 'underline' || part === 'line-through'),
    );
    if (shouldAdd) current.add(token);
    else current.delete(token);
    const next = [...current].join(' ');
    target.style.textDecorationLine = next || 'none';
    // Remove conflicting nested <u> / <s> tags when toggling off.
    if (!shouldAdd) {
      const selector = token === 'underline' ? 'u' : 's, strike, del';
      target.querySelectorAll(selector).forEach((el) => unwrapNode(el));
    }
  }
}

function toggleScriptTag(targets: HTMLElement[], tag: 'SUP' | 'SUB') {
  const opposite = tag === 'SUP' ? 'SUB' : 'SUP';
  const allHave = targets.length > 0 && targets.every((target) => {
    const text = (target.textContent ?? '').trim();
    if (!text) return false;
    return Boolean(target.querySelector(tag.toLowerCase()));
  });

  for (const target of targets) {
    target.querySelectorAll(opposite.toLowerCase()).forEach((el) => unwrapNode(el));
    if (allHave) {
      target.querySelectorAll(tag.toLowerCase()).forEach((el) => unwrapNode(el));
    } else if (!target.querySelector(tag.toLowerCase())) {
      const nodes = Array.from(target.childNodes);
      const isEmptyBr = nodes.length === 1 && nodes[0] instanceof HTMLBRElement;
      if (nodes.length > 0 && !isEmptyBr) {
        const wrapper = target.ownerDocument.createElement(tag.toLowerCase());
        nodes.forEach((n) => wrapper.appendChild(n));
        target.appendChild(wrapper);
      }
    }
  }
}

function applyHighlightToElement(target: HTMLElement, color: string) {
  // Unwrap existing highlight marks/spans first so highlights don't stack.
  target.querySelectorAll<HTMLElement>('mark, span[data-highlight]').forEach((el) => unwrapNode(el));
  if (!color || color === 'transparent') {
    target.querySelectorAll<HTMLElement>('span[style*="background"]').forEach((el) => {
      el.style.removeProperty('background-color');
      el.style.removeProperty('background');
      if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
      if (el.tagName === 'SPAN' && el.attributes.length === 0) unwrapNode(el);
    });
    return;
  }
  const nodes = Array.from(target.childNodes);
  const isEmptyBr = nodes.length === 1 && nodes[0] instanceof HTMLBRElement;
  if (nodes.length === 0 || isEmptyBr) return;
  const span = target.ownerDocument.createElement('span');
  span.dataset.highlight = 'true';
  span.style.backgroundColor = color;
  nodes.forEach((n) => span.appendChild(n));
  target.appendChild(span);
}

function stripDescendantStyleProp(root: HTMLElement, cssProp: string, legacyFontAttr?: 'size' | 'face' | 'color') {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('*')).reverse();
  for (const el of nodes) {
    if (el.closest('.inline-equation, .todo, .semantic-tag, pre, code')) continue;
    if (el.style.getPropertyValue(cssProp)) {
      el.style.removeProperty(cssProp);
      if (!el.getAttribute('style')?.trim()) el.removeAttribute('style');
    }
    if (legacyFontAttr && el.tagName === 'FONT' && el.hasAttribute(legacyFontAttr)) {
      el.removeAttribute(legacyFontAttr);
    }
    if ((el.tagName === 'SPAN' || el.tagName === 'FONT') && el.attributes.length === 0) {
      unwrapNode(el);
    }
  }
}

/**
 * Apply a text-formatting action across one or more `<td>`/`<th>` elements.
 * Returns `true` if `action` was handled.
 */
export function applyCellTextAction(targets: HTMLElement[], action: string): boolean {
  if (targets.length === 0) return false;

  if (action === 'bold') {
    const active = targets.some((target) => {
      const value = getComputedStyle(target).fontWeight;
      return value !== '700' && value !== 'bold' && Number(value) < 600;
    });
    targets.forEach((target) => {
      stripDescendantStyleProp(target, 'font-weight');
      target.style.fontWeight = active ? '700' : '400';
      if (!active) target.querySelectorAll('b, strong').forEach((el) => unwrapNode(el));
    });
    return true;
  }

  if (action === 'italic') {
    const active = targets.some((target) => getComputedStyle(target).fontStyle !== 'italic');
    targets.forEach((target) => {
      stripDescendantStyleProp(target, 'font-style');
      target.style.fontStyle = active ? 'italic' : 'normal';
      if (!active) target.querySelectorAll('i, em').forEach((el) => unwrapNode(el));
    });
    return true;
  }

  if (action === 'underline') {
    toggleDecorationLine(targets, 'underline');
    return true;
  }

  if (action === 'strikeThrough') {
    toggleDecorationLine(targets, 'line-through');
    return true;
  }

  if (action === 'superscript') {
    toggleScriptTag(targets, 'SUP');
    return true;
  }

  if (action === 'subscript') {
    toggleScriptTag(targets, 'SUB');
    return true;
  }

  if (action.startsWith('highlight:')) {
    const color = action.slice('highlight:'.length);
    targets.forEach((target) => applyHighlightToElement(target, color));
    return true;
  }

  if (action.startsWith('fontSize:')) {
    const size = Number(action.slice('fontSize:'.length));
    if (Number.isFinite(size)) {
      targets.forEach((target) => {
        stripDescendantStyleProp(target, 'font-size', 'size');
        target.style.fontSize = `${size}px`;
      });
    }
    return true;
  }

  if (action.startsWith('fontFamily:')) {
    const family = action.slice('fontFamily:'.length);
    targets.forEach((target) => {
      stripDescendantStyleProp(target, 'font-family', 'face');
      target.style.fontFamily = family;
    });
    return true;
  }

  if (action.startsWith('textColor:')) {
    const color = action.slice('textColor:'.length);
    if (color === 'auto') {
      targets.forEach((target) => {
        target.style.removeProperty('color');
        if (!target.getAttribute('style')?.trim()) target.removeAttribute('style');
        stripDescendantStyleProp(target, 'color', 'color');
      });
    } else {
      targets.forEach((target) => {
        stripDescendantStyleProp(target, 'color', 'color');
        target.style.color = color;
      });
    }
    return true;
  }

  if (action === 'clearFormat') {
    targets.forEach((target) => clearElementFormatting(target, true));
    return true;
  }

  return false;
}

/** Transform a cell HTML string using the same formatting rules (used by `TableBlock`). */
export function transformCellHtml(html: string, action: string): string {
  if (typeof document === 'undefined') return html;
  const host = document.createElement('div');
  host.innerHTML = html || '';
  if (action === 'clearFormat') {
    clearElementFormatting(host, true);
    return host.innerHTML;
  }
  const shouldWrap = (tag: string, selector: string, opposite?: string) => {
    if (opposite) host.querySelectorAll(opposite).forEach((el) => unwrapNode(el));
    const existing = host.querySelectorAll(selector);
    if (existing.length > 0 && host.textContent?.trim()) {
      existing.forEach((el) => unwrapNode(el));
      return;
    }
    if (!host.textContent?.trim()) return;
    const el = document.createElement(tag);
    while (host.firstChild) el.appendChild(host.firstChild);
    host.appendChild(el);
  };
  if (action === 'bold') shouldWrap('strong', 'b, strong');
  else if (action === 'italic') shouldWrap('em', 'i, em');
  else if (action === 'underline') shouldWrap('u', 'u');
  else if (action === 'strikeThrough') shouldWrap('s', 's, strike, del');
  else if (action === 'superscript') shouldWrap('sup', 'sup', 'sub');
  else if (action === 'subscript') shouldWrap('sub', 'sub', 'sup');
  else if (action.startsWith('highlight:')) applyHighlightToElement(host, action.slice('highlight:'.length));
  else if (action.startsWith('textColor:')) {
    const color = action.slice('textColor:'.length);
    stripDescendantStyleProp(host, 'color', 'color');
    if (color !== 'auto' && host.textContent?.trim()) {
      const span = document.createElement('span');
      span.style.color = color;
      while (host.firstChild) span.appendChild(host.firstChild);
      host.appendChild(span);
    }
  } else if (action.startsWith('fontSize:')) {
    const size = Number(action.slice('fontSize:'.length));
    stripDescendantStyleProp(host, 'font-size', 'size');
    if (Number.isFinite(size) && host.textContent?.trim()) {
      const span = document.createElement('span');
      span.style.fontSize = `${size}px`;
      while (host.firstChild) span.appendChild(host.firstChild);
      host.appendChild(span);
    }
  } else if (action.startsWith('fontFamily:')) {
    const family = action.slice('fontFamily:'.length);
    stripDescendantStyleProp(host, 'font-family', 'face');
    if (host.textContent?.trim()) {
      const span = document.createElement('span');
      span.style.fontFamily = family;
      while (host.firstChild) span.appendChild(host.firstChild);
      host.appendChild(span);
    }
  }
  return host.innerHTML;
}
