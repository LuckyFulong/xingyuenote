import type { AttachmentSize, AttachmentVariant, AudioAttachmentMeta, AudioMarker } from './types';

export type AttachmentFileKind = 'pdf' | 'xls' | 'doc' | 'zip' | 'code' | 'audio' | 'file';

export interface InlineAttachmentPayload {
  assetId: string;
  name: string;
  size: number;
  mime: string;
  variant?: AttachmentVariant;
  sizePreset?: AttachmentSize;
  audio?: AudioAttachmentMeta;
}

const VALID_SIZES = new Set<AttachmentSize>(['sm', 'md', 'lg']);
const AUDIO_EXT_SET = new Set(['m4a', 'webm', 'mp3', 'wav', 'ogg', 'aac', 'flac', 'opus', 'amr', '3gp']);
const AUDIO_EXT_STRIP_RE = /\.(m4a|webm|mp3|wav|ogg|aac|flac|opus|amr|3gp)$/i;

export function normalizeAttachmentVariant(
  raw: string | null | undefined,
  fallback: AttachmentVariant = 'chip',
): AttachmentVariant {
  if (raw === 'card') return 'card';
  // Legacy 'icon' variant gracefully normalizes to 'chip'
  if (raw === 'chip' || raw === 'icon') return 'chip';
  return fallback;
}

export function normalizeAttachmentSize(
  raw: string | null | undefined,
  fallback: AttachmentSize = 'sm',
): AttachmentSize {
  if (raw && VALID_SIZES.has(raw as AttachmentSize)) return raw as AttachmentSize;
  return fallback;
}

export function classifyAttachmentFileKind(name: string, mime: string): AttachmentFileKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const lowerMime = (mime || '').toLowerCase();
  if (AUDIO_EXT_SET.has(ext) || lowerMime.startsWith('audio/')) return 'audio';
  if (ext === 'pdf' || lowerMime.includes('pdf')) return 'pdf';
  if (['xls', 'xlsx', 'csv', 'ods'].includes(ext) || lowerMime.includes('spreadsheet')) return 'xls';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(ext) || lowerMime.includes('zip')) return 'zip';
  if (
    ['js', 'ts', 'tsx', 'jsx', 'py', 'json', 'html', 'css', 'xml', 'yml', 'yaml', 'rs', 'go', 'java', 'c', 'cpp', 'sh', 'sql'].includes(ext)
  ) {
    return 'code';
  }
  if (
    ['doc', 'docx', 'txt', 'md', 'markdown', 'rtf', 'ppt', 'pptx'].includes(ext)
    || lowerMime.startsWith('text/')
    || lowerMime.includes('word')
  ) {
    return 'doc';
  }
  return 'file';
}

export function attachmentExtLabel(name: string): string {
  const parts = (name || '').split('.');
  if (parts.length < 2) return 'FILE';
  return (parts.pop() || 'FILE').toUpperCase().slice(0, 6);
}

export function formatInlineFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatInlineAudioDuration(sec?: number): string {
  if (!Number.isFinite(sec) || !sec || sec <= 0) return '';
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function sanitizeAudioMeta(audio?: AudioAttachmentMeta | null): AudioAttachmentMeta | undefined {
  if (!audio || typeof audio !== 'object') return undefined;
  const out: AudioAttachmentMeta = {};
  if (typeof audio.durationSec === 'number' && Number.isFinite(audio.durationSec) && audio.durationSec > 0) {
    out.durationSec = Math.round(audio.durationSec * 100) / 100;
  }
  if (typeof audio.note === 'string' && audio.note.trim()) {
    out.note = audio.note.trim().slice(0, 2000);
  }
  if (Array.isArray(audio.markers) && audio.markers.length > 0) {
    const cleanMarkers: AudioMarker[] = [];
    for (const raw of audio.markers.slice(0, 200)) {
      if (!raw || typeof raw !== 'object') continue;
      const timeSec = typeof raw.timeSec === 'number' && Number.isFinite(raw.timeSec) && raw.timeSec >= 0
        ? Math.round(raw.timeSec * 100) / 100
        : 0;
      const label = typeof raw.label === 'string' ? raw.label.slice(0, 500) : '';
      const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : `m_${cleanMarkers.length}`;
      cleanMarkers.push({ id, timeSec, label });
    }
    if (cleanMarkers.length > 0) out.markers = cleanMarkers;
  }
  if (out.durationSec === undefined && out.note === undefined && out.markers === undefined) {
    return undefined;
  }
  return out;
}

export function encodeAudioMetaAttr(audio?: AudioAttachmentMeta | null): string {
  const clean = sanitizeAudioMeta(audio);
  if (!clean) return '';
  try {
    return JSON.stringify(clean);
  } catch {
    return '';
  }
}

export function decodeAudioMetaAttr(raw?: string | null): AudioAttachmentMeta | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as AudioAttachmentMeta;
    return sanitizeAudioMeta(parsed);
  } catch {
    return undefined;
  }
}

function displayAudioTitle(name: string): string {
  const stripped = name.replace(AUDIO_EXT_STRIP_RE, '').trim();
  return stripped || name;
}

function audioBadgeLabel(audio?: AudioAttachmentMeta): string {
  if (!audio) return '';
  const markerCount = audio.markers?.length ?? 0;
  const hasNote = Boolean(audio.note?.trim());
  if (markerCount > 0) return `${markerCount}标`;
  if (hasNote) return '注';
  return '';
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Normalize an inline attachment element in place (used both on insertion and by sanitizeHtml).
 * Uses pure <span> markup with zero <svg>/<audio>/<button> tags so backup HTML validation stays 100% clean.
 */
export function normalizeInlineAttachmentElement(el: Element): boolean {
  const assetId = (el.getAttribute('data-asset-id') ?? '').trim();
  if (!assetId || !/^[a-z0-9_-]{1,128}$/i.test(assetId)) return false;

  const rawName = (el.getAttribute('data-file-name') ?? el.querySelector('.att-name')?.textContent ?? el.textContent ?? 'attachment')
    .trim()
    .slice(0, 240) || 'attachment';
  const rawSizeNum = Number.parseInt(el.getAttribute('data-file-size') ?? '0', 10);
  const sizeBytes = Number.isFinite(rawSizeNum) && rawSizeNum >= 0 ? rawSizeNum : 0;
  const rawMime = (el.getAttribute('data-file-mime') ?? 'application/octet-stream').trim().slice(0, 128) || 'application/octet-stream';
  const kind = classifyAttachmentFileKind(rawName, rawMime);
  const isAudio = kind === 'audio';
  // Inline audio always renders as a compact playable capsule; non-audio supports 'chip' | 'card'
  const variant: AttachmentVariant = isAudio ? 'chip' : normalizeAttachmentVariant(el.getAttribute('data-att-variant'), 'chip');
  const sizePreset = normalizeAttachmentSize(el.getAttribute('data-att-size'), 'sm');
  const audioMeta = isAudio ? decodeAudioMetaAttr(el.getAttribute('data-audio-meta')) : undefined;
  const encodedAudioMeta = audioMeta ? encodeAudioMetaAttr(audioMeta) : '';
  const ext = attachmentExtLabel(rawName);
  const sizeLabel = formatInlineFileSize(sizeBytes);
  const durationLabel = isAudio ? formatInlineAudioDuration(audioMeta?.durationSec) : '';
  const badgeText = isAudio ? audioBadgeLabel(audioMeta) : '';
  const visibleName = isAudio ? displayAudioTitle(rawName) : rawName;

  for (const attr of Array.from(el.attributes)) {
    el.removeAttribute(attr.name);
  }
  el.className = 'inline-attachment';
  el.setAttribute('contenteditable', 'false');
  el.setAttribute('data-asset-id', assetId);
  el.setAttribute('data-file-name', rawName);
  el.setAttribute('data-file-size', String(sizeBytes));
  el.setAttribute('data-file-mime', rawMime);
  el.setAttribute('data-att-variant', variant);
  el.setAttribute('data-att-size', sizePreset);
  el.setAttribute('data-ft', kind);
  if (encodedAudioMeta) {
    el.setAttribute('data-audio-meta', encodedAudioMeta);
  }
  el.setAttribute(
    'title',
    isAudio
      ? `${visibleName}${durationLabel ? `（${durationLabel}）` : ''} · 点击播放按钮直接试听，单击更多操作`
      : `${rawName}${sizeLabel ? `（${sizeLabel}）` : ''} · 单击调整样式，双击打开`,
  );

  const doc = el.ownerDocument;
  el.textContent = '';
  const iconSpan = doc.createElement('span');
  iconSpan.className = isAudio ? 'att-icon att-audio-play' : 'att-icon';
  if (isAudio) {
    iconSpan.setAttribute('aria-label', '播放录音');
    iconSpan.setAttribute('title', '点击播放/暂停');
  } else {
    iconSpan.setAttribute('aria-hidden', 'true');
  }

  const metaSpan = doc.createElement('span');
  metaSpan.className = 'att-meta';

  const nameSpan = doc.createElement('span');
  nameSpan.className = 'att-name';
  nameSpan.textContent = visibleName;

  const subSpan = doc.createElement('span');
  subSpan.className = 'att-sub';

  if (isAudio) {
    const timeSpan = doc.createElement('span');
    timeSpan.className = 'att-audio-time';
    timeSpan.textContent = durationLabel || sizeLabel || '音频';
    subSpan.appendChild(timeSpan);
    if (badgeText) {
      const badgeSpan = doc.createElement('span');
      badgeSpan.className = 'att-audio-note-badge';
      badgeSpan.textContent = badgeText;
      subSpan.appendChild(badgeSpan);
    }
  } else {
    const extSpan = doc.createElement('span');
    extSpan.className = 'att-ext';
    extSpan.textContent = ext;
    subSpan.appendChild(extSpan);

    if (sizeLabel) {
      const sizeSpan = doc.createElement('span');
      sizeSpan.className = 'att-filesize';
      sizeSpan.textContent = sizeLabel;
      subSpan.appendChild(sizeSpan);
    }
  }

  metaSpan.appendChild(nameSpan);
  metaSpan.appendChild(subSpan);
  el.appendChild(iconSpan);
  el.appendChild(metaSpan);
  return true;
}

export function buildInlineAttachmentHtml(payload: InlineAttachmentPayload): string {
  const name = (payload.name || 'attachment').trim().slice(0, 240) || 'attachment';
  const sizeBytes = Number.isFinite(payload.size) && payload.size >= 0 ? Math.round(payload.size) : 0;
  const mime = (payload.mime || 'application/octet-stream').trim().slice(0, 128);
  const kind = classifyAttachmentFileKind(name, mime);
  const isAudio = kind === 'audio';
  const variant: AttachmentVariant = isAudio ? 'chip' : normalizeAttachmentVariant(payload.variant, 'chip');
  const sizePreset = normalizeAttachmentSize(payload.sizePreset, 'sm');
  const audioMeta = isAudio ? sanitizeAudioMeta(payload.audio) : undefined;
  const encodedAudioMeta = audioMeta ? encodeAudioMetaAttr(audioMeta) : '';
  const ext = attachmentExtLabel(name);
  const sizeLabel = formatInlineFileSize(sizeBytes);
  const durationLabel = isAudio ? formatInlineAudioDuration(audioMeta?.durationSec) : '';
  const badgeText = isAudio ? audioBadgeLabel(audioMeta) : '';
  const visibleName = isAudio ? displayAudioTitle(name) : name;
  const title = isAudio
    ? `${visibleName}${durationLabel ? `（${durationLabel}）` : ''} · 点击播放按钮直接试听，单击更多操作`
    : `${name}${sizeLabel ? `（${sizeLabel}）` : ''} · 单击调整样式，双击打开`;

  const audioMetaAttr = encodedAudioMeta ? ` data-audio-meta="${escapeAttr(encodedAudioMeta)}"` : '';
  const iconHtml = isAudio
    ? '<span class="att-icon att-audio-play" aria-label="播放录音" title="点击播放/暂停"></span>'
    : '<span class="att-icon" aria-hidden="true"></span>';
  const subHtml = isAudio
    ? `<span class="att-audio-time">${escapeAttr(durationLabel || sizeLabel || '音频')}</span>${badgeText ? `<span class="att-audio-note-badge">${escapeAttr(badgeText)}</span>` : ''}`
    : `<span class="att-ext">${escapeAttr(ext)}</span>${sizeLabel ? `<span class="att-filesize">${escapeAttr(sizeLabel)}</span>` : ''}`;

  return `<span class="inline-attachment" contenteditable="false" data-asset-id="${escapeAttr(payload.assetId)}" data-file-name="${escapeAttr(name)}" data-file-size="${sizeBytes}" data-file-mime="${escapeAttr(mime)}" data-att-variant="${variant}" data-att-size="${sizePreset}" data-ft="${kind}"${audioMetaAttr} title="${escapeAttr(title)}">${iconHtml}<span class="att-meta"><span class="att-name">${escapeAttr(visibleName)}</span><span class="att-sub">${subHtml}</span></span></span>`;
}

export function readInlineAttachmentPayload(el: Element): InlineAttachmentPayload | null {
  const assetId = el.getAttribute('data-asset-id')?.trim() ?? '';
  if (!assetId) return null;
  const name = el.getAttribute('data-file-name')?.trim() || el.querySelector('.att-name')?.textContent?.trim() || 'attachment';
  const size = Number.parseInt(el.getAttribute('data-file-size') ?? '0', 10) || 0;
  const mime = el.getAttribute('data-file-mime')?.trim() || 'application/octet-stream';
  const kind = classifyAttachmentFileKind(name, mime);
  const variant = kind === 'audio' ? 'chip' : normalizeAttachmentVariant(el.getAttribute('data-att-variant'), 'chip');
  const sizePreset = normalizeAttachmentSize(el.getAttribute('data-att-size'), 'sm');
  const audio = kind === 'audio' ? decodeAudioMetaAttr(el.getAttribute('data-audio-meta')) : undefined;
  return { assetId, name, size, mime, variant, sizePreset, ...(audio ? { audio } : {}) };
}
