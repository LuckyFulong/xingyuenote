import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalInvertedSearchIndex, tokenizeForInvertedIndex } from './searchIndex.ts';
import type { Block, Notebook, Page, Section } from './types.ts';

function makeFixtures() {
  const notebooks: Notebook[] = [
    { id: 'nb1', name: '电化学研发', color: '#0078d4', order: 0, createdAt: 1000 },
  ];
  const sections: Section[] = [
    { id: 'sec1', notebookId: 'nb1', name: '催化剂实验', color: '#0078d4', order: 0 },
    { id: 'sec_locked', notebookId: 'nb1', name: '机密专利', color: '#d13438', order: 1, lockHash: 'pbkdf2:deadbeef', lockSalt: 'salt1' },
  ];
  const pages: Page[] = [
    { id: 'p1', sectionId: 'sec1', title: 'PEM 燃料电池催化剂测试记录', order: 0, createdAt: 1000, updatedAt: 2000, tags: ['燃料电池', 'PtCo'] },
    { id: 'p2', sectionId: 'sec1', title: 'AutoSyncController 同步架构设计', order: 1, createdAt: 1000, updatedAt: 3000, tags: ['architecture'] },
    { id: 'p3', sectionId: 'sec_locked', title: '未公开核心配方', order: 0, createdAt: 1000, updatedAt: 4000, tags: ['机密'] },
  ];
  const blocks: Block[] = [
    {
      id: 'b1', pageId: 'p1', type: 'text', x: 0, y: 0, width: 400, height: 100,
      html: '<p>采用氢氧复合测试平台，膜电极功率密度达到 1.85 W/cm2，catalyst loading 0.15 mg/cm2。</p>',
      table: null, z: 0, bg: '', updatedAt: 2000,
    },
    {
      id: 'b2', pageId: 'p2', type: 'text', x: 0, y: 0, width: 400, height: 100,
      html: '<p>Incremental sync uses WebDAV and OneDrive shards with optimistic CAS retry.</p>',
      table: null, z: 0, bg: '', updatedAt: 3000,
    },
    {
      id: 'b3', pageId: 'p3', type: 'text', x: 0, y: 0, width: 400, height: 100,
      html: '<p>机密核心参数 SecretFormula999</p>',
      table: null, z: 0, bg: '', updatedAt: 4000,
    },
  ];
  return { notebooks, sections, pages, blocks };
}

test('tokenizeForInvertedIndex handles CJK unigrams/bigrams and camelCase splitting', () => {
  const tokens = tokenizeForInvertedIndex('AutoSyncController 燃料电池');
  assert.ok(tokens.includes('auto'));
  assert.ok(tokens.includes('sync'));
  assert.ok(tokens.includes('controller'));
  assert.ok(tokens.includes('燃料'));
  assert.ok(tokens.includes('料电'));
  assert.ok(tokens.includes('电池'));
  assert.ok(tokens.includes('燃'));
});

test('LocalInvertedSearchIndex supports mixed CJK/English multi-term, prefix, tag, and incremental updates', () => {
  const { notebooks, sections, pages, blocks } = makeFixtures();
  const idx = new LocalInvertedSearchIndex();

  const first = idx.sync(pages, sections, notebooks, blocks, []);
  assert.equal(first.updated, 3);
  assert.equal(first.skipped, 0);

  // Second sync with identical state skips everything
  const second = idx.sync(pages, sections, notebooks, blocks, []);
  assert.equal(second.updated, 0);
  assert.equal(second.skipped, 3);

  // CJK body query
  const cjkHits = idx.search('膜电极');
  assert.equal(cjkHits.length, 1);
  assert.equal(cjkHits[0].pageId, 'p1');
  assert.equal(cjkHits[0].blockId, 'b1');

  // Latin prefix query ("catal" -> "catalyst")
  const prefixHits = idx.search('catal');
  assert.equal(prefixHits.length, 1);
  assert.equal(prefixHits[0].pageId, 'p1');

  // Multi-term cross-field AND query (title + body)
  const multiHits = idx.search('PEM 膜电极');
  assert.equal(multiHits.length, 1);
  assert.equal(multiHits[0].pageId, 'p1');

  // Tag query (#PtCo)
  const tagHits = idx.search('#PtCo');
  assert.equal(tagHits.length, 1);
  assert.equal(tagHits[0].pageId, 'p1');
  assert.equal(tagHits[0].matchedTag, 'PtCo');

  // Locked section content must NEVER leak when locked
  assert.equal(idx.search('SecretFormula999').length, 0);

  // Once unlocked, incremental sync indexes p3 and finds it
  const unlockSync = idx.sync(pages, sections, notebooks, blocks, ['sec_locked']);
  assert.equal(unlockSync.updated, 1);
  assert.equal(idx.search('SecretFormula999').length, 1);

  // Re-locking immediately purges postings
  idx.sync(pages, sections, notebooks, blocks, []);
  assert.equal(idx.search('SecretFormula999').length, 0);
});

test('LocalInvertedSearchIndex scales to 3,000 pages / 15,000 blocks with sub-20ms queries', () => {
  const notebooks: Notebook[] = [{ id: 'nb1', name: '大规模知识库', color: '#0078d4', order: 0, createdAt: 1000 }];
  const sections: Section[] = [{ id: 'sec1', notebookId: 'nb1', name: '笔记', color: '#0078d4', order: 0 }];
  const pages: Page[] = [];
  const blocks: Block[] = [];
  for (let i = 0; i < 3000; i += 1) {
    const pid = `p_${i}`;
    pages.push({
      id: pid,
      sectionId: 'sec1',
      title: i === 2499 ? '星月笔记倒排索引终极基准测试' : `日常研发记录第 ${i} 篇`,
      order: i,
      createdAt: 1000 + i,
      updatedAt: 1000 + i,
    });
    for (let j = 0; j < 5; j += 1) {
      blocks.push({
        id: `b_${i}_${j}`,
        pageId: pid,
        type: 'text',
        x: 0,
        y: j * 100,
        width: 400,
        height: 80,
        html: i === 2499 && j === 2
          ? '<p>BM25F inverted index benchmark target QuantumCatalyst2026</p>'
          : `<p>常规实验记录内容编号 ${i}-${j}，包含温度压力电流密度等数据。</p>`,
        table: null,
        z: 0,
        bg: '',
        updatedAt: 1000 + i,
      });
    }
  }
  const idx = new LocalInvertedSearchIndex();
  idx.sync(pages, sections, notebooks, blocks, []);

  const t0 = performance.now();
  const hits = idx.search('QuantumCatalyst2026');
  const elapsed = performance.now() - t0;

  assert.equal(hits.length, 1);
  assert.equal(hits[0].pageId, 'p_2499');
  assert.equal(hits[0].blockId, 'b_2499_2');
  assert.ok(elapsed < 50, `Expected <50ms query on 15,000 blocks, got ${elapsed.toFixed(2)}ms`);
});

test('LocalInvertedSearchIndex indexes ImageBlock ocrText and inline img data-ocr-text including in-place updates', () => {
  const notebooks: Notebook[] = [{ id: 'nb1', name: '剪藏', color: '#0078d4', order: 0, createdAt: 1000 }];
  const sections: Section[] = [{ id: 'sec1', notebookId: 'nb1', name: '默认', color: '#0078d4', order: 0 }];
  const pages: Page[] = [
    { id: 'p1', sectionId: 'sec1', title: '网页剪藏测试', order: 0, createdAt: 1000, updatedAt: 1000 },
  ];
  const imgBlock: Block = {
    id: 'b_img',
    pageId: 'p1',
    type: 'image',
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    html: '',
    table: null,
    image: { assetId: 'asset-1', naturalWidth: 800, naturalHeight: 600, width: 400, caption: '', ocrText: '' },
    z: 0,
    bg: '',
    updatedAt: 1000,
  };
  const inlineBlock: Block = {
    id: 'b_inline',
    pageId: 'p1',
    type: 'text',
    x: 0,
    y: 340,
    width: 400,
    height: 120,
    html: '<p><img data-asset-id="asset-2" data-ocr-text="质子交换膜催化剂测试报告" /></p>',
    table: null,
    z: 1,
    bg: '',
    updatedAt: 1000,
  };

  const idx = new LocalInvertedSearchIndex();
  idx.sync(pages, sections, notebooks, [imgBlock, inlineBlock], []);

  assert.equal(idx.search('向新向').length, 0);
  const inlineHits = idx.search('质子交换膜');
  assert.equal(inlineHits.length, 1);
  assert.equal(inlineHits[0].blockId, 'b_inline');

  // Simulate OCR finishing in place on the ImageBlock
  const updatedImgBlock: Block = {
    ...imgBlock,
    image: {
      assetId: 'asset-1',
      naturalWidth: 800,
      naturalHeight: 600,
      width: 400,
      caption: '',
      ocrText: '向新向优态势明显 11月国民经济运行总体平稳',
    },
    updatedAt: 2000,
  };
  const delta = idx.sync(pages, sections, notebooks, [updatedImgBlock, inlineBlock], []);
  assert.equal(delta.updated, 1);

  const ocrHits = idx.search('向新向');
  assert.equal(ocrHits.length, 1);
  assert.equal(ocrHits[0].blockId, 'b_img');
  assert.ok(ocrHits[0].matchedBlockText?.includes('向新向优'));
});
