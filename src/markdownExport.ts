import { getAsset } from './db';
import { resolveAssetBlob } from './assets';
import { htmlToText } from './editor';
import { arrowHeadPoints, smoothStrokeSvgPath, strokesBoundingBox } from './inkGeometry';
import { buildZipBlob } from './zip';
import type { Block, InkStroke, Notebook, Page, Section, TableData } from './types';

export { buildZipBlob };

export interface MarkdownExportContext {
  resolveAssetLink?: (assetId: string, fallbackAlt?: string, isAttachment?: boolean) => string;
}

function inlineNodeToMd(node: Node, ctx?: MarkdownExportContext): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\u200b/g, '');
  if (!(node instanceof Element)) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (node.classList.contains('inline-equation')) {
    const latex = node.getAttribute('data-latex') ?? '';
    const display = node.getAttribute('data-display') === 'true';
    return display ? `\n$$\n${latex}\n$$\n` : `$${latex}$`;
  }
  if (node.classList.contains('todo')) {
    return node.getAttribute('data-checked') === 'true' ? '[x] ' : '[ ] ';
  }
  if (node.classList.contains('semantic-tag')) {
    const text = (node.textContent ?? '').trim();
    return text ? `\`#${text}\`` : '';
  }
  if (node.classList.contains('inline-attachment')) {
    const name = node.getAttribute('data-file-name') || node.querySelector('.att-name')?.textContent?.trim() || 'attachment';
    const assetId = node.getAttribute('data-asset-id');
    const href = assetId
      ? (ctx?.resolveAssetLink ? ctx.resolveAssetLink(assetId, name, true) : `assets/${assetId}`)
      : name;
    return `[${name}](${href})`;
  }
  if (tag === 'code') {
    const txt = (node.textContent ?? '').replace(/\u200b/g, '');
    return txt.includes('`') ? `\`\` ${txt} \`\`` : `\`${txt}\``;
  }
  const inner = Array.from(node.childNodes).map((child) => inlineNodeToMd(child, ctx)).join('');
  if (tag === 'strong' || tag === 'b') return inner ? `**${inner}**` : '';
  if (tag === 'em' || tag === 'i') return inner ? `*${inner}*` : '';
  if (tag === 'del' || tag === 's' || tag === 'strike') return inner ? `~~${inner}~~` : '';
  if (tag === 'a') {
    const href = node.getAttribute('href') ?? '';
    return `[${inner || href}](${href})`;
  }
  if (tag === 'img') {
    const alt = node.getAttribute('alt') ?? 'image';
    const assetId = node.getAttribute('data-asset-id');
    const href = assetId
      ? (ctx?.resolveAssetLink ? ctx.resolveAssetLink(assetId, alt, false) : `assets/${assetId}`)
      : 'image';
    return `![${alt}](${href})`;
  }
  return inner;
}

function tableElToMd(table: HTMLTableElement, ctx?: MarkdownExportContext): string {
  const rows = Array.from(table.querySelectorAll('tr')).filter((tr) => tr.closest('table') === table);
  if (rows.length === 0) return '';
  const matrix = rows.map((tr) =>
    Array.from(tr.cells)
      .filter((cell) => cell.closest('table') === table)
      .map((cell) =>
        Array.from(cell.childNodes).map((child) => inlineNodeToMd(child, ctx)).join('').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim(),
      ),
  );
  const cols = Math.max(1, ...matrix.map((r) => r.length));
  const pad = (row: string[]) => Array.from({ length: cols }, (_, i) => row[i] ?? '');
  const header = pad(matrix[0] ?? []);
  const sep = Array.from({ length: cols }, () => '---');
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...matrix.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
  ];
  return lines.join('\n');
}

function listElToMd(list: Element, depth = 0, ctx?: MarkdownExportContext): string {
  const ordered = list.tagName.toLowerCase() === 'ol';
  const items: string[] = [];
  let idx = 1;
  for (const li of Array.from(list.children)) {
    if (li.tagName.toLowerCase() !== 'li') continue;
    const prefix = '  '.repeat(depth) + (ordered ? `${idx++}. ` : '- ');
    const subLists: Element[] = [];
    const inlineParts: string[] = [];
    for (const child of Array.from(li.childNodes)) {
      if (child instanceof Element && (child.tagName === 'UL' || child.tagName === 'OL')) {
        subLists.push(child);
      } else {
        inlineParts.push(inlineNodeToMd(child, ctx));
      }
    }
    const text = inlineParts.join('').replace(/\s*\n\s*/g, ' ').trim();
    items.push(`${prefix}${text}`);
    for (const sub of subLists) items.push(listElToMd(sub, depth + 1, ctx));
  }
  return items.join('\n');
}

function blockElToMd(el: Element, ctx?: MarkdownExportContext): string {
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    return `${'#'.repeat(level)} ${Array.from(el.childNodes).map((child) => inlineNodeToMd(child, ctx)).join('').trim()}`;
  }
  if (tag === 'hr') return '---';
  if (tag === 'pre') {
    const lang = el.getAttribute('data-lang') ?? 'plaintext';
    const info = lang === 'plaintext' ? '' : lang;
    const code = (el.textContent ?? '').replace(/\u200b/g, '').replace(/\n+$/, '');
    const runs = code.match(/`+/g) ?? [];
    const maxRun = runs.reduce((m, r) => Math.max(m, r.length), 0);
    const fence = '`'.repeat(Math.max(3, maxRun + 1));
    return `${fence}${info}\n${code}\n${fence}`;
  }
  if (tag === 'div' && el.classList.contains('callout-box')) {
    const kind = el.getAttribute('data-callout') ?? 'info';
    const map: Record<string, string> = { info: 'NOTE', tip: 'TIP', warn: 'WARNING', important: 'IMPORTANT' };
    const head = (el.querySelector('.callout-head')?.textContent ?? '').trim();
    const bodyEl = el.querySelector('.callout-body');
    const bodyMd = bodyEl
      ? Array.from(bodyEl.children).map((c) => blockElToMd(c, ctx)).filter(Boolean).join('\n')
      : '';
    const lines = [`> [!${map[kind] ?? 'NOTE'}]${head ? ` ${head}` : ''}`];
    if (bodyMd) {
      for (const line of bodyMd.split('\n')) lines.push(`> ${line}`);
    }
    return lines.join('\n');
  }
  if (tag === 'div' && el.classList.contains('toggle-box')) {
    const title = (el.querySelector('.toggle-title')?.textContent ?? '').trim();
    const content = el.querySelector('.toggle-content');
    const inner = content ? Array.from(content.children).map((c) => blockElToMd(c, ctx)).filter(Boolean).join('\n\n') : '';
    return [`<details><summary>${title}</summary>`, '', inner, '', '</details>'].join('\n');
  }
  if (tag === 'blockquote') {
    const inner = Array.from(el.children).length > 0
      ? Array.from(el.children).map((c) => blockElToMd(c, ctx)).filter(Boolean).join('\n')
      : Array.from(el.childNodes).map((c) => inlineNodeToMd(c, ctx)).join('').trim();
    return inner.split('\n').map((l) => `> ${l}`).join('\n');
  }
  if (tag === 'ul' || tag === 'ol') return listElToMd(el, 0, ctx);
  if (tag === 'table') return tableElToMd(el as HTMLTableElement, ctx);

  const inline = Array.from(el.childNodes).map((c) => inlineNodeToMd(c, ctx)).join('').trim();
  if (!inline) return '';
  if (el.querySelector('.todo') && !inline.startsWith('- [')) {
    return `- ${inline}`;
  }
  return inline;
}

const MD_BLOCK_TAGS = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'pre',
  'blockquote', 'ul', 'ol', 'table', 'section', 'article', 'figure',
]);

export function htmlToMarkdown(html: string, ctx?: MarkdownExportContext): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: string[] = [];
  let inlineBuf = '';
  const flushInline = () => {
    const trimmed = inlineBuf.trim();
    if (trimmed) out.push(trimmed);
    inlineBuf = '';
  };
  for (const node of Array.from(doc.body.childNodes)) {
    if (node instanceof Element) {
      const tag = node.tagName.toLowerCase();
      if (MD_BLOCK_TAGS.has(tag)) {
        flushInline();
        const md = blockElToMd(node, ctx);
        if (md) out.push(md);
      } else {
        inlineBuf += inlineNodeToMd(node, ctx);
      }
    } else {
      inlineBuf += inlineNodeToMd(node, ctx);
    }
  }
  flushInline();
  if (out.length === 0) {
    const plain = htmlToText(html).trim();
    if (plain) out.push(plain);
  }
  return out.join('\n\n');
}

function tableDataToMd(table: TableData, ctx?: MarkdownExportContext): string {
  const cols = Math.max(1, ...table.rows.map((r) => r.length));
  const clean = (cell: string) => htmlToMarkdown(cell, ctx).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  const header = Array.from({ length: cols }, (_, c) => clean(table.rows[0]?.[c] ?? ''));
  const sep = Array.from({ length: cols }, () => '---');
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...table.rows.slice(1).map((r) => `| ${Array.from({ length: cols }, (_, c) => clean(r[c] ?? '')).join(' | ')} |`),
  ];
  return lines.join('\n');
}

export function blockToMarkdown(
  block: Block,
  ctx?: MarkdownExportContext & { resolveInkLink?: (block: Block) => string },
): string {
  if (block.type === 'image') {
    const caption = block.image?.caption?.trim() || '图片';
    const assetId = block.image?.assetId;
    const href = assetId
      ? (ctx?.resolveAssetLink ? ctx.resolveAssetLink(assetId, caption, false) : `assets/${assetId}`)
      : 'image';
    return `![${caption}](${href})`;
  }
  if (block.type === 'attachment') {
    const name = block.attachment?.name || '附件';
    const assetId = block.attachment?.assetId;
    const href = assetId && ctx?.resolveAssetLink
      ? ctx.resolveAssetLink(assetId, name, true)
      : `attachment:${name}`;
    return `[附件: ${name}](${href})`;
  }
  if (block.type === 'ink') {
    const href = ctx?.resolveInkLink ? ctx.resolveInkLink(block) : '';
    return href ? `![手写墨迹图](${href})` : '*[手写墨迹图]*';
  }
  if (block.type === 'table' && block.table) {
    return tableDataToMd(block.table, ctx);
  }
  return htmlToMarkdown(block.html, ctx);
}

function safeFilename(name: string): string {
  return (name || '未命名').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
}

export function pageToMarkdown(page: Page, blocks: Block[]): { filename: string; markdown: string } {
  const sorted = blocks
    .filter((b) => b.pageId === page.id)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const parts = sorted.map((b) => blockToMarkdown(b)).filter(Boolean);
  if (page.overlayStrokes?.length) parts.push('*[整页手写涂鸦]*');
  const body = parts.join('\n\n');
  const markdown = `# ${page.title || '未命名页面'}\n\n${body}\n`;
  return { filename: `${safeFilename(page.title)}.md`, markdown };
}

export function notebookToMarkdown(input: {
  notebook: Notebook;
  sections: Section[];
  pages: Page[];
  blocks: Block[];
}): { filename: string; markdown: string } {
  const parts: string[] = [`# ${input.notebook.name || '笔记本'}`];
  const sections = input.sections
    .filter((s) => s.notebookId === input.notebook.id)
    .sort((a, b) => a.order - b.order);
  for (const sec of sections) {
    parts.push(`## ${sec.name}`);
    const pages = input.pages
      .filter((p) => p.sectionId === sec.id)
      .sort((a, b) => a.order - b.order);
    for (const pg of pages) {
      const sorted = input.blocks
        .filter((b) => b.pageId === pg.id)
        .sort((a, b) => a.y - b.y || a.x - b.x);
      parts.push(`### ${pg.title || '未命名页面'}`);
      const pageParts = sorted.map((b) => blockToMarkdown(b)).filter(Boolean);
      if (pg.overlayStrokes?.length) pageParts.push('*[整页手写涂鸦]*');
      const body = pageParts.join('\n\n');
      if (body) parts.push(body);
    }
  }
  return { filename: `${safeFilename(input.notebook.name)}.md`, markdown: `${parts.join('\n\n')}\n` };
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function strokesToSvgMarkup(strokes: readonly InkStroke[], width: number, height: number, offsetX = 0, offsetY = 0): string {
  const parts = strokes.map((s) => {
    const pts = s.points.map(([x, y]) => [x - offsetX, y - offsetY] as [number, number]);
    const stroke = escapeXmlAttr(s.color);
    const opacity = s.tool === 'highlighter' ? 0.36 : 1;
    const sw = s.tool === 'highlighter' ? s.width * 3.2 : s.width;
    if (s.tool === 'rect' && pts.length >= 2) {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      return `<rect x="${Math.min(a[0], b[0])}" y="${Math.min(a[1], b[1])}" width="${Math.abs(b[0] - a[0])}" height="${Math.abs(b[1] - a[1])}" stroke="${stroke}" stroke-width="${sw}" fill="none" stroke-linejoin="round" opacity="${opacity}" />`;
    }
    if (s.tool === 'ellipse' && pts.length >= 2) {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      return `<ellipse cx="${(a[0] + b[0]) / 2}" cy="${(a[1] + b[1]) / 2}" rx="${Math.abs(b[0] - a[0]) / 2}" ry="${Math.abs(b[1] - a[1]) / 2}" stroke="${stroke}" stroke-width="${sw}" fill="none" opacity="${opacity}" />`;
    }
    if (s.tool === 'line' && pts.length >= 2) {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" opacity="${opacity}" />`;
    }
    if (s.tool === 'arrow' && pts.length >= 2) {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      const head = arrowHeadPoints(a, b, Math.max(8, sw * 3));
      return `<g opacity="${opacity}"><line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" /><polyline points="${head}" stroke="${stroke}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round" /></g>`;
    }
    const d = smoothStrokeSvgPath(pts);
    return `<path d="${d}" stroke="${stroke}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}" />`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.max(1, Math.ceil(width))} ${Math.max(1, Math.ceil(height))}" width="${Math.max(1, Math.ceil(width))}" height="${Math.max(1, Math.ceil(height))}">${parts.join('')}</svg>`;
}

function guessExtFromMimeOrName(mime: string, name?: string): string {
  const fromName = name?.split('.').pop()?.toLowerCase();
  if (fromName && /^[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'application/pdf': 'pdf',
    'text/plain': 'txt',
    'text/markdown': 'md',
    'application/json': 'json',
  };
  return map[mime.toLowerCase()] ?? 'bin';
}

export async function createMarkdownBundleCollector() {
  const zipEntries: { name: string; data: Uint8Array }[] = [];
  const assetLinks = new Map<string, string>();
  const usedPaths = new Set<string>();

  const uniqueAssetPath = (preferred: string): string => {
    let candidate = `assets/${preferred}`;
    if (!usedPaths.has(candidate)) {
      usedPaths.add(candidate);
      return candidate;
    }
    const dot = preferred.lastIndexOf('.');
    const stem = dot > 0 ? preferred.slice(0, dot) : preferred;
    const ext = dot > 0 ? preferred.slice(dot) : '';
    let idx = 2;
    while (usedPaths.has(`assets/${stem}-${idx}${ext}`)) idx += 1;
    candidate = `assets/${stem}-${idx}${ext}`;
    usedPaths.add(candidate);
    return candidate;
  };

  const ensureAssetCollected = async (assetId: string, preferredName?: string) => {
    if (assetLinks.has(assetId)) return;
    const asset = await getAsset(assetId);
    if (!asset) return;
    const blob = await resolveAssetBlob(asset);
    if (!blob) return;
    const ext = guessExtFromMimeOrName(asset.mime, preferredName ?? asset.name);
    const baseName = safeFilename((preferredName ?? asset.name ?? assetId).replace(/\.[^.]+$/, ''));
    const path = uniqueAssetPath(`${baseName}-${assetId.slice(-6)}.${ext}`);
    const data = new Uint8Array(await blob.arrayBuffer());
    zipEntries.push({ name: path, data });
    assetLinks.set(assetId, path);
  };

  return {
    async collectPageAssets(page: Page, pageBlocks: readonly Block[]) {
      for (const b of pageBlocks) {
        if (b.image?.assetId) await ensureAssetCollected(b.image.assetId, b.image.caption);
        if (b.attachment?.assetId) await ensureAssetCollected(b.attachment.assetId, b.attachment.name);
        const scan = (html: string) => {
          const re = /data-asset-id="([^"]+)"/g;
          let m: RegExpExecArray | null;
          const ids: string[] = [];
          while ((m = re.exec(html))) ids.push(m[1]);
          return ids;
        };
        for (const id of scan(b.html)) await ensureAssetCollected(id);
        for (const row of b.table?.rows ?? []) {
          for (const cell of row) {
            for (const id of scan(cell)) await ensureAssetCollected(id);
          }
        }
        if (b.type === 'ink' && b.ink?.strokes.length) {
          const path = uniqueAssetPath(`ink-${b.id}.svg`);
          const svg = strokesToSvgMarkup(b.ink.strokes, b.ink.width, b.ink.height);
          zipEntries.push({ name: path, data: new TextEncoder().encode(svg) });
          assetLinks.set(`ink:${b.id}`, path);
        }
      }
      if (page.overlayStrokes?.length) {
        const indices = page.overlayStrokes.map((_, idx) => idx);
        const box = strokesBoundingBox(page.overlayStrokes, indices);
        if (box) {
          const pad = 12;
          const path = uniqueAssetPath(`overlay-${page.id}.svg`);
          const svg = strokesToSvgMarkup(
            page.overlayStrokes,
            box.w + pad * 2,
            box.h + pad * 2,
            box.x - pad,
            box.y - pad,
          );
          zipEntries.push({ name: path, data: new TextEncoder().encode(svg) });
          assetLinks.set(`overlay:${page.id}`, path);
        }
      }
    },
    ctx: {
      resolveAssetLink: (assetId: string) => assetLinks.get(assetId) ?? `assets/${assetId}`,
      resolveInkLink: (block: Block) => assetLinks.get(`ink:${block.id}`) ?? '',
      resolveOverlayLink: (pageId: string) => assetLinks.get(`overlay:${pageId}`) ?? '',
    },
    createScopedCtx(relativePrefix: string) {
      const prefix = relativePrefix.replace(/^\/+/, '');
      const join = (p: string) => (p ? `${prefix}${p}` : '');
      return {
        resolveAssetLink: (assetId: string) => join(assetLinks.get(assetId) ?? `assets/${assetId}`),
        resolveInkLink: (block: Block) => join(assetLinks.get(`ink:${block.id}`) ?? ''),
        resolveOverlayLink: (pageId: string) => join(assetLinks.get(`overlay:${pageId}`) ?? ''),
      };
    },
    zipEntries,
  };
}

export function renderPageMarkdownBody(
  page: Page,
  pageBlocks: readonly Block[],
  ctx: MarkdownExportContext & { resolveInkLink?: (block: Block) => string; resolveOverlayLink?: (pageId: string) => string },
): string {
  const sorted = [...pageBlocks].sort((a, b) => a.y - b.y || a.x - b.x);
  const parts = sorted.map((b) => blockToMarkdown(b, ctx)).filter(Boolean);
  if (page.overlayStrokes?.length) {
    const overlayHref = ctx.resolveOverlayLink?.(page.id);
    parts.push(overlayHref ? `![整页手写涂鸦](${overlayHref})` : '*[整页手写涂鸦]*');
  }
  return parts.join('\n\n');
}

export async function exportPageMarkdownPackage(
  page: Page,
  blocks: Block[],
): Promise<{ filename: string; blob: Blob; hasMedia: boolean }> {
  const sorted = blocks.filter((b) => b.pageId === page.id).sort((a, b) => a.y - b.y || a.x - b.x);
  const collector = await createMarkdownBundleCollector();
  await collector.collectPageAssets(page, sorted);
  const hasMedia = collector.zipEntries.length > 0;
  if (!hasMedia) {
    const { filename, markdown } = pageToMarkdown(page, blocks);
    return { filename, blob: new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), hasMedia: false };
  }
  const parts = sorted.map((b) => blockToMarkdown(b, collector.ctx)).filter(Boolean);
  if (page.overlayStrokes?.length) {
    const overlayHref = collector.ctx.resolveOverlayLink(page.id);
    parts.push(overlayHref ? `![整页手写涂鸦](${overlayHref})` : '*[整页手写涂鸦]*');
  }
  const mdName = `${safeFilename(page.title)}.md`;
  const markdown = `# ${page.title || '未命名页面'}\n\n${parts.join('\n\n')}\n`;
  const zipBlob = buildZipBlob([
    { name: mdName, data: new TextEncoder().encode(markdown) },
    ...collector.zipEntries,
  ]);
  return { filename: `${safeFilename(page.title)}-markdown.zip`, blob: zipBlob, hasMedia: true };
}

export async function exportNotebookMarkdownPackage(input: {
  notebook: Notebook;
  sections: Section[];
  pages: Page[];
  blocks: Block[];
}): Promise<{ filename: string; blob: Blob; hasMedia: boolean }> {
  const collector = await createMarkdownBundleCollector();
  const sections = input.sections.filter((s) => s.notebookId === input.notebook.id).sort((a, b) => a.order - b.order);
  for (const sec of sections) {
    for (const pg of input.pages.filter((p) => p.sectionId === sec.id)) {
      const pgBlocks = input.blocks.filter((b) => b.pageId === pg.id);
      await collector.collectPageAssets(pg, pgBlocks);
    }
  }
  const hasMedia = collector.zipEntries.length > 0;
  if (!hasMedia) {
    const { filename, markdown } = notebookToMarkdown(input);
    return { filename, blob: new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), hasMedia: false };
  }
  const parts: string[] = [`# ${input.notebook.name || '笔记本'}`];
  for (const sec of sections) {
    parts.push(`## ${sec.name}`);
    const pages = input.pages.filter((p) => p.sectionId === sec.id).sort((a, b) => a.order - b.order);
    for (const pg of pages) {
      const sorted = input.blocks.filter((b) => b.pageId === pg.id).sort((a, b) => a.y - b.y || a.x - b.x);
      parts.push(`### ${pg.title || '未命名页面'}`);
      const pageParts = sorted.map((b) => blockToMarkdown(b, collector.ctx)).filter(Boolean);
      if (pg.overlayStrokes?.length) {
        const overlayHref = collector.ctx.resolveOverlayLink(pg.id);
        pageParts.push(overlayHref ? `![整页手写涂鸦](${overlayHref})` : '*[整页手写涂鸦]*');
      }
      const body = pageParts.join('\n\n');
      if (body) parts.push(body);
    }
  }
  const mdName = `${safeFilename(input.notebook.name)}.md`;
  const markdown = `${parts.join('\n\n')}\n`;
  const zipBlob = buildZipBlob([
    { name: mdName, data: new TextEncoder().encode(markdown) },
    ...collector.zipEntries,
  ]);
  return { filename: `${safeFilename(input.notebook.name)}-markdown.zip`, blob: zipBlob, hasMedia: true };
}
