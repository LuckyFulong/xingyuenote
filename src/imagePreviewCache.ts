export type ImagePreviewVariant = 'canvas' | 'thumb';

export const CANVAS_PREVIEW_MAX_WIDTH = 1280;
export const CANVAS_PREVIEW_MAX_HEIGHT_NORMAL = 1600;
export const CANVAS_PREVIEW_MAX_PIXELS = 4_500_000;
export const CANVAS_PREVIEW_SKIP_BYTES = 300 * 1024;

export const THUMB_PREVIEW_MAX_DIM = 480;
export const THUMB_PREVIEW_SKIP_BYTES = 80 * 1024;

const PREVIEW_CACHE_NAME = 'xingyuenote-image-previews-v1';
const MAX_PERSISTENT_CACHE_ENTRIES = 2500;
const PREVIEW_URL_PREFIX = 'https://xingyuenote.local/preview/';

export interface PreviewDimensionResult {
  shouldResize: boolean;
  width: number;
  height: number;
}

/**
 * Pure sizing policy for two-tier local image previews:
 * - `canvas`: caps width at 1280px (and height at 1600px for normal aspect ratios);
 *   tall vertical screenshots (h/w > 2) preserve 1280px width up to 4.5MP so text stays crisp.
 * - `thumb`: caps the long edge at 480px for gallery walls and mobile list cards.
 * Animated GIFs, SVGs, and already-small images skip transcoding and use the original directly.
 */
export function computePreviewDimensions(
  naturalWidth: number,
  naturalHeight: number,
  variant: ImagePreviewVariant,
  mime?: string,
  byteSize?: number,
): PreviewDimensionResult {
  const w = Math.max(0, Math.round(naturalWidth));
  const h = Math.max(0, Math.round(naturalHeight));
  if (w <= 0 || h <= 0) {
    return { shouldResize: false, width: w, height: h };
  }
  const lowerMime = (mime || '').toLowerCase();
  if (lowerMime === 'image/gif' || lowerMime === 'image/svg+xml') {
    return { shouldResize: false, width: w, height: h };
  }

  if (variant === 'thumb') {
    const scale = Math.min(1, THUMB_PREVIEW_MAX_DIM / Math.max(w, h));
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    const alreadyCompact = width === w && height === h && (byteSize ?? 0) > 0 && (byteSize ?? 0) <= THUMB_PREVIEW_SKIP_BYTES;
    return { shouldResize: !alreadyCompact && (width < w || height < h || (byteSize ?? 0) > THUMB_PREVIEW_SKIP_BYTES), width, height };
  }

  const isTallScreenshot = h / w > 2.0;
  let scale = Math.min(1, CANVAS_PREVIEW_MAX_WIDTH / w);
  if (!isTallScreenshot) {
    scale = Math.min(scale, CANVAS_PREVIEW_MAX_HEIGHT_NORMAL / h);
  }
  const scaledPixels = (w * scale) * (h * scale);
  if (scaledPixels > CANVAS_PREVIEW_MAX_PIXELS) {
    scale *= Math.sqrt(CANVAS_PREVIEW_MAX_PIXELS / scaledPixels);
  }
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const alreadyCompact = width === w && height === h && (byteSize ?? 0) > 0 && (byteSize ?? 0) <= CANVAS_PREVIEW_SKIP_BYTES;
  return {
    shouldResize: !alreadyCompact && (width < w || height < h || (byteSize ?? 0) > CANVAS_PREVIEW_SKIP_BYTES),
    width,
    height,
  };
}

function previewCacheKey(sha256: string, variant: ImagePreviewVariant): string {
  return `${PREVIEW_URL_PREFIX}${variant}/${encodeURIComponent(sha256)}`;
}

async function openPreviewCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined' || !caches?.open) return null;
  try {
    return await caches.open(PREVIEW_CACHE_NAME);
  } catch {
    return null;
  }
}

export async function readPersistentPreviewBlob(
  sha256: string,
  variant: ImagePreviewVariant,
): Promise<Blob | null> {
  if (!sha256) return null;
  const cache = await openPreviewCache();
  if (!cache) return null;
  try {
    const res = await cache.match(previewCacheKey(sha256, variant));
    if (!res || !res.ok) return null;
    const blob = await res.blob();
    return blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

export async function writePersistentPreviewBlob(
  sha256: string,
  variant: ImagePreviewVariant,
  blob: Blob,
): Promise<void> {
  if (!sha256 || !blob || blob.size === 0) return;
  const cache = await openPreviewCache();
  if (!cache) return;
  try {
    const key = previewCacheKey(sha256, variant);
    const response = new Response(blob, {
      headers: {
        'Content-Type': blob.type || 'image/webp',
        'X-Preview-Cached-At': String(Date.now()),
      },
    });
    await cache.put(key, response);

    // Opportunistic bound enforcement so derived local cache never grows without limit.
    const keys = await cache.keys();
    if (keys.length > MAX_PERSISTENT_CACHE_ENTRIES) {
      const overflow = keys.length - Math.floor(MAX_PERSISTENT_CACHE_ENTRIES * 0.85);
      for (let i = 0; i < overflow && i < keys.length; i += 1) {
        await cache.delete(keys[i]);
      }
    }
  } catch {
    /* quota or restricted context; fall back cleanly to in-memory cache */
  }
}

export async function deletePersistentPreviewForSha256(sha256: string): Promise<void> {
  if (!sha256) return;
  const cache = await openPreviewCache();
  if (!cache) return;
  try {
    await Promise.all([
      cache.delete(previewCacheKey(sha256, 'canvas')),
      cache.delete(previewCacheKey(sha256, 'thumb')),
    ]);
  } catch {
    /* ignore */
  }
}

export async function clearPersistentPreviewCache(): Promise<void> {
  if (typeof caches === 'undefined' || !caches?.delete) return;
  try {
    await caches.delete(PREVIEW_CACHE_NAME);
  } catch {
    /* ignore */
  }
}

function loadHtmlImageFromBlob(blob: Blob): Promise<{ image: HTMLImageElement; width: number; height: number; revoke: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      resolve({
        image,
        width: image.naturalWidth || image.width || 0,
        height: image.naturalHeight || image.height || 0,
        revoke: () => URL.revokeObjectURL(url),
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image decode failed'));
    };
    image.src = url;
  });
}

function canvasToPreviewBlob(canvas: HTMLCanvasElement, variant: ImagePreviewVariant): Promise<Blob | null> {
  const webpQuality = variant === 'thumb' ? 0.78 : 0.84;
  const jpegQuality = variant === 'thumb' ? 0.80 : 0.85;
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob && blob.size > 0) {
          resolve(blob);
          return;
        }
        canvas.toBlob((fallback) => resolve(fallback && fallback.size > 0 ? fallback : null), 'image/jpeg', jpegQuality);
      },
      'image/webp',
      webpQuality,
    );
  });
}

/**
 * Downscales an image blob into a lightweight WebP/JPEG preview blob while
 * immediately releasing transient bitmap and canvas backing buffers.
 */
export async function generatePreviewBlob(
  sourceBlob: Blob,
  naturalWidth: number,
  naturalHeight: number,
  variant: ImagePreviewVariant,
): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;

  let bitmap: ImageBitmap | null = null;
  let fallbackImg: { image: HTMLImageElement; width: number; height: number; revoke: () => void } | null = null;
  let srcW = naturalWidth;
  let srcH = naturalHeight;

  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(sourceBlob);
      if (!srcW || !srcH) {
        srcW = bitmap.width;
        srcH = bitmap.height;
      }
    } else {
      fallbackImg = await loadHtmlImageFromBlob(sourceBlob);
      if (!srcW || !srcH) {
        srcW = fallbackImg.width;
        srcH = fallbackImg.height;
      }
    }

    const plan = computePreviewDimensions(srcW, srcH, variant, sourceBlob.type, sourceBlob.size);
    if (!plan.shouldResize) return null;

    const canvas = document.createElement('canvas');
    canvas.width = plan.width;
    canvas.height = plan.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, plan.width, plan.height);
    } else if (fallbackImg) {
      ctx.drawImage(fallbackImg.image, 0, 0, plan.width, plan.height);
    }

    const encoded = await canvasToPreviewBlob(canvas, variant);
    canvas.width = 0;
    canvas.height = 0;

    if (!encoded) return null;
    // Never replace a smaller original when dimensions were unchanged.
    if (plan.width === srcW && plan.height === srcH && encoded.size >= sourceBlob.size) {
      return null;
    }
    return encoded;
  } catch {
    return null;
  } finally {
    try { bitmap?.close(); } catch { /* ignore */ }
    fallbackImg?.revoke();
  }
}
