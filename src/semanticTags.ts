export const SEMANTIC_TAGS = {
  important: { label: '重要', icon: '★' },
  issue: { label: '问题', icon: '!' },
  definition: { label: '定义', icon: '◆' },
} as const;

export type SemanticTag = keyof typeof SEMANTIC_TAGS;

const ALLOWED = new Set<string>(Object.keys(SEMANTIC_TAGS));
const LINE_BLOCK_SELECTOR = 'p, div, li, h1, h2, h3, h4, h5, h6, blockquote';

export function isSemanticTag(value: string | null): value is SemanticTag {
  return value !== null && ALLOWED.has(value);
}

/** Stable, data-attribute based marker; unrelated classes (including todo) are untouched. */
export function semanticTagHtml(tag: SemanticTag): string {
  return `<span class="semantic-tag" data-semantic-tag="${tag}" contenteditable="false">${SEMANTIC_TAGS[tag].icon} ${SEMANTIC_TAGS[tag].label}</span>&#8203;`;
}

/** Retain only the three known semantic tag values in imported/editor HTML. */
export function normalizeSemanticTag(element: Element): boolean {
  const value = element.getAttribute('data-semantic-tag');
  if (!isSemanticTag(value)) return false;
  for (const attr of Array.from(element.attributes)) element.removeAttribute(attr.name);
  element.className = 'semantic-tag';
  element.setAttribute('data-semantic-tag', value);
  element.setAttribute('contenteditable', 'false');
  element.textContent = `${SEMANTIC_TAGS[value].icon} ${SEMANTIC_TAGS[value].label}`;
  return true;
}

function getActiveRange(explicitRange?: Range | null): Range | null {
  if (explicitRange) return explicitRange;
  const selection = document.getSelection();
  if (!selection?.rangeCount) return null;
  return selection.getRangeAt(0);
}

function resolveCurrentLineScope(explicitRange?: Range | null): {
  host: HTMLElement;
  lineEl: HTMLElement | null;
  lineFirstNode: Node | null;
  range: Range;
} | null {
  const range = getActiveRange(explicitRange);
  if (!range) return null;
  const start = range.startContainer;
  const startEl = start instanceof Element ? start : start.parentElement;
  const host = startEl?.closest<HTMLElement>('.block-editable, .cell-editable');
  if (!host) return null;

  // Find innermost block line strictly inside host (includes Chrome's default <div> lines).
  let cur: HTMLElement | null = startEl instanceof HTMLElement ? startEl : startEl?.parentElement ?? null;
  let lineEl: HTMLElement | null = null;
  while (cur && cur !== host) {
    if (cur.matches(LINE_BLOCK_SELECTOR)) {
      lineEl = cur;
      break;
    }
    cur = cur.parentElement;
  }
  if (lineEl) {
    return { host, lineEl, lineFirstNode: lineEl.firstChild, range };
  }

  // Fallback for bare <br>-separated lines directly inside host: find first node of this visual line.
  let directChild: Node | null = start;
  if (directChild === host) {
    const idx = Math.max(0, Math.min(range.startOffset, host.childNodes.length - 1));
    directChild = host.childNodes[idx] ?? null;
  } else {
    while (directChild && directChild.parentNode !== host) directChild = directChild.parentNode;
  }
  if (!directChild) {
    return { host, lineEl: null, lineFirstNode: host.firstChild, range };
  }

  let first: Node = directChild;
  while (first.previousSibling && first.previousSibling.nodeName !== 'BR') {
    if (first.previousSibling instanceof HTMLElement && first.previousSibling.matches(LINE_BLOCK_SELECTOR)) break;
    first = first.previousSibling;
  }
  return { host, lineEl: null, lineFirstNode: first, range };
}

function findMarkerInCurrentLine(selector: string, explicitRange?: Range | null): HTMLElement | null {
  const resolved = resolveCurrentLineScope(explicitRange);
  if (!resolved) return null;
  const { host, lineEl, lineFirstNode } = resolved;

  if (lineEl) {
    return lineEl.querySelector<HTMLElement>(selector);
  }
  if (!lineFirstNode) {
    return host.querySelector<HTMLElement>(selector);
  }

  for (let node: Node | null = lineFirstNode; node; node = node.nextSibling) {
    if (node.nodeName === 'BR') break;
    if (node instanceof HTMLElement) {
      if (node.matches(LINE_BLOCK_SELECTOR)) break;
      if (node.matches(selector)) return node;
      const nested = node.querySelector<HTMLElement>(selector);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Insert a tag/todo marker at the start of the current paragraph/line (OneNote style),
 * placing it right after any existing leading todo/semantic-tag badges so text is never split.
 */
export function insertMarkerAtCurrentLineStart(html: string): boolean {
  const resolved = resolveCurrentLineScope();
  if (!resolved) return false;
  const { host, lineEl, lineFirstNode, range } = resolved;
  const selection = document.getSelection();
  const savedAnchorNode = selection?.anchorNode ?? range.startContainer;
  const savedAnchorOffset = selection?.anchorOffset ?? range.startOffset;
  const savedFocusNode = selection?.focusNode ?? range.endContainer;
  const savedFocusOffset = selection?.focusOffset ?? range.endOffset;

  // If the current line is bare text directly inside .block-editable / .cell-editable,
  // wrap just this visual line in a <div> so OneNote-style hanging indent applies strictly
  // to this paragraph rather than sibling <br>-separated lines.
  let targetLineEl: HTMLElement | null = lineEl;
  if (!targetLineEl && lineFirstNode && lineFirstNode.parentNode === host) {
    const wrapper = document.createElement('div');
    const nodesToWrap: Node[] = [];
    let cur: Node | null = lineFirstNode;
    while (cur) {
      if (cur.nodeName === 'BR') break;
      if (cur instanceof HTMLElement && cur.matches(LINE_BLOCK_SELECTOR)) break;
      nodesToWrap.push(cur);
      cur = cur.nextSibling;
    }
    if (nodesToWrap.length > 0) {
      host.insertBefore(wrapper, nodesToWrap[0]);
      for (const n of nodesToWrap) wrapper.appendChild(n);
      // Remove a trailing <br> separator if it immediately follows the newly wrapped block.
      if (wrapper.nextSibling?.nodeName === 'BR') wrapper.nextSibling.remove();
      targetLineEl = wrapper;
    }
  }

  const parent: HTMLElement = targetLineEl ?? host;
  const lineWasEmpty = (targetLineEl ? targetLineEl.textContent ?? '' : '')
    .replace(/\u200b/g, '')
    .trim().length === 0 && !targetLineEl?.querySelector('img, .inline-equation');

  // Skip past any leading todo/semantic-tag badges and their trailing zero-width spaces.
  let insertBefore: Node | null = targetLineEl ? targetLineEl.firstChild : lineFirstNode;
  while (insertBefore) {
    if (insertBefore instanceof HTMLElement && insertBefore.matches('span.todo, span.semantic-tag')) {
      insertBefore = insertBefore.nextSibling;
      continue;
    }
    if (insertBefore.nodeType === Node.TEXT_NODE && (insertBefore.textContent ?? '').replace(/\u200b/g, '') === '') {
      insertBefore = insertBefore.nextSibling;
      continue;
    }
    break;
  }

  const template = document.createElement('template');
  template.innerHTML = html;
  const frag = template.content;
  const lastInserted = frag.lastChild;
  if (!lastInserted) return false;

  parent.insertBefore(frag, insertBefore);

  if (selection) {
    try {
      if (lineWasEmpty) {
        const nextRange = document.createRange();
        if (lastInserted.nodeType === Node.TEXT_NODE) {
          nextRange.setStart(lastInserted, lastInserted.textContent?.length ?? 0);
        } else {
          nextRange.setStartAfter(lastInserted);
        }
        nextRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(nextRange);
      } else if (savedAnchorNode.isConnected && savedFocusNode.isConnected) {
        const clamp = (n: Node, off: number) =>
          Math.min(off, n.nodeType === Node.TEXT_NODE ? (n.textContent?.length ?? 0) : n.childNodes.length);
        selection.setBaseAndExtent(
          savedAnchorNode,
          clamp(savedAnchorNode, savedAnchorOffset),
          savedFocusNode,
          clamp(savedFocusNode, savedFocusOffset),
        );
      }
    } catch {
      /* noop */
    }
  }

  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/**
 * Find a semantic tag of the given kind that belongs to the current line/paragraph
 * around the selection. Used to make the toolbar buttons toggle:
 * clicking "重要" twice inserts and then removes the marker.
 */
export function findSemanticTagAtSelection(tag: SemanticTag, range?: Range | null): HTMLElement | null {
  return findMarkerInCurrentLine(`span.semantic-tag[data-semantic-tag="${tag}"]`, range);
}

export function findTodoAtSelection(range?: Range | null): HTMLElement | null {
  return findMarkerInCurrentLine('span.todo', range);
}

export function getActiveTagFlagsAtSelection(range?: Range | null): {
  todo: boolean;
  important: boolean;
  issue: boolean;
  definition: boolean;
} {
  return {
    todo: Boolean(findTodoAtSelection(range)),
    important: Boolean(findSemanticTagAtSelection('important', range)),
    issue: Boolean(findSemanticTagAtSelection('issue', range)),
    definition: Boolean(findSemanticTagAtSelection('definition', range)),
  };
}

export function removeSemanticTagElement(element: HTMLElement): boolean {
  const host = element.closest<HTMLElement>('.block-editable, .cell-editable');
  const parent = element.parentNode;
  if (!parent) return false;
  const next = element.nextSibling;
  if (next?.nodeType === Node.TEXT_NODE && next.textContent?.startsWith('\u200b')) {
    next.textContent = next.textContent.slice(1);
    if (next.textContent.length === 0) next.parentNode?.removeChild(next);
  }
  element.remove();
  if (host) host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

export function toggleSemanticTagAtSelection(tag: SemanticTag, fallbackInsert?: () => void): void {
  const existing = findSemanticTagAtSelection(tag);
  if (existing) {
    removeSemanticTagElement(existing);
    return;
  }
  if (!insertMarkerAtCurrentLineStart(semanticTagHtml(tag)) && fallbackInsert) {
    fallbackInsert();
  }
}

export function toggleTodoAtSelection(fallbackInsert?: () => void): void {
  const existing = findTodoAtSelection();
  if (existing) {
    removeSemanticTagElement(existing);
    return;
  }
  if (!insertMarkerAtCurrentLineStart('<span class="todo" data-checked="false"></span>&#8203;') && fallbackInsert) {
    fallbackInsert();
  }
}
