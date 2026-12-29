import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const profile = await mkdtemp(join(tmpdir(), 'mynote-revisions-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer(); server.on('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
const port = await freePort(), vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });
let chrome, ws;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  for (let i = 0; i < 300; i++) { try { if ((await fetch(url)).ok) break; } catch {} if (i === 299) throw Error('Vite did not start'); await delay(100); }
  chrome = spawn(process.env.CHROME_PATH || 'chrome', ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 300; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.length) break; } catch {} await delay(100); }
  if (!targets?.length) throw Error('Chrome did not start');
  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', ({ data }) => { const msg = JSON.parse(data), task = pending.get(msg.id); if (!task) return; pending.delete(msg.id); msg.error ? task.reject(Error(msg.error.message)) : task.resolve(msg.result); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params })); });
  const evaluate = async (expression) => { const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; };
  const ready = async () => { for (let i = 0; i < 300; i++) { if (await evaluate('!!window.__mynote?.store.getState().ready')) return; await delay(100); } throw Error('app did not load'); };
  await ready();
  const setup = await evaluate(`(async()=>{
    const {store,db}=window.__mynote; const page=store.getState().createPage(undefined,'revision test'); await db.flush();
    await db.putAsset({id:'revision-asset',blob:new Blob(['image'])});
    const block=store.getState().addTextBlock(page,0,0); store.getState().updateBlock(block,{html:'<img data-asset-id="revision-asset">old'}); await db.flush();
    const first=await db.loadPageRevisions(page);
    store.getState().updateBlock(block,{html:'new'}); await db.flush();
    const second=await db.loadPageRevisions(page);
    return {page,block,count:first.length,after:second.length};
  })()`);
  assert.equal(setup.count, 1); assert.equal(setup.after, 1);
  await send('Page.enable');
  const loaded = new Promise((resolve) => { const handler = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { ws.removeEventListener('message', handler); resolve(); } }; ws.addEventListener('message', handler); });
  await send('Page.reload'); await loaded; await ready();
  const result = await evaluate(`(async()=>{
    const {store,db}=window.__mynote; const page=${JSON.stringify(setup.page)};
    const history=await db.loadPageRevisions(page); const target=history[0];
    const native=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){if(this.name==='pages') throw Error('injected'); return native.apply(this,args)};
    let failed=false; try { await db.restorePageRevision(page,target.id); } catch { failed=true; } finally { IDBObjectStore.prototype.put=native; }
    const afterFailure=await db.loadPageRevisions(page); const current=(await db.loadAll()).blocks.find(b=>b.id===${JSON.stringify(setup.block)});
    await db.restorePageRevision(page,target.id);
    const after=await db.loadPageRevisions(page); const restored=(await db.loadAll()).blocks.filter(b=>b.pageId===page);
    return {failed,before:history.length,afterFailure:afterFailure.length,current:current?.html,after:after.length,restored:restored.length,asset:!!await db.getAsset('revision-asset')};
  })()`);
  assert.deepEqual(result, { failed: true, before: 1, afterFailure: 1, current: 'new', after: 2, restored: 0, asset: true });
  const lockPreservation = await evaluate(`(async()=>{
    const {store,db}=window.__mynote; const page=${JSON.stringify(setup.page)};
    await store.getState().setTargetLock('page',page,'2468','keep current lock'); await db.flush();
    const locked=(await db.loadAll()).pages.find(p=>p.id===page);
    const lock={hash:locked.lockHash,salt:locked.lockSalt,hint:locked.lockHint};
    const beforeRestore=await db.loadPageRevisions(page);
    const oldRevision=beforeRestore.find(r=>!r.snapshot.page.lockHash);
    await store.getState().restorePageRevision(page,oldRevision.id);
    const afterRestore=(await db.loadAll()).pages.find(p=>p.id===page);
    const afterRestoreState=store.getState().pages.find(p=>p.id===page);
    const withLock=await db.loadPageRevisions(page);
    const lockedRevision=withLock.find(r=>r.snapshot.page.lockHash===lock.hash && r.snapshot.page.lockSalt===lock.salt);
    store.getState().clearTargetLock('page',page); await db.flush();
    const cleared=(await db.loadAll()).pages.find(p=>p.id===page);
    if (lockedRevision) await store.getState().restorePageRevision(page,lockedRevision.id);
    const afterClearRestore=(await db.loadAll()).pages.find(p=>p.id===page);
    const afterClearState=store.getState().pages.find(p=>p.id===page);
    return {
      lockPreservedInStore:afterRestoreState.lockHash===lock.hash && afterRestoreState.lockSalt===lock.salt && afterRestoreState.lockHint===lock.hint,
      lockPreservedInDb:afterRestore.lockHash===lock.hash && afterRestore.lockSalt===lock.salt && afterRestore.lockHint===lock.hint,
      hadLockedSnapshot:!!lockedRevision,
      clearedBeforeRestore:!cleared.lockHash && !cleared.lockSalt && !cleared.lockHint,
      clearStaysClearInDb:!afterClearRestore.lockHash && !afterClearRestore.lockSalt && !afterClearRestore.lockHint,
      clearStaysClearInStore:!afterClearState.lockHash && !afterClearState.lockSalt && !afterClearState.lockHint,
    };
  })()`);
  assert.deepEqual(lockPreservation, { lockPreservedInStore: true, lockPreservedInDb: true, hadLockedSnapshot: true, clearedBeforeRestore: true, clearStaysClearInDb: true, clearStaysClearInStore: true });
  const failure = await evaluate(`(async()=>{
    const {store,db}=window.__mynote; const page=${JSON.stringify(setup.page)};
    const nativeDb=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    await new Promise((resolve,reject)=>{const tx=nativeDb.transaction('pageRevisions','readwrite');const s=tx.objectStore('pageRevisions');const r=s.getAll();r.onsuccess=()=>r.result.forEach(x=>s.put({...x,createdAt:1}));tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)}); nativeDb.close();
    const original=IDBObjectStore.prototype.add; let reported=false;
    db.setHistoryErrorHandler(()=>{reported=true});
    IDBObjectStore.prototype.add=function(...args){if(this.name==='pageRevisions') throw Error('quota');return original.apply(this,args)};
    try { store.getState().renamePage(page,'persisted despite history failure'); await db.flush(); try { await db.loadPageRevisions(page); } catch {} }
    finally { IDBObjectStore.prototype.add=original; }
    return {reported,title:(await db.loadAll()).pages.find(p=>p.id===page).title,status:db.getSaveStatus()};
  })()`);
  assert.deepEqual(failure,{reported:true,title:'persisted despite history failure',status:'saved'});
  const collision = await evaluate(`(async()=>{
    const db=window.__mynote.db, store=window.__mynote.store;
    const id=store.getState().addTextBlock(${JSON.stringify(setup.page)},0,0); store.getState().updateBlock(id,{html:'<img data-asset-id="revision-asset">'}); await db.flush();
    const before=await db.loadAll(), history=await db.loadPageRevisions(${JSON.stringify(setup.page)});
    await db.replaceBackup(before,[]);
    const raw=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>{const d=r.result,tx=d.transaction('pageRevisions');const q=tx.objectStore('pageRevisions').getAll();q.onsuccess=()=>{resolve(q.result.length);d.close()};q.onerror=()=>reject(q.error)};r.onerror=()=>reject(r.error)});
    return {pages:(await db.loadAll()).pages.length, before:before.pages.length, history:(await db.loadPageRevisions(${JSON.stringify(setup.page)})).length, archived:raw, expected:history.length};
  })()`);
  assert.equal(collision.pages,collision.before); assert.equal(collision.history,0); assert.ok(collision.archived>=collision.expected);
  const archive = await evaluate(`(async()=>{
     const db=window.__mynote.db; const archives=await db.loadArchives();
     const saved=archives[0]; const {exportSnapshotJSON,exportArchivedHistoryJSON}=await import('/src/store.ts');
     const json=JSON.parse(await exportSnapshotJSON(saved.snapshot));
     const history=JSON.parse(await exportArchivedHistoryJSON(saved.epoch));
    let protectedAsset=false; try { await db.deleteAsset('revision-asset'); } catch(e) { protectedAsset=e.message.includes('引用'); }
    const missing={...saved.snapshot,blocks:saved.snapshot.blocks.map((b,i)=>i?b:{...b,html:'<img data-asset-id="missing-asset">'})};
    let missingError=false; try { await exportSnapshotJSON(missing); } catch(e) { missingError=e.message.includes('缺少图片资源'); }
     return {count:archives.length,pages:json.pages.length,expected:saved.snapshot.pages.length,protectedAsset,missingError,historyEpoch:history.epoch,historyRevisions:history.revisions.length,expectedHistory:(await db.loadArchivedRevisions(saved.epoch)).length,historyApp:history.app};
   })()`);
   assert.ok(archive.count > 0); assert.equal(archive.pages,archive.expected); assert.equal(archive.protectedAsset,true); assert.equal(archive.missingError,true);
   assert.equal(archive.historyEpoch >= 0, true); assert.equal(archive.historyRevisions,archive.expectedHistory); assert.equal(archive.historyApp,'mynote-page-history-archive');
  const archiveFailure = await evaluate(`(async()=>{
    const db=window.__mynote.db, before=await db.loadAll(), original=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(...args){if(this.name==='archives') throw Error('quota');return original.apply(this,args)};
    let failed=false; try { await db.replaceBackup({...before,pages:[]},[]); } catch { failed=true; } finally { IDBObjectStore.prototype.add=original; }
    return {failed,before:before.pages.length,after:(await db.loadAll()).pages.length};
  })()`);
  assert.equal(archiveFailure.failed,true); assert.equal(archiveFailure.before,archiveFailure.after);
  const restoreArchive = await evaluate(`(async()=>{
    const db=window.__mynote.db; const archives=await db.loadArchives(); const target=archives[0];
    const revisions=await db.loadArchivedRevisions(target.epoch); await db.restoreArchive(target.id);
    const active=await db.loadPageRevisions(${JSON.stringify(setup.page)}); const saved=await db.loadArchives();
    const snapshot=await db.loadAll(); await db.replaceBackup(snapshot,[]);
    const nextActive=await db.loadPageRevisions(${JSON.stringify(setup.page)});
    const original=await db.loadArchivedRevisions(target.epoch);
    return {expected:revisions.filter(r=>r.pageId===${JSON.stringify(setup.page)}).length,actual:active.length,archives:saved.length,next:nextActive.length,original:original.length,total:revisions.length,independent:active.every(r=>!revisions.some(old=>old.id===r.id))};
  })()`);
  assert.equal(restoreArchive.actual,restoreArchive.expected); assert.ok(restoreArchive.archives>=2); assert.equal(restoreArchive.next,0); assert.equal(restoreArchive.original,restoreArchive.total); assert.equal(restoreArchive.independent,true);
  const trashIsolation = await evaluate(`(async()=>{
    const db=window.__mynote.db, snapshot=await db.loadAll();
    const block={id:'archived-trash-block',pageId:snapshot.pages[0].id,type:'text',x:0,y:0,width:200,html:'<img data-asset-id="trash-only-asset">',table:null,image:null,z:0,bg:null,updatedAt:1};
    await db.putAsset({id:'trash-only-asset',blob:new Blob(['x'])});
    await db.putTrashItem({id:'old-trash',block,pageId:block.pageId,pageTitle:'old',sectionName:'',deletedAt:1});
    await db.replaceBackup(snapshot,[]);
    const emptyAfterImport=(await db.loadTrash()).length===0;
    const archived=(await db.loadArchives()).find(a=>a.trash?.some(t=>t.id==='old-trash'));
    let protectedAsset=false; try { await db.deleteAsset('trash-only-asset'); } catch(e) { protectedAsset=e.message.includes('引用'); }
    await db.putTrashItem({id:'new-trash',block:{...block,id:'new-block',html:''},pageId:block.pageId,pageTitle:'new',sectionName:'',deletedAt:2});
    await db.restoreArchive(archived.id);
    const restored=(await db.loadTrash()).map(t=>t.id);
    const currentArchive=(await db.loadArchives()).find(a=>a.trash?.some(t=>t.id==='new-trash'));
    return {emptyAfterImport,protectedAsset,restored,currentArchived:!!currentArchive};
  })()`);
  assert.deepEqual(trashIsolation,{emptyAfterImport:true,protectedAsset:true,restored:['old-trash'],currentArchived:true});
  const emptyLibrary = await evaluate(`(async()=>{
    const db=window.__mynote.db, snapshot=await db.loadAll();
    await db.replaceAll({notebooks:[],sections:[],pages:[],blocks:[]});
    await db.putTrashItem({id:'only-trash',kind:'notebook',rootId:'deleted',title:'deleted',deletedAt:1,notebooks:[],sections:[],pages:[],blocks:[]});
    await db.replaceAll(snapshot);
    const archive=(await db.loadArchives()).find(a=>a.trash?.some(t=>t.id==='only-trash'));
    return {archived:!!archive,empty:archive?.snapshot.notebooks.length,active:(await db.loadTrash()).length};
  })()`);
  assert.deepEqual(emptyLibrary,{archived:true,empty:0,active:0});
  const legacyAndRollback = await evaluate(`(async()=>{
    const db=window.__mynote.db, snapshot=await db.loadAll();
    const old={id:'legacy-archive',createdAt:1,epoch:0,snapshot};
    const native=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    await new Promise((resolve,reject)=>{const tx=native.transaction('archives','readwrite');tx.objectStore('archives').put(old);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)}); native.close();
    await db.putTrashItem({id:'rollback-trash',kind:'notebook',rootId:'x',title:'x',deletedAt:1,notebooks:[],sections:[],pages:[],blocks:[]});
    const original=IDBObjectStore.prototype.clear;
    IDBObjectStore.prototype.clear=function(){if(this.name==='trash')throw Error('injected');return original.call(this)};
    let failed=false;try{await db.replaceBackup(snapshot,[])}catch{failed=true}finally{IDBObjectStore.prototype.clear=original}
    const preserved=(await db.loadTrash()).some(t=>t.id==='rollback-trash');
    await db.restoreArchive(old.id);
    return {failed,preserved,legacyEmpty:(await db.loadTrash()).length===0,archived:(await db.loadArchives()).some(a=>a.trash?.some(t=>t.id==='rollback-trash'))};
  })()`);
  assert.deepEqual(legacyAndRollback,{failed:true,preserved:true,legacyEmpty:true,archived:true});
  const conflict = await evaluate(`(async()=>{
    const db=window.__mynote.db; const before=await db.loadAll();
    const native=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    const generation=db.getGeneration(); let injected=false;
    db.setCommitHandler(()=>{if(injected)return;injected=true;const tx=native.transaction('meta','readwrite');tx.objectStore('meta').put({id:'generation',value:generation+2});db.persistPut('notebooks',{...before.notebooks[0],name:'pending draft'});});
    db.persistPut('pages',{...before.pages[0],title:'committed text'});
    let rejected=false;try { await db.flush(); } catch(e) { rejected=e.name==='GenerationConflictError'; }
    const status=db.getSaveStatus(), after=await db.loadAll();
    let retried=false; try { await db.flush(); } catch(e) { retried=e.name==='GenerationConflictError'; }
    db.setCommitHandler(null); native.close();
    return {rejected,retried,status,title:after.pages.find(p=>p.id===before.pages[0].id).title,notebook:after.notebooks[0].name};
  })()`);
  assert.equal(conflict.rejected,true); assert.equal(conflict.retried,true); assert.equal(conflict.status,'error'); assert.equal(conflict.title,'committed text'); assert.notEqual(conflict.notebook,'pending draft');
  await evaluate(`(async()=>{
    const req=indexedDB.deleteDatabase('xingyuenote'); await new Promise((resolve,reject)=>{req.onsuccess=resolve;req.onerror=()=>reject(req.error)});
    const open=indexedDB.open('xingyuenote',3); open.onupgradeneeded=()=>{const d=open.result;for(const name of ['notebooks','sections','pages','blocks','assets','trash']){const s=d.createObjectStore(name,{keyPath:'id'});if(name==='blocks')s.createIndex('pageId','pageId');if(name==='pages')s.createIndex('sectionId','sectionId');if(name==='sections')s.createIndex('notebookId','notebookId');if(name==='trash')s.createIndex('deletedAt','deletedAt')}d.createObjectStore('meta',{keyPath:'id'})};
    const d=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});
    await new Promise((resolve,reject)=>{const tx=d.transaction(['notebooks','sections','pages','blocks','meta'],'readwrite');tx.objectStore('notebooks').put({id:'v3-n',name:'legacy',color:'#fff',order:1,createdAt:1});tx.objectStore('sections').put({id:'v3-s',notebookId:'v3-n',name:'section',color:'#fff',order:1});tx.objectStore('pages').put({id:'v3-p',sectionId:'v3-s',title:'legacy page',order:1,createdAt:1,updatedAt:1});tx.objectStore('meta').put({id:'generation',value:2});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});d.close();
  })()`);
  const loadedV3 = new Promise((resolve) => { const handler = ({ data }) => { if (JSON.parse(data).method === 'Page.loadEventFired') { ws.removeEventListener('message', handler); resolve(); } }; ws.addEventListener('message', handler); });
  await send('Page.reload'); await loadedV3; await ready();
  const migrated = await evaluate(`(async()=>{const db=window.__mynote.db,s=await db.loadAll();const d=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const result={version:d.version,page:s.pages.find(p=>p.id==='v3-p')?.title,archives:d.objectStoreNames.contains('archives'),revisions:d.objectStoreNames.contains('pageRevisions')};d.close();return result})()`);
  assert.deepEqual(migrated,{version:6,page:'legacy page',archives:true,revisions:true});
  // Simulate an abrupt page close after an outbox transaction committed but
  // before the asynchronous drain ran. A new tab in this same isolated profile
  // must replay it after startup.
  const crashRow = await evaluate(`(async()=>{
    const db=window.__mynote.db, page=(await db.loadAll()).pages[0];
    const id='crash-outbox-row';
    const native=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
    const tx=native.transaction('pageHistoryOutbox','readwrite');
    tx.objectStore('pageHistoryOutbox').put({id,pageId:page.id,epoch:0,capturedAt:Date.now(),snapshot:{page:{...page,title:'pre-crash'},blocks:[]}});
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)}); native.close();
    return page.id;
  })()`);
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json();
  const secondWs = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => secondWs.addEventListener('open', resolve, { once: true }));
  let secondId = 0; const secondPending = new Map();
  secondWs.addEventListener('message', ({ data }) => { const msg=JSON.parse(data), task=secondPending.get(msg.id); if(!task)return; secondPending.delete(msg.id); msg.error?task.reject(Error(msg.error.message)):task.resolve(msg.result); });
  const secondSend = (method, params={}) => new Promise((resolve,reject)=>{const n=++secondId;secondPending.set(n,{resolve,reject});secondWs.send(JSON.stringify({id:n,method,params}))});
  const secondEvaluate = async (expression) => { const result=await secondSend('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true}); if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text); return result.result.value; };
  for (let i = 0; i < 300; i++){ if(await secondEvaluate('!!window.__mynote?.store.getState().ready')) break; await delay(100); }
  const recovered = await secondEvaluate(`(async()=>{const db=window.__mynote.db;const rows=await db.loadPageRevisions(${JSON.stringify(crashRow)});const raw=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>{const d=r.result,tx=d.transaction('pageHistoryOutbox'),q=tx.objectStore('pageHistoryOutbox').count();q.onsuccess=()=>{resolve(q.result);d.close()};q.onerror=()=>reject(q.error)};r.onerror=()=>reject(r.error)});return {title:rows[0]?.snapshot.page.title,pending:raw}})()`);
  assert.equal(recovered.title,'pre-crash'); assert.equal(recovered.pending,0);

  // Exercise cross-context drain races against the same durable row.
  await secondEvaluate(`(async()=>{const page=(await window.__mynote.db.loadAll()).pages[0];const d=await new Promise((resolve,reject)=>{const r=indexedDB.open('xingyuenote');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const tx=d.transaction('pageHistoryOutbox','readwrite');tx.objectStore('pageHistoryOutbox').put({id:'parallel-outbox-row',pageId:page.id,epoch:0,capturedAt:Date.now()+180001,snapshot:{page:{...page,title:'parallel snapshot'},blocks:[]}});await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});d.close()})()`);
  const races = await Promise.all([
    evaluate('window.__mynote.db.retryPageHistory().then(()=>true)'),
    secondEvaluate('window.__mynote.db.retryPageHistory().then(()=>true)'),
  ]);
  assert.deepEqual(races,[true,true]);
  const concurrent = await evaluate(`(async()=>{const history=await window.__mynote.db.loadPageRevisions(${JSON.stringify(crashRow)});return {count:history.filter(r=>r.snapshot.page.title==='parallel snapshot').length,pending:window.__mynote.db.hasPendingHistory()}})()`);
  assert.equal(concurrent.count,1);

  const storageFailure = await secondEvaluate(`(()=>{const desc=Object.getOwnPropertyDescriptor(window,'localStorage');Object.defineProperty(window,'localStorage',{configurable:true,get(){throw Error('blocked')}});let pending;try{pending=window.__mynote.db.hasPendingHistory()}finally{if(desc)Object.defineProperty(window,'localStorage',desc);else delete window.localStorage}return pending})()`);
  assert.equal(storageFailure,true);
  secondWs.close();
  console.log('PASS isolated history persistence, throttle, crash recovery, concurrent drains, storage failure and lock preservation across restores');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
