import { getMynoteNativePlugin, isCapacitorRuntime, isTauriRuntime, tauriInvoke } from './platform.ts';
import { extractExtFromName, hasNativeAttachmentVault, putVaultAttachment } from './attachmentVault.ts';
import { sha256BlobHex } from './cryptoHash.ts';
import type { Asset } from './types';

export interface SqliteBatchOp {
  op: 'put' | 'delete' | 'clear';
  store: string;
  id?: string;
  parentId?: string | null;
  sha256?: string | null;
  json?: string;
}

export function hasNativeSqlite(): boolean {
  if (isTauriRuntime()) return true;
  if (isCapacitorRuntime()) {
    const plugin = getMynoteNativePlugin();
    return Boolean(
      plugin
      && typeof plugin.sqliteGet === 'function'
      && typeof plugin.sqliteGetAll === 'function'
      && typeof plugin.sqliteExecBatch === 'function',
    );
  }
  return false;
}

export async function sqliteGet(store: string, id: string): Promise<string | null> {
  if (isTauriRuntime()) {
    return tauriInvoke<string | null>('sqlite_get', { store, id });
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.sqliteGet) {
    const res = await plugin.sqliteGet({ store, id });
    return res?.json ?? null;
  }
  return null;
}

export async function sqliteGetAll(store: string, parentId?: string | null): Promise<string[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<string[]>('sqlite_get_all', { store, parentId: parentId ?? null });
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.sqliteGetAll) {
    const res = await plugin.sqliteGetAll({ store, parentId: parentId ?? null });
    return Array.isArray(res?.rows) ? res.rows : [];
  }
  return [];
}

export async function sqliteFindBySha256(store: string, sha256: string): Promise<string | null> {
  if (isTauriRuntime()) {
    return tauriInvoke<string | null>('sqlite_find_by_sha256', { store, sha256 });
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.sqliteFindBySha256) {
    const res = await plugin.sqliteFindBySha256({ store, sha256 });
    return res?.json ?? null;
  }
  return null;
}

export async function sqliteListIds(store: string): Promise<string[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<string[]>('sqlite_list_ids', { store });
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.sqliteListIds) {
    const res = await plugin.sqliteListIds({ store });
    return Array.isArray(res?.ids) ? res.ids : [];
  }
  return [];
}

export async function sqliteCount(store: string): Promise<number> {
  if (isTauriRuntime()) {
    return tauriInvoke<number>('sqlite_count', { store });
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.sqliteCount) {
    const res = await plugin.sqliteCount({ store });
    return typeof res?.count === 'number' ? res.count : 0;
  }
  return 0;
}

export async function sqliteExecBatch(ops: SqliteBatchOp[]): Promise<void> {
  if (ops.length === 0) return;
  if (isTauriRuntime()) {
    await tauriInvoke<void>('sqlite_exec_batch', { ops });
    return;
  }
  const plugin = getMynoteNativePlugin();
  if (plugin?.sqliteExecBatch) {
    await plugin.sqliteExecBatch({ ops });
  }
}

function extractParentId(store: string, value: Record<string, unknown>): string | null {
  if (store === 'sections') return typeof value.notebookId === 'string' ? value.notebookId : null;
  if (store === 'pages') return typeof value.sectionId === 'string' ? value.sectionId : null;
  if (store === 'blocks' || store === 'pageRevisions' || store === 'pageHistoryOutbox') {
    return typeof value.pageId === 'string' ? value.pageId : null;
  }
  return null;
}

function extractSha256(store: string, value: Record<string, unknown>): string | null {
  if (store === 'assets' && typeof value.sha256 === 'string' && value.sha256) {
    return value.sha256;
  }
  return null;
}

function serializeRecord(store: string, value: Record<string, unknown>): string {
  if (store === 'assets') {
    // Strip Blob instance before JSON serialization; binary data lives in native attachments/.
    const { blob: _blob, ...rest } = value;
    return JSON.stringify(rest);
  }
  return JSON.stringify(value);
}

function deserializeRecord(store: string, raw: string): Record<string, unknown> {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (store === 'assets') {
    const mime = typeof parsed.mime === 'string' ? parsed.mime : 'application/octet-stream';
    parsed.blob = new Blob([], { type: mime });
  }
  return parsed;
}

interface FakeReq<T> {
  result: T;
  error: Error | null;
  onsuccess: ((ev: Event) => void) | null;
  onerror: ((ev: Event) => void) | null;
}

function makeReq<T>(): FakeReq<T> {
  return {
    result: undefined as unknown as T,
    error: null,
    onsuccess: null,
    onerror: null,
  };
}

const MAX_CONCURRENT_SPILLS = 4;
let vaultSpillProgressHook: ((done: number, total: number) => void) | null = null;

export function setVaultSpillProgressHook(cb: ((done: number, total: number) => void) | null): void {
  vaultSpillProgressHook = cb;
}

async function runSpillTasksWithLimit(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  const total = tasks.length;
  if (total === 0) return;
  let nextIdx = 0;
  let done = 0;
  const workerCount = Math.min(limit, total);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= total) return;
      await tasks[idx]();
      done += 1;
      vaultSpillProgressHook?.(done, total);
    }
  });
  await Promise.all(workers);
}

/**
 * IDBDatabase-compatible adapter backed by native SQLite (`xingyuenote.db`).
 * Supports atomic transactions (buffered ops flushed via `sqliteExecBatch`),
 * read-your-own-writes within a transaction, secondary index queries, and cursors.
 */
export function createSqliteBackedIDB(): IDBDatabase {
  const dbObj = {
    name: 'xingyuenote',
    version: 6,
    onversionchange: null as (() => void) | null,
    close() {},
    transaction(storeNames: string | string[], mode: IDBTransactionMode = 'readonly'): IDBTransaction {
      const allowed = new Set(Array.isArray(storeNames) ? storeNames : [storeNames]);
      const isWrite = mode === 'readwrite';
      const ops: SqliteBatchOp[] = [];
      const pendingSpillTasks: Array<() => Promise<void>> = [];
      // In-transaction overlay for read-your-own-writes
      const clearedStores = new Set<string>();
      const overlayPuts = new Map<string, Map<string, Record<string, unknown>>>();
      const overlayDeletes = new Map<string, Set<string>>();

      let pendingReads = 0;
      let aborted = false;
      let finished = false;
      let commitTimer: ReturnType<typeof setTimeout> | null = null;
      let commitGeneration = 0;

      const cancelScheduledCommit = () => {
        if (commitTimer !== null) {
          clearTimeout(commitTimer);
          commitTimer = null;
        }
      };

      const txObj: Record<string, unknown> = {
        mode,
        error: null as Error | null,
        oncomplete: null as ((ev: Event) => void) | null,
        onabort: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        abort() {
          if (finished) return;
          cancelScheduledCommit();
          aborted = true;
          finished = true;
          ops.length = 0;
          const cb = txObj.onabort as ((ev: Event) => void) | null;
          queueMicrotask(() => cb?.(new Event('abort')));
        },
      };

      const finishTx = async () => {
        if (finished || aborted) return;
        finished = true;
        try {
          if (isWrite) {
            if (pendingSpillTasks.length > 0) {
              await runSpillTasksWithLimit(pendingSpillTasks, MAX_CONCURRENT_SPILLS);
            }
            if (aborted) return;
            if (ops.length > 0) {
              await sqliteExecBatch(ops);
            }
          }
          if (aborted) return;
          const cb = txObj.oncomplete as ((ev: Event) => void) | null;
          cb?.(new Event('complete'));
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          txObj.error = error;
          const errCb = txObj.onerror as ((ev: Event) => void) | null;
          const abortCb = txObj.onabort as ((ev: Event) => void) | null;
          errCb?.(new Event('error'));
          abortCb?.(new Event('abort'));
        }
      };

      const scheduleAutoCommit = () => {
        if (finished || aborted || pendingReads > 0) return;
        cancelScheduledCommit();
        const gen = ++commitGeneration;
        // Commit on a macrotask turn so all chained async/await microtask continuations
        // inside a transaction callback finish issuing follow-up ops before SQLite commit.
        commitTimer = setTimeout(() => {
          commitTimer = null;
          if (finished || aborted || pendingReads > 0) return;
          if (gen !== commitGeneration) {
            scheduleAutoCommit();
            return;
          }
          void finishTx();
        }, 0);
      };

      const runRead = <T>(fn: () => Promise<T>): IDBRequest<T> => {
        const req = makeReq<T>();
        cancelScheduledCommit();
        pendingReads += 1;
        commitGeneration += 1;
        void fn()
          .then((result) => {
            req.result = result;
            pendingReads -= 1;
            req.onsuccess?.(new Event('success'));
            scheduleAutoCommit();
          })
          .catch((err) => {
            req.error = err instanceof Error ? err : new Error(String(err));
            pendingReads -= 1;
            req.onerror?.(new Event('error'));
            scheduleAutoCommit();
          });
        return req as unknown as IDBRequest<T>;
      };

      const recordPut = (store: string, rawVal: Record<string, unknown>, isAdd: boolean): IDBRequest<IDBValidKey> => {
        const req = makeReq<IDBValidKey>();
        if (finished || aborted) {
          queueMicrotask(() => {
            req.error = new Error('Transaction already finished');
            req.onerror?.(new Event('error'));
          });
          return req as unknown as IDBRequest<IDBValidKey>;
        }
        cancelScheduledCommit();
        const id = String(rawVal.id);
        let value = rawVal;

        // If an Asset with non-empty Blob is written on native, ensure it's stored in attachments/ vault.
        if (store === 'assets' && hasNativeAttachmentVault()) {
          const asset = rawVal as unknown as Asset;
          if (asset.blob && asset.blob.size > 0 && asset.storage !== 'fs') {
            const copy = { ...rawVal };
            value = copy;
            pendingSpillTasks.push(async () => {
              const sha = (typeof copy.sha256 === 'string' && copy.sha256) ? copy.sha256 : await sha256BlobHex(asset.blob);
              const ext = (typeof copy.ext === 'string' && copy.ext)
                ? copy.ext
                : extractExtFromName(String(copy.name || 'asset'), String(copy.mime || asset.blob.type || 'application/octet-stream'));
              await putVaultAttachment(sha, ext, asset.blob);
              copy.sha256 = sha;
              copy.ext = ext;
              copy.size = asset.blob.size;
              copy.storage = 'fs';
              // Release the in-memory Blob reference once spilled to native attachments/
              delete copy.blob;
              // Update buffered op with upgraded metadata
              for (let i = ops.length - 1; i >= 0; i -= 1) {
                if (ops[i].op === 'put' && ops[i].store === 'assets' && ops[i].id === id) {
                  ops[i].sha256 = sha;
                  ops[i].json = serializeRecord('assets', copy);
                  break;
                }
              }
            });
          }
        }

        let putsMap = overlayPuts.get(store);
        if (!putsMap) {
          putsMap = new Map();
          overlayPuts.set(store, putsMap);
        }
        putsMap.set(id, value);
        overlayDeletes.get(store)?.delete(id);

        ops.push({
          op: 'put',
          store,
          id,
          parentId: extractParentId(store, value),
          sha256: extractSha256(store, value),
          json: serializeRecord(store, value),
        });
        void isAdd;
        commitGeneration += 1;
        queueMicrotask(() => {
          req.result = id;
          req.onsuccess?.(new Event('success'));
          scheduleAutoCommit();
        });
        return req as unknown as IDBRequest<IDBValidKey>;
      };

      const mergeRows = (store: string, baseRows: Record<string, unknown>[], parentId?: string | null): Record<string, unknown>[] => {
        const byId = new Map<string, Record<string, unknown>>();
        if (!clearedStores.has(store)) {
          for (const row of baseRows) {
            const id = String(row.id);
            if (!overlayDeletes.get(store)?.has(id)) byId.set(id, row);
          }
        }
        const putsMap = overlayPuts.get(store);
        if (putsMap) {
          for (const [id, val] of putsMap) {
            if (parentId != null && extractParentId(store, val) !== parentId) continue;
            byId.set(id, val);
          }
        }
        return [...byId.values()];
      };

      txObj.objectStore = (name: string) => {
        if (!allowed.has(name)) {
          throw new Error(`Object store '${name}' not in transaction scope`);
        }
        const storeApi = {
          get(key: IDBValidKey) {
            const id = String(key);
            return runRead(async () => {
              const putVal = overlayPuts.get(name)?.get(id);
              if (putVal) return putVal;
              if (clearedStores.has(name) || overlayDeletes.get(name)?.has(id)) return undefined;
              const raw = await sqliteGet(name, id);
              return raw ? deserializeRecord(name, raw) : undefined;
            });
          },
          getAll() {
            return runRead(async () => {
              const rawRows = clearedStores.has(name) ? [] : await sqliteGetAll(name);
              const parsed = rawRows.map((r) => deserializeRecord(name, r));
              return mergeRows(name, parsed);
            });
          },
          count() {
            return runRead(async () => {
              if (!clearedStores.has(name) && !overlayPuts.get(name)?.size && !overlayDeletes.get(name)?.size) {
                return sqliteCount(name);
              }
              const rawRows = clearedStores.has(name) ? [] : await sqliteGetAll(name);
              const parsed = rawRows.map((r) => deserializeRecord(name, r));
              return mergeRows(name, parsed).length;
            });
          },
          put(val: Record<string, unknown>) {
            return recordPut(name, val, false);
          },
          add(val: Record<string, unknown>) {
            return recordPut(name, val, true);
          },
          delete(key: IDBValidKey) {
            const req = makeReq<undefined>();
            if (finished || aborted) {
              queueMicrotask(() => {
                req.error = new Error('Transaction already finished');
                req.onerror?.(new Event('error'));
              });
              return req as unknown as IDBRequest<undefined>;
            }
            cancelScheduledCommit();
            const id = String(key);
            overlayPuts.get(name)?.delete(id);
            let dels = overlayDeletes.get(name);
            if (!dels) {
              dels = new Set();
              overlayDeletes.set(name, dels);
            }
            dels.add(id);
            ops.push({ op: 'delete', store: name, id });
            commitGeneration += 1;
            queueMicrotask(() => {
              req.result = undefined;
              req.onsuccess?.(new Event('success'));
              scheduleAutoCommit();
            });
            return req as unknown as IDBRequest<undefined>;
          },
          clear() {
            const req = makeReq<undefined>();
            if (finished || aborted) {
              queueMicrotask(() => {
                req.error = new Error('Transaction already finished');
                req.onerror?.(new Event('error'));
              });
              return req as unknown as IDBRequest<undefined>;
            }
            cancelScheduledCommit();
            clearedStores.add(name);
            overlayPuts.delete(name);
            overlayDeletes.delete(name);
            ops.push({ op: 'clear', store: name });
            commitGeneration += 1;
            queueMicrotask(() => {
              req.result = undefined;
              req.onsuccess?.(new Event('success'));
              scheduleAutoCommit();
            });
            return req as unknown as IDBRequest<undefined>;
          },
          index(_indexName: string) {
            return {
              getAll(query?: IDBValidKey) {
                const pid = query != null ? String(query) : null;
                return runRead(async () => {
                  const rawRows = clearedStores.has(name) ? [] : await sqliteGetAll(name, pid);
                  const parsed = rawRows.map((r) => deserializeRecord(name, r));
                  return mergeRows(name, parsed, pid);
                });
              },
            };
          },
          openCursor() {
            const req = makeReq<{ value: Record<string, unknown>; primaryKey: string; continue: () => void } | null>();
            cancelScheduledCommit();
            pendingReads += 1;
            commitGeneration += 1;
            void (async () => {
              try {
                const rawRows = clearedStores.has(name) ? [] : await sqliteGetAll(name);
                const rows = mergeRows(name, rawRows.map((r) => deserializeRecord(name, r)));
                let idx = 0;
                const step = () => {
                  if (idx >= rows.length) {
                    req.result = null;
                    pendingReads -= 1;
                    req.onsuccess?.(new Event('success'));
                    scheduleAutoCommit();
                    return;
                  }
                  const value = rows[idx++];
                  req.result = {
                    value,
                    primaryKey: String(value.id),
                    continue: () => queueMicrotask(step),
                  };
                  req.onsuccess?.(new Event('success'));
                };
                step();
              } catch (err) {
                req.error = err instanceof Error ? err : new Error(String(err));
                pendingReads -= 1;
                req.onerror?.(new Event('error'));
                scheduleAutoCommit();
              }
            })();
            return req as unknown as IDBRequest<IDBCursorWithValue | null>;
          },
          openKeyCursor() {
            const req = makeReq<{ primaryKey: string; continue: () => void } | null>();
            cancelScheduledCommit();
            pendingReads += 1;
            commitGeneration += 1;
            void (async () => {
              try {
                const baseIds = clearedStores.has(name) ? [] : await sqliteListIds(name);
                const idSet = new Set<string>();
                for (const id of baseIds) {
                  if (!overlayDeletes.get(name)?.has(id)) idSet.add(id);
                }
                const putsMap = overlayPuts.get(name);
                if (putsMap) {
                  for (const id of putsMap.keys()) idSet.add(id);
                }
                const ids = [...idSet];
                let idx = 0;
                const step = () => {
                  if (idx >= ids.length) {
                    req.result = null;
                    pendingReads -= 1;
                    req.onsuccess?.(new Event('success'));
                    scheduleAutoCommit();
                    return;
                  }
                  const primaryKey = ids[idx++];
                  req.result = {
                    primaryKey,
                    continue: () => queueMicrotask(step),
                  };
                  req.onsuccess?.(new Event('success'));
                };
                step();
              } catch (err) {
                req.error = err instanceof Error ? err : new Error(String(err));
                pendingReads -= 1;
                req.onerror?.(new Event('error'));
                scheduleAutoCommit();
              }
            })();
            return req as unknown as IDBRequest<IDBCursor | null>;
          },
        };
        return storeApi;
      };

      scheduleAutoCommit();
      return txObj as unknown as IDBTransaction;
    },
  };

  return dbObj as unknown as IDBDatabase;
}

const MIGRATION_STORES = [
  'notebooks',
  'sections',
  'pages',
  'blocks',
  'assets',
  'trash',
  'pageRevisions',
  'archives',
  'pageHistoryOutbox',
  'meta',
] as const;

/**
 * One-time lossless migration from legacy WebView IndexedDB into native SQLite
 * (`xingyuenote.db`) + native `attachments/` vault.
 * - If SQLite already has notebooks/pages (e.g. user moved folder to a new PC), skips IDB.
 * - Moves legacy IDB image/attachment Blobs into `attachments/` (`storage: 'fs'`).
 */
export async function migrateLegacyIdbToSqliteIfNeeded(
  openLegacyIdb: () => Promise<IDBDatabase>,
): Promise<boolean> {
  const already = await sqliteGet('meta', 'sqliteMigrated').catch(() => null);
  if (already) return false;

  const [nbCount, pageCount] = await Promise.all([
    sqliteCount('notebooks').catch(() => 0),
    sqliteCount('pages').catch(() => 0),
  ]);
  if (nbCount > 0 || pageCount > 0) {
    await sqliteExecBatch([
      {
        op: 'put',
        store: 'meta',
        id: 'sqliteMigrated',
        json: JSON.stringify({ id: 'sqliteMigrated', value: Date.now() }),
      },
    ]);
    return false;
  }

  if (typeof indexedDB === 'undefined') {
    await sqliteExecBatch([
      {
        op: 'put',
        store: 'meta',
        id: 'sqliteMigrated',
        json: JSON.stringify({ id: 'sqliteMigrated', value: Date.now() }),
      },
    ]);
    return false;
  }

  let legacyDb: IDBDatabase | null = null;
  try {
    legacyDb = await openLegacyIdb();
    const existingStores = MIGRATION_STORES.filter((s) => legacyDb!.objectStoreNames.contains(s));
    if (existingStores.length === 0) {
      await sqliteExecBatch([
        {
          op: 'put',
          store: 'meta',
          id: 'sqliteMigrated',
          json: JSON.stringify({ id: 'sqliteMigrated', value: Date.now() }),
        },
      ]);
      return false;
    }

    const readStore = (storeName: string): Promise<Record<string, unknown>[]> =>
      new Promise((resolve, reject) => {
        const tx = legacyDb!.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve((req.result ?? []) as Record<string, unknown>[]);
        req.onerror = () => reject(req.error);
      });

    const ops: SqliteBatchOp[] = [];
    let migratedRecords = 0;

    for (const storeName of existingStores) {
      const rows = await readStore(storeName);
      for (const row of rows) {
        if (!row || typeof row.id !== 'string') continue;
        let record = row;
        if (storeName === 'assets') {
          const asset = row as unknown as Asset;
          if (asset.blob && asset.blob.size > 0 && asset.storage !== 'fs' && hasNativeAttachmentVault()) {
            const sha = asset.sha256 || await sha256BlobHex(asset.blob);
            const ext = asset.ext || extractExtFromName(asset.name || 'asset', asset.mime || asset.blob.type || 'application/octet-stream');
            const saved = await putVaultAttachment(sha, ext, asset.blob).catch(() => null);
            if (saved) {
              record = {
                ...row,
                sha256: sha,
                ext,
                size: asset.blob.size,
                storage: 'fs',
              };
            }
          }
        }
        ops.push({
          op: 'put',
          store: storeName,
          id: String(record.id),
          parentId: extractParentId(storeName, record),
          sha256: extractSha256(storeName, record),
          json: serializeRecord(storeName, record),
        });
        migratedRecords += 1;
      }
    }

    ops.push({
      op: 'put',
      store: 'meta',
      id: 'sqliteMigrated',
      json: JSON.stringify({ id: 'sqliteMigrated', value: Date.now(), migratedRecords }),
    });

    // Commit in chunks of 400 ops to keep native IPC payloads small and responsive.
    const CHUNK = 400;
    for (let i = 0; i < ops.length; i += CHUNK) {
      await sqliteExecBatch(ops.slice(i, i + CHUNK));
    }
    return migratedRecords > 0;
  } finally {
    legacyDb?.close();
  }
}

export interface RollingBackupEntry {
  filename: string;
  dateLabel: string;
  sizeBytes: number;
  modifiedMs: number;
}

export async function listSqliteRollingBackups(): Promise<RollingBackupEntry[]> {
  if (!hasNativeSqlite()) return [];
  return tauriInvoke<RollingBackupEntry[]>('sqlite_list_rolling_backups');
}

export async function openSqliteBackupsDir(): Promise<string> {
  return tauriInvoke<string>('sqlite_open_backups_dir');
}

export async function restoreSqliteRollingBackup(filename: string): Promise<void> {
  await tauriInvoke<void>('sqlite_restore_rolling_backup', { filename });
}
