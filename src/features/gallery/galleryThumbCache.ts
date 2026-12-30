import { getAssetPreviewUrl, peekCachedAssetPreviewUrl, pruneUnpinnedAssetUrls } from '../../assets';

/**
 * Gallery thumbnail facade backed by the shared persistent two-tier preview cache
 * (`thumb` tier: max 480px long edge WebP, cached across restarts in Cache Storage
 * for non-encrypted assets and kept memory-only for encrypted assets).
 */
export function getCachedThumbnailUrl(assetId: string): string | null {
  return peekCachedAssetPreviewUrl(assetId, 'thumb');
}

export function requestThumbnailUrl(assetId: string): Promise<string | null> {
  return getAssetPreviewUrl(assetId, 'thumb');
}

export function clearGalleryThumbCache(): void {
  pruneUnpinnedAssetUrls();
}
