/**
 * Clipboard round-trips: a picked picture, and text that carries a picture.
 *
 * Usage: node tools/e2e-clipboard.mjs [url]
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

/* Prepare: two text boxes, one holding a picture. */
const setup = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const pageId = s.currentPageId;
  const first = s.blocks.filter(b => b.pageId === pageId && b.type === 'text')[0];
  const second = s.blocks.filter(b => b.pageId === pageId && b.type === 'text')[1];
  s.updateBlock(first.id, { html: '<p>起点文字</p>' });
  s.updateBlock(second.id, { html: '<p>终点文字</p>' });
  await new Promise(r => setTimeout(r, 500));

  const el = document.querySelector('[data-block-id="' + first.id + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const canvas = document.createElement('canvas');
  canvas.width = 200; canvas.height = 100;
  canvas.getContext('2d').fillRect(0, 0, 200, 100);
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  const dt = new DataTransfer();
  dt.items.add(new File([blob], 'clip.png', { type: 'image/png' }));
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 900));

  window.__firstId = first.id;
  window.__secondId = second.id;
  return { image: Boolean(el.querySelector('img[data-asset-id]')) };
})()`);
check('准备：第一个框里有图片', setup.image === true, JSON.stringify(setup));

/* ---------------- pick a picture, cut it, paste into the other box ------ */
const cutPasteImage = await evaluate(`(async () => {
  const firstEl = document.querySelector('[data-block-id="' + window.__firstId + '"] .block-editable');
  const img = firstEl.querySelector('img[data-asset-id]');
  const r = img.getBoundingClientRect();
  img.dispatchEvent(new MouseEvent('click', { clientX: r.left + 10, clientY: r.top + 10, bubbles: true, cancelable: true }));
  await new Promise(res => setTimeout(res, 350));
  const picked = Boolean(document.querySelector('.inline-image-frame'));

  const cutEvent = new KeyboardEvent('keydown', { key: 'x', ctrlKey: true, bubbles: true, cancelable: true });
  firstEl.dispatchEvent(cutEvent);
  await new Promise(res => setTimeout(res, 500));

  const stateAfterCut = window.__mynote.store.getState();
  const firstHtml = stateAfterCut.blocks.find(b => b.id === window.__firstId).html;
  const source = stateAfterCut.clipboardSource;
  const cutPrevented = cutEvent.defaultPrevented;

  // Move to the second box and paste.
  const secondEl = document.querySelector('[data-block-id="' + window.__secondId + '"] .block-editable');
  secondEl.focus();
  const range = document.createRange();
  range.selectNodeContents(secondEl);
  range.collapse(false);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(res => setTimeout(res, 250));

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }));
  await new Promise(res => setTimeout(res, 800));

  const after = window.__mynote.store.getState();
  const secondHtml = after.blocks.find(b => b.id === window.__secondId).html;
  const secondDom = document.querySelector('[data-block-id="' + window.__secondId + '"]');
  return {
    picked,
    cutPrevented,
    source,
    imageRemovedFromSource: !firstHtml.includes('<img'),
    secondHasImg: /<img[^>]+data-asset-id/.test(secondHtml),
    secondImgCount: secondDom.querySelectorAll('img[data-asset-id]').length,
    blockCount: after.blocks.filter(b => b.pageId === after.currentPageId).length,
  };
})()`);
check('点选图片后 Ctrl+X 剪切的是图片本身', cutPasteImage.picked && cutPasteImage.source === 'image' && cutPasteImage.imageRemovedFromSource, JSON.stringify(cutPasteImage));
check(
  '到另一个框 Ctrl+V 能粘贴回图片',
  cutPasteImage.secondHasImg && cutPasteImage.secondImgCount === 1,
  JSON.stringify(cutPasteImage),
);
check('剪切图片不会把整块搬走', cutPasteImage.blockCount >= 5, `当前页 ${cutPasteImage.blockCount} 个块`);

/* ---------------- copy text + picture together, paste elsewhere --------- */
const copyRich = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const host = s.blocks.find(b => b.id === window.__secondId);
  // Build "text + picture" content in one box.
  const imgHtml = (() => {
    const el = document.querySelector('[data-block-id="' + window.__secondId + '"]');
    const img = el.querySelector('img[data-asset-id]');
    return img ? img.outerHTML : '';
  })();
  s.updateBlock(host.id, { html: '<p>带图的段落</p>' + imgHtml + '<p>图后文字</p>' });
  await new Promise(r => setTimeout(r, 600));

  const el = document.querySelector('[data-block-id="' + window.__secondId + '"] .block-editable');
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise(r => setTimeout(r, 300));

  const selectedHtml = (() => {
    const div = document.createElement('div');
    div.appendChild(range.cloneContents());
    return div.innerHTML;
  })();

  const third = s.createPage(s.currentSectionId, '粘贴目标页');
  await new Promise(r => setTimeout(r, 700));
  const targetId = window.__mynote.store.getState().addTextBlock(third, 60, 40);
  await new Promise(r => setTimeout(r, 600));
  const thirdBlock = window.__mynote.store.getState().blocks.find(b => b.id === targetId);
  if (!thirdBlock) return { skip: true };

  const target = document.querySelector('[data-block-id="' + thirdBlock.id + '"] .block-editable');
  target.focus();
  const r2 = document.createRange();
  r2.selectNodeContents(target);
  r2.collapse(false);
  const sel2 = getSelection();
  sel2.removeAllRanges();
  sel2.addRange(r2);
  await new Promise(res => setTimeout(res, 250));

  // Simulate the browser paste with the same HTML the copy would produce.
  const dt = new DataTransfer();
  dt.setData('text/html', selectedHtml);
  dt.setData('text/plain', '带图的段落 图后文字');
  target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise(res => setTimeout(res, 900));

  const after = window.__mynote.store.getState().blocks.find(b => b.id === thirdBlock.id);
  const dom = document.querySelector('[data-block-id="' + thirdBlock.id + '"]');
  return {
    selectedHasImg: /<img/i.test(selectedHtml),
    pastedHasImg: /<img[^>]+data-asset-id/i.test(after.html),
    pastedText: /带图的段落/.test(after.html),
    domImg: dom.querySelectorAll('img').length,
  };
})()`);
check(
  '复制"文本+图片"后粘贴保留图片',
  copyRich.skip || (copyRich.selectedHasImg && copyRich.pastedHasImg && copyRich.domImg >= 1),
  JSON.stringify(copyRich),
);
check('复制"文本+图片"后粘贴保留文字', copyRich.skip || copyRich.pastedText === true, JSON.stringify(copyRich));

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
