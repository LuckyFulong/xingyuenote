import * as db from './db';
import { sha256BlobHex } from './cryptoHash';
import { computeSvgRasterDimensions } from './svgDimensions';
export { computeSvgRasterDimensions };
import {
  deleteVaultAttachment,
  extractExtFromName,
  getVaultAttachmentBlob,
  hasNativeAttachmentVault,
  putVaultAttachment,
} from './attachmentVault';
import {
  decryptAssetBytes,
  encryptAssetBytes,
  getSessionLockKey,
  isAssetEncrypted,
} from './security';
import type { Asset, Block, EncryptedAssetEnvelope, ImageData } from './types';
import { isTauriRuntime, tauriInvoke } from './platform';
import { uid } from './utils';
import {
  clearPersistentPreviewCache,
  computePreviewDimensions,
  deletePersistentPreviewForSha256,
  generatePreviewBlob,
  readPersistentPreviewBlob,
  writePersistentPreviewBlob,
  type ImagePreviewVariant,
} from './imagePreviewCache';
export type { ImagePreviewVariant } from './imagePreviewCache';

export interface ActiveAssetLockContext {
  lockTargetId: string;
  key: CryptoKey;
}

let activeAssetLockResolver: ((targetPageId?: string) => ActiveAssetLockContext | null) | null = null;

export function setActiveAssetLockResolver(resolver: ((targetPageId?: string) => ActiveAssetLockContext | null) | null): void {
  activeAssetLockResolver = resolver;
}

/** object URLs are created lazily and reused with in-flight deduplication and bounded LRU eviction. */
const urlCache = new Map<string, string>();
const pendingUrls = new Map<string, Promise<string | null>>();
const pinnedCounts = new Map<string, number>();
const MAX_CACHED_URLS = 60;

const previewUrlCaches: Record<ImagePreviewVariant, Map<string, string>> = {
  canvas: new Map(),
  thumb: new Map(),
};
const pendingPreviewUrls: Record<ImagePreviewVariant, Map<string, Promise<string | null>>> = {
  canvas: new Map(),
  thumb: new Map(),
};
const pinnedPreviewCounts: Record<ImagePreviewVariant, Map<string, number>> = {
  canvas: new Map(),
  thumb: new Map(),
};
const MAX_CACHED_PREVIEW_URLS: Record<ImagePreviewVariant, number> = {
  canvas: 80,
  thumb: 140,
};

const MAX_PREVIEW_DECODE_CONCURRENCY = 3;
let activePreviewDecodes = 0;
const previewDecodeQueue: Array<() => void> = [];

function acquirePreviewDecodeSlot(): Promise<void> {
  if (activePreviewDecodes < MAX_PREVIEW_DECODE_CONCURRENCY) {
    activePreviewDecodes += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    previewDecodeQueue.push(() => {
      activePreviewDecodes += 1;
      resolve();
    });
  });
}

function releasePreviewDecodeSlot(): void {
  activePreviewDecodes = Math.max(0, activePreviewDecodes - 1);
  const next = previewDecodeQueue.shift();
  if (next) next();
}

let cacheEpoch = 0;

function evictOverflowUrls() {
  if (urlCache.size <= MAX_CACHED_URLS) return;
  for (const [id, url] of urlCache.entries()) {
    if (urlCache.size <= MAX_CACHED_URLS) break;
    if ((pinnedCounts.get(id) ?? 0) > 0) continue;
    URL.revokeObjectURL(url);
    urlCache.delete(id);
  }
}

function evictOverflowPreviewUrls(variant: ImagePreviewVariant) {
  const cache = previewUrlCaches[variant];
  const pins = pinnedPreviewCounts[variant];
  const limit = MAX_CACHED_PREVIEW_URLS[variant];
  if (cache.size <= limit) return;
  for (const [id, url] of cache.entries()) {
    if (cache.size <= limit) break;
    if ((pins.get(id) ?? 0) > 0) continue;
    URL.revokeObjectURL(url);
    cache.delete(id);
  }
}

/** Resolve the raw stored bytes for an Asset without decrypting (used by backups, sync, and re-encryption). */
export async function resolveRawAssetBlob(asset: Asset | undefined | null): Promise<Blob | null> {
  if (!asset) return null;
  const rawMime = isAssetEncrypted(asset) ? 'application/octet-stream' : asset.mime;
  if (asset.storage === 'fs' && asset.sha256) {
    const ext = asset.ext || (isAssetEncrypted(asset) ? 'enc' : extractExtFromName(asset.name, asset.mime));
    const fromVault = await getVaultAttachmentBlob(asset.sha256, ext, rawMime).catch(() => null);
    if (fromVault) return fromVault;
  }
  if (asset.blob && asset.blob.size > 0) return asset.blob;
  if (asset.sha256 && hasNativeAttachmentVault()) {
    const ext = asset.ext || (isAssetEncrypted(asset) ? 'enc' : extractExtFromName(asset.name, asset.mime));
    const fromVault = await getVaultAttachmentBlob(asset.sha256, ext, rawMime).catch(() => null);
    if (fromVault) return fromVault;
  }
  if (asset.storage === 'fs' && (asset.size ?? 0) > 0 && (!asset.blob || asset.blob.size === 0)) {
    return null;
  }
  return asset.blob ?? null;
}

/** Resolve the readable binary Blob for an Asset, transparently decrypting AES-256-GCM locked assets when unlocked. */
export async function resolveAssetBlob(asset: Asset | undefined | null): Promise<Blob | null> {
  const raw = await resolveRawAssetBlob(asset);
  if (!asset || !raw) return raw;
  if (!isAssetEncrypted(asset)) return raw;
  const key = getSessionLockKey(asset.encrypted.lockTargetId);
  if (!key) return null;
  try {
    const cipherBytes = new Uint8Array(await raw.arrayBuffer());
    const plainBytes = await decryptAssetBytes(cipherBytes, asset.encrypted, key);
    return new Blob([plainBytes.buffer as ArrayBuffer], { type: asset.mime || 'application/octet-stream' });
  } catch {
    return null;
  }
}

export async function getAssetUrl(assetId: string): Promise<string | null> {
  const cached = urlCache.get(assetId);
  if (cached) {
    urlCache.delete(assetId);
    urlCache.set(assetId, cached);
    return cached;
  }
  const existing = pendingUrls.get(assetId);
  if (existing) return existing;
  const epoch = cacheEpoch;
  const task = (async () => {
    const asset = await db.getAsset(assetId);
    const blob = await resolveAssetBlob(asset);
    if (!blob || (asset?.storage === 'fs' && (asset.size ?? 0) > 0 && blob.size === 0)) return null;
    const stillCached = urlCache.get(assetId);
    if (stillCached) return stillCached;
    const url = URL.createObjectURL(blob);
    if (epoch !== cacheEpoch) {
      URL.revokeObjectURL(url);
      return null;
    }
    urlCache.set(assetId, url);
    evictOverflowUrls();
    return url;
  })();
  pendingUrls.set(assetId, task);
  try {
    return await task;
  } finally {
    if (pendingUrls.get(assetId) === task) pendingUrls.delete(assetId);
  }
}

export function peekCachedAssetUrl(assetId: string): string | null {
  return urlCache.get(assetId) ?? null;
}

export async function getAssetPreviewUrl(
  assetId: string,
  variant: ImagePreviewVariant = 'canvas',
): Promise<string | null> {
  const cache = previewUrlCaches[variant];
  const cached = cache.get(assetId);
  if (cached) {
    cache.delete(assetId);
    cache.set(assetId, cached);
    return cached;
  }
  const pendingMap = pendingPreviewUrls[variant];
  const existing = pendingMap.get(assetId);
  if (existing) return existing;

  const epoch = cacheEpoch;
  const task = (async () => {
    const asset = await db.getAsset(assetId);
    if (!asset) return null;

    const encrypted = isAssetEncrypted(asset);
    const knownPlan = asset.naturalWidth > 0 && asset.naturalHeight > 0
      ? computePreviewDimensions(
          asset.naturalWidth,
          asset.naturalHeight,
          variant,
          asset.mime,
          asset.size ?? asset.blob?.size,
        )
      : null;

    let previewBlob: Blob | null = null;
    if (!encrypted && asset.sha256 && (!knownPlan || knownPlan.shouldResize)) {
      previewBlob = await readPersistentPreviewBlob(asset.sha256, variant);
    }

    if (!previewBlob) {
      if (knownPlan && !knownPlan.shouldResize) {
        const originalBlob = await resolveAssetBlob(asset);
        if (!originalBlob || (asset.storage === 'fs' && (asset.size ?? 0) > 0 && originalBlob.size === 0)) return null;
        previewBlob = originalBlob;
      } else {
        await acquirePreviewDecodeSlot();
        try {
          if (epoch !== cacheEpoch) return null;
          const originalBlob = await resolveAssetBlob(asset);
          if (!originalBlob || (asset.storage === 'fs' && (asset.size ?? 0) > 0 && originalBlob.size === 0)) return null;
          const generated = await generatePreviewBlob(
            originalBlob,
            asset.naturalWidth,
            asset.naturalHeight,
            variant,
          );
          if (generated) {
            previewBlob = generated;
            if (!encrypted && asset.sha256) {
              void writePersistentPreviewBlob(asset.sha256, variant, generated);
            }
          } else {
            previewBlob = originalBlob;
          }
        } finally {
          releasePreviewDecodeSlot();
        }
      }
    }

    if (!previewBlob) return null;
    const stillCached = cache.get(assetId);
    if (stillCached) return stillCached;
    const url = URL.createObjectURL(previewBlob);
    if (epoch !== cacheEpoch) {
      URL.revokeObjectURL(url);
      return null;
    }
    cache.set(assetId, url);
    evictOverflowPreviewUrls(variant);
    return url;
  })();

  pendingMap.set(assetId, task);
  try {
    return await task;
  } finally {
    if (pendingMap.get(assetId) === task) pendingMap.delete(assetId);
  }
}

export function peekCachedAssetPreviewUrl(
  assetId: string,
  variant: ImagePreviewVariant = 'canvas',
): string | null {
  return previewUrlCaches[variant].get(assetId) ?? null;
}

export async function acquireAssetPreviewUrl(
  assetId: string,
  variant: ImagePreviewVariant = 'canvas',
): Promise<string | null> {
  const url = await getAssetPreviewUrl(assetId, variant);
  if (url) {
    const pins = pinnedPreviewCounts[variant];
    pins.set(assetId, (pins.get(assetId) ?? 0) + 1);
  }
  return url;
}

export function releaseAssetPreviewUrl(
  assetId: string,
  variant: ImagePreviewVariant = 'canvas',
): void {
  const pins = pinnedPreviewCounts[variant];
  const count = pins.get(assetId) ?? 0;
  if (count <= 1) {
    pins.delete(assetId);
    evictOverflowPreviewUrls(variant);
  } else {
    pins.set(assetId, count - 1);
  }
}

export async function acquireAssetUrl(assetId: string): Promise<string | null> {
  const url = await getAssetUrl(assetId);
  if (url) pinnedCounts.set(assetId, (pinnedCounts.get(assetId) ?? 0) + 1);
  return url;
}

export function releaseAssetUrl(assetId: string) {
  const count = pinnedCounts.get(assetId) ?? 0;
  if (count <= 1) {
    pinnedCounts.delete(assetId);
    evictOverflowUrls();
  } else {
    pinnedCounts.set(assetId, count - 1);
  }
}

export function forgetAssetUrl(assetId: string) {
  pinnedCounts.delete(assetId);
  const url = urlCache.get(assetId);
  if (url) {
    URL.revokeObjectURL(url);
    urlCache.delete(assetId);
  }
  for (const variant of ['canvas', 'thumb'] as const) {
    pinnedPreviewCounts[variant].delete(assetId);
    const previewUrl = previewUrlCaches[variant].get(assetId);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      previewUrlCaches[variant].delete(assetId);
    }
  }
}

/** Revoke and drop cached Blob URLs that are not currently mounted in the DOM. */
export function pruneUnpinnedAssetUrls(): number {
  let pruned = 0;
  for (const [id, url] of urlCache.entries()) {
    if ((pinnedCounts.get(id) ?? 0) > 0) continue;
    URL.revokeObjectURL(url);
    urlCache.delete(id);
    pruned += 1;
  }
  for (const variant of ['canvas', 'thumb'] as const) {
    const cache = previewUrlCaches[variant];
    const pins = pinnedPreviewCounts[variant];
    for (const [id, url] of cache.entries()) {
      if ((pins.get(id) ?? 0) > 0) continue;
      URL.revokeObjectURL(url);
      cache.delete(id);
      pruned += 1;
    }
  }
  return pruned;
}

export function clearAssetUrlCache() {
  cacheEpoch += 1;
  pendingUrls.clear();
  pinnedCounts.clear();
  for (const url of urlCache.values()) URL.revokeObjectURL(url);
  urlCache.clear();
  for (const variant of ['canvas', 'thumb'] as const) {
    pendingPreviewUrls[variant].clear();
    pinnedPreviewCounts[variant].clear();
    for (const url of previewUrlCaches[variant].values()) URL.revokeObjectURL(url);
    previewUrlCaches[variant].clear();
  }
}

export { clearPersistentPreviewCache };

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      pruneUnpinnedAssetUrls();
    }
  });
}

if (typeof window !== 'undefined') {
  const tauriEvent = (window as unknown as {
    __TAURI__?: { event?: { listen?: (name: string, cb: () => void) => Promise<unknown> } };
  }).__TAURI__?.event;
  if (tauriEvent?.listen) {
    void tauriEvent.listen('app-hidden-to-tray', () => {
      pruneUnpinnedAssetUrls();
    }).catch(() => {});
  }
}

function loadImageElement(blob: Blob): Promise<{ width: number; height: number; image: HTMLImageElement; revoke: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      resolve({
        width: image.naturalWidth || 300,
        height: image.naturalHeight || 150,
        image,
        revoke: () => URL.revokeObjectURL(url),
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片无法解码，可能不是有效的图片文件'));
    };
    image.src = url;
  });
}

async function rasterizeImageToPng(blob: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const headerText = await blob.slice(0, 4096).text().catch(() => '');
  const { width, height, image, revoke } = await loadImageElement(blob);
  try {
    const target = computeSvgRasterDimensions(headerText, width, height, 4096);
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法转换 SVG 图片');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('SVG 图片转换失败'))), 'image/png');
    });
    return { blob: png, width: canvas.width, height: canvas.height };
  } finally {
    revoke();
  }
}

async function blobToBase64Raw(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToPngBlob(b64: string): Blob {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'image/png' });
}

async function tryConvertLegacyImageToPng(blob: Blob, name: string): Promise<Blob | null> {
  if (!isTauriRuntime() || blob.size === 0 || blob.size > 50 * 1024 * 1024) return null;
  try {
    const extOrMime = blob.type || name.split('.').pop() || '';
    const dataBase64 = await blobToBase64Raw(blob);
    const pngBase64 = await tauriInvoke<string | null>('convert_legacy_image_to_png_cmd', {
      dataBase64,
      nameHint: extOrMime,
    });
    if (!pngBase64) return null;
    return base64ToPngBlob(pngBase64);
  } catch {
    return null;
  }
}

export async function createAsset(
  blob: Blob,
  name = blob instanceof File ? blob.name : 'asset',
  options?: { targetPageId?: string },
): Promise<Asset> {
  let safeName = name || 'asset';
  const isSvg = /svg/i.test(blob.type) || safeName.toLowerCase().endsWith('.svg');
  let storedBlob = blob;
  let width: number;
  let height: number;
  if (isSvg) {
    const rasterized = await rasterizeImageToPng(blob);
    storedBlob = rasterized.blob;
    width = rasterized.width;
    height = rasterized.height;
  } else {
    try {
      const loaded = await loadImageElement(blob);
      width = loaded.width;
      height = loaded.height;
      loaded.revoke();
    } catch (firstErr) {
      const converted = await tryConvertLegacyImageToPng(blob, safeName);
      if (!converted) throw firstErr;
      storedBlob = converted;
      safeName = safeName.replace(/\.(?:emf|wmf|tiff?)$/i, '.png');
      const loaded = await loadImageElement(storedBlob);
      width = loaded.width;
      height = loaded.height;
      loaded.revoke();
    }
  }
  const resolvedMime = storedBlob.type || 'image/png';
  const plainSize = storedBlob.size;
  const lockCtx = activeAssetLockResolver?.(options?.targetPageId) ?? null;
  let payloadBlob: Blob = storedBlob;
  let ext = extractExtFromName(safeName, resolvedMime);
  let encrypted: EncryptedAssetEnvelope | undefined;
  if (lockCtx) {
    const plainBytes = new Uint8Array(await storedBlob.arrayBuffer());
    const enc = await encryptAssetBytes(plainBytes, lockCtx.lockTargetId, lockCtx.key);
    payloadBlob = new Blob([enc.cipherBytes.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    ext = 'enc';
    encrypted = enc.envelope;
  }
  const sha256 = await sha256BlobHex(payloadBlob);
  if (!encrypted) {
    const existing = await db.findAssetBySha256(sha256).catch(() => undefined);
    if (existing && !isAssetEncrypted(existing) && existing.naturalWidth > 0 && existing.naturalHeight > 0) {
      if (existing.storage === 'fs' && hasNativeAttachmentVault()) {
        await putVaultAttachment(sha256, existing.ext || ext, payloadBlob).catch(() => null);
      }
      return existing;
    }
  }

  let storage: Asset['storage'] = 'idb';
  let idbBlob: Blob = payloadBlob;
  if (hasNativeAttachmentVault()) {
    const saved = await putVaultAttachment(sha256, ext, payloadBlob).catch(() => null);
    if (saved) {
      storage = 'fs';
      idbBlob = new Blob([], { type: encrypted ? 'application/octet-stream' : resolvedMime });
    }
  }

  const asset: Asset = {
    id: uid('ast'),
    blob: idbBlob,
    mime: resolvedMime,
    name: name || 'image',
    naturalWidth: width,
    naturalHeight: height,
    createdAt: Date.now(),
    sha256,
    size: plainSize,
    ext,
    storage,
    ...(encrypted ? { encrypted } : {}),
  };
  await db.putAsset(asset);
  return asset;
}

export async function createFileAsset(
  blob: Blob,
  name: string,
  mime?: string,
  options?: { targetPageId?: string },
): Promise<Asset> {
  const resolvedName = name || 'attachment';
  const resolvedMime = mime || blob.type || 'application/octet-stream';
  const plainSize = blob.size;
  const lockCtx = activeAssetLockResolver?.(options?.targetPageId) ?? null;
  let payloadBlob: Blob = blob;
  let ext = extractExtFromName(resolvedName, resolvedMime);
  let encrypted: EncryptedAssetEnvelope | undefined;
  if (lockCtx) {
    const plainBytes = new Uint8Array(await blob.arrayBuffer());
    const enc = await encryptAssetBytes(plainBytes, lockCtx.lockTargetId, lockCtx.key);
    payloadBlob = new Blob([enc.cipherBytes.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    ext = 'enc';
    encrypted = enc.envelope;
  }
  const sha256 = await sha256BlobHex(payloadBlob);
  if (!encrypted) {
    const existing = await db.findAssetBySha256(sha256).catch(() => undefined);
    if (existing && !isAssetEncrypted(existing)) {
      if (existing.storage === 'fs' && hasNativeAttachmentVault()) {
        await putVaultAttachment(sha256, existing.ext || ext, payloadBlob).catch(() => null);
      }
      return existing;
    }
  }

  let storage: Asset['storage'] = 'idb';
  let storedBlob: Blob = payloadBlob;
  if (hasNativeAttachmentVault()) {
    const saved = await putVaultAttachment(sha256, ext, payloadBlob).catch(() => null);
    if (saved) {
      storage = 'fs';
      storedBlob = new Blob([], { type: encrypted ? 'application/octet-stream' : resolvedMime });
    }
  }

  const asset: Asset = {
    id: uid('ast'),
    blob: storedBlob,
    mime: resolvedMime,
    name: resolvedName,
    naturalWidth: 0,
    naturalHeight: 0,
    createdAt: Date.now(),
    sha256,
    size: plainSize,
    ext,
    storage,
    ...(encrypted ? { encrypted } : {}),
  };
  await db.putAsset(asset);
  return asset;
}

/**
 * Register a file that Rust has already copied directly into `attachments/` (0 bytes over IPC).
 * Returns `null` if the target page is encrypted so the caller falls back to AES-256-GCM encryption.
 */
export async function registerPreStagedFileAsset(params: {
  sha256: string;
  ext: string;
  size: number;
  name: string;
  mime?: string;
  targetPageId?: string;
}): Promise<Asset | null> {
  if (activeAssetLockResolver?.(params.targetPageId)) {
    return null;
  }
  const existing = await db.findAssetBySha256(params.sha256).catch(() => undefined);
  if (existing && !isAssetEncrypted(existing)) {
    return existing;
  }
  const resolvedMime = params.mime || 'application/octet-stream';
  const asset: Asset = {
    id: uid('ast'),
    blob: new Blob([], { type: resolvedMime }),
    mime: resolvedMime,
    name: params.name || 'attachment',
    naturalWidth: 0,
    naturalHeight: 0,
    createdAt: Date.now(),
    sha256: params.sha256,
    size: params.size,
    ext: params.ext,
    storage: 'fs',
  };
  await db.putAsset(asset);
  return asset;
}

/**
 * Register an image that Rust has already copied directly into `attachments/`
 * with zero-decode header dimensions (0 bytes over IPC).
 * Returns `null` if the target page is encrypted or dimensions are unavailable,
 * so the caller falls back to full client-side decode / AES-256-GCM encryption.
 */
export async function registerPreStagedImageAsset(params: {
  sha256: string;
  ext: string;
  size: number;
  width: number;
  height: number;
  name: string;
  mime?: string;
  targetPageId?: string;
}): Promise<Asset | null> {
  if (activeAssetLockResolver?.(params.targetPageId)) {
    return null;
  }
  if (!params.sha256 || !params.ext || !(params.width > 0) || !(params.height > 0)) {
    return null;
  }
  const existing = await db.findAssetBySha256(params.sha256).catch(() => undefined);
  if (existing && !isAssetEncrypted(existing) && existing.naturalWidth > 0 && existing.naturalHeight > 0) {
    return existing;
  }
  const resolvedMime = params.mime || 'image/png';
  const asset: Asset = {
    id: uid('ast'),
    blob: new Blob([], { type: resolvedMime }),
    mime: resolvedMime,
    name: params.name || 'image',
    naturalWidth: params.width,
    naturalHeight: params.height,
    createdAt: Date.now(),
    sha256: params.sha256,
    size: params.size,
    ext: params.ext,
    storage: 'fs',
  };
  await db.putAsset(asset);
  return asset;
}
export function rewriteBlockAssetIds(block: Block, remap: ReadonlyMap<string, string>): Block {
  if (remap.size === 0) return block;
  const rewriteHtml = (html: string): string => {
    if (!html || !html.includes('data-asset-id')) return html;
    return html.replace(/data-asset-id="([^"]+)"/g, (full, oldId: string) => {
      const next = remap.get(oldId);
      return next ? `data-asset-id="${next}"` : full;
    });
  };
  return {
    ...block,
    html: rewriteHtml(block.html),
    table: block.table
      ? { ...block.table, rows: block.table.rows.map((row) => row.map(rewriteHtml)) }
      : block.table,
    image: block.image && remap.has(block.image.assetId)
      ? { ...block.image, assetId: remap.get(block.image.assetId)! }
      : block.image,
    attachment: block.attachment && remap.has(block.attachment.assetId)
      ? { ...block.attachment, assetId: remap.get(block.attachment.assetId)! }
      : block.attachment,
  };
}

async function deleteVaultFileIfUnreferenced(sha256: string | undefined, ext: string | undefined, excludeAssetId: string): Promise<void> {
  if (!sha256 || !ext || !hasNativeAttachmentVault()) return;
  try {
    const allAssets = await db.listAssets();
    const stillUsed = allAssets.some((a) => a.id !== excludeAssetId && a.sha256 === sha256);
    if (!stillUsed) {
      await deleteVaultAttachment(sha256, ext).catch(() => {});
    }
  } catch {
    // Ignore best-effort cleanup errors
  }
}

/**
 * Encrypts plaintext assets belonging to a locked target with AES-256-GCM (.enc in vault).
 * If an asset is also referenced by pages outside this lock target (`sharedAssetIds`),
 * clones it into a new encrypted Asset and returns `oldId -> newId` remappings.
 */
export async function encryptAssetsForLock(
  assetIds: Iterable<string>,
  lockTargetId: string,
  key: CryptoKey,
  sharedAssetIds: ReadonlySet<string> = new Set(),
): Promise<Map<string, string>> {
  const remap = new Map<string, string>();
  const seen = new Set<string>();
  for (const assetId of assetIds) {
    if (!assetId || seen.has(assetId)) continue;
    seen.add(assetId);
    const asset = await db.getAsset(assetId);
    if (!asset) continue;
    if (isAssetEncrypted(asset) && asset.encrypted.lockTargetId === lockTargetId) continue;
    const plainBlob = await resolveAssetBlob(asset);
    if (!plainBlob) continue;
    const plainBytes = new Uint8Array(await plainBlob.arrayBuffer());
    const { cipherBytes, envelope } = await encryptAssetBytes(plainBytes, lockTargetId, key);
    const cipherBlob = new Blob([cipherBytes.buffer as ArrayBuffer], { type: 'application/octet-stream' });
    const cipherSha = await sha256BlobHex(cipherBlob);
    let storage: Asset['storage'] = 'idb';
    let storedBlob: Blob = cipherBlob;
    if (hasNativeAttachmentVault()) {
      const saved = await putVaultAttachment(cipherSha, 'enc', cipherBlob).catch(() => null);
      if (saved) {
        storage = 'fs';
        storedBlob = new Blob([], { type: 'application/octet-stream' });
      }
    }
    if (sharedAssetIds.has(assetId)) {
      const newId = uid('ast');
      const cloned: Asset = {
        ...asset,
        id: newId,
        blob: storedBlob,
        sha256: cipherSha,
        size: plainBytes.byteLength,
        ext: 'enc',
        storage,
        encrypted: envelope,
      };
      await db.putAsset(cloned);
      remap.set(assetId, newId);
    } else {
      const oldSha = asset.sha256;
      const oldExt = asset.ext || extractExtFromName(asset.name, asset.mime);
      const oldStorage = asset.storage;
      const updated: Asset = {
        ...asset,
        blob: storedBlob,
        sha256: cipherSha,
        size: plainBytes.byteLength,
        ext: 'enc',
        storage,
        encrypted: envelope,
      };
      await db.putAsset(updated);
      forgetAssetUrl(assetId);
      if (oldSha) {
        void deletePersistentPreviewForSha256(oldSha);
      }
      if (oldStorage === 'fs' && oldSha && oldSha !== cipherSha) {
        await deleteVaultFileIfUnreferenced(oldSha, oldExt, assetId);
      }
    }
  }
  return remap;
}

/** Decrypts assets belonging to `lockTargetId` back to plaintext when protection is removed. */
export async function decryptAssetsForUnlock(
  assetIds: Iterable<string>,
  lockTargetId: string,
  key: CryptoKey,
): Promise<void> {
  const seen = new Set<string>();
  for (const assetId of assetIds) {
    if (!assetId || seen.has(assetId)) continue;
    seen.add(assetId);
    const asset = await db.getAsset(assetId);
    if (!asset || !isAssetEncrypted(asset) || asset.encrypted.lockTargetId !== lockTargetId) continue;
    const rawBlob = await resolveRawAssetBlob(asset);
    if (!rawBlob) continue;
    let plainBytes: Uint8Array;
    try {
      plainBytes = await decryptAssetBytes(new Uint8Array(await rawBlob.arrayBuffer()), asset.encrypted, key);
    } catch {
      continue;
    }
    const plainBlob = new Blob([plainBytes.buffer as ArrayBuffer], { type: asset.mime || 'application/octet-stream' });
    const plainSha = await sha256BlobHex(plainBlob);
    const plainExt = extractExtFromName(asset.name, asset.mime);
    let storage: Asset['storage'] = 'idb';
    let storedBlob: Blob = plainBlob;
    if (hasNativeAttachmentVault()) {
      const saved = await putVaultAttachment(plainSha, plainExt, plainBlob).catch(() => null);
      if (saved) {
        storage = 'fs';
        storedBlob = new Blob([], { type: asset.mime || 'application/octet-stream' });
      }
    }
    const oldSha = asset.sha256;
    const oldExt = asset.ext || 'enc';
    const oldStorage = asset.storage;
    const updated: Asset = {
      ...asset,
      blob: storedBlob,
      sha256: plainSha,
      size: plainBytes.byteLength,
      ext: plainExt,
      storage,
    };
    delete updated.encrypted;
    await db.putAsset(updated);
    forgetAssetUrl(assetId);
    if (oldStorage === 'fs' && oldSha && oldSha !== plainSha) {
      await deleteVaultFileIfUnreferenced(oldSha, oldExt, assetId);
    }
  }
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const IMAGE_MAX_WIDTH = 560;

export function imageDataFor(asset: Asset, maxWidth = IMAGE_MAX_WIDTH): ImageData {
  const width = Math.max(120, Math.min(asset.naturalWidth, maxWidth));
  return {
    assetId: asset.id,
    naturalWidth: asset.naturalWidth,
    naturalHeight: asset.naturalHeight,
    width: Math.round(width),
    caption: '',
  };
}

export function imageHeight(data: ImageData, width: number): number {
  if (!data.naturalWidth) return Math.round(width * 0.66);
  const base = (width * data.naturalHeight) / data.naturalWidth;
  const crop = data.crop;
  if (!crop || crop.w <= 0) return Math.round(base);
  const rawHeight = Math.round(base * (crop.h / crop.w));
  return rawHeight;
}

/** Inline style that shows only the cropped part of the picture. */
export function cropStyle(data: ImageData, width: number): React.CSSProperties {
  const crop = data.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const scaled = width / Math.max(0.05, crop.w);
  return {
    width: scaled,
    marginLeft: -(width * crop.x) / Math.max(0.05, crop.w),
    marginTop: -(width * crop.y) / Math.max(0.05, crop.w),
  };
}

/** Images reach the clipboard as one of a handful of MIME types. */
export function imageBlobFromClipboard(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of Array.from(data.files ?? [])) {
    if (file.type.startsWith('image/')) return file;
  }
  return null;
}

export function imageFilesFrom(data: DataTransfer | null): File[] {
  if (!data) return [];
  return Array.from(data.files ?? []).filter((file) => file.type.startsWith('image/'));
}

/** Chrome only accepts PNG on the image clipboard; convert other formats. */
async function toPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((png) => {
      canvas.width = 0;
      canvas.height = 0;
      if (png) resolve(png);
      else reject(new Error('图片转换失败'));
    }, 'image/png');
  });
}

export interface CopiedImageMeta {
  size: number;
  type: string;
  assetId?: string;
}

/** Put an image Blob on the OS clipboard as PNG and record metadata for same-app paste matching. */
export async function copyImageBlobToClipboard(blob: Blob, assetId?: string): Promise<boolean> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false;
  const png = await toPngBlob(blob);
  if (typeof window !== 'undefined') {
    (window as unknown as { __mynoteCopiedImageMeta?: CopiedImageMeta }).__mynoteCopiedImageMeta = {
      size: png.size,
      type: 'image/png',
      assetId,
    };
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  return true;
}

/** Put an image block's bytes on the OS clipboard (Word / WeChat / other tabs). */
export async function copyImageAssetToClipboard(assetId: string): Promise<boolean> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false;
  const asset = await db.getAsset(assetId);
  const blob = await resolveAssetBlob(asset);
  if (!blob) return false;
  return copyImageBlobToClipboard(blob, assetId);
}
