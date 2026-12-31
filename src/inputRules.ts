import {
  buildInlineTableHtml,
  CODE_LANGUAGES,
  currentEditorRange,
  editorForRange,
  formatBlock,
  insertCalloutBox,
  insertCodeBlock,
  insertHorizontalRule,
  insertToggleBox,
  toggleBlockquote,
} from './editor';
import { createTodoMarker, dispatchStructuralInput, placeCaretAfterTodo } from './todoMarker';

export function formatTimestamp(kind: 'date' | 'time' | 'datetime', now = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  if (kind === 'date') return `${yyyy}/${mm}/${dd}`;
  if (kind === 'time') return `${hh}:${mi}`;
  return `${yyyy}/${mm}/${dd} ${hh}:${mi}`;
}

export function insertTimestampAtCaret(kind: 'date' | 'time' | 'datetime'): boolean {
  const range = currentEditorRange();
  const host = range && editorForRange(range);
  const sel = window.getSelection();
  if (!range || !host || !sel) return false;
  const anchorEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (anchorEl?.closest('.inline-equation')) return false;
  if (!range.collapsed) range.deleteContents();
  const text = document.createTextNode(formatTimestamp(kind));
  range.insertNode(text);
  const next = document.createRange();
  next.setStartAfter(text);
  next.collapse(true);
  sel.removeAllRanges();
  sel.addRange(next);
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

function activeLineBlock(host: HTMLElement): { line: HTMLElement; prefix: string; suffixRange: Range; range: Range } | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!host.contains(range.startContainer)) return null;
  const el = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  if (!el || el.closest('pre, code, td, th, .inline-equation, .callout-head, .toggle-summary')) return null;
  const line = el.closest<HTMLElement>('p, div');
  if (!line || line === host || !host.contains(line)) return null;
  if (line.classList.contains('callout-body') || line.classList.contains('callout-box') || line.classList.contains('toggle-box')) return null;

  const prefixRange = document.createRange();
  prefixRange.selectNodeContents(line);
  prefixRange.setEnd(range.startContainer, range.startOffset);
  const prefix = prefixRange.toString().replace(/\u00a0/g, ' ').replace(/\u200b/g, '');

  const suffixRange = document.createRange();
  suffixRange.selectNodeContents(line);
  suffixRange.setStart(range.startContainer, range.startOffset);
  return { line, prefix, suffixRange, range };
}

function moveCaretStart(target: Node, sel: Selection) {
  const r = document.createRange();
  r.selectNodeContents(target);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

/**
 * Apply Markdown-like block trigger when Space is pressed after a prefix at line start.
 * Returns true if handled (caller should call preventDefault()).
 */
export function tryApplyMarkdownSpaceRule(host: HTMLElement): boolean {
  const info = activeLineBlock(host);
  const sel = window.getSelection();
  if (!info || !sel) return false;
  const { line, prefix, suffixRange } = info;
  if (line.closest('ul, ol, blockquote')) return false;

  const clearLineWithRest = (replacement: HTMLElement, caretTarget: HTMLElement, collapseToEnd = false) => {
    const restFrag = suffixRange.extractContents();
    line.replaceWith(replacement);
    if (restFrag.textContent?.trim() || restFrag.querySelector('*')) {
      caretTarget.innerHTML = '';
      caretTarget.appendChild(restFrag);
    }
    const r = document.createRange();
    r.selectNodeContents(caretTarget);
    r.collapse(!collapseToEnd);
    sel.removeAllRanges();
    sel.addRange(r);
    host.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };

  // Headings: #, ##, ###, ####
  const hMatch = /^(#{1,4})$/.exec(prefix);
  if (hMatch) {
    const h = document.createElement(`h${hMatch[1].length}`);
    h.innerHTML = '<br>';
    return clearLineWithRest(h, h);
  }

  // Bullet list: - or *
  if (prefix === '-' || prefix === '*') {
    const ul = document.createElement('ul');
    const li = document.createElement('li');
    li.innerHTML = '<br>';
    ul.appendChild(li);
    return clearLineWithRest(ul, li);
  }

  // Ordered list: 1.
  if (prefix === '1.') {
    const ol = document.createElement('ol');
    const li = document.createElement('li');
    li.innerHTML = '<br>';
    ol.appendChild(li);
    return clearLineWithRest(ol, li);
  }

  // Todo item: [] or [ ] or [x]
  if (prefix === '[]' || prefix === '[ ]' || prefix === '[x]' || prefix === '[X]') {
    const restFrag = suffixRange.extractContents();
    const p = document.createElement('p');
    const box = createTodoMarker(prefix.toLowerCase() === '[x]');
    p.append(box, document.createTextNode('\u200b'));
    p.appendChild(restFrag);
    line.replaceWith(p);
    placeCaretAfterTodo(box);
    dispatchStructuralInput(host);
    return true;
  }

  // Blockquote: >
  if (prefix === '>') {
    const bq = document.createElement('blockquote');
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    bq.appendChild(p);
    return clearLineWithRest(bq, p);
  }

  // Toggle box (collapsible): >>
  if (prefix === '>>') {
    const restFrag = suffixRange.extractContents();
    line.innerHTML = '<br>';
    if (restFrag.textContent?.trim()) line.textContent = restFrag.textContent;
    const r = document.createRange();
    r.selectNodeContents(line);
    if (!restFrag.textContent?.trim()) r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return insertToggleBox();
  }

  // Callout: !>
  if (prefix === '!>') {
    const restFrag = suffixRange.extractContents();
    line.innerHTML = '<br>';
    if (restFrag.textContent?.trim()) line.textContent = restFrag.textContent;
    const r = document.createRange();
    r.selectNodeContents(line);
    sel.removeAllRanges();
    sel.addRange(r);
    return insertCalloutBox('info');
  }

  return false;
}

/**
 * Apply Markdown-like block trigger when Enter is pressed on `---`, `***`, or ```` ```lang ````.
 */
export function tryApplyMarkdownEnterRule(host: HTMLElement): boolean {
  const info = activeLineBlock(host);
  const sel = window.getSelection();
  if (!info || !sel) return false;
  const { line, prefix, suffixRange } = info;
  if (suffixRange.toString().trim().length > 0) return false;

  const trimmed = prefix.trim();
  if (trimmed === '---' || trimmed === '***') {
    line.innerHTML = '<br>';
    const r = document.createRange();
    r.selectNodeContents(line);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return insertHorizontalRule();
  }

  const codeMatch = /^```([a-z0-9_+#-]*)$/i.exec(trimmed);
  if (codeMatch) {
    const rawLang = (codeMatch[1] || 'plaintext').toLowerCase();
    const alias: Record<string, string> = { js: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash', yml: 'yaml' };
    const candidate = alias[rawLang] ?? rawLang;
    const validLang = CODE_LANGUAGES.some((item) => item.value === candidate) ? candidate : 'plaintext';
    line.innerHTML = '<br>';
    const r = document.createRange();
    r.selectNodeContents(line);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return insertCodeBlock(validLang);
  }
  return false;
}

const TRAILING_URL_RE = /((?:https?:\/\/|www\.[a-z0-9-]+\.[a-z0-9-]+)[^\s<>"'）】]*)$/i;
const TRAILING_PUNCT_RE = /[.,;:!?，。；：！？、]+$/;

/**
 * Convert a typed `http(s)://...` or `www....` URL immediately before the collapsed caret
 * into a clickable `<a class="external-link">` when Space, Enter, or blur occurs.
 * Leaves the caret right after the `<a>` so the Space/Enter itself lands outside.
 */
export function tryAutoLinkBeforeCaret(
  host: HTMLElement,
  options?: { restoreSelection?: boolean },
): boolean {
  const restoreSelection = options?.restoreSelection ?? true;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!host.contains(range.startContainer)) return false;
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return false;

  const textNode = range.startContainer as Text;
  const parentEl = textNode.parentElement;
  if (!parentEl || parentEl.closest('a, pre, code, .inline-equation')) return false;

  const offset = range.startOffset;
  const before = (textNode.textContent ?? '').slice(0, offset);
  const match = TRAILING_URL_RE.exec(before);
  if (!match) return false;

  let rawUrl = match[1];
  rawUrl = rawUrl.replace(TRAILING_PUNCT_RE, '');
  while (rawUrl.endsWith(')') && (rawUrl.match(/\(/g)?.length ?? 0) < (rawUrl.match(/\)/g)?.length ?? 0)) {
    rawUrl = rawUrl.slice(0, -1);
  }
  while (rawUrl.endsWith(']') && (rawUrl.match(/\[/g)?.length ?? 0) < (rawUrl.match(/\]/g)?.length ?? 0)) {
    rawUrl = rawUrl.slice(0, -1);
  }
  if (!rawUrl) return false;

  const candidateHref = /^www\./i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
  let validatedHref = '';
  try {
    const parsed = new URL(candidateHref);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    validatedHref = parsed.href;
  } catch {
    return false;
  }

  const start = match.index;
  const end = start + rawUrl.length;
  const urlRange = document.createRange();
  urlRange.setStart(textNode, start);
  urlRange.setEnd(textNode, end);
  urlRange.deleteContents();

  const anchor = document.createElement('a');
  anchor.className = 'external-link';
  anchor.href = validatedHref;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.textContent = rawUrl;

  urlRange.insertNode(anchor);

  if (restoreSelection) {
    const afterCaret = document.createRange();
    if (end < offset && anchor.nextSibling) {
      // Keep trailing punctuation after the link and put caret after it.
      afterCaret.setStart(anchor.nextSibling, Math.min(offset - end, anchor.nextSibling.textContent?.length ?? 0));
    } else {
      // Insert a zero-width anchor or place caret right after <a> outside the link.
      const spacer = document.createTextNode('');
      anchor.after(spacer);
      afterCaret.setStart(spacer, 0);
    }
    afterCaret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(afterCaret);
  }
  host.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

export interface SlashCommandItem {
  id: string;
  label: string;
  hint: string;
  keywords: string;
}

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { id: 'h1', label: '标题 1', hint: '大标题', keywords: 'h1 biaoti 标题1' },
  { id: 'h2', label: '标题 2', hint: '中标题', keywords: 'h2 biaoti 标题2' },
  { id: 'h3', label: '标题 3', hint: '小标题', keywords: 'h3 biaoti 标题3' },
  { id: 'todo', label: '待办事项', hint: '可勾选任务', keywords: 'todo task daiban 待办' },
  { id: 'ul', label: '项目符号', hint: '无序列表', keywords: 'ul bullet list liebiao 无序列表' },
  { id: 'ol', label: '编号列表', hint: '有序列表', keywords: 'ol number list bianhao 编号列表' },
  { id: 'table', label: '行内表格', hint: '3×3 表格', keywords: 'table biaoge 表格' },
  { id: 'code', label: '代码块', hint: '代码与高亮', keywords: 'code daima 代码块' },
  { id: 'callout', label: '提示框', hint: '重点摘要', keywords: 'callout tip tishi 提示框' },
  { id: 'quote', label: '引用', hint: '引用段落', keywords: 'quote yinyong 引用' },
  { id: 'hr', label: '分隔线', hint: '水平分割线', keywords: 'hr divider line fengexian 分隔线' },
  { id: 'date', label: '当前日期', hint: 'Alt+Shift+D', keywords: 'date riqi 日期' },
  { id: 'datetime', label: '日期与时间', hint: 'Alt+Shift+F', keywords: 'datetime time shijian 时间' },
  { id: 'pagelink', label: '页面链接', hint: '链接到其他页', keywords: 'link page lianjie 页面链接' },
];

export function filterSlashCommands(query: string, mobile = false): SlashCommandItem[] {
  const q = query.trim().toLowerCase();
  const items = mobile ? SLASH_COMMANDS.map((item) => item.id === 'table' ? { ...item, hint: '2×2 表格' } : item) : SLASH_COMMANDS;
  if (!q) return [...items];
  return items.filter(
    (item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
  );
}

export function applySlashCommand(
  cmdId: string,
  host: HTMLElement,
  openPageLinkPicker: () => void,
  { mobile = false }: { mobile?: boolean } = {},
): boolean {
  switch (cmdId) {
    case 'h1':
    case 'h2':
    case 'h3':
      formatBlock(cmdId);
      return true;
    case 'todo': {
      const range = currentEditorRange();
      const sel = window.getSelection();
      if (!range || !sel) return false;
      const box = createTodoMarker();
      range.collapse(true);
      range.insertNode(document.createTextNode('\u200b'));
      range.insertNode(box);
      placeCaretAfterTodo(box);
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    case 'ul':
      document.execCommand('insertUnorderedList', false);
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    case 'ol':
      document.execCommand('insertOrderedList', false);
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    case 'table': {
      document.execCommand(
        'insertHTML',
        false,
        buildInlineTableHtml(mobile ? 2 : 3, mobile ? 2 : 3, {
          header: !mobile,
          width: mobile ? 280 : 520,
        }),
      );
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    case 'code':
      return insertCodeBlock('plaintext');
    case 'callout':
      return insertCalloutBox('info');
    case 'quote':
      return toggleBlockquote();
    case 'hr':
      return insertHorizontalRule();
    case 'date':
      return insertTimestampAtCaret('date');
    case 'datetime':
      return insertTimestampAtCaret('datetime');
    case 'pagelink':
      openPageLinkPicker();
      return true;
    default:
      return false;
  }
}
