/**
 * Inline images: pasting a picture into a text box keeps it inside that box
 * (OneNote's model) instead of spawning a separate picture block, and it
 * survives a reload.
 *
 * Usage: node tools/e2e-inline-image.mjs [url]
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

/* Paste an image into the middle of a text box. */
const pasted = await evaluate(`(async () => {
  const s = window.__mynote.store.getState();
  const block = s.blocks.filter(b => b.pageId === s.currentPageId && b.type === 'text')[1];
  const el = document.querySelector('[data-block-id="' + block.id + '"] .block-editable');
  el.focus();
  // caret at the very end
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);

  const canvas = document.createElement('canvas');
  canvas.width = 200; canvas.height = 120;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0078d4'; ctx.fillRect(0, 0, 200, 120);
  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  const file = new File([blob], 'inline.png', { type: 'image/png' });

  const dt = new DataTransfer();
  dt.items.add(file);
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 800));

  const html = window.__mynote.store.getState().blocks.find(b => b.id === block.id).html;
  const img = el.querySelector('img[data-asset-id]');
  return {
    blockId: block.id,
    hasAssetId: Boolean(img?.dataset.assetId),
    srcIsBlob: (img?.getAttribute('src') ?? '').startsWith('blob:'),
    savedHasAssetId: html.includes('data-asset-id'),
    savedSrcEmpty: /<img[^>]*data-asset-id="[^"]+"[^>]*>/.test(html) && !/src="blob:/.test(html),
    renderedWidth: img ? Math.round(img.getBoundingClientRect().width) : 0,
  };
})()`);
check('粘贴的图片进入文本框内部', pasted.hasAssetId === true, JSON.stringify(pasted));
check('图片在页面上正常显示', pasted.srcIsBlob && pasted.renderedWidth > 40, `宽 ${pasted.renderedWidth}px`);
check(
  '保存的数据只留 assetId，不留易失效的 blob 地址',
  pasted.savedHasAssetId && pasted.savedSrcEmpty,
  JSON.stringify({ assetId: pasted.savedHasAssetId, noBlob: pasted.savedSrcEmpty }),
);

/* It must be inside the same block, not a new picture block. */
const blockCount = await api(`return s.blocks.filter(b => b.pageId === s.currentPageId).length`);
check('没有额外生成独立的图片块', blockCount === 6, `${blockCount} 个块`);

/* Reload: the blob URL is gone, so it must be rebuilt from the asset id. */
await sleep(700);
await reloadAndWait();
await sleep(1200);

const afterReload = await evaluate(`(() => {
  const img = document.querySelector('.block-editable img[data-asset-id]');
  if (!img) return { found: false };
  return {
    found: true,
    srcIsBlob: (img.getAttribute('src') ?? '').startsWith('blob:'),
    width: Math.round(img.getBoundingClientRect().width),
  };
})()`);
check(
  '刷新后图片仍在文本框内（按 assetId 重建地址）',
  afterReload.found && afterReload.srcIsBlob && afterReload.width > 40,
  JSON.stringify(afterReload),
);

/* Text after the image still edits normally. */
const textAfter = await evaluate(`(async () => {
  const el = [...document.querySelectorAll('.block-editable')].find(b => b.querySelector('img[data-asset-id]'));
  if (!el) return { ok: false };
  el.focus();
  const img = el.querySelector('img[data-asset-id]');
  const range = document.createRange();
  range.setStartAfter(img);
  range.collapse(true);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return { ok: true, activeIsEditable: document.activeElement === el };
})()`);
await sleep(120);
await send('Input.insertText', { text: '图片后面的文字' });
await sleep(500);
const typedAfterImage = await evaluate(`(() => {
  const el = [...document.querySelectorAll('.block-editable')].find(b => b.querySelector('img[data-asset-id]'));
  return {
    hasText: el ? el.textContent.includes('图片后面的文字') : false,
    stillHasImage: el ? Boolean(el.querySelector('img[data-asset-id]')) : false,
  };
})()`);
check(
  '图片之后可以继续正常输入文字',
  textAfter.ok && typedAfterImage.hasText && typedAfterImage.stillHasImage,
  JSON.stringify({ ...textAfter, ...typedAfterImage }),
);

/* Export must carry the inline image binary. */
const exportCheck = await api(`return (async () => {
  const json = await s.exportJSON();
  const data = JSON.parse(json);
  return { assets: Object.keys(data.assets ?? {}).length };
})()`);
check('导出备份包含内嵌图片', (exportCheck?.assets ?? 0) >= 1, JSON.stringify(exportCheck));

const realErrors = exceptions.filter((e) => !/ResizeObserver|Script error/i.test(e));
check('无运行时异常', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
