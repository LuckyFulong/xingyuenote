/** Run against a built/dev Mynote app: node tools/e2e-word-table.mjs [url] */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const profile = await mkdtemp(join(tmpdir(), 'mynote-word-table-'));
const port = 19439;
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = spawn(chrome, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, process.argv[2] || 'http://127.0.0.1:5173/'], { stdio: 'ignore' });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;
const check = (name, condition) => { assert.ok(condition, `FAIL ${name}`); console.log(`PASS ${name}`); };
try {
  let pages;
  for (let i = 0; i < 100; i++) {
    try { pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (pages.length) break; } catch {}
    await delay(100);
  }
  assert.ok(pages?.length, 'Chrome did not start');
  ws = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id); pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const seq = ++id; pending.set(seq, { resolve, reject }); ws.send(JSON.stringify({ id: seq, method, params })); });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  for (let i = 0; i < 100; i++) {
    if (await evaluate("!!document.querySelector('.block-editable') && !!document.getElementById('root')")) {
      const ready = await evaluate("(async () => (await indexedDB.databases()).some(database => database.name === 'xingyuenote'))()");
      if (ready) break;
    }
    await delay(100);
  }
  const encoded = await evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => { const request = indexedDB.open('xingyuenote'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    const tx = db.transaction('assets', 'readwrite');
    tx.objectStore('assets').put({ id: 'table-test-image', blob: new Blob([new Uint8Array([137,80,78,71,13,10,26,10])], { type: 'image/png' }), mime: 'image/png', name: 'test.png', naturalWidth: 1, naturalHeight: 1, createdAt: 0 });
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    const html = '<table class="inline-table"><tbody><tr><td style="background-color: rgb(255, 255, 0); text-align: center"><p><strong>Outer formatted</strong></p><ul><li>Outer list item</li></ul><p>Before image <img data-asset-id="table-test-image" width="24"> after image</p></td><td><p>Outer sibling cell</p></td></tr></tbody></table><p><br></p>';
    const state = window.__mynote.store.getState();
    const pageId = state.currentPageId;
    const blockId = state.addTextBlock(pageId, 40, 180);
    state.updateBlock(blockId, { html });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const host = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
    const outerCell = host.querySelector('table.inline-table td');
    const range = document.createRange(); range.selectNodeContents(outerCell); range.collapse(false);
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); host.focus();
    const insertTab = Array.from(document.querySelectorAll('.ribbon-tab')).find((button) => button.textContent.trim() === '插入');
    if (!insertTab) throw new Error('Ribbon 插入 tab not found; tabs=' + Array.from(document.querySelectorAll('.ribbon-tab')).map((button) => button.textContent.trim()).join(','));
    insertTab.click();
    for (let attempt = 0; attempt < 30; attempt++) {
      if (Array.from(document.querySelectorAll('.ribbon-tile')).some((button) => button.textContent.includes('表格'))) break;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const insertTableButton = Array.from(document.querySelectorAll('.ribbon-tile')).find((button) => button.textContent.includes('表格'));
    if (!insertTableButton) throw new Error('Ribbon 表格 button not found after opening 插入 tab');
    insertTableButton.click();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const nestedTableCount = host.querySelectorAll('table.inline-table').length;
    const nestedRows = host.querySelector('table.inline-table table')?.rows.length ?? 0;
    if (nestedTableCount !== 2 || nestedRows !== 3) throw new Error('nested table insertion failed: tables=' + nestedTableCount + ', rows=' + nestedRows);
    const nestedCells = host.querySelectorAll('table.inline-table table td');
    for (const [index, text] of ['Nested table cell', 'Nested second cell'].entries()) {
      const cell = nestedCells[index];
      const cellRange = document.createRange(); cellRange.selectNodeContents(cell); cellRange.collapse(true);
      selection.removeAllRanges(); selection.addRange(cellRange); host.focus();
      document.execCommand('insertText', false, text);
    }
    host.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const savedHtml = state.blocks.find((block) => block.id === blockId)?.html || host.innerHTML;
    const { buildDocx } = await import('/src/wordExport.ts');
    const blob = await buildDocx({ notebook: { id: 'n', name: 'Test' }, sections: [{ id: 's', notebookId: 'n', name: 'Section', color: '#0078d4', order: 0 }], pages: [{ id: pageId, sectionId: 's', title: 'Test', order: 0 }], blocks: [{ id: blockId, pageId, type: 'text', html: savedHtml, table: null, width: 400, x: 0, y: 0, z: 0, bg: null }], pageId });
    return { docx: btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer()))), nestedTableCount, nestedRows, savedHtml };
  })()`);
  check('Ribbon table button inserts a 3-row nested table in selected cell', encoded.nestedTableCount === 2 && encoded.nestedRows === 3);
  check('nested table HTML is persisted in text block', (encoded.savedHtml.match(/<table/g) || []).length === 2);
  const docx = Buffer.from(encoded.docx, 'base64');
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  const zipEntry = (entryName) => {
    let central = docx.indexOf(signature);
    while (central >= 0) {
      const nameLength = docx.readUInt16LE(central + 28), extraLength = docx.readUInt16LE(central + 30), commentLength = docx.readUInt16LE(central + 32);
      const name = docx.subarray(central + 46, central + 46 + nameLength).toString();
      if (name === entryName) {
        const size = docx.readUInt32LE(central + 20), offset = docx.readUInt32LE(central + 42);
        const dataOffset = offset + 30 + docx.readUInt16LE(offset + 26) + docx.readUInt16LE(offset + 28);
        const compressed = docx.subarray(dataOffset, dataOffset + size);
        return (docx.readUInt16LE(central + 10) === 8 ? inflateRawSync(compressed) : compressed).toString();
      }
      central = docx.indexOf(signature, central + 46 + nameLength + extraLength + commentLength);
    }
    return null;
  };
  const xml = zipEntry('word/document.xml');
  const rels = zipEntry('word/_rels/document.xml.rels') || '';
  check('DOCX contains document.xml', Boolean(xml));
  check('outer and nested cells export as separate nested tables', (xml.match(/<w:tbl>/g) || []).length === 2);
  check('nested cell text survives export', xml.includes('Nested table cell') && xml.includes('Nested second cell'));
  check('cell list keeps bullet numbering semantics', xml.includes('Outer list item') && xml.includes('<w:numPr>'));
  check('formatted text survives conversion', xml.includes('Outer formatted') && xml.includes('<w:b'));
  check('cell shading is emitted', xml.includes('FFFF00'));
  check('paragraph images are embedded and related', Boolean(zipEntry('word/media/image1.png')) && rels.includes('image1.png'));
  const mixedParagraph = /<w:p>(?:(?!<\/w:p>).)*Before image(?:(?!<\/w:p>).)*<w:drawing>(?:(?!<\/w:p>).)*<\/w:drawing>(?:(?!<\/w:p>).)*after image(?:(?!<\/w:p>).)*<\/w:p>/s;
  check('mixed paragraph text surrounds image in original order', mixedParagraph.test(xml));
} finally {
  ws?.close(); browser.kill(); await delay(500); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
