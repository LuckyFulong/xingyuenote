/**
 * Typing pass: click-to-type on blank canvas, self-removing empty boxes,
 * pasted URLs becoming links, link editing, and the section bar.
 *
 * Usage: node tools/e2e-typing.mjs [url]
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

async function mouse(type, x, y) {
  await send('Input.dispatchMouseEvent', {
    type, x: Math.round(x), y: Math.round(y), button: 'left',
    buttons: type === 'mousePressed' || type === 'mouseMoved' ? 1 : 0, clickCount: 1,
  });
}
async function clickAt(x, y) {
  await mouse('mouseMoved', x, y);
  await sleep(60);
  await mouse('mousePressed', x, y);
  await mouse('mouseReleased', x, y);
  await sleep(220);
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
await sleep(1000);
await evaluate(`indexedDB.deleteDatabase('xingyuenote'); localStorage.clear();`);
await sleep(400);
await reloadAndWait();
await sleep(1500);

const api = (code) => evaluate(`(() => { const s = window.__mynote.store.getState(); ${code} })()`);
const countBlocks = () =>
  api(`return s.blocks.filter(b => b.pageId === s.currentPageId).length`);

/* ---------------- click to type ---------------- */
const findBlankSpot = () => evaluate(`(() => {
  const surface = document.querySelector('.canvas-surface');
  const r = surface.getBoundingClientRect();
  const maxY = Math.min(r.bottom, window.innerHeight) - 40;
  const maxX = Math.min(r.right, window.innerWidth) - 60;
  for (let y = maxY; y > r.top + 130; y -= 18) {
    for (let x = r.left + 60; x < maxX; x += 36) {
      const el = document.elementFromPoint(x, y);
      if (el && el.classList.contains('canvas-surface')) return { x, y };
    }
  }
  return null;
})()`);

const spot1 = await findBlankSpot();
check('找到视口内的画布空白点', Boolean(spot1), JSON.stringify(spot1));

await api(`s.clearSelection(); return true`);
const before = await countBlocks();
await clickAt(spot1.x, spot1.y);
await sleep(300);

const afterClick = await evaluate(`(() => {
  const active = document.activeElement;
  return {
    editable: Boolean(active?.isContentEditable),
    insideBlock: Boolean(active?.closest('[data-block-id]')),
  };
})()`);
check('单击空白处直接出现光标', afterClick.editable && afterClick.insideBlock, JSON.stringify(afterClick));
check('单击空白处新建了一个文本框', (await countBlocks()) === before + 1, `${before} → ${await countBlocks()}`);

/* An empty box is bare: no frame, no move bar, no placeholder. */
const emptyLook = await evaluate(`(() => {
  const el = document.activeElement?.closest('[data-block-id]');
  if (!el) return { missing: true };
  const cs = getComputedStyle(el);
  const bar = el.querySelector('.move-bar');
  return {
    empty: el.classList.contains('is-empty'),
    boxShadow: cs.boxShadow,
    paddingTop: cs.paddingTop,
    barDisplay: bar ? getComputedStyle(bar).display : null,
    placeholder: getComputedStyle(el.querySelector('.block-editable'), '::before').content,
  };
})()`);
check(
  '空框不显示边框、移动条和占位提示',
  emptyLook.empty &&
    emptyLook.boxShadow === 'none' &&
    emptyLook.barDisplay === 'none' &&
    (emptyLook.placeholder === 'none' || emptyLook.placeholder === 'normal'),
  JSON.stringify(emptyLook),
);

/* Type — the box must survive. */
await send('Input.insertText', { text: '单击直接输入' });
await sleep(400);
const typed = await api(`
  const b = s.blocks.filter(x => x.pageId === s.currentPageId).sort((a,b)=>b.z-a.z)[0];
  return b.html.includes('单击直接输入');
`);
check('输入的文字进入该块', typed === true);

/* Once it has content the container appears. */
const filledLook = await evaluate(`(() => {
  const el = [...document.querySelectorAll('.block')].find(b =>
    b.querySelector('.block-editable')?.textContent.includes('单击直接输入'));
  if (!el) return { missing: true };
  const cs = getComputedStyle(el);
  const bar = el.querySelector('.move-bar');
  el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
  return {
    empty: el.classList.contains('is-empty'),
    paddingTop: cs.paddingTop,
    barDisplay: bar ? getComputedStyle(bar).display : null,
  };
})()`);
check(
  '输入后框体出现（让位给移动条）',
  !filledLook.empty && filledLook.paddingTop === '15px' && filledLook.barDisplay !== 'none',
  JSON.stringify(filledLook),
);

/* Blur by clicking an existing block's text — the filled box stays. */
const existingText = await evaluate(`(() => {
  const el = [...document.querySelectorAll('.block .block-editable')][0];
  const r = el.getBoundingClientRect();
  return { x: r.left + 40, y: r.top + 24 };
})()`);
await clickAt(existingText.x, existingText.y);
await sleep(500);
check(
  '有内容的块失焦后仍在',
  (await api(`return s.blocks.some(b => b.pageId === s.currentPageId && b.html.includes('单击直接输入'))`)) === true,
);
check('点击已有块不会多出块', (await countBlocks()) === before + 1, `${await countBlocks()}`);

/* ---------------- empty box removes itself ---------------- */
const spot2 = await findBlankSpot();
const emptyBefore = await countBlocks();
await clickAt(spot2.x, spot2.y);
await sleep(300);
const createdEmpty = await countBlocks();
check('再次单击空白处又建了一个块', createdEmpty === emptyBefore + 1, `${emptyBefore} → ${createdEmpty}`);

await clickAt(existingText.x, existingText.y);
await sleep(700);
const afterBlur = await countBlocks();
check('空块失焦后自动消失', afterBlur === emptyBefore, `${createdEmpty} → ${afterBlur}`);

/* ---------------- pasted URL becomes a link ---------------- */
const pasteResult = await evaluate(`(async () => {
  const el = document.querySelector('.block .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);

  const dt = new DataTransfer();
  dt.setData('text/plain', 'https://search.bilibili.com/all?keyword=note');
  const evt = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
  el.dispatchEvent(evt);
  await new Promise(r => setTimeout(r, 400));

  const anchors = [...el.querySelectorAll('a')];
  const last = anchors[anchors.length - 1];
  return {
    count: anchors.length,
    href: last?.getAttribute('href') ?? null,
    text: last?.textContent ?? null,
    external: last?.classList.contains('external-link') ?? false,
  };
})()`);
check(
  '粘贴网址自动变成可点击链接',
  pasteResult.count >= 1 &&
    pasteResult.href === 'https://search.bilibili.com/all?keyword=note' &&
    pasteResult.external,
  JSON.stringify(pasteResult),
);

/* ---------------- double-click edits the link ---------------- */
const editOpen = await evaluate(`(async () => {
  const a = [...document.querySelectorAll('.block-editable a')].pop();
  a.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 400));
  const url = document.querySelector('.link-field input');
  const text = document.querySelectorAll('.link-field input')[1];
  return { open: Boolean(document.querySelector('.link-popover')), url: url?.value ?? null, text: text?.value ?? null };
})()`);
check(
  '双击链接弹出编辑框并预填地址与文字',
  editOpen.open && editOpen.url === 'https://search.bilibili.com/all?keyword=note',
  JSON.stringify(editOpen),
);

const editApply = await evaluate(`(async () => {
  const inputs = document.querySelectorAll('.link-field input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(inputs[0], 'https://example.org/changed');
  inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
  setter.call(inputs[1], '改过的文字');
  inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 150));
  const insert = [...document.querySelectorAll('.link-actions button')].find(b => b.textContent.includes('插入'));
  insert.click();
  await new Promise(r => setTimeout(r, 400));
  const a = [...document.querySelectorAll('.block-editable a')].pop();
  return { href: a?.getAttribute('href') ?? null, text: a?.textContent ?? null };
})()`);
check(
  '改完地址和文字后链接被替换',
  editApply.href === 'https://example.org/changed' && editApply.text === '改过的文字',
  JSON.stringify(editApply),
);

/* ---------------- section bar below the ribbon ---------------- */
const layout = await evaluate(`(() => {
  const ribbon = document.querySelector('.ribbon')?.getBoundingClientRect();
  const tabs = document.querySelector('.section-tabs')?.getBoundingClientRect();
  return { ribbonBottom: Math.round(ribbon?.bottom ?? -1), tabsTop: Math.round(tabs?.top ?? -1) };
})()`);
check(
  '分节栏位于功能区下方',
  layout.ribbonBottom > 0 && layout.tabsTop >= layout.ribbonBottom - 1,
  JSON.stringify(layout),
);

/* ---------------- section colour ---------------- */
const recolor = await evaluate(`(async () => {
  const tab = document.querySelector('.section-tab');
  const r = tab.getBoundingClientRect();
  tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
  await new Promise(res => setTimeout(res, 250));
  const menuOpen = Boolean(document.querySelector('.section-menu'));
  if (!menuOpen) return { menuOpen: false };

  const colourBtn = [...document.querySelectorAll('.section-menu .menu-item')].find(b => b.textContent.includes('颜色'));
  colourBtn.click();
  await new Promise(res => setTimeout(res, 200));
  const swatches = [...document.querySelectorAll('.menu-swatch')];
  if (!swatches.length) return { menuOpen, colours: 0 };

  swatches[7].click();
  await new Promise(res => setTimeout(res, 350));
  const s = window.__mynote.store.getState();
  const first = s.sections.filter(x => x.notebookId === s.currentNotebookId).sort((a,b)=>a.order-b.order)[0];
  return { menuOpen, colours: swatches.length, color: first.color, tabColor: getComputedStyle(document.querySelector('.section-tab')).getPropertyValue('--tab-color').trim() };
})()`);
check(
  '右键分节可改颜色并立即生效',
  recolor.menuOpen && recolor.colours >= 10 && recolor.color === '#498205' && recolor.tabColor === '#498205',
  JSON.stringify(recolor),
);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
