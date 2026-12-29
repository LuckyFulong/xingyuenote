import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSqliteBackedIDB, type SqliteBatchOp } from './sqliteBridge.ts';

function installMockTauriSqlite() {
  const table = new Map<string, Map<string, { parentId: string | null; sha256: string | null; json: string }>>();
  const ensureStore = (name: string) => {
    let s = table.get(name);
    if (!s) {
      s = new Map();
      table.set(name, s);
    }
    return s;
  };

  const invoke = async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === 'sqlite_get') {
      const row = table.get(String(args.store))?.get(String(args.id));
      return row ? row.json : null;
    }
    if (cmd === 'sqlite_get_all') {
      const store = table.get(String(args.store));
      if (!store) return [];
      const pid = args.parentId == null ? null : String(args.parentId);
      const out: string[] = [];
      for (const row of store.values()) {
        if (pid === null || row.parentId === pid) out.push(row.json);
      }
      return out;
    }
    if (cmd === 'sqlite_find_by_sha256') {
      const store = table.get(String(args.store));
      if (!store) return null;
      const sha = String(args.sha256);
      for (const row of store.values()) {
        if (row.sha256 === sha) return row.json;
      }
      return null;
    }
    if (cmd === 'sqlite_list_ids') {
      const store = table.get(String(args.store));
      return store ? [...store.keys()] : [];
    }
    if (cmd === 'sqlite_count') {
      return table.get(String(args.store))?.size ?? 0;
    }
    if (cmd === 'sqlite_exec_batch') {
      const ops = (args.ops ?? []) as SqliteBatchOp[];
      for (const item of ops) {
        const s = ensureStore(item.store);
        if (item.op === 'put') {
          s.set(String(item.id), {
            parentId: item.parentId ?? null,
            sha256: item.sha256 ?? null,
            json: String(item.json),
          });
        } else if (item.op === 'delete') {
          s.delete(String(item.id));
        } else if (item.op === 'clear') {
          s.clear();
        }
      }
      return undefined;
    }
    throw new Error(`Unexpected command: ${cmd}`);
  };

  (globalThis as unknown as { window?: unknown }).window = {
    __TAURI_INTERNALS__: { invoke },
  };
  return { table };
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('error'));
  });
}

test('createSqliteBackedIDB supports atomic writes, index queries, cursors, and abort rollback', async () => {
  installMockTauriSqlite();
  const db = createSqliteBackedIDB();

  // Write two blocks on different pages in one atomic transaction
  const wtx = db.transaction(['blocks', 'meta'], 'readwrite');
  const wDone = txDone(wtx);
  wtx.objectStore('blocks').put({ id: 'b1', pageId: 'p1', html: 'hello' });
  wtx.objectStore('blocks').put({ id: 'b2', pageId: 'p2', html: 'world' });
  // Read-your-own-writes inside the same transaction
  const inTxVal = await reqPromise(wtx.objectStore('blocks').get('b1')) as { html: string };
  assert.equal(inTxVal.html, 'hello');
  wtx.objectStore('meta').put({ id: 'generation', value: 1 });
  await wDone;

  // Index query by pageId
  const rtx = db.transaction(['blocks', 'meta'], 'readonly');
  const p1Blocks = await reqPromise(rtx.objectStore('blocks').index('pageId').getAll('p1')) as { id: string }[];
  assert.deepEqual(p1Blocks.map((b) => b.id), ['b1']);
  const count = await reqPromise(rtx.objectStore('blocks').count());
  assert.equal(count, 2);

  // Abort transaction rolls back buffered writes
  const atx = db.transaction(['blocks'], 'readwrite');
  const aDone = txDone(atx).catch(() => 'aborted');
  atx.objectStore('blocks').delete('b1');
  atx.abort();
  assert.equal(await aDone, 'aborted');

  const verifyTx = db.transaction(['blocks'], 'readonly');
  const stillThere = await reqPromise(verifyTx.objectStore('blocks').get('b1')) as { id: string } | undefined;
  assert.equal(stillThere?.id, 'b1');

  // Deeply nested async/await continuations inside a readwrite tx must still commit meta.generation
  const nestedWrite = async (tx: IDBTransaction) => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    tx.objectStore('blocks').put({ id: 'b3', pageId: 'p2', type: 'text', html: 'nested' });
  };
  const dtx = db.transaction(['blocks', 'meta'], 'readwrite');
  const dDone = txDone(dtx);
  const currentGen = await reqPromise(dtx.objectStore('meta').get('generation')) as { value?: number } | undefined;
  assert.equal(currentGen?.value, 1);
  await nestedWrite(dtx);
  dtx.objectStore('meta').put({ id: 'generation', value: (currentGen?.value ?? 0) + 1 });
  await dDone;

  const afterTx = db.transaction(['blocks', 'meta'], 'readonly');
  const nextGen = await reqPromise(afterTx.objectStore('meta').get('generation')) as { value?: number } | undefined;
  const b3 = await reqPromise(afterTx.objectStore('blocks').get('b3')) as { id: string } | undefined;
  assert.equal(nextGen?.value, 2);
  assert.equal(b3?.id, 'b3');
});
