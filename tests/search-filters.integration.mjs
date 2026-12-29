import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const profile = await mkdtemp(join(tmpdir(), 'mynote-search-'));
const freePort = () => new Promise((resolve, reject) => { const server = createServer(); server.on('error', reject); server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); }); });
const port = await freePort(), vitePort = await freePort(), url = `http://127.0.0.1:${vitePort}/`;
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
  const key = async (key) => evaluate(`document.querySelector('.search-input-row input')?.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`);
  await waitFor('!!window.__mynote?.store.getState().ready');
  const fixture = await evaluate(`(()=>{const s=window.__mynote.store.getState(),now=Date.now(),nb={id:'search-nb',name:'搜索测试本',color:'#0078D4',order:90,createdAt:now},sec={id:'search-sec',notebookId:'search-nb',name:'搜索测试节',color:'#0078D4',order:1},page={id:'search-page',sectionId:'search-sec',title:'筛选目标页',order:1,createdAt:now,updatedAt:now},old={id:'search-old',sectionId:'search-sec',title:'旧页面',order:2,createdAt:now-40*86400000,updatedAt:now-40*86400000},extra=Array.from({length:5},(_,i)=>({id:'search-extra-'+i,sectionId:'search-sec',title:'辅助页面 '+i,order:3+i,createdAt:now,updatedAt:now})),block={id:'search-block',pageId:'search-page',type:'text',x:30,y:30,width:400,html:'<p>alphaSearchTerm</p>',table:null,image:null,z:1,bg:null,updatedAt:now};window.__mynote.store.setState({notebooks:[...s.notebooks,nb],sections:[...s.sections,sec],pages:[...s.pages,page,old,...extra],blocks:[...s.blocks,block]});return {nb,sec,page,block}})()`);
  const select = async (index, value) => {
    await evaluate(`document.querySelectorAll('.search-filters .search-filter-btn')[${index}].click()`);
    await waitFor(`!!document.querySelector('[role="menuitemradio"][data-filter-value=' + ${JSON.stringify(JSON.stringify(value))} + ']')`);
    await evaluate(`document.querySelector('[role="menuitemradio"][data-filter-value=' + ${JSON.stringify(JSON.stringify(value))} + ']').click()`);
  };
  const open = async () => { await evaluate('window.__mynote.store.getState().toggleSearch(true)'); await waitFor('!!document.querySelector(".search-panel")'); await waitFor('document.activeElement === document.querySelector(".search-input-row input")'); };
  const query = async (text) => { await evaluate(`(()=>{const input=document.querySelector('.search-input-row input');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}))})()`); };
  await open();
  await query('alphaSearchTerm');
  await waitFor('document.querySelectorAll(".search-result").length === 1');
  assert.match(await evaluate('document.querySelector(".search-result-text").innerHTML'), /<mark>alphaSearchTerm<\/mark>/);
  await select(0, fixture.nb.id); await waitFor(`document.querySelector('.search-result-title')?.textContent === '筛选目标页'`);
  await select(1, fixture.sec.id); await waitFor('document.querySelectorAll(".search-result").length === 1');
  await select(2, 'day'); await waitFor('document.querySelectorAll(".search-result").length === 1');
  await evaluate('window.__mynote.store.getState().toggleSearch(false)'); await open();
  await waitFor('document.querySelectorAll(".search-result").length > 4');
  for (let i = 0; i < 4; i++) await key('ArrowDown');
  await select(0, fixture.nb.id); await waitFor('document.querySelectorAll(".search-result").length > 4');
  await select(1, fixture.sec.id); await waitFor('document.querySelectorAll(".search-result").length > 4');
  await select(2, 'day'); await waitFor('document.querySelectorAll(".search-result").length > 4');
  await select(2, 'month'); await waitFor('document.querySelectorAll(".search-result").length === 6');
  await select(2, 'day'); await waitFor('document.querySelectorAll(".search-result").length === 6');
  await select(0, ''); await waitFor('document.querySelectorAll(".search-result").length > 4');
  await select(0, fixture.nb.id); await waitFor('document.querySelectorAll(".search-result").length === 6');
  await select(2, 'any'); await waitFor('document.querySelectorAll(".search-result").length === 7');
  // A narrowing selection after moving the cursor must not leave Enter on a stale index.
  await key('ArrowDown'); await key('ArrowDown'); await select(2, 'day'); await waitFor('document.querySelectorAll(".search-result").length === 6');
  await query('筛选目标页'); await waitFor(`document.querySelectorAll('.search-result').length === 1 && document.querySelector('.search-result-title')?.textContent === '筛选目标页'`);
  await key('Enter');
  await waitFor(`window.__mynote.store.getState().searchOpen === true && window.__mynote.store.getState().currentPageId === ${JSON.stringify(fixture.page.id)}`);
  await query('alphaSearchTerm'); await waitFor('document.querySelectorAll(".search-result").length === 1');
  await evaluate(`document.querySelector('.search-result').click()`);
  await waitFor(`window.__mynote.store.getState().searchOpen === true && window.__mynote.store.getState().flashBlockId === ${JSON.stringify(fixture.block.id)}`);
  await query('noSuchSearchTerm'); await waitFor('!!document.querySelector(".search-empty")');
  await key('ArrowDown'); await key('ArrowUp'); await key('Enter'); await waitFor('window.__mynote.store.getState().searchOpen === true');
  await key('Escape'); await waitFor('window.__mynote.store.getState().searchOpen === false');
  console.log('PASS isolated search notebook/section/date filters, highlighting, navigation, cursor reset and empty-result keyboard handling');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
