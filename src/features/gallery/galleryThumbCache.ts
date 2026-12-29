import { acquireAssetUrl, releaseAssetUrl } from '../../assets';

const MAX_THUMB_CACHE = 120;
const MAX_THUMB_DIM = 440;
const MAX_CONCURRENCY = 4;

const thumbCache = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

let activeJobs = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (activeJobs < MAX_CONCURRENCY) {
    activeJobs += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeJobs += 1;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeJobs = Math.max(0, activeJobs - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function touchCache(key: string, url: string): void {
  if (thumbCache.has(key)) {
    thumbCache.delete(key);
  }
  thumbCache.set(key, url);
  while (thumbCache.size > MAX_THUMB_CACHE) {
    const oldestKey = thumbCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = thumbCache.get(oldestKey);
    thumbCache.delete(oldestKey);
    if (oldestUrl && oldestUrl.startsWith('blob:')) {
      URL.revokeObjectURL(oldestUrl);
    }
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image decode failed'));
    img.src = src;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        canvas.toBlob((fallback) => resolve(fallback), 'image/jpeg', 0.82);
      },
      'image/webp',
      0.82,
    );
  });
}

async function generateThumbnailUrl(assetId: string): Promise<string | null> {
  await acquireSlot();
  let rawUrl: string | null = null;
  try {
    rawUrl = await acquireAssetUrl(assetId);
    if (!rawUrl) return null;

    const img = await loadHtmlImage(rawUrl);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) return null;

    const scale = Math.min(1, MAX_THUMB_DIM / Math.max(natW, natH));
    const targetW = Math.max(1, Math.round(natW * scale));
    const targetH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const blob = await canvasToBlob(canvas);
    // Shrink canvas buffer immediately to free backing store
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) return null;

    const thumbUrl = URL.createObjectURL(blob);
    touchCache(assetId, thumbUrl);
    return thumbUrl;
  } catch {
    return null;
  } finally {
    if (rawUrl) releaseAssetUrl(assetId);
    releaseSlot();
  }
}

export function getCachedThumbnailUrl(assetId: string): string | null {
  const hit = thumbCache.get(assetId);
  if (!hit) return null;
  touchCache(assetId, hit);
  return hit;
}

export function requestThumbnailUrl(assetId: string): Promise<string | null> {
  const hit = getCachedThumbnailUrl(assetId);
  if (hit) return Promise.resolve(hit);

  const pending = inFlight.get(assetId);
  if (pending) return pending;

  const promise = generateThumbnailUrl(assetId).finally(() => {
    inFlight.delete(assetId);
  });
  inFlight.set(assetId, promise);
  return promise;
}

export function clearGalleryThumbCache(): void {
  for (const url of thumbCache.values()) {
    if (url.startsWith('blob:')) {
      URL.revokeObjectURL(url);
    }
  }
  thumbCache.clear();
  inFlight.clear();
}
