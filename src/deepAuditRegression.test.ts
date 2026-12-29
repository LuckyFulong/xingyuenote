import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareBackup } from './backup.ts';
import { sha256Hex, sha256HexSync } from './cryptoHash.ts';
import { DEFAULT_ONEDRIVE_CLIENT_ID, DEFAULT_ONEDRIVE_FOLDER, loadOneDriveConfig } from './cloudProviders.ts';
import { defaultOAuthRedirectUri, parseOAuthCallbackInput } from './oauthPkce.ts';
import { buildZipBlob } from './zip.ts';
import { collectTemplateAssetIds, extractTemplateFromPage } from './pageTemplates.ts';
import { generateSalt, hashPassword, verifyPassword } from './security.ts';
import { runIncrementalSync, type RemoteTransport, type SyncManifest } from './syncEngine.ts';
import { safeId } from './utils.ts';
import type { Snapshot } from './db.ts';
import type { Asset, Block, Notebook, Page, Section } from './types.ts';

class MinimalParser {
  parseFromString(html: string) {
    const elements = html.includes('<script')
      ? [{ tagName: 'SCRIPT', namespaceURI: 'http://www.w3.org/1999/xhtml', attributes: [] }]
      : [];
    return {
      head: { children: [] },
      body: {
        querySelectorAll: () => elements,
        innerHTML: html,
      },
    };
  }
}

function makeMemoryTransport() {
  const files = new Map<string, { text: string; etag: string }>();
  let seq = 0;
  const transport: RemoteTransport = {
    id: 'deep-mem',
    supportsCas: true,
    async getText(path) { return files.get(path)?.text ?? null; },
    async putText(path, text) { files.set(path, { text, etag: `"e-${++seq}"` }); },
    async getTextWithMeta(path) {
      const f = files.get(path);
      return f ? { text: f.text, etag: f.etag } : { text: null, etag: null };
    },
    async putTextIfMatch(path, text, expected) {
      const cur = files.get(path);
      if (expected === null && cur) throw new Error('exists');
      if (typeof expected === 'string' && (!cur || cur.etag !== expected)) throw new Error('mismatch');
      const etag = `"e-${++seq}"`;
      files.set(path, { text, etag });
      return etag;
    },
  };
  return { transport, files };
}

test('DEEP-01: Pure-JS SHA-256 matches FIPS 180-4 vectors and safeId works without crypto.randomUUID', async () => {
  assert.equal(
    sha256HexSync(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    sha256HexSync('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(await sha256Hex('中文UTF8测试'), sha256HexSync('中文UTF8测试'));

  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: undefined,
    });
    const id = safeId('inline');
    assert.ok(id.startsWith('inline-'));
    assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.throws(() => generateSalt(), /HTTPS|localhost|Web Crypto/i);
    await assert.rejects(() => hashPassword('secret', 'salt'), /HTTPS|localhost|Web Crypto/i);
    await assert.rejects(() => verifyPassword('secret', 'salt', 'pbkdf2:deadbeef'), /HTTPS|localhost|Web Crypto/i);
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }
});

test('DEEP-02, DEEP-03 & DEEP-10: Rich template extraction, asset collection, and PDF HTML-spoofing rejection', async () => {
  const prevParser = (globalThis as { DOMParser?: unknown }).DOMParser;
  (globalThis as { DOMParser?: unknown }).DOMParser = MinimalParser;
  try {
    const page: Page = {
      id: 'pg1',
      sectionId: 'sec1',
      title: 'ComplexPage',
      order: 1,
      createdAt: 100,
      updatedAt: 200,
      overlayStrokes: [{ tool: 'pen', color: '#000', width: 2, points: [[1, 2], [10, 20]] }],
    };
    const blocks: Block[] = [
      {
        id: 'b1', pageId: 'pg1', type: 'text', x: 10, y: 10, width: 300, z: 1, updatedAt: 1, bg: null, table: null,
        html: '<p>Hi</p><img data-asset-id="ast_inline_1" src="blob:temp">',
      },
      {
        id: 'b2', pageId: 'pg1', type: 'table', x: 10, y: 100, width: 400, z: 2, updatedAt: 1, bg: null, html: '',
        table: { rows: [['H1', 'H2'], ['CellVal', '<img data-asset-id="ast_tbl_2">']], colWidths: [200, 200], header: true },
      },
      {
        id: 'b3', pageId: 'pg1', type: 'image', x: 10, y: 220, width: 200, z: 3, updatedAt: 1, bg: null, html: '', table: null,
        image: { assetId: 'ast_img_3', naturalWidth: 100, naturalHeight: 100, width: 100, caption: 'cap' },
      },
    ];
    const tpl = extractTemplateFromPage(page, blocks);
    assert.equal(tpl.blocks?.length, 3);
    assert.equal(tpl.blocks?.[1].table?.rows[1][0], 'CellVal');
    assert.equal(tpl.overlayStrokes?.length, 1);

    const ids = collectTemplateAssetIds([{ ...tpl, id: 'tpl1', custom: true }]);
    assert.deepEqual(ids.sort(), ['ast_img_3', 'ast_inline_1', 'ast_tbl_2']);

    // DEEP-03: Reject PDF attachment backed by text/html payload
    const evilHtmlB64 = Buffer.from('<script>alert(1)</script>').toString('base64');
    await assert.rejects(
      () => prepareBackup(JSON.stringify({
        app: 'mynote',
        version: 2,
        notebooks: [{ id: 'n1', name: 'N', color: '#000', order: 0, createdAt: 1 }],
        sections: [{ id: 's1', notebookId: 'n1', name: 'S', color: '#000', order: 0 }],
        pages: [{ id: 'p1', sectionId: 's1', title: 'P', order: 0, createdAt: 1, updatedAt: 1 }],
        blocks: [{
          id: 'att1', pageId: 'p1', type: 'attachment', x: 0, y: 0, width: 300, z: 1, updatedAt: 1, bg: null, html: '', table: null,
          attachment: { assetId: 'ast_xss', name: 'invoice.pdf', size: 25, mime: 'text/html' },
        }],
        assets: { ast_xss: `data:text/html;base64,${evilHtmlB64}` },
      })),
      /PDF 附件格式与内容不匹配/,
    );
  } finally {
    (globalThis as { DOMParser?: unknown }).DOMParser = prevParser;
  }
});

test('DEEP-09, DEEP-10 & DEEP-18: Entity conflicts surface cleanly, templates sync, and cached sha256 avoids blob reads', async () => {
  const { transport, files } = makeMemoryTransport();
  const nb: Notebook = { id: 'nb1', name: 'Main', color: '#0078d4', order: 0, createdAt: 100 };
  const sec: Section = { id: 'sec1', notebookId: 'nb1', name: 'SecInitial', color: '#0078d4', order: 0 };
  const pg: Page = { id: 'p1', sectionId: 'sec1', title: 'P1', order: 0, createdAt: 100, updatedAt: 200 };
  const snap: Snapshot = { notebooks: [nb], sections: [sec], pages: [pg], blocks: [] };

  // DEEP-18: Asset with cached sha256 should not call blob.arrayBuffer()
  let arrayBufferCalled = false;
  const fakeBlob = new Blob([new Uint8Array([1, 2, 3])]);
  Object.defineProperty(fakeBlob, 'arrayBuffer', {
    value: async () => { arrayBufferCalled = true; return new Uint8Array([1, 2, 3]).buffer; },
  });
  const cachedAsset: Asset = {
    id: 'ast1',
    blob: fakeBlob,
    mime: 'image/png',
    name: 'cached.png',
    naturalWidth: 10,
    naturalHeight: 10,
    createdAt: 1,
    sha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81',
  };

  const first = await runIncrementalSync({
    transport,
    localSnapshot: snap,
    localAssets: [cachedAsset],
    localTemplates: [{ id: 'tpl1', label: 'MyTpl', title: 'T', html: '<p>Tpl</p>', custom: true }],
    baseManifest: null,
    deviceId: 'devA',
    applyMerged: async () => {},
  });
  assert.equal(first.status, 'pushed');
  assert.equal(arrayBufferCalled, false, 'Cached asset sha256 should skip blob read');

  const baseManifest: SyncManifest = JSON.parse(files.get('manifest.json')!.text);
  assert.equal(baseManifest.customTemplates?.length, 1);

  // Device B renames section to SecB
  const snapB = structuredClone(snap);
  snapB.sections[0].name = 'SecB';
  await runIncrementalSync({
    transport,
    localSnapshot: snapB,
    localAssets: [],
    localTemplates: baseManifest.customTemplates,
    baseManifest,
    deviceId: 'devB',
    applyMerged: async () => {},
  });

  // Device A concurrently renames same section to SecA -> must surface entityConflict!
  const snapA = structuredClone(snap);
  snapA.sections[0].name = 'SecA';
  const conflictRes = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: [],
    localTemplates: baseManifest.customTemplates,
    baseManifest,
    deviceId: 'devA',
    applyMerged: async () => {},
  });
  assert.equal(conflictRes.status, 'conflict');
  assert.equal(conflictRes.entityConflicts?.length, 1);
  assert.equal(conflictRes.entityConflicts?.[0].entityId, 'sec1');

  // Resolve with remote ('SecB')
  let appliedSnap: Snapshot | undefined;
  const resolved = await runIncrementalSync({
    transport,
    localSnapshot: snapA,
    localAssets: [],
    localTemplates: baseManifest.customTemplates,
    baseManifest,
    deviceId: 'devA',
    entityResolutions: { sec1: 'remote' },
    applyMerged: async (s) => { appliedSnap = s; },
  });
  assert.notEqual(resolved.status, 'conflict');
  assert.equal(appliedSnap?.sections[0].name, 'SecB');
});

test('DEEP-14: ZIP archive builder produces valid PKZIP headers and entries', async () => {
  const blob = buildZipBlob([
    { name: 'note.md', data: new TextEncoder().encode('# Hello\n![img](assets/pic.png)') },
    { name: 'assets/pic.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
  ]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(bytes[0], 0x50); // P
  assert.equal(bytes[1], 0x4b); // K
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes('note.md'));
  assert.ok(text.includes('assets/pic.png'));
});

test('XingYueNote OneDrive default Client ID, vault folder, and custom scheme OAuth callback parsing', () => {
  const cfg = loadOneDriveConfig();
  assert.equal(cfg.clientId, DEFAULT_ONEDRIVE_CLIENT_ID);
  assert.equal(cfg.clientId, '');
  assert.equal(cfg.remoteFolder, DEFAULT_ONEDRIVE_FOLDER);
  assert.equal(cfg.remoteFolder, 'vault');
  assert.equal(defaultOAuthRedirectUri(), 'http://localhost/');

  const parsed = parseOAuthCallbackInput('xingyuenote://oauth/callback?code=auth-code-123&state=pkce-xyz');
  assert.equal(parsed.code, 'auth-code-123');
  assert.equal(parsed.state, 'pkce-xyz');
  assert.equal(parsed.error, undefined);
});
