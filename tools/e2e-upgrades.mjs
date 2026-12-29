/**
 * Container & content upgrades: merged table cells, font picker, nested
 * lists, inline tables inside text boxes, Alt-drag copy, Ctrl-drag grid.
 *
 * Usage: node tools/e2e-upgrades.mjs [url]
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

/* ---------------- merged cells ---------------- */
const merge = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const cell = el.querySelector('[data-coord="1:0"] .cell-editable');
  cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  cell.focus();
  await new Promise(r => setTimeout(r, 300));

  const btn = [...el.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '合右');
  if (!btn) return { buttonMissing: true };
  btn.click();
  await new Promise(r => setTimeout(r, 400));

  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  const domCell = document.querySelector('[data-block-id="' + block.id + '"] [data-coord="1:0"]');
  return {
    spans: after.table.spans ?? {},
    colSpan: domCell?.getAttribute('colspan') ?? null,
    hiddenCell: Boolean(document.querySelector('[data-block-id="' + block.id + '"] [data-coord="1:1"]')),
  };
})()`);
check(
  '“合右”生成跨两列的单元格',
  merge.colSpan === '2' && merge.hiddenCell === false,
  JSON.stringify(merge),
);

const split = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const btn = [...el.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '拆分');
  if (!btn) return { buttonMissing: true };
  btn.click();
  await new Promise(r => setTimeout(r, 400));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  return { spans: Object.keys(after.table.spans ?? {}).length, restored: Boolean(document.querySelector('[data-block-id="' + block.id + '"] [data-coord="1:1"]')) };
})()`);
check('“拆分”还原成两个单元格', split.spans === 0 && split.restored === true, JSON.stringify(split));

const mergeDown = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  el.querySelector('[data-coord="1:0"] .cell-editable').focus();
  await new Promise(r => setTimeout(r, 200));
  const btn = [...el.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '合下');
  btn.click();
  await new Promise(r => setTimeout(r, 400));
  const cell = document.querySelector('[data-block-id="' + block.id + '"] [data-coord="1:0"]');
  return { rowSpan: cell?.getAttribute('rowspan') ?? null };
})()`);
check('“合下”生成跨两行的单元格', mergeDown.rowSpan === '2', JSON.stringify(mergeDown));

/* ---------------- font picker ---------------- */
const font = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el.querySelector('p') ?? el);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 250));

  const btn = [...document.querySelectorAll('.ribbon-btn')].find(b => b.title === '字体');
  if (!btn) return { buttonMissing: true };
  btn.click();
  await new Promise(r => setTimeout(r, 300));
  const items = [...document.querySelectorAll('.font-popover .font-item')];
  const target = items.find(b => b.textContent.includes('Georgia'));
  if (!target) return { items: items.map(i => i.textContent), missing: true };
  target.click();
  await new Promise(r => setTimeout(r, 500));

  const html = window.__mynote.store.getState().blocks.find(b => b.id === block.id).html;
  return {
    count: items.length,
    applied: /Georgia/.test(html),
    htmlHead: html.slice(0, 180),
  };
})()`);
check('字体下拉可选并应用', font.count >= 8 && font.applied, JSON.stringify(font));

/* ---------------- nested list via Tab ---------------- */
const nested = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[1];
  s.updateBlock(block.id, { html: '<ul><li>第一项</li><li>第二项</li></ul>' });
  await new Promise(r => setTimeout(r, 400));

  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  const second = el.querySelectorAll('li')[1];
  const range = document.createRange();
  range.selectNodeContents(second);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 150));

  const before = el.querySelectorAll('ul ul').length;
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 450));
  const after = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  return { before, after: after.querySelectorAll('ul ul, ol ul, ul ol').length };
})()`);
check('Tab 可把列表项变成子级', nested.after > nested.before, JSON.stringify(nested));

/* ---------------- inline table inside a text box ---------------- */
const inlineTable = await evaluate(`(async () => {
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
  await new Promise(r => setTimeout(r, 200));

  const before = s.blocks.filter(b => b.pageId === s.currentPageId).length;
  const tabs = [...document.querySelectorAll('.ribbon-tab')];
  tabs[1].click();
  await new Promise(r => setTimeout(r, 250));
  const tile = [...document.querySelectorAll('.ribbon-tile')].find(b => b.textContent.includes('表格'));
  tile.click();
  await new Promise(r => setTimeout(r, 600));

  const after = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId).length;
  const host = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  const table = host.querySelector('table.inline-table');
  const saved = window.__mynote.store.getState().blocks.find(b => b.id === block.id).html;
  return {
    blockDelta: after - before,
    hasTable: Boolean(table),
    cells: table ? table.querySelectorAll('td').length : 0,
    saved: saved.includes('inline-table'),
  };
})()`);
check(
  '文本框内插入内联表格（不新建块）',
  inlineTable.blockDelta === 0 && inlineTable.hasTable && inlineTable.cells === 9 && inlineTable.saved,
  JSON.stringify(inlineTable),
);

const inlineRow = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  const host = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  const cell = host.querySelector('table.inline-table td');
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(false);
  const sel = getSelection();
  host.focus();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 300));

  const rowBtn = [...document.querySelectorAll('.ribbon-tile, .ribbon-toggle')].find(b => b.textContent.trim() === '+行');
  if (!rowBtn || rowBtn.disabled) return { disabled: true };
  rowBtn.click();
  await new Promise(r => setTimeout(r, 500));
  const table = document.querySelector('[data-block-id="' + block.id + '"] table.inline-table');
  return { rows: table ? table.rows.length : 0 };
})()`);
check('内联表格可以加行', inlineRow.rows === 4, JSON.stringify(inlineRow));

/* ---------------- Alt-drag duplicates ---------------- */
const altDrag = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const page = s.blocks.filter(b => b.pageId === s.currentPageId);
  const before = page.length;
  const block = page.find(b => b.type === 'text');
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const grip = el.querySelector('.move-bar');
  const r = grip.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  grip.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, altKey: true, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 70, clientY: cy + 50, bubbles: true, altKey: true }));
  await new Promise(res => setTimeout(res, 80));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 70, clientY: cy + 50, bubbles: true }));
  await new Promise(res => setTimeout(res, 400));
  const after = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId);
  const original = after.find(b => b.id === block.id);
  return {
    delta: after.length - before,
    originalStillThere: Boolean(original),
    originalMoved: original ? original.x !== block.x || original.y !== block.y : true,
  };
})()`);
check(
  'Alt + 拖拽复制而不是移动',
  altDrag.delta === 1 && altDrag.originalStillThere && !altDrag.originalMoved,
  JSON.stringify(altDrag),
);

/* ---------------- Ctrl-drag snaps to grid ---------------- */
const gridDrag = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 200));
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const grip = el.querySelector('.move-bar');
  const r = grip.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const originX = block.x;
  grip.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 37, clientY: cy, ctrlKey: true, bubbles: true }));
  await new Promise(res => setTimeout(res, 80));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 37, clientY: cy, bubbles: true }));
  await new Promise(res => setTimeout(res, 350));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  return { dx: after.x - originX };
})()`);
check('Ctrl + 拖拽吸附到 20px 网格', gridDrag.dx === 40, `dx=${gridDrag.dx}`);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
