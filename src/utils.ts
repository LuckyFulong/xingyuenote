import { safeRandomId } from './cryptoHash.ts';
import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, tauriInvoke } from './platform.ts';

export function safeId(prefix = ''): string {
  const id = safeRandomId();
  return prefix ? `${prefix}-${id}` : id;
}

export function uid(prefix = ''): string {
  const rand = safeRandomId().replace(/-/g, '').slice(0, 12);
  return prefix ? `${prefix}_${rand}` : rand;
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function nextOrder(items: { order: number }[]): number {
  return items.reduce((max, item) => Math.max(max, item.order), 0) + 1;
}

const DATE_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

const FULL_DATE_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatDate(ts: number): string {
  return DATE_FORMAT.format(new Date(ts));
}

/** Long-form date used under the in-page title. */
export function formatFullDate(ts: number): string {
  return FULL_DATE_FORMAT.format(new Date(ts));
}

/** Value for <input type="datetime-local">, in the user's own time zone. */
export function toLocalInput(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  return formatDate(ts);
}

export function snippet(text: string, query: string, radius = 46): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!query) return clean.slice(0, radius * 2);
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return clean.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(clean.length, idx + query.length + radius);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, wait = 200) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const wrapped = (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function download(filename: string, content: string, mime = 'application/json'): Promise<string | void> {
  const blob = new Blob([content], { type: mime });
  return downloadBlob(filename, blob);
}

/** Same, for an already-built binary blob (e.g. a .docx or .zip). */
export async function downloadBlob(filename: string, blob: Blob): Promise<string | void> {
  if (isTauriRuntime()) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const base64Data = bytesToBase64(bytes);
    return tauriInvoke<string>('save_file_to_downloads', {
      filename,
      base64Data,
    });
  }
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    if (!plugin) {
      throw new Error('安卓原生文件导出插件不可用，无法保存文件');
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const base64Data = bytesToBase64(bytes);
    await plugin.saveFile({
      filename,
      mimeType: blob.type || 'application/octet-stream',
      base64Data,
    });
    return `Download/XingYueNote/${filename}`;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface SaveFileAsFilter {
  name: string;
  extensions: string[];
}

export interface SaveBlobAsResult {
  saved: boolean;
  path?: string;
  cancelled?: boolean;
}

/**
 * Save a Blob via the OS-native "Save As" dialog when available (Tauri Windows
 * IFileSaveDialog or browser File System Access API), falling back cleanly to
 * Capacitor native save or browser download.
 */
export async function saveBlobAs(
  filename: string,
  blob: Blob,
  options?: { title?: string; filters?: SaveFileAsFilter[] },
): Promise<SaveBlobAsResult> {
  if (isTauriRuntime()) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const base64Data = bytesToBase64(bytes);
    const extMatch = filename.match(/\.([a-z0-9]{1,10})$/i);
    const defaultExt = extMatch ? extMatch[1].toLowerCase() : undefined;
    const filter = options?.filters?.length
      ? options.filters
          .map((item) => {
            const specs = item.extensions
              .map((ext) => {
                const clean = ext.trim().replace(/^\.+/, '');
                return clean === '*' ? '*.*' : `*.${clean}`;
              })
              .join(';');
            return `${item.name}|${specs}`;
          })
          .join('|')
      : undefined;
    const savedPath = await tauriInvoke<string | null>('save_file_as', {
      title: options?.title ?? '另存为',
      defaultName: filename,
      defaultExt,
      filter,
      base64Data,
    });
    if (!savedPath) return { saved: false, cancelled: true };
    return { saved: true, path: savedPath };
  }

  if (isCapacitorRuntime()) {
    const path = await downloadBlob(filename, blob);
    return { saved: true, path: typeof path === 'string' ? path : undefined };
  }

  const pickerWin = window as unknown as {
    showSaveFilePicker?: (opts?: {
      suggestedName?: string;
      types?: Array<{ description?: string; accept: Record<string, string[]> }>;
    }) => Promise<{
      name?: string;
      createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
    }>;
  };
  if (typeof pickerWin.showSaveFilePicker === 'function') {
    try {
      const mime = blob.type || 'application/octet-stream';
      const types = options?.filters
        ?.filter((f) => f.extensions.some((ext) => ext !== '*'))
        .map((f) => ({
          description: f.name,
          accept: {
            [mime]: f.extensions
              .filter((ext) => ext !== '*')
              .map((ext) => `.${ext.replace(/^\.+/, '')}`),
          },
        }));
      const handle = await pickerWin.showSaveFilePicker({
        suggestedName: filename,
        types: types && types.length > 0 ? types : undefined,
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return { saved: true, path: handle.name || filename };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { saved: false, cancelled: true };
      }
      // Fall through to standard browser download if picker fails.
    }
  }

  await downloadBlob(filename, blob);
  return { saved: true, path: filename };
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Does a marquee take in a block?
 *
 * Half the block's area, not a touch. Requiring a full enclosure means a box
 * poking a few pixels out is silently left behind; requiring a brush of contact
 * grabs everything on the way past. This is also the rule the Openote project
 * settled on after that exact bug report.
 */
export function marqueeCatches(rect: Box, block: Box): boolean {
  const x1 = Math.max(rect.x, block.x);
  const y1 = Math.max(rect.y, block.y);
  const x2 = Math.min(rect.x + rect.w, block.x + block.w);
  const y2 = Math.min(rect.y + rect.h, block.y + block.h);
  if (x2 <= x1 || y2 <= y1) return false;
  const blockArea = block.w * block.h;
  if (blockArea <= 0) return true;
  return (x2 - x1) * (y2 - y1) >= blockArea / 2;
}

export function normalizeBox(x1: number, y1: number, x2: number, y2: number): Box {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}
