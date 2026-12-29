/**
 * Block controls: height dragging, right-click menu, arrow-key nudging.
 *
 * Usage: node tools/e2e-block-controls.mjs [url]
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

/* ---------------- height drag ---------------- */
const heightDrag = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 250));
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const before = el.offsetHeight;
  const grip = el.querySelector('.resize-edge-bottom');
  if (!grip) return { missing: true };
  const r = grip.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  grip.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx, clientY: cy + 90, bubbles: true }));
  await new Promise(res => setTimeout(res, 60));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx, clientY: cy + 90, bubbles: true }));
  await new Promise(res => setTimeout(res, 350));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  const domHeight = document.querySelector('[data-block-id="' + block.id + '"]').offsetHeight;
  return { before, afterHeight: after.height, domHeight };
})()`);
check(
  '拖底部边缘可把块拉高',
  !heightDrag.missing && heightDrag.domHeight > heightDrag.before + 60,
  JSON.stringify(heightDrag),
);

/* Content still wins over a too-small pinned height. */
const shrink = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.resizeBlockHeight(block.id, 10);
  await new Promise(r => setTimeout(r, 300));
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  return { domHeight: el.offsetHeight, cssMinHeight: getComputedStyle(el).minHeight };
})()`);
check('高度是 min-height：设得过小也不会截断内容', shrink.domHeight > 60, JSON.stringify(shrink));

/* ---------------- context menu ---------------- */
const menu = await evaluate(`(async () => {
  const el = document.querySelector('.block');
  const body = el.querySelector('.block-body');
  const bodyRect = body.getBoundingClientRect();
  body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: bodyRect.left + 20, clientY: bodyRect.top + 20 }));
  await new Promise(res => setTimeout(res, 200));
  const fromBody = Boolean(document.querySelector('.block-menu'));
  const bar = el.querySelector('.move-bar');
  const r = bar.getBoundingClientRect();
  bar.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + r.height / 2 }));
  await new Promise(res => setTimeout(res, 250));
  const menuEl = document.querySelector('.block-menu');
  return {
    fromBody,
    open: Boolean(menuEl),
    items: menuEl ? [...menuEl.querySelectorAll('.menu-item')].map(b => b.textContent.trim()) : [],
  };
})()`);
check('框内正文右键不弹出块菜单', menu.fromBody === false, JSON.stringify(menu));
check(
  '右键框头弹出菜单',
  menu.open && menu.items.length === 4 && menu.items.includes('移到顶层') && menu.items.includes('移到底层'),
  JSON.stringify(menu),
);

const layering = await evaluate(`(async () => {
  const el = document.querySelector('.block');
  const id = el.dataset.blockId;
  const before = window.__mynote.store.getState().blocks.find(b => b.id === id).z;
  const toBack = [...document.querySelectorAll('.block-menu .menu-item')].find(b => b.textContent.includes('移到底层'));
  toBack.click();
  await new Promise(res => setTimeout(res, 350));
  const s = window.__mynote.store.getState();
  const after = s.blocks.find(b => b.id === id).z;
  const minZ = Math.min(...s.blocks.filter(b => b.pageId === s.currentPageId).map(b => b.z));
  return { before, after, minZ, menuClosed: !document.querySelector('.block-menu') };
})()`);
check(
  '“移到底层”生效且菜单关闭',
  layering.after === layering.minZ && layering.after < layering.before && layering.menuClosed,
  JSON.stringify(layering),
);

/* ---------------- arrow-key nudging ---------------- */
const nudged = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId)[0];
  s.selectBlock(block.id, false);
  document.body.focus();
  await new Promise(r => setTimeout(r, 150));
  const start = { x: window.__mynote.store.getState().blocks.find(b => b.id === block.id).x,
                  y: window.__mynote.store.getState().blocks.find(b => b.id === block.id).y };

  const send = (key, shift) => window.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: shift, bubbles: true, cancelable: true }));
  send('ArrowRight', false);
  send('ArrowRight', false);
  send('ArrowDown', false);
  send('ArrowRight', true);
  await new Promise(r => setTimeout(r, 300));
  const now = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  return { start, now: { x: now.x, y: now.y } };
})()`);
check(
  '方向键微调 1px，Shift 加速到 10px',
  nudged.now.x === nudged.start.x + 12 && nudged.now.y === nudged.start.y + 1,
  JSON.stringify(nudged),
);

const arrowInText = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const before = window.__mynote.store.getState().blocks.find(b => b.id === block.id).x;
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 200));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id).x;
  return { before, after };
})()`);
check(
  '在文本里按方向键不会移动块',
  arrowInText.after === arrowInText.before,
  JSON.stringify(arrowInText),
);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
