import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const profile = await mkdtemp(join(tmpdir(), 'mynote-templates-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer(); server.on('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
const port = await freePort(), vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let chrome, ws;
try {
  for (let i = 0; i < 300; i++) { try { if ((await fetch(url)).ok) break; } catch {} if (i === 299) throw Error('Vite did not start'); await delay(100); }
  chrome = spawn(process.env.CHROME_PATH || 'chrome', ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 300; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.length) break; } catch {} await delay(100); }
  if (!targets?.length) throw Error('Chrome did not start');
  ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', ({ data }) => { const msg = JSON.parse(data), task = pending.get(msg.id); if (!task) return; pending.delete(msg.id); msg.error ? task.reject(Error(msg.error.message)) : task.resolve(msg.result); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async (expression) => { const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; };
  const waitFor = async (expression) => { for (let i = 0; i < 300; i++) { if (await evaluate(expression)) return; await delay(100); } throw Error(`Timed out: ${expression}`); };
  await waitFor('!!window.__mynote?.store.getState().ready');
  for (const [label, heading] of [['会议记录', '会议议题'], ['知识整理', '核心概念']]) {
    await evaluate(`[...document.querySelectorAll('.ribbon-tab')].find(b=>b.textContent.trim()==='插入').click()`);
    await waitFor(`!!document.querySelector('[aria-label="页面模板"]')`);
    await evaluate(`document.querySelector('[aria-label="页面模板"]').click()`);
    await waitFor(`Array.from(document.querySelectorAll('.template-menu-new')).some(el => el.textContent.includes(${JSON.stringify(label)}))`);
    await evaluate(`Array.from(document.querySelectorAll('.template-menu-new')).find(el => el.textContent.includes(${JSON.stringify(label)})).click()`);
    await waitFor(`document.querySelector('[contenteditable="true"]')?.textContent.includes(${JSON.stringify(heading)})`);
    const created = await evaluate(`(async()=>{const {store,db}=window.__mynote;await db.flush();const s=store.getState(),page=s.pages.find(p=>p.id===s.currentPageId),blocks=s.blocks.filter(b=>b.pageId===page.id);return {page,blocks}})()`);
    assert.equal(created.page.title, label);
    assert.equal(created.blocks.length, 1);
    assert.match(created.blocks[0].html, new RegExp(heading));
    assert.match(created.blocks[0].html, /<h3>/);

    // The first undo reverses template content initialization, and redo restores it.
    await evaluate(`window.__mynote.store.getState().undo()`);
    const undone = await evaluate(`window.__mynote.store.getState().blocks.filter(b=>b.pageId===${JSON.stringify(created.page.id)})`);
    assert.equal(undone.length, 1);
    assert.equal(undone[0].html, '');
    await evaluate(`window.__mynote.store.getState().redo()`);
    await evaluate('window.__mynote.db.flush()');
    await send('Page.enable');
    const loaded = new Promise((resolve) => { const handler = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { ws.removeEventListener('message', handler); resolve(); } }; ws.addEventListener('message', handler); });
    await send('Page.reload'); await loaded;
    await waitFor('!!window.__mynote?.store.getState().ready');
    const persisted = await evaluate(`(async()=>{const data=await window.__mynote.db.loadAll();return {page:data.pages.find(p=>p.id===${JSON.stringify(created.page.id)}),blocks:data.blocks.filter(b=>b.pageId===${JSON.stringify(created.page.id)})}})()`);
    assert.equal(persisted.page.title, label);
    assert.equal(persisted.blocks.length, 1);
    assert.equal(persisted.blocks[0].html, created.blocks[0].html);
    await waitFor(`Array.from(document.querySelectorAll('.page-card')).some(el=>el.textContent.includes(${JSON.stringify(label)}))`);
    await evaluate(`Array.from(document.querySelectorAll('.page-card')).find(el=>el.textContent.includes(${JSON.stringify(label)})).click()`);
    await waitFor(`document.querySelector('[contenteditable="true"]')?.textContent.includes(${JSON.stringify(heading)})`);
    await evaluate(`(()=>{const editor=document.querySelector('[contenteditable="true"]');editor.insertAdjacentHTML('beforeend','<p>测试编辑</p>');editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'测试编辑'}))})()`);
    assert.match(await evaluate(`window.__mynote.store.getState().blocks.find(b=>b.pageId===${JSON.stringify(created.page.id)}).html`), /测试编辑/);
    await evaluate('window.__mynote.store.getState().undo()');
    const afterEditUndo = await evaluate(`window.__mynote.store.getState().blocks.filter(b=>b.pageId===${JSON.stringify(created.page.id)})`);
    assert.equal(afterEditUndo.length, 1);
    assert.match(afterEditUndo[0].html, new RegExp(heading));
    assert.doesNotMatch(afterEditUndo[0].html, /测试编辑/);
  }
  console.log('PASS isolated template menu, undo/redo and persistence');

} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
