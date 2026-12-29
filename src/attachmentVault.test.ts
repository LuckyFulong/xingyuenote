import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractExtFromName,
  extractSearchableAttachmentText,
} from './attachmentVault.ts';
import { runIncrementalSync, type RemoteTransport, type SyncManifest } from './syncEngine.ts';
import type { Snapshot } from './db.ts';
import type { Asset, Block, Page } from './types.ts';

test('extractExtFromName resolves filename extensions, MIME fallbacks, and safe fallback', () => {
  assert.equal(extractExtFromName('report.PDF', 'application/pdf'), 'pdf');
  assert.equal(extractExtFromName('archive.tar.gz'), 'gz');
  assert.equal(extractExtFromName('untitled', 'application/pdf'), 'pdf');
  assert.equal(extractExtFromName('data', 'text/csv'), 'csv');
  assert.equal(extractExtFromName('weird.e$x!t', 'application/octet-stream'), 'ext');
  assert.equal(extractExtFromName('weird.$$$!', 'application/octet-stream'), 'bin');
  assert.equal(extractExtFromName('noext'), 'bin');
});

test('extractSearchableAttachmentText extracts text from text/code files and skips binaries', async () => {
  const txtBlob = new Blob(['Hello\u0000   world\n\t第二行测试'], { type: 'text/plain' });
  const extracted = await extractSearchableAttachmentText(txtBlob, 'notes.txt', 'text/plain');
  assert.equal(extracted, 'Hello world 第二行测试');

  const mdBlob = new Blob(['# Title\n\n- item 1\n- item 2'], { type: 'application/octet-stream' });
  const extractedMd = await extractSearchableAttachmentText(mdBlob, 'readme.md');
  assert.equal(extractedMd, '# Title - item 1 - item 2');

  const pdfBlob = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: 'application/pdf' });
  const extractedPdf = await extractSearchableAttachmentText(pdfBlob, 'doc.pdf', 'application/pdf');
  assert.equal(extractedPdf, undefined);
});

test('extractSearchableAttachmentText caps extracted text at 50000 characters', async () => {
  const longText = 'A'.repeat(60_000);
  const blob = new Blob([longText], { type: 'text/plain' });
  const extracted = await extractSearchableAttachmentText(blob, 'big.log', 'text/plain');
  assert.ok(extracted);
  assert.equal(extracted.length, 50_000);
});

test('runIncrementalSync uses putVaultFile for fs-stored attachments on initial upload', async () => {
  const files = new Map<string, string>();
  const binaryUploads: Array<{ relPath: string; sha256: string; ext: string; contentType?: string }> = [];

  const transport: RemoteTransport = {
    id: 'mem:vault-bin-test',
    async getText(relPath) {
      return files.get(relPath) ?? null;
    },
    async putText(relPath, text) {
      files.set(relPath, text);
    },
    async putVaultFile(relPath, sha256, ext, contentType) {
      binaryUploads.push({ relPath, sha256, ext, contentType });
      return true;
    },
  };

  const page: Page = {
    id: 'page-1',
    sectionId: 'sec-1',
    title: 'Attachments',
    order: 0,
    createdAt: 1000,
    updatedAt: 1000,
  };

  const fakeHash = 'a'.repeat(64);
  const block: Block = {
    id: 'blk-att-1',
    pageId: 'page-1',
    type: 'attachment',
    x: 40,
    y: 40,
    width: 360,
    html: '',
    table: null,
    image: null,
    attachment: {
      assetId: 'asset-fs-1',
      name: 'manual.pdf',
      mime: 'application/pdf',
      size: 2048,
    },
    z: 1,
    bg: null,
    updatedAt: 1000,
  };

  const fsAsset: Asset = {
    id: 'asset-fs-1',
    blob: new Blob([], { type: 'application/pdf' }),
    mime: 'application/pdf',
    name: 'manual.pdf',
    naturalWidth: 0,
    naturalHeight: 0,
    createdAt: 1000,
    sha256: fakeHash,
    size: 2048,
    ext: 'pdf',
    storage: 'fs',
  };

  const snapshot: Snapshot = {
    notebooks: [{ id: 'nb-1', name: 'Main', color: '#0067c0', order: 0, createdAt: 1000 }],
    sections: [{ id: 'sec-1', notebookId: 'nb-1', name: 'General', color: '#0067c0', order: 0 }],
    pages: [page],
    blocks: [block],
  };

  const result = await runIncrementalSync({
    transport,
    deviceId: 'dev-1',
    localSnapshot: snapshot,
    localAssets: [fsAsset],
    baseManifest: null,
    applyMerged: async () => {},
  });

  assert.equal(result.status, 'pushed');
  assert.equal(binaryUploads.length, 1);
  assert.equal(binaryUploads[0].relPath, `assets/${fakeHash}.bin`);
  assert.equal(binaryUploads[0].sha256, fakeHash);
  assert.equal(binaryUploads[0].ext, 'pdf');
  assert.equal(files.has(`assets/${fakeHash}.json`), false);

  const manifestRaw = files.get('manifest.json');
  assert.ok(manifestRaw);
  const manifest = JSON.parse(manifestRaw) as SyncManifest;
  assert.equal(manifest.assets['asset-fs-1']?.binaryFormat, 'bin');
  assert.equal(manifest.assets['asset-fs-1']?.ext, 'pdf');
});
