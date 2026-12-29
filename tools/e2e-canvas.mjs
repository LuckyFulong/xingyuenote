/**
 * Canvas interaction pass: marquee multi-select (half-area rule), OneNote move
 * bar dragging, group move, keyboard delete, and the in-page title band.
 *
 * Usage: node tools/e2e-canvas.mjs [url]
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

/* ---------------- in-page title band ---------------- */
const titleBand = await evaluate(`(() => {
  const input = document.querySelector('.page-title-band .page-title-input');
  const meta = document.querySelector('.page-title-band .page-title-meta');
  const rule = document.querySelector('.page-title-band .page-title-rule');
  const surface = document.querySelector('.canvas-surface');
  return {
    value: input?.value ?? null,
    meta: meta?.textContent ?? null,
    hasRule: Boolean(rule),
    insideSurface: input ? surface.contains(input) : false,
  };
})()`);
check(
  '页面标题在页面内部',
  titleBand.insideSurface && titleBand.value === '欢迎使用 Mynote',
  JSON.stringify(titleBand),
);
check('标题带显示创建时间', Boolean(titleBand.meta && /\d{4}年/.test(titleBand.meta)), titleBand.meta ?? '');

const titleEdit = await evaluate(`(async () => {
  const input = document.querySelector('.page-title-input');
  input.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '改过的标题');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 300));
  const s = window.__mynote.store.getState();
  return s.pages.find(p => p.id === s.currentPageId)?.title;
})()`);
check('就地重命名页面标题', titleEdit === '改过的标题', titleEdit ?? '');

/* ---------------- move bar ---------------- */
const moveBar = await evaluate(`(() => {
  const bar = document.querySelector('.block .move-bar');
  const grip = bar?.querySelector('.move-bar-grip');
  const actions = bar?.querySelectorAll('.move-bar-actions button').length ?? 0;
  return { hasBar: Boolean(bar), hasGrip: Boolean(grip), actions };
})()`);
check('块顶部有移动条与握把', moveBar.hasBar && moveBar.hasGrip, JSON.stringify(moveBar));
check('移动条带复制与删除按钮', moveBar.actions === 2, `${moveBar.actions} 个`);

/* Grip sits horizontally centred in the bar. */
const gripCentered = await evaluate(`(() => {
  const bar = document.querySelector('.block .move-bar');
  const grip = bar.querySelector('.move-bar-grip');
  const b = bar.getBoundingClientRect();
  const g = grip.getBoundingClientRect();
  const barMid = b.left + b.width / 2;
  const gripMid = g.left + g.width / 2;
  return Math.abs(barMid - gripMid) < 6;
})()`);
check('握把位于移动条中央', gripCentered === true);

/* Selecting one box must not light up every other box's bar. */
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 30, y: 930, buttons: 0 });
await evaluate(`(() => {
  const s = window.__mynote.store.getState();
  s.selectBlock(s.blocks.filter(b => b.pageId === s.currentPageId)[1].id, false);
  return true;
})()`);
await sleep(300);
const soloBars = await evaluate(`(() => {
  const bars = [...document.querySelectorAll('.block .move-bar')];
  const visible = bars.filter(b => Number(getComputedStyle(b).opacity) > 0.05);
  return { total: bars.length, visible: visible.length };
})()`);
check(
  '单选时只有被选中的块显示移动条',
  soloBars.visible === 1,
  `${soloBars.visible} / ${soloBars.total} 条可见`,
);

/* Dragging the middle of the right edge resizes, OneNote style. */
const edgeResize = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[0];
  s.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 200));
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const before = el.offsetWidth;
  const edge = el.querySelector('.resize-edge');
  if (!edge) return { before, after: before, missing: true };
  const r = edge.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  // Mid-height of the edge — nowhere near the old bottom-corner nub.
  const cy = r.top + r.height * 0.45;
  edge.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 80, clientY: cy, bubbles: true }));
  await new Promise(res => setTimeout(res, 60));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 80, clientY: cy, bubbles: true }));
  await new Promise(res => setTimeout(res, 250));
  return { before, after: document.querySelector('[data-block-id="' + block.id + '"]').offsetWidth };
})()`);
check(
  '拖右边中部即可调整宽度',
  !edgeResize.missing && Math.abs(edgeResize.after - edgeResize.before - 80) <= 12,
  `${edgeResize.before} → ${edgeResize.after}`,
);

/* Tables scale their columns when the box is widened. */
const tableResize = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const table = s.blocks.find(b => b.pageId === s.currentPageId && b.type === 'table');
  if (!table) return { skipped: true };
  s.selectBlock(table.id, false);
  await new Promise(r => setTimeout(r, 200));
  const el = document.querySelector('[data-block-id="' + table.id + '"]');
  const before = { w: el.offsetWidth, cols: [...table.table.colWidths] };
  const edge = el.querySelector('.resize-edge');
  const r = edge.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height * 0.4;
  edge.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 100, clientY: cy, bubbles: true }));
  await new Promise(res => setTimeout(res, 60));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 100, clientY: cy, bubbles: true }));
  await new Promise(res => setTimeout(res, 300));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === table.id);
  const domWidth = document.querySelector('[data-block-id="' + table.id + '"]').offsetWidth;
  return {
    beforeW: before.w,
    afterDomW: domWidth,
    colsGrew: after.table.colWidths.every((c, i) => c >= before.cols[i]),
    modelWidth: after.width,
    colSum: after.table.colWidths.reduce((a, b) => a + b, 0),
  };
})()`);
check(
  '拖动表格宽度时按比例缩放列',
  tableResize.skipped ||
    (tableResize.afterDomW > tableResize.beforeW &&
      tableResize.colsGrew &&
      tableResize.modelWidth === tableResize.colSum),
  JSON.stringify(tableResize),
);

/* The page date line is clickable and editable. */
const dateEdit = await evaluate(`(async () => {
  document.querySelector('.page-title-meta')?.click();
  await new Promise(r => setTimeout(r, 250));
  const input = document.querySelector('.page-title-date-input');
  if (!input) return { opened: false };
  input.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '2025-03-04T09:30');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.blur();
  await new Promise(r => setTimeout(r, 350));
  const s = window.__mynote.store.getState();
  const page = s.pages.find(p => p.id === s.currentPageId);
  const d = new Date(page.createdAt);
  return {
    opened: true,
    y: d.getFullYear(),
    mo: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    metaText: document.querySelector('.page-title-meta')?.textContent ?? '',
  };
})()`);
check(
  '点击日期可就地修改',
  dateEdit.opened && dateEdit.y === 2025 && dateEdit.mo === 3 && dateEdit.day === 4 && dateEdit.hour === 9,
  JSON.stringify(dateEdit),
);

/* Page list shows titles only. */
const pageRows = await evaluate(`(() => {
  const cards = [...document.querySelectorAll('.page-card')];
  return cards.map(c => ({ h: Math.round(c.getBoundingClientRect().height), previews: c.querySelectorAll('.page-card-preview').length }));
})()`);
check(
  '页面列表只显示标题（单行紧凑）',
  pageRows.length > 0 && pageRows.every((r) => r.h <= 34 && r.previews === 0),
  JSON.stringify(pageRows.slice(0, 3)),
);

/* Dragging the bar moves the block. */
const dragByBar = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId)[0];
  const before = { x: block.x, y: block.y };
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const grip = el.querySelector('.move-bar-grip');
  const r = grip.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  grip.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  for (const d of [20, 45, 70]) {
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + d, clientY: cy + d * 0.5, bubbles: true }));
    await new Promise(res => setTimeout(res, 30));
  }
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 70, clientY: cy + 35, bubbles: true }));
  await new Promise(res => setTimeout(res, 300));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  return { before, after: { x: after.x, y: after.y } };
})()`);
check(
  '拖动移动条移动块',
  Math.abs(dragByBar.after.x - dragByBar.before.x - 70) <= 10 &&
    Math.abs(dragByBar.after.y - dragByBar.before.y - 35) <= 10,
  `dx=${dragByBar.after.x - dragByBar.before.x} dy=${dragByBar.after.y - dragByBar.before.y}`,
);

/* Dragging inside the text must NOT move the block. */
const dragInsideText = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[1];
  const before = { x: block.x, y: block.y };
  const el = document.querySelector('[data-block-id="' + block.id + '"]');
  const text = el.querySelector('.block-editable');
  const r = text.getBoundingClientRect();
  const cx = r.left + 40;
  const cy = r.top + 20;
  text.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 90, clientY: cy + 60, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 90, clientY: cy + 60, bubbles: true }));
  await new Promise(res => setTimeout(res, 250));
  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  return { before, after: { x: after.x, y: after.y } };
})()`);
check(
  '在文本内部拖动不会移动块',
  dragInsideText.after.x === dragInsideText.before.x &&
    dragInsideText.after.y === dragInsideText.before.y,
  `${dragInsideText.before.x},${dragInsideText.before.y} → ${dragInsideText.after.x},${dragInsideText.after.y}`,
);

/* ---------------- marquee selection ---------------- */
await api(`s.clearSelection(); return true`);

const marqueeAll = await evaluate(`(async () => {
  const surface = document.querySelector('.canvas-surface');
  const rect = surface.getBoundingClientRect();
  const sx = rect.left + 20;
  const sy = rect.top + 110;
  surface.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, button: 0, bubbles: true, cancelable: true }));
  for (const [dx, dy] of [[200, 200], [700, 500], [1200, 760]]) {
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: sx + dx, clientY: sy + dy, bubbles: true }));
    await new Promise(r => setTimeout(r, 40));
  }
  const marqueeVisible = Boolean(document.querySelector('.marquee'));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: sx + 1200, clientY: sy + 760, bubbles: true }));
  await new Promise(r => setTimeout(r, 300));
  const s = window.__mynote.store.getState();
  return { marqueeVisible, selected: s.selection.length, boxes: document.querySelectorAll('.selection-actions').length };
})()`);
check('拖拽时出现框选矩形', marqueeAll.marqueeVisible === true);
check('框选选中多个块', marqueeAll.selected >= 2, `选中 ${marqueeAll.selected} 个`);
check('选区上方出现浮动操作条', marqueeAll.boxes === 1);

/* Half-area rule: brushing the corner of a big block must not take it. */
await api(`s.clearSelection(); return true`);
const halfRule = await evaluate(`(async () => {
  const surface = document.querySelector('.canvas-surface');
  const rect = surface.getBoundingClientRect();
  const el = [...document.querySelectorAll('.block')].sort((a, b) => b.offsetHeight - a.offsetHeight)[0];
  const b = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
  // A box covering only the top-left 25% of the block.
  const sx = rect.left + b.x + 1;
  const sy = rect.top + b.y + 1;
  const ex = rect.left + b.x + b.w * 0.5;
  const ey = rect.top + b.y + b.h * 0.5;
  surface.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: ex, clientY: ey, bubbles: true }));
  await new Promise(r => setTimeout(r, 40));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: ex, clientY: ey, bubbles: true }));
  await new Promise(r => setTimeout(r, 250));
  return window.__mynote.store.getState().selection.length;
})()`);
const halfOk = halfRule === 0;
check('框住不足一半面积不选中', halfOk, `选中 ${halfRule} 个`);

/* Shift-click adds to the selection. */
const addSelect = await evaluate(`(async () => {
  const blocks = [...document.querySelectorAll('.block')];
  const rect = document.querySelector('.canvas-surface').getBoundingClientRect();
  const click = (el, shift) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + 6, clientY: r.top + 40, button: 0, shiftKey: shift, bubbles: true, cancelable: true }));
    el.dispatchEvent(new PointerEvent('pointerup', { clientX: r.left + 6, clientY: r.top + 40, button: 0, shiftKey: shift, bubbles: true }));
  };
  click(blocks[0], false);
  await new Promise(r => setTimeout(r, 120));
  click(blocks[1], true);
  await new Promise(r => setTimeout(r, 200));
  return window.__mynote.store.getState().selection.length;
})()`);
check('Shift 点击加选', addSelect === 2, `选中 ${addSelect} 个`);

/* ---------------- group move ---------------- */
const groupMove = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const ids = s.selection.slice();
  const before = ids.map(id => { const b = s.blocks.find(x => x.id === id); return { x: b.x, y: b.y }; });
  const el = document.querySelector('[data-block-id="' + ids[0] + '"]');
  const grip = el.querySelector('.move-bar-grip');
  const r = grip.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  grip.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 60, clientY: cy + 40, bubbles: true }));
  await new Promise(res => setTimeout(res, 60));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 60, clientY: cy + 40, bubbles: true }));
  await new Promise(res => setTimeout(res, 300));
  const after = ids.map(id => { const b = window.__mynote.store.getState().blocks.find(x => x.id === id); return { x: b.x, y: b.y }; });
  const deltas = after.map((a, i) => ({ dx: a.x - before[i].x, dy: a.y - before[i].y }));
  return deltas;
})()`);
const allMovedTogether = groupMove.length >= 2 && groupMove.every(
  (d) => Math.abs(d.dx - groupMove[0].dx) <= 2 && Math.abs(d.dy - groupMove[0].dy) <= 2,
);
check(
  '多选后整组一起移动',
  allMovedTogether && Math.abs(groupMove[0].dx) > 40,
  JSON.stringify(groupMove),
);

/* ---------------- keyboard delete ---------------- */
const selectedBeforeDelete = await api(`return s.selection.length`);
const countBefore = await api(`return s.blocks.filter(b => b.pageId === s.currentPageId).length`);
const afterDelete = await evaluate(`(async () => {
  document.body.focus();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  await new Promise(r => setTimeout(r, 400));
  const s = window.__mynote.store.getState();
  return { left: s.blocks.filter(b => b.pageId === s.currentPageId).length, selection: s.selection.length };
})()`);
check(
  'Delete 删除选中的块',
  afterDelete.left === countBefore - selectedBeforeDelete && afterDelete.selection === 0,
  `${countBefore} − ${selectedBeforeDelete} → ${afterDelete.left}`,
);

/* ---------------- undo pulls them back in one step ---------------- */
await api(`s.undo(); return true`);
await sleep(400);
const undone = await api(`return s.blocks.filter(b => b.pageId === s.currentPageId).length`);
check('一次撤销恢复整批删除', undone === countBefore, `${afterDelete.left} → ${undone}`);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
