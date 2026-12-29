/**
 * Isolated regression for Word notebook/page export: unrelated sections are
 * deliberately interleaved, with an inline asset in the selected notebook.
 * Usage: node tools/test-word-export-regression.mjs [url]
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const port = Number(process.env.CDP_PORT || 19441);
const url = process.argv[2] || 'http://127.0.0.1:5173/';
const profile = await mkdtemp(join(tmpdir(), 'mynote-word-export-'));
const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
let target;
for (let attempt = 0; attempt < 100; attempt++) {
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((page) => page.type === 'page'); if (target) break; } catch {}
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
  const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description);
  return response.result?.value;
};
try {
  await send('Runtime.enable');
  await send('Page.navigate', { url });
  await new Promise((resolve) => setTimeout(resolve, 1300));
  const result = await evaluate(`(async () => {
    const { buildDocx } = await import('/src/wordExport.ts');
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pWQAAAAASUVORK5CYII='), c => c.charCodeAt(0));
    // Use the running app's db instance: a fresh dynamic import can hold a
    // stale generation counter when the dev server serves an HMR-versioned URL.
    await window.__mynote.db.putAsset({ id: 'word-regression-image', blob: new Blob([png], { type: 'image/png' }), mime: 'image/png', name: 'test.png', naturalWidth: 1, naturalHeight: 1, createdAt: Date.now() });
    const notebook = { id: 'nb-a', name: 'A notebook', color: '#fff', order: 0, createdAt: 1 };
    const sections = [
      { id: 's-a2', notebookId: 'nb-a', name: 'Second', color: '#fff', order: 2 },
      { id: 's-b', notebookId: 'nb-b', name: 'Other notebook', color: '#fff', order: 0 },
      { id: 's-a1', notebookId: 'nb-a', name: 'First', color: '#fff', order: 1 },
    ];
    const page = (id, sectionId, title) => ({ id, sectionId, title, order: 0, createdAt: 1, updatedAt: 1 });
    const pages = [page('p-a2', 's-a2', 'Page two'), page('p-other', 's-b', 'Foreign page must not leak'), page('p-a1', 's-a1', 'Page one')];
    const block = (id, pageId, html) => ({ id, pageId, type: 'text', x: 0, y: 0, width: 400, html, table: null, z: 0, bg: null, updatedAt: 1 });
    const shaded = block('b-bg', 'p-a1', '<p>shaded paragraph</p>');
    shaded.bg = 'note';
    const blocks = [block('b-a2', 'p-a2', '<p>second section</p>'), block('b-other', 'p-other', '<p>foreign content</p>'), block('b-a1', 'p-a1', '<h2>heading before<img data-asset-id="word-regression-image" width="24">heading after</h2><p>paragraph before<img data-asset-id="word-regression-image" width="24">paragraph after</p><p><span class="todo" data-checked="true"></span>done <a href="https://example.com/notes">notes link</a></p><ul style="list-style-type:square"><li>list before<img data-asset-id="word-regression-image" width="24">list after</li></ul><ol style="list-style-type:upper-roman"><li>Roman list</li></ol><ol type="a"><li>Alphabet list</li></ol><ol><li>Alpha one</li></ol><p>break</p><ol><li>Alpha two</li></ol><table><colgroup><col style="width:40%"><col style="width:60%"></colgroup><tbody><tr><td>table before<img data-asset-id="word-regression-image" width="24">table after</td><td>right cell</td></tr></tbody></table>'), shaded];
    const all = await buildDocx({ notebook, sections, pages, blocks });
    const allBytes = new Uint8Array(await all.arrayBuffer());
    const entries = new Map();
    let i = 0;
    while (i < allBytes.length && allBytes[i] === 0x50 && allBytes[i + 1] === 0x4b && allBytes[i + 2] === 0x03 && allBytes[i + 3] === 0x04) {
      const view = new DataView(allBytes.buffer, allBytes.byteOffset + i);
      const method = view.getUint16(8, true), compressedSize = view.getUint32(18, true), nameLength = view.getUint16(26, true), extraLength = view.getUint16(28, true);
      const nameStart = i + 30, dataStart = nameStart + nameLength + extraLength;
      const name = new TextDecoder().decode(allBytes.slice(nameStart, nameStart + nameLength));
      const packed = allBytes.slice(dataStart, dataStart + compressedSize);
      entries.set(name, method === 0 ? packed : new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()));
      i = dataStart + compressedSize;
    }
    const xml = new TextDecoder().decode(entries.get('word/document.xml'));
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, 'application/xml');
    const numbering = parser.parseFromString(new TextDecoder().decode(entries.get('word/numbering.xml')), 'application/xml');
    const elements = (root, tag) => [...root.getElementsByTagName('w:' + tag)];
    const attr = (root, tag) => elements(root, tag)[0]?.getAttribute('w:val');
    const listStyle = (text) => {
      const paragraph = elements(doc, 'p').find(p => p.textContent.startsWith(text));
      const id = attr(paragraph, 'numId');
      const number = elements(numbering, 'num').find(n => n.getAttribute('w:numId') === id);
      const abstractId = attr(number, 'abstractNumId');
      const rule = elements(numbering, 'abstractNum').find(n => n.getAttribute('w:abstractNumId') === abstractId);
      return [attr(rule, 'numFmt'), attr(rule, 'lvlText')];
    };
    const pageBlob = await buildDocx({ notebook, sections, pages, blocks, pageId: 'p-other' });
    const pageBytes = new Uint8Array(await pageBlob.arrayBuffer());
    let j = 0, pageXml = '';
    while (j < pageBytes.length && pageBytes[j] === 0x50 && pageBytes[j + 1] === 0x4b && pageBytes[j + 2] === 0x03 && pageBytes[j + 3] === 0x04) {
      const view = new DataView(pageBytes.buffer, pageBytes.byteOffset + j);
      const method = view.getUint16(8, true), compressedSize = view.getUint32(18, true), nameLength = view.getUint16(26, true), extraLength = view.getUint16(28, true);
      const nameStart = j + 30, dataStart = nameStart + nameLength + extraLength;
      const name = new TextDecoder().decode(pageBytes.slice(nameStart, nameStart + nameLength));
      if (name === 'word/document.xml') {
        const packed = pageBytes.slice(dataStart, dataStart + compressedSize);
        const bytes = method === 0 ? packed : new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
        pageXml = new TextDecoder().decode(bytes);
        break;
      }
      j = dataStart + compressedSize;
    }
    const listNumIds = ['Alpha one', 'Alpha two'].map((text) => {
      const paragraph = elements(doc, 'p').find((p) => p.textContent.startsWith(text));
      return attr(paragraph, 'numId');
    });
    const firstTable = doc.getElementsByTagName('w:tbl')[0];
    const gridCols = firstTable ? [...firstTable.getElementsByTagName('w:gridCol')].map((col) => Number(col.getAttribute('w:w'))) : [];
    const headingParagraph = elements(doc, 'p').find((p) => p.textContent.includes('heading before'));
    const headingStyle = elements(headingParagraph, 'pStyle')[0]?.getAttribute('w:val');
    const shadedParagraph = elements(doc, 'p').find((p) => p.textContent.includes('shaded paragraph'));
    const shadedFill = elements(shadedParagraph, 'shd')[0]?.getAttribute('w:fill');
    return { xml, media: [...entries.keys()].filter(k => k.startsWith('word/media/')), pageXml, headingStyle, shadedFill,
      formats: ['list before', 'Roman list', 'Alphabet list'].map(listStyle), listNumIds, gridCols };
  })()`);
  assert(!result.xml.includes('Foreign page must not leak') && !result.xml.includes('foreign content'), 'whole export leaked another notebook');
  assert(result.xml.indexOf('First') < result.xml.indexOf('Page one') && result.xml.indexOf('Page one') < result.xml.indexOf('Second') && result.xml.indexOf('Second') < result.xml.indexOf('Page two'), 'pages are not ordered by section then page');
  for (const label of ['heading', 'paragraph', 'list', 'table']) {
    assert(result.xml.includes(`${label} before`) && result.xml.includes(`${label} after`), `${label} inline image surrounding text missing`);
  }
  assert.equal((result.xml.match(/<w:drawing>/g) || []).length, 4, 'heading, paragraph, list and table cell images should each be embedded once');
  assert(result.media.length >= 1, 'expected embedded image payload');
    assert.deepEqual(result.formats, [['bullet', '\u25aa'], ['upperRoman', '%1.'], ['lowerLetter', '%1.']]);
    assert.match(result.xml, /\u2611/, 'checked todo exports as a checked box');
    assert.match(result.xml, /<w:hyperlink/, 'external links export as Word hyperlinks');
    assert.notEqual(result.listNumIds[0], result.listNumIds[1], 'separate lists receive independent numbering');
    assert.ok(result.gridCols.length === 2 && Math.abs(result.gridCols[1] / result.gridCols[0] - 1.5) < 0.03, 'table column proportions are kept');
    assert.equal(result.headingStyle, 'Heading4', 'book content headings sit below the page title (Heading2)');
    assert.equal(result.shadedFill, 'FFF2CC', 'block background exports as paragraph shading');
  assert(!result.pageXml.includes('Foreign page must not leak'), 'single page export accepted a page outside the notebook');
  console.log('PASS notebook isolation, section/page order, inline image single embed and position, page scope');
} finally {
  if (ws.readyState === WebSocket.OPEN) ws.close();
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    chrome.kill();
    await exited;
  }
  // Chromium may leave short-lived utility children closing their handles;
  // retry transient Windows EBUSY/EPERM after the browser process exits.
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
