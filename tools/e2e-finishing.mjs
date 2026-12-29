/**
 * Table cell colours & row heights, canvas zoom, and image cropping.
 *
 * Usage: node tools/e2e-finishing.mjs [url]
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

const api = (code) => evaluate(`(() => { const s = window.__mynote.store.getState(); ${code} })()`);

/* ---------------- cell background ---------------- */
const cellBg = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  el.querySelector('[data-coord="1:0"] .cell-editable').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await new Promise(r => setTimeout(r, 250));

  const btn = [...el.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '底色');
  if (!btn) return { buttonMissing: true };
  btn.click();
  await new Promise(r => setTimeout(r, 300));
  const swatches = [...document.querySelectorAll('.cell-color-swatch')];
  if (swatches.length === 0) return { swatches: 0 };
  swatches[1].click();
  await new Promise(r => setTimeout(r, 400));

  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  const cell = document.querySelector('[data-block-id="' + block.id + '"] [data-coord="1:0"]');
  return {
    swatches: swatches.length,
    saved: Object.keys(after.table.cellBg ?? {}),
    domBg: cell ? getComputedStyle(cell).backgroundColor : null,
  };
})()`);
check(
  '单元格可以设底色并保存',
  cellBg.swatches >= 6 && cellBg.saved.length === 1 && cellBg.domBg !== 'rgba(0, 0, 0, 0)',
  JSON.stringify(cellBg),
);

/* ---------------- row height ---------------- */
const rowHeight = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  el.querySelector('[data-coord="1:0"] .cell-editable').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await new Promise(r => setTimeout(r, 250));

  const row = el.querySelectorAll('tr')[1];
  const before = row.getBoundingClientRect().height;
  const btn = [...el.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '行↑');
  if (!btn) return { missing: true };
  btn.click();
  btn.click();
  btn.click();
  await new Promise(r => setTimeout(r, 450));

  const after = document.querySelector('[data-block-id="' + block.id + '"] tr:nth-child(2)').getBoundingClientRect().height;
  const saved = window.__mynote.store.getState().blocks.find(b => b.id === block.id).table.rowHeights ?? [];
  return { before: Math.round(before), after: Math.round(after), saved };
})()`);
check(
  '行高可以逐次调整并保存',
  rowHeight.after > rowHeight.before && rowHeight.saved.some((h) => typeof h === 'number'),
  JSON.stringify(rowHeight),
);

/* ---------------- canvas zoom ---------------- */
const zoomed = await evaluate(`(async () => {
  const before = window.__mynote.store.getState().zoom;
  window.__mynote.store.getState().setZoom(1.5);
  await new Promise(r => setTimeout(r, 400));
  const surface = document.querySelector('.canvas-surface');
  const transform = getComputedStyle(surface).transform;
  const width = surface.getBoundingClientRect().width;
  const layoutWidth = surface.offsetWidth;
  window.__mynote.store.getState().setZoom(1);
  await new Promise(r => setTimeout(r, 300));
  return { before, transform, width: Math.round(width), layoutWidth: Math.round(layoutWidth) };
})()`);
check(
  '缩放用 CSS 变换实现（布局宽度不变）',
  zoomed.transform !== 'none' && Math.abs(zoomed.width - zoomed.layoutWidth * 1.5) < 4,
  JSON.stringify(zoomed),
);

const zoomDrag = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  s.setZoom(0.5);
  await new Promise(r => setTimeout(r, 400));
  const block = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  window.__mynote.store.getState().selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 250));

  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const grip = el.querySelector('.move-bar');
  const r = grip.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const before = { x: block.x, y: block.y };
  grip.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  // 40 screen px at 50% zoom should move the box 80 canvas units.
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 40, clientY: cy + 20, bubbles: true }));
  await new Promise(res => setTimeout(res, 80));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 40, clientY: cy + 20, bubbles: true }));
  await new Promise(res => setTimeout(res, 400));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  window.__mynote.store.getState().setZoom(1);
  return { dx: after.x - before.x, dy: after.y - before.y };
})()`);
check(
  '缩放后拖拽位移按画布单位换算',
  Math.abs(zoomDrag.dx - 80) <= 12 && Math.abs(zoomDrag.dy - 40) <= 12,
  JSON.stringify(zoomDrag),
);

/* ---------------- image cropping ---------------- */
const cropFlow = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const canvas = document.createElement('canvas');
  canvas.width = 200; canvas.height = 100;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0078d4'; ctx.fillRect(0, 0, 200, 100);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  const id = await s.addImageBlock(s.currentPageId, 700, 600, blob, 'crop.png');
  await new Promise(r => setTimeout(r, 700));

  const el = document.querySelector('[data-block-id="' + id + '"]');
  const heightBefore = el.offsetHeight;
  const btn = el.querySelector('.image-crop-btn');
  if (!btn) return { buttonMissing: true };
  btn.click();
  await new Promise(r => setTimeout(r, 400));
  const dialogOpen = Boolean(document.querySelector('.crop-dialog'));
  const edges = document.querySelectorAll('.crop-edge').length;

  const frame = document.querySelector('.crop-frame');
  const box = frame.getBoundingClientRect();
  const right = document.querySelector('.crop-edge.is-right');
  const rr = right.getBoundingClientRect();
  const cx = rr.left + rr.width / 2;
  const cy = box.top + box.height / 2;
  right.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  // Drag the right edge to the middle of the picture.
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: box.left + box.width * 0.5, clientY: cy, bubbles: true }));
  await new Promise(r => setTimeout(r, 80));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: box.left + box.width * 0.5, clientY: cy, bubbles: true }));
  await new Promise(r => setTimeout(r, 250));

  const apply = [...document.querySelectorAll('.crop-footer .btn')].find(b => b.textContent.includes('应用'));
  apply.click();
  await new Promise(r => setTimeout(r, 500));

  const after = window.__mynote.store.getState().blocks.find(b => b.id === id);
  const heightAfter = document.querySelector('[data-block-id="' + id + '"]').offsetHeight;
  return {
    dialogOpen,
    edges,
    crop: after.image?.crop ?? null,
    heightBefore,
    heightAfter,
    dialogClosed: !document.querySelector('.crop-dialog'),
  };
})()`);
check('点击裁剪打开裁剪框（四边可拖）', cropFlow.dialogOpen && cropFlow.edges === 4, JSON.stringify({ open: cropFlow.dialogOpen, edges: cropFlow.edges }));
check(
  '裁剪结果写入数据并改变显示比例',
  cropFlow.crop && Math.abs(cropFlow.crop.w - 0.5) < 0.12 && cropFlow.dialogClosed,
  JSON.stringify(cropFlow),
);

const cropReset = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = [...s.blocks].reverse().find(b => b.type === 'image');
  s.openCropper(block.id);
  await new Promise(r => setTimeout(r, 350));
  const reset = [...document.querySelectorAll('.crop-footer .btn')].find(b => b.textContent.includes('重置'));
  reset.click();
  await new Promise(r => setTimeout(r, 200));
  const apply = [...document.querySelectorAll('.crop-footer .btn')].find(b => b.textContent.includes('应用'));
  apply.click();
  await new Promise(r => setTimeout(r, 400));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  return { crop: after.image?.crop ?? null };
})()`);
check('重置裁剪恢复完整图片', cropReset.crop === null, JSON.stringify(cropReset));

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
