import { createFileAsset, getAssetUrl, resolveAssetBlob } from './assets';
import {
  exportVaultAttachmentToDownloads,
  extractExtFromName,
  openRawBlobWithNativeApp,
  openVaultAttachment,
} from './attachmentVault';
import { getAsset } from './db';
import { isAudioAttachment } from './features/audio/audioRecorder';
import {
  attachmentExtLabel,
  buildInlineAttachmentHtml,
  classifyAttachmentFileKind,
  normalizeAttachmentSize,
  normalizeAttachmentVariant,
  normalizeInlineAttachmentElement,
  readInlineAttachmentPayload,
  type AttachmentFileKind,
  type InlineAttachmentPayload,
} from './inlineAttachmentDom';
import { isCapacitorRuntime, isNativeShell, isTauriRuntime } from './platform';
import { isAssetEncrypted } from './security';
import { useStore } from './store';
import type { AttachmentSize, AttachmentVariant } from './types';

export {
  attachmentExtLabel,
  buildInlineAttachmentHtml,
  classifyAttachmentFileKind,
  normalizeAttachmentSize,
  normalizeAttachmentVariant,
  normalizeInlineAttachmentElement,
  readInlineAttachmentPayload,
  type AttachmentFileKind,
  type InlineAttachmentPayload,
};

export interface AttachmentPreviewPayload {
  mode: 'pdf' | 'text';
  url?: string;
  text?: string;
}

const TEXT_PREVIEW_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'log', 'xml', 'yml', 'yaml']);

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  if (limit < 5) return false;
  for (let i = 0; i <= limit - 5; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export function isPreviewableAttachment(name: string, mime: string): 'pdf' | 'text' | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const lowerMime = (mime || '').toLowerCase();
  if (lowerMime === 'application/pdf' && (ext === 'pdf' || !ext)) return 'pdf';
  if (ext === 'pdf' && (!lowerMime || lowerMime === 'application/octet-stream')) return 'pdf';
  if (lowerMime.startsWith('text/') || TEXT_PREVIEW_EXTS.has(ext)) {
    return 'text';
  }
  return null;
}

export async function loadAttachmentPreview(att: {
  assetId: string;
  name: string;
  mime: string;
}): Promise<AttachmentPreviewPayload | null> {
  const canPreview = isPreviewableAttachment(att.name, att.mime);
  if (!canPreview) return null;
  const asset = await getAsset(att.assetId);
  const blob = await resolveAssetBlob(asset);
  if (!asset || !blob) {
    useStore.getState().notify('附件数据缺失或不可用');
    return null;
  }
  if (canPreview === 'pdf') {
    const blobMime = (blob.type || asset.mime || '').toLowerCase();
    if (blobMime && blobMime !== 'application/pdf' && blobMime !== 'application/octet-stream') {
      useStore.getState().notify('附件内容类型与 PDF 扩展名不一致，已阻止内嵌预览；请使用下载或系统打开查看');
      return null;
    }
    const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
    if (!hasPdfMagicHeader(head)) {
      useStore.getState().notify('文件缺少有效的 PDF 文件头（%PDF-），已阻止内嵌预览；请使用下载查看');
      return null;
    }
    const safePdfBlob = new Blob([blob], { type: 'application/pdf' });
    const url = URL.createObjectURL(safePdfBlob);
    return { mode: 'pdf', url };
  }
  const text = (await blob.text()).slice(0, 200_000);
  return { mode: 'text', text };
}

export async function openAttachmentNative(att: {
  assetId: string;
  name: string;
  mime: string;
}): Promise<void> {
  const asset = await getAsset(att.assetId);
  if (!asset) {
    useStore.getState().notify('附件数据缺失或不可用');
    return;
  }
  try {
    if (asset.storage === 'fs' && asset.sha256 && !isAssetEncrypted(asset)) {
      const opened = await openVaultAttachment(
        asset.sha256,
        asset.ext || extractExtFromName(att.name, att.mime),
        att.name || asset.name || 'attachment',
        att.mime || asset.mime,
      );
      if (opened) return;
    }
    const blob = await resolveAssetBlob(asset);
    if (!blob) {
      useStore.getState().notify('附件数据缺失或尚未从云端下载');
      return;
    }
    const openedRaw = await openRawBlobWithNativeApp(att.name || 'attachment', att.mime || blob.type, blob);
    if (!openedRaw) {
      await downloadAttachment(att);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    useStore.getState().notify(`打开附件失败：${msg}`);
  }
}

export async function downloadAttachment(att: {
  assetId: string;
  name: string;
  mime: string;
}): Promise<void> {
  try {
    const asset = await getAsset(att.assetId);
    if (asset?.storage === 'fs' && asset.sha256 && !isAssetEncrypted(asset) && isTauriRuntime()) {
      const savedPath = await exportVaultAttachmentToDownloads(
        asset.sha256,
        asset.ext || extractExtFromName(att.name, att.mime),
        att.name || asset.name || 'attachment',
      );
      if (savedPath) {
        useStore.getState().notify(`已保存到：${savedPath}`);
        return;
      }
    }
    const blob = await resolveAssetBlob(asset);
    if (blob) {
      const { downloadBlob } = await import('./utils');
      const savedPath = await downloadBlob(att.name || 'attachment', blob);
      if (savedPath) {
        useStore.getState().notify(`已保存到：${savedPath}`);
      } else if (isCapacitorRuntime()) {
        useStore.getState().notify(`已保存到 Download/XingYueNote/${att.name || 'attachment'}`);
      }
      return;
    }
    const url = await getAssetUrl(att.assetId);
    if (!url) {
      useStore.getState().notify('附件数据缺失或不可用');
      return;
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = att.name || 'attachment';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    useStore.getState().notify(`下载附件失败：${msg}`);
  }
}

export function isInsideTableCell(el: HTMLElement | null, range?: Range | null): boolean {
  if (!el) return false;
  if (el.classList.contains('cell-editable') || el.closest('td, th')) return true;
  if (range) {
    const node = range.startContainer;
    const hostEl = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (hostEl?.closest('td, th')) return true;
  }
  return false;
}

/**
 * Insert a non-audio file directly into a `.block-editable` or `.cell-editable` at the caret (or end).
 */
export async function insertInlineAttachmentIntoEditable(
  editable: HTMLElement,
  file: File,
  options?: {
    pageId?: string;
    range?: Range | null;
    variant?: AttachmentVariant;
    sizePreset?: AttachmentSize;
  },
): Promise<boolean> {
  const state = useStore.getState();
  if (state.demoMode) return false;

  const targetPageId = options?.pageId ?? state.currentPageId ?? undefined;
  let asset;
  try {
    asset = await createFileAsset(file, file.name || 'attachment', file.type || 'application/octet-stream', {
      targetPageId,
    });
  } catch (error) {
    state.notify(error instanceof Error ? error.message : '插入附件失败');
    return false;
  }

  const sel = window.getSelection();
  let range: Range | null = options?.range && editable.contains(options.range.startContainer)
    ? options.range.cloneRange()
    : null;
  if (!range && sel && sel.rangeCount > 0 && editable.contains(sel.getRangeAt(0).startContainer)) {
    range = sel.getRangeAt(0).cloneRange();
  }

  const variant = options?.variant ?? 'chip';
  const sizePreset = options?.sizePreset ?? 'sm';

  const span = document.createElement('span');
  span.setAttribute('data-asset-id', asset.id);
  span.setAttribute('data-file-name', file.name || asset.name || 'attachment');
  span.setAttribute('data-file-size', String(file.size || asset.size || 0));
  span.setAttribute('data-file-mime', asset.mime || file.type || 'application/octet-stream');
  span.setAttribute('data-att-variant', variant);
  span.setAttribute('data-att-size', sizePreset);
  normalizeInlineAttachmentElement(span);

  state.pushSnapshot('insert');

  const trailingSpace = document.createTextNode('\u00A0');
  if (range) {
    range.deleteContents();
    range.insertNode(trailingSpace);
    range.insertNode(span);
    const nextRange = document.createRange();
    nextRange.setStartAfter(trailingSpace);
    nextRange.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(nextRange);
  } else {
    const targetParent = editable.classList.contains('cell-editable')
      ? editable
      : (editable.lastElementChild && /^(P|DIV|LI|TD|TH)$/.test(editable.lastElementChild.tagName)
        ? editable.lastElementChild
        : editable);
    targetParent.appendChild(span);
    targetParent.appendChild(trailingSpace);
  }

  editable.dispatchEvent(new Event('input', { bubbles: true }));
  state.notify(`已插入行内附件「${file.name || asset.name}」`);
  return true;
}

/**
 * Smart attachment insertion router:
 * - Non-audio file while caret/target is inside a TextBlock or Table cell -> inline attachment (default chip)
 * - Audio file or blank canvas drop -> standalone AttachmentBlock
 */
export async function insertAttachmentSmart(
  pageId: string,
  x: number,
  y: number,
  file: File,
  options?: {
    targetEditable?: HTMLElement | null;
    range?: Range | null;
    forceStandalone?: boolean;
  },
): Promise<boolean> {
  const isAudio = isAudioAttachment(file.name, file.type);
  if (!isAudio && !options?.forceStandalone) {
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const editable = options?.targetEditable
      ?? activeEl?.closest<HTMLElement>('.cell-editable, .block-editable')
      ?? null;
    if (editable && editable.isConnected) {
      return insertInlineAttachmentIntoEditable(editable, file, {
        pageId,
        range: options?.range,
      });
    }
  }
  const id = await useStore.getState().addAttachmentBlock(
    pageId,
    x,
    y,
    file,
    file.name || 'attachment',
    file.type || 'application/octet-stream',
  );
  return Boolean(id);
}

export function canPreviewAttachmentInline(name: string, mime: string): boolean {
  const mode = isPreviewableAttachment(name, mime);
  if (!mode) return false;
  if (mode === 'pdf' && isNativeShell()) return false;
  return true;
}
