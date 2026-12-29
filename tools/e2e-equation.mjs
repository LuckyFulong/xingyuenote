/** Run against an isolated Chrome profile: node tools/e2e-equation.mjs [url] */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const profile = await mkdtemp(join(tmpdir(), 'mynote-equation-'));
const port = 19437;
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = spawn(chrome, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, process.argv[2] || 'http://127.0.0.1:5173/'], { stdio: 'ignore' });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;
try {
  let pages;
  for (let i = 0; i < 100; i++) {
    try { pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (pages.length) break; } catch {}
    await delay(100);
  }
  if (!pages?.length) throw new Error('Chrome did not start');
  ws = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => { const seq = ++id; pending.set(seq, { resolve, reject }); ws.send(JSON.stringify({ id: seq, method, params })); });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(100); }
    throw new Error(`Timed out: ${expression}`);
  };
  const check = (name, condition) => { if (!condition) throw new Error(`FAIL ${name}`); console.log(`PASS ${name}`); };
  await waitFor("!!document.querySelector('.block-editable')");
  await evaluate(`(() => { const host = document.querySelector('.block-editable'); host.focus(); const r = document.createRange(); r.selectNodeContents(host); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', code: 'Equal', altKey: true, bubbles: true, cancelable: true })); })()`);
  await waitFor("!!document.querySelector('math-field')");
  check('Alt+= opens formula editor', true);
  check('formula editor is inside the content box', await evaluate("!!document.querySelector('.block-editable .inline-equation math-field') && !document.querySelector('.equation-dialog')"));
  await waitFor("!!document.querySelector('.ribbon-tab.is-active') && document.querySelector('.ribbon-tab.is-active').textContent === '公式'");
  check('formula ribbon opens automatically', await evaluate("!!document.querySelector('[aria-label=公式字号]')"));
  check('operators, symbols and structures are separate groups', await evaluate("['运算符', '特殊符号', '结构'].every((label) => Array.from(document.querySelectorAll('.ribbon-group-label')).some((item) => item.textContent === label))"));
  await waitFor("document.querySelector('math-field').matches(':focus-within')");
  await send('Input.insertText', { text: 'x' });
  check('typing enters formula directly', await evaluate("document.querySelector('math-field').value.includes('x')"));
  check('typing updates the stored equation', await evaluate("document.querySelector('.inline-equation').dataset.latex.includes('x')"));
  check('only the editable formula is visible', await evaluate("(() => { const equation = document.querySelector('.inline-equation[data-editing=true]'); return !equation.querySelector('math') && equation.querySelector('math-field').getBoundingClientRect().width > 0; })()"));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
  check('undo edits the formula', await evaluate("!document.querySelector('math-field').value.includes('x')"));
  await evaluate(`document.querySelector('[aria-label="加号"]').click()`);
  check('operator inserted', await evaluate("document.querySelector('math-field').value.includes('+')"));
  await evaluate(`document.querySelector('[aria-label="分数"]').click()`);
  check('fraction template inserted', await evaluate("document.querySelector('math-field').value.includes('frac')"));
  await evaluate(`document.querySelector('[aria-label="符号 α"]').click()`);
  check('ribbon symbol inserted', await evaluate("document.querySelector('math-field').value.includes('alpha')"));
  await evaluate(`(() => { const select = document.querySelector('[aria-label="公式字号"]'); select.value = '32'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check('font size applies to editor', await evaluate("document.querySelector('math-field').style.fontSize === '32px'"));
  if (process.env.EQUATION_SCREENSHOT) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.EQUATION_SCREENSHOT, Buffer.from(shot.data, 'base64'));
  }
  await evaluate(`(() => { const field = document.querySelector('math-field'); field.value = String.raw\`\\frac{a}{b}\`; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  check('formula stays in editing position', await evaluate("!!document.querySelector('.block-editable .inline-equation[data-editing=true] math-field')"));
  const aligned = (mode) => evaluate(`(() => { const equation = document.querySelector('.inline-equation'); const box = equation.getBoundingClientRect(); const parent = equation.parentElement.getBoundingClientRect(); const left = box.left - parent.left; const right = parent.right - box.right; return ${mode === 'center' ? 'Math.abs(left - right) < 2' : mode === 'left' ? 'Math.abs(left) < 2' : 'Math.abs(right) < 2'}; })()`);
  await evaluate(`document.querySelector('[title="公式居中"]').click()`);
  check('formula centers within the content box', await aligned('center'));
  await evaluate("document.querySelector('.inline-equation').parentElement.style.width = '360px'");
  check('formula remains centered after container resize', await aligned('center'));
  await evaluate("document.querySelector('.inline-equation').parentElement.style.removeProperty('width')");
  await evaluate(`document.querySelector('[title="公式右对齐"]').click()`);
  check('formula aligns right', await aligned('right'));
  await evaluate(`document.querySelector('[title="公式左对齐"]').click()`);
  check('formula aligns left', await aligned('left'));
  await evaluate(`document.querySelector('[title="行内公式"]').click()`);
  check('formula can return to inline layout', await evaluate("document.querySelector('.inline-equation').dataset.align === undefined && getComputedStyle(document.querySelector('.inline-equation')).display === 'inline-block'"));
  await evaluate(`document.querySelector('[title="公式居中"]').click()`);
  check('page export includes centered static formula while editing', await evaluate(`(async () => { const { buildPageExportHtml } = await import('/src/export.ts'); const html = await buildPageExportHtml({ title: 'Test' }); return html.includes('<mfrac>') && html.includes('data-align="center"') && !html.includes('<math-field'); })()`));
  await delay(500);
  await send('Page.reload');
  await delay(1000);
  await waitFor("!!document.querySelector('.inline-equation math mfrac')");
  check('formula persists after reload during editing', await evaluate("document.querySelector('.inline-equation').dataset.latex.includes('frac')"));
  check('saved formula appears once', await evaluate("(() => { const equation = document.querySelector('.inline-equation'); const math = equation.querySelector('math'); return equation.querySelectorAll('math').length === 1 && !equation.querySelector('math-field') && getComputedStyle(math).display !== 'none'; })()"));
  check('font size persists after reload', await evaluate("document.querySelector('.inline-equation').style.fontSize === '32px'"));
  check('center alignment persists after reload', await aligned('center'));
  check('copy preserves formula size', await evaluate(`(async () => { const { sanitizeHtml } = await import('/src/editor.ts'); const doc = new DOMParser().parseFromString(sanitizeHtml(document.querySelector('.inline-equation').outerHTML), 'text/html'); return doc.querySelector('.inline-equation')?.style.fontSize === '32px'; })()`));
  check('copy preserves formula alignment', await evaluate(`(async () => { const { sanitizeHtml } = await import('/src/editor.ts'); const doc = new DOMParser().parseFromString(sanitizeHtml(document.querySelector('.inline-equation').outerHTML), 'text/html'); const equation = doc.querySelector('.inline-equation'); return equation?.dataset.align === 'center' && equation.style.marginLeft === 'auto' && equation.style.marginRight === 'auto'; })()`));
  await evaluate(`document.querySelector('.inline-equation').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor("!!document.querySelector('math-field')");
  check('existing formula is editable', await evaluate("document.querySelector('math-field').value.includes('frac')"));
  check('saved font size is restored', await evaluate("document.querySelector('[aria-label=公式字号]')?.value === '32'"));
  check('saved alignment is reflected in toolbar', await evaluate("document.querySelector('[title=公式居中]')?.classList.contains('is-active')"));
  await waitFor("document.querySelector('math-field').matches(':focus-within')");
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor("!document.querySelector('math-field')");
  check('Escape returns to content box', await evaluate("document.activeElement?.classList.contains('block-editable')"));
  await send('Input.insertText', { text: 'z' });
  check('text can be typed after formula', await evaluate("document.querySelector('.inline-equation')?.nextSibling?.textContent?.replace(/\\u200b/g, '').startsWith('z')"));
  await evaluate(`document.querySelector('.inline-equation').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  await waitFor("!!document.querySelector('math-field')");
  await evaluate(`(() => { const field = document.querySelector('math-field'); field.value = 'x^2'; field.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.page-title-input').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); })()`);
  await waitFor("!!document.querySelector('.inline-equation math msup')");
  check('formula edit updates in place', await evaluate("document.querySelectorAll('.inline-equation').length === 1"));
  await waitFor("!document.querySelector('math-field') && !Array.from(document.querySelectorAll('.ribbon-tab')).some((tab) => tab.textContent === '公式')");
  check('clicking outside saves and closes equation ribbon', await evaluate("!document.querySelector('math-field') && !Array.from(document.querySelectorAll('.ribbon-tab')).some((tab) => tab.textContent === '公式')"));
  const docx = Buffer.from(await evaluate(`(async () => {
    const { buildDocx } = await import('/src/wordExport.ts');
    const html = '<p>before <span class="inline-equation" data-latex="x^2"><math><msup><mi>x</mi><mn>2</mn></msup></math></span> after</p>';
    const blob = await buildDocx({ notebook: { id: 'n', name: 'Test' }, sections: [{ id: 's', notebookId: 'n', name: 'Section', color: '#0078d4', order: 0 }], pages: [{ id: 'p', sectionId: 's', title: 'Test', order: 0 }], blocks: [{ id: 'b', pageId: 'p', type: 'text', html, width: 400, x: 0, y: 0 }], pageId: 'p' });
    return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
  })()`), 'base64');
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  let central = docx.indexOf(signature);
  let xml = '';
  while (central >= 0) {
    const length = docx.readUInt16LE(central + 28);
    const extra = docx.readUInt16LE(central + 30);
    const comment = docx.readUInt16LE(central + 32);
    const name = docx.subarray(central + 46, central + 46 + length).toString();
    if (name === 'word/document.xml') {
      const size = docx.readUInt32LE(central + 20);
      const offset = docx.readUInt32LE(central + 42);
      const data = offset + 30 + docx.readUInt16LE(offset + 26) + docx.readUInt16LE(offset + 28);
      const compressed = docx.subarray(data, data + size);
      xml = (docx.readUInt16LE(central + 10) === 8 ? inflateRawSync(compressed) : compressed).toString();
      break;
    }
    central = docx.indexOf(signature, central + 46 + length + extra + comment);
  }
  check('Word export contains editable equation', xml.includes('<m:oMath>') && xml.includes('<m:sSup>'));
  await evaluate(`(() => { const state = window.__mynote.store.getState(); window.testEmptyBlockId = state.addTextBlock(state.currentPageId, 20, 100); })()`);
  await waitFor("!!document.querySelector(`[data-block-id='${window.testEmptyBlockId}'] .block-editable`)");
  await evaluate(`(() => { const host = document.querySelector(\`[data-block-id="\${window.testEmptyBlockId}"] .block-editable\`); host.focus(); const range = document.createRange(); range.selectNodeContents(host); range.collapse(true); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', code: 'Equal', altKey: true, bubbles: true })); })()`);
  await waitFor("!!document.querySelector('math-field')");
  await evaluate("(() => { const title = document.querySelector('.page-title-input'); title.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); title.focus(); })()");
  await delay(400);
  check('empty equation does not leave an empty block', await evaluate("!document.querySelector(`[data-block-id='${window.testEmptyBlockId}']`)"));
} finally {
  ws?.close();
  browser.kill();
  await delay(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
