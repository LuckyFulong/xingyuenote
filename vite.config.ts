import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkFiles(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

function mynoteBuildSecurityAndPrecachePlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'mynote-build-security-and-precache',
    configResolved(cfg) {
      outDir = cfg.build.outDir || 'dist';
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        // Only inject strict CSP on production builds so Vite dev HMR inline preamble keeps working.
        if (ctx.server) return html;
        const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob: https: http: ws: wss:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'";
        return html.replace(
          '<head>',
          `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
        );
      },
    },
    async closeBundle() {
      const distRoot = resolve(process.cwd(), outDir);
      const swPath = join(distRoot, 'sw.js');
      let swSource: string;
      try {
        swSource = await readFile(swPath, 'utf8');
      } catch {
        return;
      }
      const allFiles = await walkFiles(distRoot);
      const relAssets = allFiles
        .map((f) => relative(distRoot, f).replace(/\\/g, '/'))
        .filter((rel) => rel !== 'sw.js' && !rel.endsWith('.map'))
        .sort();
      const precacheList = ['./', ...relAssets.map((rel) => `./${rel}`)];
      const hash = createHash('sha256').update(precacheList.join('\n')).digest('hex').slice(0, 12);
      const nextSw = swSource
        .replace('__BUILD_VERSION__', `v3-${hash}`)
        .replace('JSON.parse(\'["./","./index.html","./manifest.webmanifest"]\')', JSON.stringify(precacheList));
      await writeFile(swPath, nextSw, 'utf8');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), mynoteBuildSecurityAndPrecachePlugin()],
  optimizeDeps: {
    entries: ['index.html'],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    open: false,
    watch: {
      // Windows: chokidar's native events are occasionally dropped (especially
      // for files rewritten by editors), which silently serves stale modules.
      usePolling: !process.env.CI,
      interval: 250,
      ignored: ['**/.*.tmpdir/**', '**/*.tmp', '**/dist/**', '**/.shots/**', '**/src-tauri/target/**', '**/android/**'],
    },
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('node_modules')) {
            if (normalized.includes('mathlive')) return 'vendor-mathlive';
            if (normalized.includes('/docx/')) return 'vendor-docx';
            if (normalized.includes('@fluentui/react-icons')) return 'vendor-icons';
            if (normalized.includes('react-dom') || normalized.includes('/react/') || normalized.includes('zustand')) {
              return 'vendor-react';
            }
            return;
          }
          if (/\/src\/(syncEngine|cloudProviders|cloudSync|cloudSyncActions|localFolderSync|oauthPkce|syncCoordinator)\.ts$/.test(normalized)) {
            return 'app-sync';
          }
          if (/\/src\/(wordExport|export|exportBundle|exportHelpers|markdownExport|documentImport|markdownImport|zip)\.ts$/.test(normalized)) {
            return 'app-io';
          }
          if (/\/src\/features\/blocks\//.test(normalized)) {
            return 'app-blocks';
          }
        },
      },
    },
  },
});
