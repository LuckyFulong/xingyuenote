/**
 * Captures the marquee (mid-drag) and the resulting multi-selection.
 * Usage: node tools/shot-marquee.mjs [url]
 */
import { writeFileSync } from 'node:fs';

const port = Number(process.env.CDP_PORT || 9333);
const url = process.argv[2] || 'http://127.0.0.1:5173/';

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

async function shoot(path) {
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path, Buffer.from(shot.data, 'base64'));
  console.log('saved', path);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1560, height: 940, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(1600);
await evaluate(`document.documentElement.dataset.theme = 'light'`);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1540, y: 920, buttons: 0 });
await evaluate(`window.__mynote.store.getState().clearSelection()`);
await sleep(300);

/* Mid-drag marquee. */
await evaluate(`(async () => {
  const surface = document.querySelector('.canvas-surface');
  const rect = surface.getBoundingClientRect();
  const sx = rect.left + 18;
  const sy = rect.top + 112;
  window.__mq = { sx, sy };
  surface.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, button: 0, bubbles: true, cancelable: true }));
  for (const [dx, dy] of [[220, 160], [560, 380], [880, 620]]) {
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: sx + dx, clientY: sy + dy, bubbles: true }));
    await new Promise(r => setTimeout(r, 50));
  }
  return 'dragging';
})()`);
await sleep(250);
await shoot('.shots/v3-marquee.png');

/* Release → selection + action bar. */
await evaluate(`(async () => {
  const { sx, sy } = window.__mq;
  window.dispatchEvent(new PointerEvent('pointerup', { clientX: sx + 880, clientY: sy + 620, bubbles: true }));
  await new Promise(r => setTimeout(r, 500));
  return window.__mynote.store.getState().selection.length;
})()`);
await sleep(300);
const selected = await evaluate(`window.__mynote.store.getState().selection.length`);
console.log('selected:', selected);
await shoot('.shots/v3-selection.png');

ws.close();
process.exit(0);
