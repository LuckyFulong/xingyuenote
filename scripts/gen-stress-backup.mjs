#!/usr/bin/env node
/**
 * Generate a realistic stress-test backup JSON for 星月笔记 (xingyuenote).
 * Compatible with both PC (Tauri) and Android (Capacitor) via Settings -> 导入备份.
 *
 * Usage:
 *   node scripts/gen-stress-backup.mjs
 *   node scripts/gen-stress-backup.mjs --pages 500 --images 200 --out stress-test-500p-200img.json
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  if (idx !== -1 && args[idx + 1] !== undefined) return args[idx + 1];
  return fallback;
}

const TOTAL_PAGES = Number(getArg('pages', '500'));
const TOTAL_IMAGES = Number(getArg('images', '200'));
const IMG_W = Number(getArg('img-width', '800'));
const IMG_H = Number(getArg('img-height', '500'));
const OUT_FILE = path.resolve(
  process.cwd(),
  getArg('out', `stress-test-${TOTAL_PAGES}p-${TOTAL_IMAGES}img.json`),
);

// --- Fast deterministic PRNG (Mulberry32) ---
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Minimal valid PNG encoder (RGB, realistic noisy gradient so size ~150-260 KB) ---
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function generateRealisticPng(seed, width, height) {
  const rand = mulberry32(seed * 2654435761 + 17);
  const baseR = Math.floor(rand() * 180) + 40;
  const baseG = Math.floor(rand() * 180) + 40;
  const baseB = Math.floor(rand() * 180) + 40;

  // Raw scanlines: 1 filter byte (0 = None) + width * 3 RGB bytes
  const stride = 1 + width * 3;
  const raw = Buffer.allocUnsafe(stride * height);

  // Smooth gradient + 8px horizontal textured bands so each PNG compresses to ~160-240 KB
  // (realistic screenshot/photo size), keeping a 200-image backup JSON ~50-65 MB for PC & Android.
  let noiseState = (seed * 1103515245 + 12345) >>> 0;
  let blockNoise = 0;
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    const yf = y / height;
    const band = Math.floor(Math.sin(yf * Math.PI * (3 + (seed % 5))) * 35);
    for (let x = 0; x < width; x += 1) {
      if ((x & 7) === 0) {
        noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
        blockNoise = ((noiseState >>> 24) & 0x1f) - 16;
      }
      const xf = x / width;
      const p = rowOff + 1 + x * 3;
      raw[p] = Math.max(0, Math.min(255, (baseR + Math.floor(xf * 70) + band + blockNoise) | 0));
      raw[p + 1] = Math.max(0, Math.min(255, (baseG + Math.floor(yf * 70) - band + blockNoise) | 0));
      raw[p + 2] = Math.max(0, Math.min(255, (baseB + Math.floor((1 - xf) * 60) + (blockNoise >> 1)) | 0));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 3 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Sample Chinese paragraphs & keywords for realistic full-text search ---
const TOPICS = [
  '实验记录与极化曲线分析',
  '项目周报与里程碑复盘',
  '催化剂表征与性能对比',
  '架构设计与性能优化笔记',
  '会议纪要与行动项清单',
  '文献精读与核心数据摘录',
  '测试方案与异常排查记录',
  '产品需求评审与交互草图',
  '季度规划与预算明细',
  '学习笔记与知识卡片整理',
];

const TAG_POOL = ['压测', '实验', '重要', '待办', '复盘', '归档', '图表', '会议'];

const PARAGRAPHS = [
  '本节记录了多组对照条件下的测试结果，在持续加载与频繁切换页面时重点观察内存占用、首屏渲染延迟以及滚动流畅度。',
  '核心结论：单页包含高分辨率图片时，延迟解码和按页加载策略能显著降低冷启动开销，避免把未打开页面的图像数据常驻内存。',
  '待办事项：1. 核对本周实验批次参数；2. 整理高清截图并补充标注说明；3. 同步更新项目进度表并确认下周评审时间。',
  '补充说明：当本地 SQLite 与附件目录分离存储后，删除图片或清空历史快照会同步清理磁盘上的孤立文件，防止数据库持续膨胀。',
  '全文搜索测试关键词：星月笔记、性能压测、电化学测试、催化剂活性、内存监控、高并发切页、同步一致性。',
];

console.log(`正在生成压测备份：${TOTAL_PAGES} 页 + ${TOTAL_IMAGES} 张真实 PNG (${IMG_W}x${IMG_H})...`);
const t0 = Date.now();
const now = Date.now();

// 1. Build notebooks & sections
const notebookDefs = [
  { id: 'nb_stress_1', name: '压测·研发与实验', color: '#2c7be5', sections: ['核心压测页', '实验批次 A', '实验批次 B', '图表归档'] },
  { id: 'nb_stress_2', name: '压测·工作与会议', color: '#107c10', sections: ['周报与复盘', '项目评审', '待办跟踪'] },
  { id: 'nb_stress_3', name: '压测·资料与沉淀', color: '#8764b8', sections: ['文献摘录', '技术笔记', '历史归档'] },
];

const notebooks = [];
const sections = [];
let secGlobalIdx = 0;
notebookDefs.forEach((nb, nbIdx) => {
  notebooks.push({
    id: nb.id,
    name: nb.name,
    color: nb.color,
    order: nbIdx,
    createdAt: now - 86400_000 * 30,
  });
  nb.sections.forEach((secName, sIdx) => {
    sections.push({
      id: `sec_stress_${secGlobalIdx + 1}`,
      notebookId: nb.id,
      name: secName,
      color: nb.color,
      order: sIdx,
    });
    secGlobalIdx += 1;
  });
});

// 2. Generate unique PNG assets
const assets = {};
const assetIds = [];
let totalRawImageBytes = 0;
for (let i = 0; i < TOTAL_IMAGES; i += 1) {
  const assetId = `asset_stress_${String(i + 1).padStart(4, '0')}`;
  const pngBuf = generateRealisticPng(i + 1, IMG_W, IMG_H);
  totalRawImageBytes += pngBuf.length;
  assets[assetId] = `data:image/png;base64,${pngBuf.toString('base64')}`;
  assetIds.push(assetId);
  if ((i + 1) % 50 === 0 || i + 1 === TOTAL_IMAGES) {
    process.stdout.write(`\r  已生成图片 ${i + 1}/${TOTAL_IMAGES} (${(totalRawImageBytes / 1024 / 1024).toFixed(1)} MB)`);
  }
}
process.stdout.write('\n');

// 3. Generate pages & blocks
const pages = [];
const blocks = [];
const rand = mulberry32(20261222);
let blockSeq = 0;

function nextBlockId() {
  blockSeq += 1;
  return `blk_stress_${String(blockSeq).padStart(6, '0')}`;
}

const secPageCounters = new Array(sections.length).fill(0);

for (let p = 0; p < TOTAL_PAGES; p += 1) {
  const secIdx = p === 0 ? 0 : (p % sections.length);
  const section = sections[secIdx];
  const order = secPageCounters[secIdx]++;
  const pageId = `pg_stress_${String(p + 1).padStart(4, '0')}`;
  const ts = now - (TOTAL_PAGES - p) * 3600_000;

  if (p === 0) {
    // Page 1: Heavy single-page stress test (40 distinct images + text + table)
    const heavyImgCount = Math.min(40, TOTAL_IMAGES);
    pages.push({
      id: pageId,
      sectionId: section.id,
      title: `【单页极限压测】${heavyImgCount} 张大图 + 长文 + 表格`,
      order,
      pinned: true,
      pinnedAt: now,
      tags: ['压测', '重度单页', '图表'],
      createdAt: ts,
      updatedAt: now,
    });

    blocks.push({
      id: nextBlockId(),
      pageId,
      type: 'text',
      x: 40,
      y: 24,
      width: 680,
      z: 1,
      bg: 'accent',
      html: `<h2>单页重度压测说明</h2><p>本页包含 <b>${heavyImgCount} 张独立高清 PNG 图片</b>、长文本与数据表格，专门用于测试单页滚动、画布缩放、拖拽与打字是否流畅。</p><p>${PARAGRAPHS[4]}</p>`,
      updatedAt: now,
    });

    blocks.push({
      id: nextBlockId(),
      pageId,
      type: 'table',
      x: 40,
      y: 170,
      width: 680,
      z: 2,
      bg: null,
      html: '',
      table: {
        header: true,
        colWidths: [140, 180, 180, 180],
        rows: [
          ['压测指标', '冷启动目标', '切页目标', '备注'],
          ['首屏可交互', '&lt; 1.5s', '&lt; 150ms', '按页懒加载'],
          ['连续切 30 图页', '内存平稳', '无持续上涨', '检查 Blob 释放'],
          ['单页 40 图滚动', '60 FPS', '打字不掉帧', '测试画布合成'],
        ],
      },
      updatedAt: now,
    });

    for (let k = 0; k < heavyImgCount; k += 1) {
      const col = k % 2;
      const row = Math.floor(k / 2);
      blocks.push({
        id: nextBlockId(),
        pageId,
        type: 'image',
        x: 40 + col * 390,
        y: 380 + row * 280,
        width: 360,
        z: 3 + k,
        bg: null,
        html: '',
        image: {
          assetId: assetIds[k],
          naturalWidth: IMG_W,
          naturalHeight: IMG_H,
          width: 360,
          caption: `单页压测大图 #${k + 1}`,
        },
        updatedAt: now,
      });
    }
    continue;
  }

  // Regular pages (2..TOTAL_PAGES)
  const topic = TOPICS[p % TOPICS.length];
  const tag1 = TAG_POOL[p % TAG_POOL.length];
  const tag2 = TAG_POOL[(p + 3) % TAG_POOL.length];
  pages.push({
    id: pageId,
    sectionId: section.id,
    title: `#${String(p + 1).padStart(3, '0')} ${topic}`,
    order,
    tags: [tag1, tag2],
    createdAt: ts,
    updatedAt: ts + 600_000,
  });

  // 3 to 5 text blocks per page
  const textCount = 3 + Math.floor(rand() * 3);
  let yCursor = 24;
  for (let t = 0; t < textCount; t += 1) {
    const p1 = PARAGRAPHS[(p + t) % PARAGRAPHS.length];
    const p2 = PARAGRAPHS[(p + t + 2) % PARAGRAPHS.length];
    blocks.push({
      id: nextBlockId(),
      pageId,
      type: 'text',
      x: 40,
      y: yCursor,
      width: 620,
      z: t + 1,
      bg: t === 0 && p % 5 === 0 ? 'note' : null,
      html: `<h3>第 ${p + 1} 页 · 节点 ${t + 1}</h3><p>${p1}</p><p>${p2}</p>`,
      updatedAt: ts + t * 1000,
    });
    yCursor += 165;
  }

  // Pages 2..201 each get 1 unique image (covers all 200 distinct images);
  // Every 4th page after that reuses an existing image to also test deduplication.
  let imgIndex = -1;
  if (p - 1 < TOTAL_IMAGES) {
    imgIndex = p - 1;
  } else if (p % 4 === 0 && TOTAL_IMAGES > 0) {
    imgIndex = p % TOTAL_IMAGES;
  }

  if (imgIndex >= 0) {
    blocks.push({
      id: nextBlockId(),
      pageId,
      type: 'image',
      x: 40,
      y: yCursor + 12,
      width: 440,
      z: textCount + 2,
      bg: null,
      html: '',
      image: {
        assetId: assetIds[imgIndex],
        naturalWidth: IMG_W,
        naturalHeight: IMG_H,
        width: 440,
        caption: `页面 #${p + 1} 配图 (资源 ${imgIndex + 1})`,
      },
      updatedAt: ts + 5000,
    });
  }
}

const payload = {
  app: 'mynote',
  version: 2,
  exportedAt: now,
  notebooks,
  sections,
  pages,
  blocks,
  assets,
};

console.log('正在写入 JSON 文件...');
const json = JSON.stringify(payload);
fs.writeFileSync(OUT_FILE, json, 'utf8');

const stat = fs.statSync(OUT_FILE);
const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
console.log(`完成！耗时 ${elapsed}s`);
console.log(`输出文件：${OUT_FILE}`);
console.log(`统计：${notebooks.length} 笔记本 / ${sections.length} 分区 / ${pages.length} 页面 / ${blocks.length} 内容块 / ${assetIds.length} 张独立图片`);
console.log(`图片原始大小：${(totalRawImageBytes / 1024 / 1024).toFixed(1)} MB | 备份包 JSON 大小：${(stat.size / 1024 / 1024).toFixed(1)} MB`);
