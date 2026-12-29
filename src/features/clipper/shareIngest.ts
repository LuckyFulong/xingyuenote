import type { NativeSharePayload, NativeSharedImage } from '../../platform.ts';

export interface ParsedShareNote {
  title: string;
  sourceUrl: string | null;
  bodyHtml: string;
  tags: string[];
  images: NativeSharedImage[];
}

const HTTP_URL_RE = /https?:\/\/[^\s<>"'`\u3000\uff0c\u3002\uff1b\uff1a\uff01\uff1f）)】》」』]+/i;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeSafeUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function stripTrailingUrlPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?)}\]]+$/, '');
}

/**
 * Parses an Android ACTION_SEND / ACTION_SEND_MULTIPLE payload into a clean, XSS-safe
 * note title, optional source URL, structured HTML body, and image attachments.
 */
export function parseNativeSharePayload(payload: NativeSharePayload): ParsedShareNote | null {
  const rawSubject = (payload.subject ?? '').replace(/\s+/g, ' ').trim();
  const rawText = (payload.text ?? '').replace(/\r\n?/g, '\n').trim();
  const images = Array.isArray(payload.images)
    ? payload.images.filter((img) => Boolean(img && typeof img.base64 === 'string' && img.base64.length > 0))
    : [];

  if (!rawText && !rawSubject && images.length === 0) return null;

  let sourceUrl: string | null = null;
  const urlMatch = rawText.match(HTTP_URL_RE);
  if (urlMatch) {
    sourceUrl = sanitizeSafeUrl(stripTrailingUrlPunctuation(urlMatch[0]));
  }

  // Extract body text without duplicating the bare URL line
  const cleanedLines = rawText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (sourceUrl && stripTrailingUrlPunctuation(line) === sourceUrl) return false;
      return true;
    });

  let derivedTitle = rawSubject;
  if (!derivedTitle && cleanedLines.length > 0) {
    const firstWithoutUrl = sourceUrl
      ? cleanedLines[0].replace(urlMatch?.[0] ?? '', '').trim()
      : cleanedLines[0];
    if (firstWithoutUrl) {
      derivedTitle = firstWithoutUrl.slice(0, 60);
    }
  }
  if (!derivedTitle && sourceUrl) {
    try {
      const u = new URL(sourceUrl);
      derivedTitle = `网页收藏 · ${u.hostname.replace(/^www\./i, '')}`;
    } catch {
      derivedTitle = '来自系统分享';
    }
  }
  if (!derivedTitle) {
    derivedTitle = images.length > 0 ? `分享图片 (${images.length} 张)` : '来自系统分享';
  }

  const parts: string[] = [];
  if (sourceUrl) {
    const safeHref = escapeHtml(sourceUrl);
    parts.push(
      `<p class="paste-source-line">来源：<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeHref}</a></p>`,
    );
  }

  for (const line of cleanedLines) {
    const textWithoutUrl = sourceUrl ? line.replace(urlMatch?.[0] ?? '', '').trim() : line;
    if (!textWithoutUrl) continue;
    // Avoid duplicating the title if it's the only short line and we already have a source URL
    if (sourceUrl && cleanedLines.length === 1 && textWithoutUrl === derivedTitle) continue;
    parts.push(`<p>${escapeHtml(textWithoutUrl)}</p>`);
  }

  if (parts.length === 0 && images.length > 0) {
    parts.push('<p>来自安卓系统分享的图片内容：</p>');
  }

  const tags = sourceUrl ? ['网页收藏', '系统分享'] : ['系统分享'];

  return {
    title: derivedTitle,
    sourceUrl,
    bodyHtml: parts.join('') || '<p></p>',
    tags,
    images,
  };
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'image/jpeg' });
}

export interface ShareIngestStoreLike {
  sections: Array<{ id: string; lockHash?: string }>;
  currentSectionId: string | null;
  unlockedIds: string[];
  selectSection: (sectionId: string) => void;
  createPage: (sectionId?: string, title?: string) => string;
  updatePageTags?: (ids: string[], tags: string[], mode?: 'add' | 'remove' | 'set') => number;
  addTextBlock: (
    pageId: string,
    x: number,
    y: number,
    html?: string,
    options?: { focus?: boolean; precisePosition?: boolean; history?: boolean; width?: number },
  ) => string;
  addImageBlock?: (pageId: string, x: number, y: number, blob: Blob, name: string) => Promise<string>;
  createImageAsset?: (blob: Blob, name?: string) => Promise<{ id: string }>;
  requestMobileOpenPage?: (pageId: string, blockId?: string | null) => void;
  notify: (msg: string) => void;
}

/**
 * Ingests an Android native share payload into the user's notebook cleanly,
 * avoiding locked sections (fail-closed) and opening the newly created note.
 */
export async function ingestNativeSharePayload(
  payload: NativeSharePayload,
  store: ShareIngestStoreLike,
): Promise<{ pageId: string; title: string } | null> {
  const parsed = parseNativeSharePayload(payload);
  if (!parsed) return null;

  // Pick current section if unlocked; otherwise fall back to the first unlocked section
  const isUnlocked = (s: { id: string; lockHash?: string }) =>
    !s.lockHash || store.unlockedIds.includes(s.id);
  const current = store.sections.find((s) => s.id === store.currentSectionId);
  const targetSection = (current && isUnlocked(current))
    ? current
    : store.sections.find(isUnlocked);

  if (!targetSection) {
    store.notify('当前所有分区均已加密锁定，请先解锁后再接收系统分享');
    return null;
  }

  if (store.currentSectionId !== targetSection.id) {
    store.selectSection(targetSection.id);
  }

  const pageId = store.createPage(targetSection.id, parsed.title);
  if (!pageId) {
    store.notify('创建分享笔记失败，请稍后重试');
    return null;
  }

  store.updatePageTags?.([pageId], parsed.tags, 'add');

  if (parsed.images.length > 0 && typeof store.createImageAsset === 'function') {
    const inlineParts: string[] = [];
    for (const img of parsed.images) {
      try {
        const blob = base64ToBlob(img.base64, img.mimeType);
        const asset = await store.createImageAsset(blob, img.name || 'shared-image.jpg');
        if (asset?.id) {
          inlineParts.push(`<p><img data-asset-id="${escapeHtml(asset.id)}" alt="${escapeHtml(img.name || '分享图片')}" /></p>`);
        }
      } catch {
        /* ignore individual corrupt image and keep the rest of the shared note */
      }
    }
    store.addTextBlock(pageId, 36, 24, `${parsed.bodyHtml}${inlineParts.join('')}`, { width: 680 });
  } else {
    store.addTextBlock(pageId, 36, 24, parsed.bodyHtml, { width: 680 });
    if (parsed.images.length > 0 && typeof store.addImageBlock === 'function') {
      let nextY = 180;
      for (const img of parsed.images) {
        try {
          const blob = base64ToBlob(img.base64, img.mimeType);
          await store.addImageBlock(pageId, 36, nextY, blob, img.name || 'shared-image.jpg');
          nextY += 320;
        } catch {
          /* ignore individual corrupt image and keep the rest of the shared note */
        }
      }
    }
  }

  store.requestMobileOpenPage?.(pageId, null);
  store.notify(`已收录到星月笔记：${parsed.title}`);
  return { pageId, title: parsed.title };
}
