/**
 * Minimal Chrome DevTools Protocol driver: loads a URL, waits for a selector,
 * captures a screenshot and prints browser console output.
 *
 * Usage: node tools/cdp-shot.mjs <url> <out.png> [waitSelector] [evalBeforeShot]
 */
import { readFileSync, writeFileSync } from 'node:fs';

const port = Number(process.env.CDP_PORT || 9333);
const url = process.argv[2] || 'http://127.0.0.1:5173/';
const outFile = process.argv[3] || 'shot.png';
const waitSelector = process.argv[4] || '.app-shell';
// Long scripts go in a file: the shell mangles quotes in inline expressions.
const evalBeforeShot = process.env.EVAL_FILE
  ? readFileSync(process.env.EVAL_FILE, 'utf8')
  : process.argv[5] || '';

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === 'page');
if (!page) throw new Error('no page target found on CDP port ' + port);

const ws = new WebSocket(page.webSocketDebuggerUrl);
const pending = new Map();
const eventWaiters = new Map();
const logs = [];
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
  if (msg.method && eventWaiters.has(msg.method)) {
    const waiters = eventWaiters.get(msg.method);
    eventWaiters.delete(msg.method);
    waiters.forEach((fn) => fn(msg.params));
  }
  if (msg.method === 'Page.loadEventFired' && eventWaiters.has('__load')) {
    const waiters = eventWaiters.get('__load');
    eventWaiters.delete('__load');
    waiters.forEach((fn) => fn(msg.params));
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    logs.push(
      `[console.${msg.params.type}] ` +
        msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '),
    );
  } else if (msg.method === 'Runtime.exceptionThrown') {
    logs.push(
      '[exception] ' +
        (msg.params.exceptionDetails.exception?.description ||
          msg.params.exceptionDetails.text),
    );
  } else if (msg.method === 'Log.entryAdded') {
    logs.push(`[log.${msg.params.entry.level}] ${msg.params.entry.text}`);
  }
});

await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function waitLoad(timeout = 15000) {
  return new Promise((resolve) => {
    const list = eventWaiters.get('__load') ?? [];
    list.push(resolve);
    eventWaiters.set('__load', list);
    setTimeout(resolve, timeout);
  });
}

async function reloadAndWait() {
  const loaded = waitLoad();
  await send('Page.reload', { ignoreCache: true });
  await loaded;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: Number(process.env.VIEWPORT_W || 1560),
  height: Number(process.env.VIEWPORT_H || 940),
  deviceScaleFactor: 1,
  mobile: false,
});

if (process.env.RESET === '1') {
  await send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, 1500));
  await send('Runtime.evaluate', {
    expression: `indexedDB.deleteDatabase('xingyuenote'); localStorage.clear();`,
  });
  await new Promise((r) => setTimeout(r, 400));
}

await send('Page.navigate', { url });
await new Promise((r) => setTimeout(r, 700));
// Always reload so a same-URL navigation cannot keep a stale module graph.
await reloadAndWait();

const deadline = Date.now() + 20000;
let found = false;
while (Date.now() < deadline) {
  const result = await send('Runtime.evaluate', {
    expression: `!!document.querySelector(${JSON.stringify(waitSelector)})`,
  });
  if (result.result?.value) {
    found = true;
    break;
  }
  await new Promise((r) => setTimeout(r, 150));
}

await new Promise((r) => setTimeout(r, 700));

if (process.env.THEME) {
  await send('Runtime.evaluate', {
    expression: `document.documentElement.dataset.theme = ${JSON.stringify(process.env.THEME)}`,
  });
}

if (evalBeforeShot) {
  const result = await send('Runtime.evaluate', {
    expression: evalBeforeShot,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    console.log(
      'EVAL ERROR:',
      result.exceptionDetails.exception?.description || result.exceptionDetails.text,
    );
  } else {
    console.log('eval =>', JSON.stringify(result.result?.value ?? null));
  }
  await new Promise((r) => setTimeout(r, 500));
}

if (process.env.MOUSE) {
  const [mx, my] = process.env.MOUSE.split(',').map(Number);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mx, y: my, buttons: 0 });
  await new Promise((r) => setTimeout(r, 400));
} else {
  // Park the cursor in the bottom-right corner so hover styles do not leak
  // into deterministic screenshots.
  const size = await send('Runtime.evaluate', {
    expression: 'JSON.stringify([window.innerWidth, window.innerHeight])',
    returnByValue: true,
  });
  const [vw, vh] = JSON.parse(size.result?.value ?? '[1560,940]');
  await send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: vw - 4,
    y: vh - 4,
    buttons: 0,
  });
  await new Promise((r) => setTimeout(r, 250));
}

if (process.env.TYPE) {
  await send('Runtime.evaluate', {
    expression: `(() => {
      const el = document.activeElement;
      if (el && el !== document.body && el.tagName === 'INPUT') return el.tagName;
      const input = document.querySelector('.search-input-row input');
      if (input) { input.focus(); return 'focused-input'; }
      return 'none';
    })()`,
    returnByValue: true,
  });
  await send('Input.insertText', { text: process.env.TYPE });
  await new Promise((r) => setTimeout(r, 500));
}

const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(outFile, Buffer.from(shot.data, 'base64'));

console.log(found ? `OK selector ${waitSelector} found` : `TIMEOUT waiting for ${waitSelector}`);
if (logs.length) console.log(logs.join('\n'));
console.log(`saved ${outFile}`);
ws.close();
process.exit(0);
