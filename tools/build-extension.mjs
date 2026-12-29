import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const isStoreBuild = process.argv.includes('--store');
const root = process.cwd();
const extDir = resolve(root, 'browser-extension');
const distDir = resolve(extDir, isStoreBuild ? 'dist-store' : 'dist');
const iconsOutDir = resolve(distDir, 'icons');

await rm(distDir, { recursive: true, force: true });
await mkdir(iconsOutDir, { recursive: true });

const entries = [
  { name: 'background', entry: resolve(extDir, 'src/background.ts'), format: 'es' },
  { name: 'content', entry: resolve(extDir, 'src/content.ts'), format: 'iife', globalName: 'XingYueClipperContent' },
  { name: 'popup', entry: resolve(extDir, 'src/popup.ts'), format: 'es' },
];

for (const item of entries) {
  await build({
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: distDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: 'esbuild',
      lib: {
        entry: item.entry,
        formats: [item.format],
        name: item.globalName ?? item.name,
        fileName: () => `${item.name}.js`,
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });
}

if (isStoreBuild) {
  const manifestRaw = await readFile(join(extDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  delete manifest.key;
  await writeFile(join(distDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
} else {
  await copyFile(join(extDir, 'manifest.json'), join(distDir, 'manifest.json'));
}
await copyFile(join(extDir, 'popup.html'), join(distDir, 'popup.html'));
await copyFile(join(extDir, 'popup.css'), join(distDir, 'popup.css'));
await copyFile(resolve(root, 'src-tauri/icons/32x32.png'), join(iconsOutDir, '32x32.png'));
await copyFile(resolve(root, 'src-tauri/icons/128x128.png'), join(iconsOutDir, '128x128.png'));

console.log(`Built XingYue Web Clipper extension (${isStoreBuild ? 'store' : 'dev'}) -> ${distDir}`);
