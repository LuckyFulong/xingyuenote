import { resolveAssetBlob } from '../../assets';
import { getAsset } from '../../db';
import { isPageLocked } from '../../security';
import { useStore } from '../../store';
import type { Block, Page, Section } from '../../types';
import { updateImageOcrInBlock } from '../blocks/inlineImageMeta';
import { isPdfPrintoutImage } from '../blocks/pdfPrintout';
import { recognizeImageBlob } from './imageOcr';

export type BatchOcrMode = 'missing' | 'all';

export interface BatchOcrTarget {
  key: string;
  blockId: string;
  pageId: string;
  pageTitle: string;
  assetId: string;
}

export interface BatchOcrScanResult {
  targets: BatchOcrTarget[];
  skippedLockedPages: number;
}

export interface BatchOcrProgress {
  done: number;
  total: number;
  succeeded: number;
  empty: number;
  failed: number;
  currentPageTitle: string;
  cancelled: boolean;
}

const IMG_TAG_RE = /<img\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const ASSET_ID_RE = /\bdata-asset-id="([^"]+)"/i;
const HAS_OCR_TEXT_RE = /\bdata-ocr-text="([^"]*)"/i;
const HAS_OCR_BOXES_RE = /\bdata-ocr-boxes="([^"]+)"/i;

function inlineNeedsOcr(attrs: string, mode: BatchOcrMode): boolean {
  if (mode === 'all') return true;
  const textMatch = HAS_OCR_TEXT_RE.exec(attrs);
  if (!textMatch) return true;
  const hasText = Boolean(textMatch[1].trim());
  const hasBoxes = HAS_OCR_BOXES_RE.test(attrs);
  // Needs backfill if it has recognized text but lacks bounding boxes for in-image highlighting
  return hasText && !hasBoxes;
}

function scanHtmlImages(
  html: string,
  blockId: string,
  pageId: string,
  pageTitle: string,
  mode: BatchOcrMode,
  seen: Set<string>,
  out: BatchOcrTarget[],
): void {
  if (!html || !html.includes('data-asset-id')) return;
  IMG_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMG_TAG_RE.exec(html))) {
    const attrs = m[1];
    const idMatch = ASSET_ID_RE.exec(attrs);
    const assetId = idMatch?.[1];
    if (!assetId) continue;
    if (!inlineNeedsOcr(attrs, mode)) continue;
    const key = `${blockId}:${assetId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, blockId, pageId, pageTitle, assetId });
  }
}

export function collectBatchOcrTargets(params: {
  blocks: Block[];
  pages: Page[];
  sections: Section[];
  unlockedIds: string[];
  notebookId: string; // 'all' or specific notebook id
  sectionId: string; // 'all' or specific section id
  includePdfPrintouts: boolean;
  mode: BatchOcrMode;
}): BatchOcrScanResult {
  const {
    blocks,
    pages,
    sections,
    unlockedIds,
    notebookId,
    sectionId,
    includePdfPrintouts,
    mode,
  } = params;

  const secById = new Map(sections.map((s) => [s.id, s]));
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const lockedPageIds = new Set<string>();
  const allowedPageIds = new Set<string>();

  for (const page of pages) {
    const sec = secById.get(page.sectionId);
    if (!sec) continue;
    if (notebookId !== 'all' && sec.notebookId !== notebookId) continue;
    if (sectionId !== 'all' && page.sectionId !== sectionId) continue;
    if (isPageLocked(page, sec, unlockedIds)) {
      lockedPageIds.add(page.id);
      continue;
    }
    allowedPageIds.add(page.id);
  }

  const seen = new Set<string>();
  const targets: BatchOcrTarget[] = [];

  for (const block of blocks) {
    if (block.encrypted || !allowedPageIds.has(block.pageId)) continue;
    const page = pageById.get(block.pageId);
    const pageTitle = page?.title?.trim() || '无标题页面';

    if (block.type === 'image' && block.image?.assetId) {
      if (!includePdfPrintouts && isPdfPrintoutImage(block.image)) continue;
      const hasText = Boolean(block.image.ocrText?.trim());
      const hasBoxes = Boolean(block.image.ocrBoxes && block.image.ocrBoxes.length > 0);
      const needs = mode === 'all'
        || block.image.ocrText === undefined
        || (hasText && !hasBoxes);
      if (!needs) continue;
      const key = `${block.id}:${block.image.assetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({ key, blockId: block.id, pageId: block.pageId, pageTitle, assetId: block.image.assetId });
    } else if (block.type === 'text' && block.html) {
      scanHtmlImages(block.html, block.id, block.pageId, pageTitle, mode, seen, targets);
    } else if (block.type === 'table' && block.table) {
      for (const row of block.table.rows) {
        for (const cell of row) {
          scanHtmlImages(cell, block.id, block.pageId, pageTitle, mode, seen, targets);
        }
      }
    }
  }

  return { targets, skippedLockedPages: lockedPageIds.size };
}

export async function runBatchOcr(
  targets: BatchOcrTarget[],
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: BatchOcrProgress) => void;
    cooldownMs?: number;
  } = {},
): Promise<BatchOcrProgress> {
  const cooldownMs = options.cooldownMs ?? 120;
  const progress: BatchOcrProgress = {
    done: 0,
    total: targets.length,
    succeeded: 0,
    empty: 0,
    failed: 0,
    currentPageTitle: '',
    cancelled: false,
  };

  for (const target of targets) {
    if (options.signal?.aborted) {
      progress.cancelled = true;
      break;
    }
    progress.currentPageTitle = target.pageTitle;
    options.onProgress?.({ ...progress });

    try {
      const asset = await getAsset(target.assetId);
      const blob = await resolveAssetBlob(asset);
      if (!blob) {
        progress.failed += 1;
      } else {
        const res = await recognizeImageBlob(blob);
        if (options.signal?.aborted) {
          progress.cancelled = true;
          break;
        }
        const state = useStore.getState();
        const latestBlock = state.blocks.find((b) => b.id === target.blockId);
        if (latestBlock && !latestBlock.encrypted) {
          const patch = updateImageOcrInBlock(latestBlock, target.assetId, res.text, res.boxes);
          if (patch) {
            state.updateBlock(latestBlock.id, patch);
          }
        }
        if (res.text.trim()) progress.succeeded += 1;
        else progress.empty += 1;
      }
    } catch {
      progress.failed += 1;
    }

    progress.done += 1;
    options.onProgress?.({ ...progress });

    if (cooldownMs > 0 && progress.done < targets.length && !options.signal?.aborted) {
      await new Promise((resolve) => window.setTimeout(resolve, cooldownMs));
    }
  }

  options.onProgress?.({ ...progress });
  return progress;
}
