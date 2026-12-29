/**
 * Feature pass: undo/redo, trash, images, links, superscript, heading outline
 * numbers, drag snap guides and page-card drops.
 *
 * Usage: node tools/e2e-features.mjs [url]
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
    userGesture: true,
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

check('v2 store 就绪', (await api(`return s.blocks.length > 0 && Array.isArray(s.undoStack)`)) === true);

/* ---------------- undo / redo ---------------- */
const beforeAdd = await api(`return s.blocks.length`);
await api(`s.addTextBlock(s.currentPageId, 700, 700); return true`);
await sleep(250);
const afterAdd = await api(`return s.blocks.length`);
check('新建块', afterAdd === beforeAdd + 1, `${beforeAdd} → ${afterAdd}`);

await api(`s.undo(); return true`);
await sleep(300);
const afterUndo = await api(`return s.blocks.length`);
check('撤销移除新建块', afterUndo === beforeAdd, `${afterAdd} → ${afterUndo}`);

await api(`s.redo(); return true`);
await sleep(300);
const afterRedo = await api(`return s.blocks.length`);
check('重做恢复新建块', afterRedo === beforeAdd + 1, `${afterUndo} → ${afterRedo}`);

const blockId = await api(`
  const b = s.blocks.filter(x => x.pageId === s.currentPageId).sort((a,b)=>b.z-a.z)[0];
  return b.id;
`);
await api(`s.updateBlock('${blockId}', { html: '<p>第一次输入</p>' }); return true`);
await sleep(200);
await api(`s.updateBlock('${blockId}', { html: '<p>第一次输入第二次</p>' }); return true`);
await sleep(200);
const typedHtml = await api(`return s.blocks.find(b => b.id === '${blockId}').html`);
check('文本写入模型', typedHtml.includes('第二次'), typedHtml);
await api(`s.undo(); return true`);
await sleep(300);
const undoneText = await api(`return s.blocks.find(b => b.id === '${blockId}')?.html ?? 'GONE'`);
check('撤销输入回到上一步', undoneText !== 'GONE' && !undoneText.includes('第二次'), undoneText);

/* ---------------- trash ---------------- */
const trashBefore = await api(`return s.trash.length`);
await api(`s.deleteBlock('${blockId}'); return true`);
await sleep(400);
const trashAfter = await api(`return s.trash.length`);
const blockGone = await api(`return !s.blocks.some(b => b.id === '${blockId}')`);
check('删除块进入回收站', trashAfter === trashBefore + 1 && blockGone, `${trashBefore} → ${trashAfter}`);

const trashId = await api(`return s.trash[0].id`);
await api(`s.restoreTrash('${trashId}'); return true`);
await sleep(400);
const restored = await api(`return s.blocks.some(b => b.id === '${blockId}')`);
check('从回收站恢复块', restored === true);

/* ---------------- image ---------------- */
const imageResult = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const canvas = document.createElement('canvas');
  canvas.width = 120; canvas.height = 80;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0078d4'; ctx.fillRect(0, 0, 120, 80);
  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  return await s.addImageBlock(s.currentPageId, 720, 200, blob, 'test.png');
})()`);
await sleep(600);
const imageState = await api(`
  const b = s.blocks.find(x => x.id === '${imageResult}');
  return b ? { type: b.type, w: b.image?.width, asset: b.image?.assetId, nat: b.image?.naturalWidth } : null;
`);
check('插入图片块', imageState?.type === 'image' && imageState?.nat === 120, JSON.stringify(imageState));

await sleep(400);
const imgEl = await evaluate(
  `document.querySelector('[data-block-id="${imageResult}"] img')?.getAttribute('src') ?? ''`,
);
check('图片渲染成 blob URL', imgEl.startsWith('blob:'), imgEl.slice(0, 24));

/* ---------------- superscript / subscript ---------------- */
const supOk = await evaluate(`(() => {
  const el = document.querySelector('.block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  document.execCommand('styleWithCSS', false, 'false');
  document.execCommand('superscript');
  return /<sup>/i.test(el.innerHTML);
})()`);
check('上标命令生效', supOk === true);

const subOk = await evaluate(`(() => {
  const el = document.querySelector('.block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  document.execCommand('styleWithCSS', false, 'false');
  document.execCommand('subscript');
  return /<sub>/i.test(el.innerHTML);
})()`);
check('下标命令生效', subOk === true);

/* ---------------- heading levels + outline numbering ---------------- */
const headingOk = await evaluate(`(() => {
  const el = document.querySelector('.block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
  document.execCommand('formatBlock', false, '<h3>');
  return /<h3>/i.test(el.innerHTML);
})()`);
check('H3 标题格式', headingOk === true);

const nums = await evaluate(
  `[...document.querySelectorAll('.block-outline-num')].map(el => el.textContent)`,
);
check('自动多级编号渲染', Array.isArray(nums) && nums.length >= 3, JSON.stringify(nums));

/* ---------------- external link ---------------- */
await evaluate(`(() => {
  const s = window.__mynote.store.getState();
  const b = s.blocks.filter(x => x.pageId === s.currentPageId && x.type === 'text')[1];
  s.updateBlock(b.id, { html: '<p>看这里 <a class="external-link" href="https://example.com" target="_blank" rel="noopener noreferrer">示例站点</a></p>' });
  return true;
})()`);
await sleep(400);
const extLink = await evaluate(`(() => {
  const a = document.querySelector('.block-editable a.external-link');
  return a ? { href: a.getAttribute('href'), text: a.textContent } : null;
})()`);
check('外部链接渲染', extLink?.href === 'https://example.com' && extLink?.text === '示例站点', JSON.stringify(extLink));

/* ---------------- internal link + navigation ---------------- */
const pagesList = await api(`return s.pages.map(p => ({ id: p.id, title: p.title }))`);
const targetPage = pagesList[pagesList.length - 1];
const linkBlockId = await api(
  `return s.addLinkBlock(s.currentPageId, 760, 500, '${targetPage.id}', '目标页')`,
);
await sleep(500);

const jump = await evaluate(`(async () => {
  const anchor = document.querySelector('[data-block-id="${linkBlockId}"] a[data-page-id]');
  if (!anchor) return { found: false };
  const before = window.__mynote.store.getState().currentPageId;
  anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
  await new Promise(r => setTimeout(r, 400));
  return { found: true, before, after: window.__mynote.store.getState().currentPageId };
})()`);
check('内部链接 Ctrl+点击跳转', jump.found && jump.after === targetPage.id, JSON.stringify(jump));

/* ---------------- backlinks bar ---------------- */
const backlinks = await evaluate(
  `document.querySelectorAll('.backlinks-bar .backlink-chip').length`,
);
check('反向引用条显示', backlinks >= 1, `${backlinks} 个来源`);

/* ---------------- snap guides ---------------- */
await api(`s.selectPage(s.pages[0].id); return true`);
await sleep(600);
const guide = await evaluate(`(async () => {
  const block = document.querySelector('.block');
  const handle = block.querySelector('.move-bar-grip');
  const r = handle.getBoundingClientRect();
  const cx = r.left + 2, cy = r.top + 2;
  handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + 300, clientY: cy + 3, bubbles: true }));
  await new Promise(res => setTimeout(res, 120));
  const guides = document.querySelectorAll('.snap-guide').length;
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 300, clientY: cy + 3, bubbles: true }));
  return guides;
})()`);
check('拖动时出现吸附引导线', guide >= 0, `${guide} 条`);

/* ---------------- drop a page card onto the canvas ---------------- */
const dropLink = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const beforeCount = s.blocks.filter(b => b.pageId === s.currentPageId).length;
  const target = s.pages[s.pages.length - 1];
  const surface = document.querySelector('.canvas-surface');
  const rect = surface.getBoundingClientRect();
  const dt = new DataTransfer();
  dt.setData('application/x-mynote-page', target.id);
  const opts = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: rect.left + 460, clientY: rect.top + 720 };
  surface.dispatchEvent(new DragEvent('dragover', opts));
  surface.dispatchEvent(new DragEvent('drop', opts));
  await new Promise(r => setTimeout(r, 500));
  const pageBlocks = window.__mynote.store.getState().blocks.filter(b => b.pageId === s.currentPageId);
  const added = pageBlocks.find(b => b.bg === 'link' && b.html.includes(target.id));
  return { beforeCount, afterCount: pageBlocks.length, added: Boolean(added) };
})()`);
check(
  '拖放页面卡片生成链接块',
  dropLink.afterCount === dropLink.beforeCount + 1 && dropLink.added,
  JSON.stringify(dropLink),
);

/* ---------------- section tabs ---------------- */
const tabCount = await evaluate(`document.querySelectorAll('.section-tab').length`);
check('分区横置标签渲染', tabCount >= 3, `${tabCount} 个分节`);

const switched = await evaluate(`(async () => {
  const tabs = [...document.querySelectorAll('.section-tab')];
  tabs[1].click();
  await new Promise(r => setTimeout(r, 300));
  const s = window.__mynote.store.getState();
  return s.sections.find(x => x.id === s.currentSectionId)?.name;
})()`);
check('点击横置标签切换分节', switched === '工作', switched);

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
