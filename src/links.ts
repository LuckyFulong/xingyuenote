import { buildInternalLinkHref, escapeHtml, isAllowedCustomAppUrl, parseInternalLinkHref, safeLinkHref, type ParsedInternalLink } from './editor.ts';
import type { Block } from './types';

export { buildInternalLinkHref, parseInternalLinkHref, type ParsedInternalLink };

const INTERNAL_RE = /<a\b([^>]*?)\bdata-page-id="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/gi;

export function makeInternalLink(
  pageId: string,
  title: string,
  options?: { blockId?: string | null; anchorId?: string | null },
): string {
  const href = buildInternalLinkHref(pageId, options?.blockId, options?.anchorId);
  const blockAttr = options?.blockId ? ` data-block-id="${escapeHtml(options.blockId)}"` : '';
  const anchorAttr = options?.anchorId ? ` data-anchor-id="${escapeHtml(options.anchorId)}"` : '';
  return `<a class="internal-link" data-page-id="${escapeHtml(pageId)}"${blockAttr}${anchorAttr} href="${escapeHtml(href)}">${escapeHtml(title)}</a>`;
}

const DANGEROUS_LOCAL_EXEC_EXTS = new Set([
  'exe', 'bat', 'cmd', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh',
  'msi', 'msp', 'scr', 'com', 'pif', 'hta', 'reg',
]);

export interface NormalizedLocalPathLink {
  href: string;
  label: string;
  displayPath: string;
}

/**
 * Normalize a Windows drive path (`"D:\foo\bar.pptx"`), UNC share path (`\\nas\share\a.pdf`),
 * or existing `file:///` URL into a canonical `file://` href plus a clean filename label.
 */
export function normalizeLocalPathToFileUrl(raw: string): NormalizedLocalPathLink | null {
  let cleaned = raw.trim();
  if (!cleaned || /[\r\n\u0000-\u001f\u007f]/.test(cleaned)) return null;
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"'))
    || (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;

  if (/^file:\/\//i.test(cleaned)) {
    const encoded = cleaned.replace(/ /g, '%20');
    let decoded = encoded;
    try {
      decoded = decodeURIComponent(encoded.replace(/^file:\/\/\//i, ''));
    } catch {
      decoded = encoded.replace(/^file:\/\/\//i, '');
    }
    const parts = decoded.replace(/\\+/g, '/').replace(/\/+$/, '').split('/').filter(Boolean);
    const label = parts[parts.length - 1] || decoded;
    return { href: encoded, label, displayPath: decoded };
  }

  if (/^[a-zA-Z]:[\\/]/.test(cleaned)) {
    const slashPath = cleaned.replace(/\\+/g, '/').replace(/\/+$/, '');
    const segments = slashPath.split('/');
    const drive = segments[0];
    const rest = segments.slice(1).filter((s) => s.length > 0);
    const encodedRest = rest.map((seg) => encodeURIComponent(seg)).join('/');
    const href = `file:///${drive}/${encodedRest}`;
    const label = rest[rest.length - 1] || `${drive}\\`;
    return { href, label, displayPath: cleaned };
  }

  if (/^\\\\[^\\/\s]+\\[^\\/\s]+/.test(cleaned)) {
    const trimmedUnc = cleaned.replace(/^\\+/, '').replace(/\\+$/, '');
    const segments = trimmedUnc.split(/\\+/).filter(Boolean);
    if (segments.length < 2) return null;
    const host = segments[0];
    const rest = segments.slice(1);
    const encodedRest = rest.map((seg) => encodeURIComponent(seg)).join('/');
    const href = `file://${host}/${encodedRest}`;
    const label = rest[rest.length - 1] || cleaned;
    return { href, label, displayPath: cleaned };
  }

  return null;
}

export function isDangerousLocalExecutable(hrefOrPath: string): boolean {
  let decoded = hrefOrPath.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // ignore invalid percent sequences
  }
  decoded = decoded.split(/[?#]/)[0].replace(/[\\/]+$/, '');
  const dotIdx = decoded.lastIndexOf('.');
  if (dotIdx < 0) return false;
  const ext = decoded.slice(dotIdx + 1).toLowerCase();
  return DANGEROUS_LOCAL_EXEC_EXTS.has(ext);
}

export function makeExternalLink(url: string, text: string): string | null {
  const local = normalizeLocalPathToFileUrl(url);
  if (local) {
    const trimmedText = text.trim();
    const label = trimmedText && trimmedText !== url.trim() ? trimmedText : local.label;
    return `<a class="external-link is-local-file-link" href="${escapeHtml(local.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
  }
  const address = url.trim();
  if (!address || /[\s\u0000-\u001f\u007f]/.test(address)) return null;
  const href = /^[a-z][a-z0-9+.-]*:/i.test(address) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(address) ? address : `https://${address}`;
  try {
    const parsed = new URL(href);
    if (!['https:', 'http:', 'mailto:', 'file:'].includes(parsed.protocol) && !isAllowedCustomAppUrl(href)) {
      return null;
    }
  } catch {
    return null;
  }
  return `<a class="external-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(
    text || url,
  )}</a>`;
}

/** Resolve an internal link target from either `data-*` attributes or `href`. */
export function resolveInternalLinkTarget(anchor: HTMLAnchorElement): ParsedInternalLink | null {
  const parsed = parseInternalLinkHref(anchor.getAttribute('href'));
  const pageId = anchor.getAttribute('data-page-id')?.trim() || parsed?.pageId || '';
  if (!pageId) return null;
  const blockId = anchor.getAttribute('data-block-id')?.trim() || parsed?.blockId || undefined;
  const anchorId = anchor.getAttribute('data-anchor-id')?.trim() || parsed?.anchorId || undefined;
  return {
    pageId,
    ...(blockId ? { blockId } : {}),
    ...(anchorId ? { anchorId } : {}),
  };
}

/**
 * Only suppress link click when the user actually has an active non-empty text
 * selection covering/touching this anchor (e.g. just finished dragging across it).
 */
export function isLinkClickSuppressedBySelection(anchor: HTMLAnchorElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.toString().trim().length === 0) return false;
  try {
    return sel.containsNode(anchor, true) || anchor.contains(sel.anchorNode);
  } catch {
    return true;
  }
}

/** Page ids referenced from one blob of HTML. */
export function extractPageIds(html: string): string[] {
  if (!html || !html.includes('data-page-id')) return [];
  const ids: string[] = [];
  INTERNAL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INTERNAL_RE.exec(html))) ids.push(match[2]);
  return ids;
}

export function hasInternalLinks(html: string): boolean {
  return Boolean(html && html.includes('data-page-id'));
}

/** Keep internal link labels in sync when a page is renamed (skip paragraph-specific links). */
export function renameInternalLinks(html: string, pageId: string, title: string): string {
  if (!html || !html.includes('data-page-id')) return html;
  return html.replace(INTERNAL_RE, (full, before: string, id: string, after: string) => {
    if (id !== pageId) return full;
    if (/\bdata-anchor-id=/.test(before) || /\bdata-anchor-id=/.test(after)) return full;
    return `<a${before}data-page-id="${id}"${after}>${escapeHtml(title)}</a>`;
  });
}

export interface LinkRef {
  pageId: string;
  blockId: string;
}

/** Scan every block of a page for outbound internal links. */
export function collectBacklinkSourceIds(blocks: Block[]): Set<string> {
  const set = new Set<string>();
  for (const block of blocks) {
    for (const id of extractPageIds(block.html ?? '')) set.add(id);
    if (block.table) {
      for (const row of block.table.rows) {
        for (const cell of row) {
          for (const id of extractPageIds(cell)) set.add(id);
        }
      }
    }
  }
  return set;
}

/**
 * Walk the contenteditable DOM and restore/mark internal links (including
 * paragraph links whose data-* attributes may have been stripped) and external links.
 */
export function refreshLinkStyles(
  root: HTMLElement,
  existingPageIds: Set<string>,
): void {
  root.querySelectorAll<HTMLAnchorElement>('a').forEach((anchor) => {
    const internal = resolveInternalLinkTarget(anchor);
    if (internal) {
      const exists = existingPageIds.has(internal.pageId);
      anchor.dataset.pageId = internal.pageId;
      if (internal.blockId) anchor.dataset.blockId = internal.blockId;
      if (internal.anchorId) anchor.dataset.anchorId = internal.anchorId;
      anchor.classList.remove('external-link');
      anchor.classList.toggle('internal-link', true);
      anchor.classList.toggle('link-missing', !exists);
      anchor.setAttribute('href', buildInternalLinkHref(internal.pageId, internal.blockId, internal.anchorId));
      anchor.setAttribute(
        'title',
        exists
          ? `点击跳转：${(anchor.textContent ?? '').trim() || (internal.anchorId ? '段落' : '页面')}`
          : '链接目标页面已被删除',
      );
      return;
    }
    const href = externalHref(anchor);
    if (href) {
      anchor.classList.remove('internal-link', 'link-missing');
      anchor.classList.add('external-link');
      const isLocal = /^file:/i.test(href);
      anchor.classList.toggle('is-local-file-link', isLocal);
      let displayHref = href;
      if (isLocal) {
        try {
          displayHref = decodeURIComponent(href.replace(/^file:\/\/\//i, ''));
        } catch {
          displayHref = href;
        }
      }
      anchor.setAttribute('title', `${isLocal ? '本地路径：' : ''}${displayHref}（点击打开，右键编辑）`);
    }
  });
}

export function externalHref(anchor: HTMLAnchorElement): string | null {
  if (resolveInternalLinkTarget(anchor)) return null;
  const href = safeLinkHref(anchor.getAttribute('href'));
  if (!href || href.startsWith('#')) return null;
  return href;
}

/** Briefly highlight a jumped-to block or paragraph anchor so the target stands out. */
export function flashJumpTarget(target: Element | null): void {
  if (!(target instanceof HTMLElement)) return;
  const flashEl = target.matches('[data-paragraph-anchor]')
    ? (target.closest<HTMLElement>('p, li, h1, h2, h3, h4, h5, h6, blockquote, div') ?? target)
    : target;
  flashEl.classList.remove('is-flash');
  void flashEl.offsetWidth;
  flashEl.classList.add('is-flash');
  window.setTimeout(() => {
    flashEl.classList.remove('is-flash');
  }, 1850);
}

let activeJumpTimer: number | null = null;

/**
 * Scroll to and flash an internal block or paragraph anchor after page switch.
 * Retries briefly while the destination page mounts and hydrates, and falls back
 * to the containing block if the paragraph anchor span was edited away.
 */
export function scrollToInternalAnchor(anchorId?: string | null, blockId?: string | null): void {
  if (!anchorId && !blockId) return;
  if (activeJumpTimer !== null) {
    window.clearTimeout(activeJumpTimer);
    activeJumpTimer = null;
  }
  const cleanAnchor = anchorId?.trim() || '';
  const cleanBlock = blockId?.trim() || '';
  const maxAttempts = 18;
  let attempt = 0;

  const focusTarget = (target: Element) => {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    flashJumpTarget(target);
    if (target instanceof HTMLElement && !target.matches('[data-paragraph-anchor]')) {
      target.focus({ preventScroll: true });
    }
  };

  const step = () => {
    attempt += 1;
    const anchorEl = cleanAnchor ? document.getElementById(cleanAnchor) : null;
    if (anchorEl) {
      activeJumpTimer = null;
      focusTarget(anchorEl);
      return;
    }
    const blockEl = cleanBlock
      ? document.querySelector(`[data-block-id="${CSS.escape(cleanBlock)}"]`)
      : null;
    if (!cleanAnchor && blockEl) {
      activeJumpTimer = null;
      focusTarget(blockEl);
      return;
    }
    if (attempt < maxAttempts) {
      activeJumpTimer = window.setTimeout(step, 60);
      return;
    }
    activeJumpTimer = null;
    if (blockEl) focusTarget(blockEl);
  };

  activeJumpTimer = window.setTimeout(step, 40);
}
