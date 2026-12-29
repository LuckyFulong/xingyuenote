import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

function resolveChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe` : '',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || 'chrome';
}

const existingBaseUrl = process.argv[2] ? new URL(process.argv[2]).origin : null;
const profile = await mkdtemp(join(tmpdir(), 'mynote-audit-reg-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const debugPort = await freePort();
const vitePort = existingBaseUrl ? null : await freePort();
const baseUrl = existingBaseUrl ?? `http://127.0.0.1:${vitePort}`;
const vite = existingBaseUrl
  ? null
  : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });

let chrome;
let ws;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(`${baseUrl}/`)).ok) break;
    } catch {}
    if ((vite && vite.exitCode !== null) || i === 299) throw new Error('Vite server unreachable');
    await delay(100);
  }

  chrome = spawn(
    resolveChrome(),
    ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), '--window-size=1280,820', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, `${baseUrl}/?ui=desktop`],
    { stdio: 'ignore' },
  );

  let targets;
  for (let i = 0; i < 300; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      if (targets.length) break;
    } catch {}
    await delay(100);
  }
  if (!targets?.length) throw new Error('Chrome did not start');

  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    const task = pending.get(msg.id);
    if (!task) return;
    pending.delete(msg.id);
    msg.error ? task.reject(new Error(msg.error.message)) : task.resolve(msg.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.result?.description || res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result.value;
  };
  await send('Page.enable');

  const waitReady = async (selector = '.titlebar') => {
    for (let i = 0; i < 300; i++) {
      if (await evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}) && window.__mynote?.store?.getState()?.ready)`)) return;
      await delay(100);
    }
    throw new Error(`Timed out waiting for ${selector}`);
  };

  await waitReady('.titlebar');

  // 1. Desktop checks: DATA-02, DATA-04, EDIT-01..04, EDIT-06, EDIT-08, SEC-01, UX-05, UX-06
  const desktopRes = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const db = await import('/src/db.ts');
    const searchMatch = await import('/src/searchMatch.ts');
    const mdImport = await import('/src/markdownImport.ts');
    const mdExport = await import('/src/markdownExport.ts');
    const exp = await import('/src/export.ts');
    const assetsMod = await import('/src/assets.ts');
    const backupMod = await import('/src/backup.ts');

    // DATA-01: prepareBackup preserves todo contenteditable="false" under real browser DOMParser
    const todoPrepared = await backupMod.prepareBackup(JSON.stringify({
      app: 'mynote',
      version: 3,
      notebooks: [{ id: 'n1', name: 'N1', color: '#000', order: 0, createdAt: 1 }],
      sections: [{ id: 's1', notebookId: 'n1', name: 'S1', color: '#000', order: 0 }],
      pages: [{ id: 'p1', sectionId: 's1', parentId: null, title: 'P1', order: 0, createdAt: 1, updatedAt: 1 }],
      blocks: [{
        id: 'b1',
        pageId: 'p1',
        type: 'text',
        x: 10,
        y: 10,
        width: 240,
        z: 1,
        table: null,
        bg: null,
        html: '<p><span class="todo" data-checked="true" contenteditable="false"></span>RealDomTodo</p>',
        updatedAt: 1,
      }, {
        id: 'b2',
        pageId: 'p1',
        type: 'attachment',
        x: 10,
        y: 80,
        width: 240,
        z: 2,
        table: null,
        bg: null,
        html: '',
        attachment: { assetId: 'a0', name: 'empty.txt', mime: 'text/plain;charset=utf-8', size: 0 },
        updatedAt: 1,
      }],
      assets: {
        a0: 'data:text/plain;charset=utf-8;base64,',
      },
      currentNotebookId: 'n1',
      currentSectionId: 's1',
      currentPageId: 'p1',
      customTemplates: [{ id: 't1', label: 'T', description: 'd', category: 'custom', title: 'T', html: '<p>Body</p>' }],
    }));
    const backupTodoOk = todoPrepared.snapshot.blocks[0].html.includes('contenteditable="false"')
      && todoPrepared.customTemplates?.length === 1
      && todoPrepared.assets[0]?.blob.size === 0;

    // EDIT-02: Boundary breaks across <img>, <br>, inline-equation, and Turkish uppercase I-dot.
    const host = document.createElement('div');
    host.innerHTML = '<p>foo<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">bar<br>İstanbul foo</p>';
    const foobarMatches = searchMatch.collectTextMatchRanges(host, 'foobar');
    const turkishAfter = searchMatch.collectTextMatchRanges(host, 'foo').map(r => r.toString());
    const turkishSelf = searchMatch.collectTextMatchRanges(host, 'İstanbul');

    // EDIT-01 & EDIT-03 & EDIT-04: Find & Replace batch undo = 1 step + highlights clear on 0 hits + Backspace in find input safe
    const s0 = store.getState();
    const curPgId = s0.currentPageId;
    const bA = s0.addTextBlock(curPgId, 40, 200, '<p>alphaToken alphaToken</p>');
    const bB = s0.addTextBlock(curPgId, 40, 320, '<p>alphaToken end</p>');
    await new Promise(r => setTimeout(r, 80));

    s0.selectBlock(bA, false);
    const blocksBeforeShortcut = store.getState().blocks.filter(b => b.pageId === curPgId).length;
    s0.toggleFind(true);
    await new Promise(r => setTimeout(r, 80));
    const findInput = document.querySelector('.find-bar input');
    findInput?.focus();
    findInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 50));
    const blocksAfterFindBackspace = store.getState().blocks.filter(b => b.pageId === curPgId).length;

    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    nativeSetter.call(findInput, 'alphaToken');
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    const replaceInput = document.querySelectorAll('.find-bar input')[1];
    nativeSetter.call(replaceInput, 'omegaToken');
    replaceInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 60));

    const undoLenBeforeReplaceAll = store.getState().undoStack.length;
    const replaceAllBtn = Array.from(document.querySelectorAll('.find-bar button')).find(b => b.textContent?.includes('全部替换'));
    replaceAllBtn?.click();
    await new Promise(r => setTimeout(r, 80));
    const undoLenAfterReplaceAll = store.getState().undoStack.length;
    const replacedTexts = store.getState().blocks.filter(b => b.id === bA || b.id === bB).map(b => b.html);

    // Query with 0 hits must clear CSS.highlights
    nativeSetter.call(findInput, 'definitelyNoMatchXYZ');
    findInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 60));
    const highlightSizeOnMiss = typeof CSS !== 'undefined' && 'highlights' in CSS
      ? Array.from(CSS.highlights.keys()).filter(k => String(k).startsWith('mynote-find')).length
      : 0;

    // 1 undo reverts BOTH blocks
    store.getState().undo();
    await new Promise(r => setTimeout(r, 60));
    const revertedTexts = store.getState().blocks.filter(b => b.id === bA || b.id === bB).map(b => b.html);
    store.getState().toggleFind(false);

    // EDIT-06: Escaped pipe, nested list, backtick fence, top-level text
    const tick = String.fromCharCode(96);
    const bt3 = tick.repeat(3);
    const bt4 = tick.repeat(4);
    const htmlFromMd = mdImport.markdownToHtml('| H1 | H2 |\\n| --- | --- |\\n| a\\\\|b | c |\\n\\n- item1\\n  - sub1\\n    - leaf1\\n\\n' + bt3 + 'md\\n~~~fence~~~\\n' + bt4 + 'code' + bt4 + '\\n' + bt3);
    const backMd = mdExport.htmlToMarkdown('Top line<p>Next paragraph</p>');
    const multiBacktick = mdExport.htmlToMarkdown('<pre class="code-block"><code>foo ' + bt3 + ' bar</code></pre>');

    // EDIT-08: Notebook export HTML preserves overlayStrokes
    const curPage = store.getState().pages.find(p => p.id === curPgId);
    const curSec = store.getState().sections.find(s => s.id === curPage.sectionId);
    const curNb = store.getState().notebooks.find(n => n.id === curSec.notebookId);
    const nbHtml = await exp.buildNotebookHtml({
      notebook: curNb,
      sections: [curSec],
      pages: [{ ...curPage, overlayStrokes: [{ tool: 'pen', color: '#ff0000', width: 4, points: [[10, 10], [80, 90]] }] }],
      blocks: [],
    });

    // DATA-01 & DATA-02: SVG asset rasterizes to PNG on creation, and deleting in-use asset throws AssetInUseError cleanly
    const svgBlob = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="red"/></svg>'], { type: 'image/svg+xml' });
    const imgFile = new File([svgBlob], 'icon.svg', { type: 'image/svg+xml' });
    const asset = await assetsMod.createAsset(imgFile, imgFile.name);
    const rasterizedToPng = asset.mime === 'image/png';
    store.getState().addTextBlock(curPgId, 50, 420, '<p><img data-asset-id="' + asset.id + '" alt="x"></p>');
    await new Promise(r => setTimeout(r, 120));
    let assetInUseThrown = false;
    try {
      await db.deleteAsset(asset.id);
    } catch (err) {
      assetInUseThrown = err instanceof Error && err.name === 'AssetInUseError';
    }
    const saveStatusAfterInUse = store.getState().saveStatus;

    // UX-06: Light gold uses bright golden-yellow fill with a WCAG AA text ink (#805c00)
    store.getState().setTheme('light');
    store.getState().setAccent('gold');
    await new Promise(r => setTimeout(r, 50));
    const rootStyle = getComputedStyle(document.documentElement);
    const goldAccent = rootStyle.getPropertyValue('--accent').trim().toLowerCase();
    const goldInk = rootStyle.getPropertyValue('--accent-ink').trim().toLowerCase();
    store.getState().setAccent('blue');

    return {
      foobarMatches: foobarMatches.length,
      turkishFooMatched: turkishAfter.length === 2 && turkishAfter.every(t => t === 'foo') && turkishSelf.length === 1,
      blocksBeforeShortcut,
      blocksAfterFindBackspace,
      undoDelta: undoLenAfterReplaceAll - undoLenBeforeReplaceAll,
      replacedOk: replacedTexts.every(h => h.includes('omegaToken') && !h.includes('alphaToken')),
      revertedOk: revertedTexts.every(h => h.includes('alphaToken') && !h.includes('omegaToken')),
      highlightSizeOnMiss,
      hasEscapedPipeCell: htmlFromMd.includes('<td>a|b</td>') || htmlFromMd.includes('<th>a|b</th>'),
      nestedUlCount: (htmlFromMd.match(/<ul>/g) ?? []).length,
      backMdHasTop: backMd.includes('Top line'),
      multiBacktickFenced: new RegExp('^' + tick + '{4}', 'm').test(multiBacktick),
      nbHtmlHasOverlaySvg: nbHtml.html.includes('<svg') && nbHtml.html.includes('#ff0000'),
      assetInUseThrown,
      saveStatusAfterInUse,
      goldAccent,
      goldInk,
      backupTodoOk,
      rasterizedToPng,
    };
  })()`);

  assert.equal(desktopRes.backupTodoOk, true, 'prepareBackup must keep todo contenteditable="false" and customTemplates');
  assert.equal(desktopRes.rasterizedToPng, true, 'SVG upload must be rasterized to image/png');

  assert.equal(desktopRes.foobarMatches, 0, 'foobar must not match across <img>');
  assert.equal(desktopRes.turkishFooMatched, true, 'Turkish İ expansion must keep exact UTF-16 Range offsets for following text');
  assert.equal(desktopRes.blocksAfterFindBackspace, desktopRes.blocksBeforeShortcut, 'Backspace in Find input must not delete block');
  assert.equal(desktopRes.undoDelta, 1, 'Replace all must create exactly 1 undo step');
  assert.equal(desktopRes.replacedOk, true);
  assert.equal(desktopRes.revertedOk, true);
  assert.equal(desktopRes.highlightSizeOnMiss, 0, 'CSS.highlights must clear on 0 hits');
  assert.equal(desktopRes.hasEscapedPipeCell, true, 'Escaped pipe in Markdown table must stay in 1 cell');
  assert.ok(desktopRes.nestedUlCount >= 2, 'Nested list must preserve nested <ul>');
  assert.equal(desktopRes.backMdHasTop, true, 'Top-level text before <p> must be exported');
  assert.equal(desktopRes.multiBacktickFenced, true, 'Code containing ``` must use dynamic longer fence');
  assert.equal(desktopRes.nbHtmlHasOverlaySvg, true, 'Notebook export HTML must render overlayStrokes SVG');
  assert.equal(desktopRes.assetInUseThrown, true, 'deleteAsset on live asset must throw AssetInUseError');
  assert.notEqual(desktopRes.saveStatusAfterInUse, 'error', 'AssetInUseError must not poison saveStatus');
  assert.equal(desktopRes.goldAccent, '#f7c631', 'Light gold accent must use bright golden yellow #f7c631');
  assert.equal(desktopRes.goldInk, '#805c00', 'Light gold text ink must use accessible dark gold #805c00');

  // 2. Mobile shell checks: UX-01, UX-02, UX-04, UX-05
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: `${baseUrl}/?ui=mobile` });
  await waitReady('.mobile-app-shell');

  const mobileRes = await evaluate(`(async () => {
    const store = window.__mynote.store;
    const s = store.getState();
    await s.ensureAllBlocksLoaded();
    const secId = s.sections[0].id;
    const inkPageId = s.createPage(secId, 'OverlayOnly');
    s.updatePageOverlayStrokes(inkPageId, [{ tool: 'pen', color: '#0078d4', width: 4, points: [[15, 20], [90, 95]] }]);
    s.selectPage(inkPageId);
    s.requestMobileOpenPage(inkPageId);
    await new Promise(r => setTimeout(r, 140));

    const overlayVisible = !!document.querySelector('.mobile-overlay-ink-card svg');
    document.querySelector('[aria-label="进入编辑模式"]')?.click();
    await new Promise(r => setTimeout(r, 60));
    const titleInput = document.querySelector('.mobile-page-title-input');
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    titleInput.focus();
    nativeSetter.call(titleInput, 'Alpha Beta ');
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 30));
    const draftPreservedSpace = titleInput.value === 'Alpha Beta ';
    titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 60));
    const committedTitle = store.getState().pages.find(p => p.id === inkPageId)?.title;

    // Empty title while editing stays empty until blur, then normalizes cleanly.
    titleInput.focus();
    nativeSetter.call(titleInput, '');
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 30));
    const draftAllowsEmptyMidEdit = titleInput.value === '';
    titleInput.blur();
    await new Promise(r => setTimeout(r, 60));
    const normalizedBlankTitle = store.getState().pages.find(p => p.id === inkPageId)?.title;

    // Open the mobile global search overlay, pick a page, verify it closes and navigates
    const searchTargetId = store.getState().createPage(secId, 'MobileFindMeTarget');
    document.querySelector('[aria-label="返回列表"]')?.click();
    await new Promise(r => setTimeout(r, 140));
    document.querySelector('.mobile-home-stage [aria-label="全局搜索"]')?.click();
    await new Promise(r => setTimeout(r, 140));
    const searchInput = document.querySelector('.mobile-search-overlay input');
    searchInput.focus();
    nativeSetter.call(searchInput, 'MobileFindMeTarget');
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 180));
    const hitBtn = document.querySelector('.mobile-search-hit-card');
    hitBtn?.click();
    await new Promise(r => setTimeout(r, 220));
    const searchClosedAfterPick = !document.querySelector('.mobile-search-overlay') && store.getState().currentPageId === searchTargetId;
    const editorOpenedAfterPick = !!document.querySelector('.mobile-editor-header');
    document.querySelector('[aria-label="进入编辑模式"]')?.click();
    await new Promise(r => setTimeout(r, 60));

    // UX-05: Insert todo while text is selected must NOT overwrite the selected text
    const bTodo = store.getState().addTextBlock(store.getState().currentPageId, 36, 120, '<p>KeepMeSelected</p>');
    await new Promise(r => setTimeout(r, 100));
    const pEl = document.querySelector('[data-block-id="' + bTodo + '"] .block-editable p');
    const txtNode = pEl.firstChild;
    const rng = document.createRange();
    rng.setStart(txtNode, 0);
    rng.setEnd(txtNode, txtNode.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(rng);
    pEl.closest('.block-editable').focus();
    document.querySelector('[aria-label="待办"]')?.click();
    await new Promise(r => setTimeout(r, 60));
    const preservedTextAfterTodo = pEl.textContent?.includes('KeepMeSelected') && !!pEl.querySelector('.todo');

    return {
      overlayVisible,
      draftPreservedSpace,
      committedTitle,
      draftAllowsEmptyMidEdit,
      normalizedBlankTitle,
      searchClosedAfterPick,
      editorOpenedAfterPick,
      preservedTextAfterTodo,
    };
  })()`);

  assert.equal(mobileRes.overlayVisible, true, 'Mobile editor must render page.overlayStrokes preview');
  assert.equal(mobileRes.draftPreservedSpace, true, 'Trailing space while editing mobile title must not be stripped');
  assert.equal(mobileRes.committedTitle, 'Alpha Beta');
  assert.equal(mobileRes.draftAllowsEmptyMidEdit, true, 'Clearing title mid-edit must not snap immediately');
  assert.equal(mobileRes.normalizedBlankTitle, '未命名页面');
  assert.equal(mobileRes.searchClosedAfterPick, true, 'Mobile search palette must close after selecting hit');
  assert.equal(mobileRes.editorOpenedAfterPick, true, 'Mobile search hit must open editor view');
  assert.equal(mobileRes.preservedTextAfterTodo, true, 'Inserting todo with text selected must preserve text');

  console.log('AUDIT REGRESSION INTEGRATION: ALL PASSED');
} finally {
  try { ws?.close(); } catch {}
  try { chrome?.kill(); } catch {}
  try { vite?.kill(); } catch {}
  await delay(150);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
