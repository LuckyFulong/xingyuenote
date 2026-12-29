import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const profile = await mkdtemp(join(tmpdir(), 'mynote-table-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer(); server.on('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
});
const port = await freePort(), vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });
let chrome;
const sockets = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  for (let i = 0; i < 300; i++) { try { if ((await fetch(url)).ok) break; } catch {} if (vite.exitCode !== null || i === 299) throw new Error('Vite did not start'); await delay(100); }
  chrome = spawn(process.env.CHROME_PATH || 'chrome', ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 300; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.length) break; } catch {} await delay(100); }
  if (!targets?.length) throw new Error('Chrome did not start');
  const ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl); sockets.push(ws);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', ({ data }) => { const message = JSON.parse(data), task = pending.get(message.id); if (!task) return; pending.delete(message.id); if (message.error) task.reject(new Error(message.error.message)); else task.resolve(message.result); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const seq = ++id; pending.set(seq, { resolve, reject }); ws.send(JSON.stringify({ id: seq, method, params })); });
  const evaluate = async (expression) => { const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.result?.description || result.exceptionDetails.exception?.description); return result.result.value; };
  let ready = false;
  for (let i = 0; i < 300; i++) { ready = await evaluate('!!window.__mynote?.store.getState().ready'); if (ready) break; await delay(100); }
  if (!ready) throw new Error('application did not load');
  const gridCases = await evaluate(`(async()=>{
    const m=await import('/src/tableSelection.ts');
    const make=(html)=>{const t=document.createElement('table');t.innerHTML=html;return t};
    const encode=(t)=>m.tableGrid(t).map(row=>row.map(cell=>cell?.textContent||'')).map(row=>row.join(','));
    const base='<tbody><tr><td rowspan="2">A</td><td colspan="2">B</td><td>C</td></tr><tr><td>D</td><td>E</td><td>F</td></tr><tr><td>G</td><td>H</td><td>I</td><td>J</td></tr></tbody>';
    const t=make(base);m.insertTableColumn(t,1);const inserted=encode(t);
    const nested=make('<tbody><tr><td rowspan="2">X<table><tr><td>N</td></tr></table></td><td>Y</td></tr><tr><td>Z</td></tr></tbody>');
    const nestedBefore=m.tableGrid(nested);m.insertTableRow(nested,1);const nestedAfter=m.tableGrid(nested);
    const crossing=make('<tbody><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr></tbody>');m.insertTableColumn(crossing,1);
    const deleteRow=make('<tbody><tr><td rowspan="2">kept-row</td><td>A</td></tr><tr><td>B</td></tr><tr><td>C</td><td>D</td></tr></tbody>');m.deleteTableRow(deleteRow,0);
    const deleteCol=make('<tbody><tr><td rowspan="2">kept-col</td><td>A</td><td>untouched</td></tr><tr><td>B</td><td>also untouched</td></tr></tbody>');m.deleteTableColumn(deleteCol,1);
    const crossingBoth=make('<tbody><tr><td rowspan="2" colspan="2">X</td><td>A</td></tr><tr><td>B</td></tr></tbody>');m.insertTableColumn(crossingBoth,1);
    const last=make('<tbody><tr><td>only</td></tr></tbody>');const rejectLast=m.deleteTableColumn(last,0);
    return {inserted, nestedBefore:nestedBefore.length, nestedWidth:nestedAfter[1].length, nestedCells:m.tableRows(nested).reduce((n,r)=>n+r.cells.length,0),crossing:encode(crossing), deleteRow:encode(deleteRow), deleteCol:encode(deleteCol), deletedContentRetained:deleteCol.textContent.includes('A')||deleteCol.textContent.includes('B'), crossingBoth:encode(crossingBoth), rejectLast, singlePreserved:last.textContent};
  })()`);
  assert.deepEqual(gridCases.inserted, ['A,,B,B,C', 'A,,D,E,F', 'G,,H,I,J']);
  assert.equal(gridCases.nestedBefore, 2); assert.equal(gridCases.nestedWidth, 2); assert.equal(gridCases.nestedCells, 4);
  assert.deepEqual(gridCases.crossing, ['A,,B', 'A,,C']);
  assert.deepEqual(gridCases.deleteRow, ['kept-row,B', 'C,D']);
  assert.deepEqual(gridCases.deleteCol, ['kept-col,untouched', 'kept-col,also untouched']);
  assert.equal(gridCases.deletedContentRetained, false, 'deleted cell content is discarded, not merged into a neighbor');
  assert.deepEqual(gridCases.crossingBoth, ['X,X,X,A', 'X,X,X,B']);
  assert.equal(gridCases.rejectLast, false); assert.equal(gridCases.singlePreserved, 'only');

  const focusGuard = await evaluate(`(async()=>{
    const {store}=window.__mynote;
    if(!document.querySelector('.block-editable')){
      const s=store.getState();
      s.addTextBlock(s.currentPageId,40,40,'<p>seed</p>');
      await new Promise(r=>setTimeout(r,150));
    }
    const editable=document.querySelector('.block-editable');if(!editable)throw Error('missing editable text block');
    const db=window.__mynote.db, originalPut=db.putAsset.bind(db), before=editable.innerHTML;
    db.putAsset=async(...args)=>{await new Promise(r=>setTimeout(r,250));return originalPut(...args)};
    const other=document.createElement('textarea');document.body.append(other);
    const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII='),c=>c.charCodeAt(0));
    const range=document.createRange();range.selectNodeContents(editable);range.collapse(false);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);editable.focus();
    editable.dispatchEvent(new CustomEvent('mynote:inline-image',{detail:{element:editable,file:new File([png],'tiny.png',{type:'image/png'})}}));
    setTimeout(()=>other.focus(),40);await new Promise(r=>setTimeout(r,700));
    db.putAsset=originalPut;const result={keptFocus:document.activeElement===other,noImage:!editable.querySelector('img[data-asset-id]'),unchanged:editable.innerHTML===before};other.remove();return result;
  })()`);
  assert.deepEqual(focusGuard,{keptFocus:true,noImage:true,unchanged:true},'async image completion must not steal focus or insert into a stale editor');

  const history = await evaluate(`(async()=>{
    const {store,db}=window.__mynote,s=store.getState(),page=s.currentPageId;
    const id=s.addTextBlock(page,0,0);const original='<table class="inline-table"><tbody><tr><td rowspan="2">A</td><td>B</td></tr><tr><td>C</td></tr></tbody></table>';
    store.getState().updateBlock(id,{html:original});await db.flush();store.setState({undoStack:[],redoStack:[]});
    await new Promise(r=>setTimeout(r,800));
    store.getState().updateBlock(id,{html:'<table class="inline-table"><tbody><tr><td rowspan="2">A</td><td></td><td>B</td></tr><tr><td>C</td><td></td></tr></tbody></table>'});
    const changed=store.getState().blocks.find(b=>b.id===id).html;
    store.getState().undo();const undone=store.getState().blocks.find(b=>b.id===id).html;
    store.getState().redo();const redone=store.getState().blocks.find(b=>b.id===id).html;
    await db.flush();return {block:id,original,changed,undone,redone,persisted:(await db.loadAll()).blocks.find(b=>b.id===id)?.html};
  })()`);
  assert.notEqual(history.changed, history.original); assert.equal(history.undone, history.original); assert.equal(history.redone, history.changed);
  assert.equal(history.persisted, history.changed, 'redo persists merged-grid HTML before reload');
  await send('Page.reload'); await delay(600);
  let reloadedReady = false;
  for (let i = 0; i < 300; i++) { reloadedReady = await evaluate('!!window.__mynote?.store.getState().ready'); if (reloadedReady) break; await delay(100); }
  if (!reloadedReady) throw new Error('application did not reload');
  const reloaded = await evaluate(`(async()=>{const {store,db}=window.__mynote;await db.flush();return store.getState().blocks.find(b=>b.id==='${history.block}')?.html})()`);
  assert.equal(reloaded, history.changed, 'merged-grid HTML survives reload');
  console.log('PASS isolated Chrome: rowspan/colspan grid edits, nested table scope, content, undo/redo and reload');
} finally {
  for (const socket of sockets) socket.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
