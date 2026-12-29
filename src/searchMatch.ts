/**
 * Contiguous-run DOM Range search across pure inline formatting tags,
 * breaking on non-text objects (images, equations, todos, tags, line breaks)
 * and mapping Unicode case-folding offsets accurately back to DOM positions.
 */

const BLOCK_BOUNDARIES = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG', 'DIV',
  'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2',
  'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'LI', 'MAIN', 'NAV', 'OL', 'P',
  'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD',
  'TR', 'UL',
]);
const ATOMIC_BREAKS = new Set([
  'BR', 'HR', 'IMG', 'SVG', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'VIDEO',
  'AUDIO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'MATH',
]);
const ALWAYS_SKIP_SELECTOR = '.inline-equation, .todo, .semantic-tag, script, style';
const COLLAPSED_SKIP_SELECTOR = '[data-outline-hidden="true"], .toggle-box[data-collapsed="true"] > .toggle-content';

interface BoundaryPoint {
  node: Text;
  offset: number;
}

export function collectTextMatchRanges(
  host: HTMLElement,
  needle: string,
  options: { includeCollapsed?: boolean } = {},
): Range[] {
  const q = needle.toLowerCase();
  if (!q) return [];
  const skipSelector = options.includeCollapsed
    ? ALWAYS_SKIP_SELECTOR
    : `${ALWAYS_SKIP_SELECTOR}, ${COLLAPSED_SKIP_SELECTOR}`;

  const runs: Text[][] = [];
  let currentRun: Text[] = [];
  const flushRun = () => {
    if (currentRun.length > 0) {
      runs.push(currentRun);
      currentRun = [];
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      if ((textNode.nodeValue?.length ?? 0) > 0) currentRun.push(textNode);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (el.matches(skipSelector) || ATOMIC_BREAKS.has(el.tagName)) {
      flushRun();
      return;
    }
    const isBlock = el !== host && BLOCK_BOUNDARIES.has(el.tagName);
    if (isBlock) flushRun();
    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child);
    }
    if (isBlock) flushRun();
  };

  walk(host);
  flushRun();

  const ranges: Range[] = [];
  for (const run of runs) {
    let hay = '';
    const startMap: (BoundaryPoint | null)[] = [];
    const endMap: (BoundaryPoint | null)[] = [];

    for (const node of run) {
      const raw = node.nodeValue ?? '';
      for (let i = 0; i < raw.length; ) {
        const cp = raw.codePointAt(i)!;
        const unitLen = cp > 0xffff ? 2 : 1;
        const slice = raw.slice(i, i + unitLen);
        const folded = slice.toLowerCase();
        const foldedLen = folded.length;
        for (let k = 0; k < foldedLen; k += 1) {
          startMap.push(k === 0 ? { node, offset: i } : null);
          endMap.push(k === foldedLen - 1 ? { node, offset: i + unitLen } : null);
        }
        hay += folded;
        i += unitLen;
      }
    }

    let from = 0;
    while (from <= hay.length - q.length) {
      const at = hay.indexOf(q, from);
      if (at < 0) break;
      const startPos = startMap[at];
      const endPos = endMap[at + q.length - 1];
      if (startPos && endPos) {
        const range = document.createRange();
        range.setStart(startPos.node, startPos.offset);
        range.setEnd(endPos.node, endPos.offset);
        ranges.push(range);
        from = at + q.length;
      } else {
        from = at + 1;
      }
    }
  }
  return ranges;
}
