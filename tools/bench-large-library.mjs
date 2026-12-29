import { performance } from 'node:perf_hooks';
import { layoutBlocks } from '../src/layout.ts';
import { computeOutline } from '../src/outline.ts';
import { sha256HexSync } from '../src/cryptoHash.ts';

const PAGE_COUNT = 2000;
const BLOCKS_PER_PAGE = 10;
const HOT_PAGE_BLOCKS = 1000;
const ROUNDS = 5;

function percentile(values, ratio) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function measure(label, runs, task, unit = 'ms') {
  const times = [];
  let checksum = 0;
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    checksum += Number(task(i)) || 0;
    times.push(performance.now() - start);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const p50 = percentile(times, 0.5);
  const p95 = percentile(times, 0.95);
  console.log(
    `${label.padEnd(38)} p50=${p50.toFixed(2)}${unit} p95=${p95.toFixed(2)}${unit}`
    + ` min=${sorted[0].toFixed(2)}${unit} max=${sorted[sorted.length - 1].toFixed(2)}${unit}`
    + (checksum ? ' (checksum ok)' : ''),
  );
  return { label, p50, p95, checksum };
}

function makePageBlocks(pageIndex) {
  const blocks = [];
  for (let i = 0; i < BLOCKS_PER_PAGE; i += 1) {
    const heading = i === 0 ? `<h2>第 ${pageIndex + 1} 页标题</h2>` : '';
    blocks.push({
      id: `p${pageIndex}-b${i}`,
      pageId: `page-${pageIndex}`,
      type: 'text',
      x: (i % 2) * 520,
      y: Math.floor(i / 2) * 160,
      width: 480,
      height: null,
      html: `${heading}<p>第 ${pageIndex + 1} 页第 ${i + 1} 段：星月笔记大库基准测试文本，包含中文、English 与数字 ${pageIndex * 100 + i}。</p>`,
      table: null,
      image: null,
      z: i + 1,
      bg: null,
      updatedAt: 1700000000000 + pageIndex * 1000 + i,
    });
  }
  return blocks;
}

function makeHotBlocks() {
  const blocks = [];
  for (let i = 0; i < HOT_PAGE_BLOCKS; i += 1) {
    blocks.push({
      id: `hot-${i}`,
      pageId: 'hot-page',
      type: 'text',
      x: (i % 20) * 480,
      y: Math.floor(i / 20) * 140,
      width: 440,
      height: 96,
      html: i % 9 === 0 ? `<h3>小节 ${i}</h3><p>内容 ${i}</p>` : `<p>第 ${i} 个内容块：用于单页 1000 块排版与大纲基线。</p>`,
      table: null,
      image: null,
      z: i + 1,
      bg: null,
      updatedAt: 1700000000000 + i,
    });
  }
  return blocks;
}

console.log(`Large-library pure-function baseline: ${PAGE_COUNT} pages, ${PAGE_COUNT * BLOCKS_PER_PAGE} blocks, hot page ${HOT_PAGE_BLOCKS} blocks, ${ROUNDS} rounds`);
console.log(`Node ${process.version} / ${process.platform} ${process.arch}`);
console.log('');

const pages = [];
for (let pageIndex = 0; pageIndex < PAGE_COUNT; pageIndex += 1) {
  pages.push({
    id: `page-${pageIndex}`,
    sectionId: `section-${pageIndex % 20}`,
    title: `页面 ${pageIndex + 1}`,
    order: pageIndex,
    createdAt: 1700000000000 + pageIndex,
    updatedAt: 1700000000000 + pageIndex,
    blocks: makePageBlocks(pageIndex),
  });
}

const results = [];
results.push(measure('大纲编号：全部 2000 页', ROUNDS, () => {
  let total = 0;
  for (const page of pages) total += computeOutline(page.blocks).size;
  return total;
}));

const hotBlocks = makeHotBlocks();
const hotIds = hotBlocks.map((block) => block.id);
const hotSizes = Object.fromEntries(hotBlocks.map((block) => [block.id, { width: block.width, height: block.height }]));
results.push(measure('多选分布：单页 1000 块', ROUNDS, () => {
  return layoutBlocks(hotBlocks, hotIds, 'distribute-horizontal', hotSizes).length;
}));

const snapshotJson = JSON.stringify({
  notebooks: [{ id: 'nb', name: '大库基准' }],
  sections: Array.from({ length: 20 }, (_, i) => ({ id: `section-${i}`, notebookId: 'nb', name: `分节 ${i + 1}` })),
  pages: pages.map(({ blocks: _blocks, ...page }) => page),
  blocks: pages.flatMap((page) => page.blocks),
});
results.push(measure(`快照指纹：${(snapshotJson.length / 1024 / 1024).toFixed(1)} MiB JSON`, 3, () => {
  return sha256HexSync(snapshotJson).length;
}));

const needles = Array.from({ length: 20 }, (_, i) => `第 ${(i * 97) % 2000 + 1} 页第`);
results.push(measure('全文线性扫描：20 次 × 20000 块', ROUNDS, () => {
  let hits = 0;
  for (const needle of needles) {
    for (const page of pages) {
      for (const block of page.blocks) {
        if (block.html.includes(needle)) hits += 1;
      }
    }
  }
  return hits;
}));

console.log('');
console.log(JSON.stringify({
  pages: PAGE_COUNT,
  blocks: PAGE_COUNT * BLOCKS_PER_PAGE,
  hotPageBlocks: HOT_PAGE_BLOCKS,
  results: results.map(({ label, p50, p95 }) => ({ label, p50Ms: Number(p50.toFixed(2)), p95Ms: Number(p95.toFixed(2)) })),
}));
