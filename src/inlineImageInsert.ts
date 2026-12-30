import { acquireAssetPreviewUrl, createAsset, releaseAssetPreviewUrl } from './assets';
import { deleteAsset } from './db';
import { useStore } from './store';

function measureBlobSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const nw = img.naturalWidth || 420;
      const nh = img.naturalHeight || 280;
      const width = Math.min(480, Math.max(80, nw));
      const height = Math.max(40, Math.round((width * nh) / Math.max(1, nw)));
      resolve({ width, height });
    };
    img.onerror = () => resolve({ width: 420, height: 280 });
    img.src = url;
  });
}

/**
 * Unified desktop image insertion channel:
 * inserts as an inline <img> inside a TextBlock (never a standalone ImageBlock),
 * so every image supports the 4-corner resize handles and 90° rotation.
 */
export async function insertInlineImageDesktop(
  pageId: string,
  x: number,
  y: number,
  file: File,
  options?: { targetEditable?: HTMLElement | null; forceNewBlock?: boolean },
): Promise<boolean> {
  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const editable = options?.forceNewBlock
    ? null
    : (options?.targetEditable ?? activeEl?.closest<HTMLElement>('.block-editable') ?? null);

  if (editable && editable.isConnected) {
    window.dispatchEvent(new CustomEvent('mynote:inline-image', {
      detail: { element: editable, file },
    }));
    return true;
  }

  let assetId = '';
  let acquired = false;
  try {
    const asset = await createAsset(file, file.name || 'image.png');
    assetId = asset.id;
    const url = await acquireAssetPreviewUrl(asset.id, 'canvas');
    if (!url) {
      await deleteAsset(asset.id).catch(() => {});
      return false;
    }
    acquired = true;
    const width = asset.naturalWidth > 0
      ? Math.min(480, Math.max(80, asset.naturalWidth))
      : (await measureBlobSize(url)).width;
    const html = `<p><img data-asset-id="${asset.id}" src="${url}" width="${width}" style="width:${width}px;height:auto" alt=""></p>`;
    const pageBlocks = useStore.getState().blocks.filter((b) => b.pageId === pageId);
    let targetX = x;
    let targetY = y;
    let guard = 0;
    while (guard < 24 && pageBlocks.some((b) => Math.abs(b.x - targetX) < 8 && Math.abs(b.y - targetY) < 8)) {
      targetX += 28;
      targetY += 28;
      guard += 1;
    }
    const blockId = useStore.getState().addTextBlock(pageId, targetX, targetY, html, { focus: false, width: Math.max(320, width + 32) });
    if (!blockId) {
      releaseAssetPreviewUrl(asset.id, 'canvas');
      acquired = false;
      await deleteAsset(asset.id).catch(() => {});
      return false;
    }
    // TextBlock.hydrateImages pins the preview URL once mounted; release our temporary ref.
    releaseAssetPreviewUrl(asset.id, 'canvas');
    acquired = false;
    useStore.getState().notify('图片已插入文本框（点击可缩放或旋转）');
    return true;
  } catch (error) {
    if (acquired && assetId) releaseAssetPreviewUrl(assetId, 'canvas');
    if (assetId) await deleteAsset(assetId).catch(() => {});
    useStore.getState().notify(error instanceof Error ? error.message : '插入图片失败');
    return false;
  }
}
