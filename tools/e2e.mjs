/**
 * End-to-end smoke test driven over the Chrome DevTools Protocol.
 * Verifies the canvas double-click flow, rich text persistence in IndexedDB,
 * page reload durability and the global search jump.
 *
 * Usage: node tools/e2e.mjs [url]
 */
const port = Number(process.env.CDP_PORT || 9333);
const url = process.argv[2] || 'http://127.0.0.1:5173/';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
if (!target) throw new Error('no page target');

const ws = new WebSocket(target.webSocketDebuggerUrl);
const pending = new Map();
const errors = [];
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
    errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  }
});

await new Promise((r) => ws.addEventListener('open', r, { once: true }));

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  }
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

async function waitFor(expression, timeout = 10000, label = expression) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return true;
    await sleep(120);
  }
  throw new Error(`timeout waiting for: ${label}`);
}

async function doubleClick(x, y) {
  for (const count of [1, 2]) {
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y, button: 'left', clickCount: count,
    });
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y, button: 'left', clickCount: count,
    });
  }
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 1560, height: 940, deviceScaleFactor: 1, mobile: false,
});

/* Fresh state. */
await send('Page.navigate', { url });
await sleep(1200);
await evaluate(`indexedDB.deleteDatabase('xingyuenote'); localStorage.clear();`);
await sleep(300);
await reloadAndWait();
await waitFor(`!!document.querySelector('.canvas-surface')`, 15000, 'canvas surface');
await sleep(500);

const before = await evaluate(`document.querySelectorAll('.block').length`);
check('示例数据加载', before >= 5, `${before} 个内容块`);

/* Locate a truly empty spot on the canvas surface, inside the viewport. */
const spot = await evaluate(`(() => {
  const surface = document.querySelector('.canvas-surface');
  const r = surface.getBoundingClientRect();
  const maxY = Math.min(r.bottom - 20, window.innerHeight - 50);
  const maxX = Math.min(r.right - 20, r.left + 420);
  for (let y = maxY; y > r.top + 40; y -= 16) {
    for (let x = r.left + 40; x < maxX; x += 16) {
      const el = document.elementFromPoint(x, y);
      if (el && el.classList.contains('canvas-surface')) return { x, y };
    }
  }
  return null;
})()`);
check('找到画布空白区域', Boolean(spot), spot ? `${spot.x},${spot.y}` : '');

if (!spot) {
  console.log(results);
  process.exit(1);
}

/* A single click on empty canvas drops a caret and creates a text box. */
await send('Input.dispatchMouseEvent', {
  type: 'mouseMoved', x: spot.x, y: spot.y, button: 'none', buttons: 0,
});
await send('Input.dispatchMouseEvent', {
  type: 'mousePressed', x: spot.x, y: spot.y, button: 'left', buttons: 1, clickCount: 1,
});
await send('Input.dispatchMouseEvent', {
  type: 'mouseReleased', x: spot.x, y: spot.y, button: 'left', buttons: 0, clickCount: 1,
});
await sleep(500);
const afterAdd = await evaluate(`document.querySelectorAll('.block').length`);
check('单击空白处新建内容块', afterAdd === before + 1, `${before} → ${afterAdd}`);

const focused = await evaluate(
  `document.activeElement?.classList.contains('block-editable') ?? false`,
);
check('新块自动获得焦点', focused === true);

/* Type into it. */
await send('Input.insertText', { text: '端到端测试段落 E2E-CONTENT' });
await sleep(500);
const typed = await evaluate(
  `[...document.querySelectorAll('.block-editable')].some(el => el.textContent.includes('E2E-CONTENT'))`,
);
check('文本写入内容块', typed === true);

/* Apply bold through the ribbon (select all inside the block first). */
await send('Input.dispatchKeyEvent', {
  type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65,
});
await send('Input.dispatchKeyEvent', {
  type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65,
});
await evaluate(
  `[...document.querySelectorAll('.ribbon-btn')].find(b => (b.title || '').includes('加粗'))?.click()`,
);
await sleep(300);
const boldOk = await evaluate(
  `/<(b|strong)|font-weight/.test(document.activeElement?.innerHTML ?? '')`,
);
check('工具栏加粗生效', boldOk === true);

/* Wait for the debounced IndexedDB flush, then reload. */
await sleep(900);
await reloadAndWait();
await waitFor(`!!document.querySelector('.canvas-surface')`, 15000, 'canvas after reload');
await sleep(600);

const persisted = await evaluate(
  `[...document.querySelectorAll('.block-editable')].some(el => el.textContent.includes('E2E-CONTENT'))`,
);
check('刷新后内容仍在（IndexedDB 持久化）', persisted === true);

const boldPersisted = await evaluate(
  `[...document.querySelectorAll('.block-editable')].some(el => /<(b|strong)|font-weight/.test(el.innerHTML) && el.textContent.includes('E2E-CONTENT'))`,
);
check('刷新后格式仍在', boldPersisted === true);

/* Search finds the new content and jumps to it. */
await evaluate(`window.__mynote.store.getState().toggleSearch(true)`);
await sleep(300);
await evaluate(`(() => {
  const input = document.querySelector('.search-input-row input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, 'E2E-CONTENT');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
await sleep(500);
const hitCount = await evaluate(`document.querySelectorAll('.search-result').length`);
check('搜索命中新内容', hitCount >= 1, `${hitCount} 条结果`);

const flashed = await evaluate(`(async () => {
  document.querySelector('.search-result')?.click();
  await new Promise(r => setTimeout(r, 400));
  return !!document.querySelector('.block.is-flash');
})()`);
check('搜索结果跳转并高亮目标块', flashed === true);

const runtimeErrors = errors.filter((e) => !/ResizeObserver/.test(e));
check('无运行时异常', runtimeErrors.length === 0, runtimeErrors.slice(0, 3).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
