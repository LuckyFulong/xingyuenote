/**
 * Second smoke pass: table editing, block dragging, structure operations.
 * Usage: node tools/e2e-structure.mjs [url]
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

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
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
await send('Emulation.setDeviceMetricsOverride', { width: 1560, height: 940, deviceScaleFactor: 1, mobile: false });

await send('Page.navigate', { url });
await sleep(1000);
await evaluate(`indexedDB.deleteDatabase('xingyuenote'); localStorage.clear();`);
await sleep(300);
await reloadAndWait();
await sleep(1200);

const api = (code) => evaluate(`(() => { const s = window.__mynote.store.getState(); ${code} })()`);

check('调试句柄可用', (await evaluate(`!!window.__mynote`)) === true);

/* ---- table ---- */
const before = await api(`
  const b = s.blocks.find(b => b.type === 'table');
  return { rows: b.table.rows.length, cols: b.table.rows[0].length };
`);

await evaluate(
  `[...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '+行').click()`,
);
await sleep(250);
const afterRow = await api(`
  const b = s.blocks.find(b => b.type === 'table');
  return { rows: b.table.rows.length, cols: b.table.rows[0].length };
`);
check('插入行', afterRow.rows === before.rows + 1, `${before.rows} → ${afterRow.rows}`);

await evaluate(
  `[...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '+列').click()`,
);
await sleep(250);
const afterCol = await api(`
  const b = s.blocks.find(b => b.type === 'table');
  return { rows: b.table.rows.length, cols: b.table.rows[0].length, width: b.width, colSum: b.table.colWidths.reduce((a,c)=>a+c,0) };
`);
check('插入列', afterCol.cols === before.cols + 1, `${before.cols} → ${afterCol.cols}`);
check('块宽度随列宽同步', afterCol.width === afterCol.colSum, `${afterCol.width} / ${afterCol.colSum}`);

await evaluate(
  `[...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '−列').click()`,
);
await sleep(250);
const afterDelCol = await api(`
  const b = s.blocks.find(b => b.type === 'table');
  return b.table.rows[0].length;
`);
check('删除列', afterDelCol === before.cols, `${afterDelCol}`);

/* cell editing persists into the model */
await evaluate(`(() => {
  const cell = document.querySelector('[data-coord="1:1"] .cell-editable');
  cell.focus();
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  return true;
})()`);
await send('Input.insertText', { text: '单元格E2E' });
await sleep(400);
const cellSaved = await api(`
  const b = s.blocks.find(b => b.type === 'table');
  return b.table.rows[1][1].includes('单元格E2E');
`);
check('单元格内容写入模型', cellSaved === true);

/* ---- dragging by the move bar ---- */
const drag = await evaluate(`(async () => {
  const block = [...document.querySelectorAll('.block')].find(b => b.querySelector('.block-editable'));
  const start = { left: block.offsetLeft, top: block.offsetTop };
  const handle = block.querySelector('.move-bar-grip');
  const r = handle.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 64, clientY: cy + 40, bubbles: true }));
  await new Promise(res => setTimeout(res, 60));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 64, clientY: cy + 40, bubbles: true }));
  await new Promise(res => setTimeout(res, 250));
  const moved = document.querySelector('[data-block-id="' + block.dataset.blockId + '"]');
  return { start, end: { left: moved.offsetLeft, top: moved.offsetTop } };
})()`);
const dx = drag.end.left - drag.start.left;
const dy = drag.end.top - drag.start.top;
check('拖动移动条改变位置', Math.abs(dx - 64) <= 10 && Math.abs(dy - 40) <= 10, `dx=${dx} dy=${dy}`);

/* ---- width resize from the right edge ---- */
const resize = await evaluate(`(async () => {
  const block = [...document.querySelectorAll('.block')].find(b => b.querySelector('.block-editable'));
  const before = block.offsetWidth;
  const handle = block.querySelector('.resize-edge');
  if (!handle) return { before, after: before, missing: true };
  const r = handle.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height * 0.4;
  handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 90, clientY: cy, bubbles: true }));
  await new Promise(res => setTimeout(res, 60));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 90, clientY: cy, bubbles: true }));
  await new Promise(res => setTimeout(res, 250));
  return { before, after: document.querySelector('[data-block-id="' + block.dataset.blockId + '"]').offsetWidth };
})()`);
check('拖右边缘调整宽度', Math.abs(resize.after - resize.before - 90) <= 12, `${resize.before} → ${resize.after}`);

/* ---- structure ops ---- */
const sectionCount = await api(`return s.sections.length`);
await evaluate(`window.__mynote.store.getState().createSection('E2E 分节')`);
await sleep(300);
const sectionAfter = await api(`return { sections: s.sections.length, current: s.sections.find(x => x.name === 'E2E 分节')?.id === s.currentSectionId }`);
check('新建分节并选中', sectionAfter.sections === sectionCount + 1 && sectionAfter.current === true);

const pageCount = await api(`return s.pages.length`);
await evaluate(`window.__mynote.store.getState().createPage(undefined, 'E2E 页面')`);
await sleep(300);
const pageAfter = await api(`return { pages: s.pages.length, title: s.pages.find(p => p.title === 'E2E 页面')?.title }`);
check('新建页面', pageAfter.pages === pageCount + 1 && pageAfter.title === 'E2E 页面');

const dupCount = await api(`return s.pages.length`);
await evaluate(
  `window.__mynote.store.getState().duplicatePage(window.__mynote.store.getState().pages[0].id)`,
);
await sleep(300);
check('页面创建副本', (await api(`return s.pages.length`)) === dupCount + 1);

/* ---- theme ---- */
await evaluate(`window.__mynote.store.getState().setTheme('dark')`);
await sleep(200);
check('主题切换生效', (await evaluate(`document.documentElement.dataset.theme`)) === 'dark');

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
