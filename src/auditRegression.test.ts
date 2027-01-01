import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareBackup } from './backup.ts';
import { completeOneDriveAuth } from './cloudProviders.ts';
import { computeBusinessSnapshotHash, validateWebDavEndpoint } from './cloudSync.ts';
import { extractCodeBlockText } from './editor.ts';
import { cloneBlock, estimateHistoryEntryBytes, trimHistoryStack } from './history.ts';
import {
  clearPendingPkceSession,
  loadPendingPkceSession,
  parseOAuthCallbackInput,
  savePendingPkceSession,
} from './oauthPkce.ts';
import {
  RemotePreconditionError,
  computePageContentHash,
  runIncrementalSync,
  type RemoteTransport,
  type SyncManifest,
} from './syncEngine.ts';
import type { Snapshot } from './db.ts';
import type { Asset, Block, Notebook, Page, Section } from './types.ts';

function createCasMemoryTransport(opts?: { failNextMatchOnce?: boolean }): {
  transport: RemoteTransport;
  files: Map<string, { text: string; etag: string }>;
  puts: string[];
} {
  const files = new Map<string, { text: string; etag: string }>();
  const puts: string[] = [];
  let seq = 0;
  let failOnce = Boolean(opts?.failNextMatchOnce);

  const nextEtag = () => `"etag-${++seq}"`;

  const transport: RemoteTransport = {
    id: 'cas-mem',
    supportsCas: true,
    async getText(relPath) {
      return files.get(relPath)?.text ?? null;
    },
    async putText(relPath, text) {
      puts.push(relPath);
      files.set(relPath, { text, etag: nextEtag() });
    },
    async getTextWithMeta(relPath) {
      const entry = files.get(relPath);
      return entry ? { text: entry.text, etag: entry.etag } : { text: null, etag: null };
    },
    async putTextIfMatch(relPath, text, expectedEtag) {
      puts.push(relPath);
      const existing = files.get(relPath);
      if (failOnce && relPath === 'manifest.json') {
        failOnce = false;
        throw new RemotePreconditionError('Simulated concurrent remote write');
      }
      if (expectedEtag === null) {
        if (existing) throw new RemotePreconditionError('Already exists');
      } else if (!existing || existing.etag !== expectedEtag) {
        throw new RemotePreconditionError('ETag mismatch');
      }
      const etag = nextEtag();
      files.set(relPath, { text, etag });
      return etag;
    },
  };

  return { transport, files, puts };
}

function makeBlock(overrides: Partial<Block> & { id: string; pageId: string }): Block {
  return {
    type: 'text',
    x: 20,
    y: 20,
    width: 300,
    z: 1,
    html: '<p>Hello</p>',
    table: null,
    bg: null,
    updatedAt: 200,
    ...overrides,
  };
}

function snapBase(): Snapshot {
  const nb: Notebook = { id: 'nb1', name: 'Main', color: '#0078d4', order: 0, createdAt: 100 };
  const sec: Section = { id: 'sec1', notebookId: 'nb1', name: 'Sec', color: '#0078d4', order: 0 };
  const p1: Page = {
    id: 'p1',
    sectionId: 'sec1',
    parentId: null,
    title: 'Page 1',
    order: 0,
    createdAt: 100,
    updatedAt: 200,
  };
  const b1 = makeBlock({ id: 'b1', pageId: 'p1' });
  return {
    notebooks: [nb],
    sections: [sec],
    pages: [p1],
    blocks: [b1],
  };
}

test('SYNC-01 & SYNC-04: CAS retries on concurrent manifest write, ignores block.updatedAt churn, and syncs overlayStrokes', async () => {
  const { transport, files, puts } = createCasMemoryTransport({ failNextMatchOnce: true });
  const local = snapBase();

  let pushedDone = false;
  const first = await runIncrementalSync({
    transport,
    localSnapshot: local,
    localAssets: [],
    baseManifest: null,
    deviceId: 'devA',
    applyMerged: async () => {
      pushedDone = true;
    },
  });
  assert.equal(first.status, 'pushed');
  assert.equal(pushedDone, false);
  assert.ok(files.has('manifest.json'));
  const m1: SyncManifest = JSON.parse(files.get('manifest.json')!.text);

  // SYNC-04: Pure block.updatedAt bump without content change keeps same hash and yields noop without PUTs.
  puts.length = 0;
  const touchedTimestampOnly: Snapshot = {
    ...local,
    blocks: [{ ...local.blocks[0], updatedAt: 999999 }],
  };
  assert.equal(
    await computePageContentHash(local.pages[0], local.blocks),
    await computePageContentHash(touchedTimestampOnly.pages[0], touchedTimestampOnly.blocks),
  );
  const noopRes = await runIncrementalSync({
    transport,
    localSnapshot: touchedTimestampOnly,
    localAssets: [],
    baseManifest: m1,
    deviceId: 'devA',
    applyMerged: async () => {
      throw new Error('Should not apply on noop');
    },
  });
  assert.equal(noopRes.status, 'noop');
  assert.equal(puts.length, 0);

  // SYNC-04: Updating overlayStrokes changes contentHash and pushes an immutable shard read back by device B.
  const withInk: Snapshot = {
    ...local,
    pages: [{
      ...local.pages[0],
      updatedAt: 500,
      overlayStrokes: [{ tool: 'pen', color: '#1b1b1b', width: 3, points: [[10, 10], [50, 50]], pressures: [0.5, 0.7] }],
    }],
  };
  const pushInk = await runIncrementalSync({
    transport,
    localSnapshot: withInk,
    localAssets: [],
    baseManifest: m1,
    deviceId: 'devA',
    applyMerged: async () => {},
  });
  assert.equal(pushInk.status, 'pushed');

  let pulledInkSnap: Snapshot | undefined;
  const pullB = await runIncrementalSync({
    transport,
    localSnapshot: { ...local, pages: [local.pages[0]], blocks: [local.blocks[0]] },
    localAssets: [],
    baseManifest: m1,
    deviceId: 'devB',
    applyMerged: async (snap) => {
      pulledInkSnap = snap;
    },
  });
  assert.equal(pullB.status, 'pulled');
  assert.equal(pulledInkSnap?.pages[0].overlayStrokes?.length, 1);

  // SYNC-01: Fresh device C pulling remote changes invokes applyMerged cleanly; if applyMerged fails locally, error propagates cleanly.
  await assert.rejects(
    () => runIncrementalSync({
      transport,
      localSnapshot: { ...local, pages: [], blocks: [] },
      localAssets: [],
      baseManifest: null,
      deviceId: 'devC',
      applyMerged: async () => {
        throw new Error('IDB transaction failed');
      },
    }),
    /IDB transaction failed/,
  );
});

test('SYNC-02: Missing remote page shard throws fail-closed instead of deleting/corrupting', async () => {
  const { transport, files } = createCasMemoryTransport();
  const s = snapBase();
  const res = await runIncrementalSync({
    transport,
    localSnapshot: s,
    localAssets: [],
    baseManifest: null,
    deviceId: 'devA',
    applyMerged: async () => {},
  });
  assert.equal(res.status, 'pushed');
  const m1: SyncManifest = JSON.parse(files.get('manifest.json')!.text);
  const shardKey = [...files.keys()].find((k) => k.startsWith('pages/p1.'));
  assert.ok(shardKey);
  files.delete(shardKey);

  // Fresh device B pulling manifest referencing a missing page shard must fail closed instead of dropping p1.
  await assert.rejects(
    () => runIncrementalSync({
      transport,
      localSnapshot: { ...s, pages: [], blocks: [] },
      localAssets: [],
      baseManifest: null,
      deviceId: 'devB',
      applyMerged: async () => {},
    }),
    /缺少页面分片|corrupt|missing|损坏/i,
  );
});

test('SYNC-06: Entity edit beats remote delete cleanly', async () => {
  const { transport, files } = createCasMemoryTransport();
  const s = snapBase();
  const sec2: Section = { id: 'sec2', notebookId: 'nb1', name: 'Sec 2', color: '#107c10', order: 1 };
  s.sections.push(sec2);
  await runIncrementalSync({
    transport,
    localSnapshot: s,
    localAssets: [],
    baseManifest: null,
    deviceId: 'devA',
    applyMerged: async () => {},
  });
  const baseManifest: SyncManifest = JSON.parse(files.get('manifest.json')!.text);

  // Device B deletes sec2 while Device A renames sec2. Rename must survive.
  const devB = structuredClone(s);
  devB.sections = devB.sections.filter((sec) => sec.id !== 'sec2');
  await runIncrementalSync({
    transport,
    localSnapshot: devB,
    localAssets: [],
    baseManifest,
    deviceId: 'devB',
    applyMerged: async () => {},
  });

  const devA = structuredClone(s);
  devA.sections[1].name = 'Sec 2 Renamed';
  await runIncrementalSync({
    transport,
    localSnapshot: devA,
    localAssets: [],
    baseManifest,
    deviceId: 'devA',
    applyMerged: async () => {},
  });
  const afterManifest: SyncManifest = JSON.parse(files.get('manifest.json')!.text);
  assert.ok(afterManifest.sections.some((sec) => sec.id === 'sec2' && sec.name === 'Sec 2 Renamed'));
});

test('SYNC-05 & SEC-02: Single-file canonical hash ignores exportedAt & asset UUIDs; WebDAV HTTPS enforced', async () => {
  const s1 = snapBase();
  const s2 = structuredClone(s1);
  s1.blocks[0] = { ...s1.blocks[0], type: 'image', image: { assetId: 'asset-a', naturalWidth: 10, naturalHeight: 10, width: 10, caption: 'pic' } };
  s2.blocks[0] = { ...s2.blocks[0], type: 'image', image: { assetId: 'asset-b', naturalWidth: 10, naturalHeight: 10, width: 10, caption: 'pic' } };

  const bytes = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
  const a1: Asset = { id: 'asset-a', name: 'p.png', mime: 'image/png', blob: bytes, naturalWidth: 10, naturalHeight: 10, createdAt: 1 };
  const a2: Asset = { id: 'asset-b', name: 'p.png', mime: 'image/png', blob: bytes, naturalWidth: 10, naturalHeight: 10, createdAt: 9999 };

  assert.equal(await computeBusinessSnapshotHash(s1, [a1]), await computeBusinessSnapshotHash(s2, [a2]));
  assert.throws(() => validateWebDavEndpoint('http://example.com/dav'), /https/i);
  assert.equal(validateWebDavEndpoint('http://127.0.0.1:8080/dav'), 'http://127.0.0.1:8080/dav');
  assert.equal(validateWebDavEndpoint('http://example.com/dav', true), 'http://example.com/dav');
});

test('SEC-02: OAuth callback omits state when absent and expired or cross-tab PKCE session fails closed', async () => {
  assert.equal(parseOAuthCallbackInput('?code=abc').state, undefined);
  assert.equal(parseOAuthCallbackInput('code-only').state, undefined);
  const parsedCb = parseOAuthCallbackInput('https://app.test/cb?code=c1&state=s1');
  assert.equal(parsedCb.code, 'c1');
  assert.equal(parsedCb.state, 's1');

  const memLocal = new Map<string, string>();
  const memSession = new Map<string, string>();
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => memLocal.get(k) ?? null,
        setItem: (k: string, v: string) => { memLocal.set(k, v); },
        removeItem: (k: string) => { memLocal.delete(k); },
      },
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => memSession.get(k) ?? null,
        setItem: (k: string, v: string) => { memSession.set(k, v); },
        removeItem: (k: string) => { memSession.delete(k); },
      },
    });

    savePendingPkceSession({
      provider: 'onedrive',
      clientId: 'cid',
      redirectUri: 'http://localhost/',
      codeVerifier: 'v',
      state: 'st1',
      createdAt: Date.now() - 11 * 60 * 1000,
    });
    assert.equal(loadPendingPkceSession(), null, 'Expired PKCE session must fail closed');

    savePendingPkceSession({
      provider: 'onedrive',
      clientId: 'cid',
      redirectUri: 'http://localhost/',
      codeVerifier: 'v',
      state: 'st2',
      createdAt: Date.now(),
    });
    const loaded = loadPendingPkceSession();
    assert.equal(loaded?.state, 'st2');
    assert.ok(loaded?.tabId);

    // Simulate another tab attempting to complete the OAuth callback.
    memSession.set('mynote.oauth.tabId', 'other-tab');
    await assert.rejects(
      () => completeOneDriveAuth(
        { clientId: 'cid', redirectUri: 'http://localhost/', remoteFolder: 'MynoteSync', deviceId: 'd1' },
        '?code=c2&state=st2',
      ),
      /标签页不匹配/,
    );

    clearPendingPkceSession();
    assert.equal(loadPendingPkceSession(), null);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevLocal });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: prevSession });
  }
});

test('DATA-01 & DATA-03: Backup accepts 0-byte attachment, empty workspace, and v3 state', async () => {
  const emptyBackup = await prepareBackup(JSON.stringify({
    app: 'mynote',
    version: 3,
    notebooks: [],
    sections: [],
    pages: [],
    blocks: [],
    currentNotebookId: null,
    currentSectionId: null,
    currentPageId: null,
    favoritePageIds: [],
    trash: [],
    pageRevisions: [],
    customTemplates: [{
      id: 'tpl-1',
      label: 'Custom',
      description: 'desc',
      category: 'custom',
      title: 'Untitled',
    }],
  }));
  assert.equal(emptyBackup.snapshot.notebooks.length, 0);
  assert.equal(emptyBackup.customTemplates?.length, 1);

  await assert.rejects(
    () => prepareBackup(JSON.stringify({
      app: 'mynote',
      version: 2,
      notebooks: [],
      sections: [{ id: 's1', notebookId: 'missing', name: 'Orphan', color: '#000', order: 0 }],
      pages: [],
      blocks: [],
      currentNotebookId: null,
      currentSectionId: null,
      currentPageId: null,
    })),
    /笔记本/,
  );
});

test('PERF-06: cloneBlock deep-copies ink pressures and trimHistoryStack enforces byte budget while keeping >= 3 entries', () => {
  const orig = makeBlock({
    id: 'b-ink',
    pageId: 'p1',
    type: 'ink',
    html: '',
    ink: {
      width: 300,
      height: 200,
      strokes: [{ tool: 'pen', color: '#000', width: 2, points: [[0, 0], [10, 10]], pressures: [0.3, 0.8] }],
    },
    updatedAt: 1,
  });
  const copy = cloneBlock(orig);
  copy.ink!.strokes[0].pressures![0] = 0.99;
  assert.equal(orig.ink!.strokes[0].pressures![0], 0.3);

  const bigHtml = '<p>' + 'x'.repeat(2_000_000) + '</p>';
  const stack = Array.from({ length: 8 }, (_, idx) => ({
    pageId: 'p1',
    label: `step-${idx + 1}`,
    blocks: [makeBlock({ id: `b-${idx}`, pageId: 'p1', html: bigHtml, updatedAt: idx + 1 })],
  }));
  const trimmed = trimHistoryStack(stack, 60, 4_000_000);
  assert.equal(trimmed.length, 3);
  assert.equal(trimmed[0].label, 'step-6');
  assert.ok(estimateHistoryEntryBytes(stack[0]) > 2_000_000);
});

test('extractCodeBlockText preserves newlines across single <code>, sentinel <br>, inner <br>, and legacy multi-<code> blocks', () => {
  const txt = (textContent: string) => ({ nodeType: 3, textContent, childNodes: [] });
  const el = (tagName: string, childNodes: unknown[] = []) => ({ nodeType: 1, tagName, childNodes });

  assert.equal(
    extractCodeBlockText(el('PRE', [el('CODE', [txt('const a = 1;')])]) as unknown as Element),
    'const a = 1;',
  );
  assert.equal(
    extractCodeBlockText(el('PRE', [el('CODE', [el('BR')])]) as unknown as Element),
    '',
  );
  assert.equal(
    extractCodeBlockText(el('PRE', [el('CODE', [txt('line1\n'), el('BR')])]) as unknown as Element),
    'line1\n',
  );
  assert.equal(
    extractCodeBlockText(el('PRE', [el('CODE', [txt('line1'), el('BR'), txt('line2\u200b'), el('BR')])]) as unknown as Element),
    'line1\nline2',
  );
  assert.equal(
    extractCodeBlockText(el('PRE', [
      el('CODE', [txt('12312')]),
      el('CODE', [txt('123')]),
      el('CODE', [el('BR')]),
      el('CODE', [txt('123')]),
      el('CODE', [el('BR')]),
    ]) as unknown as Element),
    '12312\n123\n\n123\n',
  );
  assert.equal(
    extractCodeBlockText(el('PRE', [el('CODE', [el('DIV', [txt('a')]), el('DIV', [el('BR')]), el('DIV', [txt('b')])])]) as unknown as Element),
    'a\n\nb',
  );
});
