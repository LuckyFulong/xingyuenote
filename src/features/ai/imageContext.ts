import { escapeHtml } from '../../editor.ts';
import type { Block, BlockConnector, Page } from '../../types.ts';

/** Max images sent as vision pixels in a single multimodal AI call. */
export const AI_VISION_MAX_IMAGES = 8;

/** Max images auto-processed by local offline OCR when vision call falls back. */
export const AI_FALLBACK_OCR_MAX_IMAGES = 8;

export type AiImageSourceKind = 'inline' | 'image-block' | 'table-cell';

export interface AiImageAnchor {
  /** 1-based sequential anchor index (`{{IMG:1}}`, `{{IMG:2}}`, ...). */
  index: number;
  /** Canonical placeholder token, e.g. `{{IMG:1}}`. */
  token: string;
  /** Asset ID in local vault (or `external:<index>` for remote URL images without assetId). */
  assetId: string;
  /** Whether `assetId` points to a real local vault asset that can be loaded via `db.getAsset`. */
  isVaultAsset: boolean;
  sourceKind: AiImageSourceKind;
  blockId: string;
  pageId: string;
  caption: string;
  ocrText: string;
  /** Complete native `<img ...>` HTML preserved for exact write-back restoration. */
  inlineImgHtml: string;
  /** Natural/rendered width hint for standalone image blocks. */
  width?: number;
  /**
   * True when this image can be cleanly merged inline during whole-page replace
   * (false for cropped / position-locked / connector-linked standalone ImageBlocks).
   */
  canInlineMerge: boolean;
}

export interface AiImageRegistry {
  anchors: AiImageAnchor[];
  byIndex: Map<number, AiImageAnchor>;
  /** Asset IDs already registered from the same block+position aren't duplicated. */
  protectedStandaloneBlockIds: Set<string>;
}

export interface AiVisionImageInput {
  index: number;
  assetId: string;
  dataUrl: string;
  caption?: string;
}

export function createAiImageRegistry(): AiImageRegistry {
  return {
    anchors: [],
    byIndex: new Map(),
    protectedStandaloneBlockIds: new Set(),
  };
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function readAttr(attrs: string, name: string): string {
  const re = new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs);
  const val = m ? (m[1] ?? m[2] ?? '') : '';
  return decodeHtmlEntities(val).trim();
}

function escapeAttr(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, ' ');
}

function buildStandaloneBlockInlineImgHtml(block: Block): string {
  const img = block.image;
  if (!img) return '';
  const width = Math.min(560, Math.max(120, Math.round(img.width || img.naturalWidth || 420)));
  const attrs: string[] = [
    `data-asset-id="${escapeAttr(img.assetId)}"`,
    `width="${width}"`,
    `style="width:${width}px;height:auto"`,
    `alt="${escapeAttr(img.caption || '')}"`,
  ];
  if (img.caption?.trim()) {
    attrs.push(`data-caption="${escapeAttr(img.caption.trim())}"`);
    attrs.push(`title="${escapeAttr(img.caption.trim())}"`);
  }
  if (img.ocrText?.trim()) {
    attrs.push(`data-ocr-text="${escapeAttr(img.ocrText.trim())}"`);
  }
  return `<img ${attrs.join(' ')}>`;
}

/**
 * Returns true if a TableBlock is actually a 1x1 framing box (very common in OneNote imports,
 * wrapping a paragraph + image inside a single bordered cell) with no attachments or lock.
 */
export function isSingleCellMediaTable(block: Block): boolean {
  if (block.type !== 'table' || !block.table || block.positionLocked) return false;
  const rows = block.table.rows;
  if (rows.length !== 1 || !rows[0] || rows[0].length !== 1) return false;
  if (block.table.spans && Object.keys(block.table.spans).length > 0) return false;
  const cell = rows[0][0] ?? '';
  if (/class="[^"]*\binline-attachment\b/i.test(cell)) return false;
  return true;
}

/**
 * Returns true if a TextBlock's HTML contains an actual multi-cell table (2+ cells)
 * rather than a 1x1 decorative border box.
 */
export function htmlHasRealDataTable(html: string): boolean {
  if (!html || !/<table\b/i.test(html)) return false;
  const cellMatches = html.match(/<(?:td|th)\b/gi);
  return (cellMatches?.length ?? 0) > 1;
}

/**
 * Returns true if a block has non-image protected content (multi-cell table, attachment,
 * ink, positionLocked, or a cropped/connector-linked standalone image) that must be kept
 * as its own block on the canvas during whole-page AI replace.
 */
export function blockNeedsStandaloneProtection(
  block: Block,
  connectedBlockIds?: ReadonlySet<string>,
): boolean {
  if (block.positionLocked) return true;
  if (block.type === 'ink' || block.type === 'attachment') return true;
  if (block.type === 'image') {
    if (!block.image) return true;
    if (block.image.crop) return true;
    if (connectedBlockIds?.has(block.id)) return true;
    return false;
  }
  if (block.type === 'table') {
    return !isSingleCellMediaTable(block);
  }
  // Text block: inline attachments or real multi-cell tables are protected;
  // text + inline images (and 1x1 decorative boxes) can be cleanly replaced once images are anchored!
  const html = block.html ?? '';
  if (/class="[^"]*\binline-attachment\b/i.test(html)) return true;
  if (htmlHasRealDataTable(html)) return true;
  return false;
}

export function collectConnectedBlockIds(connectors?: readonly BlockConnector[]): Set<string> {
  const out = new Set<string>();
  if (!connectors) return out;
  for (const c of connectors) {
    if (c.fromBlockId) out.add(c.fromBlockId);
    if (c.toBlockId) out.add(c.toBlockId);
  }
  return out;
}

function formatAnchorLine(anchor: AiImageAnchor, ocrCharLimit: number): string {
  const parts: string[] = [];
  if (anchor.caption) {
    parts.push(`图注：${anchor.caption.slice(0, 120)}`);
  }
  if (anchor.ocrText && ocrCharLimit > 0) {
    const compactOcr = anchor.ocrText.replace(/\s+/g, ' ').trim();
    if (compactOcr) {
      const clipped = compactOcr.length > ocrCharLimit
        ? `${compactOcr.slice(0, ocrCharLimit)}…`
        : compactOcr;
      parts.push(`图内OCR：${clipped}`);
    }
  }
  if (parts.length === 0) {
    return anchor.token;
  }
  return `${anchor.token} 【图片参考｜${parts.join('｜')}】`;
}

function registerAnchor(
  registry: AiImageRegistry,
  params: Omit<AiImageAnchor, 'index' | 'token'>,
): AiImageAnchor {
  const index = registry.anchors.length + 1;
  const anchor: AiImageAnchor = {
    index,
    token: `{{IMG:${index}}}`,
    ...params,
  };
  registry.anchors.push(anchor);
  registry.byIndex.set(index, anchor);
  return anchor;
}

const IMG_TAG_RE = /<img\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;

/**
 * Converts a rich-text HTML fragment into structured plain text while keeping every `<img>`
 * in its exact paragraph position as `{{IMG:k}}` (plus optional caption/OCR metadata).
 */
export function htmlToStructuredTextWithImages(
  html: string,
  meta: {
    blockId: string;
    pageId: string;
    sourceKind: 'inline' | 'table-cell';
    canInlineMerge: boolean;
    ocrCharLimit: number;
  },
  registry: AiImageRegistry,
): string {
  if (!html) return '';

  // Replace every <img ...> tag in order with a unique placeholder token before stripping HTML tags
  const imgSlots: Array<{ slot: string; line: string }> = [];
  IMG_TAG_RE.lastIndex = 0;
  const withSlots = html.replace(IMG_TAG_RE, (fullTag, attrs: string) => {
    const rawAssetId = readAttr(attrs, 'data-asset-id');
    const caption = readAttr(attrs, 'data-caption') || readAttr(attrs, 'title') || readAttr(attrs, 'alt');
    const ocrText = readAttr(attrs, 'data-ocr-text');
    const widthStr = readAttr(attrs, 'width');
    const widthNum = widthStr ? Number(widthStr) : undefined;
    const nextIdx = registry.anchors.length + 1;
    const anchor = registerAnchor(registry, {
      assetId: rawAssetId || `external:${nextIdx}`,
      isVaultAsset: Boolean(rawAssetId),
      sourceKind: meta.sourceKind,
      blockId: meta.blockId,
      pageId: meta.pageId,
      caption,
      ocrText,
      inlineImgHtml: fullTag,
      ...(widthNum && Number.isFinite(widthNum) ? { width: widthNum } : {}),
      canInlineMerge: meta.canInlineMerge,
    });
    const slot = `MYNOTEIMGSLOT${imgSlots.length}END`;
    imgSlots.push({ slot, line: formatAnchorLine(anchor, meta.ocrCharLimit) });
    return `\n${slot}\n`;
  });

  // Preserve readable paragraph & list line breaks while stripping remaining HTML
  let text = withSlots
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<span\b[^>]*class="[^"]*\btodo\b[^"]*"[^>]*data-checked="true"[^>]*><\/span>/gi, '- [x] ')
    .replace(/<span\b[^>]*class="[^"]*\btodo\b[^"]*"[^>]*data-checked="false"[^>]*><\/span>/gi, '- [ ] ')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text);

  for (const item of imgSlots) {
    text = text.split(item.slot).join(item.line);
  }

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Counts how many images exist in a list of blocks (fast sync scan for UI notices & OCR budget).
 */
export function countImagesInBlocks(blocks: readonly Block[]): {
  totalImages: number;
  withOcrCount: number;
  withCaptionCount: number;
} {
  let totalImages = 0;
  let withOcrCount = 0;
  let withCaptionCount = 0;
  for (const blk of blocks) {
    if (blk.type === 'image' && blk.image) {
      totalImages += 1;
      if (blk.image.ocrText?.trim()) withOcrCount += 1;
      if (blk.image.caption?.trim()) withCaptionCount += 1;
      continue;
    }
    const scanHtml = (html: string) => {
      if (!html || !/<img\b/i.test(html)) return;
      IMG_TAG_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = IMG_TAG_RE.exec(html))) {
        totalImages += 1;
        const attrs = m[1];
        if (readAttr(attrs, 'data-ocr-text')) withOcrCount += 1;
        if (readAttr(attrs, 'data-caption') || readAttr(attrs, 'alt')) withCaptionCount += 1;
      }
    };
    if (blk.type === 'text' && blk.html) {
      scanHtml(blk.html);
    } else if (blk.type === 'table' && blk.table) {
      for (const row of blk.table.rows) {
        for (const cell of row) scanHtml(cell);
      }
    }
  }
  return { totalImages, withOcrCount, withCaptionCount };
}

/**
 * Extracts structured page context with in-place `{{IMG:k}}` anchors for both inline images
 * and standalone image blocks, preserving reading order and isolating OCR metadata from prose.
 */
export function buildPageContextWithImages(params: {
  page: Page;
  blocks: readonly Block[];
  selectedBlockIds?: readonly string[];
  registry: AiImageRegistry;
  maxChars?: number;
  totalImageHint?: number;
}): { text: string; blockIds: string[]; truncated: boolean } {
  const maxChars = params.maxChars ?? 16000;
  const connectedIds = collectConnectedBlockIds(params.page.connectors);
  const selectedSet = new Set(params.selectedBlockIds ?? []);
  const pageBlocks = params.blocks
    .filter((b) => b.pageId === params.page.id)
    .sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const scopedBlocks = selectedSet.size > 0
    ? pageBlocks.filter((b) => selectedSet.has(b.id))
    : pageBlocks;

  const imgStats = countImagesInBlocks(scopedBlocks);
  const effectiveImgCount = Math.max(imgStats.totalImages, params.totalImageHint ?? 0);
  // Adaptive per-image OCR snippet limit so 30+ images never blow the text context budget
  const ocrCharLimit = effectiveImgCount <= 8 ? 320 : effectiveImgCount <= 20 ? 180 : 100;

  const parts: string[] = [];
  const blockIds: string[] = [];
  let length = 0;
  let truncated = false;

  for (const block of scopedBlocks) {
    let chunk = '';
    if (block.type === 'text') {
      chunk = htmlToStructuredTextWithImages(
        block.html ?? '',
        {
          blockId: block.id,
          pageId: params.page.id,
          sourceKind: 'inline',
          canInlineMerge: !block.positionLocked,
          ocrCharLimit,
        },
        params.registry,
      );
    } else if (block.type === 'image' && block.image) {
      const canMerge = !blockNeedsStandaloneProtection(block, connectedIds);
      if (canMerge) {
        const anchor = registerAnchor(params.registry, {
          assetId: block.image.assetId,
          isVaultAsset: Boolean(block.image.assetId),
          sourceKind: 'image-block',
          blockId: block.id,
          pageId: params.page.id,
          caption: (block.image.caption ?? '').trim(),
          ocrText: (block.image.ocrText ?? '').trim(),
          inlineImgHtml: buildStandaloneBlockInlineImgHtml(block),
          width: block.image.width,
          canInlineMerge: true,
        });
        chunk = formatAnchorLine(anchor, ocrCharLimit);
      } else {
        // Cropped / locked / connector-linked standalone image: keep untouched on canvas,
        // expose read-only reference note so AI understands context without duplicating it.
        params.registry.protectedStandaloneBlockIds.add(block.id);
        const refBits: string[] = [];
        if (block.image.caption?.trim()) refBits.push(`图注：${block.image.caption.trim()}`);
        if (block.image.ocrText?.trim()) {
          refBits.push(`图内OCR：${block.image.ocrText.replace(/\s+/g, ' ').trim().slice(0, ocrCharLimit)}`);
        }
        chunk = refBits.length > 0
          ? `（画布独立受保护图片，整理时保留在画布原位无需插入占位符｜${refBits.join('｜')}）`
          : '';
      }
    } else if (block.type === 'table' && block.table) {
      if (isSingleCellMediaTable(block)) {
        chunk = htmlToStructuredTextWithImages(
          block.table.rows[0][0] ?? '',
          {
            blockId: block.id,
            pageId: params.page.id,
            sourceKind: 'table-cell',
            canInlineMerge: true,
            ocrCharLimit,
          },
          params.registry,
        );
      } else {
        const rowLines = block.table.rows.map((row) =>
          `| ${row.map((cell) =>
            htmlToStructuredTextWithImages(
              cell,
              {
                blockId: block.id,
                pageId: params.page.id,
                sourceKind: 'table-cell',
                canInlineMerge: false,
                ocrCharLimit,
              },
              params.registry,
            ).replace(/\n+/g, ' '),
          ).join(' | ')} |`,
        );
        chunk = rowLines.join('\n');
      }
    } else if (block.type === 'attachment' && block.attachment) {
      const att = block.attachment;
      const bits = [att.name, att.audio?.note, att.extractedText?.slice(0, 400)].filter(Boolean);
      chunk = bits.length ? `[附件：${bits.join(' - ')}]` : '';
    }

    if (!chunk) continue;
    if (length + chunk.length > maxChars) {
      const remaining = Math.max(0, maxChars - length);
      if (remaining > 40) {
        parts.push(`${chunk.slice(0, remaining)}…`);
      }
      blockIds.push(block.id);
      truncated = true;
      break;
    }
    parts.push(chunk);
    blockIds.push(block.id);
    length += chunk.length + 2;
  }

  return {
    text: parts.join('\n\n'),
    blockIds,
    truncated,
  };
}

/**
 * Generates strict prompt instructions so the LLM preserves `{{IMG:k}}` tokens in place
 * without copying OCR annotations into duplicate prose paragraphs.
 */
export function buildImagePromptGuidelines(imageCount: number, hasVisionImages: boolean): string {
  if (imageCount <= 0) return '';
  return [
    '【图片占位符与图内 OCR 严格规则】',
    '1. 资料中的 `{{IMG:1}}`、`{{IMG:2}}` 等标记代表真实原图所在位置。整理或重组正文时，请将每个 `{{IMG:k}}` 单独占一行原样保留在它所对应段落的正下方，严禁修改编号、删除占位符或把它们写成 Markdown 图片语法（不要写 `![]({{IMG:1}})`，直接写 `{{IMG:1}}`）。',
    '2. 紧跟在 `{{IMG:k}}` 后面的 `【图片参考｜...】` 仅供你理解图片主题与数据，它不是正文段落：',
    '   - 输出结果中绝对不要照抄 `【图片参考｜...】` 这段括号标注；',
    '   - 除非用户明确要求把图内文字/表格转写成正文或提取待办，否则不要把图内 OCR 原文机械复述成重复的大段文字，保留 `{{IMG:k}}` 原图即可。',
    ...(hasVisionImages
      ? ['3. 本次请求同时附带了部分图片的视觉画面（按编号对应 `{{IMG:k}}`），你可以结合画面中的图表、曲线、公式或结构信息来精准归纳文字并安排图片位置。']
      : []),
  ].join('\n');
}

/**
 * Removes accidental `【图片参考｜...】` echoes and unwraps `![...]({{IMG:k}})` back to `{{IMG:k}}`.
 */
export function stripAiImageMetaNoise(markdown: string): string {
  if (!markdown) return '';
  return markdown
    // Unwrap accidental markdown image wrapper around placeholder
    .replace(/!\[[^\]]*\]\(\s*\{\{\s*IMG\s*:\s*(\d+)\s*\}\}\s*\)/gi, '{{IMG:$1}}')
    // Strip echoed metadata brackets
    .replace(/[ \t]*【图片(?:参考|信息)｜[^】\n]*】/g, '')
    .replace(/<!--\s*图片(?:参考|信息)[\s\S]*?-->/g, '')
    // Normalize placeholder spacing & casing
    .replace(/\{\{\s*IMG\s*:\s*(\d+)\s*\}\}/gi, '{{IMG:$1}}');
}

export interface ResolvedImageHtmlResult {
  html: string;
  usedImageIndices: number[];
  missingAnchors: AiImageAnchor[];
}

/**
 * Replaces `{{IMG:k}}` tokens inside already-converted note HTML with the original native `<img ...>` tags.
 * Guarantees each anchor is inserted at most once and reports any anchors the AI forgot to place.
 */
export function resolveImageTokensInHtml(
  html: string,
  registry?: AiImageRegistry | null,
  options?: {
    /** Restrict missing-anchor check to anchors belonging to these block IDs (e.g. replaced blocks). */
    expectedBlockIds?: ReadonlySet<string>;
    /** If true, render lightweight preview cards instead of raw note `<img>` tags. */
    previewMode?: boolean;
    previewUrlMap?: ReadonlyMap<string, string>;
  },
): ResolvedImageHtmlResult {
  if (!registry || registry.anchors.length === 0) {
    return { html, usedImageIndices: [], missingAnchors: [] };
  }

  const usedSet = new Set<number>();
  const usedOrder: number[] = [];

  const renderAnchor = (anchor: AiImageAnchor): string => {
    if (options?.previewMode) {
      const previewUrl = options.previewUrlMap?.get(anchor.assetId) ?? '';
      const cap = anchor.caption ? `<span class="ai-img-preview-cap">${escapeHtml(anchor.caption)}</span>` : '';
      const imgEl = previewUrl
        ? `<img class="ai-img-preview-thumb" src="${escapeAttr(previewUrl)}" alt="${escapeAttr(anchor.caption || `图 ${anchor.index}`)}">`
        : `<span class="ai-img-preview-placeholder">图片 ${anchor.index}（写回时自动还原原图）</span>`;
      return `<div class="ai-img-preview-card" data-img-index="${anchor.index}"><span class="ai-img-preview-badge">图 ${anchor.index}</span>${imgEl}${cap}</div>`;
    }
    return anchor.inlineImgHtml;
  };

  // First replace standalone paragraph `<p>{{IMG:k}}</p>` cleanly so we don't nest block divs in <p>
  let resolved = html.replace(/<p>\s*\{\{IMG:(\d+)\}\}\s*<\/p>/gi, (full, numStr: string) => {
    const idx = Number(numStr);
    const anchor = registry.byIndex.get(idx);
    if (!anchor) return full;
    if (usedSet.has(idx)) return '';
    usedSet.add(idx);
    usedOrder.push(idx);
    if (options?.previewMode) return renderAnchor(anchor);
    return `<p>${renderAnchor(anchor)}</p>`;
  });

  // Then replace any inline occurrences inside paragraphs/list items/table cells
  resolved = resolved.replace(/\{\{IMG:(\d+)\}\}/gi, (full, numStr: string) => {
    const idx = Number(numStr);
    const anchor = registry.byIndex.get(idx);
    if (!anchor) return full;
    if (usedSet.has(idx)) return '';
    usedSet.add(idx);
    usedOrder.push(idx);
    return renderAnchor(anchor);
  });

  const missingAnchors = registry.anchors.filter((a) => {
    if (!a.canInlineMerge) return false;
    if (usedSet.has(a.index)) return false;
    if (options?.expectedBlockIds && !options.expectedBlockIds.has(a.blockId)) return false;
    return true;
  });

  return {
    html: resolved,
    usedImageIndices: usedOrder,
    missingAnchors,
  };
}

/**
 * Builds the fallback footer HTML for any images the AI omitted so 0 images are ever lost.
 */
export function buildMissingImagesFooterHtml(
  missingAnchors: readonly AiImageAnchor[],
  heading = '未归位图片（已自动保留）',
): string {
  if (missingAnchors.length === 0) return '';
  const imgs = missingAnchors
    .map((a) => `<p>${a.inlineImgHtml}</p>`)
    .join('');
  return `<hr><p><strong>${escapeHtml(heading)}</strong></p>${imgs}`;
}

/**
 * Builds a clear, transparent user-facing notice describing current image mode & limits.
 */
export function buildImageModeNotice(params: {
  totalImages: number;
  visionEnabled: boolean;
  maxVision?: number;
}): { tone: 'info' | 'warn'; text: string } | null {
  const maxVision = params.maxVision ?? AI_VISION_MAX_IMAGES;
  if (params.totalImages <= 0) return null;
  if (!params.visionEnabled) {
    return {
      tone: 'info',
      text: `检测到 ${params.totalImages} 张图 · 极速保位（原位还原，零等待、无张数限制）`,
    };
  }
  if (params.totalImages > maxVision) {
    return {
      tone: 'warn',
      text: `共 ${params.totalImages} 张图 · 看图模式单次最多直传前 ${maxVision} 张，其余 ${params.totalImages - maxVision} 张自动按占位符与已有 OCR 原位还原`,
    };
  }
  return {
    tone: 'info',
    text: `已开启看图模式 · 将压缩直传全部 ${params.totalImages} 张图（上限 ${maxVision} 张），若模型不支持将自动降级为本地 OCR`,
  };
}
