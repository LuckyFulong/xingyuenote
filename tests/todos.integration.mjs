import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const profile = await mkdtemp(join(tmpdir(), 'mynote-todos-'));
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
  for (let i = 0; i < 300; i++) { try { if ((await fetch(url)).ok) break; } catch {} if (vite.exitCode !== null || i === 299) throw Error('Vite did not start'); await delay(100); }
  chrome = spawn(process.env.CHROME_PATH || 'chrome', ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 300; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.length) break; } catch {} await delay(100); }
  if (!targets?.length) throw Error('Chrome did not start');
  ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', ({ data }) => { const message = JSON.parse(data), task = pending.get(message.id); if (!task) return; pending.delete(message.id); if (message.error) task.reject(Error(message.error.message)); else task.resolve(message.result); });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const seq = ++id; pending.set(seq, { resolve, reject }); ws.send(JSON.stringify({ id: seq, method, params })); });
  const evaluate = async (expression) => { const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.result?.description || result.exceptionDetails.exception?.description); return result.result.value; };
  const waitReady = async () => { for (let i = 0; i < 300; i++) { if (await evaluate('!!window.__mynote?.store.getState().ready')) return; await delay(100); } throw Error('application did not load'); };
  await waitReady();
  await send('Network.enable');
  const cases = await evaluate(`(async()=>{
    const {collectTodos}=await import('/src/todos.ts');
    const base={pageId:'p',x:0,y:0,width:100,z:0,bg:null,updatedAt:0};
    const blocks=[{...base,id:'inline',type:'text',table:null,html:'<div><span class="todo" data-checked="false"></span><b>嵌套<i>文本</i></b></div><table><tr><td><span class="todo" data-checked="true"></span><b>内嵌表格</b></td></tr></table><img src="/todo-test-should-not-load.png">'},
      {...base,id:'legacy',type:'table',html:'',table:{rows:[['<span class="todo" data-checked="false"></span><b>旧表格</b>','<span class="todo" data-checked="true"></span>另一格']],colWidths:[100,100],header:false}},
      {...base,id:'boundaries',type:'text',table:null,html:'<div><span class="todo" data-checked="false"></span>第一段</div>段外文本<div><span class="todo" data-checked="false"></span><b>第二<i>段</i></b></div><div><span class="todo" data-checked="false"></span>同行一<span class="todo" data-checked="true"></span><em>同行二</em><br>换行文本</div><table><tr><td><div><span class="todo" data-checked="false"></span>单元格一</div>单元格尾部</td><td><span class="todo" data-checked="true"></span>单元格二</td></tr></table>'}];
    return collectTodos(blocks,[{id:'p',sectionId:'s',title:'页面'}],[{id:'s',notebookId:'n',name:'分区'}],[{id:'n',name:'笔记本'}]).map(({blockId,text,checked})=>({blockId,text,checked}));
  })()`);
  assert.deepEqual(cases, [
    { blockId: 'inline', text: '嵌套文本', checked: false },
    { blockId: 'inline', text: '内嵌表格', checked: true },
    { blockId: 'legacy', text: '旧表格', checked: false },
    { blockId: 'legacy', text: '另一格', checked: true },
    { blockId: 'boundaries', text: '第一段', checked: false },
    { blockId: 'boundaries', text: '第二段', checked: false },
    { blockId: 'boundaries', text: '同行一', checked: false },
    { blockId: 'boundaries', text: '同行二', checked: true },
    { blockId: 'boundaries', text: '单元格一', checked: false },
    { blockId: 'boundaries', text: '单元格二', checked: true },
  ]);
  await delay(100);
  assert.equal(await evaluate(`performance.getEntriesByType('resource').some(e=>e.name.includes('todo-test-should-not-load.png'))`), false, 'stored HTML must not load images');
  const fixture = await evaluate(`(async()=>{
    const {store,db}=window.__mynote, s=store.getState();
    const page1=s.currentPageId, section=s.currentSectionId;
    const block1=s.addTextBlock(page1,100,100);
    store.getState().updateBlock(block1,{html:'<div><span class="todo" data-checked="false"></span>\u200b第一项 <b>内容</b></div><div><span class="todo" data-checked="true"></span>已完成</div>'});
    const page2=store.getState().createPage(section,'待办测试页');
    const block2=store.getState().addTextBlock(page2,100,100);
    store.getState().updateBlock(block2,{html:'<div><span class="todo" data-checked="false"></span>第二页任务</div>'});
    await db.flush(); return {page1,page2,block1,block2};
  })()`);
  await evaluate(`document.querySelector('[aria-label="待办汇总"]').click()`); await delay(100);
  let text = await evaluate(`document.querySelector('.todo-summary').innerText`);
  assert.match(text, /第一项 内容/); assert.match(text, /第二页任务/); assert.doesNotMatch(text, /已完成/);
  await evaluate(`Array.from(document.querySelectorAll('.todo-summary-filters button')).find(b=>b.textContent==='全部').click()`); await delay(50);
  text = await evaluate(`document.querySelector('.todo-summary').innerText`); assert.match(text, /已完成/);
  await evaluate(`Array.from(document.querySelectorAll('.todo-summary-result')).find(b=>b.textContent.includes('第一项 内容')).click()`); await delay(100);
  const navigation = await evaluate(`({page:window.__mynote.store.getState().currentPageId,flash:window.__mynote.store.getState().flashBlockId,open:Boolean(document.querySelector('.todo-summary[role="complementary"]'))})`);
  assert.equal(navigation.page, fixture.page1); assert.equal(navigation.flash, fixture.block1); assert.equal(navigation.open, true);
  const checked = await evaluate(`(async()=>{const {store,db}=window.__mynote;document.querySelector('[data-block-id="${fixture.block1}"] .todo').click();await db.flush();return store.getState().blocks.find(b=>b.id==='${fixture.block1}').html})()`);
  assert.match(checked, /data-checked="true"/);
  await send('Page.reload'); await delay(300); await waitReady();
  await evaluate(`document.querySelector('[aria-label="待办汇总"]').click()`); await delay(100);
  text = await evaluate(`document.querySelector('.todo-summary').innerText`); assert.doesNotMatch(text, /第一项 内容/); assert.match(text, /第二页任务/); assert.doesNotMatch(text, /已完成/);
  await evaluate(`Array.from(document.querySelectorAll('.todo-summary-filters button')).find(b=>b.textContent==='全部').click()`); await delay(50);
  text = await evaluate(`document.querySelector('.todo-summary').innerText`); assert.match(text, /第一项 内容/); assert.match(text, /已完成/);
  console.log('PASS isolated Chrome: cross-page todos, filters, navigation and reload');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
