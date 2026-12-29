/**
 * Export: a standalone HTML file of the current page with images inlined,
 * plus the print path used for Save-as-PDF.
 *
 * Usage: node tools/e2e-export.mjs [url]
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

/* Put an inline image on the page so the export has something to inline. */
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
  c.width = 120; c.height = 80;
  const g = c.getContext('2d');
  g.fillStyle = '#0078d4'; g.fillRect(0, 0, 120, 80);
  const blob = await new Promise(x => c.toBlob(x, 'image/png'));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], 'e.png', { type: 'image/png' }));
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 700));
  return true;
})()`);

const exported = await evaluate(`(async () => {
  const mod = await import('/src/export.ts');
  const s = window.__mynote.store.getState();
  const page = s.pages.find(p => p.id === s.currentPageId);
  const { filename, html } = await mod.exportPageHtml(page);
  window.__exported = { filename, html };
  return {
    filename,
    length: html.length,
    hasDoctype: html.startsWith('<!doctype html>'),
    hasTitle: html.includes('欢迎使用'),
    hasInlineImage: /src="data:image\\/png;base64,/.test(html),
    noBlobUrls: !html.includes('src="blob:'),
    noMoveBar: !html.includes('move-bar'),
    noResizeGrip: !html.includes('resize-edge'),
    hasAbsoluteBlocks: html.includes('class="block '),
    hasPaper: html.includes('data-paper='),
    hasPrintRule: html.includes('@page'),
  };
})()`);
check('导出生成完整 HTML 文档', exported.hasDoctype && exported.length > 4000, `${exported.length} 字符`);
check('包含页面标题与内容', exported.hasTitle, exported.filename);
check(
  '图片以 base64 内嵌',
  exported.hasInlineImage && exported.noBlobUrls,
  JSON.stringify({ inline: exported.hasInlineImage, noBlob: exported.noBlobUrls }),
);
check('保留自由布局与纸张样式', exported.hasAbsoluteBlocks && exported.hasPaper, JSON.stringify({ blocks: exported.hasAbsoluteBlocks, paper: exported.hasPaper }));
check('包含打印页边距规则', exported.hasPrintRule === true);

/* The exported document must render on its own, without editor chrome. */
const standalone = await evaluate(`(async () => {
  const { html } = window.__exported;
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:1200px;height:800px;';
  document.body.appendChild(frame);
  frame.srcdoc = html;
  await new Promise(r => { frame.onload = r; setTimeout(r, 1500); });
  const doc = frame.contentDocument;
  const blocks = doc.querySelectorAll('.block').length;
  const text = doc.body.textContent || '';
  const img = doc.querySelector('.block-editable img');
  const rect = img ? img.getBoundingClientRect() : null;
  const chrome = doc.querySelectorAll('.move-bar, .resize-edge, .resize-edge-bottom, .selection-actions, .marquee').length;
  frame.remove();
  return { blocks, hasText: text.includes('自由排布'), imgLoaded: Boolean(img && rect && rect.width > 10), chrome };
})()`);
check('导出的 HTML 能独立渲染', standalone.blocks >= 6 && standalone.hasText, JSON.stringify(standalone));
check('导出文档里的图片能显示', standalone.imgLoaded === true, JSON.stringify(standalone));
check('导出文档不含编辑器控件元素', standalone.chrome === 0, `${standalone.chrome} 个残留`);

/* Settings dialog exposes both buttons. */
const ui = await evaluate(`(async () => {
  window.__mynote.store.getState().toggleSettings(true);
  await new Promise(r => setTimeout(r, 350));
  const labels = [...document.querySelectorAll('.settings-dialog .btn')].map(b => b.textContent.trim());
  const hasExport = labels.some(t => t.includes('HTML'));
  const hasPrint = labels.some(t => t.includes('打印'));
  window.__mynote.store.getState().toggleSettings(false);
  return { hasExport, hasPrint, labels };
})()`);
check('设置里有导出与打印入口', ui.hasExport && ui.hasPrint, JSON.stringify(ui.labels));

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
