/**
 * Polish pass: to-do inheritance on Enter, quieter move bar, empty boxes with
 * no resize chrome, corner resize, clipboard for blocks, right-edge clamping.
 *
 * Usage: node tools/e2e-polish.mjs [url]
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

/* ---------------- move bar is quiet ---------------- */
const quietBar = await evaluate(`(() => {
  const bar = document.querySelector('.block .move-bar');
  if (!bar) return { missing: true };
  const cs = getComputedStyle(bar);
  return { background: cs.backgroundColor, hasGrip: Boolean(bar.querySelector('.move-bar-grip')) };
})()`);
check(
  '移动条不再有蓝色背景',
  quietBar.background === 'rgba(0, 0, 0, 0)' || quietBar.background === 'transparent',
  JSON.stringify(quietBar),
);

/* ---------------- empty box has no resize chrome ---------------- */
const emptyChrome = await evaluate(`(async () => {
  const surface = document.querySelector('.canvas-surface');
  const r = surface.getBoundingClientRect();
  let spot = null;
  for (let y = Math.min(r.bottom, innerHeight) - 80; y > r.top + 140 && !spot; y -= 18) {
    for (let x = r.left + 60; x < Math.min(r.right, innerWidth) - 60; x += 36) {
      const el = document.elementFromPoint(x, y);
      if (el && el.classList.contains('canvas-surface')) { spot = { x, y }; break; }
    }
  }
  surface.dispatchEvent(new PointerEvent('pointerdown', { clientX: spot.x, clientY: spot.y, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: spot.x, clientY: spot.y, bubbles: true }));
  await new Promise(res => setTimeout(res, 400));
  const el = document.activeElement?.closest('[data-block-id]');
  if (!el) return { missing: true };
  return {
    empty: el.classList.contains('is-empty'),
    edges: el.querySelectorAll('.resize-edge, .resize-edge-bottom, .resize-corner').length,
    edgeVisible: [...el.querySelectorAll('.resize-edge, .resize-edge-bottom, .resize-corner')]
      .some(n => getComputedStyle(n).display !== 'none'),
  };
})()`);
check(
  '空框不显示任何伸缩手柄',
  emptyChrome.empty && emptyChrome.edges === 0,
  JSON.stringify(emptyChrome),
);

/* ---------------- to-do: Enter starts another to-do ---------------- */
const todoEnter = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.updateBlock(block.id, { html: '<div><span class="todo" data-checked="false"></span>第一件事</div>' });
  await new Promise(r => setTimeout(r, 400));

  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  const first = el.querySelector('.todo');
  const range = document.createRange();
  range.setStartAfter(first.nextSibling ?? first);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 150));

  const before = el.querySelectorAll('.todo').length;
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 450));
  const host = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  return { before, after: host.querySelectorAll('.todo').length };
})()`);
check('待办行回车后新行也是待办', todoEnter.after > todoEnter.before, JSON.stringify(todoEnter));

/* ---------------- corner resize ---------------- */
const corner = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 300));
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const handle = el.querySelector('.resize-corner');
  if (!handle) return { missing: true };
  const before = { w: el.offsetWidth, h: el.offsetHeight };
  const r = handle.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 70, clientY: cy + 50, bubbles: true }));
  await new Promise(res => setTimeout(res, 80));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 70, clientY: cy + 50, bubbles: true }));
  await new Promise(res => setTimeout(res, 400));
  const after = document.querySelector('[data-block-id="' + block.id + '"]');
  return { before, after: { w: after.offsetWidth, h: after.offsetHeight } };
})()`);
check(
  '右下角手柄同时改变宽高',
  !corner.missing &&
    corner.after.w > corner.before.w + 50 &&
    corner.after.h > corner.before.h + 30,
  JSON.stringify(corner),
);

/* ---------------- clipboard for picked boxes ---------------- */
const clipboard = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const page = s.blocks.filter(b => b.pageId === s.currentPageId);
  const target = page.find(b => b.type === 'text');
  s.selectBlock(target.id, false);
  // Caret inside the box but nothing selected: Ctrl+C must take the box.
  const el = document.querySelector('[data-block-id="' + target.id + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 250));

  const before = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId).length;
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 250));
  const copied = window.__mynote.store.getState().clipboard.length;

  // The caret is still inside the box: Ctrl+V must still paste the box.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 450));
  const after = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId).length;
  return { copied, before, after, source: window.__mynote.store.getState().clipboardSource };
})()`);
check(
  '焦点还在框内时 Ctrl+V 也能粘贴块',
  clipboard.copied === 1 && clipboard.after === clipboard.before + 1,
  JSON.stringify(clipboard),
);

/* After a native text copy, Ctrl+V must go back to the browser. */
const textPaste = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.selectBlock(block.id, false);
  s.copySelection();
  await new Promise(r => setTimeout(r, 200));
  const sourceAfterBlockCopy = window.__mynote.store.getState().clipboardSource;

  // Simulate the browser firing a copy event for a text selection.
  document.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
  await new Promise(r => setTimeout(r, 200));
  const sourceAfterTextCopy = window.__mynote.store.getState().clipboardSource;

  const before = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId).length;
  const evt = new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true });
  window.dispatchEvent(evt);
  await new Promise(r => setTimeout(r, 350));
  const after = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId).length;
  return { sourceAfterBlockCopy, sourceAfterTextCopy, before, after, prevented: evt.defaultPrevented };
})()`);
check(
  '复制过文字后 Ctrl+V 交还浏览器',
  textPaste.sourceAfterBlockCopy === 'blocks' &&
    textPaste.sourceAfterTextCopy === 'text' &&
    textPaste.after === textPaste.before &&
    !textPaste.prevented,
  JSON.stringify(textPaste),
);

/* Selecting text inside the box must still copy text, not the box. */
const textCopy = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.updateBlock(block.id, { html: '<p>这是一段用来测试复制的中文文字</p>' });
  s.selectBlock(block.id, false);
  window.__mynote.store.getState().copySelection();
  await new Promise(r => setTimeout(r, 450));
  const before = window.__mynote.store.getState().clipboard.length;

  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  const textNode = el.querySelector('p')?.firstChild;
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return { skip: true, why: 'no text node' };
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, Math.min(4, (textNode.nodeValue ?? '').length));
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 250));

  const evt = new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true });
  const selectedText = window.getSelection()?.toString() ?? '';
  const activeIsEditor = document.activeElement?.isContentEditable === true;
  window.dispatchEvent(evt);
  await new Promise(r => setTimeout(r, 250));
  return {
    before,
    after: window.__mynote.store.getState().clipboard.length,
    defaultPrevented: evt.defaultPrevented,
    selectedText,
    activeIsEditor,
  };
})()`);
check(
  '选中文字时 Ctrl+C 交给浏览器原生复制',
  textCopy.skip || (!textCopy.defaultPrevented && textCopy.after === textCopy.before),
  JSON.stringify(textCopy),
);

const cut = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const page = s.blocks.filter(b => b.pageId === s.currentPageId);
  const target = page[page.length - 1];
  s.selectBlock(target.id, false);
  document.body.focus();
  await new Promise(r => setTimeout(r, 200));
  const before = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId).length;
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', ctrlKey: true, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 450));
  const state = window.__mynote.store.getState();
  return {
    before,
    after: state.blocks.filter(b => b.pageId === s.currentPageId).length,
    clipboard: state.clipboard.length,
  };
})()`);
check(
  'Ctrl+X 剪切块',
  cut.after === cut.before - 1 && cut.clipboard === 1,
  JSON.stringify(cut),
);

/* ---------------- picture: four corner grips ---------------- */
const imageCorners = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const canvas = document.createElement('canvas');
  canvas.width = 200; canvas.height = 100;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0078d4'; ctx.fillRect(0, 0, 200, 100);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  const id = await s.addImageBlock(s.currentPageId, 700, 120, blob, 'corners.png');
  await new Promise(r => setTimeout(r, 800));
  window.__mynote.store.getState().selectBlock(id, false);
  await new Promise(r => setTimeout(r, 400));

  const el = document.querySelector('[data-block-id="' + id + '"]');
  const corners = [...el.querySelectorAll('.resize-corner')];
  const classes = corners.map(c => c.className.replace('resize-corner', '').trim());
  const rect = el.getBoundingClientRect();
  const hit = (x, y) => { const n = document.elementFromPoint(x, y); return n ? n.className : null; };

  return {
    count: corners.length,
    classes,
    hitTopLeft: hit(rect.left + 2, rect.top + 2),
    hitTopRight: hit(rect.right - 2, rect.top + 2),
    hitBottomLeft: hit(rect.left + 2, rect.bottom - 2),
    hitBottomRight: hit(rect.right - 2, rect.bottom - 2),
  };
})()`);
check(
  '图片块四个角都有缩放手柄',
  imageCorners.count === 4 &&
    ['is-se', 'is-nw', 'is-ne', 'is-sw'].every((c) => imageCorners.classes.includes(c)),
  JSON.stringify(imageCorners),
);
check(
  '四个角都能命中手柄',
  ['hitTopLeft', 'hitTopRight', 'hitBottomLeft', 'hitBottomRight'].every((k) =>
    String(imageCorners[k]).includes('resize-corner'),
  ),
  JSON.stringify(imageCorners),
);

const imageCornerDrag = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = [...s.blocks].reverse().find(b => b.type === 'image');
  window.__mynote.store.getState().selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 350));

  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const nw = el.querySelector('.resize-corner.is-nw');
  const r = nw.getBoundingClientRect();
  const before = { x: block.x, w: el.offsetWidth, h: el.offsetHeight };

  nw.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + 8, clientY: r.top + 8, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left - 32, clientY: r.top - 16, bubbles: true }));
  await new Promise(res => setTimeout(res, 120));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: r.left - 32, clientY: r.top - 16, bubbles: true }));
  await new Promise(res => setTimeout(res, 450));

  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  const afterEl = document.querySelector('[data-block-id="' + block.id + '"]');
  const ratioBefore = before.h / before.w;
  const ratioAfter = afterEl.offsetHeight / afterEl.offsetWidth;
  return {
    before,
    after: { x: after.x, w: afterEl.offsetWidth, h: afterEl.offsetHeight },
    ratioBefore: Number(ratioBefore.toFixed(2)),
    ratioAfter: Number(ratioAfter.toFixed(2)),
  };
})()`);
check(
  '拖左上角放大图片且保持比例',
  imageCornerDrag.after.w > imageCornerDrag.before.w &&
    imageCornerDrag.after.x < imageCornerDrag.before.x &&
    Math.abs(imageCornerDrag.ratioAfter - imageCornerDrag.ratioBefore) < 0.05,
  JSON.stringify(imageCornerDrag),
);

/* ---------------- block background from the right-click menu ---------------- */
const blockBg = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 250));
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const bar = el.querySelector('.move-bar');
  const r = bar.getBoundingClientRect();
  bar.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + r.height / 2 }));
  await new Promise(r => setTimeout(r, 350));

  const swatches = [...document.querySelectorAll('.block-menu .menu-swatch')];
  if (swatches.length === 0) return { swatches: 0 };
  swatches[1].click();
  await new Promise(r => setTimeout(r, 450));

  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  const dom = document.querySelector('[data-block-id="' + block.id + '"]');
  return {
    swatches: swatches.length,
    saved: after.bg,
    className: dom.className.includes('block-bg-'),
    background: getComputedStyle(dom).backgroundColor,
  };
})()`);
check(
  '右键菜单可以给块设置底色',
  blockBg.swatches === 5 && blockBg.saved === 'accent' && blockBg.className,
  JSON.stringify(blockBg),
);

const blockBgClear = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.bg)[0];
  if (!block) return { skip: true };
  s.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 250));
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const bar = el.querySelector('.move-bar');
  const r = bar.getBoundingClientRect();
  bar.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + r.height / 2 }));
  await new Promise(r => setTimeout(r, 350));
  const swatches = [...document.querySelectorAll('.block-menu .menu-swatch')];
  swatches[0].click();
  await new Promise(r => setTimeout(r, 400));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  return { bg: after.bg };
})()`);
check('选“无底色”可以清除背景', blockBgClear.skip || blockBgClear.bg === null, JSON.stringify(blockBgClear));

/* ---------------- clicking near the right edge must not widen the page ---------------- */const rightEdge = await evaluate(`(async () => {
  const scroller = document.querySelector('.canvas-scroll');
  const surface = document.querySelector('.canvas-surface');
  const beforeWidth = surface.offsetWidth;
  const rect = surface.getBoundingClientRect();
  const x = rect.left + rect.width - 40;
  const y = rect.top + 420;
  surface.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, bubbles: true }));
  await new Promise(r => setTimeout(r, 500));
  const afterWidth = document.querySelector('.canvas-surface').offsetWidth;
  const afterRect = document.querySelector('.canvas-surface').getBoundingClientRect();
  return {
    beforeWidth,
    afterWidth,
    grew: afterWidth > beforeWidth + 4,
    leftShifted: Math.abs(afterRect.left - rect.left) > 2,
    scrollWidth: document.querySelector('.canvas-zoomer').scrollWidth,
  };
})()`);
check(
  '靠右点击不会把页面撑宽',
  !rightEdge.grew,
  JSON.stringify(rightEdge),
);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
