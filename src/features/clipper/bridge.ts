import { ingestWebClip, type IngestWebClipOptions } from './ingest';
import type { WebClipIngestResult, WebClipTargetActions } from './types';

export const WEB_CLIP_CUSTOM_EVENT = 'mynote:web-clip';
export const WEB_CLIP_MESSAGE_TYPE = 'MYNOTE_WEB_CLIP';

export interface WebClipBridgeOptions extends IngestWebClipOptions {
  /** Allowed window.postMessage origins; empty/undefined defaults to same-origin only. */
  allowedOrigins?: readonly string[];
  onIngested?: (result: WebClipIngestResult) => void;
  onError?: (error: Error) => void;
}

/**
 * Registers browser-extension ingestion listeners (CustomEvent for content scripts
 * or Tauri/Electron preload bridges, and origin-checked postMessage).
 */
export function registerWebClipBridge(
  getActions: () => WebClipTargetActions,
  options: WebClipBridgeOptions = {},
): () => void {
  const seenClipIds = options.seenClipIds ?? new Set<string>();
  const runIngest = (payload: unknown) => {
    try {
      const result = ingestWebClip(payload, getActions(), { ...options, seenClipIds });
      options.onIngested?.(result);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      options.onError?.(error);
    }
  };

  const onCustomEvent = (event: Event) => {
    runIngest((event as CustomEvent).detail);
  };

  const onMessage = (event: MessageEvent) => {
    if (event.source !== window && options.allowedOrigins && !options.allowedOrigins.includes(event.origin)) {
      return;
    }
    if (!options.allowedOrigins && event.origin && event.origin !== window.location.origin) {
      return;
    }
    const data = event.data as { type?: string; payload?: unknown } | null;
    if (!data || data.type !== WEB_CLIP_MESSAGE_TYPE) return;
    runIngest(data.payload);
  };

  window.addEventListener(WEB_CLIP_CUSTOM_EVENT, onCustomEvent);
  window.addEventListener('message', onMessage);
  return () => {
    window.removeEventListener(WEB_CLIP_CUSTOM_EVENT, onCustomEvent);
    window.removeEventListener('message', onMessage);
  };
}
