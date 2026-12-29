import { getAsset } from '../../db';
import { resolveAssetBlob } from '../../assets';
import { fetchNativeRemoteImage } from '../../platform';
import { useStore } from '../../store';
import { saveBlobAs, type SaveFileAsFilter } from '../../utils';
import type { CropBox } from '../../types';

export interface SaveImageAsOptions {
  assetId?: string | null;
  fallbackSrc?: string | null;
  caption?: string | null;
  crop?: CropBox | null;
}

const MIME_TO_META: Record<string, { ext: string; label: string }> = {
  'image/png': { ext: 'png', label: 'PNG 图片 (*.png)' },
  'image/jpeg': { ext: 'jpg', label: 'JPEG 图片 (*.jpg;*.jpeg)' },
  'image/webp': { ext: 'webp', label: 'WebP 图片 (*.webp)' },
  'image/gif': { ext: 'gif', label: 'GIF 动图 (*.gif)' },
  'image/svg+xml': { ext: 'svg', label: 'SVG 矢量图 (*.svg)' },
  'image/bmp': { ext: 'bmp', label: 'BMP 图片 (*.bmp)' },
  'image/avif': { ext: 'avif', label: 'AVIF 图片 (*.avif)' },
  'image/x-icon': { ext: 'ico', label: 'ICO 图标 (*.ico)' },
};

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
};

function sanitizeBaseName(raw: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 64)
    .trim();
  return cleaned;
}

function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{1,10}$/i, '');
}

function defaultTimestampName(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `星月笔记图片_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function resolveImageMime(blob: Blob, assetName?: string): string {
  const raw = (blob.type || '').toLowerCase().split(';')[0].trim();
  if (raw === 'image/jpg') return 'image/jpeg';
  if (raw.startsWith('image/')) return raw;
  const ext = assetName?.match(/\.([a-z0-9]{1,10})$/i)?.[1]?.toLowerCase();
  if (ext && EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  return 'image/png';
}

function buildFilters(mime: string): { ext: string; filters: SaveFileAsFilter[] } {
  const meta = MIME_TO_META[mime] ?? { ext: 'png', label: 'PNG 图片 (*.png)' };
  const filters: SaveFileAsFilter[] = [
    {
      name: meta.label,
      extensions: meta.ext === 'jpg' ? ['jpg', 'jpeg'] : [meta.ext],
    },
    {
      name: '所有文件 (*.*)',
      extensions: ['*'],
    },
  ];
  return { ext: meta.ext, filters };
}

function decodeDataUrl(dataUrl: string): Blob | null {
  const match = dataUrl.match(/^data:([^;,]+)?(;base64)?,(.*)$/i);
  if (!match) return null;
  const mime = (match[1] || 'image/png').trim();
  const isBase64 = Boolean(match[2]);
  const payload = match[3] || '';
  try {
    if (isBase64) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return null;
  }
}

async function resolveImageBlobFromFallback(src: string): Promise<Blob | null> {
  const trimmed = src.trim();
  if (!trimmed) return null;
  if (/^data:image\//i.test(trimmed)) {
    return decodeDataUrl(trimmed);
  }
  if (/^https?:\/\//i.test(trimmed)) {
    const nativeBlob = await fetchNativeRemoteImage(trimmed);
    if (nativeBlob && nativeBlob.size > 0) return nativeBlob;
  }
  try {
    const res = await fetch(trimmed);
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

/**
 * Render legacy cropped ImageBlock regions at full native pixel resolution so
 * "Save As" stays WYSIWYG. Animated GIFs and SVGs are kept verbatim.
 */
async function renderCroppedBlobIfNeeded(blob: Blob, crop: CropBox | null | undefined, mime: string): Promise<Blob> {
  if (!crop) return blob;
  const isFullFrame = crop.x <= 0.001 && crop.y <= 0.001 && crop.w >= 0.999 && crop.h >= 0.999;
  if (isFullFrame) return blob;
  if (mime === 'image/gif' || mime === 'image/svg+xml') return blob;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode failed'));
      el.src = objectUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (natW <= 0 || natH <= 0) return blob;

    const sx = Math.max(0, Math.round(crop.x * natW));
    const sy = Math.max(0, Math.round(crop.y * natH));
    const sw = Math.max(1, Math.min(natW - sx, Math.round(crop.w * natW)));
    const sh = Math.max(1, Math.min(natH - sy, Math.round(crop.h * natH)));

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

    const outMime = mime === 'image/jpeg' || mime === 'image/webp' ? mime : 'image/png';
    const quality = outMime === 'image/jpeg' || outMime === 'image/webp' ? 0.95 : undefined;
    const croppedBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, outMime, quality));
    return croppedBlob && croppedBlob.size > 0 ? croppedBlob : blob;
  } catch {
    return blob;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function shortSavedName(pathOrName: string): string {
  const parts = pathOrName.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || pathOrName;
}

export async function saveImageAs(options: SaveImageAsOptions): Promise<boolean> {
  const notify = useStore.getState().notify;
  try {
    let assetName: string | undefined;
    let blob: Blob | null = null;

    if (options.assetId) {
      const asset = await getAsset(options.assetId);
      assetName = asset?.name;
      blob = await resolveAssetBlob(asset);
    }
    if (!blob && options.fallbackSrc) {
      blob = await resolveImageBlobFromFallback(options.fallbackSrc);
    }
    if (!blob || blob.size === 0) {
      notify('无法读取图片数据，请确认图片已同步到本地');
      return false;
    }

    const rawMime = resolveImageMime(blob, assetName);
    const finalBlob = await renderCroppedBlobIfNeeded(blob, options.crop, rawMime);
    const finalMime = resolveImageMime(finalBlob, assetName);
    const { ext, filters } = buildFilters(finalMime);

    const captionBase = options.caption ? sanitizeBaseName(stripExtension(options.caption)) : '';
    const assetBase = assetName && !/^pasted-image$/i.test(stripExtension(assetName))
      ? sanitizeBaseName(stripExtension(assetName))
      : '';
    const baseName = captionBase || assetBase || defaultTimestampName();
    const suggestedFilename = `${baseName}.${ext}`;

    const result = await saveBlobAs(suggestedFilename, finalBlob, {
      title: '图片另存为',
      filters,
    });
    if (result.cancelled) return false;
    if (result.saved) {
      notify(`图片已保存：${shortSavedName(result.path || suggestedFilename)}`);
      return true;
    }
    return false;
  } catch (err) {
    notify(err instanceof Error ? `保存图片失败：${err.message}` : '保存图片失败');
    return false;
  }
}
