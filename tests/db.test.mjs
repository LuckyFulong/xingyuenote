import assert from 'node:assert/strict';
import { test } from 'node:test';

let failOpen = false;
let abortWrite = false;
let nextWriteError;
let failHistoryWrite = false;
let onWrite;
const records = new Map();
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: (key) => storage.delete(key),
};
const database = {
  objectStoreNames: { contains: () => true },
  close() {},
  transaction(stores, mode) {
    const names = Array.isArray(stores) ? stores : [stores];
    const operations = [];
    let aborted = false;
    const tx = {
      error: null,
      objectStore(store) {
        return {
          get(id) {
            const req = {};
            queueMicrotask(() => { req.result = records.get(`${store}:${id}`); req.onsuccess?.(); });
            return req;
          },
          getAll() {
            const req = {};
            queueMicrotask(() => { req.result = [...records.entries()].filter(([key]) => key.startsWith(`${store}:`)).map(([, row]) => row); req.onsuccess?.(); });
            return req;
          },
          count() {
            const req = {};
            queueMicrotask(() => { req.result = [...records.keys()].filter((key) => key.startsWith(`${store}:`)).length; req.onsuccess?.(); });
            return req;
          },
          put(value) { operations.push(() => records.set(`${store}:${value.id}`, value)); },
          add(value) { operations.push(() => records.set(`${store}:${value.id}`, value)); },
          delete(id) { operations.push(() => records.delete(`${store}:${id}`)); },
          index(field) {
            return { getAll(value) {
              const req = {};
              queueMicrotask(() => { req.result = [...records.entries()].filter(([key, row]) => key.startsWith(`${store}:`) && row[field] === value).map(([, row]) => row); req.onsuccess?.(); });
              return req;
            } };
          },
        };
      },
      abort() { aborted = true; queueMicrotask(() => tx.onabort?.()); },
    };
    setTimeout(() => {
      if (aborted) return;
      const bodyWrite = mode === 'readwrite' && (names.includes('pages') || names.includes('blocks'));
      if (bodyWrite) {
        onWrite?.();
        onWrite = undefined;
      }
      if ((bodyWrite && (abortWrite || nextWriteError)) || (mode === 'readwrite' && failHistoryWrite && names.includes('pageRevisions') && !names.includes('pages'))) {
        const error = nextWriteError ?? (abortWrite ? new Error('disk full') : new Error('history write failed'));
        abortWrite = false;
        nextWriteError = undefined;
        failHistoryWrite = false;
        tx.error = error;
        tx.onabort?.();
      } else {
        operations.forEach((operation) => operation());
        tx.oncomplete?.();
      }
    }, 0);
    return tx;
  },
};
globalThis.indexedDB = {
  open() {
    const req = {};
    queueMicrotask(() => {
      if (failOpen) {
        failOpen = false;
        req.error = new Error('open failed');
        req.onerror();
      } else {
        req.result = database;
        req.onsuccess();
      }
    });
    return req;
  },
};
const db = await import('../src/db.ts');

test('failed open retains changes and allows retry', async () => {
  failOpen = true;
  db.persistPut('pages', { id: 'open', text: 'value' });
  await assert.rejects(db.flush(), /open failed/);
  assert.equal(db.getSaveStatus(), 'error');
  await db.flush();
  assert.equal(db.getSaveStatus(), 'saved');
  assert.equal(records.get('pages:open').text, 'value');
});

test('quota fallback commits body and retains newer queued operations', async () => {
  abortWrite = true;
  db.persistPut('pages', { id: 'a', text: 'old' });
  db.persistPut('pages', { id: 'b', text: 'keep' });
  db.persistDelete('pages', 'c');
  onWrite = () => {
    db.persistDelete('pages', 'a');
    db.persistPut('pages', { id: 'c', text: 'new' });
  };
  await db.flush();
  assert.equal(records.has('pages:a'), false);
  assert.equal(records.get('pages:b').text, 'keep');
  assert.equal(records.get('pages:c').text, 'new');
  assert.equal(db.getSaveStatus(), 'saved');
  assert.equal(db.hasHistoryGap(), true);
});

test('non-quota abort retains batch and newer changes for retry', async () => {
  nextWriteError = new Error('write interrupted');
  db.persistPut('pages', { id: 'retry-old', text: 'old' });
  db.persistPut('pages', { id: 'retry-kept', text: 'keep' });
  onWrite = () => db.persistPut('pages', { id: 'retry-old', text: 'new' });
  await assert.rejects(db.flush(), /write interrupted/);
  assert.equal(db.getSaveStatus(), 'error');
  assert.equal(records.has('pages:retry-kept'), false);
  await db.flush();
  assert.equal(records.get('pages:retry-old').text, 'new');
  assert.equal(records.get('pages:retry-kept').text, 'keep');
  assert.equal(db.getSaveStatus(), 'saved');
});

test('changes queued during a successful write are committed before flush resolves', async () => {
  db.persistPut('pages', { id: 'during', text: 'first' });
  onWrite = () => {
    db.persistPut('pages', { id: 'during', text: 'latest' });
    db.persistPut('pages', { id: 'extra', text: 'added' });
    assert.equal(db.getSaveStatus(), 'saving');
  };
  await db.flush();
  assert.equal(records.get('pages:during').text, 'latest');
  assert.equal(records.get('pages:extra').text, 'added');
  assert.equal(db.getSaveStatus(), 'saved');
});

test('quota fallback preserves page restoration and newer edits', async () => {
  const old = { id: 'old', pageId: 'p', text: 'old' };
  const removed = { id: 'removed', pageId: 'p', text: 'removed' };
  records.set('blocks:old', old);
  records.set('blocks:removed', removed);
  abortWrite = true;
  db.replacePageBlocks([old, removed], [{ ...old, text: 'restored' }, { id: 'new', pageId: 'p' }]);
  assert.equal(db.getSaveStatus(), 'saving');
  onWrite = () => db.persistPut('blocks', { ...old, text: 'later edit' });
  await db.flush();
  assert.equal(records.get('blocks:old').text, 'later edit');
  assert.equal(records.has('blocks:removed'), false);
  assert.equal(records.has('blocks:new'), true);
  assert.equal(db.getSaveStatus(), 'saved');
});

test('committed page changes capture history without advancing generation twice', async () => {
  const page = { id: 'history-page', title: 'before', updatedAt: 1 };
  records.set('pages:history-page', page);
  records.set('blocks:history-block', { id: 'history-block', pageId: page.id, html: 'old' });
  const generation = db.getGeneration();
  db.persistPut('pages', { ...page, title: 'after' });
  await db.flush();
  await db.retryPageHistory();
  const captured = [...records.entries()].find(([key, value]) => key.startsWith('pageRevisions:') && value.pageId === page.id)?.[1];
  assert.equal(captured?.snapshot.page.title, 'before');
  assert.equal(captured?.snapshot.blocks[0].html, 'old');
  assert.equal(db.getGeneration(), generation + 1);
});

test('failed history drain leaves durable outbox and retries without another body write', async () => {
  const page = { id: 'history-retry', title: 'before', updatedAt: 1 };
  records.set(`pages:${page.id}`, page);
  failHistoryWrite = true;
  const generation = db.getGeneration();
  db.persistPut('pages', { ...page, title: 'after' });
  await db.flush();
  await assert.rejects(db.retryPageHistory(), /outbox/);
  assert.equal(records.get(`pages:${page.id}`).title, 'after');
  assert.ok([...records.entries()].some(([key, value]) => key.startsWith('pageHistoryOutbox:') && value.pageId === page.id));
  assert.equal(db.hasPendingHistory(), true);
  await db.retryPageHistory();
  assert.equal(db.hasPendingHistory(), false);
  assert.equal([...records.entries()].filter(([key, value]) => key.startsWith('pageRevisions:') && value.pageId === page.id).length, 1);
  assert.equal(db.getGeneration(), generation + 1);
});
