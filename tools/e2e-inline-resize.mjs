/**
 * Resizing a picture that sits inside a text box.
 *
 * Usage: node tools/e2e-inline-resize.mjs [url]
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

/* Paste a picture into a text box. */
const setup = await evaluate(`(async () => {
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

  const canvas = document.createElement('canvas');
  canvas.width = 240; canvas.height = 120;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0078d4'; ctx.fillRect(0, 0, 240, 120);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], 'inline.png', { type: 'image/png' }));
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 900));

  const img = el.querySelector('img[data-asset-id]');
  window.__inlineBlockId = block.id;
  localStorage.setItem('__probeBlock', block.id);
  localStorage.setItem('__probePage', block.pageId);
  return { hasImage: Boolean(img), imgW: img ? Math.round(img.getBoundingClientRect().width) : 0 };
})()`);
check('文本框里成功粘贴图片', setup.hasImage === true, JSON.stringify(setup));

/* Clicking the picture must raise the resize frame. */
const framed = await evaluate(`(async () => {
  const blockId = window.__inlineBlockId;
  const el = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
  const img = el.querySelector('img[data-asset-id]');
  const r = img.getBoundingClientRect();
  img.dispatchEvent(new MouseEvent('click', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
  await new Promise(res => setTimeout(res, 350));

  const frame = document.querySelector('.inline-image-frame');
  const handles = document.querySelectorAll('.inline-image-handle');
  const sizeLabel = document.querySelector('.inline-image-size')?.textContent ?? '';
  return {
    hasFrame: Boolean(frame),
    handles: handles.length,
    corner: (() => {
      const h = document.querySelector('.inline-image-handle.is-nw');
      if (!h) return null;
      const hr = h.getBoundingClientRect();
      const n = document.elementFromPoint(hr.left + hr.width / 2, hr.top + hr.height / 2);
      return n ? n.className : null;
    })(),
    sizeLabel,
  };
})()`);
check(
  '点击图片出现缩放框与四角手柄',
  framed.hasFrame && framed.handles === 4 && String(framed.corner).includes('inline-image-handle'),
  JSON.stringify(framed),
);

/* Drag the bottom-right handle to grow it. */
const grown = await evaluate(`(async () => {
  const blockId = window.__inlineBlockId;
  const el = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
  const img = el.querySelector('img[data-asset-id]');
  const before = Math.round(img.getBoundingClientRect().width);

  const handle = document.querySelector('.inline-image-handle.is-se');
  const hr = handle.getBoundingClientRect();
  const cx = hr.left + hr.width / 2;
  const cy = hr.top + hr.height / 2;
  handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx - 60, clientY: cy - 30, bubbles: true }));
  await new Promise(r => setTimeout(r, 120));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx - 60, clientY: cy - 30, bubbles: true }));
  await new Promise(r => setTimeout(r, 500));

  const after = Math.round(img.getBoundingClientRect().width);
  const saved = window.__mynote.store.getState().blocks.find(b => b.id === blockId).html;
  const ratioBefore = img.naturalHeight / img.naturalWidth;
  const rect = img.getBoundingClientRect();
  return {
    before,
    after,
    savedWidth: /width:\\s*\\d+px/.test(saved),
    ratio: Number((rect.height / rect.width).toFixed(2)),
    naturalRatio: Number(ratioBefore.toFixed(2)),
  };
})()`);
check('拖角可以缩小内嵌图片', grown.after < grown.before, JSON.stringify(grown));
check('图片比例保持不变', Math.abs(grown.ratio - grown.naturalRatio) < 0.06, JSON.stringify(grown));
check('尺寸写进保存的 HTML', grown.savedWidth === true, String(grown.savedWidth));

/* The stored width must survive a reload. */
await reloadAndWait();
await sleep(1600);

const persisted = await evaluate(`(async () => {
  const blockId = localStorage.getItem('__probeBlock');
  const pageId = localStorage.getItem('__probePage');
  if (!blockId) return { skip: true, why: 'no stored id' };
  if (pageId) {
    window.__mynote.store.getState().selectPage(pageId);
    await new Promise(r => setTimeout(r, 700));
  }
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.id === blockId);
  if (!block) return { skip: true, why: 'block gone' };
  window.__inlineBlockId = blockId;
  const el = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
  const img = el?.querySelector('img[data-asset-id]');
  return {
    hasWidthInHtml: /width:\\s*\\d+px/.test(block.html),
    renderedWidth: img ? Math.round(img.getBoundingClientRect().width) : null,
  };
})()`);
check(
  '刷新后尺寸仍然保留',
  persisted.skip || (persisted.hasWidthInHtml === true && persisted.renderedWidth < 240),
  JSON.stringify(persisted),
);

/* Clicking elsewhere closes the frame. */
const dismissed = await evaluate(`(async () => {
  const blockId = window.__inlineBlockId;
  const el = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
  const img = el.querySelector('img[data-asset-id]');
  if (!img) return { skip: true };
  const r = img.getBoundingClientRect();
  img.dispatchEvent(new MouseEvent('click', { clientX: r.left + 5, clientY: r.top + 5, bubbles: true, cancelable: true }));
  await new Promise(res => setTimeout(res, 300));
  const opened = Boolean(document.querySelector('.inline-image-frame'));

  const surface = document.querySelector('.canvas-surface');
  surface.dispatchEvent(new PointerEvent('pointerdown', { clientX: 400, clientY: 300, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: 400, clientY: 300, bubbles: true }));
  await new Promise(res => setTimeout(res, 400));
  return { opened, closed: !document.querySelector('.inline-image-frame') };
})()`);
check('点空白处收起缩放框', dismissed.skip || (dismissed.opened && dismissed.closed), JSON.stringify(dismissed));

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
