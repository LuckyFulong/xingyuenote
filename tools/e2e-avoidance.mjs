/**
 * Auto-avoidance: a box that grows pushes the boxes under it down instead of
 * overlapping them.
 *
 * Usage: node tools/e2e-avoidance.mjs [url]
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

/* Pick two boxes that are stacked in the same column. */
const pair = await api(`
  const page = s.blocks.filter(b => b.pageId === s.currentPageId);
  const sorted = [...page].sort((a, b) => a.y - b.y);
  for (const top of sorted) {
    for (const other of sorted) {
      if (other.id === top.id || other.y <= top.y) continue;
      const overlap = Math.min(top.x + top.width, other.x + other.width) - Math.max(top.x, other.x);
      if (overlap > Math.min(top.width, other.width) * 0.5) {
        return { top: { id: top.id, y: top.y }, below: { id: other.id, y: other.y } };
      }
    }
  }
  return null;
`);
check('找到一对上下相邻的块', Boolean(pair), JSON.stringify(pair));

/* Grow the top one; the one below must move down. */
const grown = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const top = s.blocks.find(b => b.id === '${pair.top.id}');
  const below = s.blocks.find(b => b.id === '${pair.below.id}');
  const beforeTopH = document.querySelector('[data-block-id="${pair.top.id}"]').offsetHeight;
  const beforeBelowY = below.y;

  const filler = Array.from({ length: 26 }, (_, i) => '<p>自动避让测试第 ' + (i + 1) + ' 行</p>').join('');
  s.updateBlock(top.id, { html: filler });
  await new Promise(r => setTimeout(r, 1100));

  const after = window.__mynote.store.getState();
  const topEl = document.querySelector('[data-block-id="${pair.top.id}"]');
  const belowEl = document.querySelector('[data-block-id="${pair.below.id}"]');
  const belowNow = after.blocks.find(b => b.id === '${pair.below.id}');
  return {
    beforeTopH,
    afterTopH: topEl.offsetHeight,
    beforeBelowY,
    afterBelowY: belowNow.y,
    gap: Math.round(belowEl.offsetTop - (topEl.offsetTop + topEl.offsetHeight)),
  };
})()`);
check('上方块确实变高了', grown.afterTopH > grown.beforeTopH + 50, `${grown.beforeTopH} → ${grown.afterTopH}`);
check('下方块被自动推开', grown.afterBelowY > grown.beforeBelowY, `y ${grown.beforeBelowY} → ${grown.afterBelowY}`);
check('两者保持固定间距', Math.abs(grown.gap - 14) <= 3, `${grown.gap}px`);

/* A box beside it (no horizontal overlap) must not be touched. */
const aside = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const top = s.blocks.find(b => b.id === '${pair.top.id}');
  const page = s.blocks.filter(b => b.pageId === s.currentPageId);
  const side = page.find(b => {
    if (b.id === top.id) return false;
    const overlap = Math.min(top.x + top.width, b.x + b.width) - Math.max(top.x, b.x);
    return overlap <= 0 && b.y > top.y;
  });
  if (!side) return { skip: true };
  const before = side.y;
  const longer = '<p>' + '再加长的一段内容。'.repeat(60) + '</p>';
  s.updateBlock(top.id, { html: longer });
  await new Promise(r => setTimeout(r, 1100));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === side.id);
  return { before, after: after.y, skip: false };
})()`);
check(
  '水平不相交的块不受影响',
  aside.skip || aside.after === aside.before,
  JSON.stringify(aside),
);

/* Typing into a box triggers the same rule. */
const typedStart = await evaluate(`(() => {
  const s = window.__mynote.store.getState();
  const page = s.blocks.filter(b => b.pageId === s.currentPageId).sort((a, b) => a.y - b.y);
  const top = page[0];
  const below = page.find(b => b.y > top.y && b.x < top.x + top.width && b.x + b.width > top.x);
  if (!below) return { skip: true };
  const el = document.querySelector('[data-block-id="' + top.id + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  window.__avoidCtx = { belowId: below.id, before: below.y, htmlLen: el.innerHTML.length };
  return { skip: false, belowId: below.id, before: below.y };
})()`);

if (!typedStart.skip) {
  const filler = '\n' + Array.from({ length: 18 }, (_, i) => `新增行 ${i + 1}`).join('\n');
  await send('Input.insertText', { text: filler });
  await sleep(1400);
}
const typed = await evaluate(`(() => {
  const ctx = window.__avoidCtx;
  if (!ctx) return { skip: true };
  const after = window.__mynote.store.getState().blocks.find(b => b.id === ctx.belowId);
  return { before: ctx.before, after: after.y };
})()`);
check('实际输入时也会触发避让', typed.skip || typed.after > typed.before, JSON.stringify(typed));

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
