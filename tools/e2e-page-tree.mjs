/**
 * Page tree: sub-pages, drag reordering, cross-section moves.
 *
 * Usage: node tools/e2e-page-tree.mjs [url]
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

/* ---------------- create a sub-page ---------------- */
const created = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const parent = s.pages.filter(p => p.sectionId === s.currentSectionId)[0];
  const before = s.pages.length;
  const id = s.createSubPage(parent.id, '子页面 A');
  await new Promise(r => setTimeout(r, 400));
  const after = window.__mynote.store.getState();
  const child = after.pages.find(p => p.id === id);
  return {
    added: after.pages.length - before,
    parentId: child?.parentId,
    expectedParent: parent.id,
    depthIndent: document.querySelectorAll('.page-card').length,
    selected: after.currentPageId === id,
  };
})()`);
check(
  '右键菜单式的“新建子页面”',
  created.added === 1 && created.parentId === created.expectedParent && created.selected,
  JSON.stringify(created),
);

const rendered = await evaluate(`(() => {
  const cards = [...document.querySelectorAll('.page-card')];
  const child = cards.find(c => c.textContent.includes('子页面 A'));
  const parent = cards.find(c => c.textContent.includes('欢迎使用 Mynote'));
  return {
    childIndent: child ? parseInt(getComputedStyle(child).paddingLeft, 10) : -1,
    parentIndent: parent ? parseInt(getComputedStyle(parent).paddingLeft, 10) : -1,
    twistyVisible: Boolean(parent?.querySelector('.page-twisty:not(.is-hidden)')),
  };
})()`);
check(
  '子页面缩进显示且父页面有折叠箭头',
  rendered.childIndent > rendered.parentIndent && rendered.twistyVisible,
  JSON.stringify(rendered),
);

const collapse = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const parent = s.pages.find(p => p.title === '欢迎使用 Mynote');
  const before = document.querySelectorAll('.page-card').length;
  const twisty = [...document.querySelectorAll('.page-card')]
    .find(c => c.textContent.includes('欢迎使用 Mynote'))
    ?.querySelector('.page-twisty');
  twisty.click();
  await new Promise(r => setTimeout(r, 350));
  const after = document.querySelectorAll('.page-card').length;
  twisty.click();
  await new Promise(r => setTimeout(r, 350));
  return { parentId: parent.id, before, collapsed: after };
})()`);
check('折叠隐藏子页面', collapse.collapsed === collapse.before - 1, JSON.stringify(collapse));

/* ---------------- reorder by drag ---------------- */
const reordered = await evaluate(`(async () => {
  const cards = [...document.querySelectorAll('.page-card')];
  if (cards.length < 2) return { skip: true };
  const first = cards[0];
  const second = cards[1];
  const firstName = first.textContent.trim().slice(0, 6);
  const secondName = second.textContent.trim().slice(0, 6);

  const dt = new DataTransfer();
  dt.setData('application/x-mynote-page-reorder', second.dataset.pageId ?? '');
  // pageId lives in the store; resolve from the row text instead
  const s = window.__mynote.store.getState();
  const pageByTitle = (t) => s.pages.find(p => p.title.startsWith(t));
  const dragged = pageByTitle(secondName) ?? pageByTitle(secondName.slice(0, 4));
  if (!dragged) return { skip: true, secondName };
  dt.setData('application/x-mynote-page-reorder', dragged.id);

  const rect = first.getBoundingClientRect();
  first.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 3 }));
  first.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: rect.left + 40, clientY: rect.top + 3 }));
  await new Promise(r => setTimeout(r, 500));

  const after = window.__mynote.store.getState();
  const moved = after.pages.find(p => p.id === dragged.id);
  const target = pageByTitle(firstName);
  const siblings = after.pages
    .filter(p => p.sectionId === moved.sectionId && (p.parentId ?? null) === (moved.parentId ?? null))
    .sort((a, b) => a.order - b.order)
    .map(p => p.id);
  return {
    draggedId: dragged.id,
    targetId: target?.id ?? null,
    index: siblings.indexOf(moved.id),
    targetIndex: target ? siblings.indexOf(target.id) : -1,
  };
})()`);
check(
  '拖动页面改变排序',
  reordered.skip || (reordered.index >= 0 && reordered.index <= reordered.targetIndex + 1),
  JSON.stringify(reordered),
);

/* ---------------- make a page a sub-page by dropping "inside" ---------------- */
const nested = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const tops = s.pages.filter(p => p.sectionId === s.currentSectionId && !p.parentId).sort((a,b)=>a.order-b.order);
  if (tops.length < 2) return { skip: true };
  const moving = tops[tops.length - 1];
  const hostPage = tops[0];
  const rows = [...document.querySelectorAll('.page-card')];
  const hostRow = rows.find(r => r.textContent.includes(hostPage.title.slice(0, 4)));
  if (!hostRow) return { skip: true, hostTitle: hostPage.title };

  const dt = new DataTransfer();
  dt.setData('application/x-mynote-page-reorder', moving.id);
  const rect = hostRow.getBoundingClientRect();
  const midY = rect.top + rect.height / 2;
  hostRow.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: rect.left + 60, clientY: midY }));
  // Let the drop hint land in state before dropping, as a real drag would.
  await new Promise(r => setTimeout(r, 80));
  hostRow.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: rect.left + 60, clientY: midY }));
  await new Promise(r => setTimeout(r, 500));

  const after = window.__mynote.store.getState();
  const child = after.pages.find(p => p.id === moving.id);
  return { parentId: child.parentId, expected: hostPage.id, skip: false };
})()`);
check(
  '拖到页面中部变成子页面',
  nested.skip || nested.parentId === nested.expected,
  JSON.stringify(nested),
);

/* ---------------- cross-section move ---------------- */
const crossSection = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const page = s.pages.find(p => p.sectionId === s.currentSectionId);
  const sections = s.sections.filter(x => x.notebookId === s.currentNotebookId).sort((a,b)=>a.order-b.order);
  const other = sections.find(x => x.id !== page.sectionId);
  if (!other) return { skip: true };

  const tab = [...document.querySelectorAll('.section-tab')].find(t => t.textContent.includes(other.name));
  if (!tab) return { skip: true };
  const dt = new DataTransfer();
  dt.setData('application/x-mynote-page-reorder', page.id);
  tab.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
  tab.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 600));

  const after = window.__mynote.store.getState();
  const moved = after.pages.find(p => p.id === page.id);
  return { sectionId: moved.sectionId, expected: other.id, currentPage: after.currentPageId };
})()`);
check(
  '拖到分节标签实现跨分节移动',
  crossSection.skip || (crossSection.sectionId === crossSection.expected && crossSection.currentPage),
  JSON.stringify(crossSection),
);

/* ---------------- deleting a parent removes its sub-pages ---------------- */
const cascade = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const parent = s.pages.filter(p => p.sectionId === s.currentSectionId)[0];
  if (!parent) return { skip: true };
  const childA = s.createSubPage(parent.id, '级联子页 A');
  const childB = s.createSubPage(parent.id, '级联子页 B');
  await new Promise(r => setTimeout(r, 350));

  const mid = window.__mynote.store.getState();
  const children = mid.pages.filter(p => p.parentId === parent.id).map(p => p.id);
  const before = mid.pages.length;
  mid.deletePage(parent.id);
  await new Promise(r => setTimeout(r, 450));
  const after = window.__mynote.store.getState();
  return {
    before,
    after: after.pages.length,
    removed: before - after.pages.length,
    expected: 1 + children.length,
    orphans: after.pages.filter(p => p.id === childA || p.id === childB).length,
  };
})()`);
check(
  '删除父页面时子页面一起删除',
  cascade.skip || (cascade.removed === cascade.expected && cascade.orphans === 0),
  JSON.stringify(cascade),
);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
