import { createAsset, imageDataFor, resolveAssetBlob } from '../../assets';
import * as db from '../../db';
import { isTauriRuntime, tauriInvoke } from '../../platform';
import { useStore } from '../../store';
import type { Block, ImageData } from '../../types';
import { uid } from '../../utils';

const LEGACY_PDF_CAPTION_RE = /\s·\s第\s*(\d+)\s*页$/;

/** Identifies whether an ImageData came from PDF printout expansion (including legacy notes). */
export function isPdfPrintoutImage(image?: ImageData | null): boolean {
  if (!image) return false;
  if (image.source?.kind === 'pdf-printout') return true;
  return LEGACY_PDF_CAPTION_RE.test((image.caption || '').trim());
}

/** Extracts PDF page number when known from structured metadata or legacy caption. */
export function getPdfPrintoutPageNumber(image?: ImageData | null): number | null {
  if (!image) return null;
  if (image.source?.kind === 'pdf-printout' && Number.isFinite(image.source.pageNumber)) {
    return image.source.pageNumber;
  }
  const match = (image.caption || '').trim().match(LEGACY_PDF_CAPTION_RE);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : null;
}

export interface RenderedPdfPage {
  pageNumber: number;
  width: number;
  height: number;
  pngBase64: string;
}

export const PDF_PRINTOUT_MAX_BATCH = 30;

export function isPdfAttachment(name: string, mime?: string): boolean {
  const m = (mime || '').toLowerCase();
  if (m === 'application/pdf' || m.endsWith('/pdf')) return true;
  return /\.pdf$/i.test(name.trim());
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('读取 PDF 文件数据失败'));
    reader.readAsDataURL(blob);
  });
}

function base64ToPngBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'image/png' });
}

export async function loadPdfAssetBase64(assetId: string): Promise<string> {
  const asset = await db.getAsset(assetId);
  const blob = await resolveAssetBlob(asset);
  if (!blob) {
    throw new Error('找不到该 PDF 附件数据，可能尚未同步完成');
  }
  if (blob.size > 32 * 1024 * 1024) {
    throw new Error('PDF 文件超过 32MB，暂不支持直接展开到页面');
  }
  return blobToBase64(blob);
}

export async function getPdfPageCount(base64Pdf: string): Promise<number> {
  if (!isTauriRuntime()) {
    throw new Error('PDF 展开到页面仅支持桌面端使用');
  }
  return tauriInvoke<number>('pdf_get_page_count', { base64Pdf });
}

export async function expandPdfPagesToCanvas(params: {
  assetId: string;
  fileName: string;
  pageId: string;
  anchorX: number;
  anchorY: number;
  startPage: number;
  endPage: number;
  maxWidth: number;
  base64Pdf?: string;
}): Promise<number> {
  if (!isTauriRuntime()) {
    throw new Error('PDF 展开到页面仅支持桌面端使用');
  }

  const base64Pdf = params.base64Pdf || await loadPdfAssetBase64(params.assetId);
  const rendered = await tauriInvoke<RenderedPdfPage[]>('pdf_render_pages', {
    base64Pdf,
    startPage: params.startPage,
    endPage: params.endPage,
    maxWidth: params.maxWidth,
  });

  if (!rendered || rendered.length === 0) {
    throw new Error('未能渲染出任何 PDF 页面');
  }

  const stem = params.fileName.replace(/\.pdf$/i, '').trim() || 'PDF';
  const createdAssets = [];
  for (const item of rendered) {
    const pngBlob = base64ToPngBlob(item.pngBase64);
    const asset = await createAsset(pngBlob, `${stem}_P${item.pageNumber}.png`, {
      targetPageId: params.pageId,
    });
    createdAssets.push({ asset, item });
  }

  const state = useStore.getState();
  state.pushSnapshot('insert');
  const pageBlocks = state.blocks.filter((b) => b.pageId === params.pageId);
  let nextZ = pageBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 1;
  const x = Math.max(24, Math.round(params.anchorX));
  let curY = Math.max(24, Math.round(params.anchorY));
  const now = Date.now();
  const newBlocks: Block[] = [];

  for (const { asset, item } of createdAssets) {
    const baseImg = imageDataFor(asset);
    const displayW = Math.min(680, Math.max(360, item.width));
    const ratio = item.width > 0 ? item.height / item.width : 1.414;
    const displayH = Math.max(120, Math.round(displayW * ratio));

    const block: Block = {
      id: uid('blk'),
      pageId: params.pageId,
      type: 'image',
      x,
      y: curY,
      width: displayW,
      height: displayH,
      html: '',
      table: null,
      image: {
        ...baseImg,
        width: displayW,
        caption: `${stem} · 第 ${item.pageNumber} 页`,
        source: {
          kind: 'pdf-printout',
          pdfAssetId: params.assetId,
          pdfName: params.fileName,
          pageNumber: item.pageNumber,
        },
      },
      z: nextZ++,
      bg: null,
      updatedAt: now,
    };
    newBlocks.push(block);
    curY += displayH + 18;
  }

  const latestBlocks = useStore.getState().blocks;
  useStore.setState({
    blocks: [...latestBlocks, ...newBlocks],
    selection: newBlocks.map((b) => b.id),
  });
  for (const blk of newBlocks) {
    db.persistPut('blocks', blk);
  }

  return newBlocks.length;
}
