import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const profile = await mkdtemp(join(tmpdir(), 'mynote-table-sort-'));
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

  /* 1. Inline table: arrow keys move between real cells only on cell boundaries. */
  const navChecks = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const pageId = store.getState().currentPageId;
    const blockId = store.getState().addTextBlock(pageId, 80, 80, '<table class="inline-table has-header" style="width:420px"><tbody><tr><td>Head1</td><td>Head2</td></tr><tr><td>Alpha</td><td>Beta</td></tr><tr><td>Gamma</td><td>Delta</td></tr></tbody></table>');
    await new Promise((r) => setTimeout(r, 120));
    const host = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
    const table = host.querySelector('table.inline-table');
    const rows = Array.from(table.rows).map((tr) => Array.from(tr.cells).filter((c) => c.closest('table') === table));
    const caretCell = () => {
      const node = getSelection()?.anchorNode;
      const el = node instanceof Element ? node : node?.parentElement;
      const cell = el?.closest?.('td, th');
      return cell && cell.closest('table') === table ? cell.textContent.trim() : null;
    };
    const setCaret = (cell, where) => {
      host.focus({ preventScroll: true });
      const range = document.createRange();
      if (typeof where === 'number') {
        const text = cell.firstChild;
        const offset = Math.min(where, text.textContent.length);
        range.setStart(text, offset);
        range.collapse(true);
      } else {
        range.selectNodeContents(cell);
        range.collapse(where === 'start');
      }
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    };
    const press = (key) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      host.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const settle = () => new Promise((r) => setTimeout(r, 40));

    setCaret(rows[1][1], 'end');
    const down = { prevented: press('ArrowDown'), cell: caretCell() };
    await settle();
    const up = { prevented: press('ArrowUp'), cell: caretCell() };
    await settle();
    setCaret(rows[1][1], 'start');
    const left = { prevented: press('ArrowLeft'), cell: caretCell() };
    await settle();
    setCaret(rows[1][0], 'end');
    const right = { prevented: press('ArrowRight'), cell: caretCell() };
    await settle();
    setCaret(rows[1][0], 'end');
    const top = { prevented: press('ArrowUp'), cell: caretCell() };
    await settle();
    setCaret(rows[1][1], 2);
    const middle = { prevented: press('ArrowRight'), cell: caretCell() };
    await settle();

    // Multi-line cell: arrow first crosses visual lines, then leaves the cell.
    const multiId = store.getState().addTextBlock(pageId, 80, 320, '<table class="inline-table"><tbody><tr><td><div>firstLine</div><div>secondLine</div></td><td>rightCell</td></tr><tr><td>belowCell</td><td>belowRight</td></tr></tbody></table>');
    await new Promise((r) => setTimeout(r, 120));
    const multiHost = document.querySelector('[data-block-id="' + multiId + '"] .block-editable');
    const multiTable = multiHost.querySelector('table.inline-table');
    const firstDiv = multiTable.querySelector('td div');
    const secondDiv = multiTable.querySelectorAll('td div')[1];
    const multiCellText = () => {
      const node = getSelection()?.anchorNode;
      const el = node instanceof Element ? node : node?.parentElement;
      return el?.closest?.('td, th')?.textContent?.trim() ?? null;
    };
    multiHost.focus({ preventScroll: true });
    const r1 = document.createRange();
    r1.setStart(firstDiv.firstChild, firstDiv.firstChild.textContent.length);
    r1.collapse(true);
    let selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(r1);
    const e1 = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    multiHost.dispatchEvent(e1);
    await settle();
    const firstLineDown = { prevented: e1.defaultPrevented, cell: multiCellText() };

    const r2 = document.createRange();
    r2.setStart(secondDiv.firstChild, secondDiv.firstChild.textContent.length);
    r2.collapse(true);
    selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(r2);
    const e2 = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    multiHost.dispatchEvent(e2);
    await settle();
    const lastLineDown = { prevented: e2.defaultPrevented, cell: multiCellText() };

    return { down, up, left, right, top, middle, firstLineDown, lastLineDown };
  })()`);
  assert.deepEqual(navChecks.down, { prevented: true, cell: 'Delta' });
  assert.deepEqual(navChecks.up, { prevented: true, cell: 'Beta' });
  assert.deepEqual(navChecks.left, { prevented: true, cell: 'Alpha' });
  assert.deepEqual(navChecks.right, { prevented: true, cell: 'Beta' });
  assert.deepEqual(navChecks.top, { prevented: true, cell: 'Head1' });
  assert.deepEqual(navChecks.middle, { prevented: false, cell: 'Beta' }, 'in-cell arrows keep normal caret movement');
  assert.equal(navChecks.firstLineDown.prevented, false, 'first visual line stays inside a multi-line cell');
  assert.equal(navChecks.firstLineDown.cell, 'firstLinesecondLine');
  assert.deepEqual(navChecks.lastLineDown, { prevented: true, cell: 'belowCell' });

  /* 2. Inline sorting: header stays, numeric/text/blank ordering and feedback. */
  const sortChecks = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const pageId = store.getState().currentPageId;
    const blockId = store.getState().addTextBlock(pageId, 80, 520, '<table class="inline-table has-header" style="width:420px"><tbody><tr><td>Name</td><td>Score</td></tr><tr><td>B</td><td>20</td></tr><tr><td>A</td><td>5</td></tr><tr><td>C</td><td>n/a</td></tr><tr><td>D</td><td></td></tr></tbody></table>');
    await new Promise((r) => setTimeout(r, 120));
    const host = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
    const table = host.querySelector('table.inline-table');
    const bodyRows = () => Array.from(table.rows).slice(1).map((tr) => Array.from(tr.cells).filter((c) => c.closest('table') === table).map((c) => c.textContent.trim()));
    const header = () => Array.from(table.rows[0].cells).filter((c) => c.closest('table') === table).map((c) => c.textContent.trim());
    const scoreCell = table.rows[1].cells[1];
    const range = document.createRange();
    range.selectNodeContents(scoreCell);
    range.collapse(true);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    host.focus({ preventScroll: true });
    const inlineTableId = table.dataset.inlineTableId;
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'sortAsc', inlineTableId } }));
    await new Promise((r) => setTimeout(r, 60));
    const asc = { header: header(), rows: bodyRows(), toast: store.getState().toast };
    const nextScoreCell = table.rows[1].cells[1];
    const r2 = document.createRange();
    r2.selectNodeContents(nextScoreCell);
    r2.collapse(true);
    selection.removeAllRanges();
    selection.addRange(r2);
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'sortDesc', inlineTableId } }));
    await new Promise((r) => setTimeout(r, 60));
    const desc = { header: header(), rows: bodyRows(), toast: store.getState().toast };
    await window.__mynote.db.flush();
    const persistedHtml = (await window.__mynote.db.loadAll()).blocks.find((b) => b.id === blockId)?.html ?? '';
    const persistedValues = (persistedHtml.match(/<tr>.*?<\\/tr>/g) ?? []).length;

    // Merged table refuses to sort and keeps its structure.
    const mergedId = store.getState().addTextBlock(pageId, 80, 760, '<table class="inline-table"><tbody><tr><td rowspan="2">M</td><td>2</td></tr><tr><td>1</td></tr></tbody></table>');
    await new Promise((r) => setTimeout(r, 120));
    const mergedHost = document.querySelector('[data-block-id="' + mergedId + '"] .block-editable');
    const mergedTable = mergedHost.querySelector('table.inline-table');
    const mergedBefore = mergedTable.outerHTML;
    const mergedRange = document.createRange();
    mergedRange.selectNodeContents(mergedTable.rows[0].cells[1]);
    mergedRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(mergedRange);
    mergedHost.focus({ preventScroll: true });
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'sortAsc', inlineTableId: mergedTable.dataset.inlineTableId } }));
    await new Promise((r) => setTimeout(r, 60));
    const merged = { unchanged: mergedTable.outerHTML === mergedBefore, toast: store.getState().toast };

    return { asc, desc, persistedValues, merged };
  })()`);
  assert.deepEqual(sortChecks.asc.header, ['Name', 'Score']);
  assert.deepEqual(sortChecks.asc.rows, [['A', '5'], ['B', '20'], ['C', 'n/a'], ['D', '']]);
  assert.match(sortChecks.asc.toast ?? '', /第 2 列升序排列（4 行）/);
  assert.deepEqual(sortChecks.desc.header, ['Name', 'Score']);
  assert.deepEqual(sortChecks.desc.rows, [['B', '20'], ['A', '5'], ['C', 'n/a'], ['D', '']]);
  assert.match(sortChecks.desc.toast ?? '', /第 2 列降序排列（4 行）/);
  assert.equal(sortChecks.persistedValues, 5, 'sorting is persisted to storage');
  assert.deepEqual(sortChecks.merged, { unchanged: true, toast: '包含合并单元格的表格暂不支持排序' });

  /* 3. Standalone TableBlock sorting through the shared table-action channel. */
  const blockSort = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const pageId = store.getState().currentPageId;
    const blockId = store.getState().addTableBlock(pageId, 80, 980, 3, 2);
    store.getState().updateBlock(blockId, { table: { rows: [['Name', 'Score'], ['B', '20'], ['A', '5'], ['C', 'n/a']], colWidths: [180, 120], header: true } });
    await new Promise((r) => setTimeout(r, 120));
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'sortAsc', blockId } }));
    await new Promise((r) => setTimeout(r, 60));
    const afterAsc = store.getState().blocks.find((b) => b.id === blockId)?.table?.rows;
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'sortDesc', blockId } }));
    await new Promise((r) => setTimeout(r, 60));
    const afterDesc = store.getState().blocks.find((b) => b.id === blockId)?.table?.rows;
    return { afterAsc, afterDesc };
  })()`);
  assert.deepEqual(blockSort.afterAsc, [['Name', 'Score'], ['A', '5'], ['B', '20'], ['C', 'n/a']]);
  assert.deepEqual(blockSort.afterDesc, [['Name', 'Score'], ['C', 'n/a'], ['B', '20'], ['A', '5']]);

  console.log('PASS table sorting and cell-to-cell arrow navigation');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
