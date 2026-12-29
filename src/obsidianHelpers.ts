import { buildInternalLinkHref, escapeHtml } from './editor.ts';

/** Extract inline Obsidian `#tag` / `#parent/child` markers outside code blocks, inline code, and URLs. */
export function extractInlineObsidianTags(md: string): string[] {
  const tags = new Set<string>();
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const rawLine of md.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
      } else if (fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const stripped = rawLine
      .replace(/`[^`]*`/g, ' ')
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\[[^\]]*\]\([^)]*\)/g, ' ');

    const tagRe = /(^|[\s,，;；(（])#([\p{L}\p{N}_][\p{L}\p{N}_/-]{0,48})/gu;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(stripped))) {
      const candidate = m[2].replace(/\/+$/, '');
      if (!candidate || /^\d+$/.test(candidate)) continue;
      tags.add(candidate);
    }
  }
  return Array.from(tags);
}

/** Protect fenced code blocks and inline code spans with placeholder tokens. */
export function protectMarkdownCode(md: string): {
  text: string;
  restore: (input: string) => string;
} {
  const fenced: string[] = [];
  const inline: string[] = [];
  let work = md.replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2(?=\n|$)/g, (full) => {
    const token = `MYNOTECODEBLOCK${fenced.length}END`;
    fenced.push(full);
    return token;
  });
  work = work.replace(/`[^`\n]+`/g, (full) => {
    const token = `MYNOTEINLINECODE${inline.length}END`;
    inline.push(full);
    return token;
  });
  return {
    text: work,
    restore: (input: string) => {
      let out = input;
      for (let i = 0; i < inline.length; i += 1) {
        out = out.split(`MYNOTEINLINECODE${i}END`).join(inline[i]);
      }
      for (let i = 0; i < fenced.length; i += 1) {
        out = out.split(`MYNOTECODEBLOCK${i}END`).join(fenced[i]);
      }
      return out;
    },
  };
}

/**
 * Preprocess Obsidian-specific lossless `%%...%%` comments and LaTeX (`$$...$$` / `$...$`).
 * Fenced/inline code is protected so `%%` (e.g. Jupyter/MATLAB) and `$` stay untouched.
 * Folded Callout markers (`> [!type]-`) are preserved for `markdownToHtml` to map natively
 * to XingYueNote collapsed `toggle-box` containers.
 */
export function preprocessObsidianMarkdown(md: string): {
  body: string;
  equations: Array<{ token: string; html: string }>;
  comments: Array<{ token: string; html: string }>;
} {
  const equations: Array<{ token: string; html: string }> = [];
  const comments: Array<{ token: string; html: string }> = [];
  const stashEquation = (latex: string, align: 'inline' | 'center') => {
    const clean = latex.trim();
    if (!clean) return '';
    const token = `MYNOTEEQTOKEN${equations.length}END`;
    equations.push({
      token,
      html: `<span class="inline-equation" data-latex="${escapeHtml(clean)}" data-align="${align}" contenteditable="false">${escapeHtml(clean)}</span>`,
    });
    return token;
  };
  const stashCommentHtml = (html: string) => {
    const token = `MYNOTECOMMENTTOKEN${comments.length}END`;
    comments.push({ token, html });
    return token;
  };

  const protectedCode = protectMarkdownCode(md);
  let work = protectedCode.text;

  // Multi-line or standalone-line Obsidian comments: lossless collapsed toggle-box
  work = work.replace(/(^|\n)[ \t]*%%([\s\S]*?)%%[ \t]*(?=\n|$)/g, (full, prefix: string, rawComment: string) => {
    const clean = rawComment.trim();
    if (!clean) return prefix;
    const paras = clean
      .split(/\n{2,}/)
      .map((para) => `<p>${escapeHtml(para.trim()).replace(/\n/g, '<br>')}</p>`)
      .join('');
    const html = `<div class="toggle-box" data-toggle="true" data-collapsed="true"><div class="toggle-summary"><span class="toggle-arrow"></span><span class="toggle-title">备注（Obsidian 注释）</span></div><div class="toggle-content">${paras || '<p><br></p>'}</div></div>`;
    return `${prefix}${stashCommentHtml(html)}`;
  });

  // Inline Obsidian comments: lossless muted inline note
  work = work.replace(/%%([^\n%]{1,400}?)%%/g, (_, rawComment: string) => {
    const clean = rawComment.trim();
    if (!clean) return '';
    return stashCommentHtml(`<span style="color:#8b949e">（注释：${escapeHtml(clean)}）</span>`);
  });

  // Block math: $$ ... $$
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_, latex: string) => stashEquation(latex, 'center'));

  // Inline math: $...$ (skip plain currency like `$10`)
  work = work.replace(/(^|[^\\$])\$([^\s$\n][^$\n]{0,160}?[^\s$\n]|[^\s$\n])\$/g, (full, prefix: string, latex: string) => {
    if (/^\d+(?:\.\d+)?$/.test(latex)) return full;
    return `${prefix}${stashEquation(latex, 'inline')}`;
  });

  work = protectedCode.restore(work);
  return { body: work, equations, comments };
}

/** Strip Obsidian embed/link anchor fragments and query params (e.g. `report.pdf#height=800`). */
export function stripObsidianFragment(raw: string): string {
  return raw.split('#')[0].split('?')[0].trim();
}

/** Parse optional Obsidian image width/alias suffix: `400` or `400x300`. */
export function parseObsidianImageSize(spec?: string): { width?: number; height?: number; alt?: string } {
  const trimmed = spec?.trim() ?? '';
  if (!trimmed) return {};
  const dim = /^(\d{2,4})(?:x(\d{2,4}))?$/i.exec(trimmed);
  if (dim) {
    return {
      width: Number.parseInt(dim[1], 10),
      height: dim[2] ? Number.parseInt(dim[2], 10) : undefined,
    };
  }
  return { alt: trimmed };
}

export interface WikilinkTarget {
  pageId: string;
  title: string;
}

export function normalizeWikilinkKey(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.(?:md|markdown|docx|html|htm|txt|canvas)$/i, '')
    .trim()
    .toLowerCase();
}

function resolveRelativeTarget(baseDir: string, target: string): string {
  const clean = target.replace(/\\/g, '/').trim();
  const rawParts = (clean.startsWith('/') ? clean.slice(1) : (baseDir ? `${baseDir}/${clean}` : clean)).split('/');
  const stack: string[] = [];
  for (const part of rawParts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

/** Format display label for Obsidian `[[Note#Section|Alias]]` preserving `#Section` as `Note § Section` when unaliased. */
export function formatObsidianLinkLabel(rawTarget: string, rawAlias?: string): string {
  if (rawAlias?.trim()) return rawAlias.trim();
  const hashIdx = rawTarget.indexOf('#');
  if (hashIdx >= 0) {
    const notePart = rawTarget.slice(0, hashIdx).trim();
    const sectionPart = rawTarget.slice(hashIdx + 1).replace(/^#+/, '').trim();
    if (notePart && sectionPart && !sectionPart.startsWith('^')) return `${notePart} § ${sectionPart}`;
    if (notePart) return notePart;
    if (sectionPart && !sectionPart.startsWith('^')) return sectionPart;
  }
  return rawTarget.trim();
}

export function lookupWikilinkTarget(
  rawTarget: string,
  index: Map<string, WikilinkTarget>,
  baseDir?: string,
): WikilinkTarget | null {
  const [notePart] = rawTarget.split('#');
  const cleanTarget = notePart.trim();
  if (!cleanTarget) return null;

  const normClean = normalizeWikilinkKey(cleanTarget);

  // Tier 1: Same-directory / relative path priority (handles both `./`/`../` and bare sibling notes)
  if (baseDir) {
    const resolved = resolveRelativeTarget(baseDir, cleanTarget);
    const relHit = index.get(normalizeWikilinkKey(resolved));
    if (relHit) return relHit;
  }

  // Exact direct match (full path or unique key)
  const direct = index.get(normClean);
  if (direct) return direct;

  // Tier 2: Path suffix match when target specifies partial folder path (e.g. `Sub/README` -> `projectb/sub/readme`)
  if (normClean.includes('/')) {
    const suffix = `/${normClean}`;
    for (const [key, value] of index.entries()) {
      if (key.endsWith(suffix)) return value;
    }
  }

  // Tier 3: Global basename fallback
  const basePart = cleanTarget.includes('/') ? cleanTarget.split('/').pop()! : cleanTarget;
  return index.get(normalizeWikilinkKey(basePart)) ?? null;
}

export function splitObsidianLinkInner(rawInner: string): { target: string; alias?: string } {
  const idx = rawInner.indexOf('|');
  if (idx < 0) return { target: rawInner.trim() };
  const target = rawInner.slice(0, idx).replace(/\\$/, '').trim();
  const alias = rawInner.slice(idx + 1).trim();
  return { target, alias: alias || undefined };
}

export function rewriteObsidianWikilinks(
  text: string,
  index: Map<string, WikilinkTarget>,
  baseDir?: string,
): { text: string; tokens: Array<{ token: string; html: string }>; resolvedCount: number } {
  const tokens: Array<{ token: string; html: string }> = [];
  let resolvedCount = 0;
  const replaced = text.replace(/\[\[([^\]]+)\]\]/g, (_, rawInner: string) => {
    const { target: rawTarget, alias: rawAlias } = splitObsidianLinkInner(rawInner);
    const alias = formatObsidianLinkLabel(rawTarget, rawAlias);
    const hit = lookupWikilinkTarget(rawTarget, index, baseDir);
    if (hit) {
      resolvedCount += 1;
      const href = buildInternalLinkHref(hit.pageId);
      const token = `MYNOTEWIKILINK${tokens.length}END`;
      tokens.push({
        token,
        html: `<a class="internal-link" data-page-id="${escapeHtml(hit.pageId)}" href="${escapeHtml(href)}">${escapeHtml(alias)}</a>`,
      });
      return token;
    }
    return alias;
  });
  return { text: replaced, tokens, resolvedCount };
}

/** Restore block-level comment tokens without wrapping `<div>` inside `<p>`. */
export function restoreObsidianCommentTokens(
  html: string,
  comments: ReadonlyArray<{ token: string; html: string }>,
): string {
  let out = html;
  for (const comment of comments) {
    if (/^\s*<div\b/i.test(comment.html)) {
      const wrappedP = new RegExp(`<p[^>]*>\\s*${comment.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*<\\/p>`, 'gi');
      out = out.replace(wrappedP, () => comment.html);
    }
    out = out.split(comment.token).join(comment.html);
  }
  return out;
}

/** Allow only safe external protocols (`http:`, `https:`, `mailto:`) on imported Canvas link nodes. */
export function sanitizeCanvasExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'http:' || proto === 'https:' || proto === 'mailto:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export interface BalancedMarkdownLinkMatch {
  start: number;
  end: number;
  full: string;
  label: string;
  href: string;
}

/**
 * Scan Markdown `[label](href)` or `![label](href)` links with balanced parentheses
 * so filenames like `assets/image_(1).png` or `report_(v2).pdf` never truncate at the first `)`.
 */
export function scanBalancedMarkdownLinks(text: string, isImage: boolean): BalancedMarkdownLinkMatch[] {
  const out: BalancedMarkdownLinkMatch[] = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    const startIdx = isImage ? text.indexOf('![', i) : text.indexOf('[', i);
    if (startIdx < 0) break;
    if (!isImage && startIdx > 0 && text[startIdx - 1] === '!') {
      i = startIdx + 1;
      continue;
    }
    const labelStart = isImage ? startIdx + 2 : startIdx + 1;
    if (text[labelStart] === '[') {
      i = labelStart + 1;
      continue;
    }
    const labelEnd = text.indexOf(']', labelStart);
    if (labelEnd < 0 || text[labelEnd + 1] !== '(') {
      i = labelStart;
      continue;
    }
    const label = text.slice(labelStart, labelEnd);
    if (label.includes('\n')) {
      i = labelStart;
      continue;
    }
    const hrefStart = labelEnd + 2;
    let p = hrefStart;
    let depth = 1;
    let inAngle = false;
    while (p < len && depth > 0) {
      const ch = text[p];
      if (ch === '\n') break;
      if (ch === '\\' && p + 1 < len) {
        p += 2;
        continue;
      }
      if (p === hrefStart && ch === '<') {
        inAngle = true;
      } else if (inAngle && ch === '>') {
        inAngle = false;
      } else if (!inAngle) {
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      p += 1;
    }
    if (depth === 0 && p < len && text[p] === ')') {
      const href = text.slice(hrefStart, p);
      if (href.length > 0) {
        out.push({
          start: startIdx,
          end: p + 1,
          full: text.slice(startIdx, p + 1),
          label,
          href,
        });
        i = p + 1;
        continue;
      }
    }
    i = labelStart;
  }
  return out;
}

export function replaceBalancedMarkdownLinks(
  text: string,
  isImage: boolean,
  replacer: (full: string, label: string, href: string) => string,
): string {
  const matches = scanBalancedMarkdownLinks(text, isImage);
  if (matches.length === 0) return text;
  let out = '';
  let last = 0;
  for (const m of matches) {
    out += text.slice(last, m.start);
    out += replacer(m.full, m.label, m.href);
    last = m.end;
  }
  out += text.slice(last);
  return out;
}
