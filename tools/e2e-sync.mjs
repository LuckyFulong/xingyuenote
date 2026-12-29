/**
 * Verifies the cross-tab conflict banner: a write in tab B must surface a
 * warning in tab A instead of silently overwriting it.
 *
 * Usage: node tools/e2e-sync.mjs [url]
 */
const port = Number(process.env.CDP_PORT || 9333);
const url = process.argv[2] || 'http://127.0.0.1:5173/';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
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
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  };
  return { ws, send, evaluate };
}

/* Tab A: reuse whatever page is already open. */
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const first = list.find((t) => t.type === 'page');
const tabA = await connect(first.webSocketDebuggerUrl);
await tabA.send('Page.enable');
await tabA.send('Runtime.enable');
await tabA.send('Page.navigate', { url });
await sleep(1800);

/* Tab B: a brand new page target. */
const created = await (
  await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
).json();
await sleep(1800);
const tabB = await connect(created.webSocketDebuggerUrl);
await tabB.send('Runtime.enable');

const readyA = await tabA.evaluate(`!!window.__mynote && !!document.querySelector('.app-shell')`);
const readyB = await tabB.evaluate(`!!window.__mynote && !!document.querySelector('.app-shell')`);
check('两个标签页都加载完成', readyA && readyB, `A=${readyA} B=${readyB}`);

check(
  '标签页 A 初始没有冲突提示',
  (await tabA.evaluate(`!document.querySelector('.conflict-banner')`)) === true,
);

/* Tab B writes, which should be announced to A. */
await tabB.evaluate(`(() => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.pageId === s.currentPageId);
  s.updateBlock(block.id, { html: '<p>来自另一个标签页的修改</p>' });
  return true;
})()`);
await sleep(1600);

const bannerA = await tabA.evaluate(`(() => {
  const el = document.querySelector('.conflict-banner');
  return el ? el.textContent.trim().slice(0, 40) : null;
})()`);
check('标签页 A 收到冲突提示', Boolean(bannerA), bannerA ?? '未出现');

const dismissed = await tabA.evaluate(`(async () => {
  document.querySelector('.conflict-close')?.click();
  await new Promise(r => setTimeout(r, 200));
  return !document.querySelector('.conflict-banner');
})()`);
check('冲突提示可关闭', dismissed === true);

/* Clean up the extra tab. */
await fetch(`http://127.0.0.1:${port}/json/close/${created.id}`);
tabA.ws.close();
tabB.ws.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length ? 1 : 0);
