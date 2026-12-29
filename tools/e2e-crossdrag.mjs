/**
 * Reproduces the reported case with REAL mouse input (not synthetic events):
 * caret parked inside block A, then drag block B by its move bar without
 * clicking anywhere else first.
 *
 * Usage: node tools/diag-crossdrag.mjs [url]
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
let seq = 0;

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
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

async function mouse(type, x, y, extra = {}) {
  await send('Input.dispatchMouseEvent', {
    type,
    x: Math.round(x),
    y: Math.round(y),
    button: 'left',
    buttons: type === 'mousePressed' || type === 'mouseMoved' ? 1 : 0,
    clickCount: 1,
    ...extra,
  });
}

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
await sleep(1200);
await evaluate(`indexedDB.deleteDatabase('xingyuenote'); localStorage.clear();`);
await sleep(400);
await reloadAndWait();
await sleep(1500);

/* Two neighbouring text blocks. */
const pair = await evaluate(`(() => {
  const s = window.__mynote.store.getState();
  const blocks = s.blocks
    .filter(b => b.pageId === s.currentPageId && b.type === 'text')
    .sort((a, b) => a.y - b.y)
    .slice(0, 2);
  const info = blocks.map(b => {
    const el = document.querySelector('[data-block-id="' + b.id + '"]');
    const r = el.getBoundingClientRect();
    const bar = el.querySelector('.move-bar').getBoundingClientRect();
    return { id: b.id, x: b.x, y: b.y, rect: { l: r.left, t: r.top, w: r.width, h: r.height }, bar: { l: bar.left, t: bar.top, w: bar.width, h: bar.height } };
  });
  return info;
})()`);
check('取到两个上下相邻的文本块', pair.length === 2, pair.map((p) => `${p.id.slice(-4)}@${p.y}`).join(' '));

const [A, B] = pair;

/* 1. Put the caret inside A with a real click. */
await mouse('mouseMoved', A.rect.l + 40, A.rect.t + 60);
await sleep(120);
await mouse('mousePressed', A.rect.l + 40, A.rect.t + 60);
await mouse('mouseReleased', A.rect.l + 40, A.rect.t + 60);
await sleep(300);

const focusedInA = await evaluate(`(() => {
  const el = document.activeElement;
  const host = el?.closest('[data-block-id]');
  return { tag: el?.tagName, block: host?.dataset.blockId ?? null, editable: Boolean(el?.isContentEditable) };
})()`);
check('光标位于块 A 内', focusedInA.editable === true && focusedInA.block === A.id, JSON.stringify(focusedInA));

/* 2. Move onto B's move bar WITHOUT clicking elsewhere first. */
const barX = B.bar.l + B.bar.w / 2;
const barY = B.bar.t + B.bar.h / 2;
await mouse('mouseMoved', B.bar.l + 30, B.bar.t + barY - B.bar.t);
await sleep(80);
await mouse('mouseMoved', barX, barY);
await sleep(200);

const hoverState = await evaluate(`(() => {
  const el = document.querySelector('[data-block-id="${B.id}"]');
  const bar = el.querySelector('.move-bar');
  const cs = getComputedStyle(bar);
  const hit = document.elementFromPoint(${Math.round(barX)}, ${Math.round(barY)});
  return {
    hover: el.matches(':hover'),
    barOpacity: cs.opacity,
    barPointerEvents: cs.pointerEvents,
    hitClass: hit ? hit.className.toString() : null,
    hitIsInB: hit ? Boolean(hit.closest('[data-block-id="${B.id}"]')) : false,
  };
})()`);
check(
  '鼠标移到 B 的移动条上时该条可见且可点',
  hoverState.hover && Number(hoverState.barOpacity) > 0.5 && hoverState.hitIsInB,
  JSON.stringify(hoverState),
);

/* 3. Drag B immediately, with the caret still inside A. */
const before = await evaluate(`window.__mynote.store.getState().blocks.find(b => b.id === '${B.id}').y`);
await mouse('mousePressed', barX, barY);
await sleep(60);
for (const dy of [10, 24, 40]) {
  await mouse('mouseMoved', barX + 12, barY + dy);
  await sleep(40);
}
await mouse('mouseReleased', barX + 12, barY + 40);
await sleep(400);

const after = await evaluate(`(() => {
  const b = window.__mynote.store.getState().blocks.find(x => x.id === '${B.id}');
  return { y: b.y, x: b.x };
})()`);
check(
  '焦点在 A 时也能直接拖动 B',
  Math.abs(after.y - before - 40) <= 10,
  `y ${before} → ${after.y}`,
);

/* 4. Clicking the bar without dragging should just select B. */
const selectOnly = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  s.clearSelection();
  await new Promise(r => setTimeout(r, 100));
  return window.__mynote.store.getState().selection.length;
})()`);
const barB = await evaluate(`(() => {
  const el = document.querySelector('[data-block-id="${B.id}"]');
  const r = el.querySelector('.move-bar').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`);
await mouse('mousePressed', barB.x, barB.y);
await mouse('mouseReleased', barB.x, barB.y);
await sleep(300);
const selectedB = await evaluate(
  `window.__mynote.store.getState().selection.includes('${B.id}')`,
);
check('点一下移动条即选中该块（未拖动）', selectOnly === 0 && selectedB === true);

/* 5. Single selection must not duplicate the action buttons. */
const dupBars = await evaluate(`(() => {
  return {
    selectionActions: document.querySelectorAll('.selection-actions').length,
    blockBars: [...document.querySelectorAll('.block .move-bar')].filter(b => Number(getComputedStyle(b).opacity) > 0.5).length,
  };
})()`);
check(
  '单选时不再出现重复的操作条',
  dupBars.selectionActions === 0,
  JSON.stringify(dupBars),
);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
