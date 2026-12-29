import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

/*
 * Exercises the real MV3 background module with a mocked Chrome runtime and
 * loopback desktop responses. It guards the direct-save-only contract:
 * desktop availability is probed live and failed saves are never queued.
 */

const profile = await mkdtemp(join(tmpdir(), 'mynote-clipper-background-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(() => resolve(port));
  });
});
const port = await freePort();
const vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });
let chrome;
let ws;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(url)).ok) break; } catch {}
    if (vite.exitCode !== null || i === 299) throw new Error('Vite did not start');
    await delay(100);
  }
  const chromePath = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 300; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (targets.length) break;
    } catch {}
    await delay(100);
  }
  if (!targets?.length) throw new Error('Chrome did not start');
  ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    message.error ? task.reject(new Error(message.error.message)) : task.resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  let ready = false;
  for (let i = 0; i < 300; i++) {
    try {
      ready = await evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`);
    } catch {}
    if (ready) break;
    await delay(100);
  }
  if (!ready) throw new Error('Background test page did not load');

  const result = await evaluate(`(async () => {
    const local = {};
    const session = {};
    const listeners = {};
    const calls = [];
    const originalFetch = window.fetch.bind(window);
    const extensionId = 'iifdcgjhgdlepbpphniikhhlbojnggnl';
    let running = false;
    let ready = true;
    let demo = false;
    const response = (data, status = 200) => new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
    const storageArea = (store) => ({
      get: async (keys) => {
        if (typeof keys === 'string') return Object.prototype.hasOwnProperty.call(store, keys) ? { [keys]: store[keys] } : {};
        return { ...store };
      },
      set: async (items) => { Object.assign(store, items); },
      remove: async (keys) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
      },
    });
    globalThis.chrome = {
      runtime: {
        id: extensionId,
        onMessage: { addListener: (fn) => { listeners.message = fn; } },
        onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
        onStartup: { addListener: (fn) => { listeners.startup = fn; } },
      },
      storage: { local: storageArea(local), session: storageArea(session) },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      contextMenus: {
        removeAll: (callback) => callback?.(),
        create: () => {},
        onClicked: { addListener: () => {} },
      },
      commands: { onCommand: { addListener: () => {} } },
      tabs: {
        query: async () => [],
        sendMessage: async () => { throw new Error('no receiver'); },
        captureVisibleTab: async () => '',
      },
      scripting: { executeScript: async () => [] },
    };
    window.fetch = async (input, init = {}) => {
      const target = typeof input === 'string' ? input : input.url;
      if (!target.startsWith('http://127.0.0.1:')) return originalFetch(input, init);
      const parsed = new URL(target);
      calls.push({
        path: parsed.pathname,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init.headers).entries()),
        body: typeof init.body === 'string' ? init.body : null,
      });
      if (!running) throw new TypeError('Failed to fetch');
      if (parsed.pathname === '/api/v1/health') {
        return response({ ok: true, app: 'xingyuenote', version: '1.0.0', ready, demoMode: demo });
      }
      if (parsed.pathname === '/api/v1/catalog') {
        return response({
          ready, demoMode: demo, appVersion: '1.0.0',
          currentNotebookId: 'nb-1', currentSectionId: 'sec-1', currentPageId: 'pg-1', currentPageTitle: '测试页',
          notebooks: [{ id: 'nb-1', name: '测试笔记本', order: 0 }],
          sections: [{ id: 'sec-1', notebookId: 'nb-1', name: '测试分节', order: 0, locked: false }],
        });
      }
      if (parsed.pathname === '/api/v1/clips') {
        return response({ ok: true, pageId: 'pg-clip', blockIds: ['blk-clip'], assetCount: 0, missingAssetCount: 0 });
      }
      return response({ ok: false, error: 'not found' }, 404);
    };

    await import('/browser-extension/src/background.ts?background-test=' + Date.now());
    const invoke = (message) => new Promise((resolve, reject) => {
      let responded = false;
      const timer = setTimeout(() => { if (!responded) reject(new Error('background message timed out: ' + message.type)); }, 3000);
      const returned = listeners.message(message, {}, (reply) => {
        responded = true;
        clearTimeout(timer);
        resolve(reply);
      });
      if (returned !== true && !responded) {
        clearTimeout(timer);
        resolve(undefined);
      }
    });
    const draft = {
      mode: 'article', url: 'https://example.com/article', title: '背景测试',
      html: '<p>正文</p>', excerpt: '正文', imageUrls: [], operationId: 'bg-attempt-1',
    };
    const ctx = { targetSectionId: 'sec-1', targetPageId: 'pg-target', appendToCurrentPage: true, tags: ['测试'] };

    running = false;
    const offlineStatus = await invoke({ type: 'GET_STATUS' });
    const offlineSave = await invoke({ type: 'SAVE_DRAFT_CLIP', draft, ctx });
    const queueAfterOffline = Object.prototype.hasOwnProperty.call(local, 'xingyue_clip_queue');

    running = true; ready = true; demo = false;
    const onlineStatus = await invoke({ type: 'GET_STATUS' });
    const privateImageDraft = { ...draft, imageUrls: ['http://127.0.0.1/private-pic.png'] };
    const onlineSave = await invoke({ type: 'SAVE_DRAFT_CLIP', draft: privateImageDraft, ctx });
    const clipCall = calls.find((call) => call.path === '/api/v1/clips');
    const clipBody = clipCall?.body ? JSON.parse(clipCall.body) : null;

    // Without an explicit targetSectionId or userSelectedSection preference,
    // background must emit the default auto-create web clip section marker.
    const defaultSecSave = await invoke({
      type: 'SAVE_DRAFT_CLIP',
      draft: { ...draft, operationId: 'bg-default-sec-1' },
      ctx: {},
    });
    const defaultSecCall = calls.filter((call) => call.path === '/api/v1/clips').at(-1);
    const defaultSecBody = defaultSecCall?.body ? JSON.parse(defaultSecCall.body) : null;

    const fullpageSave = await invoke({
      type: 'SAVE_FULLPAGE_CLIP',
      url: 'https://example.com/long',
      title: '长图分页',
      slices: [
        { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', alt: '长图分页（第 1/2 页）', mime: 'image/png' },
        { dataUrl: 'data:image/webp;base64,UklGRg==', alt: '长图分页（第 2/2 页）', mime: 'image/webp' },
      ],
      ctx: {},
    });
    const fullpageCall = calls.filter((call) => call.path === '/api/v1/clips').at(-1);
    const fullpageBody = fullpageCall?.body ? JSON.parse(fullpageCall.body) : null;

    ready = true; demo = true;
    const demoBefore = calls.filter((call) => call.path === '/api/v1/clips').length;
    const demoSave = await invoke({ type: 'SAVE_DRAFT_CLIP', draft, ctx });
    const demoClips = calls.filter((call) => call.path === '/api/v1/clips').length - demoBefore;

    demo = false; ready = false;
    const startingBefore = calls.filter((call) => call.path === '/api/v1/clips').length;
    const startingSave = await invoke({ type: 'SAVE_DRAFT_CLIP', draft, ctx });
    const startingClips = calls.filter((call) => call.path === '/api/v1/clips').length - startingBefore;

    window.fetch = originalFetch;
    delete globalThis.chrome;
    return {
      offlineStatus, offlineSave, queueAfterOffline, onlineStatus, onlineSave,
      clipCallHeaders: clipCall?.headers ?? {}, clipBody,
      defaultSecSave, defaultSecBody, fullpageSave, fullpageBody,
      demoSave, demoClips, startingSave, startingClips,
      persistedQueue: Object.prototype.hasOwnProperty.call(local, 'xingyue_clip_queue'),
      localKeys: Object.keys(local),
    };
  })()`);

  assert.equal(result.offlineStatus.connected, false, 'opening the popup probes a missing desktop as disconnected');
  assert.ok(!('queueLength' in result.offlineStatus), 'status no longer reports an offline queue');
  assert.equal(result.offlineSave.ok, false, 'a missing desktop refuses the save instead of queueing it');
  assert.equal(result.offlineSave.desktopState, 'offline');
  assert.match(result.offlineSave.error, /未检测到.*桌面端/);
  assert.equal(result.offlineSave.queued, undefined, 'the direct-save contract exposes no queued state');
  assert.equal(result.queueAfterOffline, false, 'no offline queue key is created');
  assert.equal(result.persistedQueue, false, 'no save path writes a legacy offline queue');

  assert.equal(result.onlineStatus.connected, true, 'the next probe detects a running desktop');
  assert.equal(result.onlineStatus.port, 27124);
  assert.equal(result.onlineStatus.catalog.ready, true);
  assert.ok(!('flushed' in result.onlineStatus), 'status checks no longer run a queue flush');
  assert.equal(result.onlineSave.ok, true);
  assert.equal(result.onlineSave.pageId, 'pg-clip');
  assert.equal(result.onlineSave.missingAssetCount, 1, 'private-address image fetches are refused and reported missing');
  assert.equal(result.clipBody.clipId, 'bg-attempt-1', 'the popup operation id is used as the idempotency key');
  assert.equal(result.clipBody.targetPageId, 'pg-target', 'the collected target page is sent without a delayed re-resolution');
  assert.equal(result.clipBody.appendToCurrentPage, true);
  assert.deepEqual(result.clipBody.tags, ['测试']);
  assert.equal(result.clipCallHeaders['x-xingyue-extension'], 'iifdcgjhgdlepbpphniikhhlbojnggnl', 'requests identify the pinned extension');
  assert.equal(result.clipCallHeaders['x-xingyue-clipper'], 'xingyue-web-clipper');

  assert.equal(result.defaultSecSave.ok, true);
  assert.equal(result.defaultSecBody.targetSectionId, '__web_clip_default__', 'default saves carry the auto-create web clip section sentinel');
  assert.equal(result.fullpageSave.ok, true);
  assert.equal(result.fullpageBody.mode, 'full-page');
  assert.equal(result.fullpageBody.targetSectionId, '__web_clip_default__');
  assert.equal(result.fullpageBody.assets.length, 2);
  assert.equal(result.fullpageBody.assets[0].mime, 'image/png');
  assert.equal(result.fullpageBody.assets[1].mime, 'image/webp');
  assert.equal(result.fullpageBody.assets[0].url, 'https://clip.xingyuenote.local/fullpage-page-1.png');
  assert.equal(result.fullpageBody.assets[1].url, 'https://clip.xingyuenote.local/fullpage-page-2.webp');
  assert.ok(result.fullpageBody.html.includes('src="https://clip.xingyuenote.local/fullpage-page-1.png"'), 'full-page payload includes fallback img html for page 1');
  assert.ok(result.fullpageBody.html.includes('src="https://clip.xingyuenote.local/fullpage-page-2.webp"'), 'full-page payload includes fallback img html for page 2');

  assert.equal(result.demoSave.ok, false);
  assert.equal(result.demoSave.desktopState, 'demo');
  assert.match(result.demoSave.error, /演示模式/);
  assert.equal(result.demoClips, 0, 'demo mode is rejected without attempting a clip POST');
  assert.equal(result.startingSave.ok, false);
  assert.equal(result.startingSave.desktopState, 'starting');
  assert.match(result.startingSave.error, /正在启动/);
  assert.equal(result.startingClips, 0, 'a loading desktop is rejected without queueing');

  console.log('PASS web-clipper background: live desktop probing, direct-save-only rejection, target/idempotency payload, demo/starting gates');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await new Promise((resolve) => chrome.once('exit', resolve));
  }
  if (vite.exitCode === null) {
    vite.kill();
    await new Promise((resolve) => vite.once('exit', resolve));
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
