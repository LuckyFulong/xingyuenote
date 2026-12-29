/**
 * Isolated regression for legacy standalone table exports.
 * Exercises the real HTML and DOCX exporters in a fresh headless Chrome
 * profile with a separate IndexedDB database.
 * Usage: node tools/test-legacy-table-export-regression.mjs [url]
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = Number(process.env.CDP_PORT || 19442);
const url = process.argv[2] || 'http://127.0.0.1:5173/';
const profile = await mkdtemp(join(tmpdir(), 'mynote-legacy-table-export-'));
const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`, url,
], { stdio: 'ignore' });

let target;
for (let attempt = 0; attempt < 100; attempt++) {
  try {
    target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json())
      .find((page) => page.type === 'page');
    if (target) break;
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 100));
}
assert(target, 'No isolated Chrome page became available');

const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
let seq = 0;
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (!message.id || !pending.has(message.id)) return;
  const { resolve, reject } = pending.get(message.id);
  pending.delete(message.id);
  message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result);
});
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const response = await send('Runtime.evaluate', {
    expression, awaitPromise: true, returnByValue: true,
  });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description);
  return response.result?.value;
};

try {
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  await new Promise((resolve) => setTimeout(resolve, 1300));
  const result = await evaluate(`(async () => {
    const { buildNotebookHtml } = await import('/src/export.ts');
    const { buildDocx } = await import('/src/wordExport.ts');
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII='), c => c.charCodeAt(0));
    const assetDb = await new Promise((resolve, reject) => {
      const request = indexedDB.open('xingyuenote', 6);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const tx = assetDb.transaction('assets', 'readwrite');
      tx.objectStore('assets').put({ id: 'legacy-table-export-image', blob: new Blob([png], { type: 'image/png' }), mime: 'image/png', name: 'cell.png', naturalWidth: 1, naturalHeight: 1, createdAt: Date.now() });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    assetDb.close();
    const notebook = { id: 'legacy-nb', name: 'Legacy table regression', color: '#fff', order: 0, createdAt: 1 };
    const section = { id: 'legacy-section', notebookId: notebook.id, name: 'Section', color: '#fff', order: 0 };
    const page = { id: 'legacy-page', sectionId: section.id, title: 'Legacy page', order: 0, createdAt: 1, updatedAt: 1 };
    const table = { rows: [
      ['<strong>Rich cell</strong><img data-asset-id="legacy-table-export-image" width="24"><table><tbody><tr><td><em>Nested cell</em></td></tr></tbody></table>', '<span style="color: rgb(255, 0, 0)">Colored cell</span>', '<span>Merged style cell</span>'],
      ['Tail cell', '<u>Underlined cell</u>', '<span>Covered merge cell</span>'],
    ], colWidths: [180, 180, 120], header: false, spans: { '0:2': { rowSpan: 2, colSpan: 1 } }, cellBg: { '0:2': '#fff2cc' }, cellAlign: { '0:2': { h: 'center', v: 'middle' } } };
    const block = { id: 'legacy-table-block', pageId: page.id, type: 'table', x: 0, y: 0, width: 400, html: '', table, z: 0, bg: null, updatedAt: 1 };
    const input = { notebook, sections: [section], pages: [page], blocks: [block] };
    const html = (await buildNotebookHtml(input)).html;
    const docx = await buildDocx(input);
    const bytes = new Uint8Array(await docx.arrayBuffer());
    const entries = new Map();
    let i = 0;
    while (i < bytes.length && bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x03 && bytes[i + 3] === 0x04) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + i);
      const method = view.getUint16(8, true), size = view.getUint32(18, true);
      const nameLength = view.getUint16(26, true), extraLength = view.getUint16(28, true);
      const nameStart = i + 30, dataStart = nameStart + nameLength + extraLength;
      const name = new TextDecoder().decode(bytes.slice(nameStart, nameStart + nameLength));
      const packed = bytes.slice(dataStart, dataStart + size);
      const data = method === 0 ? packed : new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      entries.set(name, data);
      i = dataStart + size;
    }
    return {
      html,
      xml: new TextDecoder().decode(entries.get('word/document.xml')),
      media: [...entries.keys()].filter((name) => name.startsWith('word/media/')),
    };
  })()`);

  assert.match(result.html, /<strong>Rich cell<\/strong>/, 'HTML export lost cell rich text');
  assert.match(result.html, /<em>Nested cell<\/em>/, 'HTML export lost nested table content');
  assert.match(result.html, /<span style="color: rgb\(255, 0, 0\)">Colored cell<\/span>/, 'HTML export lost inline color');
  assert.match(result.html, /<u>Underlined cell<\/u>/, 'HTML export lost underline formatting');
  assert.match(result.html, /<td rowspan="2" style="background-color:#fff2cc;text-align:center;vertical-align:middle">/, 'HTML export lost merged cell, background, or alignment');
  assert(!result.html.includes('Covered merge cell'), 'HTML export emitted a covered merged cell');
  assert.match(result.html, /<img[^>]+src="data:image\/png;base64,[^"]+"[^>]*>/, 'HTML export did not inline the table-cell image');

  for (const text of ['Rich cell', 'Nested cell', 'Colored cell', 'Tail cell', 'Underlined cell']) {
    assert(result.xml.includes(text), `DOCX export lost table cell content: ${text}`);
  }
  assert((result.xml.match(/<w:b\b/g) || []).length >= 1, 'DOCX export lost bold formatting');
  assert((result.xml.match(/<w:i\b/g) || []).length >= 1, 'DOCX export lost nested italic formatting');
  assert((result.xml.match(/<w:u\b/g) || []).length >= 1, 'DOCX export lost underline formatting');
  assert((result.xml.match(/<w:drawing>/g) || []).length === 1, 'DOCX export should embed the table-cell image once');
  assert.match(result.xml, /<w:vMerge\b/, 'DOCX export lost merged row span');
  assert.match(result.xml, /<w:shd\b[^>]*w:fill="FFF2CC"/, 'DOCX export lost cell background');
  assert.match(result.xml, /<w:jc w:val="center"/, 'DOCX export lost cell horizontal alignment');
  assert.match(result.xml, /<w:vAlign w:val="center"/, 'DOCX export lost cell vertical alignment');
  assert(result.media.length >= 1, 'DOCX archive has no embedded image payload');
  console.log('PASS legacy table rich text, image, nested table, merge and cell styles in HTML/DOCX');
} finally {
  if (ws.readyState === WebSocket.OPEN) ws.close();
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    chrome.kill();
    await exited;
  }
  let cleanupError;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      cleanupError = undefined;
      break;
    } catch (error) {
      cleanupError = error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  if (cleanupError) throw cleanupError;
}
