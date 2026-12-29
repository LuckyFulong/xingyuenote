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
  const trashResult = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const s=store.getState(); const section=s.currentSectionId;
    const root=s.createPage(section,'trash root');
    const child=store.getState().createSubPage(root,'child');
    const block=store.getState().addTextBlock(child,0,0);
    await db.flush();
    store.getState().deletePage(root);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    const item=store.getState().trash.find(x=>x.rootId===root);
    if(!item) throw Error('missing trash');
    const removed=!(await db.loadAll()).pages.some(x=>x.id===child);
    store.getState().restoreTrash(item.id);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    const restored=await db.loadAll();
    const ok=restored.pages.some(x=>x.id===child && x.parentId===root) && restored.blocks.some(x=>x.id===block);
    return {removed,ok,trash: (await db.loadTrash()).some(x=>x.id===item.id)};
  })()`);
  assert.deepEqual(trashResult, {removed:true,ok:true,trash:false});
  const sectionResult = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const section=store.getState().createSection('trash section');
    const page=store.getState().currentPageId;
    const asset={id:'trash-asset',blob:new Blob(['image']),mime:'image/png',name:'image',naturalWidth:1,naturalHeight:1,createdAt:1};
    await db.putAsset(asset);
    const block=store.getState().addTextBlock(page,0,0);
    store.getState().updateBlock(block,{html:'<img data-asset-id="trash-asset">'});
    await db.flush();
    store.getState().deleteSection(section);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    const item=store.getState().trash.find(t=>t.rootId===section);
    const removed=!(await db.loadAll()).sections.some(s=>s.id===section);
    if (!item) throw Error('section missing from trash');
    store.getState().restoreTrash(item.id);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    const data=await db.loadAll();
    return {removed, restored:data.sections.some(s=>s.id===section)&&data.blocks.some(b=>b.id===block), asset:!!await db.getAsset(asset.id), selected:store.getState().currentSectionId===section};
  })()`);
  assert.deepEqual(sectionResult, {removed:true,restored:true,asset:true,selected:true});
  const referenceChecks = await a.evaluate(`(async()=>{
    const {store,db}=window.__mynote; const page=store.getState().currentPageId;
    const put=async(id)=>db.putAsset({id,blob:new Blob(['image'])});
    for(const id of ['live-img','live-inline','live-table','trash-block-img','trash-structure-img','unused-img']) await put(id);
    const make=(id,patch)=>({id,pageId:page,type:'text',x:0,y:0,width:200,html:'',table:null,image:null,z:0,bg:null,updatedAt:1,...patch});
    db.persistPut('blocks',make('live-image',{image:{assetId:'live-img'}}));
    db.persistPut('blocks',make('live-inline-block',{html:'<img data-asset-id="live-inline">'}));
    db.persistPut('blocks',make('live-table-block',{table:{rows:[['<img data-asset-id="live-table">']],colWidths:[200],header:false}}));
    db.persistPut('trash',{id:'trash-block-item',pageId:page,block:make('trash-image',{image:{assetId:'trash-block-img'}}),pageTitle:'',sectionName:'',deletedAt:1});
    db.persistPut('trash',{id:'trash-structure-item',kind:'page',rootId:'none',title:'',deletedAt:1,notebooks:[],sections:[],pages:[],blocks:[make('trash-inline',{html:'<img data-asset-id="trash-structure-img">'})]});
    await db.flush(); const rejected=[];
    for(const id of ['live-img','live-inline','live-table','trash-block-img','trash-structure-img']) { try { await db.deleteAsset(id); rejected.push(false); } catch { rejected.push(true); } }
    await db.deleteAsset('unused-img');
    return {rejected,remaining:await Promise.all(['live-img','live-inline','live-table','trash-block-img','trash-structure-img'].map(async id=>!!await db.getAsset(id))),unused:!!await db.getAsset('unused-img')};
  })()`);
  assert.deepEqual(referenceChecks,{rejected:[true,true,true,true,true],remaining:[true,true,true,true,true],unused:false});
  const staleChecks = await a.evaluate(`(async()=>{
    const {store,db}=window.__mynote, page=store.getState().currentPageId;
    const block={id:'stale-block',pageId:page,type:'text',x:0,y:0,width:200,html:'stored',table:null,image:null,z:0,bg:null,updatedAt:1};
    const trash={id:'stale-trash',pageId:page,block,pageTitle:'',sectionName:'',deletedAt:1}; await db.putTrashItem(trash);
    let blockRejected=false; try { await db.restoreBlock({...trash,block:{...block,html:'stale'}}); } catch(e) { blockRejected=e.message.includes('已更改'); }
    const structure={id:'stale-structure',kind:'page',rootId:'stale-page',title:'stored',deletedAt:1,notebooks:[],sections:[],pages:[{id:'stale-page',sectionId:store.getState().currentSectionId,title:'stored',order:1,createdAt:1,updatedAt:1}],blocks:[]};
    await db.putTrashItem(structure); let structureRejected=false;
    try { await db.restoreStructure({...structure,title:'stale'}); } catch(e) { structureRejected=e.message.includes('已更改'); }
    const current=await db.loadAll(), items=await db.loadTrash();
    return {blockRejected,structureRejected,blockAbsent:!current.blocks.some(b=>b.id===block.id),pageAbsent:!current.pages.some(p=>p.id==='stale-page'),bothRetained:items.some(x=>x.id===trash.id)&&items.some(x=>x.id===structure.id)};
  })()`);
  assert.deepEqual(staleChecks,{blockRejected:true,structureRejected:true,blockAbsent:true,pageAbsent:true,bothRetained:true});
  const abortedDelete = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const page=store.getState().createPage(undefined,'abort test'); await db.flush();
    const original=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(...args) { if(this.name==='trash') throw new Error('injected failure'); return original.apply(this,args); };
    try {
      store.getState().deletePage(page);
      while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    } finally { IDBObjectStore.prototype.add=original; }
    return {memory:store.getState().pages.some(p=>p.id===page), persisted:(await db.loadAll()).pages.some(p=>p.id===page), trash:(await db.loadTrash()).some(t=>t.rootId===page)};
  })()`);
  assert.deepEqual(abortedDelete,{memory:true,persisted:true,trash:false});
  const asyncAbort = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const page=store.getState().createPage(undefined,'async abort test'); await db.flush();
    const original=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(...args) {
      const request=original.apply(this,args);
      if(this.name==='trash') request.addEventListener('success',()=>this.transaction.abort(),{once:true});
      return request;
    };
    try {
      store.getState().deletePage(page);
      while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    } finally { IDBObjectStore.prototype.add=original; }
    return {memory:store.getState().pages.some(p=>p.id===page), persisted:(await db.loadAll()).pages.some(p=>p.id===page), trash:(await db.loadTrash()).some(t=>t.rootId===page)};
  })()`);
  assert.deepEqual(asyncAbort,{memory:true,persisted:true,trash:false});
  const legacyAndParent = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const s=store.getState(), page=s.currentPageId;
    const block=s.addTextBlock(page,0,0); await db.flush();
    const bObj=store.getState().blocks.find(b=>b.id===block);
    store.getState().deleteBlock(block); await db.flush();
    const blockSkippedTrash=!store.getState().trash.some(t=>t.block?.id===block);
    const legacy={id:'legacy-block-tr',pageId:page,block:bObj,pageTitle:'',sectionName:'',deletedAt:1};
    await db.putTrashItem(legacy); store.setState({trash:[legacy,...store.getState().trash]});
    store.getState().restoreTrash(legacy.id);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    const legacyRestored=blockSkippedTrash && (await db.loadAll()).blocks.some(b=>b.id===block) && !(await db.loadTrash()).some(t=>t.id===legacy.id);
    const parent=store.getState().createPage(undefined,'parent');
    const child=store.getState().createSubPage(parent,'child'); await db.flush();
    store.getState().deletePage(child);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    const item=store.getState().trash.find(t=>t.rootId===child);
    if (!item) throw Error('missing child trash');
    db.persistDelete('pages',parent); await db.flush();
    let rejected=false; try { await db.restoreStructure(item); } catch { rejected=true; }
    return {legacyRestored,parentPreserved:rejected && (await db.loadTrash()).some(t=>t.id===item.id) && !(await db.loadAll()).pages.some(p=>p.id===child)};
  })()`);
  assert.deepEqual(legacyAndParent,{legacyRestored:true,parentPreserved:true});
  const failures = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const state=store.getState();
    const pageId=state.createPage(state.currentSectionId,'collision');
    await db.flush();
    store.getState().deletePage(pageId);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    const item=store.getState().trash.find(x=>x.rootId===pageId);
    if (!item) throw Error('missing collision trash');
    const collision={...item.pages.find(p=>p.id===pageId),title:'existing'};
    db.persistPut('pages',collision); await db.flush();
    let conflict=false; try { await db.restoreStructure(item); } catch { conflict=true; }
    let snapshot=await db.loadAll(); let trash=await db.loadTrash();
    const conflictPreserved=conflict && snapshot.pages.find(p=>p.id===pageId)?.title==='existing' && trash.some(t=>t.id===item.id);
    db.persistDelete('pages',pageId); await db.flush();
    const section=item.pages.find(p=>p.id===pageId).sectionId;
    const original=snapshot.sections.find(s=>s.id===section);
    db.persistDelete('sections',section); await db.flush();
    let missing=false; try { await db.restoreStructure(item); } catch { missing=true; }
    snapshot=await db.loadAll(); trash=await db.loadTrash();
    const missingPreserved=missing && !snapshot.pages.some(p=>p.id===pageId) && trash.some(t=>t.id===item.id);
    db.persistPut('sections',original); await db.flush();
    await db.removeTrash([item.id]);
    let absent=false; try { await db.restoreStructure(item); } catch { absent=true; }
    snapshot=await db.loadAll();
    return {conflictPreserved,missingPreserved,absent:absent && !snapshot.pages.some(p=>p.id===pageId)};
  })()`);
  assert.deepEqual(failures, {conflictPreserved:true,missingPreserved:true,absent:true});
  const deletedNotebook = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const ids=store.getState().notebooks.map(n=>n.id);
    for (const id of ids) {
      store.getState().deleteNotebook(id);
      while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    }
    return {ids, persisted:(await db.loadAll()).notebooks.length, current:store.getState().currentNotebookId};
  })()`);
  assert.equal(deletedNotebook.persisted, 0);
  assert.equal(deletedNotebook.current, null);
  await a.send('Page.reload'); await delay(500); await waitReady(a);
  const recoveredNotebook = await a.evaluate(`(async () => {
    const {store,db}=window.__mynote;
    const before=(await db.loadAll()).notebooks.length;
    const item=store.getState().trash.find(t=>t.kind==='notebook');
    if (!item) throw Error('missing notebook trash after reload');
    store.getState().restoreTrash(item.id);
    while(store.getState().replacing) await new Promise(r=>setTimeout(r,10));
    return {before, current:store.getState().currentNotebookId, restored:item.rootId,
      persisted:(await db.loadAll()).notebooks.some(n=>n.id===item.rootId)};
  })()`);
  assert.equal(recoveredNotebook.before, 0, 'reload must not seed an intentionally empty library');
  assert.equal(recoveredNotebook.current, recoveredNotebook.restored);
  assert.equal(recoveredNotebook.persisted, true);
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
