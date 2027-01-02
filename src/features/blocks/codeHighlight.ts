/**
 * Zero-dependency syntax highlighter for XingYueNote's 8 built-in code languages.
 *
 * Uses the CSS Custom Highlight API (`CSS.highlights`) inside the live editor so
 * `<code>` stays 100% pure text (never mutating DOM with `<span>` tags, keeping
 * undo/redo, IME composition, clipboard copy, sync hashes, and backups clean).
 *
 * For static HTML/PDF exports, `renderHighlightedCodeHtml` emits `<span class="tk-*">`.
 */

export type SyntaxTokenKind =
  | 'comment'
  | 'keyword'
  | 'string'
  | 'number'
  | 'function'
  | 'type'
  | 'tag'
  | 'attr'
  | 'operator'
  | 'variable'
  | 'meta';

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  start: number;
  end: number;
}

interface TokenRule {
  kind: SyntaxTokenKind;
  pattern: string;
}

export interface CodeLanguageMeta {
  value: string;
  label: string;
  short: string;
  dot: string;
}

export const CODE_LANGUAGE_META: readonly CodeLanguageMeta[] = [
  { value: 'plaintext', label: '纯文本', short: '', dot: '#94a3b8' },
  { value: 'typescript', label: 'TypeScript / JS', short: 'TS / JS', dot: '#3178c6' },
  { value: 'python', label: 'Python', short: 'Python', dot: '#eab308' },
  { value: 'html', label: 'HTML / XML', short: 'HTML', dot: '#e34c26' },
  { value: 'css', label: 'CSS', short: 'CSS', dot: '#264de4' },
  { value: 'json', label: 'JSON', short: 'JSON', dot: '#10b981' },
  { value: 'sql', label: 'SQL', short: 'SQL', dot: '#8b5cf6' },
  { value: 'bash', label: 'Shell / Bash', short: 'Bash', dot: '#22c55e' },
];

export const SYNTAX_TOKEN_KINDS: readonly SyntaxTokenKind[] = [
  'comment',
  'keyword',
  'string',
  'number',
  'function',
  'type',
  'tag',
  'attr',
  'operator',
  'variable',
  'meta',
];

const RULES_BY_LANG: Record<string, readonly TokenRule[]> = {
  typescript: [
    { kind: 'comment', pattern: '//[^\\n]*|/\\*[\\s\\S]*?\\*/' },
    { kind: 'string', pattern: '`(?:\\\\[\\s\\S]|[^`\\\\])*`|"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'' },
    { kind: 'keyword', pattern: '\\b(?:import|export|from|type|interface|class|extends|implements|function|async|await|return|const|let|var|if|else|for|while|do|switch|case|break|continue|new|try|catch|finally|throw|default|as|typeof|keyof|in|of|void|enum|readonly|public|private|protected|static|nullish|yield|delete|instanceof)\\b' },
    { kind: 'number', pattern: '\\b(?:true|false|null|undefined|NaN|Infinity|0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b' },
    { kind: 'type', pattern: '\\b(?:Promise|Array|Record|Map|Set|string|number|boolean|any|unknown|never|object|symbol|bigint|[A-Z][A-Za-z0-9_]*)\\b' },
    { kind: 'function', pattern: '\\b[a-z_$][A-Za-z0-9_$]*(?=\\s*\\()' },
  ],
  python: [
    { kind: 'comment', pattern: '#[^\\n]*' },
    { kind: 'string', pattern: '"""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'|"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'' },
    { kind: 'meta', pattern: '@[A-Za-z_][A-Za-z0-9_.]*' },
    { kind: 'keyword', pattern: '\\b(?:from|import|as|class|def|return|if|elif|else|for|in|while|not|and|or|is|with|try|except|finally|raise|pass|break|continue|lambda|yield|async|await|global|nonlocal|assert|del)\\b' },
    { kind: 'number', pattern: '\\b(?:True|False|None|0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b' },
    { kind: 'type', pattern: '\\b(?:int|str|float|bool|list|dict|tuple|set|bytes|Iterable|Optional|Union|Any|[A-Z][A-Za-z0-9_]*)\\b' },
    { kind: 'function', pattern: '\\b[a-z_][A-Za-z0-9_]*(?=\\s*\\()' },
  ],
  html: [
    { kind: 'comment', pattern: '<!--[\\s\\S]*?-->' },
    { kind: 'string', pattern: '"(?:\\\\.|[^"])*"|\'(?:\\\\.|[^\'])*\'' },
    { kind: 'tag', pattern: '<\\/?[A-Za-z][A-Za-z0-9:-]*|\\/?>' },
    { kind: 'attr', pattern: '\\b[a-zA-Z_:][a-zA-Z0-9_.:-]*(?=\\s*=)' },
  ],
  css: [
    { kind: 'comment', pattern: '/\\*[\\s\\S]*?\\*/' },
    { kind: 'string', pattern: '"(?:\\\\.|[^"])*"|\'(?:\\\\.|[^\'])*\'' },
    { kind: 'meta', pattern: '@[a-z-]+' },
    { kind: 'variable', pattern: '--[a-zA-Z0-9-]+' },
    { kind: 'number', pattern: '#[0-9a-fA-F]{3,8}\\b|-?\\d+(?:\\.\\d+)?(?:px|rem|em|ms|s|%|vh|vw|vmin|vmax|deg|fr)?\\b' },
    { kind: 'function', pattern: '\\b[a-z-]+(?=\\()' },
    { kind: 'attr', pattern: '\\b[a-z-]+(?=\\s*:)' },
    { kind: 'type', pattern: '[.#][a-zA-Z_-][a-zA-Z0-9_-]*' },
  ],
  json: [
    { kind: 'attr', pattern: '"(?:\\\\.|[^"\\\\])*"(?=\\s*:)' },
    { kind: 'string', pattern: '"(?:\\\\.|[^"\\\\])*"' },
    { kind: 'number', pattern: '\\b(?:true|false|null)\\b|-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b' },
  ],
  sql: [
    { kind: 'comment', pattern: '--[^\\n]*|/\\*[\\s\\S]*?\\*/' },
    { kind: 'string', pattern: "'(?:''|[^'])*'" },
    { kind: 'keyword', pattern: '\\b(?:SELECT|FROM|WHERE|LEFT|RIGHT|INNER|OUTER|FULL|CROSS|JOIN|ON|AS|AND|OR|NOT|IS|NULL|GROUP\\s+BY|ORDER\\s+BY|DESC|ASC|LIMIT|OFFSET|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|ALTER|DROP|TABLE|INDEX|VIEW|PRIMARY|KEY|FOREIGN|REFERENCES|DEFAULT|UNIQUE|DISTINCT|HAVING|IN|EXISTS|BETWEEN|LIKE|CASE|WHEN|THEN|ELSE|END|UNION|ALL)\\b' },
    { kind: 'function', pattern: '\\b(?:COUNT|SUM|AVG|MIN|MAX|COALESCE|IFNULL|CAST|LOWER|UPPER|TRIM|SUBSTR|LENGTH|DATE|TIME|DATETIME|UNIXEPOCH|NOW)(?=\\s*\\()' },
    { kind: 'number', pattern: '\\b\\d+(?:\\.\\d+)?\\b' },
  ],
  bash: [
    { kind: 'comment', pattern: '#[^\\n]*' },
    { kind: 'string', pattern: '"(?:\\\\.|[^"])*"|\'[^\']*\'' },
    { kind: 'variable', pattern: '\\$\\{?[A-Za-z_][A-Za-z0-9_]*\\}?|\\$[0-9@*#?$!]' },
    { kind: 'keyword', pattern: '\\b(?:set|export|if|then|elif|else|fi|for|while|until|do|done|in|case|esac|local|return|exit|function|source)\\b' },
    { kind: 'function', pattern: '\\b(?:echo|printf|pnpm|npm|npx|yarn|git|cd|ls|dir|mkdir|rm|cp|mv|curl|wget|grep|rg|sed|awk|cat|head|tail|node|python|python3|cargo|chmod|chown|tar|zip|unzip|docker|ssh|scp)\\b' },
    { kind: 'operator', pattern: '&&|\\|\\||\\||>>|>|<' },
    { kind: 'attr', pattern: '(?:^|\\s)--?[a-zA-Z0-9][a-zA-Z0-9-]*' },
  ],
};

// Common language aliases so imported Markdown / Web Clipper blocks highlight naturally.
const LANG_ALIASES: Record<string, string> = {
  js: 'typescript',
  jsx: 'typescript',
  javascript: 'typescript',
  ts: 'typescript',
  tsx: 'typescript',
  mjs: 'typescript',
  cjs: 'typescript',
  py: 'python',
  xml: 'html',
  svg: 'html',
  htm: 'html',
  scss: 'css',
  less: 'css',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  powershell: 'bash',
  ps1: 'bash',
};

const compiledCache = new Map<string, { regex: RegExp; kinds: SyntaxTokenKind[] }>();

export function normalizeCodeLang(raw: string | null | undefined): string {
  const key = (raw ?? 'plaintext').trim().toLowerCase();
  if (!key || key === 'plaintext' || key === 'text' || key === 'plain') return 'plaintext';
  return LANG_ALIASES[key] ?? key;
}

export function getCodeLanguageMeta(raw: string | null | undefined): CodeLanguageMeta {
  const normalized = normalizeCodeLang(raw);
  return CODE_LANGUAGE_META.find((item) => item.value === normalized) ?? {
    value: normalized,
    label: (raw ?? '').trim() || '纯文本',
    short: (raw ?? '').trim().slice(0, 12),
    dot: '#94a3b8',
  };
}

function getCompiled(lang: string): { regex: RegExp; kinds: SyntaxTokenKind[] } | null {
  const normalized = normalizeCodeLang(lang);
  if (normalized === 'plaintext') return null;
  const cached = compiledCache.get(normalized);
  if (cached) return cached;
  const rules = RULES_BY_LANG[normalized];
  if (!rules) return null;
  const source = rules.map((r) => `(${r.pattern})`).join('|');
  const flags = normalized === 'sql' ? 'gmi' : 'gm';
  const entry = {
    regex: new RegExp(source, flags),
    kinds: rules.map((r) => r.kind),
  };
  compiledCache.set(normalized, entry);
  return entry;
}

/** Tokenize source code into non-overlapping UTF-16 offset spans. */
export function tokenizeCode(text: string, lang: string): SyntaxToken[] {
  if (!text) return [];
  const compiled = getCompiled(lang);
  if (!compiled) return [];
  const tokens: SyntaxToken[] = [];
  const { regex, kinds } = compiled;
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const matched = match[0];
    if (!matched.length) {
      regex.lastIndex++;
      continue;
    }
    let kind: SyntaxTokenKind | null = null;
    for (let i = 0; i < kinds.length; i++) {
      if (match[i + 1] !== undefined) {
        kind = kinds[i];
        break;
      }
    }
    if (kind) {
      tokens.push({ kind, start: match.index, end: match.index + matched.length });
    }
  }
  return tokens;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Render syntax-highlighted HTML for static exports (HTML / PDF). */
export function renderHighlightedCodeHtml(text: string, lang: string): string {
  const tokens = tokenizeCode(text, lang);
  if (!tokens.length) return escapeHtml(text);
  let out = '';
  let last = 0;
  for (const token of tokens) {
    if (token.start > last) out += escapeHtml(text.slice(last, token.start));
    out += `<span class="tk-${token.kind}">${escapeHtml(text.slice(token.start, token.end))}</span>`;
    last = token.end;
  }
  if (last < text.length) out += escapeHtml(text.slice(last));
  return out;
}

/* ============================================================================
 * Live DOM CSS Custom Highlight API Registry
 * ============================================================================ */

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface HighlightRegistryLike {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}

type HighlightCtorLike = new (...ranges: AbstractRange[]) => unknown;

function getCssHighlightApi(): { registry: HighlightRegistryLike; HighlightCtor: HighlightCtorLike } | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    CSS?: { highlights?: HighlightRegistryLike };
    Highlight?: HighlightCtorLike;
  };
  if (!g.CSS?.highlights || typeof g.Highlight !== 'function') return null;
  return { registry: g.CSS.highlights, HighlightCtor: g.Highlight };
}

const preRangesMap = new Map<HTMLPreElement, Partial<Record<SyntaxTokenKind, Range[]>>>();
let flushScheduled = false;

function scheduleHighlightFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  const run = () => {
    flushScheduled = false;
    flushCodeHighlights();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

function flushCodeHighlights(): void {
  const api = getCssHighlightApi();
  if (!api) return;

  // Prune detached <pre> nodes so references never leak.
  for (const pre of Array.from(preRangesMap.keys())) {
    if (!pre.isConnected) preRangesMap.delete(pre);
  }

  for (const kind of SYNTAX_TOKEN_KINDS) {
    const name = `xy-syn-${kind}`;
    const combined: Range[] = [];
    for (const bucket of preRangesMap.values()) {
      const list = bucket[kind];
      if (list && list.length) {
        for (const r of list) {
          if (r.startContainer.isConnected && r.endContainer.isConnected) {
            combined.push(r);
          }
        }
      }
    }
    if (combined.length > 0) {
      try {
        api.registry.set(name, new api.HighlightCtor(...combined));
      } catch {
        api.registry.delete(name);
      }
    } else {
      api.registry.delete(name);
    }
  }
}

function collectCodeSegments(pre: Element): { text: string; segments: TextSegment[] } {
  const segments: TextSegment[] = [];
  let text = '';

  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const txt = node as Text;
      const val = txt.nodeValue ?? '';
      if (val.length > 0) {
        segments.push({ node: txt, start: text.length, end: text.length + val.length });
        text += val;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el.tagName === 'BR') {
      text += '\n';
      return;
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  };

  const childCodes = Array.from(pre.childNodes).filter(
    (node): node is Element => node.nodeType === 1 && (node as Element).tagName?.toUpperCase() === 'CODE',
  );
  if (childCodes.length > 0) {
    childCodes.forEach((codeEl, idx) => {
      if (idx > 0) text += '\n';
      walk(codeEl);
    });
  } else {
    walk(pre);
  }

  return { text, segments };
}

function buildRangesForToken(
  segments: TextSegment[],
  startIdx: number,
  tokenStart: number,
  tokenEnd: number,
): { ranges: Range[]; nextIdx: number } {
  const ranges: Range[] = [];
  let idx = startIdx;
  while (idx < segments.length && segments[idx].end <= tokenStart) idx++;
  let cursor = idx;
  while (cursor < segments.length && segments[cursor].start < tokenEnd) {
    const seg = segments[cursor];
    const localStart = Math.max(0, tokenStart - seg.start);
    const localEnd = Math.min(seg.node.length, tokenEnd - seg.start);
    if (localEnd > localStart) {
      const range = document.createRange();
      range.setStart(seg.node, localStart);
      range.setEnd(seg.node, localEnd);
      ranges.push(range);
    }
    if (seg.end > tokenEnd) break;
    cursor++;
  }
  return { ranges, nextIdx: Math.min(cursor, Math.max(0, segments.length - 1)) };
}

/**
 * Sync syntax highlight ranges for every `<pre class="code-block">` inside `host`.
 * Safe to call repeatedly; no DOM mutations occur.
 */
export function syncCodeHighlightsInHost(host: HTMLElement): void {
  if (!getCssHighlightApi()) return;

  const livePres = new Set(Array.from(host.querySelectorAll<HTMLPreElement>('pre.code-block')));

  // Remove any <pre> that previously belonged to this host and is now gone.
  for (const pre of Array.from(preRangesMap.keys())) {
    if (!pre.isConnected || (host.contains(pre) && !livePres.has(pre))) {
      preRangesMap.delete(pre);
    }
  }

  for (const pre of livePres) {
    const lang = normalizeCodeLang(pre.getAttribute('data-lang'));
    if (lang === 'plaintext' || !RULES_BY_LANG[lang]) {
      preRangesMap.delete(pre);
      continue;
    }
    const { text, segments } = collectCodeSegments(pre);
    if (!text || !segments.length) {
      preRangesMap.delete(pre);
      continue;
    }
    const tokens = tokenizeCode(text, lang);
    const bucket: Partial<Record<SyntaxTokenKind, Range[]>> = {};
    let segIdx = 0;
    for (const token of tokens) {
      const { ranges, nextIdx } = buildRangesForToken(segments, segIdx, token.start, token.end);
      segIdx = nextIdx;
      if (ranges.length) {
        (bucket[token.kind] ??= []).push(...ranges);
      }
    }
    preRangesMap.set(pre, bucket);
  }

  scheduleHighlightFlush();
}

/** Remove all highlight entries owned by `<pre>` elements within `host`. */
export function clearCodeHighlightsInHost(host: HTMLElement): void {
  let removed = false;
  for (const pre of Array.from(preRangesMap.keys())) {
    if (!pre.isConnected || host.contains(pre)) {
      preRangesMap.delete(pre);
      removed = true;
    }
  }
  if (removed) scheduleHighlightFlush();
}

/* ============================================================================
 * Soft-wrap-aligned line number measurement helper
 * ============================================================================ */

let measureProbe: HTMLDivElement | null = null;

function getMeasureProbe(): HTMLDivElement {
  if (measureProbe && measureProbe.isConnected) return measureProbe;
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:-9999px;left:-9999px;margin:0;padding:0;border:0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;box-sizing:border-box;';
  document.body.appendChild(el);
  measureProbe = el;
  return el;
}

export function measureCodeLineHeights(pre: HTMLPreElement, text: string): number[] {
  const cs = getComputedStyle(pre);
  const codeEl = pre.querySelector('code');
  const codeCs = codeEl ? getComputedStyle(codeEl) : cs;
  const innerWidth = Math.max(
    40,
    pre.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0'),
  );
  const probe = getMeasureProbe();
  probe.style.width = `${innerWidth}px`;
  probe.style.fontFamily = codeCs.fontFamily;
  probe.style.fontSize = codeCs.fontSize;
  probe.style.fontWeight = codeCs.fontWeight;
  probe.style.lineHeight = codeCs.lineHeight;
  probe.style.letterSpacing = codeCs.letterSpacing;
  probe.style.tabSize = cs.tabSize || '2';

  const fallbackHeight = parseFloat(codeCs.lineHeight) || 21.45;
  const lines = text.split('\n');
  return lines.map((line) => {
    probe.textContent = line.length ? line : ' ';
    const h = probe.getBoundingClientRect().height;
    return h > 0 ? h : fallbackHeight;
  });
}
