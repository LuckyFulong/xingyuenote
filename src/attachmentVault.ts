import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, tauriInvoke } from './platform.ts';

export interface VaultPutResult {
  path: string;
  size: number;
  deduplicated: boolean;
}

export interface VaultInfo {
  rootDir: string;
  dataDir?: string;
  isCustom?: boolean;
  isLegacyDefault?: boolean;
  canMigrateToAppDir?: boolean;
  appDirPath?: string;
  cloudSyncWarning?: string | null;
  fileCount: number;
  totalBytes: number;
}

export interface BinaryTransferResult {
  status: number;
  ok: boolean;
  bytes: number;
  headers?: Record<string, string>;
}

const MIME_TO_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/zip': 'zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/opus': 'opus',
};

const EXT_TO_AUDIO_MIME: Record<string, string> = {
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  opus: 'audio/opus',
  amr: 'audio/amr',
  '3gp': 'audio/3gpp',
};

const EXT_TO_MIME: Record<string, string> = {
  ...EXT_TO_AUDIO_MIME,
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  mp4: 'video/mp4',
};

export function inferAttachmentMime(nameOrExt: string, mime?: string): string {
  const cleanMime = (mime || '').split(';')[0].trim().toLowerCase();
  if (cleanMime && cleanMime !== 'application/octet-stream') {
    if (cleanMime === 'audio/x-m4a' || cleanMime === 'audio/m4a') return 'audio/mp4';
    return cleanMime;
  }
  const ext = nameOrExt.includes('.')
    ? nameOrExt.split('.').pop()?.toLowerCase() ?? ''
    : nameOrExt.toLowerCase();
  return EXT_TO_MIME[ext] || 'application/octet-stream';
}

export function inferAudioMime(nameOrExt: string, mime?: string): string {
  const cleanMime = (mime || '').split(';')[0].trim().toLowerCase();
  if (cleanMime && cleanMime !== 'application/octet-stream') {
    if (cleanMime === 'audio/x-m4a' || cleanMime === 'audio/m4a') return 'audio/mp4';
    return cleanMime;
  }
  const ext = nameOrExt.includes('.')
    ? nameOrExt.split('.').pop()?.toLowerCase() ?? ''
    : nameOrExt.toLowerCase();
  return EXT_TO_AUDIO_MIME[ext] || 'application/octet-stream';
}

const SEARCHABLE_TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'xml', 'yml', 'yaml', 'ini', 'toml',
]);
const MAX_EXTRACTED_TEXT_CHARS = 50_000;
const MAX_EXTRACTED_READ_BYTES = 256 * 1024;

export function extractExtFromName(name: string, mime?: string): string {
  const dot = name.lastIndexOf('.');
  if (dot >= 0 && dot < name.length - 1) {
    const raw = name.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, '').toLowerCase().slice(0, 12);
    if (raw) return raw;
  }
  const normalizedMime = (mime ?? '').split(';')[0].trim().toLowerCase();
  if (normalizedMime && MIME_TO_EXT[normalizedMime]) {
    return MIME_TO_EXT[normalizedMime];
  }
  return 'bin';
}

function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunk)));
  }
  return btoa(parts.join(''));
}

async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error ?? new Error('读取附件数据失败'));
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.readAsDataURL(blob);
    });
  }
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function hasNativeAttachmentVault(): boolean {
  if (isTauriRuntime()) return true;
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    return Boolean(plugin && typeof plugin.vaultPutAttachment === 'function' && typeof plugin.vaultGetAttachment === 'function');
  }
  return false;
}

export async function putVaultAttachment(sha256: string, ext: string, blob: Blob): Promise<VaultPutResult | null> {
  if (!hasNativeAttachmentVault()) return null;
  const base64Data = await blobToBase64(blob);
  if (isTauriRuntime()) {
    return tauriInvoke<VaultPutResult>('vault_put_attachment', { sha256, ext, base64Data });
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.vaultPutAttachment) {
    return plugin.vaultPutAttachment({ sha256, ext, base64Data });
  }
  return null;
}

export async function getVaultAttachmentBlob(sha256: string, ext: string, mime?: string): Promise<Blob | null> {
  if (!hasNativeAttachmentVault()) return null;
  let base64Data: string | null = null;
  if (isTauriRuntime()) {
    base64Data = await tauriInvoke<string | null>('vault_get_attachment', { sha256, ext });
  } else {
    const plugin = getMynoteNativePlugin();
    if (plugin?.vaultGetAttachment) {
      const res = await plugin.vaultGetAttachment({ sha256, ext });
      base64Data = res?.base64Data ?? null;
    }
  }
  if (!base64Data) return null;
  const bytes = base64ToUint8Array(base64Data);
  return new Blob([bytes.buffer as ArrayBuffer], { type: inferAttachmentMime(ext, mime) });
}

export async function hasVaultAttachment(sha256: string, ext: string): Promise<boolean> {
  if (!hasNativeAttachmentVault()) return false;
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>('vault_has_attachment', { sha256, ext }).catch(() => false);
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.vaultHasAttachment) {
    const res = await plugin.vaultHasAttachment({ sha256, ext }).catch(() => ({ exists: false }));
    return Boolean(res?.exists);
  }
  return false;
}

export async function deleteVaultAttachment(sha256: string, ext: string): Promise<boolean> {
  if (!hasNativeAttachmentVault()) return false;
  if (isTauriRuntime()) {
    return tauriInvoke<boolean>('vault_delete_attachment', { sha256, ext }).catch(() => false);
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.vaultDeleteAttachment) {
    const res = await plugin.vaultDeleteAttachment({ sha256, ext }).catch(() => ({ deleted: false }));
    return Boolean(res?.deleted);
  }
  return false;
}

export async function openVaultAttachment(
  sha256: string,
  ext: string,
  displayName: string,
  mime?: string,
  share = false,
): Promise<boolean> {
  if (!hasNativeAttachmentVault()) return false;
  if (isTauriRuntime()) {
    await tauriInvoke<string>('vault_open_attachment', { sha256, ext, displayName });
    return true;
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.vaultOpenAttachment) {
    await plugin.vaultOpenAttachment({
      sha256,
      ext,
      displayName,
      mimeType: mime || 'application/octet-stream',
      share,
    });
    return true;
  }
  return false;
}

export async function openRawBlobWithNativeApp(
  filename: string,
  mime: string,
  blob: Blob,
  share = false,
): Promise<boolean> {
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    if (plugin?.openFile) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await plugin.openFile({
        filename,
        mimeType: mime || blob.type || 'application/octet-stream',
        base64Data: bytesToBase64(bytes),
        share,
      });
      return true;
    }
  }
  return false;
}

export async function getVaultInfo(): Promise<VaultInfo | null> {
  if (!hasNativeAttachmentVault()) return null;
  if (isTauriRuntime()) {
    return tauriInvoke<VaultInfo>('vault_get_info').catch(() => null);
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.vaultGetInfo) {
    return plugin.vaultGetInfo().catch(() => null);
  }
  return null;
}

export async function openVaultDirectory(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  await tauriInvoke<string>('vault_open_dir');
  return true;
}

export async function setVaultDataDir(newDir: string | null, migrate = true): Promise<VaultInfo> {
  if (!isTauriRuntime()) {
    throw new Error('仅桌面客户端支持更改本地笔记库目录');
  }
  return tauriInvoke<VaultInfo>('vault_set_data_dir', { newDir, migrate });
}

export async function exportVaultAttachmentToDownloads(
  sha256: string,
  ext: string,
  displayName: string,
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<string>('vault_export_attachment', { sha256, ext, displayName });
}

export async function uploadVaultFileNative(
  url: string,
  headers: Record<string, string>,
  sha256: string,
  ext: string,
  method: 'PUT' | 'POST' = 'PUT',
): Promise<BinaryTransferResult | null> {
  if (isTauriRuntime()) {
    return tauriInvoke<BinaryTransferResult>('webdav_upload_file', {
      url,
      method,
      headers,
      sha256,
      ext,
    });
  }
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    if (plugin?.webdavUploadFile) {
      return plugin.webdavUploadFile({ url, method, headers, sha256, ext });
    }
  }
  return null;
}

export async function downloadVaultFileNative(
  url: string,
  headers: Record<string, string>,
  sha256: string,
  ext: string,
): Promise<BinaryTransferResult | null> {
  if (isTauriRuntime()) {
    return tauriInvoke<BinaryTransferResult>('webdav_download_file', {
      url,
      headers,
      sha256,
      ext,
    });
  }
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    if (plugin?.webdavDownloadFile) {
      return plugin.webdavDownloadFile({ url, headers, sha256, ext });
    }
  }
  return null;
}

export async function extractSearchableAttachmentText(
  blob: Blob,
  name: string,
  mime?: string,
): Promise<string | undefined> {
  const ext = extractExtFromName(name, mime);
  const lowerMime = (mime || blob.type || '').toLowerCase();
  if (!lowerMime.startsWith('text/') && !SEARCHABLE_TEXT_EXTS.has(ext)) {
    return undefined;
  }
  try {
    const slice = blob.size > MAX_EXTRACTED_READ_BYTES ? blob.slice(0, MAX_EXTRACTED_READ_BYTES) : blob;
    const raw = await slice.text();
    const cleaned = raw.replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return undefined;
    return cleaned.slice(0, MAX_EXTRACTED_TEXT_CHARS);
  } catch {
    return undefined;
  }
}
