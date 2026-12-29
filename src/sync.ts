/**
 * Cross-tab awareness. Two tabs editing the same notebook would otherwise
 * overwrite each other silently, so every write announces itself and the other
 * tabs surface a "reload to see the latest" banner.
 */

import { uid } from './utils';

export const TAB_ID = uid('tab');

type Handler = (pageIds: string[]) => void;

let channel: BroadcastChannel | null = null;
const KEY = 'mynote.dirty';

export function initSync(onRemoteWrite: Handler): () => void {
  if (typeof window === 'undefined') return () => {};

  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY || !event.newValue) return;
    try {
      const payload = JSON.parse(event.newValue) as { tabId?: string; pageIds?: string[] };
      if (payload.tabId !== TAB_ID) onRemoteWrite(Array.isArray(payload.pageIds) ? payload.pageIds : []);
    } catch {
      /* Older payloads simply carry no page scope. */
    }
  };

  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel('mynote-sync');
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; tabId?: string; pageIds?: string[] } | null;
      if (data?.type === 'write' && data.tabId !== TAB_ID) {
        onRemoteWrite(Array.isArray(data.pageIds) ? data.pageIds : []);
      }
    };
  }

  window.addEventListener('storage', onStorage);

  return () => {
    channel?.close();
    channel = null;
    window.removeEventListener('storage', onStorage);
  };
}

/** Announce completed transactions; persistence safety does not depend on delivery. */
export function broadcastWrite(pageIds: string[] = []): void {
  try {
    channel?.postMessage({ type: 'write', tabId: TAB_ID, pageIds });
    localStorage.setItem(KEY, JSON.stringify({ tabId: TAB_ID, pageIds, at: uid('write') }));
  } catch {
    /* storage may be unavailable (private mode); sync is best-effort */
  }
}
