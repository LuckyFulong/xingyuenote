/**
 * Captures the canvas mid-drag so the snap guides are visible in the shot.
 * Usage: node tools/shot-drag.mjs [url] [out.png]
 */
import { writeFileSync } from 'node:fs';

const port = Number(process.env.CDP_PORT || 9333);
const url = process.argv[2] || 'http://127.0.0.1:5173/';
const outFile = process.argv[3] || '.shots/drag.png';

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
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description);
  return res.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 1560, height: 940, deviceScaleFactor: 1, mobile: false,
});
await send('Page.navigate', { url });
await sleep(1600);
await evaluate(`document.documentElement.dataset.theme = 'light'`);
await sleep(300);

const started = await evaluate(`(() => {
  const blocks = [...document.querySelectorAll('.block')];
  const block = blocks[1];
  if (!block) return 'NO_BLOCK';
  const handle = block.querySelector('.move-bar-grip');
  const r = handle.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  window.__dragCtx = { cx, cy };
  handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }));
  return 'DOWN';
})()`);
console.log('pointerdown:', started);

/* Move in small increments so the handler sees a realistic drag. */
for (const dx of [80, 200, 340, 460, 532]) {
  await evaluate(`(() => {
    const { cx, cy } = window.__dragCtx;
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: cx + ${dx}, clientY: cy + 6, bubbles: true }));
    return true;
  })()`);
  await sleep(40);
}
await sleep(250);

const guides = await evaluate(
  `[...document.querySelectorAll('.snap-guide')].map(el => el.className)`,
);
console.log('guides:', JSON.stringify(guides));

const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(outFile, Buffer.from(shot.data, 'base64'));
console.log('saved', outFile);

await evaluate(`(() => {
  const { cx, cy } = window.__dragCtx;
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: cx + 532, clientY: cy + 6, bubbles: true }));
  return true;
})()`);

ws.close();
process.exit(0);
