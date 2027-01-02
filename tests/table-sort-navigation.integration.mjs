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

  /* 4. Inline sorting with formulas: rewrite same-row/single refs and keep multi-row ranges intact. */
  const formulaSort = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const pageId = store.getState().currentPageId;
    const html = [
      '<table class="inline-table has-header" style="width:600px"><tbody>',
      '<tr><td>Module</td><td>Apr</td><td>May</td><td>Total</td><td>Double</td><td data-formula="=SUM(D2:D4)">0</td></tr>',
      '<tr><td>Sync</td><td>28</td><td>26</td><td data-formula="=SUM(B2:C2)">0</td><td data-formula="=B2*2">0</td><td></td></tr>',
      '<tr><td>OCR</td><td>12</td><td>15</td><td data-formula="=SUM(B3:C3)">0</td><td data-formula="=B3*2">0</td><td></td></tr>',
      '<tr><td>Mobile</td><td>18</td><td>22</td><td data-formula="=SUM(B4:C4)">0</td><td data-formula="=B4*2">0</td><td></td></tr>',
      '</tbody></table>',
    ].join('');
    const blockId = store.getState().addTextBlock(pageId, 80, 1200, html);
    await new Promise((r) => setTimeout(r, 120));
    const host = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
    const table = host.querySelector('table.inline-table');
    const inlineTableId = table.dataset.inlineTableId;
    const readSnapshot = () => Array.from(table.rows).map((tr) =>
      Array.from(tr.cells).filter((c) => c.closest('table') === table).map((c) => ({
        text: (c.textContent ?? '').trim(),
        formula: c.getAttribute('data-formula'),
        value: c.getAttribute('data-formula-value'),
      })),
    );
    const focusCell = (r, c) => {
      const target = table.rows[r].cells[c];
      const range = document.createRange();
      range.selectNodeContents(target);
      range.collapse(true);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      host.focus({ preventScroll: true });
    };

    // Sort DESC on formula column D (Total).
    focusCell(1, 3);
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'sortDesc', inlineTableId } }));
    await new Promise((r) => setTimeout(r, 80));
    const afterDesc = readSnapshot();

    // Sort ASC on Apr column B.
    focusCell(1, 1);
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'sortAsc', inlineTableId } }));
    await new Promise((r) => setTimeout(r, 80));
    const afterAsc = readSnapshot();

    await window.__mynote.db.flush();
    const persistedHtml = (await window.__mynote.db.loadAll()).blocks.find((b) => b.id === blockId)?.html ?? '';
    return { afterDesc, afterAsc, persistedHtml };
  })()`);
  assert.deepEqual(
    formulaSort.afterDesc.map((r) => [r[0].text, r[3].formula, r[3].value, r[3].text, r[4].formula, r[4].value, r[4].text]),
    [
      ['Module', null, null, 'Total', null, null, 'Double'],
      ['Sync', '=SUM(B2:C2)', '54', '54', '=B2*2', '56', '56'],
      ['Mobile', '=SUM(B3:C3)', '40', '40', '=B3*2', '36', '36'],
      ['OCR', '=SUM(B4:C4)', '27', '27', '=B4*2', '24', '24'],
    ],
  );
  assert.equal(formulaSort.afterDesc[0][5].formula, '=SUM(D2:D4)');
  assert.equal(formulaSort.afterDesc[0][5].value, '121');
  assert.equal(formulaSort.afterDesc[0][5].text, '121');

  assert.deepEqual(
    formulaSort.afterAsc.map((r) => [r[0].text, r[1].text, r[2].text, r[3].formula, r[3].value, r[3].text, r[4].formula, r[4].value, r[4].text]),
    [
      ['Module', 'Apr', 'May', null, null, 'Total', null, null, 'Double'],
      ['OCR', '12', '15', '=SUM(B2:C2)', '27', '27', '=B2*2', '24', '24'],
      ['Mobile', '18', '22', '=SUM(B3:C3)', '40', '40', '=B3*2', '36', '36'],
      ['Sync', '28', '26', '=SUM(B4:C4)', '54', '54', '=B4*2', '56', '56'],
    ],
  );
  assert.equal(formulaSort.afterAsc[0][5].formula, '=SUM(D2:D4)');
  assert.equal(formulaSort.afterAsc[0][5].value, '121');
  assert.equal(formulaSort.afterAsc[0][5].text, '121');
  assert.match(formulaSort.persistedHtml, /data-formula="=SUM\(B2:C2\)"/);
  assert.match(formulaSort.persistedHtml, /data-formula="=SUM\(B3:C3\)"/);
  assert.match(formulaSort.persistedHtml, /data-formula="=SUM\(B4:C4\)"/);
  assert.match(formulaSort.persistedHtml, /data-formula="=SUM\(D2:D4\)"/);

  /* 5. Inline multi-cell Delete / Backspace clears content + formulas and never deletes the block. */
  const multiDelete = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const pageId = store.getState().currentPageId;
    const html = [
      '<table class="inline-table has-header" style="width:420px"><tbody>',
      '<tr><td>Item</td><td>Qty</td><td>Total</td></tr>',
      '<tr><td>Pen</td><td>2</td><td data-formula="=B2*10">20</td></tr>',
      '<tr><td>Book</td><td>3</td><td data-formula="=B3*10">30</td></tr>',
      '<tr><td>Sum</td><td></td><td data-formula="=SUM(C2:C3)">50</td></tr>',
      '</tbody></table>',
    ].join('');
    const blockId = store.getState().addTextBlock(pageId, 80, 1500, html);
    await new Promise((r) => setTimeout(r, 150));
    const host = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
    const table = host.querySelector('table.inline-table');
    const rect0 = table.rows[1].cells[1].getBoundingClientRect();
    const rect1 = table.rows[2].cells[2].getBoundingClientRect();
    // Simulate pointer drag from B2 to C3.
    table.rows[1].cells[1].dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: rect0.left + 8, clientY: rect0.top + 8, bubbles: true, cancelable: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: rect1.left + 8, clientY: rect1.top + 8, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: rect1.left + 8, clientY: rect1.top + 8, bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
    const pickedCount = table.querySelectorAll('[data-table-picked="true"]').length;
    const activeInHost = host.contains(document.activeElement) || document.activeElement === host;
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 100));
    const blockStillExists = store.getState().blocks.some((b) => b.id === blockId);
    const liveTable = document.querySelector('[data-block-id="' + blockId + '"] table.inline-table');
    const afterDelete = {
      b2: liveTable.rows[1].cells[1].textContent.trim(),
      c2: liveTable.rows[1].cells[2].textContent.trim(),
      c2Formula: liveTable.rows[1].cells[2].getAttribute('data-formula'),
      b3: liveTable.rows[2].cells[1].textContent.trim(),
      c3: liveTable.rows[2].cells[2].textContent.trim(),
      c3Formula: liveTable.rows[2].cells[2].getAttribute('data-formula'),
      c4: liveTable.rows[3].cells[2].textContent.trim(),
    };
    store.getState().undo();
    await new Promise((r) => setTimeout(r, 100));
    const afterUndoB2 = document.querySelector('[data-block-id="' + blockId + '"] table.inline-table').rows[1].cells[1].textContent.trim();
    return { pickedCount, activeInHost, blockStillExists, afterDelete, afterUndoB2 };
  })()`);
  assert.equal(multiDelete.pickedCount, 4);
  assert.equal(multiDelete.activeInHost, true, 'multi-cell drag keeps DOM focus inside editor host');
  assert.equal(multiDelete.blockStillExists, true, 'multi-cell Delete must not delete the block');
  assert.deepEqual(multiDelete.afterDelete, {
    b2: '', c2: '', c2Formula: null, b3: '', c3: '', c3Formula: null, c4: '0',
  });
  assert.equal(multiDelete.afterUndoB2, '2', 'multi-cell Delete is cleanly undoable');

  /* 6. Formula clearing, error cleanup, direct-edit non-resurrection, cycle detection, row/col mutation, merge/split. */
  const formulaBugs = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const pageId = store.getState().currentPageId;
    const html = [
      '<table class="inline-table has-header" data-col-formulas=\\'{&quot;2&quot;:&quot;=A/B&quot;}\\' style="width:480px"><tbody>',
      '<tr><td>A</td><td>B</td><td>C</td></tr>',
      '<tr><td>10</td><td>2</td><td></td></tr>',
      '<tr><td>10</td><td>0</td><td></td></tr>',
      '</tbody></table>',
    ].join('');
    const blockId = store.getState().addTextBlock(pageId, 80, 1780, html);
    await new Promise((r) => setTimeout(r, 140));
    const host = document.querySelector('[data-block-id="' + blockId + '"] .block-editable');
    let table = host.querySelector('table.inline-table');
    const inlineTableId = table.dataset.inlineTableId;
    const m = await import('/src/tableFormula.ts');
    m.recalculateInlineTable(table, null);
    const beforeClear = {
      c2: table.rows[1].cells[2].textContent.trim(),
      c2Active: table.rows[1].cells[2].getAttribute('data-formula-active'),
      c3: table.rows[2].cells[2].textContent.trim(),
      c3Active: table.rows[2].cells[2].getAttribute('data-formula-active'),
    };
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'setColFormula:2:', inlineTableId } }));
    await new Promise((r) => setTimeout(r, 100));
    table = document.querySelector('[data-block-id="' + blockId + '"] table.inline-table');
    const afterClearCol = {
      colFormulas: table.getAttribute('data-col-formulas'),
      c2: table.rows[1].cells[2].textContent.trim(),
      c2Active: table.rows[1].cells[2].getAttribute('data-formula-active'),
      c2Value: table.rows[1].cells[2].getAttribute('data-formula-value'),
      c3: table.rows[2].cells[2].textContent.trim(),
      c3Active: table.rows[2].cells[2].getAttribute('data-formula-active'),
    };

    // Bidirectional circular reference marks BOTH cells #循环.
    const cycleId = store.getState().addTextBlock(pageId, 80, 1980, '<table class="inline-table"><tbody><tr><td data-formula="=B1">0</td><td data-formula="=A1">0</td></tr></tbody></table>');
    await new Promise((r) => setTimeout(r, 120));
    const cycleTable = document.querySelector('[data-block-id="' + cycleId + '"] table.inline-table');
    m.recalculateInlineTable(cycleTable, null);
    const cycleText = [cycleTable.rows[0].cells[0].textContent.trim(), cycleTable.rows[0].cells[1].textContent.trim()];

    // Row insertion shifts fixed cell refs and keeps calculated value accurate.
    const shiftId = store.getState().addTextBlock(pageId, 80, 2120, '<table class="inline-table"><tbody><tr><td>10</td><td data-formula="=A1*3">30</td></tr><tr><td>5</td><td></td></tr></tbody></table>');
    await new Promise((r) => setTimeout(r, 120));
    const shiftHost = document.querySelector('[data-block-id="' + shiftId + '"] .block-editable');
    const shiftTable = shiftHost.querySelector('table.inline-table');
    const r0 = document.createRange();
    r0.selectNodeContents(shiftTable.rows[0].cells[0]);
    r0.collapse(true);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r0);
    shiftHost.focus({ preventScroll: true });
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'addRowAbove', inlineTableId: shiftTable.dataset.inlineTableId } }));
    await new Promise((r) => setTimeout(r, 100));
    const shiftedFormula = document.querySelector('[data-block-id="' + shiftId + '"] table.inline-table').rows[1].cells[1].getAttribute('data-formula');

    // Direct edit removes data-formula so recalc does not resurrect the old formula result.
    const editCell = document.querySelector('[data-block-id="' + shiftId + '"] table.inline-table').rows[1].cells[1];
    editCell.textContent = '99';
    const rEdit = document.createRange();
    rEdit.selectNodeContents(editCell);
    rEdit.collapse(false);
    sel.removeAllRanges();
    sel.addRange(rEdit);
    shiftHost.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
    const afterDirectEdit = {
      formula: editCell.getAttribute('data-formula'),
      text: editCell.textContent.trim(),
    };

    // Merging formula cells clears data-formula on surviving anchor cell.
    const mergeId = store.getState().addTextBlock(pageId, 80, 2300, '<table class="inline-table"><tbody><tr><td data-formula="=1+1">2</td><td data-formula="=2+2">4</td></tr></tbody></table>');
    await new Promise((r) => setTimeout(r, 120));
    const mergeHost = document.querySelector('[data-block-id="' + mergeId + '"] .block-editable');
    const mergeTable = mergeHost.querySelector('table.inline-table');
    const mr0 = mergeTable.rows[0].cells[0].getBoundingClientRect();
    const mr1 = mergeTable.rows[0].cells[1].getBoundingClientRect();
    mergeTable.rows[0].cells[0].dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: mr0.left + 8, clientY: mr0.top + 8, bubbles: true, cancelable: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: mr1.left + 8, clientY: mr1.top + 8, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: mr1.left + 8, clientY: mr1.top + 8, bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
    window.dispatchEvent(new CustomEvent('mynote:table-action', { detail: { action: 'merge', inlineTableId: mergeTable.dataset.inlineTableId } }));
    await new Promise((r) => setTimeout(r, 80));
    const mergedAnchorFormula = document.querySelector('[data-block-id="' + mergeId + '"] table.inline-table').rows[0].cells[0].getAttribute('data-formula');

    return { beforeClear, afterClearCol, cycleText, shiftedFormula, afterDirectEdit, mergedAnchorFormula };
  })()`);
  assert.deepEqual(formulaBugs.beforeClear, { c2: '5', c2Active: 'true', c3: '#除零', c3Active: 'error' });
  assert.deepEqual(formulaBugs.afterClearCol, {
    colFormulas: null, c2: '5', c2Active: null, c2Value: null, c3: '', c3Active: null,
  });
  assert.deepEqual(formulaBugs.cycleText, ['#循环', '#循环']);
  assert.equal(formulaBugs.shiftedFormula, '=A2*3');
  assert.deepEqual(formulaBugs.afterDirectEdit, { formula: null, text: '99' });
  assert.equal(formulaBugs.mergedAnchorFormula, null);

  /* 7. Standalone TableBlock: multi-cell Delete clears selected cells without removing the block, and row deletion keeps surviving spans. */
  const blockTableChecks = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const pageId = store.getState().currentPageId;
    const blockId = store.getState().addTableBlock(pageId, 80, 2450, 3, 2);
    store.getState().updateBlock(blockId, {
      table: {
        rows: [['A', 'B'], ['C', 'D'], ['E', 'F']],
        colWidths: [140, 140],
        header: false,
      },
    });
    await new Promise((r) => setTimeout(r, 140));
    const wrap = document.querySelector('[data-block-id="' + blockId + '"]');
    const c0 = wrap.querySelector('[data-coord="0:0"] .cell-editable');
    const c1 = wrap.querySelector('[data-coord="1:1"] .cell-editable');
    const rect0 = c0.getBoundingClientRect();
    const rect1 = c1.getBoundingClientRect();
    c0.dispatchEvent(new PointerEvent('pointerdown', { button: 0, clientX: rect0.left + 8, clientY: rect0.top + 8, bubbles: true, cancelable: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: rect1.left + 8, clientY: rect1.top + 8, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: rect1.left + 8, clientY: rect1.top + 8, bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
    c0.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 100));
    const blockStillExists = store.getState().blocks.some((b) => b.id === blockId);
    const rowsAfterDelete = store.getState().blocks.find((b) => b.id === blockId)?.table?.rows;
    return { blockStillExists, rowsAfterDelete };
  })()`);
  assert.equal(blockTableChecks.blockStillExists, true);
  assert.deepEqual(blockTableChecks.rowsAfterDelete, [['', ''], ['', ''], ['E', 'F']]);

  console.log('PASS table sorting and cell-to-cell arrow navigation');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) { chrome.kill(); await new Promise((resolve) => chrome.once('exit', resolve)); }
  if (vite.exitCode === null) { vite.kill(); await new Promise((resolve) => vite.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
