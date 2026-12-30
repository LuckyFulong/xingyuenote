import { escapeHtml, sanitizeHtml, textToHtml } from './editor.ts';

function inlineMdToHtml(text: string): string {
  // Handle inline code first so markdown and LaTeX inside backticks stay literal.
  const segments: string[] = [];
  const codeRe = /`([^`\n]+)`/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = codeRe.exec(text))) {
    segments.push(formatInlinePlain(text.slice(last, m.index)));
    segments.push(`<code>${escapeHtml(m[1])}</code>`);
    last = m.index + m[0].length;
  }
  segments.push(formatInlinePlain(text.slice(last)));
  return segments.join('');
}

function buildEquationSpan(latex: string, align: 'inline' | 'center'): string {
  const clean = latex.trim();
  if (!clean) return '';
  const escaped = escapeHtml(clean);
  if (align === 'center') {
    return `<span class="inline-equation" data-latex="${escaped}" data-align="center" style="display:block;width:fit-content;max-width:100%;margin-left:auto;margin-right:auto" contenteditable="false" title="点击编辑公式">${escaped}</span>`;
  }
  return `<span class="inline-equation" data-latex="${escaped}" contenteditable="false" title="点击编辑公式">${escaped}</span>`;
}

function formatInlinePlain(chunk: string): string {
  const linkTokens: string[] = [];
  const eqTokens: string[] = [];
  const stashLink = (href: string, labelHtml: string) => {
    const token = `MYNOTELINK${linkTokens.length}END`;
    linkTokens.push(`<a class="external-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`);
    return token;
  };
  const stashEq = (latex: string, align: 'inline' | 'center') => {
    const html = buildEquationSpan(latex, align);
    if (!html) return '';
    const token = `MYNOTEMDINLINEEQ${eqTokens.length}END`;
    eqTokens.push(html);
    return token;
  };

  let out = chunk;
  const imgTokens: string[] = [];
  const stashImg = (src: string, rawAlt: string) => {
    let alt = rawAlt.trim();
    let width: number | undefined;
    const pipeIdx = alt.lastIndexOf('|');
    if (pipeIdx >= 0) {
      const sizeMatch = /^(\d{2,4})(?:x\d{2,4})?$/i.exec(alt.slice(pipeIdx + 1).trim());
      if (sizeMatch) {
        width = Math.max(40, Math.min(1600, Number.parseInt(sizeMatch[1], 10)));
        alt = alt.slice(0, pipeIdx).trim();
      }
    }
    const style = width ? `width:${width}px;max-width:100%` : 'max-width:100%';
    const token = `MYNOTEMDIMG${imgTokens.length}END`;
    imgTokens.push(`<img class="inline-image" src="${escapeHtml(src)}" alt="${escapeHtml(alt || 'image')}" style="${style}" />`);
    return token;
  };
  // Standard markdown remote images ![alt](https://... "optional title")
  out = out.replace(/!\[([^\]]*)\]\((?:<(https?:\/\/[^>\n]+)>|(https?:\/\/[^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\)/gi, (full, rawAlt: string, angleUrl: string | undefined, plainUrl: string | undefined) => {
    const rawUrl = (angleUrl ?? plainUrl ?? '').trim();
    if (!rawUrl) return full;
    return stashImg(rawUrl, rawAlt);
  });
  // Standard markdown links [label](url) or [label](<file:///path with spaces>)
  out = out.replace(/\[([^\]]+)\]\((?:<(file:\/\/[^>\n]+)>|(https?:\/\/[^\s)]+|mailto:[^\s)]+|file:\/\/[^\s)]+))\)/gi, (_, label: string, angleUrl: string | undefined, plainUrl: string | undefined) => {
    const rawUrl = (angleUrl ?? plainUrl ?? '').trim();
    if (!rawUrl) return _;
    const normalizedUrl = angleUrl ? rawUrl.replace(/ /g, '%20') : rawUrl;
    return stashLink(normalizedUrl, escapeHtml(label));
  });
  // Angle-bracket autolinks <https://...> or <file://...>
  out = out.replace(/<((?:https?|file):\/\/[^>\s]+)>/gi, (_, url: string) => {
    return stashLink(url, escapeHtml(url));
  });
  // Inline LaTeX math $...$ (skip plain currency like `$10` and `\$`)
  out = out.replace(/(^|[^\\$])\$([^\s$\n][^$\n]{0,160}?[^\s$\n]|[^\s$\n])\$/g, (full, prefix: string, latex: string) => {
    if (/^\d+(?:\.\d+)?$/.test(latex)) return full;
    return `${prefix}${stashEq(latex, 'inline')}`;
  });
  // Escape remaining raw text
  out = escapeHtml(out);
  // Bare URLs (safe because markdown & autolinks are stashed)
  out = out.replace(/(^|[\s：:（(])(https?:\/\/[^\s<>"'）)]+)/gi, (full, prefix: string, rawUrl: string) => {
    let url = rawUrl;
    let suffix = '';
    const trailing = /[.,;:!?，。；：！？、]+$/.exec(url);
    if (trailing) {
      url = url.slice(0, -trailing[0].length);
      suffix = trailing[0];
    }
    return url ? `${prefix}${stashLink(url, escapeHtml(url))}${suffix}` : full;
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/==([^=]+)==/g, '<span style="background-color: #fff3a1">$1</span>');

  for (let idx = 0; idx < imgTokens.length; idx += 1) {
    out = out.split(`MYNOTEMDIMG${idx}END`).join(imgTokens[idx]);
  }
  for (let idx = 0; idx < linkTokens.length; idx += 1) {
    out = out.split(`MYNOTELINK${idx}END`).join(linkTokens[idx]);
  }
  for (let idx = 0; idx < eqTokens.length; idx += 1) {
    out = out.split(`MYNOTEMDINLINEEQ${idx}END`).join(eqTokens[idx]);
  }
  return out;
}

function splitTableRowCells(rowLine: string): string[] {
  let raw = rowLine.trim();
  if (raw.startsWith('|')) raw = raw.slice(1);
  if (raw.endsWith('|') && !raw.endsWith('\\|')) raw = raw.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length && (raw[i + 1] === '|' || raw[i + 1] === '\\')) {
      current += raw[i + 1];
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

interface ParsedListNode {
  indent: number;
  ordered: boolean;
  start?: number;
  text: string;
  children: ParsedListNode[];
}

function renderListTree(nodes: ParsedListNode[], ordered: boolean): string {
  const tag = ordered ? 'ol' : 'ul';
  const startVal = ordered && nodes[0]?.start && nodes[0].start > 1 ? nodes[0].start : 1;
  const startAttr = ordered && startVal > 1 ? ` start="${startVal}"` : '';
  const items = nodes.map((node) => {
    const subHtml = node.children.length > 0 ? renderMixedListGroups(node.children) : '';
    return `<li>${inlineMdToHtml(node.text)}${subHtml}</li>`;
  });
  return `<${tag}${startAttr}>${items.join('')}</${tag}>`;
}

function renderMixedListGroups(nodes: ParsedListNode[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < nodes.length) {
    const ordered = nodes[i].ordered;
    const group: ParsedListNode[] = [];
    while (i < nodes.length && nodes[i].ordered === ordered) {
      group.push(nodes[i]);
      i += 1;
    }
    out.push(renderListTree(group, ordered));
  }
  return out.join('');
}

// Anti-Corruption Layer mapping Obsidian Callout types/aliases onto XingYueNote's 4 native variants.
const OBSIDIAN_CALLOUT_MAP: Record<string, { kind: 'info' | 'tip' | 'warn' | 'important'; label: string }> = {
  note: { kind: 'info', label: '提示说明' },
  info: { kind: 'info', label: '信息' },
  abstract: { kind: 'info', label: '摘要' },
  summary: { kind: 'info', label: '摘要' },
  tldr: { kind: 'info', label: '摘要' },
  todo: { kind: 'info', label: '待办' },
  example: { kind: 'info', label: '示例' },
  quote: { kind: 'info', label: '引用' },
  cite: { kind: 'info', label: '引用' },
  tip: { kind: 'tip', label: '实用技巧' },
  hint: { kind: 'tip', label: '实用技巧' },
  success: { kind: 'tip', label: '已完成' },
  check: { kind: 'tip', label: '已完成' },
  done: { kind: 'tip', label: '已完成' },
  warning: { kind: 'warn', label: '注意事项' },
  caution: { kind: 'warn', label: '注意事项' },
  attention: { kind: 'warn', label: '注意事项' },
  question: { kind: 'warn', label: '问题' },
  help: { kind: 'warn', label: '问题' },
  faq: { kind: 'warn', label: '常见问题' },
  important: { kind: 'important', label: '核心结论' },
  danger: { kind: 'important', label: '危险警告' },
  error: { kind: 'important', label: '错误' },
  bug: { kind: 'important', label: '缺陷' },
  failure: { kind: 'important', label: '失败' },
  fail: { kind: 'important', label: '失败' },
  missing: { kind: 'important', label: '缺失项' },
};

function renderMarkdownBlocks(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    // Fenced code block (matches opening fence char & length)
    const fence = /^(`{3,}|~{3,})([a-z0-9_+#-]*)\s*$/i.exec(trimmed);
    if (fence) {
      const fenceChar = fence[1][0];
      const fenceLen = fence[1].length;
      const lang = fence[2] || 'plaintext';
      const closeRe = new RegExp(`^\\${fenceChar}{${fenceLen},}\\s*$`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre class="code-block" data-lang="${escapeHtml(lang)}"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Block LaTeX math ($$ ... $$)
    if (trimmed.startsWith('$$')) {
      const singleLine = /^\$\$(.+?)\$\$$/.exec(trimmed);
      if (singleLine) {
        const eqHtml = buildEquationSpan(singleLine[1], 'center');
        if (eqHtml) out.push(`<p>${eqHtml}</p>`);
        i++;
        continue;
      }
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        mathLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        const endRest = lines[i].trim().slice(0, -2).trim();
        if (endRest) mathLines.push(endRest);
        i++;
      }
      const eqHtml = buildEquationSpan(mathLines.join('\n'), 'center');
      if (eqHtml) out.push(`<p>${eqHtml}</p>`);
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // Headings
    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const lvl = heading[1].length;
      out.push(`<h${lvl}>${inlineMdToHtml(heading[2].trim())}</h${lvl}>`);
      i++;
      continue;
    }

    // GFM Table (escape-aware pipe splitting)
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim())) {
      const rows: string[][] = [splitTableRowCells(trimmed)];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRowCells(lines[i]));
        i++;
      }
      const cols = Math.max(1, ...rows.map((r) => r.length));
      const body = rows.map((r) =>
        `<tr>${Array.from({ length: cols }, (_, c) => `<td>${inlineMdToHtml(r[c] ?? '') || '<br>'}</td>`).join('')}</tr>`,
      ).join('');
      out.push(`<table class="inline-table has-header" style="width: 520px"><tbody>${body}</tbody></table>`);
      continue;
    }

    // Callout / Toggle (for folded `-` Obsidian callouts) / Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const calloutMeta = /^\[!([a-z0-9_-]+)\]([+-])?\s*(.*)$/i.exec(quoteLines[0] ?? '');
      if (calloutMeta) {
        const rawType = calloutMeta[1].toLowerCase();
        const fold = calloutMeta[2] ?? '';
        const customTitle = calloutMeta[3].trim();
        const mapped = OBSIDIAN_CALLOUT_MAP[rawType] ?? { kind: 'info' as const, label: calloutMeta[1] };
        const head = customTitle || mapped.label;
        const innerMd = quoteLines.slice(1).join('\n');
        const body = innerMd.trim() ? renderMarkdownBlocks(innerMd) : '<p><br></p>';
        if (fold === '-') {
          out.push(`<div class="toggle-box" data-toggle="true" data-collapsed="true"><div class="toggle-summary"><span class="toggle-arrow"></span><span class="toggle-title">${escapeHtml(head)}</span></div><div class="toggle-content">${body}</div></div>`);
        } else {
          out.push(`<div class="callout-box" data-callout="${mapped.kind}"><div class="callout-head">${escapeHtml(head)}</div><div class="callout-body">${body}</div></div>`);
        }
      } else {
        out.push(`<blockquote>${quoteLines.map((l) => `<p>${inlineMdToHtml(l) || '<br>'}</p>`).join('')}</blockquote>`);
      }
      continue;
    }

    // Task list
    if (/^[-*+]\s+\[(?: |x|X)\]\s*/.test(trimmed)) {
      while (i < lines.length && /^[-*+]\s+\[(?: |x|X)\]\s*/.test(lines[i].trim())) {
        const m = /^[-*+]\s+\[( |x|X)\]\s*(.*)$/.exec(lines[i].trim())!;
        const checked = m[1].toLowerCase() === 'x' ? 'true' : 'false';
        out.push(`<p><span class="todo" data-checked="${checked}" contenteditable="false"></span>\u00a0${inlineMdToHtml(m[2])}</p>`);
        i++;
      }
      continue;
    }

    // Nested Unordered / Ordered lists (supports CommonMark loose lists & start numbering)
    const listLineRe = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.*)$/;
    const isTaskLine = (raw: string) => /^[-*+]\s+\[(?: |x|X)\]/.test(raw.trim());
    const listMatch = listLineRe.exec(line);
    if (listMatch && !isTaskLine(trimmed)) {
      const roots: ParsedListNode[] = [];
      const stack: ParsedListNode[] = [];
      while (i < lines.length) {
        let curIndex = i;
        let curLine = lines[curIndex];
        let curTrimmed = curLine.trim();
        if (!curTrimmed) {
          // Look ahead across blank lines so loose lists keep nesting & numbering intact.
          let next = curIndex + 1;
          while (next < lines.length && !lines[next].trim()) next += 1;
          if (next < lines.length && listLineRe.test(lines[next]) && !isTaskLine(lines[next])) {
            curIndex = next;
            curLine = lines[curIndex];
            curTrimmed = curLine.trim();
          } else {
            break;
          }
        }
        if (isTaskLine(curTrimmed)) break;
        const m = listLineRe.exec(curLine);
        if (!m) {
          // Allow indented continuation paragraphs inside the active list item.
          const leading = /^(\s*)/.exec(curLine)?.[1].replace(/\t/g, '  ').length ?? 0;
          const active = stack[stack.length - 1];
          const isBlockStart = /^(?:#{1,6}\s|`{3,}|~{3,}|(?:-{3,}|\*{3,}|_{3,})$|>|\|)/.test(curTrimmed);
          if (active && !isBlockStart && leading >= active.indent + 2) {
            active.text = `${active.text} ${curTrimmed}`;
            i = curIndex + 1;
            continue;
          }
          break;
        }
        const indent = m[1].replace(/\t/g, '  ').length;
        const ordered = Boolean(m[3]);
        const start = ordered ? Number.parseInt(m[3], 10) : undefined;
        const node: ParsedListNode = { indent, ordered, start, text: m[4], children: [] };
        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
          stack.pop();
        }
        if (stack.length > 0) {
          stack[stack.length - 1].children.push(node);
        } else {
          roots.push(node);
        }
        stack.push(node);
        i = curIndex + 1;
      }
      out.push(renderMixedListGroups(roots));
      continue;
    }

    // Paragraph
    const paraLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length
      && lines[i].trim()
      && !/^(?:#{1,6}\s|`{3,}|~{3,}|---|\*\*\*|>|[-*+]\s|\d+[.)]\s|\|)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${inlineMdToHtml(paraLines.join(' '))}</p>`);
  }

  return out.join('');
}

export function markdownToHtml(md: string): string {
  return sanitizeHtml(renderMarkdownBlocks(md));
}

/** Heuristic detector: returns true when plain text looks strongly like Markdown source. */
export function looksLikeMarkdown(text: string): boolean {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (normalized.length < 4) return false;
  // A bare URL or single-line path is not Markdown.
  if (/^https?:\/\/\S+$/i.test(normalized)) return false;

  // High-confidence single-feature matches.
  if (/(^|\n)\s*(`{3,}|~{3,})[a-z0-9_+#-]*\s*\n[\s\S]*?\n\s*\2\s*($|\n)/i.test(normalized)) return true;
  if (/(^|\n)\|?.+\|.+\n\|?[\s:|-]+\|[\s:|-]*/.test(normalized)) return true;
  if (/(^|\n)#{1,6}\s+\S/.test(normalized)) return true;
  if (/(^|\n)\s*[-*+]\s+\[(?: |x|X)\]\s+\S/.test(normalized)) return true;
  if (/!?\[[^\]\n]{1,120}\]\((?:https?:\/\/|mailto:)[^\s)]+\)/i.test(normalized)) return true;

  // Multi-signal score for softer Markdown cues.
  let score = 0;
  const listLines = normalized.split('\n').filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(l));
  if (listLines.length >= 2) score += 1;
  if (/\*\*[^*\n]{1,120}\*\*/.test(normalized)) score += 1;
  if (/`[^`\n]{1,80}`/.test(normalized)) score += 1;
  if (/(^|\n)>\s+\S/.test(normalized)) score += 1;
  if (/(^|\n)(?:-{3,}|\*{3,})\s*($|\n)/.test(normalized)) score += 1;
  if (/~~[^~\n]{1,120}~~|==[^=\n]{1,120}==/.test(normalized)) score += 1;

  return score >= 2;
}

/** Extract an optional leading `# H1` title and render the remaining Markdown body to sanitized HTML. */
export function extractTitleAndHtmlFromMarkdown(raw: string): { title?: string; html: string } {
  const h1 = /^#\s+(.+)$/m.exec(raw);
  let title: string | undefined;
  let bodyMd = raw;
  if (h1 && raw.trimStart().startsWith(h1[0])) {
    title = h1[1].trim() || undefined;
    bodyMd = raw.replace(h1[0], '').trimStart();
  }
  return { title, html: markdownToHtml(bodyMd) };
}

export async function importDocumentFileToPage(
  file: File,
  actions: {
    createPage: (sectionId?: string, title?: string) => string;
    addTextBlock: (pageId: string, x: number, y: number, html?: string) => string;
  },
): Promise<{ pageId: string; title: string }> {
  const raw = await file.text();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? 'txt';
  let title = file.name.replace(/\.[^.]+$/, '') || '导入页面';
  let html = '';

  if (ext === 'md' || ext === 'markdown') {
    const h1 = /^#\s+(.+)$/m.exec(raw);
    let bodyMd = raw;
    if (h1 && raw.trimStart().startsWith(h1[0])) {
      title = h1[1].trim() || title;
      bodyMd = raw.replace(h1[0], '').trimStart();
    }
    html = markdownToHtml(bodyMd);
  } else if (ext === 'html' || ext === 'htm') {
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    const docTitle = doc.title?.trim();
    if (docTitle) title = docTitle;
    html = sanitizeHtml(doc.body.innerHTML);
  } else {
    html = textToHtml(raw).html;
  }

  const pageId = actions.createPage(undefined, title);
  if (pageId) actions.addTextBlock(pageId, 48, 36, html || '<p><br></p>');
  return { pageId, title };
}
