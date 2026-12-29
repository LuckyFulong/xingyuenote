import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const profile = await mkdtemp(join(tmpdir(), 'mynote-deep-audit-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const port = await freePort();
const vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
  { stdio: 'ignore' },
);

let chrome, ws;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  for (let i = 0; i < 300; i += 1) {
    try { if ((await fetch(url)).ok) break; } catch {}
    if (vite.exitCode !== null || i === 299) throw new Error('Vite did not start');
    await delay(100);
  }
  chrome = spawn(
    process.env.CHROME_PATH || 'chrome',
    ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), '--window-size=1280,820', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url],
    { stdio: 'ignore' },
  );
  let targets;
  for (let i = 0; i < 300; i += 1) {
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (targets.length) break; } catch {}
    await delay(100);
  }
  if (!targets?.length) throw new Error('Chrome did not start');
  ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));

  let id = 0;
  const pending = new Map();
  const eventListeners = new Set();
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const task = pending.get(msg.id);
      if (!task) return;
      pending.delete(msg.id);
      msg.error ? task.reject(new Error(msg.error.message)) : task.resolve(msg.result);
      return;
    }
    for (const fn of eventListeners) fn(msg);
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const seq = ++id;
    pending.set(seq, { resolve, reject });
    ws.send(JSON.stringify({ id: seq, method, params }));
  });

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.result?.description || res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result.value;
  };

  const waitFor = async (expr, msg = expr) => {
    for (let i = 0; i < 300; i += 1) {
      if (await evaluate(expr)) return;
      await delay(100);
    }
    throw new Error(`Timed out: ${msg}`);
  };

  await waitFor('!!window.__mynote?.store.getState().ready', 'app ready');

  /* 1. DEEP-02 + DEEP-10 + DEEP-11: Template inline image + table content -> cleanup survives -> full disaster backup roundtrip */
  const tplBackupRes = await evaluate(`(async () => {
    const { store, db } = window.__mynote;
    const assetsMod = await import('/src/assets.ts');
    const tplMod = await import('/src/pageTemplates.ts');
    const backupMod = await import('/src/backup.ts');

    // Create a valid 1x1 PNG blob via canvas
    const c = document.createElement('canvas');
    c.width = 4; c.height = 4;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0078d4';
    ctx.fillRect(0, 0, 4, 4);
    const pngBlob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const imgAsset = await assetsMod.createAsset(pngBlob, 'tpl-pic.png');

    const s = store.getState();
    const pgId = s.createPage(undefined, 'RichTplSource');
    s.addTextBlock(pgId, 40, 40, '<p>RichText</p><img data-asset-id="' + imgAsset.id + '" alt="pic">');
    const tblId = s.addTableBlock(pgId, 40, 180, 2, 2);
    s.updateBlock(tblId, {
      table: {
        rows: [['ColA', 'ColB'], ['Cell1', 'Cell2']],
        colWidths: [140, 140],
        header: true,
      },
    });
    const curState = store.getState();
    const pg = curState.pages.find((p) => p.id === pgId);
    const savedTpl = await tplMod.saveCustomTemplateAsync(tplMod.extractTemplateFromPage(pg, curState.blocks));

    // Delete source page, wait for async deleteStructure to complete, empty trash, then run cleanupOrphanAssets()
    s.deletePage(pgId);
    while (store.getState().replacing) await new Promise((r) => setTimeout(r, 20));
    await db.flush();
    await store.getState().emptyTrash();
    await db.flush();
    await db.cleanupOrphanAssets();
    const assetStillInDb = !!(await db.getAsset(imgAsset.id));

    // Create an archive via resetToSeed so archives store is populated
    await s.resetToSeed();
    await db.flush();
    const archivesBefore = await db.loadArchives();

    // Export full disaster backup (including templates + archives)
    const fullJson = await store.getState().exportFullJSON();
    const prepared = await backupMod.prepareBackup(fullJson, []);
    const hasTplInPrepared = (prepared.customTemplates?.length ?? 0) >= 1;
    const hasArchivesInPrepared = (prepared.archives?.length ?? 0) >= 1;

    // Import into clean state (with empty localStorage templates)
    tplMod.replaceCustomTemplates([]);
    await store.getState().importJSON(fullJson, prepared);
    const restoredTpls = tplMod.loadCustomTemplates();
    const foundTpl = restoredTpls.find((t) => t.label === 'RichTplSource');
    const remappedAssetId = foundTpl?.blocks?.[0]?.html.match(/data-asset-id="([^"]+)"/)?.[1];
    const remappedAssetExists = remappedAssetId ? !!(await db.getAsset(remappedAssetId)) : false;

    // Create new page from restored template and verify rich table + image survive!
    const createdPgId = tplMod.createPageFromTemplate(foundTpl, store.getState());
    const createdBlocks = store.getState().blocks.filter((b) => b.pageId === createdPgId);
    const hasTableCell = createdBlocks.some((b) => (b.type === 'table' && b.table?.rows?.[1]?.[0] === 'Cell1') || (b.type === 'text' && b.html.includes('Cell1')));
    const hasImgHtml = createdBlocks.some((b) => b.type === 'text' && b.html.includes('data-asset-id='));
    const archivesAfter = await db.loadArchives();

    return {
      assetStillInDb,
      archivesBeforeCount: archivesBefore.length,
      hasTplInPrepared,
      hasArchivesInPrepared,
      remappedAssetExists,
      hasTableCell,
      hasImgHtml,
      archivesAfterCount: archivesAfter.length,
    };
  })()`);
  assert.equal(tplBackupRes.assetStillInDb, true, 'Template asset must survive cleanupOrphanAssets');
  assert.ok(tplBackupRes.archivesBeforeCount >= 1);
  assert.equal(tplBackupRes.hasTplInPrepared, true);
  assert.equal(tplBackupRes.hasArchivesInPrepared, true);
  assert.equal(tplBackupRes.remappedAssetExists, true, 'Imported template asset must be remapped and present in DB');
  assert.equal(tplBackupRes.hasTableCell, true, 'Rich template must preserve table cell content');
  assert.equal(tplBackupRes.hasImgHtml, true, 'Rich template must preserve inline image');
  assert.ok(tplBackupRes.archivesAfterCount >= 2, 'Full disaster backup must restore prior archives too');

  /* 2. DEEP-03 & DEEP-06: Spoofed HTML-in-PDF blocked from iframe execution; valid PDF opens safely */
  const pdfSecurityRes = await evaluate(`(async () => {
    const { store, db } = window.__mynote;
    const s = store.getState();
    const pgId = s.createPage(undefined, 'PdfSecurityTest');
    s.selectPage(pgId);

    const waitDom = async (fn) => {
      for (let i = 0; i < 40; i += 1) {
        const res = fn();
        if (res) return res;
        await new Promise((r) => setTimeout(r, 30));
      }
      return null;
    };

    const fakePdf = new File([new Blob(['<script>window.__xssExecuted=true;document.title="PWNED";</script>'], { type: 'text/html' })], 'evil.pdf', { type: 'application/pdf' });
    await s.addAttachmentBlock(pgId, 40, 40, fakePdf, 'evil.pdf', 'application/pdf');
    const evilCard = await waitDom(() => document.querySelector('.attachment-card'));
    evilCard?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 200));
    const spoofedIframe = document.querySelector('.attachment-pdf-frame');
    const xssRan = Boolean(window.__xssExecuted) || document.title === 'PWNED';

    // Now test a valid %PDF-1.4 attachment opens in preview iframe
    const pg2 = s.createPage(undefined, 'ValidPdfTest');
    s.selectPage(pg2);
    const validPdf = new File([new Blob(['%PDF-1.4\\n1 0 obj\\n<<>>\\nendobj\\ntrailer\\n<<>>\\n%%EOF'], { type: 'application/pdf' })], 'valid.pdf', { type: 'application/pdf' });
    await s.addAttachmentBlock(pg2, 40, 40, validPdf, 'valid.pdf', 'application/pdf');
    const validCard = await waitDom(() => Array.from(document.querySelectorAll('.attachment-card')).find((el) => el.textContent?.includes('valid.pdf')));
    validCard?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const validIframe = await waitDom(() => document.querySelector('.attachment-pdf-frame'));
    document.querySelector('[aria-label="关闭预览"]')?.click();
    return { spoofedIframe: !!spoofedIframe, xssRan, validIframe: !!validIframe };
  })()`);
  assert.deepEqual(pdfSecurityRes, { spoofedIframe: false, xssRan: false, validIframe: true });

  /* 3. DEEP-15: Cross-page internal link label reverts on renamePage undo and updates on redo */
  const linkUndoRes = await evaluate(`(() => {
    const s = window.__mynote.store.getState();
    const targetId = s.createPage(undefined, 'TargetOrig');
    const sourceId = s.createPage(undefined, 'SourcePage');
    s.selectPage(sourceId);
    s.addLinkBlock(sourceId, 40, 40, targetId, 'TargetOrig');

    s.selectPage(targetId);
    s.renamePage(targetId, 'TargetRenamed');
    const afterRename = window.__mynote.store.getState().blocks.find((b) => b.pageId === sourceId)?.html ?? '';

    s.undo();
    const afterUndoTitle = window.__mynote.store.getState().pages.find((p) => p.id === targetId)?.title;
    const afterUndoLink = window.__mynote.store.getState().blocks.find((b) => b.pageId === sourceId)?.html ?? '';

    s.redo();
    const afterRedoLink = window.__mynote.store.getState().blocks.find((b) => b.pageId === sourceId)?.html ?? '';
    return {
      hasRenamed: afterRename.includes('TargetRenamed'),
      afterUndoTitle,
      revertedLink: afterUndoLink.includes('TargetOrig') && !afterUndoLink.includes('TargetRenamed'),
      redoneLink: afterRedoLink.includes('TargetRenamed'),
    };
  })()`);
  assert.deepEqual(linkUndoRes, {
    hasRenamed: true,
    afterUndoTitle: 'TargetOrig',
    revertedLink: true,
    redoneLink: true,
  });

  /* 4. DEEP-16: TableBlock Ctrl+Tab exits table & inserts paragraph below */
  const tableExitRes = await evaluate(`(async () => {
    const s = window.__mynote.store.getState();
    const pgId = s.createPage(undefined, 'TableExitTest');
    s.selectPage(pgId);
    const tblId = s.addTableBlock(pgId, 40, 40, 2, 2);
    await new Promise((r) => setTimeout(r, 100));
    const cell = document.querySelector('[data-block-id="' + tblId + '"] .cell-editable');
    cell?.focus();
    const exitBtn = document.querySelector('[data-block-id="' + tblId + '"] [aria-label="离开表格"]');
    cell?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 80));
    const textBlocks = window.__mynote.store.getState().blocks.filter((b) => b.pageId === pgId && b.type === 'text');
    return { hasExitBtn: !!exitBtn, createdParagraphBelow: textBlocks.length >= 1 };
  })()`);
  assert.deepEqual(tableExitRes, { hasExitBtn: true, createdParagraphBelow: true });

  /* 5. DEEP-23: flush() commits pending pageTouchTimer immediately (< 1s) */
  const touchFlushRes = await evaluate(`(async () => {
    const { store, db } = window.__mynote;
    const s = store.getState();
    const pgId = s.createPage(undefined, 'TouchFlushTest');
    const beforeUpdatedAt = store.getState().pages.find((p) => p.id === pgId).updatedAt;
    const blkId = s.addTextBlock(pgId, 40, 40, '<p>Start</p>');
    await db.flush();
    await new Promise((r) => setTimeout(r, 25));
    s.updateBlock(blkId, { html: '<p>Edited</p>' });
    await db.flush(); // Must immediately flush pending 1s pageTouchTimer!
    const snap = await db.loadAll();
    const persistedUpdatedAt = snap.pages.find((p) => p.id === pgId)?.updatedAt ?? 0;
    return { persistedUpdatedAt, beforeUpdatedAt, advanced: persistedUpdatedAt > beforeUpdatedAt };
  })()`);
  assert.equal(touchFlushRes.advanced, true, 'flush() must immediately commit pending pageTouchTimer updatedAt');

  /* 6. DEEP-05: Intercept SettingsDialog dynamic module -> ErrorBoundary shows retry UI -> restore & recover */
  await send('Fetch.enable', { patterns: [{ urlPattern: '*SettingsDialog*', requestStage: 'Request' }] });
  let blockSettings = true;
  const onFetchPaused = (msg) => {
    if (msg.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = msg.params;
    if (blockSettings && request.url.includes('SettingsDialog')) {
      void send('Fetch.failRequest', { requestId, errorReason: 'Failed' });
    } else {
      void send('Fetch.continueRequest', { requestId });
    }
  };
  eventListeners.add(onFetchPaused);
  // Open a fresh page without preloaded Settings cache by navigating with cache disabled
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Page.enable');
  const reloaded = new Promise((resolve) => {
    const h = (msg) => {
      if (msg.method === 'Page.loadEventFired') {
        eventListeners.delete(h);
        resolve();
      }
    };
    eventListeners.add(h);
  });
  await send('Page.reload', { ignoreCache: true });
  await reloaded;
  await waitFor('!!window.__mynote?.store.getState().ready', 'reload ready');
  await evaluate('window.__mynote.store.getState().toggleSettings(true)');
  await waitFor('!!document.querySelector("[role=dialog][aria-label=设置加载失败]")', 'Settings ErrorBoundary fallback');
  blockSettings = false;
  await evaluate(`Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent.includes('重试加载'))?.click()`);
  await waitFor('!!document.querySelector(".settings-page-title")', 'Settings recovered after retry');
  await evaluate('window.__mynote.store.getState().toggleSettings(false)');
  await send('Fetch.disable');
  eventListeners.delete(onFetchPaused);

  /* 7. DEEP-08: Mobile search modal traps focus, sets main layer inert, and blocks background clicks */
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const mobileReloaded = new Promise((resolve) => {
    const h = (msg) => {
      if (msg.method === 'Page.loadEventFired') {
        eventListeners.delete(h);
        resolve();
      }
    };
    eventListeners.add(h);
  });
  await send('Page.navigate', { url: `${url}?ui=mobile` });
  await mobileReloaded;
  await waitFor('!!window.__mynote?.store.getState().ready && !!document.querySelector(".mobile-app-shell")', 'mobile shell ready');
  await evaluate('document.querySelector(".mobile-app-shell [aria-label=全局搜索]")?.click()');
  await waitFor('!!document.querySelector(".mobile-search-overlay[role=dialog][aria-modal=true]")', 'mobile search overlay open');
  await waitFor('document.querySelector(".mobile-main-layer")?.inert === true', 'mobile search makes main layer inert');
  const mobileModalState = await evaluate(`(async () => {
    const main = document.querySelector('.mobile-main-layer');
    const dialog = document.querySelector('.mobile-search-overlay[role="dialog"]');
    const mainInert = Boolean(main?.inert);
    const mainAriaHidden = main?.getAttribute('aria-hidden');
    // Dispatch Tab from last focusable inside dialog -> must wrap back into dialog
    const focusables = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled])')];
    focusables.at(-1)?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const stayedInDialog = dialog.contains(document.activeElement);
    dialog.querySelector('[aria-label="关闭搜索"]')?.click();
    await new Promise(r => setTimeout(r, 40));
    return {
      mainInert,
      mainAriaHidden,
      stayedInDialog,
      closedAfterClose: !document.querySelector('.mobile-search-overlay') && !window.__mynote.store.getState().searchOpen,
    };
  })()`);
  assert.deepEqual(mobileModalState, {
    mainInert: true,
    mainAriaHidden: 'true',
    stayedInDialog: true,
    closedAfterClose: true,
  });

  console.log('PASS deep-audit regression: templates+assets+archives, PDF XSS, link undo, table exit, touch flush, lazy error boundary, mobile search modal');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await new Promise((r) => chrome.once('exit', r));
  }
  if (vite.exitCode === null) {
    vite.kill();
    await new Promise((r) => vite.once('exit', r));
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
