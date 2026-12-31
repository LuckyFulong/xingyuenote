import { resolveAssetBlob } from '../../assets.ts';
import * as db from '../../db.ts';
import type { Block } from '../../types.ts';
import { updateImageOcrInBlock } from '../blocks/inlineImageMeta.ts';
import { recognizeImageBlob } from '../ocr/imageOcr.ts';
import {
  AI_FALLBACK_OCR_MAX_IMAGES,
  AI_VISION_MAX_IMAGES,
  type AiImageRegistry,
  type AiVisionImageInput,
} from './imageContext.ts';

const VISION_MAX_LONG_EDGE = 1024;
const VISION_JPEG_QUALITY = 0.82;

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Downscales an image blob to at most 1024px on its long edge (JPEG 0.82) for
 * fast, low-token multimodal AI vision calls. Falls back to original blob on SVG/failure.
 */
async function compressImageBlobForVision(blob: Blob): Promise<{ dataUrl: string }> {
  const mime = (blob.type || 'image/png').toLowerCase();
  if (typeof document === 'undefined' || mime === 'image/svg+xml') {
    const b64 = await blobToBase64(blob);
    return { dataUrl: `data:${mime || 'image/png'};base64,${b64}` };
  }

  let bitmap: ImageBitmap | null = null;
  let objectUrl = '';
  try {
    let srcW = 0;
    let srcH = 0;
    let drawSource: CanvasImageSource | null = null;

    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(blob);
      srcW = bitmap.width;
      srcH = bitmap.height;
      drawSource = bitmap;
    } else {
      objectUrl = URL.createObjectURL(blob);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('decode failed'));
        el.src = objectUrl;
      });
      srcW = img.naturalWidth || img.width;
      srcH = img.naturalHeight || img.height;
      drawSource = img;
    }

    if (!drawSource || srcW <= 0 || srcH <= 0) {
      const b64 = await blobToBase64(blob);
      return { dataUrl: `data:${mime || 'image/png'};base64,${b64}` };
    }

    const scale = Math.min(1, VISION_MAX_LONG_EDGE / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    // If already compact JPEG/PNG and small enough, skip canvas re-encode
    if (scale === 1 && blob.size <= 160 * 1024 && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp')) {
      const b64 = await blobToBase64(blob);
      return { dataUrl: `data:${mime};base64,${b64}` };
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const b64 = await blobToBase64(blob);
      return { dataUrl: `data:${mime || 'image/png'};base64,${b64}` };
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(drawSource, 0, 0, targetW, targetH);

    const encodedBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((out) => resolve(out), 'image/jpeg', VISION_JPEG_QUALITY);
    });
    canvas.width = 0;
    canvas.height = 0;

    if (encodedBlob && encodedBlob.size > 0) {
      const b64 = await blobToBase64(encodedBlob);
      return { dataUrl: `data:image/jpeg;base64,${b64}` };
    }
    const b64 = await blobToBase64(blob);
    return { dataUrl: `data:${mime || 'image/png'};base64,${b64}` };
  } catch {
    const b64 = await blobToBase64(blob);
    return { dataUrl: `data:${mime || 'image/png'};base64,${b64}` };
  } finally {
    try { bitmap?.close(); } catch { /* ignore */ }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

export interface PreparedVisionImagesResult {
  visionImages: AiVisionImageInput[];
  totalImages: number;
  attachedCount: number;
  skippedByLimit: number;
  notice: string | null;
}

/**
 * Loads and compresses up to `maxImages` (default 8) vault images from the registry
 * for multimodal AI vision calls, returning an explicit notice whenever the cap is hit.
 */
export async function prepareVisionImagesForAi(
  registry: AiImageRegistry,
  options?: { maxImages?: number; signal?: AbortSignal },
): Promise<PreparedVisionImagesResult> {
  const maxImages = options?.maxImages ?? AI_VISION_MAX_IMAGES;
  const vaultAnchors = registry.anchors.filter((a) => a.isVaultAsset);
  const totalImages = registry.anchors.length;
  if (vaultAnchors.length === 0) {
    return { visionImages: [], totalImages, attachedCount: 0, skippedByLimit: 0, notice: null };
  }

  const candidates = vaultAnchors.slice(0, maxImages);
  const skippedByLimit = Math.max(0, totalImages - candidates.length);
  const visionImages: AiVisionImageInput[] = [];

  for (const anchor of candidates) {
    if (options?.signal?.aborted) break;
    try {
      const asset = await db.getAsset(anchor.assetId);
      const blob = await resolveAssetBlob(asset);
      if (!blob) continue;
      const { dataUrl } = await compressImageBlobForVision(blob);
      visionImages.push({
        index: anchor.index,
        assetId: anchor.assetId,
        dataUrl,
        ...(anchor.caption ? { caption: anchor.caption } : {}),
      });
    } catch {
      /* Ignore unreadable asset and keep placeholder intact */
    }
  }

  const notice = skippedByLimit > 0
    ? `共检测到 ${totalImages} 张图片：已为前 ${visionImages.length} 张启用视觉看图（单次上限 ${maxImages} 张），其余 ${skippedByLimit} 张仍按占位符与已有文字/OCR 保持原位。`
    : null;

  return {
    visionImages,
    totalImages,
    attachedCount: visionImages.length,
    skippedByLimit,
    notice,
  };
}

export interface FallbackOcrResult {
  recognizedCount: number;
  skippedByLimit: number;
  notice: string;
}

/**
 * Triggered ONLY when the user enabled Vision mode but the active model rejected image inputs.
 * Runs local offline OCR (WinRT / RapidOCR) for up to `AI_FALLBACK_OCR_MAX_IMAGES` images
 * lacking cached OCR text and writes the results back onto the source blocks for future reuse.
 */
export async function runFallbackOfflineOcrForAnchors(
  registry: AiImageRegistry,
  blocks: readonly Block[],
  updateBlock: (id: string, patch: Partial<Block>, options?: { history?: boolean }) => void,
  options?: { maxImages?: number; signal?: AbortSignal },
): Promise<FallbackOcrResult> {
  const maxImages = options?.maxImages ?? AI_FALLBACK_OCR_MAX_IMAGES;
  const needOcr = registry.anchors.filter((a) => a.isVaultAsset && !a.ocrText.trim());
  if (needOcr.length === 0) {
    return {
      recognizedCount: 0,
      skippedByLimit: 0,
      notice: '当前模型不支持直接看图，已自动降级为「占位符 + 已有图注/OCR」继续整理。',
    };
  }

  const targets = needOcr.slice(0, maxImages);
  const skippedByLimit = Math.max(0, needOcr.length - targets.length);
  const blockMap = new Map(blocks.map((b) => [b.id, b]));
  let recognizedCount = 0;

  for (const anchor of targets) {
    if (options?.signal?.aborted) break;
    try {
      const asset = await db.getAsset(anchor.assetId);
      const blob = await resolveAssetBlob(asset);
      if (!blob) continue;
      const res = await recognizeImageBlob(blob, { allowAiFallback: false });
      const cleanText = res.text.trim();
      if (!cleanText) continue;
      anchor.ocrText = cleanText;
      recognizedCount += 1;

      const blk = blockMap.get(anchor.blockId);
      if (blk) {
        const patch = updateImageOcrInBlock(blk, anchor.assetId, cleanText, res.boxes);
        if (patch) {
          updateBlock(blk.id, patch, { history: false });
          // Refresh cached inlineImgHtml with newly added data-ocr-text attribute
          if (patch.html && anchor.sourceKind === 'inline') {
            const imgRe = new RegExp(`<img\\b[^>]*data-asset-id="${anchor.assetId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`, 'i');
            const m = imgRe.exec(patch.html);
            if (m) anchor.inlineImgHtml = m[0];
          }
        }
      }
    } catch {
      /* Offline OCR unavailable (e.g. browser runtime); keep placeholder intact */
    }
  }

  const extra = recognizedCount > 0
    ? `，并已用本地离线 OCR 补识别 ${recognizedCount} 张图（已缓存到原图）`
    : '';
  const limitTip = skippedByLimit > 0
    ? `（单次自动补跑上限 ${maxImages} 张，其余 ${skippedByLimit} 张保持占位符原位还原）`
    : '';

  return {
    recognizedCount,
    skippedByLimit,
    notice: `当前模型不支持直接看图，已自动降级为「占位符 + 本地 OCR」模式${extra}${limitTip}。`,
  };
}
