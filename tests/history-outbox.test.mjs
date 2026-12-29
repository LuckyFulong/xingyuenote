import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

// Each run gets its own Chrome profile and Vite port; no user browser data is used.
const profile = await mkdtemp(join(tmpdir(), 'mynote-history-outbox-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer(); server.on('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
const cdpPort = await freePort(), vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });
let chrome, ws, secondWs;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const connect = async (target) => {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let id = 0; const pending = new Map();
  socket.addEventListener('message', ({ data }) => { const msg = JSON.parse(data), task = pending.get(msg.id); if (!task) return; pending.delete(msg.id); msg.error ? task.reject(Error(msg.error.message)) : task.resolve(msg.result); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); socket.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async (expression) => { const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; };
  const ready = async () => { for (let i = 0; i < 300; i++) { if (await evaluate('!!window.__mynote?.store.getState().ready')) return; await delay(100); } throw Error('app did not load'); };
  return { socket, send, evaluate, ready };
};
try {
  for (let i = 0; i < 300; i++) { try { if ((await fetch(url)).ok) break; } catch {} if (i === 299) throw Error('Vite did not start'); await delay(100); }
  chrome = spawn(process.env.CHROME_PATH || 'chrome', ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 300; i++) { try { targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json(); if (targets.length) break; } catch {} await delay(100); }
  if (!targets?.length) throw Error('Chrome did not start');
  let first = await connect(targets.find((target) => target.type === 'page'));
  ws = first.socket; await first.ready();

  const seed = await first.evaluate(`(async()=>{
    const {db,store}=window.__mynote, page=store.getState().createPage(undefined,'outbox recovery'); await db.flush();
    const pageRecord=(await db.loadAll()).pages.find(p=>p.id===page);
    const native=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    const readTx=native.transaction(['meta','pageRevisions'],'readonly');
    const epoch=(await new Promise((resolve,reject)=>{const r=readTx.objectStore('meta').get('historyEpoch');r.onsuccess=()=>resolve(r.result?.value??0);r.onerror=()=>reject(r.error)}));
    const latest=(await new Promise((resolve,reject)=>{const r=readTx.objectStore('pageRevisions').index('pageId').getAll(page);r.onsuccess=()=>resolve(r.result.filter(x=>(x.epoch??0)===epoch).sort((a,b)=>b.createdAt-a.createdAt)[0]);r.onerror=()=>reject(r.error)}));
    const capturedAt=Math.max(Date.now(),(latest?.createdAt??0)+180001);
    const tx=native.transaction('pageHistoryOutbox','readwrite');
    tx.objectStore('pageHistoryOutbox').put({id:'close-recovery-row',pageId:page,epoch,capturedAt,snapshot:{page:{...pageRecord,title:'saved before close'},blocks:[]}});
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)}); native.close(); return page;
  })()`);
  // Keep a second tab open so headless Chrome stays alive when the source tab closes.
  const anchorTarget = await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const anchor = await connect(anchorTarget); secondWs = anchor.socket; await anchor.ready();
  // Abruptly close the tab after its durable outbox transaction committed.
  const firstTarget = targets.find((target) => target.type === 'page');
  await fetch(`http://127.0.0.1:${cdpPort}/json/close/${firstTarget.id}`);
  ws.close();
  const target = await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  first = await connect(target); ws = first.socket; await first.ready();
  const recovered = await first.evaluate(`(async()=>{const db=window.__mynote.db,rows=await db.loadPageRevisions(${JSON.stringify(seed)});const raw=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>{const d=r.result,tx=d.transaction('pageHistoryOutbox'),q=tx.objectStore('pageHistoryOutbox').count();q.onsuccess=()=>{resolve(q.result);d.close()};q.onerror=()=>reject(q.error)};r.onerror=()=>reject(r.error)});return {title:rows.find(r=>r.snapshot.page.title==='saved before close')?.snapshot.page.title,pending:raw}})()`);
  assert.deepEqual(recovered, { title: 'saved before close', pending: 0 }, 'startup in the same profile should drain durable outbox rows');

  const second = anchor;
  await first.evaluate(`(async()=>{const db=window.__mynote.db,page=(await db.loadAll()).pages.find(p=>p.id===${JSON.stringify(seed)});const d=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const readTx=d.transaction(['meta','pageRevisions'],'readonly');const epoch=await new Promise((resolve,reject)=>{const r=readTx.objectStore('meta').get('historyEpoch');r.onsuccess=()=>resolve(r.result?.value??0);r.onerror=()=>reject(r.error)});const latest=await new Promise((resolve,reject)=>{const r=readTx.objectStore('pageRevisions').index('pageId').getAll(page.id);r.onsuccess=()=>resolve(r.result.filter(x=>(x.epoch??0)===epoch).sort((a,b)=>b.createdAt-a.createdAt)[0]);r.onerror=()=>reject(r.error)});const tx=d.transaction('pageHistoryOutbox','readwrite');tx.objectStore('pageHistoryOutbox').put({id:'parallel-retry-row',pageId:page.id,epoch,capturedAt:Math.max(Date.now(),(latest?.createdAt??0)+180001),snapshot:{page:{...page,title:'parallel retry snapshot'},blocks:[]}});await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});d.close()})()`);
  const retries = await Promise.all([first.evaluate('window.__mynote.db.retryPageHistory().then(()=>true)'), second.evaluate('window.__mynote.db.retryPageHistory().then(()=>true)')]);
  assert.deepEqual(retries, [true, true]);
  const concurrent = await first.evaluate(`(async()=>{const db=window.__mynote.db,history=await db.loadPageRevisions(${JSON.stringify(seed)});return {count:history.filter(r=>r.snapshot.page.title==='parallel retry snapshot').length,pending:db.hasPendingHistory()}})()`);
  assert.deepEqual(concurrent, { count: 1, pending: false }, 'two page retries must persist a shared outbox row only once');

  const storageFailure = await first.evaluate(`(()=>{const desc=Object.getOwnPropertyDescriptor(window,'localStorage');Object.defineProperty(window,'localStorage',{configurable:true,get(){throw Error('blocked')}});try{return window.__mynote.db.hasPendingHistory()}finally{if(desc)Object.defineProperty(window,'localStorage',desc);else delete window.localStorage}})()`);
  assert.equal(storageFailure, true, 'unavailable localStorage must conservatively report pending history');
  console.log('PASS history outbox close/restart recovery, cross-page retry deduplication, and unavailable localStorage');
} finally {
  ws?.close(); secondWs?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
