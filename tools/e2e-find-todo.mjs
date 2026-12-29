/**
 * To-do checkboxes and page-level find & replace.
 *
 * Usage: node tools/e2e-find-todo.mjs [url]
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

/* ---------------- to-do checkbox ---------------- */
const todoInsert = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const btn = [...document.querySelectorAll('.ribbon-btn')].find(b => (b.title || '').includes('待办'));
  if (!btn) return { buttonMissing: true };
  btn.click();
  await new Promise(r => setTimeout(r, 400));
  const box = document.querySelector('.block-editable .todo');
  return {
    present: Boolean(box),
    checked: box?.getAttribute('data-checked') ?? null,
    saved: window.__mynote.store.getState().blocks.find(b => b.id === block.id).html.includes('class="todo"'),
  };
})()`);
check(
  '工具栏插入待办勾选框',
  todoInsert.present && todoInsert.checked === 'false' && todoInsert.saved,
  JSON.stringify(todoInsert),
);

const todoToggle = await evaluate(`(async () => {
  const box = document.querySelector('.block-editable .todo');
  if (!box) return { missing: true };
  box.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 350));
  const after = document.querySelector('.block-editable .todo');
  const s = window.__mynote.store.getState();
  const host = after?.closest('[data-block-id]');
  const html = s.blocks.find(b => b.id === host.dataset.blockId).html;
  return { checked: after?.getAttribute('data-checked'), persisted: html.includes('data-checked="true"') };
})()`);
check(
  '点击可勾选且状态被保存',
  todoToggle.checked === 'true' && todoToggle.persisted,
  JSON.stringify(todoToggle),
);

/* ---------------- find ---------------- */
const findOpen = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  s.toggleFind(true);
  await new Promise(r => setTimeout(r, 300));
  return Boolean(document.querySelector('.find-bar'));
})()`);
check('Ctrl+F 打开查找栏', findOpen === true);

const found = await evaluate(`(async () => {
  const input = document.querySelector('.find-field input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '内容');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 500));
  const count = document.querySelector('.find-count')?.textContent ?? '';
  const highlights = typeof CSS !== 'undefined' && CSS.highlights
    ? (CSS.highlights.get('mynote-find')?.size ?? 0) + (CSS.highlights.get('mynote-find-active')?.size ?? 0)
    : -1;
  return { count, highlights };
})()`);
check(
  '查找命中并高亮',
  /^\d+ \/ [2-9]\d*$/.test(found.count.trim()) && found.highlights > 1,
  JSON.stringify(found),
);

const stepped = await evaluate(`(async () => {
  const before = document.querySelector('.find-count')?.textContent ?? '';
  const next = [...document.querySelectorAll('.find-bar .icon-btn')].find(b => b.title === '下一个');
  next?.click();
  await new Promise(r => setTimeout(r, 350));
  return { before, after: document.querySelector('.find-count')?.textContent ?? '' };
})()`);
check('可以跳到下一个匹配', stepped.before !== stepped.after, JSON.stringify(stepped));

/* ---------------- replace ---------------- */
const replaced = await evaluate(`(async () => {
  const inputs = document.querySelectorAll('.find-field input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(inputs[1], 'CONTENT');
  inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 250));

  const htmlBefore = window.__mynote.store.getState().blocks
    .filter(b => b.pageId === window.__mynote.store.getState().currentPageId)
    .map(b => b.html).join('');
  const beforeCount = (htmlBefore.match(/内容/g) ?? []).length;

  const replaceBtn = [...document.querySelectorAll('.find-bar .btn')].find(b => b.textContent.trim() === '替换');
  replaceBtn?.click();
  await new Promise(r => setTimeout(r, 600));
  const htmlAfter = window.__mynote.store.getState().blocks
    .filter(b => b.pageId === window.__mynote.store.getState().currentPageId)
    .map(b => b.html).join('');
  const afterCount = (htmlAfter.match(/内容/g) ?? []).length;
  return {
    beforeCount,
    afterCount,
    replacedOne: beforeCount >= 2 && afterCount === beforeCount - 1 && htmlAfter.includes('CONTENT'),
  };
})()`);
check('替换单个匹配（只减一个）', replaced.replacedOne, JSON.stringify(replaced));

const replacedAll = await evaluate(`(async () => {
  const replaceAllBtn = [...document.querySelectorAll('.find-bar .btn')].find(b => b.textContent.trim() === '全部替换');
  replaceAllBtn?.click();
  await new Promise(r => setTimeout(r, 900));
  const html = window.__mynote.store.getState().blocks
    .filter(b => b.pageId === window.__mynote.store.getState().currentPageId)
    .map(b => b.html).join('');
  return { remaining: (html.match(/内容/g) ?? []).length, hasNew: html.includes('CONTENT') };
})()`);
check('全部替换后无残留', replacedAll.remaining === 0 && replacedAll.hasNew, JSON.stringify(replacedAll));

const closed = await evaluate(`(async () => {
  window.__mynote.store.getState().toggleFind(false);
  await new Promise(r => setTimeout(r, 250));
  return {
    barGone: !document.querySelector('.find-bar'),
    highlightsCleared: typeof CSS === 'undefined' || !CSS.highlights || !CSS.highlights.get('mynote-find'),
  };
})()`);
check('关闭查找栏并清除高亮', closed.barGone && closed.highlightsCleared !== false, JSON.stringify(closed));

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
