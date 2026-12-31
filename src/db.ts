/**
 * Tiny IndexedDB layer.
 *
 * IndexedDB is a *persistent on-disk* database, not in-memory storage: the
 * browser stores bytes in the user profile, so notes survive reloads, browser
 * restarts and reboots. The quota is derived from free disk space (several GB
 * in practice for Chromium), which is orders of magnitude more than the text
 * notebooks kept here need.
 *
 * v2 adds `assets` (image binaries) and `trash` (restorable deletions).
 */

import type { Asset, Block, Notebook, Page, Section, TrashItem } from './types';
import { createPageSnapshot, planPageRevisionAppend, prunePageRevisionsTiered, revisionAssetIds } from './pageRevisions.ts';
import type { PageRevision, PageSnapshot } from './pageRevisions';
import { HISTORY_MIN_INTERVAL_MS, readHistoryRetentionDays, readTrashRetentionDays } from './storageRetention.ts';
import {
  collectTemplateAssetIds,
  hydrateCustomTemplatesFromStore,
  loadCustomTemplates,
  setCustomTemplatesPersistHook,
  type PageTemplate,
} from './pageTemplates.ts';
import { deleteVaultAttachment, extractExtFromName } from './attachmentVault.ts';
import { clearPersistentPreviewCache, deletePersistentPreviewForSha256 } from './imagePreviewCache.ts';
import {
  createSqliteBackedIDB,
  hasNativeSqlite,
  migrateLegacyIdbToSqliteIfNeeded,
  sqliteFindBySha256,
} from './sqliteBridge.ts';
import { uid } from './utils.ts';

const DB_NAME = 'xingyuenote';
const DB_VERSION = 6;
const META_STORE = 'meta';
const GENERATION_KEY = 'generation';
const HISTORY_EPOCH_KEY = 'historyEpoch';
const HISTORY_SERIAL_KEY = 'historyEpochSerial';
const CUSTOM_TEMPLATES_META_KEY = 'customTemplates';

export const STORES = ['notebooks', 'sections', 'pages', 'blocks'] as const;
export const EXTRA_STORES = ['assets', 'trash', 'pageRevisions', 'archives', 'pageHistoryOutbox'] as const;
export type StoreName = (typeof STORES)[number] | (typeof EXTRA_STORES)[number];

const ALL_STORES: readonly string[] = [...STORES, ...EXTRA_STORES];
let localGeneration = 0;
let generationLoaded = false;
let conflictHandler: (() => void) | null = null;
let commitHandler: ((pageIds: string[]) => void) | null = null;
let historyErrorHandler: (() => void) | null = null;
let beforeFlushHandler: (() => void) | null = null;
let writeTail: Promise<void> = Promise.resolve();
const HISTORY_GAP_KEY = 'mynote-history-gap-v1';
const HISTORY_RETRY_KEY = 'mynote-history-retry-v1';
let historyGap = false;
let historySuspendDepth = 0;
let autoFlushSuspendDepth = 0;
let historyDrain: Promise<void> | null = null;

/** Temporarily skip writing redundant initial pageHistoryOutbox snapshots during bulk imports. */
export function suspendHistoryCapture(): () => void {
  historySuspendDepth += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    historySuspendDepth = Math.max(0, historySuspendDepth - 1);
  };
}

/** Temporarily pause the 400ms auto-flush timer during bulk imports so callers can flush per chunk. */
export function suspendAutoFlush(): () => void {
  autoFlushSuspendDepth += 1;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    autoFlushSuspendDepth = Math.max(0, autoFlushSuspendDepth - 1);
    if (autoFlushSuspendDepth === 0 && (pendingPuts.size > 0 || pendingDeletes.size > 0)) {
      scheduleFlush(100);
    }
  };
}

export function isAutoFlushSuspended(): boolean {
  return autoFlushSuspendDepth > 0;
}
const historyGapListeners = new Set<() => void>();

function setHistoryGap(value: boolean) {
  if (historyGap === value) return;
  historyGap = value;
  try { if (value) localStorage.setItem(HISTORY_GAP_KEY, '1'); else localStorage.removeItem(HISTORY_GAP_KEY); } catch { /* best effort */ }
  if (value) historyErrorHandler?.();
  historyGapListeners.forEach((listener) => listener());
}
export function hasHistoryGap(): boolean {
  try { historyGap ||= localStorage.getItem(HISTORY_GAP_KEY) === '1'; } catch { /* best effort */ }
  return historyGap;
}
export function hasPendingHistory(): boolean {
  // localStorage is only a hint; on storage failure report conservatively.
  try { return localStorage.getItem(HISTORY_RETRY_KEY) === '1'; } catch { return true; }
}
export function subscribeHistoryGap(listener: () => void): () => void { historyGapListeners.add(listener); return () => historyGapListeners.delete(listener); }
export function retryPageHistory(): Promise<void> { return drainPageHistoryOutbox(); }

export class GenerationConflictError extends Error {
  constructor() { super('另一个标签页已保存新内容；当前页面的更改仍保留在本地内存中。请先导出，再重新加载。'); this.name = 'GenerationConflictError'; }
}

class AssetInUseError extends Error {
  constructor(message: string) { super(message); this.name = 'AssetInUseError'; }
}

export function setConflictHandler(handler: (() => void) | null) { conflictHandler = handler; }
export function setCommitHandler(handler: ((pageIds: string[]) => void) | null) { commitHandler = handler; }

let blockPersistTransform: ((block: Block) => Promise<Block>) | null = null;
export function setBlockPersistTransform(handler: ((block: Block) => Promise<Block>) | null) { blockPersistTransform = handler; }
export function setHistoryErrorHandler(handler: (() => void) | null) { historyErrorHandler = handler; }
export function setBeforeFlushHandler(handler: (() => void) | null) { beforeFlushHandler = handler; }
function enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeTail.then(operation, operation);
  writeTail = result.then(() => {}, () => {});
  return result;
}
export function getGeneration(): number {
  return localGeneration;
}

export interface Snapshot {
  notebooks: Notebook[];
  sections: Section[];
  pages: Page[];
  blocks: Block[];
}

let dbPromise: Promise<IDBDatabase> | null = null;
let usingNativeSqlite = false;

export function isUsingNativeSqlite(): boolean {
  return usingNativeSqlite || hasNativeSqlite();
}

function openLegacyIndexedDB(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let failed = false;
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of ALL_STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { keyPath: 'id' });
          if (name === 'sections') store.createIndex('notebookId', 'notebookId');
          if (name === 'pages') store.createIndex('sectionId', 'sectionId');
          if (name === 'blocks') store.createIndex('pageId', 'pageId');
          if (name === 'trash') store.createIndex('deletedAt', 'deletedAt');
        }
        const store = req.transaction!.objectStore(name);
        if ((name === 'pageRevisions' || name === 'pageHistoryOutbox') && !store.indexNames.contains('pageId')) store.createIndex('pageId', 'pageId');
      }
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      if (failed) {
        db.close();
        return;
      }
      // A newer tab may have upgraded the schema; let the page reload cleanly.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => { failed = true; reject(req.error); };
    req.onblocked = () => { failed = true; reject(new Error('IndexedDB blocked by another tab')); };
  });
}

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opening = (async (): Promise<IDBDatabase> => {
    if (hasNativeSqlite()) {
      await migrateLegacyIdbToSqliteIfNeeded(openLegacyIndexedDB).catch((err) => {
        console.warn('[mynote] legacy IndexedDB -> SQLite migration skipped/failed:', err);
      });
      usingNativeSqlite = true;
      return createSqliteBackedIDB();
    }
    return openLegacyIndexedDB();
  })();
  dbPromise = opening;
  void opening.catch(() => {
    if (dbPromise === opening) dbPromise = null;
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function abortIfActive(tx: IDBTransaction) {
  try { tx.abort(); } catch { /* Preserve the original failure if inactive. */ }
}

export async function loadAll(): Promise<Snapshot> {
  const db = await openDB();
  const tx = db.transaction([...STORES, META_STORE], 'readonly');
  const [notebooks, sections, pages, blocks, meta] = await Promise.all([
    reqToPromise(tx.objectStore('notebooks').getAll()),
    reqToPromise(tx.objectStore('sections').getAll()),
    reqToPromise(tx.objectStore('pages').getAll()),
    reqToPromise(tx.objectStore('blocks').getAll()),
    reqToPromise(tx.objectStore(META_STORE).get(GENERATION_KEY)) as Promise<{ value?: number } | undefined>,
  ]);
  if (!generationLoaded) {
    localGeneration = meta?.value ?? 0;
    generationLoaded = true;
  }
  return {
    notebooks: notebooks as Notebook[],
    sections: sections as Section[],
    pages: pages as Page[],
    blocks: blocks as Block[],
  };
}

export async function loadInitialMetadata(): Promise<{
  notebooks: Notebook[];
  sections: Section[];
  pages: Page[];
  trashCount: number;
}> {
  const db = await openDB();
  const tx = db.transaction(['notebooks', 'sections', 'pages', 'trash', META_STORE], 'readonly');
  const [notebooks, sections, pages, trashCount, meta, tplMeta] = await Promise.all([
    reqToPromise(tx.objectStore('notebooks').getAll()),
    reqToPromise(tx.objectStore('sections').getAll()),
    reqToPromise(tx.objectStore('pages').getAll()),
    reqToPromise(tx.objectStore('trash').count()),
    reqToPromise(tx.objectStore(META_STORE).get(GENERATION_KEY)) as Promise<{ value?: number } | undefined>,
    reqToPromise(tx.objectStore(META_STORE).get(CUSTOM_TEMPLATES_META_KEY)) as Promise<{ value?: PageTemplate[] } | undefined>,
  ]);
  if (!generationLoaded) {
    localGeneration = meta?.value ?? 0;
    generationLoaded = true;
  }
  hydrateCustomTemplatesFromStore(tplMeta?.value);
  return {
    notebooks: notebooks as Notebook[],
    sections: sections as Section[],
    pages: pages as Page[],
    trashCount,
  };
}

export async function loadBlocksForPage(pageId: string): Promise<Block[]> {
  const db = await openDB();
  const tx = db.transaction('blocks', 'readonly');
  return (await reqToPromise(tx.objectStore('blocks').index('pageId').getAll(pageId))) as Block[];
}

export async function loadAllBlocks(): Promise<Block[]> {
  const db = await openDB();
  const tx = db.transaction('blocks', 'readonly');
  return (await reqToPromise(tx.objectStore('blocks').getAll())) as Block[];
}

/* ------------------------------------------------------------------ *
 * Batched writes: editing fires very often, so pending values are
 * coalesced per record and flushed in a single transaction.
 * ------------------------------------------------------------------ */

type Pending = { store: StoreName; value: { id: string } };

const pendingPuts = new Map<string, Pending>();
const pendingDeletes = new Map<string, { store: StoreName; id: string }>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let retryAttempt = 0;
const RETRY_DELAYS_MS = [1500, 4000, 10000, 20000, 30000];

export type SaveStatus = 'saved' | 'saving' | 'error';
let saveStatus: SaveStatus = 'saved';
let saveErrorKind: 'conflict' | 'quota' | 'other' = 'other';
const saveListeners = new Set<() => void>();

export function getSaveStatus(): SaveStatus { return saveStatus; }
export function getSaveErrorKind(): 'conflict' | 'quota' | 'other' { return saveErrorKind; }
export function subscribeSaveStatus(listener: () => void): () => void {
  saveListeners.add(listener);
  return () => { saveListeners.delete(listener); };
}
function setSaveStatus(status: SaveStatus) {
  if (saveStatus === status) return;
  saveStatus = status;
  saveListeners.forEach((listener) => listener());
}

function scheduleFlush(delayMs = 400) {
  if (autoFlushSuspendDepth > 0) return;
  if (flushTimer) return;
  if (saveStatus === 'error' && saveErrorKind === 'conflict') return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flush().catch(() => {});
  }, delayMs);
}

export async function flush(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  beforeFlushHandler?.();
  // A flush that is already running may have passed its last pending-check
  // when these writes arrived. Wait for it, re-collect page touches, and only
  // return once this caller's writes have also had a chance to commit.
  while (inFlight) {
    await inFlight;
    beforeFlushHandler?.();
  }
  if (pendingPuts.size === 0 && pendingDeletes.size === 0) {
    await writeTail;
    return;
  }

  setSaveStatus('saving');
  const work = enqueueWrite(async () => {
    while (pendingPuts.size || pendingDeletes.size) {
      const puts = new Map(pendingPuts);
      const deletes = new Map(pendingDeletes);
      let committed = false;
      let touchedPageIds: string[] = [];
      pendingPuts.clear();
      pendingDeletes.clear();
      try {
        const db = await openDB();
        const stores = new Set<string>([
          ...[...puts.values()].map((p) => p.store),
          ...[...deletes.values()].map((d) => d.store),
        ]);
        if (blockPersistTransform) {
          for (const entry of puts.values()) {
            if (entry.store === 'blocks') {
              entry.value = await blockPersistTransform(entry.value as Block);
            }
          }
        }
        const capturesPages = historySuspendDepth === 0 && (stores.has('pages') || stores.has('blocks'));
        if (capturesPages) { stores.add('pages'); stores.add('blocks'); stores.add('pageRevisions'); stores.add('pageHistoryOutbox'); stores.add(META_STORE); }
        const tx = db.transaction([...stores, META_STORE], 'readwrite');
        const snapshots: PageSnapshot[] = [];
        const outboxRows: { id: string; pageId: string; epoch: number; snapshot: PageSnapshot; capturedAt: number }[] = [];
        const completed = new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
        });
        let transactionError: unknown;
        try {
          const meta = tx.objectStore(META_STORE);
          const current = await reqToPromise(meta.get(GENERATION_KEY)) as { value?: number } | undefined;
          if ((current?.value ?? 0) !== localGeneration) throw new GenerationConflictError();
          if (capturesPages) {
            const ids = new Set<string>();
            for (const p of puts.values()) {
              if (p.store === 'pages') ids.add(p.value.id);
              if (p.store === 'blocks') ids.add((p.value as Block).pageId);
            }
            for (const d of deletes.values()) {
              if (d.store === 'pages') ids.add(d.id);
              if (d.store === 'blocks') {
                const old = await reqToPromise(tx.objectStore('blocks').get(d.id)) as Block | undefined;
                if (old) ids.add(old.pageId);
              }
            }
            touchedPageIds = [...ids];
            if (ids.size) {
              const epoch = (await reqToPromise(meta.get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined)?.value ?? 0;
              const now = Date.now();
              const outbox = tx.objectStore('pageHistoryOutbox');
              const revisionsStore = tx.objectStore('pageRevisions');
              const needSnapshotIds: string[] = [];
              for (const id of ids) {
                const pending = await reqToPromise(outbox.index('pageId').getAll(id)) as { id: string; epoch: number }[];
                if (pending.some((entry) => entry.epoch === epoch)) continue;
                const recentRevision = await reqToPromise(revisionsStore.index('pageId').getAll(id)) as (PageRevision & { epoch?: number })[];
                let maxCreated = -1;
                for (const entry of recentRevision) {
                  if ((entry.epoch ?? 0) === epoch && entry.createdAt > maxCreated) maxCreated = entry.createdAt;
                }
                if (maxCreated >= 0 && now - maxCreated < HISTORY_MIN_INTERVAL_MS) continue;
                needSnapshotIds.push(id);
              }
              for (const id of needSnapshotIds) {
                const page = await reqToPromise(tx.objectStore('pages').get(id)) as Page | undefined;
                if (!page) continue;
                const blocks = await reqToPromise(tx.objectStore('blocks').index('pageId').getAll(id)) as Block[];
                const snapshot = createPageSnapshot(page, blocks);
                snapshots.push(snapshot);
              }
            }
          }
          for (const p of puts.values()) tx.objectStore(p.store).put(p.value);
          for (const d of deletes.values()) tx.objectStore(d.store).delete(d.id);
          if (capturesPages && snapshots.length) {
            const epoch = (await reqToPromise(meta.get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined)?.value ?? 0;
            const outbox = tx.objectStore('pageHistoryOutbox');
            const now = Date.now();
            for (const snapshot of snapshots) {
              const row = { id: uid('outbox'), pageId: snapshot.page.id, epoch, snapshot, capturedAt: now };
              outboxRows.push(row);
              outbox.put(row);
            }
          }
          meta.put({ id: GENERATION_KEY, value: localGeneration + 1 });
        } catch (err) {
          abortIfActive(tx);
          await completed.catch(() => {});
          transactionError = err;
        }
        if (!transactionError) {
          try { await completed; } catch (err) { transactionError = err; }
        }
        if (transactionError) {
          if (!capturesPages || !isQuotaError(transactionError)) throw transactionError;
          await commitWithoutHistory(puts, deletes);
          committed = true;
          setHistoryGap(true);
          outboxRows.length = 0;
          commitHandler?.(touchedPageIds);
        }
        if (transactionError) {
          // The primary transaction has already aborted; fallback committed the
          // body without history, so do not await or touch the aborted tx again.
          continue;
        }
        await completed;
        committed = true;
        localGeneration += 1;
        commitHandler?.(touchedPageIds);
        if (outboxRows.length) void drainPageHistoryOutbox().catch(() => {});
      } catch (err) {
        if (!committed) {
          for (const [key, value] of puts) if (!pendingPuts.has(key) && !pendingDeletes.has(key)) pendingPuts.set(key, value);
          for (const [key, value] of deletes) if (!pendingPuts.has(key) && !pendingDeletes.has(key)) pendingDeletes.set(key, value);
        }
        if (err instanceof GenerationConflictError) {
          saveErrorKind = 'conflict';
          retryAttempt = 0;
          setSaveStatus('error');
          conflictHandler?.();
        } else {
          saveErrorKind = isQuotaError(err) ? 'quota' : 'other';
          setSaveStatus('error');
          if (pendingPuts.size > 0 || pendingDeletes.size > 0) {
            const delay = RETRY_DELAYS_MS[Math.min(retryAttempt, RETRY_DELAYS_MS.length - 1)];
            retryAttempt += 1;
            scheduleFlush(delay);
          }
        }
        console.error('[mynote] persist failed', err);
        throw err;
      }
    }
    retryAttempt = 0;
    saveErrorKind = 'other';
    setSaveStatus('saved');
  });
  inFlight = work;
  try { await work; } finally { if (inFlight === work) inFlight = null; }
}

function isQuotaError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'QuotaExceededError' || error.name === 'UnknownError') || error instanceof Error && /quota|disk full/i.test(error.message);
}

async function commitWithoutHistory(puts: Map<string, Pending>, deletes: Map<string, { store: StoreName; id: string }>): Promise<void> {
  const stores = new Set<string>([...Array.from(puts.values(), (p) => p.store), ...Array.from(deletes.values(), (d) => d.store), META_STORE]);
  if (stores.has('pages') || stores.has('blocks')) { stores.add('pages'); stores.add('blocks'); }
  const db = await openDB(), tx = db.transaction([...stores], 'readwrite');
  const complete = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted')); });
  const meta = tx.objectStore(META_STORE);
  try {
    const current = await reqToPromise(meta.get(GENERATION_KEY)) as { value?: number } | undefined;
    if ((current?.value ?? 0) !== localGeneration) throw new GenerationConflictError();
    for (const p of puts.values()) tx.objectStore(p.store).put(p.value);
    for (const d of deletes.values()) tx.objectStore(d.store).delete(d.id);
    meta.put({ id: GENERATION_KEY, value: localGeneration + 1 });
  } catch (error) { abortIfActive(tx); await complete.catch(() => {}); throw error; }
  await complete;
  localGeneration += 1;
}

async function drainPageHistoryOutbox(): Promise<void> {
  // Re-collect rows added while another drain was in flight. That drain may
  // already have passed its last outbox read, so joining its promise alone
  // would let history readers observe an incomplete list.
  while (historyDrain) {
    await historyDrain;
  }
  const work = drainPageHistoryOutboxOnce();
  historyDrain = work;
  try {
    await work;
  } finally {
    if (historyDrain === work) historyDrain = null;
  }
}

async function drainPageHistoryOutboxOnce(): Promise<void> {
  try {
    const db = await openDB();
    if (!generationLoaded) {
      const meta = await reqToPromise(db.transaction(META_STORE, 'readonly').objectStore(META_STORE).get(GENERATION_KEY)) as { value?: number } | undefined;
      if (!generationLoaded) {
        localGeneration = meta?.value ?? 0;
        generationLoaded = true;
      }
    }
    const rows = await reqToPromise(db.transaction('pageHistoryOutbox', 'readonly').objectStore('pageHistoryOutbox').getAll()) as { id: string; pageId: string; epoch: number; snapshot: PageSnapshot; capturedAt: number }[];
    let failed = false;
    for (const row of rows) {
      try {
        await enqueueWrite(() => writeHistory(localGeneration, async (tx) => {
          const outboxStore = tx.objectStore('pageHistoryOutbox');
          const stillPending = await reqToPromise(outboxStore.get(row.id)) as { id: string; epoch: number } | undefined;
          if (!stillPending || stillPending.epoch !== row.epoch) return;
          const revisions = await reqToPromise(tx.objectStore('pageRevisions').index('pageId').getAll(row.pageId)) as (PageRevision & { epoch?: number })[];
          const old = revisions.filter((entry) => (entry.epoch ?? 0) === row.epoch).sort((a, b) => b.createdAt - a.createdAt);
          if (!(old[0] && row.capturedAt - old[0].createdAt < HISTORY_MIN_INTERVAL_MS)) {
            const createdAt = Math.max(row.capturedAt, (old[0]?.createdAt ?? 0) + 1);
            const plan = planPageRevisionAppend(old, row.snapshot, { id: uid('rev'), createdAt });
            const delSet = new Set(plan.deleteIds);
            const nextPool = [
              ...(plan.add ? [plan.add] : []),
              ...old.filter((entry) => !delSet.has(entry.id)),
            ];
            const tiered = prunePageRevisionsTiered(nextPool, {
              now: Math.max(Date.now(), createdAt),
              retentionDays: readHistoryRetentionDays(),
            });
            for (const id of tiered.deleteIds) delSet.add(id);
            for (const delId of delSet) tx.objectStore('pageRevisions').delete(delId);
            if (plan.add && !delSet.has(plan.add.id)) {
              tx.objectStore('pageRevisions').add({ ...plan.add, epoch: row.epoch });
              tx.objectStore(META_STORE).put({ id: `revMeta:${row.pageId}`, epoch: row.epoch, createdAt: plan.add.createdAt });
            }
          } else {
            tx.objectStore(META_STORE).put({ id: `revMeta:${row.pageId}`, epoch: row.epoch, createdAt: old[0].createdAt });
          }
          outboxStore.delete(row.id);
        }));
      } catch (error) {
        console.error('[mynote] history outbox retry failed', error);
        failed = true;
        break;
      }
    }
    const remaining = await reqToPromise(db.transaction('pageHistoryOutbox', 'readonly').objectStore('pageHistoryOutbox').count());
    try { if (remaining) localStorage.setItem(HISTORY_RETRY_KEY, '1'); else localStorage.removeItem(HISTORY_RETRY_KEY); } catch { /* outbox itself remains durable */ }
    historyGapListeners.forEach((listener) => listener());
    if (failed || remaining) throw new Error('页面历史 outbox 尚未全部写入');
  } catch (error) {
    try { localStorage.setItem(HISTORY_RETRY_KEY, '1'); } catch { /* Durable outbox remains the source of truth. */ }
    historyErrorHandler?.();
    historyGapListeners.forEach((listener) => listener());
    throw error;
  }
}

export function persistPut(store: StoreName, value: { id: string }) {
  pendingDeletes.delete(`${store}:${value.id}`);
  pendingPuts.set(`${store}:${value.id}`, { store, value });
  if (saveStatus !== 'error') setSaveStatus('saving');
  scheduleFlush();
}

export function persistDelete(store: StoreName, id: string) {
  pendingPuts.delete(`${store}:${id}`);
  pendingDeletes.set(`${store}:${id}`, { store, id });
  if (saveStatus !== 'error') setSaveStatus('saving');
  scheduleFlush();
}

/** Replace everything (used by import / reset). Safe against partial writes. */
async function advanceHistoryEpoch(tx: IDBTransaction): Promise<void> {
  const meta = tx.objectStore(META_STORE);
  const epoch = await reqToPromise(meta.get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined;
  const serial = await reqToPromise(meta.get(HISTORY_SERIAL_KEY)) as { value?: number } | undefined;
  const next = Math.max(epoch?.value ?? 0, serial?.value ?? 0) + 1;
  meta.put({ id: HISTORY_EPOCH_KEY, value: next });
  meta.put({ id: HISTORY_SERIAL_KEY, value: next });
}

export interface NotebookArchive {
  id: string;
  createdAt: number;
  snapshot: Snapshot;
  epoch: number;
  trash?: TrashItem[];
}

async function archiveBeforeReplace(tx: IDBTransaction): Promise<void> {
  const [notebooks, sections, pages, blocks] = await Promise.all(STORES.map((name) => reqToPromise(tx.objectStore(name).getAll())));
  const trash = await reqToPromise(tx.objectStore('trash').getAll()) as TrashItem[];
  if (!notebooks.length && !trash.length) return;
  const meta = await reqToPromise(tx.objectStore(META_STORE).get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined;
  tx.objectStore('archives').add({ id: uid('archive'), createdAt: Date.now(), epoch: meta?.value ?? 0, snapshot: { notebooks, sections, pages, blocks }, trash });
}

function trashBlocks(trash: TrashItem[]): Block[] {
  return trash.flatMap((item) => 'block' in item ? [item.block] : item.blocks);
}

function blockAssetIds(blocks: Block[]): string[] {
  return blocks.flatMap((block) => revisionAssetIds({ page: { id: block.pageId } as Page, blocks: [block] }));
}

export async function loadArchivedRevisions(epoch: number): Promise<PageRevision[]> {
  const db = await openDB();
  const rows = await reqToPromise(db.transaction('pageRevisions', 'readonly').objectStore('pageRevisions').getAll()) as (PageRevision & { epoch?: number })[];
  return rows.filter((row) => (row.epoch ?? 0) === epoch);
}

export async function loadArchives(): Promise<NotebookArchive[]> {
  const db = await openDB();
  const rows = await reqToPromise(db.transaction('archives', 'readonly').objectStore('archives').getAll()) as NotebookArchive[];
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteArchive(id: string): Promise<void> {
  await enqueueWrite(() => protectedWrite(['archives', 'pageRevisions', META_STORE], localGeneration, async (tx) => {
    const archiveStore = tx.objectStore('archives');
    const target = await reqToPromise(archiveStore.get(id)) as NotebookArchive | undefined;
    if (!target) return;
    archiveStore.delete(id);
    const remaining = (await reqToPromise(archiveStore.getAll()) as NotebookArchive[]).filter((a) => a.id !== id);
    const currentMeta = await reqToPromise(tx.objectStore(META_STORE).get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined;
    const currentEpoch = currentMeta?.value ?? 0;
    const targetEpoch = target.epoch ?? 0;
    if (targetEpoch !== currentEpoch && !remaining.some((a) => (a.epoch ?? 0) === targetEpoch)) {
      const revStore = tx.objectStore('pageRevisions');
      const revisions = await reqToPromise(revStore.getAll()) as (PageRevision & { epoch?: number })[];
      for (const rev of revisions) {
        if ((rev.epoch ?? 0) === targetEpoch) revStore.delete(rev.id);
      }
    }
  }));
}

export async function restoreArchive(id: string): Promise<void> {
  await drainPageHistoryOutbox();
  await enqueueWrite(() => protectedWrite(ALL_STORES, localGeneration, async (tx) => {
    const archive = await reqToPromise(tx.objectStore('archives').get(id)) as NotebookArchive | undefined;
    if (!archive) throw new Error('归档不存在');
    const epoch = archive.epoch ?? 0;
    const revisions = (await reqToPromise(tx.objectStore('pageRevisions').getAll()) as (PageRevision & { epoch?: number })[]).filter((row) => (row.epoch ?? 0) === epoch);
    const assetIds = new Set(revisions.flatMap((revision) => revisionAssetIds(revision.snapshot)));
    const pendingRows = await reqToPromise(tx.objectStore('pageHistoryOutbox').getAll()) as { epoch: number; snapshot: PageSnapshot }[];
    for (const row of pendingRows.filter((entry) => entry.epoch === epoch)) for (const assetId of revisionAssetIds(row.snapshot)) assetIds.add(assetId);
    for (const page of archive.snapshot.pages) {
      for (const assetId of revisionAssetIds({ page, blocks: archive.snapshot.blocks.filter((block) => block.pageId === page.id) })) assetIds.add(assetId);
    }
    for (const assetId of blockAssetIds(trashBlocks(archive.trash ?? []))) assetIds.add(assetId);
    for (const assetId of assetIds) if (!await reqToPromise(tx.objectStore('assets').get(assetId))) throw new Error(`缺少图片资源：${assetId}`);
    await archiveBeforeReplace(tx);
    const meta = tx.objectStore(META_STORE);
    const current = await reqToPromise(meta.get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined;
    const serial = await reqToPromise(meta.get(HISTORY_SERIAL_KEY)) as { value?: number } | undefined;
    const nextEpoch = Math.max(current?.value ?? 0, serial?.value ?? 0, epoch) + 1;
    meta.put({ id: HISTORY_SERIAL_KEY, value: nextEpoch });
    meta.put({ id: HISTORY_EPOCH_KEY, value: nextEpoch });
    const revisionStore = tx.objectStore('pageRevisions');
    for (const revision of revisions) revisionStore.add({ ...revision, id: uid('rev'), epoch: nextEpoch });
    for (const name of STORES) { const store = tx.objectStore(name); store.clear(); for (const row of archive.snapshot[name]) store.put(row); }
    const trashStore = tx.objectStore('trash');
    trashStore.clear();
    for (const item of archive.trash ?? []) trashStore.put(item);
  }));
}

export async function replaceAll(snapshot: Snapshot): Promise<void> {
  await drainPageHistoryOutbox();
  await enqueueWrite(() => protectedWrite(ALL_STORES, localGeneration, async (tx) => {
    await archiveBeforeReplace(tx);
    await advanceHistoryEpoch(tx);
    for (const name of STORES) { const store = tx.objectStore(name); store.clear(); for (const row of snapshot[name]) store.put(row); }
    tx.objectStore('trash').clear();
  }));
}

export async function replaceAllAtGeneration(snapshot: Snapshot, expected: number): Promise<void> {
  await drainPageHistoryOutbox();
  await enqueueWrite(() => protectedWrite(ALL_STORES, expected, async (tx) => {
    await archiveBeforeReplace(tx);
    await advanceHistoryEpoch(tx);
    for (const name of STORES) { const store = tx.objectStore(name); store.clear(); for (const row of snapshot[name]) store.put(row); }
    tx.objectStore('trash').clear();
  }));
}

export interface BackupRestoreExtras {
  trash?: TrashItem[];
  pageRevisions?: (PageRevision & { epoch?: number })[];
  archives?: NotebookArchive[];
  currentHistoryEpoch?: number;
  customTemplates?: PageTemplate[];
}

async function runReplaceBackup(
  snapshot: Snapshot,
  assets: Asset[],
  expected: number,
  extra?: BackupRestoreExtras,
): Promise<void> {
  await drainPageHistoryOutbox();
  await enqueueWrite(() => protectedWrite([...STORES, 'assets', 'trash', 'pageRevisions', 'archives', 'pageHistoryOutbox'], expected, async (tx) => {
    await archiveBeforeReplace(tx);
    await advanceHistoryEpoch(tx);
    const metaStore = tx.objectStore(META_STORE);
    const nextEpoch = (await reqToPromise(metaStore.get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined)?.value ?? 0;
    const currentSerial = (await reqToPromise(metaStore.get(HISTORY_SERIAL_KEY)) as { value?: number } | undefined)?.value ?? nextEpoch;
    let highestEpoch = Math.max(nextEpoch, currentSerial);

    for (const name of STORES) { const store = tx.objectStore(name); store.clear(); for (const row of snapshot[name]) store.put(row); }
    const trashStore = tx.objectStore('trash');
    trashStore.clear();
    for (const item of extra?.trash ?? []) trashStore.put(item);

    const epochMap = new Map<number, number>();
    if (extra?.currentHistoryEpoch !== undefined) {
      epochMap.set(extra.currentHistoryEpoch, nextEpoch);
    }
    const archiveStore = tx.objectStore('archives');
    if (extra?.archives?.length) {
      for (const archive of extra.archives) {
        const origEpoch = archive.epoch ?? 0;
        let mappedEpoch = epochMap.get(origEpoch);
        if (mappedEpoch === undefined) {
          highestEpoch += 1;
          mappedEpoch = highestEpoch;
          epochMap.set(origEpoch, mappedEpoch);
        }
        archiveStore.put({ ...archive, id: uid('archive'), epoch: mappedEpoch });
      }
    }

    if (extra?.pageRevisions?.length) {
      const revStore = tx.objectStore('pageRevisions');
      for (const rev of extra.pageRevisions) {
        let targetEpoch = nextEpoch;
        if (rev.epoch !== undefined) {
          const existingMapped = epochMap.get(rev.epoch);
          if (existingMapped !== undefined) {
            targetEpoch = existingMapped;
          } else if (extra.currentHistoryEpoch !== undefined && rev.epoch !== extra.currentHistoryEpoch) {
            highestEpoch += 1;
            targetEpoch = highestEpoch;
            epochMap.set(rev.epoch, targetEpoch);
          }
        }
        revStore.put({ ...rev, id: uid('rev'), epoch: targetEpoch });
      }
    }

    if (highestEpoch > currentSerial) {
      metaStore.put({ id: HISTORY_SERIAL_KEY, value: highestEpoch });
    }
    if (extra?.customTemplates) {
      metaStore.put({ id: CUSTOM_TEMPLATES_META_KEY, value: extra.customTemplates });
    }
    const store = tx.objectStore('assets'); for (const asset of assets) store.add(asset);
  }));
}

/** Replace notebook data and add remapped backup assets in one transaction. */
export async function replaceBackup(
  snapshot: Snapshot,
  assets: Asset[],
  extra?: BackupRestoreExtras,
): Promise<void> {
  return runReplaceBackup(snapshot, assets, localGeneration, extra);
}

export async function replaceBackupAtGeneration(
  snapshot: Snapshot,
  assets: Asset[],
  expected: number,
  extra?: BackupRestoreExtras,
): Promise<void> {
  return runReplaceBackup(snapshot, assets, expected, extra);
}

export async function applyIncrementalSyncAtGeneration(
  snapshot: Snapshot,
  newAssets: Asset[],
  expected: number,
  customTemplates?: PageTemplate[],
): Promise<void> {
  await drainPageHistoryOutbox();
  await enqueueWrite(() => protectedWrite([...STORES, 'assets', 'pageRevisions', 'pageHistoryOutbox'], expected, async (tx) => {
    const existingPages = await reqToPromise(tx.objectStore('pages').getAll()) as Page[];
    const existingBlocks = await reqToPromise(tx.objectStore('blocks').getAll()) as Block[];
    const blocksByPage = new Map<string, Block[]>();
    for (const b of existingBlocks) {
      const list = blocksByPage.get(b.pageId);
      if (list) list.push(b);
      else blocksByPage.set(b.pageId, [b]);
    }
    const nextBlocksByPage = new Map<string, Block[]>();
    for (const b of snapshot.blocks) {
      const list = nextBlocksByPage.get(b.pageId);
      if (list) list.push(b);
      else nextBlocksByPage.set(b.pageId, [b]);
    }
    const existingPageMap = new Map(existingPages.map((p) => [p.id, p]));
    for (const nextPage of snapshot.pages) {
      const prevPage = existingPageMap.get(nextPage.id);
      if (!prevPage) continue;
      const prevPageBlocks = blocksByPage.get(nextPage.id) ?? [];
      const nextPageBlocks = nextBlocksByPage.get(nextPage.id) ?? [];
      if (
        prevPage.updatedAt !== nextPage.updatedAt ||
        prevPage.title !== nextPage.title ||
        prevPage.sectionId !== nextPage.sectionId ||
        prevPageBlocks.length !== nextPageBlocks.length ||
        JSON.stringify(prevPageBlocks) !== JSON.stringify(nextPageBlocks)
      ) {
        await captureSnapshot(tx, createPageSnapshot(prevPage, prevPageBlocks), true);
      }
    }
    const assetsStore = tx.objectStore('assets');
    for (const asset of newAssets) assetsStore.put(asset);
    if (customTemplates !== undefined) {
      tx.objectStore(META_STORE).put({ id: CUSTOM_TEMPLATES_META_KEY, value: customTemplates });
    }
    for (const name of STORES) {
      const store = tx.objectStore(name);
      const currentRows = await reqToPromise(store.getAll()) as { id: string }[];
      const currentById = new Map<string, string>();
      for (const row of currentRows) {
        currentById.set(row.id, JSON.stringify(row));
      }
      const nextRows = snapshot[name] as { id: string }[];
      const nextIds = new Set<string>();
      for (const row of nextRows) {
        nextIds.add(row.id);
        const prevSerialized = currentById.get(row.id);
        if (prevSerialized === undefined || prevSerialized !== JSON.stringify(row)) {
          store.put(row);
        }
      }
      for (const row of currentRows) {
        if (!nextIds.has(row.id)) store.delete(row.id);
      }
    }
  }));
}

export async function loadCurrentEpochRevisions(): Promise<PageRevision[]> {
  await drainPageHistoryOutbox();
  const db = await openDB();
  const tx = db.transaction(['pageRevisions', META_STORE], 'readonly');
  const [rows, meta] = await Promise.all([
    reqToPromise(tx.objectStore('pageRevisions').getAll()) as Promise<(PageRevision & { epoch?: number })[]>,
    reqToPromise(tx.objectStore(META_STORE).get(HISTORY_EPOCH_KEY)) as Promise<{ value?: number } | undefined>,
  ]);
  const epoch = meta?.value ?? 0;
  return rows.filter((row) => (row.epoch ?? 0) === epoch);
}

export async function loadCurrentHistoryEpoch(): Promise<number> {
  const db = await openDB();
  const meta = await reqToPromise(db.transaction(META_STORE, 'readonly').objectStore(META_STORE).get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined;
  return meta?.value ?? 0;
}

export async function loadAllRevisions(): Promise<(PageRevision & { epoch?: number })[]> {
  await drainPageHistoryOutbox();
  const db = await openDB();
  return (await reqToPromise(db.transaction('pageRevisions', 'readonly').objectStore('pageRevisions').getAll())) as (PageRevision & { epoch?: number })[];
}

export async function saveCustomTemplatesToDb(templates: PageTemplate[]): Promise<void> {
  await enqueueWrite(() => protectedWrite([], localGeneration, (tx) => {
    tx.objectStore(META_STORE).put({ id: CUSTOM_TEMPLATES_META_KEY, value: templates });
  }));
}

export async function getMetaValue<T>(key: string): Promise<T | undefined> {
  const db = await openDB();
  const row = await reqToPromise(db.transaction(META_STORE, 'readonly').objectStore(META_STORE).get(key)) as { value?: T } | undefined;
  return row?.value;
}

export async function setMetaValue<T>(
  key: string,
  value: T,
  options?: { bumpGeneration?: boolean },
): Promise<void> {
  if (options?.bumpGeneration === false) {
    await enqueueWrite(async () => {
      const db = await openDB();
      const tx = db.transaction([META_STORE], 'readwrite');
      const complete = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      });
      tx.objectStore(META_STORE).put({ id: key, value });
      await complete;
    });
    return;
  }
  await enqueueWrite(() => protectedWrite([], localGeneration, (tx) => {
    tx.objectStore(META_STORE).put({ id: key, value });
  }));
}

if (typeof window !== 'undefined') {
  setCustomTemplatesPersistHook(saveCustomTemplatesToDb);
}

async function protectedWrite(stores: readonly string[], expected: number, write: (tx: IDBTransaction) => unknown): Promise<void> {
  const db = await openDB(); const tx = db.transaction([...new Set([...stores, META_STORE])], 'readwrite');
  const complete = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted')); });
  try {
    const meta = tx.objectStore(META_STORE);
    const current = await reqToPromise(meta.get(GENERATION_KEY)) as { value?: number } | undefined;
    if ((current?.value ?? 0) !== expected) throw new GenerationConflictError();
    await write(tx); meta.put({ id: GENERATION_KEY, value: expected + 1 });
  } catch (error) {
    tx.abort();
    await complete.catch(() => {});
    if (error instanceof AssetInUseError) {
      throw error;
    }
    setSaveStatus('error');
    if (error instanceof GenerationConflictError) {
      saveErrorKind = 'conflict';
      conflictHandler?.();
    } else {
      saveErrorKind = isQuotaError(error) ? 'quota' : 'other';
    }
    throw error;
  }
  try { await complete; } catch (error) { setSaveStatus('error'); throw error; }
  localGeneration = expected + 1; commitHandler?.([]);
}

async function writeHistory(expected: number, write: (tx: IDBTransaction) => Promise<void>): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(['pageRevisions', 'pageHistoryOutbox', META_STORE], 'readwrite');
  const complete = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted')); });
  try {
    const current = await reqToPromise(tx.objectStore(META_STORE).get(GENERATION_KEY)) as { value?: number } | undefined;
    if ((current?.value ?? 0) !== expected) throw new GenerationConflictError();
    await write(tx);
  } catch (error) {
    tx.abort(); await complete.catch(() => {});
    if (error instanceof GenerationConflictError) {
      saveErrorKind = 'conflict';
      setSaveStatus('error');
      conflictHandler?.();
    }
    throw error;
  }
  await complete;
}

/**
 * Queue the difference between the current page and its restored snapshot.
 * The batch commits these operations together with any other pending edits.
 */
export function replacePageBlocks(previous: Block[], blocks: Block[]): void {
  const restoredIds = new Set(blocks.map((block) => block.id));
  for (const block of previous) {
    if (!restoredIds.has(block.id)) persistDelete('blocks', block.id);
  }
  for (const block of blocks) persistPut('blocks', block);
}

/* ------------------------------------------------------------------ *
 * Assets (image binaries)
 * ------------------------------------------------------------------ */

export async function putAsset(asset: Asset): Promise<void> {
  await enqueueWrite(() => protectedWrite(['assets'], localGeneration, (tx) => tx.objectStore('assets').put(asset)));
}

export async function getAsset(id: string): Promise<Asset | undefined> {
  const db = await openDB();
  const tx = db.transaction('assets', 'readonly');
  const result = await reqToPromise(tx.objectStore('assets').get(id));
  return result as Asset | undefined;
}

/** Used by import to reuse an identical picture instead of storing a copy. */
export async function listAssets(): Promise<Asset[]> {
  const db = await openDB();
  const tx = db.transaction('assets', 'readonly');
  const result = await reqToPromise(tx.objectStore('assets').getAll());
  return result as Asset[];
}

/** Find an existing local asset with the same SHA-256 digest for local deduplication. */
export async function findAssetBySha256(sha256: string): Promise<Asset | undefined> {
  if (!sha256) return undefined;
  const db = await openDB();
  if (usingNativeSqlite) {
    const raw = await sqliteFindBySha256('assets', sha256).catch(() => null);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Asset;
    parsed.blob = new Blob([], { type: parsed.mime || 'application/octet-stream' });
    return parsed;
  }
  const tx = db.transaction('assets', 'readonly');
  const store = tx.objectStore('assets');
  let matched: Asset | undefined;
  await forEachStoreValue<Asset>(store, (asset) => {
    if (!matched && asset.sha256 === sha256) matched = asset;
  });
  return matched;
}

async function forEachStoreValue<T>(store: IDBObjectStore, visitor: (value: T) => void): Promise<void> {
  if (typeof store.openCursor === 'function') {
    await new Promise<void>((resolve, reject) => {
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) { resolve(); return; }
        visitor(cursor.value as T);
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    return;
  }
  const rows = (await reqToPromise(store.getAll())) as T[];
  for (const row of rows) visitor(row);
}

async function collectTemplateAssetsFromTx(tx: IDBTransaction): Promise<string[]> {
  let idbTemplates: PageTemplate[] = [];
  try {
    const row = await reqToPromise(tx.objectStore(META_STORE).get(CUSTOM_TEMPLATES_META_KEY)) as { value?: PageTemplate[] } | undefined;
    if (Array.isArray(row?.value)) idbTemplates = row.value;
  } catch { /* META_STORE may not be in readonly tx if mocked */ }
  const combined = idbTemplates.length > 0 ? idbTemplates : loadCustomTemplates();
  return collectTemplateAssetIds(combined);
}

async function collectReferencedAssetIds(tx: IDBTransaction): Promise<Set<string>> {
  const refs = new Set<string>();
  const addFromBlocks = (blocks: Block[]) => {
    for (const id of blockAssetIds(blocks)) refs.add(id);
  };
  await forEachStoreValue<Block>(tx.objectStore('blocks'), (block) => addFromBlocks([block]));
  await forEachStoreValue<TrashItem>(tx.objectStore('trash'), (item) => addFromBlocks(trashBlocks([item])));
  await forEachStoreValue<PageRevision>(tx.objectStore('pageRevisions'), (revision) => {
    for (const id of revisionAssetIds(revision.snapshot)) refs.add(id);
  });
  await forEachStoreValue<{ snapshot: PageSnapshot }>(tx.objectStore('pageHistoryOutbox'), (entry) => {
    for (const id of revisionAssetIds(entry.snapshot)) refs.add(id);
  });
  await forEachStoreValue<NotebookArchive>(tx.objectStore('archives'), (archive) => {
    addFromBlocks([...archive.snapshot.blocks, ...trashBlocks(archive.trash ?? [])]);
  });
  for (const id of await collectTemplateAssetsFromTx(tx)) refs.add(id);
  return refs;
}

async function listAssetIdsOnly(store: IDBObjectStore): Promise<string[]> {
  if (typeof store.openKeyCursor === 'function') {
    const keys: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const req = store.openKeyCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) { resolve(); return; }
        keys.push(String(cursor.primaryKey));
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    return keys;
  }
  const rows = (await reqToPromise(store.getAll())) as Asset[];
  return rows.map((row) => row.id);
}

let orphanCleanupInFlight: Promise<number> | null = null;
let orphanCleanupPending = false;

/** Delete image blobs no block, trash item, revision, archive or custom template references. */
export async function cleanupOrphanAssets(): Promise<number> {
  if (orphanCleanupInFlight) {
    orphanCleanupPending = true;
    return orphanCleanupInFlight;
  }
  const runOnce = async (): Promise<number> => {
    await flush();
    const db = await openDB();
    const readonlyTx = db.transaction(['assets', 'blocks', 'trash', 'pageRevisions', 'pageHistoryOutbox', 'archives', META_STORE], 'readonly');
    const [refs, allAssetIds] = await Promise.all([
      collectReferencedAssetIds(readonlyTx),
      listAssetIdsOnly(readonlyTx.objectStore('assets')),
    ]);
    const candidates = allAssetIds.filter((id) => !refs.has(id));
    if (candidates.length === 0) return 0;

    let removed = 0;
    const fsFilesToDelete: { sha256: string; ext: string }[] = [];
    await enqueueWrite(() => protectedWrite(['assets', 'blocks', 'trash', 'pageRevisions', 'pageHistoryOutbox', 'archives'], localGeneration, async (tx) => {
      const liveRefs = await collectReferencedAssetIds(tx);
      const assetStore = tx.objectStore('assets');
      const removedIds = new Set<string>();
      const removedFs: Asset[] = [];
      const toDelete = candidates.filter((id) => !liveRefs.has(id));
      if (toDelete.length === 0) return;

      if (toDelete.length > 16) {
        const allAssets = (await reqToPromise(assetStore.getAll())) as Asset[];
        const deleteSet = new Set(toDelete);
        const remainingHashes = new Set<string>();
        for (const asset of allAssets) {
          if (deleteSet.has(asset.id)) {
            if (asset.storage === 'fs' && asset.sha256) removedFs.push(asset);
            assetStore.delete(asset.id);
            removedIds.add(asset.id);
            removed += 1;
          } else if (asset.sha256) {
            remainingHashes.add(asset.sha256);
          }
        }
        const seenFs = new Set<string>();
        for (const asset of removedFs) {
          if (asset.sha256 && !remainingHashes.has(asset.sha256) && !seenFs.has(asset.sha256)) {
            seenFs.add(asset.sha256);
            fsFilesToDelete.push({ sha256: asset.sha256, ext: asset.ext || extractExtFromName(asset.name, asset.mime) });
          }
        }
      } else {
        for (const id of toDelete) {
          const existing = await reqToPromise(assetStore.get(id)) as Asset | undefined;
          if (existing?.storage === 'fs' && existing.sha256) removedFs.push(existing);
          assetStore.delete(id);
          removedIds.add(id);
          removed += 1;
        }
        if (removedFs.length > 0) {
          const remainingHashes = new Set<string>();
          await forEachStoreValue<Asset>(assetStore, (asset) => {
            if (!removedIds.has(asset.id) && asset.sha256) remainingHashes.add(asset.sha256);
          });
          const seenFs = new Set<string>();
          for (const asset of removedFs) {
            if (asset.sha256 && !remainingHashes.has(asset.sha256) && !seenFs.has(asset.sha256)) {
              seenFs.add(asset.sha256);
              fsFilesToDelete.push({ sha256: asset.sha256, ext: asset.ext || extractExtFromName(asset.name, asset.mime) });
            }
          }
        }
      }
    }));

    const FS_CHUNK = 12;
    for (let i = 0; i < fsFilesToDelete.length; i += FS_CHUNK) {
      const slice = fsFilesToDelete.slice(i, i + FS_CHUNK);
      await Promise.all(slice.map(async (item) => {
        await deleteVaultAttachment(item.sha256, item.ext).catch(() => {});
        await deletePersistentPreviewForSha256(item.sha256).catch(() => {});
      }));
      if (i + FS_CHUNK < fsFilesToDelete.length) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    return removed;
  };

  const task = (async () => {
    let total = 0;
    try {
      do {
        orphanCleanupPending = false;
        total += await runOnce();
      } while (orphanCleanupPending);
      return total;
    } finally {
      orphanCleanupInFlight = null;
    }
  })();
  orphanCleanupInFlight = task;
  return task;
}

export async function deleteAsset(id: string): Promise<void> {
  await flush();
  let fsToDelete: { sha256: string; ext: string } | null = null;
  await enqueueWrite(() => protectedWrite(['assets', 'blocks', 'trash', 'pageRevisions', 'pageHistoryOutbox', 'archives'], localGeneration, async (tx) => {
    const hasAsset = (blocks: Block[]) => blockAssetIds(blocks).includes(id);
    const blocks = await reqToPromise(tx.objectStore('blocks').getAll()) as Block[];
    if (hasAsset(blocks)) throw new AssetInUseError('图片仍被页面内容引用');
    const trash = await reqToPromise(tx.objectStore('trash').getAll()) as TrashItem[];
    if (hasAsset(trashBlocks(trash))) throw new AssetInUseError('图片仍被回收站引用');
    const revisions = await reqToPromise(tx.objectStore('pageRevisions').getAll()) as PageRevision[];
    if (revisions.some((revision) => revisionAssetIds(revision.snapshot).includes(id))) throw new AssetInUseError('图片仍被页面历史引用');
    const outbox = await reqToPromise(tx.objectStore('pageHistoryOutbox').getAll()) as { snapshot: PageSnapshot }[];
    if (outbox.some((entry) => revisionAssetIds(entry.snapshot).includes(id))) throw new AssetInUseError('图片仍被待写入的页面历史引用');
    const archives = await reqToPromise(tx.objectStore('archives').getAll()) as NotebookArchive[];
    if (archives.some((archive) => hasAsset([...archive.snapshot.blocks, ...trashBlocks(archive.trash ?? [])]))) throw new AssetInUseError('图片仍被笔记归档引用');
    const templateRefs = await collectTemplateAssetsFromTx(tx);
    if (templateRefs.includes(id)) throw new AssetInUseError('图片仍被自定义模板引用');
    const assetStore = tx.objectStore('assets');
    const target = await reqToPromise(assetStore.get(id)) as Asset | undefined;
    assetStore.delete(id);
    if (target?.storage === 'fs' && target.sha256) {
      let stillUsed = false;
      await forEachStoreValue<Asset>(assetStore, (asset) => {
        if (asset.id !== id && asset.sha256 === target.sha256) stillUsed = true;
      });
      if (!stillUsed) {
        fsToDelete = { sha256: target.sha256, ext: target.ext || extractExtFromName(target.name, target.mime) };
      }
    }
  }));
  if (fsToDelete) {
    const target = fsToDelete as { sha256: string; ext: string };
    await deleteVaultAttachment(target.sha256, target.ext).catch(() => {});
    await deletePersistentPreviewForSha256(target.sha256).catch(() => {});
  }
}

async function capturePage(tx: IDBTransaction, pageId: string, force = false): Promise<void> {
  const page = await reqToPromise(tx.objectStore('pages').get(pageId)) as Page | undefined;
  if (!page) return;
  const blocks = await reqToPromise(tx.objectStore('blocks').index('pageId').getAll(pageId)) as Block[];
  await captureSnapshot(tx, createPageSnapshot(page, blocks), force);
}

async function captureSnapshot(tx: IDBTransaction, snapshot: PageSnapshot, force = false): Promise<void> {
  const store = tx.objectStore('pageRevisions');
  const epoch = (await reqToPromise(tx.objectStore(META_STORE).get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined)?.value ?? 0;
  const old = (await reqToPromise(store.index('pageId').getAll(snapshot.page.id)) as (PageRevision & { epoch?: number })[]).filter((entry) => (entry.epoch ?? 0) === epoch);
  old.sort((a, b) => b.createdAt - a.createdAt);
  if (!force && old[0] && Date.now() - old[0].createdAt < HISTORY_MIN_INTERVAL_MS) return;
  const createdAt = Math.max(Date.now(), (old[0]?.createdAt ?? 0) + 1);
  const plan = planPageRevisionAppend(old, snapshot, { id: uid('rev'), createdAt });
  const delSet = new Set(plan.deleteIds);
  const nextPool = [
    ...(plan.add ? [plan.add] : []),
    ...old.filter((entry) => !delSet.has(entry.id)),
  ];
  const tiered = prunePageRevisionsTiered(nextPool, {
    now: Math.max(Date.now(), createdAt),
    retentionDays: readHistoryRetentionDays(),
  });
  for (const id of tiered.deleteIds) delSet.add(id);
  for (const delId of delSet) store.delete(delId);
  if (plan.add && !delSet.has(plan.add.id)) {
    store.add({ ...plan.add, epoch });
    tx.objectStore(META_STORE).put({ id: `revMeta:${snapshot.page.id}`, epoch, createdAt: plan.add.createdAt });
  }
}

export async function loadPageRevisions(pageId: string): Promise<PageRevision[]> {
  // Make committed-but-not-yet-drained history visible; failures propagate so
  // the UI can report history unavailability instead of showing stale data.
  await drainPageHistoryOutbox();
  const db = await openDB();
  const tx = db.transaction(['pageRevisions', META_STORE], 'readonly');
  const [rows, meta] = await Promise.all([reqToPromise(tx.objectStore('pageRevisions').index('pageId').getAll(pageId)) as Promise<(PageRevision & { epoch?: number })[]>, reqToPromise(tx.objectStore(META_STORE).get(HISTORY_EPOCH_KEY)) as Promise<{ value?: number } | undefined>]);
  return rows.filter((row) => (row.epoch ?? 0) === (meta?.value ?? 0)).sort((a, b) => b.createdAt - a.createdAt);
}

export async function restorePageRevision(pageId: string, revisionId: string): Promise<PageSnapshot> {
  let restored: PageSnapshot | undefined;
  await enqueueWrite(() => protectedWrite(['pages', 'blocks', 'pageRevisions'], localGeneration, async (tx) => {
    const page = await reqToPromise(tx.objectStore('pages').get(pageId)) as Page | undefined;
    const revision = await reqToPromise(tx.objectStore('pageRevisions').get(revisionId)) as (PageRevision & { epoch?: number }) | undefined;
    const epoch = (await reqToPromise(tx.objectStore(META_STORE).get(HISTORY_EPOCH_KEY)) as { value?: number } | undefined)?.value ?? 0;
    if (!page || !revision || (revision.epoch ?? 0) !== epoch || revision.pageId !== pageId || revision.snapshot.page.id !== pageId) throw new Error('页面或历史版本不存在');
    await capturePage(tx, pageId, true);
    const blocksStore = tx.objectStore('blocks');
    const current = await reqToPromise(blocksStore.index('pageId').getAll(pageId)) as Block[];
    const snapshot = createPageSnapshot(revision.snapshot.page, revision.snapshot.blocks);
    for (const block of snapshot.blocks) {
      const existing = await reqToPromise(blocksStore.get(block.id)) as Block | undefined;
      if (existing && existing.pageId !== pageId) throw new Error('历史内容块与其他页面冲突');
    }
    const restoredPage: Page = {
      ...snapshot.page,
      sectionId: page.sectionId,
      parentId: page.parentId,
      order: page.order,
      collapsed: page.collapsed,
      ...(page.pinned ? { pinned: true, pinnedAt: page.pinnedAt ?? Date.now() } : { pinned: undefined, pinnedAt: undefined }),
      updatedAt: Date.now(),
    };
    if (!page.pinned) {
      delete restoredPage.pinned;
      delete restoredPage.pinnedAt;
    }
    // Restoring content must never change the page's current access protection:
    // old snapshots may predate the lock or contain a previous password.
    delete restoredPage.lockHash;
    delete restoredPage.lockSalt;
    delete restoredPage.lockHint;
    if (page.lockHash) {
      restoredPage.lockHash = page.lockHash;
      restoredPage.lockSalt = page.lockSalt;
      restoredPage.lockHint = page.lockHint;
    }
    for (const block of current) blocksStore.delete(block.id);
    for (const block of snapshot.blocks) blocksStore.put(block);
    tx.objectStore('pages').put(restoredPage);
    restored = { page: restoredPage, blocks: snapshot.blocks };
  }));
  return restored!;
}

/* ------------------------------------------------------------------ *
 * Trash (restorable deletions)
 * ------------------------------------------------------------------ */

export async function loadTrash(): Promise<TrashItem[]> {
  const db = await openDB();
  const tx = db.transaction('trash', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('trash').getAll())) as TrashItem[];
  return rows.sort((a, b) => b.deletedAt - a.deletedAt);
}

export async function putTrashItem(item: TrashItem): Promise<void> {
  await enqueueWrite(() => protectedWrite(['trash'], localGeneration, (tx) => tx.objectStore('trash').put(item)));
}

export async function deleteTrashItem(id: string): Promise<void> {
  await enqueueWrite(() => protectedWrite(['trash'], localGeneration, (tx) => tx.objectStore('trash').delete(id)));
}

export async function trashStructure(item: import('./types').StructureTrashItem): Promise<void> {
  await enqueueWrite(() => protectedWrite([...STORES, 'trash'], localGeneration, async (tx) => {
    const store = item.kind === 'notebook' ? 'notebooks' : item.kind === 'section' ? 'sections' : 'pages';
    if (!await reqToPromise(tx.objectStore(store).get(item.rootId))) throw new Error('原记录不存在');
    tx.objectStore('trash').add(item);
    for (const name of STORES) for (const row of item[name]) tx.objectStore(name).delete(row.id);
  }));
}

function equalTrashValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => equalTrashValue(value, b[i]));
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && equalTrashValue(left[key], right[key]));
}

export async function restoreStructure(item: import('./types').StructureTrashItem): Promise<void> {
  await enqueueWrite(() => protectedWrite([...STORES, 'trash'], localGeneration, async (tx) => {
    const stored = await reqToPromise(tx.objectStore('trash').get(item.id)) as TrashItem | undefined;
    if (!stored) throw new Error('回收记录不存在');
    if (!equalTrashValue(stored, item)) throw new Error('回收记录已更改，请重新加载后重试');
    if (item.kind === 'section' && !await reqToPromise(tx.objectStore('notebooks').get(item.sections[0]?.notebookId))) throw new Error('原笔记本不存在，请先恢复原笔记本');
    let pagesToWrite = item.pages;
    if (item.kind === 'page') {
      const root = item.pages.find((p) => p.id === item.rootId);
      if (!root) throw new Error('原页面不存在');
      let targetSectionId = root.sectionId;
      if (root.parentId && !item.pages.some((p) => p.id === root.parentId)) {
        const liveParent = await reqToPromise(tx.objectStore('pages').get(root.parentId)) as Page | undefined;
        if (!liveParent) throw new Error('原父页面不存在，请先恢复父页面');
        targetSectionId = liveParent.sectionId;
      }
      if (!await reqToPromise(tx.objectStore('sections').get(targetSectionId))) throw new Error('原分节不存在，请先恢复原分节');
      if (targetSectionId !== root.sectionId) {
        pagesToWrite = item.pages.map((p) => ({ ...p, sectionId: targetSectionId }));
      }
    }
    for (const name of STORES) {
      const rows = name === 'pages' ? pagesToWrite : item[name];
      for (const row of rows) tx.objectStore(name).add(row);
    }
    tx.objectStore('trash').delete(item.id);
  }));
}

export async function restoreBlock(item: import('./types').BlockTrashItem): Promise<void> {
  await enqueueWrite(() => protectedWrite(['blocks', 'pages', 'trash'], localGeneration, async (tx) => {
    const stored = await reqToPromise(tx.objectStore('trash').get(item.id)) as TrashItem | undefined;
    if (!stored) throw new Error('回收记录不存在');
    if (!equalTrashValue(stored, item)) throw new Error('回收记录已更改，请重新加载后重试');
    if (!await reqToPromise(tx.objectStore('pages').get(item.pageId))) throw new Error('原页面不存在，请先恢复原页面');
    tx.objectStore('blocks').add(item.block);
    tx.objectStore('trash').delete(item.id);
  }));
}

export async function removeTrash(
  ids: string[],
  options?: { clearAll?: boolean; knownDeadPageIds?: string[] },
): Promise<void> {
  if (ids.length === 0 && !options?.clearAll) return;
  await enqueueWrite(() => protectedWrite(['trash', 'pageRevisions', 'pageHistoryOutbox'], localGeneration, async (tx) => {
    const trashStore = tx.objectStore('trash');
    const revStore = tx.objectStore('pageRevisions');
    const outboxStore = tx.objectStore('pageHistoryOutbox');
    const metaStore = tx.objectStore(META_STORE);
    const deadPageIds = new Set<string>(options?.knownDeadPageIds ?? []);

    if (options?.clearAll) {
      if (!options.knownDeadPageIds) {
        const allTrash = (await reqToPromise(trashStore.getAll())) as TrashItem[];
        for (const item of allTrash) {
          if (item && 'pages' in item && Array.isArray(item.pages)) {
            for (const page of item.pages) deadPageIds.add(page.id);
          }
        }
      }
      trashStore.clear();
    } else if (ids.length > 8) {
      const idSet = new Set(ids);
      if (!options?.knownDeadPageIds) {
        const allTrash = (await reqToPromise(trashStore.getAll())) as TrashItem[];
        for (const item of allTrash) {
          if (idSet.has(item.id) && 'pages' in item && Array.isArray(item.pages)) {
            for (const page of item.pages) deadPageIds.add(page.id);
          }
        }
      }
      for (const id of idSet) trashStore.delete(id);
    } else {
      for (const id of ids) {
        if (!options?.knownDeadPageIds) {
          const item = await reqToPromise(trashStore.get(id)) as TrashItem | undefined;
          if (item && 'pages' in item && Array.isArray(item.pages)) {
            for (const page of item.pages) deadPageIds.add(page.id);
          }
        }
        trashStore.delete(id);
      }
    }

    if (deadPageIds.size > 8) {
      const [allRevs, allPending] = await Promise.all([
        reqToPromise(revStore.getAll()) as Promise<PageRevision[]>,
        reqToPromise(outboxStore.getAll()) as Promise<{ id: string; pageId?: string }[]>,
      ]);
      for (const rev of allRevs) {
        if (deadPageIds.has(rev.pageId)) revStore.delete(rev.id);
      }
      for (const row of allPending) {
        if (row.pageId && deadPageIds.has(row.pageId)) outboxStore.delete(row.id);
      }
      for (const pageId of deadPageIds) metaStore.delete(`revMeta:${pageId}`);
    } else {
      for (const pageId of deadPageIds) {
        const revs = await reqToPromise(revStore.index('pageId').getAll(pageId)) as PageRevision[];
        for (const rev of revs) revStore.delete(rev.id);
        const pending = await reqToPromise(outboxStore.index('pageId').getAll(pageId)) as { id: string }[];
        for (const row of pending) outboxStore.delete(row.id);
        metaStore.delete(`revMeta:${pageId}`);
      }
    }
  }));
}

export async function deletePageRevision(pageId: string, revisionId: string): Promise<void> {
  await flush();
  await drainPageHistoryOutbox().catch(() => {});
  await enqueueWrite(() => protectedWrite(['pageRevisions'], localGeneration, async (tx) => {
    const store = tx.objectStore('pageRevisions');
    const rev = await reqToPromise(store.get(revisionId)) as PageRevision | undefined;
    if (rev && rev.pageId === pageId) store.delete(revisionId);
  }));
}

export async function clearPageRevisions(pageId: string): Promise<number> {
  await flush();
  await drainPageHistoryOutbox().catch(() => {});
  let removed = 0;
  await enqueueWrite(() => protectedWrite(['pageRevisions', 'pageHistoryOutbox'], localGeneration, async (tx) => {
    const revStore = tx.objectStore('pageRevisions');
    const outboxStore = tx.objectStore('pageHistoryOutbox');
    const revs = await reqToPromise(revStore.index('pageId').getAll(pageId)) as PageRevision[];
    for (const rev of revs) {
      revStore.delete(rev.id);
      removed += 1;
    }
    const pending = await reqToPromise(outboxStore.index('pageId').getAll(pageId)) as { id: string }[];
    for (const row of pending) outboxStore.delete(row.id);
    tx.objectStore(META_STORE).delete(`revMeta:${pageId}`);
  }));
  return removed;
}

export async function clearAllPageRevisions(): Promise<number> {
  await flush();
  await drainPageHistoryOutbox().catch(() => {});
  let removed = 0;
  await enqueueWrite(() => protectedWrite(['pageRevisions', 'pageHistoryOutbox'], localGeneration, async (tx) => {
    const revStore = tx.objectStore('pageRevisions');
    removed = await reqToPromise(revStore.count());
    revStore.clear();
    tx.objectStore('pageHistoryOutbox').clear();
    const metaStore = tx.objectStore(META_STORE);
    await forEachStoreValue<{ id: string }>(metaStore, (row) => {
      if (typeof row?.id === 'string' && row.id.startsWith('revMeta:')) metaStore.delete(row.id);
    });
  }));
  return removed;
}

/** Remove ghost revisions of permanently deleted pages and apply tiered retention to active pages. */
export async function pruneExpiredAndOrphanRevisions(retentionDays = readHistoryRetentionDays()): Promise<number> {
  await flush();
  await drainPageHistoryOutbox().catch(() => {});
  let removed = 0;
  const now = Date.now();
  await enqueueWrite(() => protectedWrite(['pages', 'trash', 'pageRevisions', 'pageHistoryOutbox'], localGeneration, async (tx) => {
    const livePageIds = new Set<string>();
    await forEachStoreValue<Page>(tx.objectStore('pages'), (p) => livePageIds.add(p.id));
    await forEachStoreValue<TrashItem>(tx.objectStore('trash'), (item) => {
      if ('pages' in item && Array.isArray(item.pages)) {
        for (const p of item.pages) livePageIds.add(p.id);
      } else if ('pageId' in item && item.pageId) {
        livePageIds.add(item.pageId);
      }
    });
    const revStore = tx.objectStore('pageRevisions');
    const outboxStore = tx.objectStore('pageHistoryOutbox');
    const byPage = new Map<string, (PageRevision & { epoch?: number })[]>();
    await forEachStoreValue<PageRevision & { epoch?: number }>(revStore, (rev) => {
      if (!livePageIds.has(rev.pageId)) {
        revStore.delete(rev.id);
        removed += 1;
        return;
      }
      const list = byPage.get(rev.pageId) ?? [];
      list.push(rev);
      byPage.set(rev.pageId, list);
    });
    for (const [, list] of byPage) {
      const { deleteIds } = prunePageRevisionsTiered(list, { now, retentionDays });
      for (const delId of deleteIds) {
        revStore.delete(delId);
        removed += 1;
      }
    }
    await forEachStoreValue<{ id: string; pageId: string }>(outboxStore, (row) => {
      if (!livePageIds.has(row.pageId)) outboxStore.delete(row.id);
    });
  }));
  return removed;
}

/** Automatically purge trash items older than the configured retention period. */
export async function purgeExpiredTrash(retentionDays = readTrashRetentionDays()): Promise<number> {
  if (retentionDays <= 0) return 0;
  await flush();
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const items = await loadTrash();
  const expiredIds = items.filter((item) => Number.isFinite(item.deletedAt) && item.deletedAt < cutoff).map((item) => item.id);
  if (expiredIds.length === 0) return 0;
  await removeTrash(expiredIds);
  return expiredIds.length;
}

export interface StorageBucket {
  count: number;
  bytes: number;
}

export interface StorageBreakdown {
  active: StorageBucket;
  /** Active image assets referenced by live pages (count + bytes). */
  activeImages: StorageBucket;
  /** Active non-image attachment assets referenced by live pages (count + bytes). */
  activeAttachments: StorageBucket;
  trashOnly: StorageBucket;
  historyOnly: StorageBucket;
  archiveOrTemplateOnly: StorageBucket;
  orphan: StorageBucket;
  total: StorageBucket;
  blockCount: number;
  revisionCount: number;
  trashCount: number;
}

const IMAGE_ASSET_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|svg|avif|ico|heic|heif|tiff?)$/i;

function isImageAsset(asset: Asset): boolean {
  if (typeof asset.mime === 'string' && asset.mime.toLowerCase().startsWith('image/')) {
    return true;
  }
  return IMAGE_ASSET_EXT_RE.test(asset.name ?? '');
}

export async function getStorageBreakdown(): Promise<StorageBreakdown> {
  await flush();
  const db = await openDB();
  const tx = db.transaction(['assets', 'blocks', 'trash', 'pageRevisions', 'pageHistoryOutbox', 'archives', META_STORE], 'readonly');
  const activeRefs = new Set<string>();
  const trashRefs = new Set<string>();
  const historyRefs = new Set<string>();
  const otherRefs = new Set<string>();
  let blockCount = 0;
  let revisionCount = 0;
  let trashCount = 0;

  await forEachStoreValue<Block>(tx.objectStore('blocks'), (block) => {
    blockCount += 1;
    for (const id of blockAssetIds([block])) activeRefs.add(id);
  });
  await forEachStoreValue<TrashItem>(tx.objectStore('trash'), (item) => {
    trashCount += 1;
    for (const id of blockAssetIds(trashBlocks([item]))) trashRefs.add(id);
  });
  await forEachStoreValue<PageRevision>(tx.objectStore('pageRevisions'), (rev) => {
    revisionCount += 1;
    for (const id of revisionAssetIds(rev.snapshot)) historyRefs.add(id);
  });
  await forEachStoreValue<{ snapshot: PageSnapshot }>(tx.objectStore('pageHistoryOutbox'), (entry) => {
    for (const id of revisionAssetIds(entry.snapshot)) historyRefs.add(id);
  });
  await forEachStoreValue<NotebookArchive>(tx.objectStore('archives'), (archive) => {
    for (const id of blockAssetIds([...archive.snapshot.blocks, ...trashBlocks(archive.trash ?? [])])) otherRefs.add(id);
  });
  for (const id of await collectTemplateAssetsFromTx(tx)) otherRefs.add(id);

  const breakdown: StorageBreakdown = {
    active: { count: 0, bytes: 0 },
    activeImages: { count: 0, bytes: 0 },
    activeAttachments: { count: 0, bytes: 0 },
    trashOnly: { count: 0, bytes: 0 },
    historyOnly: { count: 0, bytes: 0 },
    archiveOrTemplateOnly: { count: 0, bytes: 0 },
    orphan: { count: 0, bytes: 0 },
    total: { count: 0, bytes: 0 },
    blockCount,
    revisionCount,
    trashCount,
  };

  await forEachStoreValue<Asset>(tx.objectStore('assets'), (asset) => {
    const bytes = typeof asset.size === 'number' && asset.size > 0 ? asset.size : (asset.blob?.size ?? 0);
    breakdown.total.count += 1;
    breakdown.total.bytes += bytes;
    if (activeRefs.has(asset.id)) {
      breakdown.active.count += 1;
      breakdown.active.bytes += bytes;
      if (isImageAsset(asset)) {
        breakdown.activeImages.count += 1;
        breakdown.activeImages.bytes += bytes;
      } else {
        breakdown.activeAttachments.count += 1;
        breakdown.activeAttachments.bytes += bytes;
      }
    } else if (trashRefs.has(asset.id)) {
      breakdown.trashOnly.count += 1;
      breakdown.trashOnly.bytes += bytes;
    } else if (historyRefs.has(asset.id)) {
      breakdown.historyOnly.count += 1;
      breakdown.historyOnly.bytes += bytes;
    } else if (otherRefs.has(asset.id)) {
      breakdown.archiveOrTemplateOnly.count += 1;
      breakdown.archiveOrTemplateOnly.bytes += bytes;
    } else {
      breakdown.orphan.count += 1;
      breakdown.orphan.bytes += bytes;
    }
  });

  return breakdown;
}

export interface AutoStorageMaintenanceResult {
  purgedTrash: number;
  prunedRevisions: number;
  removedAssets: number;
}

export async function runAutoStorageMaintenance(): Promise<AutoStorageMaintenanceResult> {
  const purgedTrash = await purgeExpiredTrash().catch(() => 0);
  const prunedRevisions = await pruneExpiredAndOrphanRevisions().catch(() => 0);
  const removedAssets = await cleanupOrphanAssets().catch(() => 0);
  return { purgedTrash, prunedRevisions, removedAssets };
}

/**
 * Wipe all local notes, trash, page revisions, archives, outbox, and assets
 * (including native `attachments/` vault files and any leftover legacy IndexedDB),
 * and seed a single fresh blank snapshot. Preserves `meta['sqliteMigrated']`.
 *
 * Bypasses generation-conflict checks so the user can always recover and reset
 * even if a prior write left the tab in a conflict/error state.
 */
export async function wipeAllLocalData(freshSnapshot: Snapshot): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingPuts.clear();
  pendingDeletes.clear();
  if (inFlight) {
    await inFlight.catch(() => {});
  }
  const fsFilesToDelete = new Map<string, { sha256: string; ext: string }>();
  let nextGeneration = localGeneration + 1;
  await enqueueWrite(async () => {
    const db = await openDB();
    const tx = db.transaction([...ALL_STORES, META_STORE], 'readwrite');
    const complete = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
    try {
      const assetStore = tx.objectStore('assets');
      await forEachStoreValue<Asset>(assetStore, (asset) => {
        if (asset.sha256) {
          const ext = asset.ext || extractExtFromName(asset.name, asset.mime);
          fsFilesToDelete.set(`${asset.sha256}.${ext}`, { sha256: asset.sha256, ext });
        }
      });
      await advanceHistoryEpoch(tx);
      for (const name of ALL_STORES) {
        tx.objectStore(name).clear();
      }
      for (const name of STORES) {
        const store = tx.objectStore(name);
        for (const row of freshSnapshot[name]) store.put(row);
      }
      const meta = tx.objectStore(META_STORE);
      const current = await reqToPromise(meta.get(GENERATION_KEY)) as { value?: number } | undefined;
      nextGeneration = Math.max(current?.value ?? 0, localGeneration) + 1;
      meta.put({ id: GENERATION_KEY, value: nextGeneration });
    } catch (error) {
      abortIfActive(tx);
      await complete.catch(() => {});
      throw error;
    }
    await complete;
    localGeneration = nextGeneration;
    generationLoaded = true;
    saveErrorKind = 'other';
    setSaveStatus('saved');
    commitHandler?.([]);
  });
  for (const item of fsFilesToDelete.values()) {
    await deleteVaultAttachment(item.sha256, item.ext).catch(() => {});
  }
  await clearPersistentPreviewCache().catch(() => {});
  if (isUsingNativeSqlite() && typeof indexedDB !== 'undefined') {
    try {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase(DB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    } catch {
      // ignore legacy IDB deletion errors
    }
  }
}

/* ------------------------------------------------------------------ *
 * Environment helpers
 * ------------------------------------------------------------------ */

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function estimateRecordBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    if (!json) return 0;
    return utf8Encoder ? utf8Encoder.encode(json).byteLength : json.length * 2;
  } catch {
    return 0;
  }
}

async function estimateDatabaseBytes(): Promise<number> {
  await flush();
  const db = await openDB();
  const storeNames = [...ALL_STORES, META_STORE];
  const tx = db.transaction(storeNames, 'readonly');
  let total = 0;
  for (const name of storeNames) {
    if (name === 'assets') {
      await forEachStoreValue<Asset>(tx.objectStore('assets'), (asset) => {
        const binaryBytes = typeof asset.size === 'number' && asset.size > 0
          ? asset.size
          : (asset.blob?.size ?? 0);
        // Count binary payload plus approximate metadata record overhead without cloning the Blob.
        total += binaryBytes + 256;
      });
    } else {
      await forEachStoreValue<unknown>(tx.objectStore(name), (row) => {
        total += estimateRecordBytes(row);
      });
    }
  }
  return total;
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  let browserUsage = 0;
  let quota = 0;
  let hasBrowserEstimate = false;
  try {
    const est = await navigator.storage?.estimate?.();
    if (est) {
      hasBrowserEstimate = true;
      browserUsage = typeof est.usage === 'number' && Number.isFinite(est.usage) ? est.usage : 0;
      quota = typeof est.quota === 'number' && Number.isFinite(est.quota) ? est.quota : 0;
    }
  } catch {
    // Ignore unsupported StorageManager implementations (e.g. restricted WebViews).
  }

  let dbBytes = 0;
  let hasDbEstimate = false;
  try {
    dbBytes = await estimateDatabaseBytes();
    hasDbEstimate = true;
  } catch {
    // Best-effort fallback if the database is not available.
  }

  if (!hasBrowserEstimate && !hasDbEstimate) return null;
  // Android WebView (Capacitor) and native SQLite desktop builds often report 0 or under-report
  // via navigator.storage.estimate(); return the larger of the browser estimate and measured DB bytes.
  return {
    usage: Math.max(browserUsage, dbBytes),
    quota,
  };
}

let bypassBeforeUnload = false;

export function allowNextUnload() {
  bypassBeforeUnload = true;
}

if (typeof window !== 'undefined') {
  void openDB().then(() => drainPageHistoryOutbox()).catch(() => {});
  window.addEventListener('storage', (event) => {
    if (event.key === HISTORY_GAP_KEY) {
      historyGap = event.newValue === '1';
      historyGapListeners.forEach((listener) => listener());
    }
  });
  window.addEventListener('beforeunload', (event) => {
    beforeFlushHandler?.();
    // Never trap the user on an explicit reload or a multi-tab/sync generation conflict.
    if (bypassBeforeUnload || saveStatus === 'saved') return;
    if (saveStatus === 'error' && saveErrorKind === 'conflict') return;
    if (saveStatus !== 'saving' && pendingPuts.size === 0 && pendingDeletes.size === 0) return;
    event.preventDefault();
    event.returnValue = '';
    void flush().catch(() => {});
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      beforeFlushHandler?.();
      void flush().catch(() => {});
    }
  });
}
