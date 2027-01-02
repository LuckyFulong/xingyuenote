import { isAllowedCustomAppUrl } from './editor.ts';

interface TauriInternals {
  invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

function internals(): TauriInternals | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
}

export function isTauriRuntime(): boolean {
  return typeof internals()?.invoke === 'function';
}

export function isCapacitorRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

export interface MynoteNativePlugin {
  saveFile: (options: {
    filename: string;
    mimeType: string;
    base64Data: string;
    share?: boolean;
  }) => Promise<{ saved: boolean; uri?: string; location?: string; shared?: boolean }>;
  openFile?: (options: {
    filename: string;
    mimeType: string;
    base64Data: string;
    share?: boolean;
  }) => Promise<{ opened: boolean; path?: string }>;
  vaultPutAttachment?: (options: {
    sha256: string;
    ext: string;
    base64Data: string;
  }) => Promise<{ path: string; size: number; deduplicated: boolean }>;
  vaultGetAttachment?: (options: {
    sha256: string;
    ext: string;
  }) => Promise<{ base64Data: string | null }>;
  vaultHasAttachment?: (options: {
    sha256: string;
    ext: string;
  }) => Promise<{ exists: boolean }>;
  vaultDeleteAttachment?: (options: {
    sha256: string;
    ext: string;
  }) => Promise<{ deleted: boolean }>;
  vaultOpenAttachment?: (options: {
    sha256: string;
    ext: string;
    displayName: string;
    mimeType?: string;
    share?: boolean;
  }) => Promise<{ opened: boolean; path?: string }>;
  vaultGetInfo?: () => Promise<{ rootDir: string; fileCount: number; totalBytes: number }>;
  sqliteGet?: (options: { store: string; id: string }) => Promise<{ json: string | null }>;
  sqliteGetAll?: (options: { store: string; parentId?: string | null }) => Promise<{ rows: string[] }>;
  sqliteFindBySha256?: (options: { store: string; sha256: string }) => Promise<{ json: string | null }>;
  sqliteListIds?: (options: { store: string }) => Promise<{ ids: string[] }>;
  sqliteCount?: (options: { store: string }) => Promise<{ count: number }>;
  sqliteExecBatch?: (options: {
    ops: {
      op: 'put' | 'delete' | 'clear';
      store: string;
      id?: string;
      parentId?: string | null;
      sha256?: string | null;
      json?: string;
    }[];
  }) => Promise<{ ok: boolean }>;
  webdavUploadFile?: (options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    sha256: string;
    ext: string;
  }) => Promise<{ status: number; ok: boolean; bytes: number; headers?: Record<string, string> }>;
  webdavDownloadFile?: (options: {
    url: string;
    headers?: Record<string, string>;
    sha256: string;
    ext: string;
  }) => Promise<{ status: number; ok: boolean; bytes: number; headers?: Record<string, string> }>;
  printHtml: (options: { title: string; html: string }) => Promise<void>;
  webdavRequest: (options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    body?: string | null;
  }) => Promise<{ status: number; ok: boolean; text: string; headers?: Record<string, string> }>;
  openExternalUrl?: (options: { url: string }) => Promise<void>;
  consumePendingOAuthCallback?: () => Promise<{ url: string | null }>;
  consumePendingSharePayload?: () => Promise<{ payload: NativeSharePayload | null }>;
  setSystemBarsStyle?: (options: { dark: boolean }) => Promise<void>;
  getSafeAreaInsets?: () => Promise<{ top: number; bottom: number; imeBottom: number }>;
  getRuntimeInfo?: () => Promise<{ debug: boolean; sdkInt?: number }>;
  secureSet?: (options: { key: string; value: string }) => Promise<void>;
  secureGet?: (options: { key: string }) => Promise<{ value: string | null }>;
  secureRemove?: (options: { key: string }) => Promise<void>;
  startAudioRecording?: () => Promise<{ ok: boolean; error?: string }>;
  pauseAudioRecording?: () => Promise<{ ok: boolean; error?: string }>;
  resumeAudioRecording?: () => Promise<{ ok: boolean; error?: string }>;
  stopAudioRecording?: () => Promise<{
    ok: boolean;
    base64?: string;
    mime?: string;
    name?: string;
    durationSec?: number;
    size?: number;
    error?: string;
  }>;
  cancelAudioRecording?: () => Promise<{ ok: boolean }>;
  getAudioRecordingStatus?: () => Promise<{ recording: boolean; paused?: boolean; elapsedSec: number }>;
  consumePendingAudioRecording?: () => Promise<{
    found: boolean;
    base64?: string;
    mime?: string;
    name?: string;
    durationSec?: number;
    reason?: string;
    error?: string;
  }>;
  audioPlayerPlay?: (options: {
    key: string;
    sha256?: string;
    ext?: string;
    base64Data?: string;
    positionMs?: number;
    speed?: number;
  }) => Promise<{ ok: boolean; durationMs?: number; positionMs?: number; playing?: boolean; error?: string }>;
  audioPlayerPause?: () => Promise<{ ok: boolean; positionMs?: number; durationMs?: number; error?: string }>;
  audioPlayerSeek?: (options: { positionMs: number }) => Promise<{ ok: boolean; positionMs?: number; error?: string }>;
  audioPlayerSetSpeed?: (options: { speed: number }) => Promise<{ ok: boolean }>;
  audioPlayerStatus?: () => Promise<{
    ok: boolean;
    key?: string;
    playing: boolean;
    completed?: boolean;
    positionMs?: number;
    durationMs?: number;
  }>;
  audioPlayerStop?: () => Promise<{ ok: boolean }>;
  scanQrCode?: () => Promise<{ cancelled?: boolean; rawValue?: string }>;
  downloadAndInstallApk?: (options: { url: string; version: string }) => Promise<{
    status: 'idle' | 'downloading' | 'ready' | 'permission_required' | 'installing' | 'error';
    downloadedBytes: number;
    totalBytes: number;
    percent: number;
    error?: string;
    filePath?: string;
  }>;
  getApkDownloadStatus?: () => Promise<{
    status: 'idle' | 'downloading' | 'ready' | 'permission_required' | 'installing' | 'error';
    downloadedBytes: number;
    totalBytes: number;
    percent: number;
    error?: string;
    filePath?: string;
  }>;
  installDownloadedApk?: () => Promise<{
    status: 'idle' | 'downloading' | 'ready' | 'permission_required' | 'installing' | 'error';
    downloadedBytes: number;
    totalBytes: number;
    percent: number;
    error?: string;
    filePath?: string;
  }>;
  cancelApkDownload?: () => Promise<{ ok: boolean }>;
}

export function getMynoteNativePlugin(): MynoteNativePlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: { Plugins?: { MynoteNative?: MynoteNativePlugin } } }).Capacitor;
  const plugin = cap?.Plugins?.MynoteNative;
  return plugin && typeof plugin.saveFile === 'function' ? plugin : null;
}

export function syncNativeSystemBars(dark: boolean): void {
  if (isTauriRuntime()) {
    void tauriInvoke('set_window_theme', { dark }).catch(() => {});
  }
  if (!isCapacitorRuntime()) return;
  const plugin = getMynoteNativePlugin();
  if (plugin && typeof plugin.setSystemBarsStyle === 'function') {
    void plugin.setSystemBarsStyle({ dark }).catch(() => {});
  }
}

export async function syncNativeSafeAreaInsets(): Promise<void> {
  if (!isCapacitorRuntime() || typeof document === 'undefined') return;
  const plugin = getMynoteNativePlugin();
  if (!plugin || typeof plugin.getSafeAreaInsets !== 'function') return;
  try {
    const insets = await plugin.getSafeAreaInsets();
    if (!insets) return;
    const style = document.documentElement.style;
    if (typeof insets.top === 'number') style.setProperty('--android-safe-top', `${Math.max(0, Math.round(insets.top))}px`);
    if (typeof insets.bottom === 'number') style.setProperty('--android-safe-bottom', `${Math.max(0, Math.round(insets.bottom))}px`);
    if (typeof insets.imeBottom === 'number') style.setProperty('--android-ime-bottom', `${Math.max(0, Math.round(insets.imeBottom))}px`);
  } catch {
    /* noop */
  }
}

export function isNativeShell(): boolean {
  return isTauriRuntime() || isCapacitorRuntime();
}

export type UiShellMode = 'desktop' | 'mobile';

const UI_SHELL_STORAGE_KEY = 'mynote.uiShell';

export function isMobileUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
  // Detect iPadOS 13+ desktop-class Macintosh UA with multi-touch digitizer.
  return /Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1;
}

export function getExplicitUiShellMode(): UiShellMode | null {
  if (typeof window === 'undefined') return null;
  const param = new URLSearchParams(window.location.search).get('ui');
  if (param === 'mobile' || param === 'desktop') return param;
  try {
    const stored = window.localStorage.getItem(UI_SHELL_STORAGE_KEY);
    if (stored === 'mobile' || stored === 'desktop') return stored;
  } catch {
    /* ignore storage failures */
  }
  return null;
}

export function setUiShellPreference(mode: UiShellMode | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (mode) window.localStorage.setItem(UI_SHELL_STORAGE_KEY, mode);
    else window.localStorage.removeItem(UI_SHELL_STORAGE_KEY);
  } catch {
    /* ignore storage failures */
  }
  const url = new URL(window.location.href);
  if (mode) url.searchParams.set('ui', mode);
  else url.searchParams.delete('ui');
  window.location.assign(url.toString());
}

export function resolveUiShellMode(): UiShellMode {
  const explicit = getExplicitUiShellMode();
  if (explicit) return explicit;
  if (isCapacitorRuntime() || isMobileUserAgent()) return 'mobile';
  return 'desktop';
}

interface TauriGlobalApi {
  event?: {
    listen?: <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void>;
  };
}

function tauriGlobal(): TauriGlobalApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { __TAURI__?: TauriGlobalApi }).__TAURI__;
}

export async function listenTauriEvent<T>(event: string, handler: (payload: T) => void): Promise<() => void> {
  const listen = tauriGlobal()?.event?.listen;
  if (typeof listen !== 'function') return () => {};
  try {
    return await listen<T>(event, (incoming) => handler(incoming.payload));
  } catch {
    return () => {};
  }
}

export async function tauriInvoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const invoke = internals()?.invoke;
  if (!invoke) throw new Error('当前不在 Tauri 桌面/移动运行环境中');
  return invoke<T>(cmd, args);
}

/**
 * Open an external web or mailto URL safely.
 * Inside Tauri desktop/mobile WebViews, delegates to the Rust host so the OS
 * default browser opens the link instead of navigating the WebView.
 */
/**
 * Read the `SourceURL:` header of the Windows HTML clipboard format. WebView
 * paste events strip that header, so the desktop host reads it directly.
 */
export async function readNativeClipboardSourceUrl(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const url = await tauriInvoke<string | null>('read_clipboard_source_url');
    return typeof url === 'string' && url.trim() ? url.trim() : null;
  } catch {
    return null;
  }
}

export async function readNativeClipboardPayload(): Promise<{ html: string | null; text: string | null } | null> {
  if (!isTauriRuntime()) return null;
  try {
    const payload = await tauriInvoke<{ html?: string | null; text?: string | null } | null>('read_desktop_clipboard');
    if (!payload) return null;
    return {
      html: typeof payload.html === 'string' && payload.html ? payload.html : null,
      text: typeof payload.text === 'string' && payload.text ? payload.text : null,
    };
  } catch {
    return null;
  }
}

function decodeBase64ToBlob(base64: string, mime: string): Blob | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'image/png' });
  } catch {
    return null;
  }
}

export async function readNativeLocalClipboardImage(urlOrPath: string): Promise<Blob | null> {
  if (!isTauriRuntime() || !urlOrPath.trim()) return null;
  try {
    const payload = await tauriInvoke<{ mime?: string; base64?: string } | null>('read_local_clipboard_image', {
      urlOrPath: urlOrPath.trim(),
    });
    if (!payload?.base64) return null;
    return decodeBase64ToBlob(payload.base64, payload.mime || 'image/png');
  } catch {
    return null;
  }
}

export async function fetchNativeRemoteImage(url: string): Promise<Blob | null> {
  if (!isTauriRuntime() || !/^https?:\/\//i.test(url.trim())) return null;
  try {
    const payload = await tauriInvoke<{ mime?: string; base64?: string } | null>('fetch_remote_image', {
      url: url.trim(),
    });
    if (!payload?.base64) return null;
    return decodeBase64ToBlob(payload.base64, payload.mime || 'image/png');
  } catch {
    return null;
  }
}

function normalizeExternalUrlForOpen(url: string): string | null {
  let candidate = url.trim();
  if (!candidate) return null;
  if (/^www\.[a-z0-9-]+\.[a-z0-9-]+/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  const customApp = isAllowedCustomAppUrl(candidate);
  if (!/^(?:https?:|mailto:|file:)/i.test(candidate) && !customApp) return null;
  try {
    const parsed = new URL(candidate);
    if (!['https:', 'http:', 'mailto:', 'file:'].includes(parsed.protocol) && !customApp) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function isLocalFileUrl(url: string): boolean {
  return /^file:/i.test(url.trim());
}

export async function openExternalUrl(url: string): Promise<boolean> {
  const normalized = normalizeExternalUrlForOpen(url);
  if (!normalized) return false;
  const localFile = isLocalFileUrl(normalized);
  if (isTauriRuntime()) {
    try {
      await tauriInvoke('open_external_url', { url: normalized });
      return true;
    } catch (err) {
      console.error('[openExternalUrl] Tauri open_external_url failed:', err);
      if (localFile) return false;
      /* fallback to browser window.open if host command fails */
    }
  }
  if (localFile) {
    return false;
  }
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    if (plugin && typeof plugin.openExternalUrl === 'function') {
      try {
        await plugin.openExternalUrl({ url: normalized });
        return true;
      } catch (err) {
        console.error('[openExternalUrl] Capacitor openExternalUrl failed:', err);
        /* fallback to browser window.open if native launcher fails */
      }
    }
  }
  const opened = window.open(normalized, '_blank', 'noopener,noreferrer');
  return Boolean(opened);
}

export async function getNativeRuntimeInfo(): Promise<{ debug: boolean } | null> {
  if (!isCapacitorRuntime()) return null;
  const plugin = getMynoteNativePlugin();
  if (!plugin || typeof plugin.getRuntimeInfo !== 'function') return null;
  try {
    const info = await plugin.getRuntimeInfo();
    return info ? { debug: Boolean(info.debug) } : null;
  } catch {
    return null;
  }
}

export interface NativeSharedImage {
  mimeType: string;
  base64: string;
  name?: string;
}

export interface NativeSharePayload {
  action?: string;
  mimeType?: string;
  subject?: string;
  text?: string;
  html?: string;
  images?: NativeSharedImage[];
  receivedAt?: number;
}

export async function consumeNativeOAuthCallbackUrl(): Promise<string | null> {
  if (!isCapacitorRuntime()) return null;
  const plugin = getMynoteNativePlugin();
  if (!plugin || typeof plugin.consumePendingOAuthCallback !== 'function') return null;
  try {
    const res = await plugin.consumePendingOAuthCallback();
    return typeof res?.url === 'string' && res.url.trim() ? res.url.trim() : null;
  } catch {
    return null;
  }
}

export async function consumeNativeSharePayload(): Promise<NativeSharePayload | null> {
  if (!isCapacitorRuntime()) return null;
  const plugin = getMynoteNativePlugin();
  if (!plugin || typeof plugin.consumePendingSharePayload !== 'function') return null;
  try {
    const res = await plugin.consumePendingSharePayload();
    const payload = res?.payload;
    if (!payload || typeof payload !== 'object') return null;
    const hasText = Boolean(payload.text?.trim() || payload.html?.trim());
    const hasImages = Array.isArray(payload.images) && payload.images.length > 0;
    return hasText || hasImages ? payload : null;
  } catch {
    return null;
  }
}
