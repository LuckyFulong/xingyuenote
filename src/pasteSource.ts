/** Extract and render the OneNote-style "来自 <url>" source line on web paste. */

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Normalize a raw clipboard header value into a safe http(s) URL. */
export function normalizePastedSourceUrl(
  raw: string | null | undefined,
  ignoreOrigin?: string | null,
): string | null {
  if (!raw) return null;
  let value = raw.trim();
  value = value.replace(/^<!--\s*/, '').replace(/\s*-->$/, '').trim();
  if (/^<.*>$/.test(value)) value = value.slice(1, -1).trim();
  value = value.replace(/^["']|["']$/g, '').trim();
  if (!value) return null;

  if (!/^https?:\/\//i.test(value)) {
    if (/^https?%3a/i.test(value)) {
      try { value = decodeURIComponent(value); } catch { /* keep original */ }
    }
  }
  if (!/^https?:\/\//i.test(value)) return null;
  if (/[\s\u0000-\u001f]/.test(value)) value = value.split(/[\s\u0000-\u001f]/, 1)[0];

  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (ignoreOrigin) {
      try {
        if (new URL(ignoreOrigin).origin === parsed.origin) return null;
      } catch { /* ignore malformed origin */ }
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Browsers on Windows put a `SourceURL:` header in CF_HTML clipboard data.
 * Read it before the HTML fragment is sanitized.
 */
export function extractSourceUrlFromHtml(
  html: string,
  ignoreOrigin?: string | null,
): string | null {
  if (!html) return null;
  const match = /(?:^|[\r\n])\s*(?:<!--\s*)?SourceURL\s*:\s*([^\r\n]+)/i.exec(html);
  if (!match) return null;
  return normalizePastedSourceUrl(match[1], ignoreOrigin);
}

/** Remove the Windows CF_HTML header/fragment markers before parsing content. */
export function stripClipboardHtmlHeader(html: string): string {
  if (!html) return html;
  let content = html;
  if (/^\s*Version\s*:\s*\d/i.test(content) && /(?:^|[\r\n])\s*StartHTML\s*:/i.test(content)) {
    const fragment = /<!--\s*StartFragment\s*-->/i.exec(content);
    const htmlStart = content.search(/<html\b/i);
    const start = fragment ? fragment.index + fragment[0].length : htmlStart;
    if (start >= 0) {
      const end = /<!--\s*EndFragment\s*-->/i.exec(content.slice(start));
      content = end ? content.slice(start, start + end.index) : content.slice(start);
    }
  }
  return content
    .replace(/<!--\s*StartFragment\s*-->/gi, '')
    .replace(/<!--\s*EndFragment\s*-->/gi, '');
}

export function buildPasteSourceHtml(rawUrl: string): string {
  const url = normalizePastedSourceUrl(rawUrl);
  if (!url) return '';
  const href = escapeAttribute(url);
  const label = escapeText(url);
  return `<p class="paste-source">来自 &lt;<a class="external-link" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>&gt;</p>`;
}

export function appendPasteSource(html: string, sourceUrl: string | null | undefined): string {
  const sourceHtml = sourceUrl ? buildPasteSourceHtml(sourceUrl) : '';
  if (!sourceHtml) return html;
  return `${html}${sourceHtml}`;
}
