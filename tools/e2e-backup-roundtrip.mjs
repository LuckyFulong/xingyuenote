/** Verify backup round-trip and transaction safety against an isolated Chrome profile.
 * Usage: node tools/e2e-backup-roundtrip.mjs [url]
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const profile = await mkdtemp(join(tmpdir(), 'mynote-backup-'));
const port = Number(process.env.CDP_PORT || 19438);
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = spawn(chrome, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, process.argv[2] || 'http://127.0.0.1:5173/'], { stdio: 'ignore' });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;

try {
  let pages;
  for (let i = 0; i < 100; i++) {
    try { pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (pages.length) break; } catch {}
    await delay(100);
  }
  if (!pages?.length) throw new Error('Chrome did not start');
  ws = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const seq = ++id;
    pending.set(seq, { resolve, reject });
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(100); }
    throw new Error(`Timed out: ${expression}`);
  };
  const check = (name, condition, detail = '') => {
    console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    if (!condition) throw new Error(`FAIL ${name}${detail ? `: ${detail}` : ''}`);
  };
  await waitFor('!!window.__mynote?.store && !!document.querySelector(".app-shell")');

  const initial = await evaluate(`(async () => {
    const db = await import('/src/db.ts');
    const store = window.__mynote.store;
    await db.flush();
    const baseline = await db.loadAll();
    const state = store.getState();
    const now = Date.now();
    const notebook = { id: 'e2e-backup-notebook', name: 'E2E Backup Notebook', color: '#0078D4', order: 0, createdAt: now };
    const section = { id: 'e2e-backup-section', notebookId: notebook.id, name: 'Backup', color: '#0078D4', order: 0 };
    const page = { id: 'e2e-backup-page', sectionId: section.id, title: 'Round trip source', order: 0, createdAt: now, updatedAt: now };
    const other = { id: 'e2e-backup-target', sectionId: section.id, title: 'Internal target', order: 1, createdAt: now, updatedAt: now };
    const img = new Image();
    img.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=';
    await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
    const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const asset = { id: 'e2e-backup-image', blob, mime: 'image/png', name: 'pixel.png', naturalWidth: 1, naturalHeight: 1, createdAt: now };
    const snapshot = {
      notebooks: [notebook], sections: [section], pages: [page, other],
      blocks: [
        { id: 'e2e-backup-text', pageId: page.id, type: 'text', x: 10, y: 10, width: 420, html: '<p>Backup round trip <span class="inline-equation" data-latex="x^2"><math><msup><mi>x</mi><mn>2</mn></msup></math></span> <a class="internal-link" data-page-id="e2e-backup-target" href="#page/e2e-backup-target">Internal target</a></p><p><img data-asset-id="e2e-backup-image"></p>', table: null, z: 1, bg: null, updatedAt: now },
        { id: 'e2e-backup-image-block', pageId: page.id, type: 'image', x: 20, y: 160, width: 120, html: '', table: null, image: { assetId: asset.id, naturalWidth: 1, naturalHeight: 1, width: 120, caption: 'Pixel' }, z: 2, bg: null, updatedAt: now },
      ],
    };
    await db.replaceAll(baseline);
    // Seed through the real persistent stores; image uses the public asset writer.
    await db.replaceAll(snapshot);
    await db.putAsset(asset);
    await store.getState().init();
    return { baseline, snapshot, exported: await store.getState().exportJSON() };
  })()`);
  check('real IndexedDB seeded with formula, inline image and internal link', Boolean(initial?.exported));

  const backupJsonLiteral = JSON.stringify(initial.exported);
  const result = await evaluate(`(async () => {
    const db = await import('/src/db.ts');
    const backup = await import('/src/backup.ts');
    const store = window.__mynote.store;
    const original = JSON.parse(${backupJsonLiteral});
    const prepared = await backup.prepareBackup(JSON.stringify(original));
    const sourceAssetId = original.blocks.find(b => b.id === 'e2e-backup-image-block').image.assetId;
    // Import preparation happens with the settings dialog visible and may yield
    // while image assets decode. This tests an app-store write in that interval.
    const concurrentEdit = { id: 'e2e-concurrent-edit', pageId: 'e2e-backup-page', type: 'text', x: 30, y: 30, width: 300, html: '<p>Edited during import</p>', table: null, z: 3, bg: null, updatedAt: Date.now() };
    store.setState({ settingsOpen: true });
    const appEditAcceptedWhileModalOpen = store.getState().settingsOpen && (store.getState().updateBlock('e2e-backup-text', { html: '<p>Edited while import preparation runs</p>' }), true);
    const nativeDb = await new Promise((resolve, reject) => { const req = indexedDB.open('xingyuenote'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    await new Promise((resolve, reject) => { const tx = nativeDb.transaction('blocks', 'readwrite'); tx.objectStore('blocks').put(concurrentEdit); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
    await store.getState().importJSON(JSON.stringify(original), prepared);
    const afterConcurrentImport = await db.loadAll();
    const concurrentEditLost = !afterConcurrentImport.blocks.some(b => b.id === concurrentEdit.id);
    const appEditLost = !afterConcurrentImport.blocks.find(b => b.id === 'e2e-backup-text').html.includes('Edited while import preparation runs');
    const bad = { ...original, notebooks: [{ ...original.notebooks[0], id: '' }] };
    let invalidRejected = false;
    try { await store.getState().importJSON(JSON.stringify(bad)); } catch { invalidRejected = true; }
    const afterInvalid = await db.loadAll();
    const invalidPreserved = invalidRejected && afterInvalid.notebooks.some(n => n.id === 'e2e-backup-notebook') && afterInvalid.blocks.some(b => b.id === 'e2e-backup-text');
    const preparedForRoundTrip = await backup.prepareBackup(JSON.stringify(original));
    await store.getState().importJSON(JSON.stringify(original), preparedForRoundTrip);
    const roundTrip = await db.loadAll();
    const importedText = roundTrip.blocks.find(b => b.id === 'e2e-backup-text');
    const importedImage = roundTrip.blocks.find(b => b.id === 'e2e-backup-image-block');
    const importedAssetId = importedImage.image.assetId;
    const importedAsset = await db.getAsset(importedAssetId);
    const formula = importedText.html.includes('data-latex="x^2"') && importedText.html.includes('<msup>');
    const link = importedText.html.includes('data-page-id="e2e-backup-target"') && importedText.html.includes('href="#page/e2e-backup-target"');
    const inlineImage = importedText.html.includes('data-asset-id="' + importedAssetId + '"');
    const imageBinary = importedAsset && importedAsset.blob.size > 0 && importedAsset.mime === 'image/png';
    const assetIdRemapped = importedAssetId !== sourceAssetId;

    // Force an IndexedDB constraint violation after the clear/put requests have
    // been queued. It aborts the same transaction and must restore old records.
    const sentinel = { id: 'e2e-backup-rollback-sentinel', pageId: 'e2e-backup-page', type: 'text', x: 1, y: 1, width: 100, html: '<p>must survive abort</p>', table: null, z: 99, bg: null, updatedAt: Date.now() };
    await new Promise((resolve, reject) => { const tx = nativeDb.transaction('blocks', 'readwrite'); tx.objectStore('blocks').put(sentinel); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error); });
    const beforeRollback = await db.loadAll();
    const duplicateAssets = [
      { id: 'e2e-duplicate-asset', blob: new Blob(['a'], { type: 'image/png' }), mime: 'image/png', name: 'a', naturalWidth: 1, naturalHeight: 1, createdAt: Date.now() },
      { id: 'e2e-duplicate-asset', blob: new Blob(['b'], { type: 'image/png' }), mime: 'image/png', name: 'b', naturalWidth: 1, naturalHeight: 1, createdAt: Date.now() },
    ];
    let rollbackRejected = false;
    try { await db.replaceBackup({ notebooks: [{ id: 'bad-rollback' }], sections: [], pages: [], blocks: [] }, duplicateAssets); } catch { rollbackRejected = true; }
    const afterRollback = await db.loadAll();
    const rollbackPreserved = rollbackRejected && JSON.stringify(afterRollback) === JSON.stringify(beforeRollback);
    nativeDb.close();
    return { invalidRejected, invalidPreserved, formula, link, inlineImage, imageBinary: Boolean(imageBinary), assetIdRemapped, rollbackRejected, rollbackPreserved, concurrentEditLost, appEditAcceptedWhileModalOpen, appEditLost, records: { notebooks: roundTrip.notebooks.length, sections: roundTrip.sections.length, pages: roundTrip.pages.length, blocks: roundTrip.blocks.length } };
  })()`);
  check('round-trip preserves MathML formula', result.formula);
  check('round-trip preserves inline image and binary asset', result.inlineImage && result.imageBinary);
  check('round-trip remaps asset IDs', result.assetIdRemapped);
  check('round-trip preserves internal page link', result.link);
  check('invalid backup is rejected without replacing database', result.invalidRejected && result.invalidPreserved);
  console.log(`INFO app edit accepted with settings modal: ${result.appEditAcceptedWhileModalOpen}; discarded by import: ${result.appEditLost}; cross-context write discarded: ${result.concurrentEditLost}`);
  check('replaceBackup abort rolls back every database store', result.rollbackRejected && result.rollbackPreserved, JSON.stringify(result.records));
} finally {
  ws?.close();
  browser.kill();
  await delay(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
