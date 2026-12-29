import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

/*
 * Loads the real popup module against a mocked extension runtime and checks:
 *  - fresh desktop detection on open and on "重新检测";
 *  - an honest saved state that survives input edits correctly;
 *  - same-draft retries reuse one clipId, while saved drafts cannot be re-submitted;
 *  - the popup has no offline queue affordance.
 */

const profile = await mkdtemp(join(tmpdir(), 'mynote-clipper-popup-'));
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
const origin = `http://127.0.0.1:${vitePort}`;
const url = `${origin}/tests/clipper-popup-harness.html`;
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
  let harnessReady = false;
  for (let i = 0; i < 300; i += 1) {
    try {
      harnessReady = await evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`);
    } catch {}
    if (harnessReady) break;
    await delay(100);
  }
  if (!harnessReady) throw new Error('Popup harness page did not load');

  const result = await evaluate(`(async () => {
    const html = await (await fetch('/browser-extension/popup.html')).text();
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.body.innerHTML = parsed.body.innerHTML;
    const tick = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const waitFor = async (predicate, label) => {
      for (let i = 0; i < 180; i += 1) {
        if (predicate()) return;
        await tick();
      }
      throw new Error('Timed out waiting for ' + label);
    };
    const session = {};
    let desktop = 'offline';
    let saveMode = 'defer';
    let deferredResolve = null;
    let statusCalls = 0;
    const saveCalls = [];
    const sessionStore = {
      get: async (key) => ({ ...(key in session ? { [key]: session[key] } : {}) }),
      set: async (items) => { Object.assign(session, items); },
      remove: async () => {},
    };
    const status = () => {
      if (desktop === 'offline') return { connected: false, prefs: { defaultMode: 'article' } };
      return {
        connected: true,
        port: 27124,
        prefs: { defaultMode: 'article' },
        catalog: {
          ready: desktop === 'ready',
          demoMode: desktop === 'demo',
          appVersion: '1.0.0',
          currentNotebookId: 'nb-1', currentSectionId: 'sec-1', currentPageId: 'pg-1', currentPageTitle: '测试页面',
          notebooks: [{ id: 'nb-1', name: '测试笔记本', order: 0 }],
          sections: [{ id: 'sec-1', notebookId: 'nb-1', name: '测试分节', order: 0, locked: false }],
        },
      };
    };
    const draftFor = (mode) => ({
      mode, url: 'https://example.com/article', title: '测试文章', html: '<p>正文内容</p>',
      excerpt: '正文摘要', imageUrls: [], adapterName: '通用智能正文',
    });
    globalThis.chrome = {
      runtime: {
        id: 'iifdcgjhgdlepbpphniikhhlbojnggnl',
        sendMessage: async (message) => {
          if (message.type === 'GET_STATUS') {
            statusCalls += 1;
            return status();
          }
          if (message.type === 'SAVE_PREFS') return { ok: true };
          if (message.type === 'ENSURE_CONTENT') return { ok: true };
          if (message.type === 'FOCUS_APP') return { ok: true };
          if (message.type === 'SAVE_DRAFT_CLIP') {
            saveCalls.push(message);
            if (saveMode === 'defer') return new Promise((resolve) => { deferredResolve = resolve; });
            if (saveMode === 'fail') return { ok: false, desktopState: 'ready', error: '目标页面或所在分节已密码锁定，请先解锁' };
            return { ok: true, desktopState: 'ready', pageId: 'pg-saved', assetCount: 0, missingAssetCount: 0 };
          }
          throw new Error('Unexpected runtime message: ' + message.type);
        },
      },
      tabs: {
        query: async () => [{ id: 42, url: 'https://example.com/article', title: '测试文章' }],
        sendMessage: async (_tabId, message) => {
          if (message.type === 'PING') return { ok: true };
          if (message.type === 'EXTRACT') return { ok: true, draft: draftFor(message.mode) };
          if (message.type === 'SHOW_TOAST') return { ok: true };
          throw new Error('Unexpected tab message: ' + message.type);
        },
      },
      storage: { session: sessionStore },
    };

    await import('/browser-extension/src/popup.ts?popup-test=' + Date.now());
    await waitFor(() => document.getElementById('btn-save')?.textContent === '请先启动星月笔记', 'offline button');
    const initialOffline = {
      statusCalls,
      pill: document.getElementById('status-pill').textContent,
      saveText: document.getElementById('btn-save').textContent,
      saveDisabled: document.getElementById('btn-save').disabled,
      hasQueueBanner: Boolean(document.getElementById('queue-banner')),
    };
    desktop = 'ready';
    document.getElementById('btn-recheck').click();
    await waitFor(() => document.getElementById('btn-save')?.textContent === '保存到星月笔记' && !document.getElementById('btn-save').disabled, 'reconnected button');
    const afterRecheck = {
      statusCalls,
      pill: document.getElementById('status-pill').textContent,
      saveText: document.getElementById('btn-save').textContent,
      saveDisabled: document.getElementById('btn-save').disabled,
      selectedSectionValue: document.getElementById('select-section').value,
      selectedSectionText: document.getElementById('select-section').selectedOptions[0]?.textContent ?? '',
    };

    saveMode = 'defer';
    document.getElementById('btn-save').click();
    await waitFor(() => deferredResolve !== null && document.getElementById('btn-save').textContent === '正在保存到星月笔记…', 'saving state');
    const whileSaving = {
      saveText: document.getElementById('btn-save').textContent,
      saveDisabled: document.getElementById('btn-save').disabled,
      modeDisabled: document.querySelector('.mode-btn[data-mode="selection"]').disabled,
      titleDisabled: document.getElementById('input-title').disabled,
    };
    deferredResolve({ ok: true, desktopState: 'ready', pageId: 'pg-saved', assetCount: 0, missingAssetCount: 0 });
    await waitFor(() => document.getElementById('btn-save').textContent === '✓ 已保存', 'saved state');
    const afterSaved = {
      saveText: document.getElementById('btn-save').textContent,
      saveDisabled: document.getElementById('btn-save').disabled,
      result: document.getElementById('result-banner').textContent,
      resultClass: document.getElementById('result-banner').className,
      saveCount: saveCalls.length,
      firstClipId: saveCalls[0].draft.operationId,
      firstTargetSectionId: saveCalls[0].ctx.targetSectionId,
    };
    document.getElementById('btn-save').click();
    await tick();
    const afterDisabledClick = { saveCount: saveCalls.length };
    const sessionKeys = Object.keys(session);
    const recordKey = sessionKeys.find((key) => key.startsWith('xingyue_saved_draft:'));
    const savedRecord = recordKey ? session[recordKey] : null;

    const titleInput = document.getElementById('input-title');
    titleInput.value = '修改后的标题';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    const afterTitleEdit = {
      saveText: document.getElementById('btn-save').textContent,
      saveDisabled: document.getElementById('btn-save').disabled,
      resultHidden: document.getElementById('result-banner').hidden,
    };

    saveMode = 'fail';
    document.getElementById('btn-save').click();
    await waitFor(() => document.getElementById('btn-save').textContent === '重试保存', 'retry state');
    const failedAttempt = {
      clipId: saveCalls.at(-1).draft.operationId,
      saveText: document.getElementById('btn-save').textContent,
      error: document.getElementById('result-banner').textContent,
    };
    saveMode = 'ok';
    document.getElementById('btn-save').click();
    await waitFor(() => document.getElementById('btn-save').textContent === '✓ 已保存', 'retry success');
    const retriedAttempt = {
      clipId: saveCalls.at(-1).draft.operationId,
      saveText: document.getElementById('btn-save').textContent,
      saveDisabled: document.getElementById('btn-save').disabled,
    };

    const tagsInput = document.getElementById('input-tags');
    tagsInput.value = '新标签';
    tagsInput.dispatchEvent(new Event('input', { bubbles: true }));
    desktop = 'offline';
    document.getElementById('btn-recheck').click();
    await waitFor(() => document.getElementById('btn-save').textContent === '请先启动星月笔记', 'offline after saved');
    const offlineAfterEdit = {
      pill: document.getElementById('status-pill').textContent,
      saveDisabled: document.getElementById('btn-save').disabled,
      saveText: document.getElementById('btn-save').textContent,
    };
    delete globalThis.chrome;
    return {
      initialOffline, afterRecheck, whileSaving, afterSaved, afterDisabledClick,
      savedRecord, afterTitleEdit, failedAttempt, retriedAttempt, offlineAfterEdit,
    };
  })()`);

  assert.equal(result.initialOffline.statusCalls, 1, 'opening the popup performs a fresh desktop probe');
  assert.match(result.initialOffline.pill, /未检测到桌面端/);
  assert.equal(result.initialOffline.saveDisabled, true, 'save is unavailable without a running desktop');
  assert.equal(result.initialOffline.saveText, '请先启动星月笔记');
  assert.equal(result.initialOffline.hasQueueBanner, false, 'the offline queue UI is gone');
  assert.equal(result.afterRecheck.statusCalls, 2, '重新检测 performs another live check');
  assert.equal(result.afterRecheck.saveDisabled, false);
  assert.equal(result.afterRecheck.saveText, '保存到星月笔记');
  assert.match(result.afterRecheck.pill, /已连接桌面端 :27124/);
  assert.equal(result.afterRecheck.selectedSectionValue, '__web_clip_default__', 'popup defaults to auto-creating the web clip section when absent');
  assert.match(result.afterRecheck.selectedSectionText, /网页剪辑（自动新建）/);

  assert.equal(result.whileSaving.saveDisabled, true);
  assert.equal(result.whileSaving.saveText, '正在保存到星月笔记…');
  assert.equal(result.whileSaving.modeDisabled, true, 'mode switching is locked during a save');
  assert.equal(result.whileSaving.titleDisabled, true, 'draft edits are locked during a save');
  assert.equal(result.afterSaved.saveText, '✓ 已保存');
  assert.equal(result.afterSaved.saveDisabled, true, 'a successfully saved draft cannot be submitted again');
  assert.match(result.afterSaved.result, /已成功保存/);
  assert.match(result.afterSaved.resultClass, /is-ok/);
  assert.equal(result.afterDisabledClick.saveCount, result.afterSaved.saveCount, 'clicking the saved button creates no extra clip');
  assert.ok(result.afterSaved.firstClipId, 'the popup supplies a stable clip id');
  assert.equal(result.afterSaved.firstTargetSectionId, '__web_clip_default__', 'popup preserves the auto-create sentinel in SAVE_DRAFT_CLIP');
  assert.ok(result.savedRecord?.saved, 'saved state is persisted in session storage for popup reopen');
  assert.equal(result.afterTitleEdit.saveDisabled, false, 'editing the draft allows a distinct new save');
  assert.equal(result.afterTitleEdit.saveText, '保存到星月笔记');
  assert.equal(result.afterTitleEdit.resultHidden, true, 'the old success banner is cleared after editing');
  assert.equal(result.failedAttempt.saveText, '重试保存');
  assert.match(result.failedAttempt.error, /锁定/);
  assert.equal(result.retriedAttempt.clipId, result.failedAttempt.clipId, 'retrying a failed save reuses the same idempotency key');
  assert.equal(result.retriedAttempt.saveText, '✓ 已保存');
  assert.equal(result.offlineAfterEdit.saveDisabled, true);
  assert.equal(result.offlineAfterEdit.saveText, '请先启动星月笔记');
  assert.match(result.offlineAfterEdit.pill, /未检测到桌面端/);

  console.log('PASS web-clipper popup: live probe on open/recheck, saved state, double-submit guard, retry id reuse, and no offline queue');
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
