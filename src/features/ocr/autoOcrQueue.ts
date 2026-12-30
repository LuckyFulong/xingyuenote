import { useStore } from '../../store';
import { getAsset } from '../../db';
import { resolveAssetBlob } from '../../assets';
import { isPageLocked } from '../../security';
import { isTauriRuntime } from '../../platform';
import { recognizeImageBlob, serializeOcrBoxes } from './imageOcr';
import { loadOcrConfig } from './ocrConfig';

const DEFAULT_DELAY_MS = 15_000;
const INTER_JOB_COOLDOWN_MS = 1_500;
const IMG_TAG_RE = /<img\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const ASSET_ID_RE = /\bdata-asset-id="([^"]+)"/i;
const HAS_OCR_RE = /\bdata-ocr-text="/i;

function escapeAttrValue(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, ' ');
}

/** Finds asset IDs of inline `<img>` tags in HTML that do not yet have a `data-ocr-text` attribute. */
export function findPendingInlineOcrAssetIds(html: string): string[] {
  if (!html || !html.includes('data-asset-id')) return [];
  const ids: string[] = [];
  IMG_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMG_TAG_RE.exec(html))) {
    const attrs = match[1];
    if (HAS_OCR_RE.test(attrs)) continue;
    const idMatch = ASSET_ID_RE.exec(attrs);
    if (idMatch?.[1]) ids.push(idMatch[1]);
  }
  return ids;
}

/** Safely injects `data-ocr-text="..."` (and optional `data-ocr-boxes="..."`) onto matching `<img data-asset-id="...">` tags. */
export function injectInlineImageOcrAttr(html: string, assetId: string, ocrText: string, boxesJson = ''): string {
  if (!html || !html.includes(assetId)) return html;
  const escaped = escapeAttrValue(ocrText);
  const escapedBoxes = boxesJson ? ` data-ocr-boxes="${escapeAttrValue(boxesJson)}"` : '';
  IMG_TAG_RE.lastIndex = 0;
  return html.replace(IMG_TAG_RE, (full, attrs: string) => {
    const idMatch = ASSET_ID_RE.exec(attrs);
    if (!idMatch || idMatch[1] !== assetId) return full;
    if (HAS_OCR_RE.test(attrs)) return full;
    return `<img${attrs} data-ocr-text="${escaped}"${escapedBoxes}>`;
  });
}

interface PendingJob {
  key: string;
  blockId: string;
  assetId: string;
  kind: 'inline' | 'image-block';
  dueAt: number;
}

/**
 * Starts the delayed, single-threaded, local-offline OCR background queue.
 * - Waits 15s after an image is pasted/added so quickly deleted images do zero work.
 * - Strictly offline (never invokes cloud AI automatically).
 * - Fail-closed on locked/encrypted pages.
 */
export function initAutoOcrRuntime(delayMs = DEFAULT_DELAY_MS): () => void {
  if (!isTauriRuntime()) return () => {};

  const processedKeys = new Set<string>();
  const pendingJobs = new Map<string, PendingJob>();
  let timer: number | null = null;
  let running = false;
  let stopped = false;

  const scheduleNext = () => {
    if (stopped || running || pendingJobs.size === 0) return;
    let earliest = Infinity;
    for (const job of pendingJobs.values()) {
      if (job.dueAt < earliest) earliest = job.dueAt;
    }
    const wait = Math.max(200, earliest - Date.now());
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      void runNextJob();
    }, wait);
  };

  const scanCurrentPageImages = () => {
    if (stopped) return;
    if (!loadOcrConfig().autoOcrOnPaste) return;
    const state = useStore.getState();
    if (!state.ready || state.demoMode || !state.currentPageId) return;
    const page = state.pages.find((p) => p.id === state.currentPageId);
    if (!page) return;
    const section = state.sections.find((s) => s.id === page.sectionId);
    if (isPageLocked(page, section, state.unlockedIds)) return;

    const now = Date.now();
    for (const block of state.blocks) {
      if (block.pageId !== page.id || block.encrypted) continue;
      if (block.type === 'text' && block.html) {
        for (const assetId of findPendingInlineOcrAssetIds(block.html)) {
          const key = `inline:${block.id}:${assetId}`;
          if (processedKeys.has(key) || pendingJobs.has(key)) continue;
          pendingJobs.set(key, { key, blockId: block.id, assetId, kind: 'inline', dueAt: now + delayMs });
        }
      } else if (block.type === 'image' && block.image && block.image.ocrText === undefined) {
        const key = `block:${block.id}:${block.image.assetId}`;
        if (processedKeys.has(key) || pendingJobs.has(key)) continue;
        pendingJobs.set(key, { key, blockId: block.id, assetId: block.image.assetId, kind: 'image-block', dueAt: now + delayMs });
      }
    }
    scheduleNext();
  };

  const runNextJob = async () => {
    if (stopped || running) return;
    if (!loadOcrConfig().autoOcrOnPaste) return;
    const now = Date.now();
    let chosen: PendingJob | null = null;
    for (const job of pendingJobs.values()) {
      if (job.dueAt <= now) {
        chosen = job;
        break;
      }
    }
    if (!chosen) {
      scheduleNext();
      return;
    }

    pendingJobs.delete(chosen.key);
    processedKeys.add(chosen.key);
    running = true;

    try {
      const state = useStore.getState();
      const block = state.blocks.find((b) => b.id === chosen!.blockId);
      if (!block || block.encrypted) return;
      const page = state.pages.find((p) => p.id === block.pageId);
      const section = page ? state.sections.find((s) => s.id === page.sectionId) : undefined;
      if (!page || isPageLocked(page, section, state.unlockedIds)) return;

      // Verify the image still exists in the block after the 15s grace delay.
      if (chosen.kind === 'inline') {
        if (!findPendingInlineOcrAssetIds(block.html).includes(chosen.assetId)) return;
      } else if (!block.image || block.image.assetId !== chosen.assetId || block.image.ocrText !== undefined) {
        return;
      }

      const asset = await getAsset(chosen.assetId);
      const blob = await resolveAssetBlob(asset);
      if (!blob || stopped) return;

      const result = await recognizeImageBlob(blob, { allowAiFallback: false });
      if (stopped) return;

      // Re-read latest block state so we never clobber user edits made while OCR was running.
      const latestState = useStore.getState();
      const latestBlock = latestState.blocks.find((b) => b.id === chosen!.blockId);
      if (!latestBlock || latestBlock.encrypted) return;

      if (chosen.kind === 'inline') {
        const boxesJson = serializeOcrBoxes(result.boxes);
        const nextHtml = injectInlineImageOcrAttr(latestBlock.html, chosen.assetId, result.text, boxesJson);
        if (nextHtml !== latestBlock.html) {
          latestState.updateBlock(latestBlock.id, { html: nextHtml });
        }
      } else if (latestBlock.image && latestBlock.image.assetId === chosen.assetId && latestBlock.image.ocrText === undefined) {
        latestState.updateBlock(latestBlock.id, {
          image: {
            ...latestBlock.image,
            ocrText: result.text,
            ocrBoxes: result.boxes,
          },
        });
      }
    } catch {
      // Silent background failure: user can always trigger OCR manually to see detailed error messages.
    } finally {
      running = false;
      if (!stopped && pendingJobs.size > 0) {
        timer = window.setTimeout(() => {
          timer = null;
          void runNextJob();
        }, INTER_JOB_COOLDOWN_MS);
      }
    }
  };

  const unsub = useStore.subscribe((state, prev) => {
    if (state.importing) return;
    if (
      state.blocks !== prev.blocks
      || state.currentPageId !== prev.currentPageId
      || (state.ready && !prev.ready)
      || (!state.importing && prev.importing)
    ) {
      scanCurrentPageImages();
    }
  });

  scanCurrentPageImages();

  return () => {
    stopped = true;
    unsub();
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };
}
