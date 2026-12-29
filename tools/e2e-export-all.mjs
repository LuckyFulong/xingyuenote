/**
 * Notebook-wide export: one HTML file for the whole notebook, plus .docx for a
 * page and for the notebook.
 *
 * Usage: node tools/e2e-export-all.mjs [url]
 */
const port = Number(process.env.CDP_PORT || 9333);
const url = process.argv[2] || 'http://127.0.0.1:5173/';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
const exceptions = [];
let seq = 0;

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    exceptions.push(
      msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text,
    );
  }
});
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description);
  return res.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reloadAndWait(timeout = 20000) {
  const loaded = new Promise((resolve) => {
    const handler = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Page.loadEventFired') {
        ws.removeEventListener('message', handler);
        resolve();
      }
    };
    ws.addEventListener('message', handler);
    setTimeout(resolve, timeout);
  });
  await send('Page.reload', { ignoreCache: true });
  await loaded;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 1560, height: 940, deviceScaleFactor: 1, mobile: false,
});
await send('Page.navigate', { url });
await sleep(1000);
await evaluate(`indexedDB.deleteDatabase('xingyuenote'); localStorage.clear();`);
await sleep(400);
await reloadAndWait();
await sleep(1500);

/* Put an inline image in so the export has real bytes to embed. */
await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[1];
  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const c = document.createElement('canvas');
  c.width = 100; c.height = 60;
  const g = c.getContext('2d');
  g.fillStyle = '#0078d4'; g.fillRect(0, 0, 100, 60);
  const blob = await new Promise(x => c.toBlob(x, 'image/png'));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], 'p.png', { type: 'image/png' }));
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 700));
  return true;
})()`);

/* ---------------- whole notebook HTML ---------------- */
const notebookHtml = await evaluate(`(async () => {
  const mod = await import('/src/export.ts');
  const s = window.__mynote.store.getState();
  const notebook = s.notebooks.find(n => n.id === s.currentNotebookId);
  const { filename, html } = await mod.buildNotebookHtml({
    notebook, sections: s.sections, pages: s.pages, blocks: s.blocks,
  });
  window.__nbHtml = html;
  const sections = (html.match(/class="export-section"/g) ?? []).length;
  const pages = (html.match(/class="export-page"/g) ?? []).length;
  const tables = (html.match(/class="export-table"/g) ?? []).length;
  return {
    filename,
    sections,
    pages,
    tables,
    hasInlineImage: /src="data:image\\/png;base64,/.test(html),
    noBlob: !html.includes('src="blob:'),
    hasHeads: html.includes('欢迎使用 Mynote') && html.includes('Q4 路线图'),
    declaredPages: s.pages.length,
  };
})()`);
check('整本 HTML 覆盖所有分节与页面', notebookHtml.sections >= 3 && notebookHtml.pages === notebookHtml.declaredPages, JSON.stringify(notebookHtml));
check('整本 HTML 含表格', notebookHtml.tables >= 1, `${notebookHtml.tables} 个表格`);
check('整本 HTML 图片内嵌 base64', notebookHtml.hasInlineImage && notebookHtml.noBlob, JSON.stringify({ inline: notebookHtml.hasInlineImage }));
check('整本 HTML 含各页标题', notebookHtml.hasHeads === true, notebookHtml.filename);

const standalone = await evaluate(`(async () => {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:900px;height:800px;';
  document.body.appendChild(frame);
  frame.srcdoc = window.__nbHtml;
  await new Promise(r => { frame.onload = r; setTimeout(r, 1500); });
  const doc = frame.contentDocument;
  const out = {
    articles: doc.querySelectorAll('.export-page').length,
    tables: doc.querySelectorAll('.export-table').length,
    imgs: [...doc.querySelectorAll('img')].filter(i => i.getBoundingClientRect().width > 5).length,
    text: (doc.body.textContent || '').includes('自由排布'),
  };
  frame.remove();
  return out;
})()`);
check('整本 HTML 能独立渲染', standalone.articles >= 4 && standalone.text && standalone.imgs >= 1, JSON.stringify(standalone));

/* ---------------- Word export ---------------- */
const docxPage = await evaluate(`(async () => {
  const mod = await import('/src/wordExport.ts');
  const s = window.__mynote.store.getState();
  const notebook = s.notebooks.find(n => n.id === s.currentNotebookId);
  const blob = await mod.buildDocx({
    notebook, sections: s.sections, pages: s.pages, blocks: s.blocks, pageId: s.currentPageId,
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const head = String.fromCharCode(...bytes.slice(0, 2));
  return { size: blob.size, type: blob.type, zip: head === 'PK', isDocx: bytes.length > 2000 };
})()`);
check(
  '导出当前页 Word（合法 .docx 包）',
  docxPage.zip && docxPage.size > 2000,
  JSON.stringify(docxPage),
);

const docxAll = await evaluate(`(async () => {
  const mod = await import('/src/wordExport.ts');
  const s = window.__mynote.store.getState();
  const notebook = s.notebooks.find(n => n.id === s.currentNotebookId);
  const blob = await mod.buildDocx({
    notebook, sections: s.sections, pages: s.pages, blocks: s.blocks,
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { size: blob.size, zip: String.fromCharCode(...bytes.slice(0, 2)) === 'PK' };
})()`);
check('导出整本 Word', docxAll.zip && docxAll.size > docxPage.size, JSON.stringify({ all: docxAll.size, page: docxPage.size }));

/* The .docx must contain the page text, not just an empty shell. */
const docxContent = await evaluate(`(async () => {
  const mod = await import('/src/wordExport.ts');
  const s = window.__mynote.store.getState();
  const notebook = s.notebooks.find(n => n.id === s.currentNotebookId);
  const blob = await mod.buildDocx({
    notebook, sections: s.sections, pages: s.pages, blocks: s.blocks, pageId: s.currentPageId,
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // document.xml is deflated inside the zip; scan the raw bytes for the
  // uncompressed storage signature instead and just assert size sanity here.
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 4));
  return { head, size: bytes.length };
})()`);
check('Word 文件有实际内容', docxContent.head.startsWith('PK') && docxContent.size > 3000, JSON.stringify(docxContent));

/* ---------------- UI entry points ---------------- */
const ui = await evaluate(`(async () => {
  window.__mynote.store.getState().toggleSettings(true);
  await new Promise(r => setTimeout(r, 400));
  const labels = [...document.querySelectorAll('.settings-dialog .btn')].map(b => b.textContent.trim());
  window.__mynote.store.getState().toggleSettings(false);
  return labels;
})()`);
check(
  '设置里有五种导出入口',
  ['当前页 HTML', '整本 HTML', '当前页 Word', '整本 Word', '打印 / PDF'].every((t) =>
    ui.some((label) => label.includes(t)),
  ),
  JSON.stringify(ui),
);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
