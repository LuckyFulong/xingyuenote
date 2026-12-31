import { escapeHtml, sanitizeHtml } from '../../editor.ts';
import { markdownToHtml } from '../../markdownImport.ts';
import { BLOCK_GAP, type Block, type BlockConnector, type Page } from '../../types.ts';
import {
  blockNeedsStandaloneProtection,
  buildMissingImagesFooterHtml,
  collectConnectedBlockIds,
  resolveImageTokensInHtml,
  stripAiImageMetaNoise,
  type AiImageAnchor,
  type AiImageRegistry,
} from './imageContext.ts';

const INLINE_MEDIA_RE = /<(?:img|table)\b|class="[^"]*\binline-attachment\b/i;

export interface AiMarkdownHtmlWithImagesResult {
  html: string;
  usedImageIndices: number[];
  missingAnchors: AiImageAnchor[];
}

/**
 * Converts AI-generated Markdown into XingYueNote native HTML, turning `[[Page Title]]`
 * references into clickable internal links and restoring `{{IMG:k}}` placeholders into
 * native `<img>` tags (or sidebar thumbnail preview cards when `previewMode` is true).
 */
export function aiMarkdownToNoteHtmlWithImages(
  markdown: string,
  pages: readonly Pick<Page, 'id' | 'title'>[] = [],
  registry?: AiImageRegistry | null,
  options?: {
    expectedBlockIds?: ReadonlySet<string>;
    previewMode?: boolean;
    previewUrlMap?: ReadonlyMap<string, string>;
  },
): AiMarkdownHtmlWithImagesResult {
  const cleanedMarkdown = stripAiImageMetaNoise(markdown);
  const byExactTitle = new Map<string, Pick<Page, 'id' | 'title'>>();
  const byLowerTitle = new Map<string, Pick<Page, 'id' | 'title'>>();
  for (const p of pages) {
    const trimmed = p.title.trim();
    if (!trimmed) continue;
    if (!byExactTitle.has(trimmed)) byExactTitle.set(trimmed, p);
    const lower = trimmed.toLowerCase();
    if (!byLowerTitle.has(lower)) byLowerTitle.set(lower, p);
  }

  // Protect code blocks & inline code while replacing [[Page Title]] and {{IMG:k}} with tokens
  const linkTokens: Array<{ token: string; html: string }> = [];
  const imgTokens: Array<{ token: string; raw: string }> = [];
  const codeTokens: Array<{ token: string; raw: string }> = [];

  let work = cleanedMarkdown.replace(/```[\s\S]*?```|`[^`\n]+`/g, (m) => {
    const token = `MYNOTEAIPROTECTCODE${codeTokens.length}END`;
    codeTokens.push({ token, raw: m });
    return token;
  });

  work = work.replace(/\{\{IMG:(\d+)\}\}/g, (_full, num: string) => {
    const token = `MYNOTEAIIMGPLACEHOLDER${imgTokens.length}END`;
    imgTokens.push({ token, raw: `{{IMG:${num}}}` });
    return token;
  });

  work = work.replace(/\[\[([^\]\n]+)\]\]/g, (full, inner: string) => {
    const pipeIdx = inner.indexOf('|');
    const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const rawAlias = (pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : '').trim();
    const hit = byExactTitle.get(rawTarget) ?? byLowerTitle.get(rawTarget.toLowerCase());
    if (!hit) return full;
    const label = rawAlias || hit.title;
    const token = `MYNOTEAIWIKILINK${linkTokens.length}END`;
    linkTokens.push({
      token,
      html: `<a class="internal-link" data-page-id="${escapeHtml(hit.id)}" href="#page/${encodeURIComponent(hit.id)}">${escapeHtml(label)}</a>`,
    });
    return token;
  });

  for (const item of codeTokens) {
    work = work.split(item.token).join(item.raw);
  }

  let html = markdownToHtml(work);
  for (const item of linkTokens) {
    html = html.split(item.token).join(item.html);
  }
  for (const item of imgTokens) {
    html = html.split(item.token).join(item.raw);
  }
  if (typeof DOMParser !== 'undefined') {
    html = sanitizeHtml(html);
  }

  if (!registry || registry.anchors.length === 0) {
    return { html, usedImageIndices: [], missingAnchors: [] };
  }

  const resolved = resolveImageTokensInHtml(html, registry, options);
  const finalHtml = !options?.previewMode && typeof DOMParser !== 'undefined'
    ? sanitizeHtml(resolved.html)
    : resolved.html;

  return {
    html: finalHtml,
    usedImageIndices: resolved.usedImageIndices,
    missingAnchors: resolved.missingAnchors,
  };
}

/**
 * Converts AI-generated Markdown into XingYueNote native HTML, turning `[[Page Title]]`
 * references into clickable internal links when they match a real unlocked page.
 */
export function aiMarkdownToNoteHtml(
  markdown: string,
  pages: readonly Pick<Page, 'id' | 'title'>[] = [],
): string {
  return aiMarkdownToNoteHtmlWithImages(markdown, pages).html;
}

/**
 * Pulls a leading `# Heading` out of AI Markdown when saving as a new page.
 */
export function extractAiDraftTitle(
  markdown: string,
  fallbackTitle: string,
): { title: string; bodyMarkdown: string } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let firstNonEmpty = 0;
  while (firstNonEmpty < lines.length && !lines[firstNonEmpty].trim()) firstNonEmpty += 1;
  const firstLine = lines[firstNonEmpty]?.trim() ?? '';
  const m = /^#\s+(.+)$/.exec(firstLine);
  if (m) {
    const title = m[1].replace(/[*_`~]/g, '').trim().slice(0, 80) || fallbackTitle;
    const rest = lines.slice(firstNonEmpty + 1).join('\n').trimStart();
    return { title, bodyMarkdown: rest || markdown };
  }
  return { title: fallbackTitle, bodyMarkdown: markdown };
}

/**
 * Returns true if a block contains non-plain-text media, tables, ink, or locked position
 * that must NEVER be overwritten during whole-page AI text replacement.
 */
export function blockHasProtectedMedia(block: Block): boolean {
  if (block.positionLocked) return true;
  if (block.type !== 'text') return true;
  return INLINE_MEDIA_RE.test(block.html ?? '');
}

/**
 * Extracts inline `<img>` and `.inline-attachment` nodes from HTML so replacing
 * an explicitly selected text block never loses embedded pictures or files.
 */
export function extractInlineMediaHtml(html: string): string {
  if (!html || !/<img\b|class="[^"]*\binline-attachment\b/i.test(html)) return '';
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const pieces: string[] = [];
    doc.body.querySelectorAll('img, .inline-attachment').forEach((node) => {
      if (node.parentElement?.closest('.inline-attachment')) return;
      pieces.push(node.outerHTML);
    });
    if (pieces.length === 0) return '';
    return sanitizeHtml(pieces.map((p) => `<p>${p}</p>`).join(''));
  }
  // Pure-Node fallback for unit tests without DOMParser
  const imgs = html.match(/<img\b[^>]*>/gi) ?? [];
  const atts = html.match(/<span\b[^>]*class="[^"]*\binline-attachment\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi) ?? [];
  const pieces = [...imgs, ...atts];
  return pieces.length ? pieces.map((p) => `<p>${p}</p>`).join('') : '';
}

function estimateBlockHeightPx(block: Block, measuredHeights?: Record<string, number>): number {
  const m = measuredHeights?.[block.id];
  if (typeof m === 'number' && Number.isFinite(m) && m > 0) return Math.round(m);
  if (typeof block.height === 'number' && Number.isFinite(block.height) && block.height > 0) {
    return Math.round(block.height);
  }
  if (block.type === 'text') {
    const textLen = (block.html ?? '').replace(/<[^>]+>/g, '').length;
    return Math.max(100, Math.min(480, Math.ceil(textLen / 34) * 24 + 48));
  }
  return 160;
}

function estimateHtmlHeightPx(html: string): number {
  const plainLen = html.replace(/<[^>]+>/g, '').length;
  const breakCount = (html.match(/<\/(?:p|li|tr|h[1-6]|pre|blockquote)>/gi) ?? []).length;
  return Math.max(120, Math.min(1200, Math.max(Math.ceil(plainLen / 38), breakCount) * 26 + 56));
}

export interface AppendWritebackPlan {
  mode: 'append';
  x: number;
  y: number;
  width: number;
  html: string;
}

export interface ReplaceWritebackPlan {
  mode: 'replace';
  scope: 'selection' | 'page-text';
  /** If set, update this existing block's HTML & geometry in place; otherwise create a new block. */
  updatePrimaryBlock?: { id: string; html: string; x: number; y: number; width: number };
  createPrimaryBlock?: { x: number; y: number; width: number; html: string };
  deleteBlockIds: string[];
  repositionBlocks: Array<{ id: string; x: number; y: number }>;
  preservedBlockCount: number;
  preservedInlineMedia: boolean;
  /** Count of images restored in place via `{{IMG:k}}` tokens. */
  restoredImageCount: number;
  /** Count of images the AI omitted that were safely appended at the end so 0 images are lost. */
  missingImageCount: number;
}

export interface SafeReplaceOptions {
  imageRegistry?: AiImageRegistry | null;
  usedImageIndices?: readonly number[];
  pageConnectors?: readonly BlockConnector[];
}

function extractInlineAttachmentsOnlyHtml(html: string): string {
  if (!html || !/class="[^"]*\binline-attachment\b/i.test(html)) return '';
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const pieces: string[] = [];
    doc.body.querySelectorAll('.inline-attachment').forEach((node) => {
      if (node.parentElement?.closest('.inline-attachment')) return;
      pieces.push(node.outerHTML);
    });
    if (pieces.length === 0) return '';
    return sanitizeHtml(pieces.map((p) => `<p>${p}</p>`).join(''));
  }
  const atts = html.match(/<span\b[^>]*class="[^"]*\binline-attachment\b[^"]*"[^>]*>[\s\S]*?<\/span>/gi) ?? [];
  return atts.length ? atts.map((p) => `<p>${p}</p>`).join('') : '';
}

/**
 * Pure planner for appending or safely replacing content on a freeform canvas page.
 * Guarantees images, attachments, tables, ink, and position-locked blocks are never lost.
 */
export function planAppendToPage(
  pageBlocks: readonly Block[],
  html: string,
  measuredHeights?: Record<string, number>,
): AppendWritebackPlan {
  let maxBottom = 24;
  let anchorX = 64;
  if (pageBlocks.length > 0) {
    const sorted = pageBlocks.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
    anchorX = Math.max(48, Math.min(120, Math.round(sorted[0].x)));
    for (const blk of pageBlocks) {
      const bottom = blk.y + estimateBlockHeightPx(blk, measuredHeights);
      if (bottom > maxBottom) maxBottom = bottom;
    }
  }
  return {
    mode: 'append',
    x: anchorX,
    y: Math.round(maxBottom + Math.max(BLOCK_GAP, 24)),
    width: 720,
    html,
  };
}

export function planSafeReplaceOnPage(
  pageBlocks: readonly Block[],
  selectedBlockIds: readonly string[],
  organizedHtml: string,
  measuredHeights?: Record<string, number>,
  options?: SafeReplaceOptions,
): ReplaceWritebackPlan {
  const sorted = pageBlocks.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const selectedSet = new Set(selectedBlockIds);
  const selectedTextBlocks = sorted.filter((b) => selectedSet.has(b.id) && b.type === 'text' && !b.positionLocked);
  const registry = options?.imageRegistry ?? null;
  const usedSet = new Set(options?.usedImageIndices ?? []);

  // Case A: User explicitly selected one or more editable text blocks -> replace them in place
  if (selectedTextBlocks.length > 0) {
    const primary = selectedTextBlocks[0];
    const extras = selectedTextBlocks.slice(1);
    const selIds = new Set(selectedTextBlocks.map((b) => b.id));

    let finalHtml = organizedHtml;
    let preservedInlineMedia = false;
    let restoredImageCount = 0;
    let missingImageCount = 0;

    if (registry && registry.anchors.length > 0) {
      const selAnchors = registry.anchors.filter((a) => selIds.has(a.blockId) && a.canInlineMerge);
      const restored = selAnchors.filter((a) => usedSet.has(a.index));
      const missing = selAnchors.filter((a) => !usedSet.has(a.index));
      restoredImageCount = restored.length;
      missingImageCount = missing.length;

      const attParts = selectedTextBlocks
        .map((b) => extractInlineAttachmentsOnlyHtml(b.html))
        .filter(Boolean);
      const missingFooter = buildMissingImagesFooterHtml(missing);
      const attFooter = attParts.length > 0
        ? `<hr><p><strong>原块保留的附件</strong></p>${attParts.join('')}`
        : '';
      if (missingFooter || attFooter) {
        finalHtml = `${organizedHtml}${missingFooter}${attFooter}`;
        preservedInlineMedia = true;
      }
    } else {
      const extractedMediaParts = selectedTextBlocks
        .map((b) => extractInlineMediaHtml(b.html))
        .filter(Boolean);
      preservedInlineMedia = extractedMediaParts.length > 0;
      if (preservedInlineMedia) {
        finalHtml = `${organizedHtml}<hr><p><strong>原块保留的图片与附件</strong></p>${extractedMediaParts.join('')}`;
      }
    }

    return {
      mode: 'replace',
      scope: 'selection',
      updatePrimaryBlock: {
        id: primary.id,
        html: finalHtml,
        x: Math.round(primary.x),
        y: Math.round(primary.y),
        width: Math.max(Math.round(primary.width), 620),
      },
      deleteBlockIds: extras.map((b) => b.id),
      repositionBlocks: [],
      preservedBlockCount: sorted.length - selectedTextBlocks.length,
      preservedInlineMedia,
      restoredImageCount,
      missingImageCount,
    };
  }

  // Case B: Whole-page replace
  // When an imageRegistry is supplied, text+image blocks, 1x1 OneNote framing tables,
  // and plain standalone image blocks (no crop/lock/connectors) are cleanly merged so
  // images return inline under their paragraphs with zero duplicate prose left behind.
  const hasRegistry = Boolean(registry && registry.anchors.length > 0);
  const connectedIds = collectConnectedBlockIds(options?.pageConnectors);
  const isProtected = (blk: Block): boolean =>
    hasRegistry
      ? blockNeedsStandaloneProtection(blk, connectedIds)
      : blockHasProtectedMedia(blk);

  const replaceableBlocks = sorted.filter((b) => !isProtected(b));
  const protectedBlocks = sorted.filter((b) => isProtected(b));
  const replaceableIdSet = new Set(replaceableBlocks.map((b) => b.id));

  let finalHtml = organizedHtml;
  let restoredImageCount = 0;
  let missingImageCount = 0;

  if (hasRegistry && registry) {
    const expectedAnchors = registry.anchors.filter(
      (a) => a.canInlineMerge && replaceableIdSet.has(a.blockId),
    );
    const restored = expectedAnchors.filter((a) => usedSet.has(a.index));
    const missing = expectedAnchors.filter((a) => !usedSet.has(a.index));
    restoredImageCount = restored.length;
    missingImageCount = missing.length;
    if (missing.length > 0) {
      finalHtml = `${organizedHtml}${buildMissingImagesFooterHtml(missing)}`;
    }
  }

  const originX = 64;
  const originY = 48;
  const targetWidth = 760;
  const newBlockHeight = estimateHtmlHeightPx(finalHtml);

  const repositionBlocks: Array<{ id: string; x: number; y: number }> = [];
  let cursorY = originY + newBlockHeight + 28;
  for (const blk of protectedBlocks) {
    if (blk.positionLocked) continue;
    repositionBlocks.push({ id: blk.id, x: originX, y: Math.round(cursorY) });
    cursorY += estimateBlockHeightPx(blk, measuredHeights) + 20;
  }

  const primaryTextBlock = replaceableBlocks.find((b) => b.type === 'text');
  if (primaryTextBlock) {
    const extras = replaceableBlocks.filter((b) => b.id !== primaryTextBlock.id);
    return {
      mode: 'replace',
      scope: 'page-text',
      updatePrimaryBlock: {
        id: primaryTextBlock.id,
        html: finalHtml,
        x: originX,
        y: originY,
        width: targetWidth,
      },
      deleteBlockIds: extras.map((b) => b.id),
      repositionBlocks,
      preservedBlockCount: protectedBlocks.length,
      preservedInlineMedia: missingImageCount > 0,
      restoredImageCount,
      missingImageCount,
    };
  }

  // Page had no reusable text block (e.g. only standalone images/1x1 tables or only protected blocks):
  // create a fresh primary text block and remove any merged non-text blocks.
  return {
    mode: 'replace',
    scope: 'page-text',
    createPrimaryBlock: {
      x: originX,
      y: originY,
      width: targetWidth,
      html: finalHtml,
    },
    deleteBlockIds: replaceableBlocks.map((b) => b.id),
    repositionBlocks,
    preservedBlockCount: protectedBlocks.length,
    preservedInlineMedia: missingImageCount > 0,
    restoredImageCount,
    missingImageCount,
  };
}
