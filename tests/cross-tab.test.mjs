import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

// Never uses a normal browser profile; only this throwaway directory is passed to Chrome.
const profile = await mkdtemp(join(tmpdir(), 'mynote-cas-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer(); server.on('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
const port = await freePort();
const vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });
let chrome;
const sockets = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(url)).ok) break; } catch {}
    if (vite.exitCode !== null || i === 299) throw new Error('Vite did not start');
    await delay(100);
  }
chrome = spawn(process.env.CHROME_PATH || 'chrome', [
    '--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url,
  ], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 300; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.length) break; } catch {}
    await delay(100);
  }
  if (!targets?.length) throw new Error('Chrome did not start');
  const connect = async (target) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl); sockets.push(ws);
    await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
    let id = 0; const pending = new Map();
    ws.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data); const task = pending.get(message.id);
      if (!task) return; pending.delete(message.id);
      if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const seq = ++id; pending.set(seq, { resolve, reject }); ws.send(JSON.stringify({ id: seq, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    return { send, evaluate };
  };
  const a = await connect(targets.find((t) => t.type === 'page'));
  const waitReady = async (tab) => {
    for (let i = 0; i < 300; i++) { if (await tab.evaluate('!!window.__mynote?.store.getState().ready')) return; await delay(100); }
    throw new Error('application did not load');
  };
  await waitReady(a);
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const b = await connect(target); await waitReady(b);
  const race = await a.evaluate(`(async () => {
    const store=window.__mynote.store;
    const native=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    const tx=native.transaction('notebooks','readwrite');
    let release; const held=new Promise(r=>release=r);
    const keep=()=>{const req=tx.objectStore('notebooks').get('__lock__');req.onsuccess=()=>{if (!window.__raceRelease) keep(); else release();}}; keep();
    const initializing=store.getState().init();
    const resetting=store.getState().resetToSeed();
    await new Promise(r=>setTimeout(r,100)); window.__raceRelease=true; await held;
    await initializing; await resetting; native.close();
    const db=window.__mynote.db, persisted=await db.loadAll();
    return JSON.stringify(store.getState().notebooks)===JSON.stringify(persisted.notebooks);
  })()`);
  assert.equal(race, true, 'replacement must not reuse a stale in-flight initialization');
  // Open a fresh tab after the reset so both start from the same generation.
  await b.send('Page.reload'); await delay(500); await waitReady(b);
  await b.evaluate(`(() => { window.__mynote.store.getState().dismissConflict(); })()`);
  await a.evaluate(`(async () => { const db = window.__mynote.db; db.setCommitHandler(null); db.persistPut('pages', {id:'cas-test', title:'winner'}); await db.flush(); })()`);
  const result = await b.evaluate(`(async () => {
    const db = window.__mynote.db;
    db.persistPut('pages', {id:'cas-test', title:'draft'});
    db.persistPut('trash', {id:'queued-trash', deletedAt:1});
    db.persistDelete('blocks', 'queued-deleted-block');
    let conflict = false; try { await db.flush(); } catch (e) { conflict = e.name === 'GenerationConflictError'; }
    db.persistPut('pages', {id:'cas-test', title:'later draft'});
    await new Promise(r => setTimeout(r, 400));
    let assetConflict = false; try { await db.putAsset({id:'draft-asset', blob:new Blob(['x'])}); } catch (e) { assetConflict = e.name === 'GenerationConflictError'; }
    let trashConflict = false; try { await db.putTrashItem({id:'draft-trash'}); } catch (e) { trashConflict = e.name === 'GenerationConflictError'; }
    let replaceConflict = false; try { await db.replaceAll({notebooks:[],sections:[],pages:[],blocks:[]}); } catch (e) { replaceConflict = e.name === 'GenerationConflictError'; }
    let importConflict = false; try { await db.replaceBackup({notebooks:[],sections:[],pages:[],blocks:[]}, []); } catch (e) { importConflict = e.name === 'GenerationConflictError'; }
    await db.loadAll();
    window.__mynote.store.getState().dismissConflict();
    let retryConflict = false; try { await db.flush(); } catch (e) { retryConflict = e.name === 'GenerationConflictError'; }
    return {conflict, assetConflict, trashConflict, replaceConflict, importConflict, retryConflict, status:db.getSaveStatus(), banner:!!document.querySelector('.conflict-banner')};
  })()`);
  assert.deepEqual(result, { conflict: true, assetConflict: true, trashConflict: true, replaceConflict: true, importConflict: true, retryConflict: true, status: 'error', banner: true });
  const persisted = await a.evaluate(`(async () => { const db=window.__mynote.db; return (await db.loadAll()).pages.find(p=>p.id==='cas-test')?.title; })()`);
  assert.equal(persisted, 'winner');
  const trashBeforeRetry = await a.evaluate(`(async()=>!(await window.__mynote.db.loadTrash()).some(x=>x.id==='queued-trash'))()`);
  assert.equal(trashBeforeRetry, true, 'stale queued trash transaction must abort');
  const retained = await b.evaluate(`(async () => {
    const db=window.__mynote.db;
    const native=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    await new Promise((resolve,reject)=>{const tx=native.transaction('meta','readwrite');tx.objectStore('meta').put({id:'generation',value:db.getGeneration()});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
    native.close(); await db.flush();
    return (await db.loadAll()).pages.find(p=>p.id==='cas-test')?.title;
  })()`);
  assert.equal(retained, 'later draft');
  assert.equal(await b.evaluate(`(async()=> (await window.__mynote.db.loadTrash()).some(x=>x.id==='queued-trash'))()`), true);
  const preserved = await b.evaluate(`(async () => {
    const db=window.__mynote.db;
    await db.putAsset({id:'old-trash-asset',blob:new Blob(['old'])});
    const snapshot=await db.loadAll();
    await db.replaceBackup(snapshot,[{id:'import-asset',blob:new Blob(['new'])}]);
    return !!(await db.getAsset('old-trash-asset')) && !!(await db.getAsset('import-asset'));
  })()`);
  assert.equal(preserved, true);
  console.log('PASS isolated tabs: CAS, queue failure status, asset/trash/replace protection and UI');
} finally {
  for (const ws of sockets) ws.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
