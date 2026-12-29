import * as db from '../db';
import type { StoreGet, StoreSet } from './types';

export const storeRuntime = {
  toastTimer: null as ReturnType<typeof setTimeout> | null,
  pageTouchTimer: null as ReturnType<typeof setTimeout> | null,
  pageTouchTargetId: null as string | null,
  lastSnapshotAt: 0,
  lastSnapshotLabel: '',
  lastSnapshotScope: '',
  initPromise: null as Promise<void> | null,
  hydrateBlocksPromise: null as Promise<void> | null,
  initEpoch: 0,
  touchedBlockIdsDuringBoot: new Set<string>(),
  deletedBlockIdsDuringBoot: new Set<string>(),
  ephemeralBlockIds: new Set<string>(),
  mediaListenerAttached: false,
};

export function clearPendingPageTouchTimer() {
  if (storeRuntime.pageTouchTimer) {
    clearTimeout(storeRuntime.pageTouchTimer);
    storeRuntime.pageTouchTimer = null;
  }
}

export function schedulePageTouch(pageId: string, get: StoreGet, set: StoreSet) {
  if (storeRuntime.pageTouchTimer && storeRuntime.pageTouchTargetId === pageId) return;
  clearPendingPageTouchTimer();
  storeRuntime.pageTouchTargetId = pageId;
  storeRuntime.pageTouchTimer = setTimeout(() => {
    flushPendingPageTouch(get, set);
  }, 1000);
}

export function flushPendingPageTouch(get: StoreGet, set: StoreSet) {
  if (!storeRuntime.pageTouchTimer && !storeRuntime.pageTouchTargetId) return;
  clearPendingPageTouchTimer();
  const pageId = storeRuntime.pageTouchTargetId;
  storeRuntime.pageTouchTargetId = null;
  if (!pageId || get().demoMode) return;
  const pages = get().pages.map((p) => (p.id === pageId ? { ...p, updatedAt: Date.now() } : p));
  set({ pages });
  const target = pages.find((p) => p.id === pageId);
  if (target) db.persistPut('pages', target);
}
