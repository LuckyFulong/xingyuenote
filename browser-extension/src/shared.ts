export type WebClipMode = 'article' | 'selection' | 'region' | 'bookmark' | 'full-page';

export interface WebClipAsset {
  url: string;
  mime?: string;
  dataUrl?: string;
  alt?: string;
}

export interface WebClipPayload {
  clipId: string;
  url: string;
  title: string;
  mode: WebClipMode;
  html?: string;
  markdown?: string;
  excerpt?: string;
  siteName?: string;
  author?: string;
  tags?: string[];
  assets?: WebClipAsset[];
  screenshotDataUrl?: string;
  clippedAt: number;
  targetNotebookId?: string;
  targetSectionId?: string;
  targetPageId?: string;
  appendToCurrentPage?: boolean;
}

export interface ClipperCatalogNotebook {
  id: string;
  name: string;
  order: number;
}

export interface ClipperCatalogSection {
  id: string;
  notebookId: string;
  name: string;
  order: number;
  locked: boolean;
}

export interface ClipperCatalog {
  ready: boolean;
  demoMode: boolean;
  appVersion: string;
  currentNotebookId: string | null;
  currentSectionId: string | null;
  currentPageId: string | null;
  currentPageTitle: string | null;
  notebooks: ClipperCatalogNotebook[];
  sections: ClipperCatalogSection[];
}

export interface ExtractedClipDraft {
  mode: WebClipMode;
  url: string;
  title: string;
  html: string;
  excerpt: string;
  siteName?: string;
  author?: string;
  imageUrls: string[];
  adapterName?: string;
  hasSelection?: boolean;
  warning?: string;
  /** Stable per-draft idempotency key supplied by the popup for one save attempt. */
  operationId?: string;
}

export const WEB_CLIP_DEFAULT_SECTION = '__web_clip_default__';
export const WEB_CLIP_SECTION_NAME = '网页剪辑';

export interface ClipperPreferences {
  lastPort?: number;
  targetNotebookId?: string;
  targetSectionId?: string;
  customSectionPinned?: boolean;
  appendToCurrentPage?: boolean;
  defaultMode?: WebClipMode;
}

export const CLIPPER_PORTS = [27124, 27125, 27126, 27127, 27128, 27129] as const;

export interface ClipTargetContext {
  targetNotebookId?: string;
  targetSectionId?: string;
  targetPageId?: string;
  appendToCurrentPage?: boolean;
  tags?: string[];
}

export function createClipId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `wc-${crypto.randomUUID()}`;
  }
  return `wc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function stableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Fingerprint used by the popup to distinguish a saved draft from an edited one. */
export function draftFingerprint(
  draft: Pick<ExtractedClipDraft, 'mode' | 'url' | 'html' | 'excerpt' | 'imageUrls' | 'siteName' | 'author'>,
  title: string,
  tags: string[],
  ctx: ClipTargetContext,
): string {
  return stableHash(JSON.stringify([
    draft.mode,
    draft.url,
    draft.siteName ?? '',
    draft.author ?? '',
    draft.html,
    draft.excerpt,
    draft.imageUrls,
    title,
    tags,
    ctx.targetNotebookId ?? '',
    ctx.targetSectionId ?? '',
    ctx.targetPageId ?? '',
    Boolean(ctx.appendToCurrentPage),
  ]));
}

export function isRestrictedTabUrl(rawUrl?: string): string | null {
  if (!rawUrl) return '当前标签页没有可读取的地址';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return '当前页面地址无效';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `受浏览器安全限制，无法剪辑 ${parsed.protocol} 系统或本地页面`;
  }
  if (
    parsed.hostname === 'chromewebstore.google.com' ||
    parsed.hostname === 'chrome.google.com' ||
    parsed.hostname === 'microsoftedge.microsoft.com'
  ) {
    return '浏览器扩展商店页面受安全隔离限制，无法注入剪辑脚本';
  }
  return null;
}

export function isBookmarkableUrl(rawUrl?: string): boolean {
  try {
    const parsed = new URL(rawUrl ?? '');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function clipPayloadToMarkdown(payload: WebClipPayload): string {
  const lines: string[] = [
    `# ${payload.title}`,
    '',
    `> 来源：${payload.url}`,
    `> 剪辑时间：${new Date(payload.clippedAt).toLocaleString('zh-CN')}`,
  ];
  if (payload.siteName || payload.author) {
    lines.push(`> ${[payload.siteName, payload.author ? `作者：${payload.author}` : ''].filter(Boolean).join(' · ')}`);
  }
  if (payload.tags?.length) {
    lines.push(`> 标签：${payload.tags.map((t) => `#${t}`).join(' ')}`);
  }
  lines.push('');
  if (payload.excerpt && (payload.mode !== 'bookmark' || !payload.html)) {
    lines.push(payload.excerpt, '');
  }
  if (payload.html) {
    lines.push(htmlToMarkdown(payload.html));
  }
  return lines.join('\n').trim() + '\n';
}

function htmlToMarkdown(html: string): string {
  if (typeof document === 'undefined') {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const root = document.createElement('div');
  root.innerHTML = html;

  const inline = (source: Node): string => {
    if (source.nodeType === Node.TEXT_NODE) return (source.textContent ?? '').replace(/\u200b/g, '');
    if (source.nodeType !== Node.ELEMENT_NODE) return '';
    const el = source as HTMLElement;
    const content = Array.from(el.childNodes).map(inline).join('');
    switch (el.tagName.toLowerCase()) {
      case 'br': return '\n';
      case 'strong':
      case 'b': return content.trim() ? `**${content.trim()}**` : '';
      case 'em':
      case 'i': return content.trim() ? `*${content.trim()}*` : '';
      case 's':
      case 'del': return content.trim() ? `~~${content.trim()}~~` : '';
      case 'code': return content ? `\`${content.replace(/`/g, '\\`')}\`` : '';
      case 'a': {
        const href = el.getAttribute('href') ?? '';
        return href ? `[${content.trim() || href}](${href})` : content;
      }
      case 'img': {
        const src = el.getAttribute('src') ?? '';
        return src ? `![${el.getAttribute('alt') ?? ''}](${src})` : '';
      }
      default: return content;
    }
  };

  const block = (source: Node): string => {
    if (source.nodeType === Node.TEXT_NODE) return (source.textContent ?? '').replace(/\u200b/g, '');
    if (source.nodeType !== Node.ELEMENT_NODE) return '';
    const el = source as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      return `\n\n${'#'.repeat(Number(tag[1]))} ${inline(el).trim()}\n\n`;
    }
    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n\n---\n\n';
    if (tag === 'pre') {
      const lang = el.getAttribute('data-lang') ?? '';
      const code = (el.textContent ?? '').replace(/^\n+|\n+$/g, '');
      return `\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`;
    }
    if (tag === 'blockquote') {
      const content = blockChildren(el).trim();
      return `\n\n${content.split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;
    }
    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.children).filter((child) => child.tagName === 'LI');
      const rendered = items.map((li, index) => {
        const marker = tag === 'ol' ? `${index + 1}.` : '-';
        const body = blockChildren(li).trim().replace(/\n+/g, '\n  ');
        return `${marker} ${body}`;
      });
      return `\n\n${rendered.join('\n')}\n\n`;
    }
    if (tag === 'table') {
      const rows = Array.from(el.querySelectorAll('tr'));
      if (rows.length === 0) return blockChildren(el);
      const cells = rows.map((row) => Array.from(row.children)
        .filter((cell) => cell.tagName === 'TH' || cell.tagName === 'TD')
        .map((cell) => blockChildren(cell).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')));
      const columns = Math.max(...cells.map((row) => row.length));
      if (columns === 0) return '';
      const pad = (row: string[]) => [...row, ...Array(Math.max(0, columns - row.length)).fill('')];
      const lines = cells.map((row) => `| ${pad(row).join(' | ')} |`);
      lines.splice(1, 0, `| ${Array(columns).fill('---').join(' | ')} |`);
      return `\n\n${lines.join('\n')}\n\n`;
    }
    if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article'
      || tag === 'figure' || tag === 'figcaption') {
      return `\n\n${blockChildren(el)}\n\n`;
    }
    if (tag === 'li') return blockChildren(el);
    return inline(el);
  };

  const blockChildren = (el: Element): string =>
    Array.from(el.childNodes).map(block).join('').replace(/\n{3,}/g, '\n\n').trim();

  return blockChildren(root).trim();
}
