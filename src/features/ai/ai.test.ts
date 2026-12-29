import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, Notebook, Page, Section } from '../../types.ts';
import { searchNotesForAi, tokenizeForBm25 } from './retriever.ts';
import { buildOverviewPageBlocks, computeReflowLayout, getPageLayoutSummary } from './layout.ts';
import { findDuplicatesAndOrphans } from './organizer.ts';
import { extractAiPageContext } from './context.ts';
import { AiCommandRegistry } from './registry.ts';
import { normalizeAiConfig } from './config.ts';
import { buildChatCompletionBody, parseModelListResponse } from './provider.ts';

const samplePage: Page = {
  id: 'pg-1',
  sectionId: 'sec-1',
  title: '架构重构笔记',
  order: 1,
  createdAt: 1000,
  updatedAt: 2000,
};

const sampleBlocks: Block[] = [
  {
    id: 'blk-2',
    pageId: 'pg-1',
    type: 'text',
    x: 80,
    y: 220,
    width: 400,
    html: '<p>第二段内容：完成模块拆层</p>',
    table: null,
    image: null,
    z: 2,
    bg: null,
    updatedAt: 2000,
  },
  {
    id: 'blk-1',
    pageId: 'pg-1',
    type: 'text',
    x: 80,
    y: 80,
    width: 400,
    html: '<p>第一段内容：解耦目标</p>',
    table: null,
    image: null,
    z: 1,
    bg: null,
    updatedAt: 1000,
  },
];

test('searchNotesForAi incremental cache invalidates cleanly when page tags or blocks change', () => {
  const notebooks: Notebook[] = [{ id: 'nb-c', name: '缓存测试', color: '#0078d4', order: 1, createdAt: 1 }];
  const sections: Section[] = [{ id: 'sec-c', notebookId: 'nb-c', name: 'S', color: '#0078d4', order: 1 }];
  const pageV1: Page = { id: 'pg-cache-1', sectionId: 'sec-c', title: '初始标题', order: 1, createdAt: 1, updatedAt: 100 };
  const blockV1: Block = { id: 'blk-cache-1', pageId: 'pg-cache-1', type: 'text', x: 0, y: 0, width: 300, html: '<p>燃料电池测试</p>', table: null, z: 1, bg: null, updatedAt: 100 };

  const first = searchNotesForAi({ query: '燃料电池', scope: 'all', notebooks, sections, pages: [pageV1], blocks: [blockV1] });
  assert.equal(first.length, 1);

  const pageV2: Page = { ...pageV1, tags: ['新标签'], updatedAt: 200 };
  const second = searchNotesForAi({ query: '新标签', scope: 'all', notebooks, sections, pages: [pageV2], blocks: [blockV1] });
  assert.equal(second.length, 1);
  assert.equal(second[0].pageId, 'pg-cache-1');
});

test('findDuplicatesAndOrphans detects untitled, empty, untagged, duplicates, and skips locked pages', () => {
  const sections: Section[] = [
    { id: 'sec-1', notebookId: 'nb-1', name: '常规', color: '#0078d4', order: 1 },
    { id: 'sec-lock', notebookId: 'nb-1', name: '私密', color: '#c42b1c', order: 2, lockHash: 'h', lockSalt: 's' },
  ];
  const pages: Page[] = [
    { id: 'p-1', sectionId: 'sec-1', title: '无标题页面', order: 1, createdAt: 1, updatedAt: 1 },
    { id: 'p-2', sectionId: 'sec-1', title: '会议记录', tags: ['会议'], order: 2, createdAt: 2, updatedAt: 2 },
    { id: 'p-3', sectionId: 'sec-1', title: '会议记录', tags: ['会议'], order: 3, createdAt: 3, updatedAt: 3 },
    { id: 'p-4', sectionId: 'sec-lock', title: '会议记录', order: 1, createdAt: 4, updatedAt: 4 },
  ];
  const blocks: Block[] = [
    { id: 'b-2', pageId: 'p-2', type: 'text', x: 0, y: 0, width: 300, html: '<p>讨论本周项目发布计划与测试回归。</p>', table: null, z: 1, bg: null, updatedAt: 2 },
    { id: 'b-3', pageId: 'p-3', type: 'text', x: 0, y: 0, width: 300, html: '<p>讨论本周项目发布计划与测试回归。</p>', table: null, z: 1, bg: null, updatedAt: 3 },
    { id: 'b-4', pageId: 'p-4', type: 'text', x: 0, y: 0, width: 300, html: '<p>加密内容</p>', table: null, z: 1, bg: null, updatedAt: 4 },
  ];

  const report = findDuplicatesAndOrphans({ sections, pages, blocks });
  assert.equal(report.scannedCount, 3);
  assert.equal(report.skippedLockedCount, 1);
  assert.deepEqual(report.untitledPages.map((p) => p.id), ['p-1']);
  assert.deepEqual(report.emptyPages.map((p) => p.id), ['p-1']);
  assert.deepEqual(report.untaggedPages.map((p) => p.id), ['p-1']);
  assert.equal(report.duplicateGroups.length, 1);
  assert.deepEqual(report.duplicateGroups[0].pages.map((p) => p.id).sort(), ['p-2', 'p-3']);
});

test('layout summary detects overlaps and reflow skips positionLocked blocks', () => {
  const layoutBlocks: Block[] = [
    { id: 'lb-1', pageId: 'pg-1', type: 'text', x: 100, y: 100, width: 300, html: '<p>A</p>', table: null, z: 1, bg: null, updatedAt: 1 },
    { id: 'lb-2', pageId: 'pg-1', type: 'text', x: 150, y: 140, width: 300, html: '<p>B</p>', table: null, z: 2, bg: null, updatedAt: 2 },
    { id: 'lb-3', pageId: 'pg-1', type: 'text', x: 600, y: 100, width: 200, positionLocked: true, html: '<p>Locked</p>', table: null, z: 3, bg: null, updatedAt: 3 },
  ];
  const measured = { 'lb-1': 100, 'lb-2': 80, 'lb-3': 90 };
  const summary = getPageLayoutSummary(layoutBlocks, measured);
  assert.equal(summary.overlaps.length, 1);
  assert.equal(summary.lockedCount, 1);

  const single = computeReflowLayout(layoutBlocks, 'single-column', measured);
  assert.deepEqual(single.skippedLockedIds, ['lb-3']);
  assert.equal(single.updates.length, 2);
  assert.equal(single.updates[0].id, 'lb-1');
  assert.ok(single.updates[1].y >= single.updates[0].y + 100 + 14);

  const twoCol = computeReflowLayout(layoutBlocks, 'two-column', measured);
  assert.equal(twoCol.updates.length, 2);
  assert.ok(twoCol.updates[1].x > twoCol.updates[0].x);

  const overview = buildOverviewPageBlocks('项目总览', [
    {
      pageId: 'p-1',
      pageTitle: '周会纪要',
      sectionId: 'sec-1',
      sectionName: '项目',
      notebookId: 'nb-1',
      notebookName: '工作',
      blockId: 'b-1',
      tags: ['待办'],
      snippet: '完成接口联调',
      score: 1.5,
    },
  ]);
  assert.equal(overview[0].type, 'text');
  assert.equal(overview[1].type, 'table');
  assert.equal(overview.length, 3);
});

test('tokenizeForBm25 emits CJK bigrams and lowercase Latin tokens', () => {
  const tokens = tokenizeForBm25('PEM 电解槽性能测试');
  assert.ok(tokens.includes('pem'));
  assert.ok(tokens.includes('电解'));
  assert.ok(tokens.includes('解槽'));
  assert.ok(tokens.includes('测试'));
});

test('searchNotesForAi respects scope, weights page tags, and excludes locked pages/sections', () => {
  const notebooks: Notebook[] = [
    { id: 'nb-1', name: '工作', color: '#0078d4', order: 1, createdAt: 1 },
    { id: 'nb-2', name: '生活', color: '#107c10', order: 2, createdAt: 2 },
  ];
  const sections: Section[] = [
    { id: 'sec-1', notebookId: 'nb-1', name: '项目', color: '#0078d4', order: 1 },
    { id: 'sec-2', notebookId: 'nb-1', name: '加密', color: '#c42b1c', order: 2, lockHash: 'h', lockSalt: 's' },
    { id: 'sec-3', notebookId: 'nb-2', name: '日常', color: '#107c10', order: 1 },
  ];
  const pages: Page[] = [
    { id: 'p-1', sectionId: 'sec-1', title: '周会纪要', tags: ['待办', '项目'], order: 1, createdAt: 1, updatedAt: 10 },
    { id: 'p-2', sectionId: 'sec-1', title: '普通随记', order: 2, createdAt: 2, updatedAt: 20 },
    { id: 'p-3', sectionId: 'sec-2', title: '私密会议纪要', tags: ['待办'], order: 1, createdAt: 3, updatedAt: 30 },
    { id: 'p-4', sectionId: 'sec-3', title: '旅行清单', tags: ['待办'], order: 1, createdAt: 4, updatedAt: 40 },
  ];
  const blocks: Block[] = [
    { id: 'b-1', pageId: 'p-1', type: 'text', x: 0, y: 0, width: 300, html: '<p>本周需完成接口联调。</p>', table: null, z: 1, bg: null, updatedAt: 10 },
    { id: 'b-2', pageId: 'p-2', type: 'text', x: 0, y: 0, width: 300, html: '<p>偶尔记录一下待办事项。</p>', table: null, z: 1, bg: null, updatedAt: 20 },
    { id: 'b-3', pageId: 'p-3', type: 'text', x: 0, y: 0, width: 300, html: '<p>机密待办不可泄露。</p>', table: null, z: 1, bg: null, updatedAt: 30 },
    { id: 'b-4', pageId: 'p-4', type: 'text', x: 0, y: 0, width: 300, html: '<p>护照和充电器。</p>', table: null, z: 1, bg: null, updatedAt: 40 },
  ];

  const allHits = searchNotesForAi({
    query: '待办',
    scope: 'all',
    notebooks,
    sections,
    pages,
    blocks,
  });
  assert.ok(!allHits.some((h) => h.pageId === 'p-3'), 'locked section page must be excluded');
  const p1Idx = allHits.findIndex((h) => h.pageId === 'p-1');
  const p2Idx = allHits.findIndex((h) => h.pageId === 'p-2');
  assert.ok(p1Idx >= 0 && p2Idx >= 0 && p1Idx < p2Idx, 'tagged page p-1 should rank ahead of body-only p-2');

  const notebookHits = searchNotesForAi({
    query: '待办',
    scope: 'notebook',
    notebooks,
    sections,
    pages,
    blocks,
    currentNotebookId: 'nb-1',
  });
  assert.deepEqual(notebookHits.map((h) => h.pageId).sort(), ['p-1', 'p-2']);

  const sectionHits = searchNotesForAi({
    query: '待办',
    scope: 'section',
    notebooks,
    sections,
    pages,
    blocks,
    currentSectionId: 'sec-3',
  });
  assert.deepEqual(sectionHits.map((h) => h.pageId), ['p-4']);
});

test('extractAiPageContext sorts blocks vertically and respects maxChars truncation', () => {
  const ctx = extractAiPageContext({
    page: samplePage,
    blocks: sampleBlocks,
    maxChars: 14,
  });
  assert.equal(ctx.locked, false);
  assert.equal(ctx.truncated, true);
  assert.deepEqual(ctx.blockIds, ['blk-1', 'blk-2']);
  assert.ok(ctx.text.startsWith('第一段内容：解耦目标'));
});

test('extractAiPageContext fails closed on locked pages or locked sections', () => {
  const lockedSection: Section = {
    id: 'sec-1',
    notebookId: 'nb-1',
    name: '私密',
    color: '#0078d4',
    order: 1,
    lockHash: 'hash',
    lockSalt: 'salt',
  };
  const lockedCtx = extractAiPageContext({
    page: samplePage,
    section: lockedSection,
    blocks: sampleBlocks,
  });
  assert.equal(lockedCtx.locked, true);
  assert.equal(lockedCtx.text, '');
  assert.deepEqual(lockedCtx.blockIds, []);

  const unlockedCtx = extractAiPageContext({
    page: samplePage,
    section: lockedSection,
    blocks: sampleBlocks,
    unlockedIds: ['sec-1'],
  });
  assert.equal(unlockedCtx.locked, false);
  assert.ok(unlockedCtx.text.includes('第二段内容'));
});

test('AiCommandRegistry registers, filters by selection, and rejects locked context', async () => {
  const registry = new AiCommandRegistry();
  registry.register({
    id: 'summarize',
    kind: 'summarize',
    label: '总结本页',
    description: '生成摘要',
    run: async (req) => ({ text: `Summary(${req.context.pageTitle})` }),
  });
  registry.register({
    id: 'rewrite',
    kind: 'rewrite',
    label: '改写选中文字',
    description: '润色',
    requiresSelection: true,
    run: async (req) => ({ text: req.context.selectedText ?? '' }),
  });

  assert.deepEqual(registry.list(false).map((c) => c.id), ['summarize']);
  assert.deepEqual(registry.list(true).map((c) => c.id), ['summarize', 'rewrite']);

  const ok = await registry.execute('summarize', {
    action: 'summarize',
    context: extractAiPageContext({ page: samplePage, blocks: sampleBlocks }),
  });
  assert.equal(ok.text, 'Summary(架构重构笔记)');

  await assert.rejects(
    registry.execute('summarize', {
      action: 'summarize',
      context: { pageId: 'pg-1', pageTitle: 'x', text: '', blockIds: [], truncated: false, locked: true },
    }),
    /已锁定/,
  );
});

test('parseModelListResponse supports OpenAI /models and Ollama /api/tags formats with deduplication', () => {
  const openai = parseModelListResponse({
    data: [{ id: 'gpt-4o-mini' }, { id: 'o3-mini' }, { id: 'gpt-4o-mini' }, { id: '  ' }],
  });
  assert.deepEqual(openai, ['gpt-4o-mini', 'o3-mini']);

  const ollama = parseModelListResponse({
    models: [{ name: 'qwen2.5:7b' }, { model: 'deepseek-r1:8b' }],
  });
  assert.deepEqual(ollama, ['deepseek-r1:8b', 'qwen2.5:7b']);
});

test('normalizeAiConfig preserves multi-selected models and thinking settings', () => {
  const normalized = normalizeAiConfig({
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1/',
    model: 'deepseek-reasoner',
    models: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-chat'],
    availableModels: ['deepseek-chat', 'deepseek-reasoner'],
    thinking: { enabled: true, effort: 'high', budgetTokens: 4096.8 },
    enabled: true,
  });
  assert.equal(normalized.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(normalized.model, 'deepseek-reasoner');
  assert.deepEqual(normalized.models, ['deepseek-reasoner', 'deepseek-chat']);
  assert.deepEqual(normalized.thinking, { enabled: true, effort: 'high', budgetTokens: 4096 });
});

test('buildChatCompletionBody applies provider-aware thinking parameters', () => {
  const baseMessages = [{ role: 'user', content: 'hi' }];

  const o3Body = buildChatCompletionBody(
    normalizeAiConfig({
      id: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'o3-mini',
      thinking: { enabled: true, effort: 'high' },
    }),
    'o3-mini',
    baseMessages,
  );
  assert.equal(o3Body.reasoning_effort, 'high');
  assert.equal('temperature' in o3Body, false);

  const qwenBody = buildChatCompletionBody(
    normalizeAiConfig({
      id: 'dashscope',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus',
      thinking: { enabled: true, effort: 'medium', budgetTokens: 2048 },
    }),
    'qwen-plus',
    baseMessages,
  );
  assert.equal(qwenBody.enable_thinking, true);
  assert.equal(qwenBody.thinking_budget, 2048);
  assert.equal(qwenBody.temperature, 0.3);
});
