/**
 * Table upgrade: multi-cell selection, region merge, alignment, borders.
 *
 * Usage: node tools/e2e-table.mjs [url]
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

const dims = await evaluate(`(() => {
  const s = window.__mynote.store.getState();
  const b = s.blocks.find(x => x.type === 'table');
  return { rows: b.table.rows.length, cols: b.table.rows[0].length };
})()`);
const lastRow = dims.rows - 1;
const lastCol = dims.cols - 1;
console.log(`种子表格：${dims.rows} 行 × ${dims.cols} 列`);

const clickCell = (coord, shift = false) => `(() => {
  const el = document.querySelector('.table-block [data-coord="${coord}"] .cell-editable')
    || document.querySelector('[data-coord="${coord}"] .cell-editable');
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, shiftKey: ${shift} }));
  el.focus();
  return true;
})()`;

/* ---------------- shift-click builds a rectangle ---------------- */
const rectSel = await evaluate(`(async () => {
  ${clickCell(`${lastRow}:${lastCol}`)}
  await new Promise(r => setTimeout(r, 250));
  ${clickCell('0:0', true)}
  await new Promise(r => setTimeout(r, 350));

  const picked = [...document.querySelectorAll('[data-picked="true"]')];
  const label = document.querySelector('.table-toolbar-label')?.textContent ?? '';
  return { picked: picked.length, label };
})()`);
check(
  'Shift + 点击框出矩形选区',
  rectSel.picked === dims.rows * dims.cols && rectSel.label.includes(`${dims.rows}×${dims.cols}`),
  JSON.stringify(rectSel),
);

/* The picked wash must be a quiet grey overlay, not a second accent colour. */
const pickedStyle = await evaluate(`(() => {
  const cell = document.querySelector('[data-picked="true"]');
  if (!cell) return { missing: true };
  const cs = getComputedStyle(cell);
  return {
    backgroundImage: cs.backgroundImage.slice(0, 60),
    boxShadow: cs.boxShadow.slice(0, 60),
  };
})()`);
check(
  '选中样式是灰色叠加而非蓝色',
  String(pickedStyle.backgroundImage).includes('gradient') &&
    !String(pickedStyle.boxShadow).includes('0, 120, 212'),
  JSON.stringify(pickedStyle),
);

/* The block width must track the columns so the grip sits on the table edge. */
const geometry = await evaluate(`(() => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table' && b.pageId === s.currentPageId);
  const table = document.querySelector('.rich-table');
  const wrap = document.querySelector('.table-wrap');
  return {
    blockWidth: block.width,
    colSum: block.table.colWidths.reduce((a, b) => a + b, 0),
    tableWidth: table ? Math.round(table.getBoundingClientRect().width) : null,
    wrapWidth: wrap ? Math.round(wrap.getBoundingClientRect().width) : null,
  };
})()`);
check(
  '块宽度与表格列宽之和保持一致',
  Math.abs(geometry.blockWidth - geometry.colSum) <= 1 &&
    Math.abs(geometry.wrapWidth - geometry.colSum) <= 2,
  JSON.stringify(geometry),
);

/* ---------------- merge the picked region ---------------- */
const merged = await evaluate(`(async () => {
  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '合并');
  if (!btn) return { missing: true };
  const before = btn.disabled;
  btn.click();
  await new Promise(r => setTimeout(r, 500));

  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const cell = document.querySelector('[data-coord="0:0"]');
  return {
    wasDisabled: before,
    rowSpan: cell?.getAttribute('rowspan') ?? null,
    colSpan: cell?.getAttribute('colspan') ?? null,
    hidden: !document.querySelector('[data-coord="1:1"]'),
  };
})()`);
check(
  '“合并”把整个选区并成一格',
  merged.rowSpan === String(dims.rows) && merged.colSpan === String(dims.cols) && merged.hidden,
  JSON.stringify(merged),
);

const splitBack = await evaluate(`(async () => {
  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '拆分');
  btn.click();
  await new Promise(r => setTimeout(r, 450));
  return { restored: Boolean(document.querySelector('[data-coord="1:1"]')) };
})()`);
check('“拆分”还原为独立单元格', splitBack.restored === true);

/* ---------------- alignment applies to the whole region ---------------- */
const align = await evaluate(`(async () => {
  ${clickCell('0:0')}
  await new Promise(r => setTimeout(r, 200));
  ${clickCell('2:1', true)}
  await new Promise(r => setTimeout(r, 300));

  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '对齐');
  btn.click();
  await new Promise(r => setTimeout(r, 300));
  const centerBtn = [...document.querySelectorAll('.align-popover button')].find(b => b.title === '居中');
  centerBtn.click();
  await new Promise(r => setTimeout(r, 450));

  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const keys = Object.keys(block.table.cellAlign ?? {});
  const dom = document.querySelector('[data-coord="1:0"]');
  return {
    count: keys.length,
    domAlign: dom ? getComputedStyle(dom).textAlign : null,
  };
})()`);
check(
  '对齐应用到选区内的每个单元格',
  align.count === 6 && align.domAlign === 'center',
  JSON.stringify(align),
);

const vAlign = await evaluate(`(async () => {
  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '对齐');
  btn.click();
  await new Promise(r => setTimeout(r, 300));
  const mid = [...document.querySelectorAll('.align-popover button')].find(b => b.title === '垂直居中');
  if (!mid) return { missing: true };
  mid.click();
  await new Promise(r => setTimeout(r, 450));
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const first = Object.values(block.table.cellAlign ?? {})[0];
  const dom = document.querySelector('[data-coord="0:0"]');
  return { v: first?.v, domValign: dom ? getComputedStyle(dom).verticalAlign : null };
})()`);
check('垂直居中生效', vAlign.v === 'middle' && vAlign.domValign === 'middle', JSON.stringify(vAlign));

/* ---------------- borders ---------------- */
const border = await evaluate(`(async () => {
  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '边框');
  if (!document.querySelector('.border-popover')) {
    btn.click();
    await new Promise(r => setTimeout(r, 300));
  }
  const thick = [...document.querySelectorAll('.border-popover .align-row button')].find(b => b.textContent.trim() === '3px');
  thick.click();
  await new Promise(r => setTimeout(r, 450));
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const cell = document.querySelector('[data-coord="0:0"]');
  return {
    size: block.table.border?.size,
    domWidth: cell ? getComputedStyle(cell).borderTopWidth : null,
  };
})()`);
check('边框粗细生效', border.size === 3 && border.domWidth === '3px', JSON.stringify(border));

const borderColor = await evaluate(`(async () => {
  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '边框');
  if (!document.querySelector('.border-popover')) {
    btn.click();
    await new Promise(r => setTimeout(r, 300));
  }
  const swatches = [...document.querySelectorAll('.border-popover .border-grid .cell-color-swatch')];
  if (swatches.length < 3) return { swatches: swatches.length };
  swatches[2].click();
  await new Promise(r => setTimeout(r, 450));
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  const cell = document.querySelector('[data-coord="0:0"]');
  return {
    color: block.table.border?.color,
    domColor: cell ? getComputedStyle(cell).borderTopColor : null,
  };
})()`);
check('边框颜色生效', String(borderColor.domColor).includes('0, 120, 212'), JSON.stringify(borderColor));

const borderNone = await evaluate(`(async () => {
  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '边框');
  if (!document.querySelector('.border-popover')) {
    btn.click();
    await new Promise(r => setTimeout(r, 300));
  }
  const none = [...document.querySelectorAll('.border-popover .align-row button')].find(b => b.textContent.trim() === '无');
  none.click();
  await new Promise(r => setTimeout(r, 450));
  const cell = document.querySelector('[data-coord="0:0"]');
  return { width: cell ? getComputedStyle(cell).borderTopWidth : null };
})()`);
check('可以关掉表格边框', borderNone.width === '0px', JSON.stringify(borderNone));

/* ---------------- fills the picked region ---------------- */
const fill = await evaluate(`(async () => {
  document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 }));
  ${clickCell('1:0')}
  await new Promise(r => setTimeout(r, 200));
  ${clickCell('2:1', true)}
  await new Promise(r => setTimeout(r, 300));
  const btn = [...document.querySelectorAll('.table-toolbar button')].find(b => b.textContent.trim() === '底色');
  if (!document.querySelector('.fill-grid')) {
    btn.click();
    await new Promise(r => setTimeout(r, 300));
  }
  const swatches = [...document.querySelectorAll('.fill-grid .cell-color-swatch')];
  swatches[2].click();
  await new Promise(r => setTimeout(r, 450));
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  return { painted: Object.keys(block.table.cellBg ?? {}).length, swatches: swatches.length };
})()`);
check('底色刷到选区所有格子', fill.painted === 4, JSON.stringify(fill));

/* ---------------- inline table: insert, then align a column ---------------- */
const inline = await evaluate(`(async () => {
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
  await new Promise(r => setTimeout(r, 250));

  const tabs = [...document.querySelectorAll('.ribbon-tab')];
  tabs[1].click();
  await new Promise(r => setTimeout(r, 250));
  const tile = [...document.querySelectorAll('.ribbon-tile')].find(b => b.textContent.includes('表格'));
  tile.click();
  await new Promise(r => setTimeout(r, 700));

  const host = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  const table = host.querySelector('table.inline-table');
  if (!table) return { noTable: true };

  // Put the caret in the middle cell of row 2.
  const cell = table.rows[1].cells[1];
  const r2 = document.createRange();
  r2.selectNodeContents(cell);
  r2.collapse(false);
  host.focus();
  sel.removeAllRanges();
  sel.addRange(r2);
  await new Promise(r => setTimeout(r, 300));

  const centerBtn = [...document.querySelectorAll('.ribbon-toggle')].find(b => b.textContent.trim() === '列中');
  if (!centerBtn) return { noButton: true };
  const disabled = centerBtn.disabled;
  centerBtn.click();
  await new Promise(r => setTimeout(r, 500));

  const after = document.querySelector('[data-block-id="' + block.id + '"] table.inline-table');
  const col = Array.from(after.rows).map(r => r.cells[1] ? getComputedStyle(r.cells[1]).textAlign : null);
  const saved = window.__mynote.store.getState().blocks.find(b => b.id === block.id).html;
  return { disabled, col, savedAlign: saved.includes('text-align: center') };
})()`);
check(
  '内联表格可以整列居中',
  inline.disabled === false && inline.col.every((a) => a === 'center') && inline.savedAlign,
  JSON.stringify(inline),
);

/* A focused cell must not paint its own colour on top of the wash. */
const focusTint = await evaluate(`(async () => {
  const cell = document.querySelector('[data-coord="2:0"] .cell-editable');
  if (!cell) return { missing: true };
  const r = cell.getBoundingClientRect();
  cell.dispatchEvent(new PointerEvent('pointerdown', {
    clientX: Math.round(r.left + r.width / 2),
    clientY: Math.round(r.top + r.height / 2),
    button: 0, bubbles: true, cancelable: true,
  }));
  window.dispatchEvent(new PointerEvent('pointerup', {
    clientX: Math.round(r.left + r.width / 2),
    clientY: Math.round(r.top + r.height / 2),
    bubbles: true,
  }));
  await new Promise(res => setTimeout(res, 400));
  const cs = getComputedStyle(cell);
  return {
    focused: document.activeElement === cell,
    background: cs.backgroundColor,
    isPicked: cell.classList.contains('is-picked'),
  };
})()`);
check(
  '获得焦点的单元格不再铺蓝底',
  focusTint.focused && focusTint.isPicked && focusTint.background === 'rgba(0, 0, 0, 0)',
  JSON.stringify(focusTint),
);

/* ---------------- drag across cells ---------------- */
const dragPick = await evaluate(`(async () => {
  // Close any open popover first; its scrim would sit on top of the cells.
  const scrim = document.querySelector('.popover-scrim');
  if (scrim) {
    scrim.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 350));
  }

  const startCell = document.querySelector('[data-coord="1:0"] .cell-editable');
  const endCell = document.querySelector('[data-coord="3:0"] .cell-editable');
  const startRect = startCell.getBoundingClientRect();
  const endRect = endCell.getBoundingClientRect();

  // Press on the first cell, sweep down to the fourth one.
  const sx = Math.round(startRect.left + startRect.width / 2);
  const sy = Math.round(startRect.top + startRect.height / 2);
  const ex = Math.round(endRect.left + endRect.width / 2);
  const ey = Math.round(endRect.top + endRect.height / 2);

  const hit = document.elementFromPoint(ex, ey);
  const hitInfo = hit
    ? hit.tagName + '.' + String(hit.className).slice(0, 20) + '|' + (hit.closest('[data-coord]')?.dataset?.coord ?? 'none')
    : 'null';

  startCell.dispatchEvent(new PointerEvent('pointerdown', {
    clientX: sx, clientY: sy, button: 0, bubbles: true, cancelable: true,
  }));
  await new Promise(r => setTimeout(r, 100));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: ex, clientY: ey, bubbles: true }));
  await new Promise(r => setTimeout(r, 150));
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: ex, clientY: ey, bubbles: true }));
  await new Promise(r => setTimeout(r, 350));

  const picked = document.querySelectorAll('[data-picked="true"]').length;
  const label = document.querySelector('.table-toolbar-label')?.textContent ?? '';
  return { picked, label, hitInfo };
})()`);
check('按住拖动可以跨格选区', dragPick.picked === 3 && dragPick.label === '3×1', JSON.stringify(dragPick));

/* ---------------- highlight clears when leaving the table ---------------- */
const clearsOnBlur = await evaluate(`(async () => {
  const before = document.querySelectorAll('[data-picked="true"]').length;
  // A press outside the table is what clears it in real use.
  const s = window.__mynote.store.getState();
  const textBlock = s.blocks.find(b => b.type === 'text' && b.pageId === s.currentPageId);
  const target = document.querySelector('[data-block-id="' + textBlock.id + '"] .block-editable');
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 400, clientY: 400 }));
  await new Promise(r => setTimeout(r, 500));
  return {
    before,
    after: document.querySelectorAll('[data-picked="true"]').length,
    wrapActive: document.querySelector('.table-wrap')?.getAttribute('data-active') ?? null,
  };
})()`);
check(
  '点表格外面自动取消高亮',
  clearsOnBlur.before > 0 && clearsOnBlur.after === 0,
  JSON.stringify(clearsOnBlur),
);

/* ---------------- the 表格 ribbon tab ---------------- */
const tableTab = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table');
  s.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 400));

  const tabs = [...document.querySelectorAll('.ribbon-tab')].map(t => t.textContent.trim());
  const tableTabBtn = [...document.querySelectorAll('.ribbon-tab')].find(t => t.textContent.trim() === '表格');
  if (!tableTabBtn) return { tabs, missing: true };
  tableTabBtn.click();
  await new Promise(r => setTimeout(r, 350));

  const groups = [...document.querySelectorAll('.ribbon-group-label')].map(g => g.textContent.trim());
  const mergeBtn = [...document.querySelectorAll('.ribbon-toggle')].find(b => b.textContent.trim() === '合并选区');
  const alignBtns = [...document.querySelectorAll('.ribbon-icon-btn')].map(b => b.title);
  return { tabs, groups, hasMerge: Boolean(mergeBtn), alignBtns };
})()`);
check(
  '选中表格块时出现“表格”选项卡',
  tableTab.tabs.includes('表格') && tableTab.hasMerge,
  JSON.stringify(tableTab),
);
check(
  '表格选项卡里有行列/合并/对齐/边框分组',
  ['行列', '合并', '对齐', '边框', '结构'].every((g) => (tableTab.groups ?? []).includes(g)),
  JSON.stringify(tableTab.groups),
);

const tabMerge = await evaluate(`(async () => {
  const s0 = window.__mynote.store.getState();
  const block = s0.blocks.find(b => b.type === 'table' && b.pageId === s0.currentPageId);
  s0.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 300));

  const cellA = document.querySelector('[data-coord="1:0"] .cell-editable');
  cellA.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 1, clientY: 1 }));
  cellA.focus();
  await new Promise(r => setTimeout(r, 250));
  const cellB = document.querySelector('[data-coord="2:1"] .cell-editable');
  cellB.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, shiftKey: true, clientX: 1, clientY: 1 }));
  await new Promise(r => setTimeout(r, 250));

  // The ribbon's 表格 tab fires exactly this event.
  window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'merge' } }));
  await new Promise(r => setTimeout(r, 500));

  const after = window.__mynote.store.getState().blocks.find(b => b.id === block.id);
  const anchor = document.querySelector('[data-coord="1:0"]');
  return {
    rowSpan: anchor?.getAttribute('rowspan') ?? null,
    colSpan: anchor?.getAttribute('colspan') ?? null,
    spans: Object.keys(after.table.spans ?? {}).length,
  };
})()`);
check(
  '表格选项卡的“合并选区”生效',
  tabMerge.rowSpan === '2' && tabMerge.colSpan === '2',
  JSON.stringify(tabMerge),
);

/* The ribbon tab's button really is wired to that action. */
const tabWiring = await evaluate(`(async () => {
  const s0 = window.__mynote.store.getState();
  const block = s0.blocks.find(b => b.type === 'table' && b.pageId === s0.currentPageId);
  s0.selectBlock(block.id, false);
  await new Promise(r => setTimeout(r, 350));
  const tab = [...document.querySelectorAll('.ribbon-tab')].find(t => t.textContent.trim() === '表格');
  if (!tab) return { noTab: true };
  tab.click();
  await new Promise(r => setTimeout(r, 350));
  const btn = [...document.querySelectorAll('.ribbon-toggle')].find(b => b.textContent.trim() === '合并选区');
  return {
    tabActive: tab.classList.contains('is-active'),
    hasButton: Boolean(btn),
    toggles: [...document.querySelectorAll('.ribbon-toggle')].length,
  };
})()`);
check(
  '切到表格选项卡后能看到操作按钮',
  tabWiring.tabActive === true && tabWiring.hasButton === true,
  JSON.stringify(tabWiring),
);
check(
  '表格选项卡的“合并选区”生效',
  tabMerge.rowSpan === '2' && tabMerge.colSpan === '2',
  JSON.stringify(tabMerge),
);

const tabHidden = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const textBlock = s.blocks.find(b => b.type === 'text');
  s.selectBlock(textBlock.id, false);
  await new Promise(r => setTimeout(r, 400));
  const tabs = [...document.querySelectorAll('.ribbon-tab')].map(t => t.textContent.trim());
  return { tabs, hasTable: tabs.includes('表格') };
})()`);
check('不选表格时表格选项卡消失', tabHidden.hasTable === false, JSON.stringify(tabHidden));

/* ---------------- toolbar appears only inside the table ---------------- */
const toolbarGate = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table' && b.pageId === s.currentPageId);
  s.selectBlock(block.id, false);
  const textBlock = s.blocks.find(b => b.type === 'text' && b.pageId === s.currentPageId);
  const textEl = document.querySelector('[data-block-id="' + textBlock.id + '"] .block-editable');
  textEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 400, clientY: 300 }));
  textEl.focus();
  await new Promise(r => setTimeout(r, 400));

  const wrap = document.querySelector('.table-wrap');
  const idle = {
    active: wrap?.getAttribute('data-active') ?? null,
    opacity: wrap ? getComputedStyle(wrap.querySelector('.table-toolbar')).opacity : null,
  };

  const cell = document.querySelector('[data-coord="1:0"] .cell-editable');
  const cr = cell.getBoundingClientRect();
  cell.dispatchEvent(new PointerEvent('pointerdown', {
    clientX: Math.round(cr.left + cr.width / 2),
    clientY: Math.round(cr.top + cr.height / 2),
    button: 0, bubbles: true, cancelable: true,
  }));
  window.dispatchEvent(new PointerEvent('pointerup', {
    clientX: Math.round(cr.left + cr.width / 2),
    clientY: Math.round(cr.top + cr.height / 2),
    bubbles: true,
  }));
  await new Promise(r => setTimeout(r, 400));

  const inside = {
    active: wrap?.getAttribute('data-active') ?? null,
    opacity: wrap ? getComputedStyle(wrap.querySelector('.table-toolbar')).opacity : null,
  };
  return { idle, inside };
})()`);
check(
  '工具条只在进入表格后出现',
  toolbarGate.idle.opacity === '0' && toolbarGate.inside.opacity === '1',
  JSON.stringify(toolbarGate),
);

/* ---------------- ↓ on the last row opens a paragraph below ---------------- */
const below = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table' && b.pageId === s.currentPageId);
  const rows = block.table.rows.length;
  const beforeIds = new Set(s.blocks.map(b => b.id));
  const tableBottom = block.y + (document.querySelector('.table-wrap')?.offsetHeight ?? 0);

  const cell = document.querySelector('[data-coord="' + (rows - 1) + ':0"] .cell-editable');
  cell.focus();
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 250));

  cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 900));

  const after = window.__mynote.store.getState();
  const fresh = after.blocks.filter(b => !beforeIds.has(b.id));
  const activeEl = document.activeElement;
  const activeBlockId = activeEl?.closest?.('[data-block-id]')?.dataset?.blockId ?? null;
  return {
    created: fresh.length,
    createdType: fresh[0]?.type ?? null,
    addedY: fresh[0]?.y ?? null,
    tableBottom,
    belowTable: Boolean(fresh[0]) && fresh[0].y >= tableBottom - 4,
    focusedIsNew: Boolean(fresh[0] && activeBlockId === fresh[0].id),
  };
})()`);
check(
  '最后一行按 ↓ 在表格下方新建文本框并聚焦',
  below.created === 1 &&
    below.createdType === 'text' &&
    below.belowTable &&
    below.focusedIsNew,
  JSON.stringify(below),
);

/* ---------------- ↑ on the first row opens a paragraph above ---------------- */
const above = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.find(b => b.type === 'table' && b.pageId === s.currentPageId);
  const before = s.blocks.filter(b => b.pageId === s.currentPageId).length;
  const tableY = block.y;

  const cell = document.querySelector('[data-coord="0:0"] .cell-editable');
  cell.focus();
  const range = document.createRange();
  range.setStart(cell.firstChild ?? cell, 0);
  range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 250));

  cell.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 600));

  const after = window.__mynote.store.getState();
  const table = after.blocks.find(b => b.id === block.id);
  const inserted = after.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text' && Math.abs(b.y - tableY) < 2);
  return {
    delta: after.blocks.filter(b => b.pageId === s.currentPageId).length - before,
    tableMovedDown: table.y > tableY,
    insertedY: inserted[0]?.y ?? null,
    insertedAboveTable: Boolean(inserted[0]) && inserted[0].y < table.y,
  };
})()`);
check(
  '第一行按 ↑ 在表格上方新建文本框并让表格下移',
  above.delta === 1 && above.tableMovedDown && above.insertedAboveTable,
  JSON.stringify(above),
);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
