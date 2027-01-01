import assert from 'node:assert/strict';
import test from 'node:test';
import { computePageContentHash, runIncrementalSync, type RemoteTransport, type SyncManifest } from './syncEngine.ts';
import type { Snapshot } from './db.ts';
import type { Asset, Block, Page } from './types.ts';

function createMemoryTransport(): RemoteTransport & { files: Map<string, string>; puts: string[] } {
  const files = new Map<string, string>();
  const puts: string[] = [];
  return {
    id: 'mem:test',
    files,
    puts,
    async getText(relPath) {
      return files.get(relPath) ?? null;
    },
    async putText(relPath, text) {
      files.set(relPath, text);
      puts.push(relPath);
    },
  };
}

function makePage(id: string, title: string, updatedAt = 1000): Page {
  return {
    id,
    sectionId: 'sec-1',
    title,
    order: 0,
    createdAt: 1000,
    updatedAt,
  };
}

function makeTextBlock(id: string, pageId: string, html: string): Block {
  return {
    id,
    pageId,
    type: 'text',
    x: 40,
    y: 40,
    width: 480,
    html,
    table: null,
    image: null,
    z: 1,
    bg: null,
    updatedAt: 1000,
  };
}

function baseSnapshot(pages: Page[], blocks: Block[]): Snapshot {
  return {
    notebooks: [{ id: 'nb-1', name: 'Main', color: '#0067c0', order: 0, createdAt: 1000 }],
    sections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'General', color: '#0067c0', order: 0 }],
    pages,
    blocks,
  };
}

test('incremental sync uploads shards once, skips unchanged assets, and merges cross-device page edits without conflict', async () => {
  const transport = createMemoryTransport();
  const imgBlob = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])], { type: 'image/png' });
  const assetA: Asset = { id: 'ast-a', blob: imgBlob, mime: 'image/png', name: 'pic.png', naturalWidth: 10, naturalHeight: 10, createdAt: 1000 };

  let snapA = baseSnapshot(
    [makePage('p1', 'Page 1'), makePage('p2', 'Page 2')],
    [
      makeTextBlock('b1', 'p1', '<p>Hello A</p>'),
      { id: 'b2', pageId: 'p2', type: 'image', x: 40, y: 40, width: 200, html: '', table: null, image: { assetId: 'ast-a', naturalWidth: 10, naturalHeight: 10, width: 200, caption: '' }, z: 1, bg: null, updatedAt: 1000 },
    ],
  );
  let assetsA: Asset[] = [assetA];

  // 1. Device A initial push
  const first = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: assetsA,
    baseManifest: null,
    deviceId: 'dev-a',
    applyMerged: async (s, added) => { snapA = s; assetsA = [...assetsA, ...added]; },
  });
  assert.equal(first.status, 'pushed');
  assert.equal(first.stats.pushedPages, 2);
  assert.equal(first.stats.uploadedAssets, 1);
  let baseA: SyncManifest = first.manifest;

  // 2. Device B pulls initial state
  let snapB = baseSnapshot([], []);
  let assetsB: Asset[] = [];
  const pullB = await runIncrementalSync({
    transport,
    localSnapshot: snapB,
    localAssets: assetsB,
    baseManifest: null,
    deviceId: 'dev-b',
    applyMerged: async (s, added) => { snapB = s; assetsB = [...assetsB, ...added]; },
  });
  assert.equal(pullB.status, 'pulled');
  assert.equal(pullB.stats.pulledPages, 2);
  assert.equal(pullB.stats.downloadedAssets, 1);
  let baseB: SyncManifest = pullB.manifest;

  // 3. Device A edits Page 1; Device B edits Page 2 (different pages!)
  snapA = {
    ...snapA,
    blocks: snapA.blocks.map((b) => (b.id === 'b1' ? { ...b, html: '<p>Edited by A</p>' } : b)),
  };
  snapB = {
    ...snapB,
    pages: snapB.pages.map((p) => (p.id === 'p2' ? { ...p, title: 'Page 2 Edited by B' } : p)),
  };

  transport.puts.length = 0;
  const pushA = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: assetsA,
    baseManifest: baseA,
    deviceId: 'dev-a',
    applyMerged: async (s, added) => { snapA = s; assetsA = [...assetsA, ...added]; },
  });
  assert.equal(pushA.status, 'pushed');
  assert.equal(pushA.stats.pushedPages, 1);
  assert.equal(pushA.stats.uploadedAssets, 0);
  baseA = pushA.manifest;
  // Should NOT re-upload p2 or asset; uses immutable shard path for p1
  assert.equal(transport.puts.length, 2);
  assert.ok(transport.puts.includes('manifest.json'));
  assert.ok(transport.puts.some((p) => p.startsWith('pages/p1.') && p.endsWith('.json')));

  // Now Device B syncs: should automatically merge Page 1 from A AND push Page 2 from B with ZERO conflicts!
  const syncB = await runIncrementalSync({
    transport,
    localSnapshot: snapB,
    localAssets: assetsB,
    baseManifest: baseB,
    deviceId: 'dev-b',
    applyMerged: async (s, added) => { snapB = s; assetsB = [...assetsB, ...added]; },
  });
  assert.equal(syncB.status, 'synced');
  assert.equal(syncB.stats.pulledPages, 1);
  assert.equal(syncB.stats.pushedPages, 1);
  assert.equal(snapB.blocks.find((b) => b.id === 'b1')?.html, '<p>Edited by A</p>');
  assert.equal(snapB.pages.find((p) => p.id === 'p2')?.title, 'Page 2 Edited by B');
});

test('incremental sync detects per-page conflict and creates non-destructive copy when resolved with both', async () => {
  const transport = createMemoryTransport();
  let snapA = baseSnapshot([makePage('p1', 'Shared')], [makeTextBlock('b1', 'p1', '<p>Init</p>')]);
  const r1 = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: [],
    baseManifest: null,
    deviceId: 'dev-a',
    applyMerged: async (s) => { snapA = s; },
  });
  assert.equal(r1.status, 'pushed');
  const base = r1.manifest;

  // Device B edits p1 locally (while having the same base) and pushes first
  let snapB = baseSnapshot([makePage('p1', 'Shared')], [makeTextBlock('b1', 'p1', '<p>Remote Edit</p>')]);
  const pushB = await runIncrementalSync({
    transport,
    localSnapshot: snapB,
    localAssets: [],
    baseManifest: base,
    deviceId: 'dev-b',
    applyMerged: async (s) => { snapB = s; },
  });
  assert.equal(pushB.status, 'pushed');

  // Device A edits p1 differently from base -> conflict!
  snapA = baseSnapshot([makePage('p1', 'Shared')], [makeTextBlock('b1', 'p1', '<p>Local Edit</p>')]);
  const conflictRes = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: [],
    baseManifest: base,
    deviceId: 'dev-a',
    applyMerged: async (s) => { snapA = s; },
  });
  assert.equal(conflictRes.status, 'conflict');
  assert.equal(conflictRes.conflicts.length, 1);
  assert.equal(conflictRes.conflicts[0].pageId, 'p1');

  // Resolve with 'both' -> keeps local p1 AND creates '(云端冲突副本)' page
  const resolved = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: [],
    baseManifest: base,
    deviceId: 'dev-a',
    applyMerged: async (s) => { snapA = s; },
    resolutions: { p1: 'both' },
  });
  assert.equal(resolved.status, 'synced');
  assert.equal(snapA.pages.length, 2);
  assert.ok(snapA.pages.some((p) => p.title.includes('(云端冲突副本)')));
  assert.ok(snapA.blocks.some((b) => b.html === '<p>Local Edit</p>'));
  assert.ok(snapA.blocks.some((b) => b.html === '<p>Remote Edit</p>'));
});

test('cleanupRemoteOrphanAssets deletes only unreferenced assets older than grace period', async () => {
  const { cleanupRemoteOrphanAssets } = await import('./syncEngine.ts');
  const activeHash = 'a'.repeat(64);
  const oldOrphanHash = 'b'.repeat(64);
  const recentOrphanHash = 'c'.repeat(64);
  const now = Date.UTC(2026, 11, 22, 12, 0, 0);
  const DAY = 24 * 60 * 60 * 1000;
  const deletedPaths: string[] = [];

  const manifest = {
    version: 2,
    app: 'mynote',
    updatedAt: now,
    deviceId: 'dev-a',
    notebooks: [],
    sections: [],
    pages: {
      p1: { meta: makePage('p1', 'Active'), contentHash: 'h1', updatedAt: now, shardPath: 'pages/p1.json' },
    },
    assets: {
      ast1: { hash: activeHash, mime: 'image/png', name: 'a.png', naturalWidth: 10, naturalHeight: 10 },
    },
  };
  const shard = {
    version: 2,
    page: makePage('p1', 'Active'),
    blocks: [],
    assets: {
      ast1: { hash: activeHash, mime: 'image/png', name: 'a.png', naturalWidth: 10, naturalHeight: 10 },
    },
  };

  const transport = {
    id: 'mock:cleanup',
    async getText(relPath: string) {
      if (relPath === 'manifest.json') return JSON.stringify(manifest);
      if (relPath === 'pages/p1.json') return JSON.stringify(shard);
      return null;
    },
    async putText() {},
    async listFiles(dir: string) {
      if (dir !== 'assets') return [];
      return [
        { name: `${activeHash}.bin`, relPath: `assets/${activeHash}.bin`, lastModifiedMs: now - 30 * DAY, size: 1000 },
        { name: `${oldOrphanHash}.bin`, relPath: `assets/${oldOrphanHash}.bin`, lastModifiedMs: now - 10 * DAY, size: 2048 },
        { name: `${recentOrphanHash}.json`, relPath: `assets/${recentOrphanHash}.json`, lastModifiedMs: now - 2 * DAY, size: 512 },
      ];
    },
    async deleteFile(relPath: string) {
      deletedPaths.push(relPath);
      return true;
    },
  };

  const res = await cleanupRemoteOrphanAssets(transport, { now });
  assert.equal(res.scanned, 3);
  assert.equal(res.deleted, 1);
  assert.equal(res.skippedRecent, 1);
  assert.equal(res.freedBytes, 2048);
  assert.deepEqual(deletedPaths, [`assets/${oldOrphanHash}.bin`]);
});

test('encrypted block ciphertext edits change page contentHash and trigger incremental sync push', async () => {
  const page = makePage('p-enc', 'Encrypted Note', 1000);
  const encBlockV1: Block = {
    ...makeTextBlock('b-enc', 'p-enc', ''),
    encrypted: {
      v: 1,
      alg: 'AES-256-GCM',
      lockTargetId: 'sec-1',
      iv: 'AAAAAAAAAAAAAAAA',
      ct: 'ciphertext-v1',
    },
  };
  const encBlockV2: Block = {
    ...encBlockV1,
    encrypted: {
      ...encBlockV1.encrypted!,
      iv: 'BBBBBBBBBBBBBBBB',
      ct: 'ciphertext-v2-edited',
    },
  };

  const hash1 = await computePageContentHash(page, [encBlockV1]);
  const hash2 = await computePageContentHash(page, [encBlockV2]);
  assert.notEqual(hash1, hash2, 'encrypted ciphertext edits must produce a different contentHash');

  const transport = createMemoryTransport();
  let snapA = baseSnapshot([page], [encBlockV1]);
  const first = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: [],
    baseManifest: null,
    deviceId: 'dev-a',
    applyMerged: async (s) => { snapA = s; },
  });
  assert.equal(first.status, 'pushed');

  snapA = baseSnapshot([page], [encBlockV2]);
  const second = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: [],
    baseManifest: first.manifest,
    deviceId: 'dev-a',
    applyMerged: async (s) => { snapA = s; },
  });
  assert.equal(second.status, 'pushed');
  assert.equal(second.stats.pushedPages, 1);
});

test('runIncrementalSync checkpoints large pulls in waves and resumes without re-downloading saved pages', async () => {
  const remotePages = Array.from({ length: 60 }, (_, i) => makePage(`pg-${String(i).padStart(2, '0')}`, `Page ${i}`, 2000 + i));
  const remoteBlocks = remotePages.map((p, i) => makeTextBlock(`blk-${i}`, p.id, `<p>Body ${i}</p>`));
  const transport = createMemoryTransport();

  // Seed 60 pages on the remote host.
  const seedSnap = baseSnapshot(remotePages, remoteBlocks);
  const seeded = await runIncrementalSync({
    transport,
    localSnapshot: seedSnap,
    localAssets: [],
    baseManifest: null,
    deviceId: 'dev-host',
    applyMerged: async () => {},
  });
  assert.equal(seeded.status, 'pushed');

  // Client pulls in waves of 25 (newest first by updatedAt); page 05 sits in wave 3 and fails on attempt #1.
  let failOnce = true;
  const fetchedPaths: string[] = [];
  const flakyTransport: RemoteTransport = {
    id: 'mem:flaky',
    preferredConcurrency: 3,
    async getText(relPath) {
      if (relPath.startsWith('pages/')) fetchedPaths.push(relPath);
      if (failOnce && relPath.includes('pg-05.')) {
        failOnce = false;
        throw new Error('simulated transient disconnect at page 05');
      }
      return transport.getText(relPath);
    },
    async putText(relPath, text) {
      return transport.putText(relPath, text);
    },
  };

  let clientSnap = baseSnapshot([], []);
  let clientManifest: SyncManifest | null = null;
  let checkpoints = 0;

  await assert.rejects(
    () => runIncrementalSync({
      transport: flakyTransport,
      localSnapshot: clientSnap,
      localAssets: [],
      baseManifest: clientManifest,
      deviceId: 'dev-phone',
      checkpointBatchSize: 25,
      onPullCheckpoint: async (snap, _assets, cpManifest) => {
        checkpoints += 1;
        clientSnap = snap;
        clientManifest = cpManifest;
        return true;
      },
      applyMerged: async (snap) => {
        clientSnap = snap;
      },
    }),
    /simulated transient disconnect/,
  );

  assert.equal(checkpoints, 2, 'first 50 pages must be checkpointed in two waves of 25');
  assert.equal(clientSnap.pages.length, 50);
  assert.equal(Object.keys(clientManifest!.pages).length, 50);

  // Resume with checkpointed state -> only remaining 10 pages are fetched.
  fetchedPaths.length = 0;
  const resumed = await runIncrementalSync({
    transport: flakyTransport,
    localSnapshot: clientSnap,
    localAssets: [],
    baseManifest: clientManifest,
    deviceId: 'dev-phone',
    checkpointBatchSize: 25,
    onPullCheckpoint: async (snap, _assets, cpManifest) => {
      clientSnap = snap;
      clientManifest = cpManifest;
      return true;
    },
    applyMerged: async (snap) => {
      clientSnap = snap;
    },
  });

  assert.equal(resumed.status, 'pulled');
  assert.equal(resumed.stats.pulledPages, 10, 'resumed sync must only pull the remaining 10 pages');
  assert.equal(fetchedPaths.length, 10, 'already-checkpointed pages must not be re-downloaded');
  assert.equal(clientSnap.pages.length, 60);
});

test('runIncrementalSync enforces global asset transfer concurrency cap across concurrent pages', async () => {
  const mkBlob = (label: string) => new Blob([`asset-payload-${label}`], { type: 'text/plain' });
  const assets: Asset[] = Array.from({ length: 12 }, (_, i) => ({
    id: `ast-${i}`,
    blob: mkBlob(`item-${i}`),
    mime: 'text/plain',
    name: `file-${i}.txt`,
    naturalWidth: 0,
    naturalHeight: 0,
    createdAt: 1000,
  }));
  const pages = Array.from({ length: 4 }, (_, pi) => makePage(`p-${pi}`, `P${pi}`, 2000));
  const blocks = pages.map((p, pi) => {
    const imgs = [0, 1, 2].map((k) => `<img data-asset-id="ast-${pi * 3 + k}" />`).join('');
    return makeTextBlock(`b-${pi}`, p.id, `<p>${imgs}</p>`);
  });

  const mem = createMemoryTransport();
  await runIncrementalSync({
    transport: mem,
    localSnapshot: baseSnapshot(pages, blocks),
    localAssets: assets,
    baseManifest: null,
    deviceId: 'dev-a',
    applyMerged: async () => {},
  });

  let activeAssets = 0;
  let peakAssets = 0;
  const meteredTransport: RemoteTransport = {
    id: 'mem:metered',
    preferredConcurrency: 3,
    async getText(relPath) {
      if (relPath.startsWith('assets/')) {
        activeAssets += 1;
        if (activeAssets > peakAssets) peakAssets = activeAssets;
        await new Promise((r) => setTimeout(r, 15));
        try {
          return await mem.getText(relPath);
        } finally {
          activeAssets -= 1;
        }
      }
      return mem.getText(relPath);
    },
    async putText(relPath, text) {
      return mem.putText(relPath, text);
    },
  };

  let pulled = baseSnapshot([], []);
  const res = await runIncrementalSync({
    transport: meteredTransport,
    localSnapshot: pulled,
    localAssets: [],
    baseManifest: null,
    deviceId: 'dev-b',
    applyMerged: async (snap) => { pulled = snap; },
  });

  assert.equal(res.status, 'pulled');
  assert.equal(res.stats.downloadedAssets, 12);
  assert.ok(peakAssets <= 3, `expected peak concurrent asset transfers <= 3, got ${peakAssets}`);
  assert.equal(pulled.pages.length, 4);
});
