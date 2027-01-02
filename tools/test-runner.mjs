import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';

const run = promisify(execFile);
const mode = process.argv[2] ?? 'all';
const browserTests = [
  'tests/cross-tab.test.mjs',
  'tests/history-outbox.test.mjs',
  'tests/page-revisions.integration.mjs',
  'tests/table-grid.integration.mjs',
  'tests/table-sort-navigation.integration.mjs',
  'tests/trash.test.mjs',
  'tests/todos.integration.mjs',
  'tests/page-templates.integration.mjs',
  'tests/search-filters.integration.mjs',
  'tests/audit-regression.integration.mjs',
  'tests/deep-audit-regression.integration.mjs',
  'tests/web-clipper.integration.mjs',
  'tests/web-clipper-background.integration.mjs',
  'tests/web-clipper-popup.integration.mjs',
  'tools/test-legacy-table-export-regression.mjs',
];
const unitTests = [
  'src/appUpdater.test.ts',
  'src/auditRegression.test.ts',
  'src/deepAuditRegression.test.ts',
  'src/attachmentVault.test.ts',
  'src/backup.test.ts',
  'src/cloudProviders.test.ts',
  'src/syncChannels.test.ts',
  'src/exportImport.test.ts',
  'src/harmonyFont.test.ts',
  'src/markdownImport.test.ts',
  'src/obsidianImport.test.ts',
  'src/onenoteImport.test.ts',
  'src/imagePreviewCache.test.ts',
  'src/inkGeometry.test.ts',
  'src/mobile/mobileInkGeometry.test.ts',
  'src/lanCrypto.test.ts',
  'src/layout.test.ts',
  'src/links.test.ts',
  'src/pageRevisions.test.ts',
  'src/pageTemplates.test.ts',
  'src/pasteSource.test.ts',
  'src/pragmaticUpgrades.test.ts',
  'src/qrCode.test.ts',
  'src/searchIndex.test.ts',
  'src/securityEncryption.test.ts',
  'src/sqliteBridge.test.ts',
  'src/store/sidebarState.test.ts',
  'src/syncEngine.test.ts',
  'src/tableClipboard.test.ts',
  'src/tableFormula.test.ts',
  'src/tableSort.test.ts',
  'src/tableStyles.test.ts',
  'src/features/ai/ai.test.ts',
  'src/features/blocks/codeHighlight.test.ts',
  'src/features/blocks/tableBlockHelpers.test.ts',
  'src/features/clipper/clipper.test.ts',
  'src/features/clipper/shareIngest.test.ts',
  'src/features/graph/graphModel.test.ts',
  'src/features/ocr/imageOcr.test.ts',
  'tests/db.test.mjs',
  'tests/auto-sync.test.mjs',
];

if (!['all', 'unit', 'browser'].includes(mode)) {
  console.error('Usage: node tools/test-runner.mjs [all|unit|browser]');
  process.exit(2);
}

function pathCandidates() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.env.CHROMIUM_PATH) candidates.push(process.env.CHROMIUM_PATH);
  const names = process.platform === 'win32'
    ? ['chrome.exe', 'chromium.exe']
    : process.platform === 'darwin'
      ? ['Google Chrome', 'Chromium']
      : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) candidates.push(join(dir, name));
  }
  if (process.platform === 'win32') {
    for (const base of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(join(base, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium');
  }
  return [...new Set(candidates)];
}

async function findBrowser() {
  for (const candidate of pathCandidates()) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Windows executable permissions are not represented by X_OK.
      try { await access(candidate); return candidate; } catch {}
    }
  }
  for (const name of process.platform === 'win32'
    ? ['chrome', 'chromium']
    : process.platform === 'darwin'
      ? ['google chrome', 'chromium']
      : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try {
      const { stdout } = await run(process.platform === 'win32' ? 'where.exe' : 'which', [name]);
      const result = stdout.trim().split(/\r?\n/, 1)[0];
      if (result) return result;
    } catch {}
  }
  throw new Error('Chrome/Chromium was not found. Install Google Chrome or Chromium, or set CHROME_PATH (CHROMIUM_PATH is also accepted).');
}

if (mode === 'unit' || mode === 'all') {
  console.log('Running Node unit tests');
  const result = spawn(process.execPath, ['--experimental-strip-types', '--test', ...unitTests], { stdio: 'inherit' });
  const code = await new Promise((resolve, reject) => {
    result.once('error', reject);
    result.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  });
  if (code !== 0) process.exit(code);
}

if (mode === 'browser' || mode === 'all') {
  const chrome = await findBrowser();
  console.log(`Using browser: ${chrome}`);
  console.log('Warming up Vite dependency cache...');
  await warmupVite();
  console.log('Each integration test creates a temporary profile under the OS temp directory and removes it afterward.');
  for (const file of browserTests) {
    console.log(`Running ${file}`);
    const isLegacyExport = file === 'tools/test-legacy-table-export-regression.mjs';
    let url;
    let vite;
    let cdpPort;
    if (isLegacyExport) {
      const vitePort = await freePort();
      cdpPort = await freePort();
      url = `http://127.0.0.1:${vitePort}/`;
      vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'], { stdio: 'ignore' });
      let ready = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        try { ready = (await fetch(url)).ok; } catch {}
        if (ready) break;
        if (vite.exitCode !== null) throw new Error(`Vite exited before serving ${url}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!ready) throw new Error(`Vite did not start at ${url}`);
    }
    try {
      const args = url ? [file, url] : [file];
      const result = spawn(process.execPath, args, {
        stdio: 'inherit',
        env: { ...process.env, CHROME_PATH: chrome, ...(cdpPort ? { CDP_PORT: String(cdpPort) } : {}) },
      });
      const code = await new Promise((resolve, reject) => {
        result.once('error', reject);
        result.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
      });
      if (code !== 0) process.exit(code);
    } finally {
      if (vite && vite.exitCode === null) {
        const exited = new Promise((resolve) => vite.once('exit', resolve));
        vite.kill();
        await exited;
      }
    }
  }
}

async function warmupVite() {
  const vitePort = await freePort();
  const baseUrl = `http://127.0.0.1:${vitePort}`;
  const vite = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
    { stdio: 'ignore' },
  );
  try {
    let ready = false;
    for (let i = 0; i < 300; i++) {
      try {
        if ((await fetch(`${baseUrl}/`)).ok) { ready = true; break; }
      } catch {}
      if (vite.exitCode !== null) throw new Error('Vite warmup server exited early');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error('Vite warmup server did not start');
    // Fetch app entry so Vite finishes pre-bundling node_modules/.vite/deps before tests begin.
    const res = await fetch(`${baseUrl}/src/main.tsx`);
    if (!res.ok) throw new Error(`Vite warmup failed to transform /src/main.tsx (${res.status})`);
    await res.text();
  } finally {
    if (vite.exitCode === null) {
      const exited = new Promise((resolve) => vite.once('exit', resolve));
      vite.kill();
      await exited;
    }
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}
