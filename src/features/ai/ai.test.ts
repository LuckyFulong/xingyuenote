import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, Notebook, Page, Section } from '../../types.ts';
import { searchNotesForAi, tokenizeForBm25 } from './retriever.ts';
import { buildOverviewPageBlocks, computeReflowLayout, getPageLayoutSummary } from './layout.ts';
import { findDuplicatesAndOrphans } from './organizer.ts';
import { extractAiPageContext } from './context.ts';
import { AiCommandRegistry } from './registry.ts';
import { normalizeAiConfig } from './config.ts';
import {
  AiHttpError,
  buildChatCompletionBody,
  buildMultimodalUserContent,
  extractJsonFromAiText,
  isVisionUnsupportedError,
  parseModelListResponse,
  parseSseDeltaChunk,
} from './provider.ts';
import {
  aiMarkdownToNoteHtml,
  aiMarkdownToNoteHtmlWithImages,
  extractAiDraftTitle,
  planAppendToPage,
  planSafeReplaceOnPage,
} from './writeback.ts';
import {
  buildImageModeNotice,
  buildPageContextWithImages,
  createAiImageRegistry,
  stripAiImageMetaNoise,
} from './imageContext.ts';
import {
  buildClassifyPlanFromResults,
  buildStructurePlanFromResult,
  extractPageTodos,
  findCandidateLinkPairs,
} from './workflows.ts';
import {
  buildMcpClientConfigJson,
  executeMcpToolCall,
  type McpStoreAdapter,
} from './mcpBridge.ts';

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

test('extractJsonFromAiText and parseSseDeltaChunk handle fenced JSON, prose wrappers, and SSE deltas', () => {
  const fenced = extractJsonFromAiText<{ ok: boolean }>('下面是分析结果：\n```json\n{"ok":true}\n```\n请确认。');
  assert.deepEqual(fenced, { ok: true });

  const bare = extractJsonFromAiText<{ items: number[] }>('结果如下：{"items":[1,2,3]} 完毕');
  assert.deepEqual(bare, { items: [1, 2, 3] });

  const delta = parseSseDeltaChunk(JSON.stringify({
    choices: [{ delta: { content: '结论', reasoning_content: '思考步骤' } }],
  }));
  assert.deepEqual(delta, { content: '结论', reasoning: '思考步骤' });
  assert.equal(parseSseDeltaChunk('[DONE]'), null);
});

test('aiMarkdownToNoteHtml converts [[wikilinks]], todos, and tables while protecting code spans', () => {
  const rawHtml = aiMarkdownToNoteHtml(
    '## 整理结果\n\n参考 [[架构重构笔记]]，不要改 `[[架构重构笔记]]`\n\n- [ ] 完成测试',
    [samplePage],
  );
  const html = rawHtml.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  assert.ok(html.includes('data-page-id="pg-1"'), html);
  assert.ok(html.includes('<code>[[架构重构笔记]]</code>'), html);
  assert.ok(html.includes('class="todo"'), html);

  const drafted = extractAiDraftTitle('# 新的专题标题\n\n正文段落', '默认标题');
  assert.equal(drafted.title, '新的专题标题');
  assert.equal(drafted.bodyMarkdown, '正文段落');
});

test('planSafeReplaceOnPage protects images, attachments, tables, ink, and positionLocked blocks', () => {
  const mixedBlocks: Block[] = [
    { id: 't1', pageId: 'pg-1', type: 'text', x: 64, y: 48, width: 420, html: '<p>杂乱文字一</p>', table: null, z: 1, bg: null, updatedAt: 1 },
    { id: 't2', pageId: 'pg-1', type: 'text', x: 64, y: 180, width: 420, html: '<p>杂乱文字二</p>', table: null, z: 2, bg: null, updatedAt: 2 },
    { id: 'img-blk', pageId: 'pg-1', type: 'text', x: 64, y: 320, width: 420, html: '<p><img data-asset-id="a1" alt="实验图"></p>', table: null, z: 3, bg: null, updatedAt: 3 },
    { id: 'att-blk', pageId: 'pg-1', type: 'attachment', x: 64, y: 500, width: 320, html: '', table: null, attachment: { assetId: 'a2', name: '数据.xlsx', size: 100, mime: 'application/octet-stream' }, z: 4, bg: null, updatedAt: 4 },
    { id: 'lock-blk', pageId: 'pg-1', type: 'text', x: 520, y: 48, width: 260, positionLocked: true, html: '<p>锁定备注</p>', table: null, z: 5, bg: null, updatedAt: 5 },
  ];

  // Whole-page replace: merges t1+t2, preserves img-blk, att-blk, and lock-blk
  const pagePlan = planSafeReplaceOnPage(mixedBlocks, [], '<h2>整理后</h2><p>清晰正文</p>');
  assert.equal(pagePlan.scope, 'page-text');
  assert.equal(pagePlan.updatePrimaryBlock?.id, 't1');
  assert.deepEqual(pagePlan.deleteBlockIds, ['t2']);
  assert.equal(pagePlan.preservedBlockCount, 3);
  assert.deepEqual(pagePlan.repositionBlocks.map((r) => r.id), ['img-blk', 'att-blk']);

  // Selection replace on a text block with inline image: keeps inline image in footer
  const selPlan = planSafeReplaceOnPage(mixedBlocks, ['img-blk'], '<p>改写后的说明</p>');
  assert.equal(selPlan.scope, 'selection');
  assert.equal(selPlan.preservedInlineMedia, true);
  assert.ok(selPlan.updatePrimaryBlock?.html.includes('data-asset-id="a1"'));

  const appendPlan = planAppendToPage(mixedBlocks, '<p>追加总结</p>');
  assert.ok(appendPlan.y > 500);
});

test('buildClassifyPlanFromResults enforces existing-taxonomy-first defaults and untitled renames', () => {
  const secs: Section[] = [
    { id: 'sec-1', notebookId: 'nb-1', name: '收件箱', color: '#0078d4', order: 1 },
    { id: 'sec-2', notebookId: 'nb-1', name: '文献笔记', color: '#139a7d', order: 2 },
  ];
  const pgs: Page[] = [
    { id: 'p-1', sectionId: 'sec-1', title: '无标题页面', tags: [], order: 1, createdAt: 1, updatedAt: 1 },
    { id: 'p-2', sectionId: 'sec-1', title: '电解槽膜材料综述', tags: ['电化学'], order: 2, createdAt: 2, updatedAt: 2 },
  ];
  const card = buildClassifyPlanFromResults({
    batchResults: [
      {
        newSections: [{ tempKey: 'new_1', name: '实验仪器', reason: '仪器维护单独归档' }],
        pages: [
          { pageId: 'p-1', suggestedTitle: 'PEM 催化剂配比记录', addTags: ['电化学', '全新标签'], moveToSectionId: 'sec-2', reason: '属于文献' },
          { pageId: 'p-2', suggestedTitle: null, addTags: ['电化学'], moveToNewSectionKey: 'new_1', reason: '归入新分节' },
        ],
      },
    ],
    pages: pgs,
    sections: secs,
    existingTagPool: new Set(['电化学']),
    scannedCount: 2,
    skippedLocked: 0,
  });

  const newSecAction = card.actions.find((a) => a.kind === 'create_section');
  assert.equal(newSecAction?.checked, false);

  const moveExisting = card.actions.find((a) => a.kind === 'move_pages' && a.targetSectionId === 'sec-2');
  assert.equal(moveExisting?.checked, true);

  const moveNew = card.actions.find((a) => a.kind === 'move_pages' && a.targetSectionTempKey === 'new_1');
  assert.equal(moveNew?.checked, false);

  const reuseTag = card.actions.find((a) => a.kind === 'update_tags' && a.tags[0] === '电化学');
  assert.equal(reuseTag?.checked, true);

  const brandNewTag = card.actions.find((a) => a.kind === 'update_tags' && a.tags[0] === '全新标签');
  assert.equal(brandNewTag?.checked, false);

  const renameUntitled = card.actions.find((a) => a.kind === 'rename_page' && a.pageId === 'p-1');
  assert.equal(renameUntitled?.checked, true);
});

test('extractPageTodos and findCandidateLinkPairs extract todos and skip already linked pairs', () => {
  const todos = extractPageTodos([
    {
      id: 'b1',
      pageId: 'p1',
      type: 'text',
      x: 0,
      y: 0,
      width: 300,
      html: '<p><span class="todo" data-checked="false"></span>\u00a0补测极化曲线</p><p><span class="todo" data-checked="true"></span>\u00a0整理数据</p>',
      table: null,
      z: 1,
      bg: null,
      updatedAt: 1,
    },
  ]);
  assert.deepEqual(todos.open, ['补测极化曲线']);
  assert.deepEqual(todos.done, ['整理数据']);

  const pgs: Page[] = [
    { id: 'p1', sectionId: 's1', title: 'PEM 质子交换膜工艺', tags: ['膜材料'], order: 1, createdAt: 1, updatedAt: 1 },
    { id: 'p2', sectionId: 's1', title: 'PEM 质子交换膜耐久测试', tags: ['膜材料'], order: 2, createdAt: 2, updatedAt: 2 },
    { id: 'p3', sectionId: 's1', title: '已互链的 PEM 膜工艺总结', tags: ['膜材料'], order: 3, createdAt: 3, updatedAt: 3 },
  ];
  const blks: Block[] = [
    { id: 'b1', pageId: 'p1', type: 'text', x: 0, y: 0, width: 300, html: '<p>PEM 质子交换膜涂布工艺与催化层测试 <a class="internal-link" data-page-id="p3">p3</a></p>', table: null, z: 1, bg: null, updatedAt: 1 },
    { id: 'b2', pageId: 'p2', type: 'text', x: 0, y: 0, width: 300, html: '<p>PEM 质子交换膜耐久测试与催化层衰减</p>', table: null, z: 1, bg: null, updatedAt: 2 },
    { id: 'b3', pageId: 'p3', type: 'text', x: 0, y: 0, width: 300, html: '<p>PEM 质子交换膜涂布工艺总结 <a class="internal-link" data-page-id="p1">p1</a></p>', table: null, z: 1, bg: null, updatedAt: 3 },
  ];
  const pairs = findCandidateLinkPairs({
    pages: pgs,
    blocks: blks,
    blockToPlainText: (b) => b.html.replace(/<[^>]+>/g, ' '),
  });
  assert.ok(pairs.some((p) => (p.aId === 'p1' && p.bId === 'p2') || (p.aId === 'p2' && p.bId === 'p1')));
  assert.ok(!pairs.some((p) => (p.aId === 'p1' && p.bId === 'p3') || (p.aId === 'p3' && p.bId === 'p1')));
});

test('buildPageContextWithImages anchors inline, 1x1 table, and standalone images while isolating OCR', () => {
  const cvPage: Page = {
    id: 'pg-cv',
    sectionId: 'sec-1',
    title: 'CV LSV',
    order: 1,
    createdAt: 1,
    updatedAt: 2,
  };
  const blocks: Block[] = [
    // OneNote-style 1x1 framed box with text + inline image + OCR
    {
      id: 'b-frame',
      pageId: 'pg-cv',
      type: 'table',
      x: 40,
      y: 40,
      width: 520,
      html: '',
      table: {
        rows: [[
          '<p>循环伏安法是一种灵敏度高的电化学测试技术。</p><p><img data-asset-id="asset-cv" width="460" data-caption="Cyclic Voltammogram" data-ocr-text="Faradaic Current Epa ipa ipc"></p>',
        ]],
        colWidths: [520],
        header: false,
      },
      z: 1,
      bg: null,
      updatedAt: 1,
    },
    // Paragraph + plain inline image without caption or OCR (fast zero-noise placeholder)
    {
      id: 'b-h2',
      pageId: 'pg-cv',
      type: 'text',
      x: 40,
      y: 420,
      width: 520,
      html: '<p>B. 判断电极表面发生反应的过程</p><p><img data-asset-id="asset-h2" width="420"></p>',
      table: null,
      z: 2,
      bg: null,
      updatedAt: 2,
    },
    // Cropped standalone image: must remain protected on canvas, never turned into movable {{IMG:k}}
    {
      id: 'b-crop',
      pageId: 'pg-cv',
      type: 'image',
      x: 620,
      y: 420,
      width: 300,
      html: '',
      table: null,
      image: {
        assetId: 'asset-crop',
        naturalWidth: 600,
        naturalHeight: 400,
        width: 300,
        caption: '裁剪细节图',
        crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
      },
      z: 3,
      bg: null,
      updatedAt: 3,
    },
  ];

  const registry = createAiImageRegistry();
  const ctx = buildPageContextWithImages({ page: cvPage, blocks, registry });

  assert.equal(registry.anchors.length, 2);
  assert.equal(registry.anchors[0].token, '{{IMG:1}}');
  assert.equal(registry.anchors[0].assetId, 'asset-cv');
  assert.equal(registry.anchors[1].token, '{{IMG:2}}');
  assert.equal(registry.anchors[1].assetId, 'asset-h2');
  assert.ok(registry.protectedStandaloneBlockIds.has('b-crop'));

  // {{IMG:1}} sits right after CV intro with isolated reference tag; {{IMG:2}} has zero noise
  const idxIntro = ctx.text.indexOf('循环伏安法');
  const idxImg1 = ctx.text.indexOf('{{IMG:1}}');
  const idxB = ctx.text.indexOf('B. 判断电极表面');
  const idxImg2 = ctx.text.indexOf('{{IMG:2}}');
  assert.ok(idxIntro >= 0 && idxIntro < idxImg1 && idxImg1 < idxB && idxB < idxImg2);
  assert.ok(ctx.text.includes('【图片参考｜图注：Cyclic Voltammogram｜图内OCR：Faradaic Current Epa ipa ipc】'));
  assert.ok(!ctx.text.includes('{{IMG:2}} 【图片参考'));
});

test('stripAiImageMetaNoise and aiMarkdownToNoteHtmlWithImages restore exact images and preview cards', () => {
  const reg = createAiImageRegistry();
  reg.anchors.push(
    {
      index: 1,
      token: '{{IMG:1}}',
      assetId: 'asset-cv',
      isVaultAsset: true,
      sourceKind: 'inline',
      blockId: 'b1',
      pageId: 'p1',
      caption: 'CV曲线',
      ocrText: 'Epa ipa',
      inlineImgHtml: '<img data-asset-id="asset-cv" width="460" data-caption="CV曲线">',
      canInlineMerge: true,
    },
    {
      index: 2,
      token: '{{IMG:2}}',
      assetId: 'asset-h2',
      isVaultAsset: true,
      sourceKind: 'inline',
      blockId: 'b1',
      pageId: 'p1',
      caption: '',
      ocrText: '',
      inlineImgHtml: '<img data-asset-id="asset-h2" width="420">',
      canInlineMerge: true,
    },
  );
  reg.byIndex.set(1, reg.anchors[0]);
  reg.byIndex.set(2, reg.anchors[1]);

  // Simulate an LLM that accidentally wraps {{IMG:1}} in Markdown image syntax, echoes metadata, and duplicates {{IMG:1}}
  const messyAiReply = [
    '## 一、循环伏安法原理',
    '![CV]({{IMG:1}}) 【图片参考｜图注：CV曲线｜图内OCR：Epa ipa】',
    '重复出现一次 {{IMG:1}} 不应插入两张。',
  ].join('\n\n');

  const cleaned = stripAiImageMetaNoise(messyAiReply);
  assert.ok(!cleaned.includes('【图片参考'));
  assert.ok(!cleaned.includes('![CV]'));

  const writeRes = aiMarkdownToNoteHtmlWithImages(messyAiReply, [], reg);
  const decoded = writeRes.html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  assert.deepEqual(writeRes.usedImageIndices, [1]);
  assert.equal(writeRes.missingAnchors.length, 1);
  assert.equal(writeRes.missingAnchors[0].assetId, 'asset-h2');
  assert.equal((decoded.match(/data-asset-id="asset-cv"/g) ?? []).length, 1);

  const previewMap = new Map([['asset-cv', 'blob:thumb-cv']]);
  const prevRes = aiMarkdownToNoteHtmlWithImages(messyAiReply, [], reg, {
    previewMode: true,
    previewUrlMap: previewMap,
  });
  assert.ok(prevRes.html.includes('ai-img-preview-card'));
  assert.ok(prevRes.html.includes('blob:thumb-cv'));
});

test('planSafeReplaceOnPage merges text+image and 1x1 framed box cleanly while preserving cropped/table/missing images', () => {
  const cvPage: Page = {
    id: 'pg-cv',
    sectionId: 'sec-1',
    title: 'CV LSV',
    order: 1,
    createdAt: 1,
    updatedAt: 2,
  };
  const blocks: Block[] = [
    {
      id: 'b-frame',
      pageId: 'pg-cv',
      type: 'table',
      x: 40,
      y: 40,
      width: 520,
      html: '',
      table: {
        rows: [['<p>循环伏安法原理</p><p><img data-asset-id="asset-cv" width="460"></p>']],
        colWidths: [520],
        header: false,
      },
      z: 1,
      bg: null,
      updatedAt: 1,
    },
    {
      id: 'b-right',
      pageId: 'pg-cv',
      type: 'text',
      x: 620,
      y: 40,
      width: 340,
      html: '<p>正扫和负扫与是否发生氧化还原反应并无直接关系。</p>',
      table: null,
      z: 2,
      bg: null,
      updatedAt: 2,
    },
    {
      id: 'b-plain-img',
      pageId: 'pg-cv',
      type: 'image',
      x: 40,
      y: 420,
      width: 360,
      html: '',
      table: null,
      image: { assetId: 'asset-h2', naturalWidth: 500, naturalHeight: 300, width: 360, caption: '氢区图' },
      z: 3,
      bg: null,
      updatedAt: 3,
    },
    {
      id: 'b-real-table',
      pageId: 'pg-cv',
      type: 'table',
      x: 40,
      y: 800,
      width: 480,
      html: '',
      table: {
        rows: [['参数', '数值'], ['电位', '0.8V']],
        colWidths: [240, 240],
        header: true,
      },
      z: 4,
      bg: null,
      updatedAt: 4,
    },
  ];

  const registry = createAiImageRegistry();
  buildPageContextWithImages({ page: cvPage, blocks, registry });

  // Suppose AI places {{IMG:1}} in place, but forgets {{IMG:2}}
  const aiOut = '## 一、循环伏安法原理\n\n{{IMG:1}}\n\n## 二、正扫与负扫关系\n\n取决于电位是否偏离平衡电位。';
  const resolved = aiMarkdownToNoteHtmlWithImages(aiOut, [cvPage], registry);

  const plan = planSafeReplaceOnPage(blocks, [], resolved.html, undefined, {
    imageRegistry: registry,
    usedImageIndices: resolved.usedImageIndices,
  });

  // Primary text block updated in place; 1x1 table + plain image block merged & deleted (no duplicate prose!)
  assert.equal(plan.updatePrimaryBlock?.id, 'b-right');
  assert.ok(plan.deleteBlockIds.includes('b-frame'));
  assert.ok(plan.deleteBlockIds.includes('b-plain-img'));
  // Real 2x2 data table stays untouched and repositioned neatly below
  assert.equal(plan.preservedBlockCount, 1);
  assert.ok(!plan.deleteBlockIds.includes('b-real-table'));
  assert.equal(plan.repositionBlocks[0]?.id, 'b-real-table');
  // 1 image restored in place, 1 omitted image safely appended at footer so 0 images lost!
  assert.equal(plan.restoredImageCount, 1);
  assert.equal(plan.missingImageCount, 1);
  assert.ok(plan.updatePrimaryBlock?.html.includes('asset-cv'));
  assert.ok(plan.updatePrimaryBlock?.html.includes('asset-h2'));
  assert.ok(plan.updatePrimaryBlock?.html.includes('未归位图片'));
});

test('buildImageModeNotice, isVisionUnsupportedError, and buildMultimodalUserContent handle caps and fallback accurately', () => {
  assert.equal(buildImageModeNotice({ totalImages: 0, visionEnabled: false }), null);

  const fastMode = buildImageModeNotice({ totalImages: 25, visionEnabled: false });
  assert.equal(fastMode?.tone, 'info');
  assert.ok(fastMode?.text.includes('25 张图') && fastMode?.text.includes('无张数限制'));

  const visionWarn = buildImageModeNotice({ totalImages: 12, visionEnabled: true });
  assert.equal(visionWarn?.tone, 'warn');
  assert.ok(visionWarn?.text.includes('最多直传前 8 张') && visionWarn?.text.includes('其余 4 张'));

  assert.equal(isVisionUnsupportedError(new AiHttpError('invalid image_url', 400)), true);
  assert.equal(isVisionUnsupportedError(new AiHttpError('unauthorized', 401)), false);
  assert.equal(isVisionUnsupportedError(new AiHttpError('rate limit', 429)), false);

  const mm = buildMultimodalUserContent('请整理', [
    { index: 1, assetId: 'a1', dataUrl: 'data:image/jpeg;base64,AAA', caption: 'CV图' },
  ]);
  assert.ok(Array.isArray(mm) && mm.length === 3);
  assert.equal(mm[2].type, 'image_url');
});

test('buildStructurePlanFromResult validates section renames, section order, subpage trees, cycle breaking, and locked safety', () => {
  const secs: Section[] = [
    { id: 's-vague', notebookId: 'nb-1', name: '新分区 1', color: '#0078d4', order: 0 },
    { id: 's-clear', notebookId: 'nb-1', name: '电化学实验', color: '#107c10', order: 1 },
    { id: 's-lock', notebookId: 'nb-1', name: '新分区 2', color: '#c42b1c', order: 2, lockHash: 'locked-hash' },
  ];
  const pgs: Page[] = [
    { id: 'p-1', sectionId: 's-vague', title: '正扫与负扫补充', order: 1, createdAt: 1, updatedAt: 1 },
    { id: 'p-2', sectionId: 's-vague', title: 'CV 原理总览', order: 2, createdAt: 2, updatedAt: 2 },
    { id: 'p-3', sectionId: 's-vague', title: '循环检测页 A', order: 3, createdAt: 3, updatedAt: 3 },
    { id: 'p-4', sectionId: 's-vague', title: '循环检测页 B', order: 4, createdAt: 4, updatedAt: 4 },
  ];

  const card = buildStructurePlanFromResult({
    result: {
      renameSections: [
        { sectionId: 's-vague', newName: '电化学原理', reason: '内容均为循环伏安原理' },
        { sectionId: 's-clear', newName: '实验日志', reason: '表述优化' },
        { sectionId: 's-lock', newName: '试图改锁定分节', reason: '不应被允许' },
      ],
      sectionOrder: ['s-clear', 's-vague'],
      sectionOrderReason: '实验优先于原理',
      sectionTrees: [
        {
          sectionId: 's-vague',
          reason: '总览前置并将补充归拢为子页',
          pages: [
            { pageId: 'p-2', parentId: null },
            { pageId: 'p-1', parentId: 'p-2' },
            // Deliberate cycle between p-3 and p-4 -> must be broken cleanly
            { pageId: 'p-3', parentId: 'p-4' },
            { pageId: 'p-4', parentId: 'p-3' },
          ],
        },
      ],
      pinPageIds: ['p-2'],
      pinReason: '核心总览页',
    },
    notebookId: 'nb-1',
    sections: secs,
    pages: pgs,
    unlockedIds: [],
    targetSectionIds: new Set(['s-vague', 's-clear']),
    includeSectionOrder: true,
    scannedPages: 4,
    skippedLocked: 1,
  });

  // Vague section rename defaults checked; clear section rename defaults unchecked; locked section ignored
  const renameVague = card.actions.find((a) => a.kind === 'rename_section' && a.sectionId === 's-vague');
  assert.equal(renameVague?.checked, true);
  const renameClear = card.actions.find((a) => a.kind === 'rename_section' && a.sectionId === 's-clear');
  assert.equal(renameClear?.checked, false);
  assert.equal(card.actions.some((a) => a.kind === 'rename_section' && a.sectionId === 's-lock'), false);

  // Section order keeps omitted locked section appended at end (zero loss)
  const reorderSec = card.actions.find((a) => a.kind === 'reorder_sections');
  assert.ok(reorderSec && reorderSec.kind === 'reorder_sections');
  assert.deepEqual(reorderSec.orderedSectionIds, ['s-clear', 's-vague', 's-lock']);

  // Page tree places p-2 first, p-1 under p-2, and breaks p-3 <-> p-4 cycle
  const treeAct = card.actions.find((a) => a.kind === 'organize_section_tree');
  assert.ok(treeAct && treeAct.kind === 'organize_section_tree');
  const e2 = treeAct.entries.find((e) => e.pageId === 'p-2');
  const e1 = treeAct.entries.find((e) => e.pageId === 'p-1');
  const e3 = treeAct.entries.find((e) => e.pageId === 'p-3');
  const e4 = treeAct.entries.find((e) => e.pageId === 'p-4');
  assert.equal(e2?.parentId, null);
  assert.equal(e2?.order, 1);
  assert.equal(e1?.parentId, 'p-2');
  assert.ok(!(e3?.parentId === 'p-4' && e4?.parentId === 'p-3'), 'cycle must be broken');

  // Optional pin suggestion defaults unchecked
  const pinAct = card.actions.find((a) => a.kind === 'set_pin_or_favorite');
  assert.equal(pinAct?.checked, false);
});

test('executeMcpToolCall enforces read-only and encrypted fail-closed guards while executing workspace & structure tools', async () => {
  const notebooks: Notebook[] = [{ id: 'nb-1', name: '科研笔记本', color: '#0078d4', order: 0, createdAt: 1 }];
  let sections: Section[] = [
    { id: 'sec-1', notebookId: 'nb-1', name: '新分区 1', color: '#0078d4', order: 0 },
    { id: 'sec-2', notebookId: 'nb-1', name: '实验记录', color: '#107c10', order: 1 },
    { id: 'sec-lock', notebookId: 'nb-1', name: '私密分区', color: '#c42b1c', order: 2, lockHash: 'secret-hash' },
  ];
  let pages: Page[] = [
    { id: 'pg-1', sectionId: 'sec-1', title: 'CV 曲线笔记', tags: ['电化学'], order: 1, createdAt: 1, updatedAt: 10 },
    { id: 'pg-2', sectionId: 'sec-1', title: '正扫负扫补充', order: 2, createdAt: 2, updatedAt: 20 },
    { id: 'pg-secret', sectionId: 'sec-lock', title: '私密日记', order: 1, createdAt: 3, updatedAt: 30 },
  ];
  const blocks: Block[] = [
    {
      id: 'blk-1',
      pageId: 'pg-1',
      type: 'text',
      x: 40,
      y: 40,
      width: 500,
      html: '<p>循环伏安法核心原理</p><p><img data-asset-id="a1" data-caption="CV图"></p>',
      table: null,
      z: 1,
      bg: null,
      updatedAt: 10,
    },
    {
      id: 'blk-secret',
      pageId: 'pg-secret',
      type: 'text',
      x: 40,
      y: 40,
      width: 500,
      html: '<p>绝密内容不可泄露</p>',
      table: null,
      z: 1,
      bg: null,
      updatedAt: 30,
    },
  ];
  const notices: string[] = [];

  const adapter: McpStoreAdapter = {
    getSnapshot: () => ({
      ready: true,
      demoMode: false,
      notebooks,
      sections,
      pages,
      blocks,
      unlockedIds: [],
      currentNotebookId: 'nb-1',
      currentSectionId: 'sec-1',
      currentPageId: 'pg-1',
    }),
    ensureAllBlocksLoaded: async () => {},
    blockToPlainText: (b) => (b.html ?? '').replace(/<[^>]+>/g, ' ').trim(),
    createSection: (name, opts) => {
      const id = `sec-new-${sections.length + 1}`;
      sections = [...sections, { id, notebookId: opts?.notebookId ?? 'nb-1', name, color: '#0078d4', order: sections.length }];
      return id;
    },
    renameSection: (id, name) => {
      sections = sections.map((s) => (s.id === id ? { ...s, name } : s));
    },
    reorderSections: (_nbId, orderedIds) => {
      const map = new Map(orderedIds.map((id, i) => [id, i]));
      sections = sections.map((s) => ({ ...s, order: map.get(s.id) ?? s.order + 10 }));
      return true;
    },
    renamePage: (id, title) => {
      pages = pages.map((p) => (p.id === id ? { ...p, title } : p));
    },
    movePagesToSection: (ids, targetSecId) => {
      const set = new Set(ids);
      pages = pages.map((p) => (set.has(p.id) ? { ...p, sectionId: targetSecId } : p));
      return ids.length;
    },
    applySectionPageStructure: (secId, entries) => {
      const map = new Map(entries.map((e) => [e.pageId, e]));
      pages = pages.map((p) => {
        if (p.sectionId !== secId || !map.has(p.id)) return p;
        const spec = map.get(p.id)!;
        return { ...p, parentId: spec.parentId, order: spec.order };
      });
      return true;
    },
    updatePageTags: (ids, tags) => {
      const set = new Set(ids);
      pages = pages.map((p) => (set.has(p.id) ? { ...p, tags } : p));
      return ids.length;
    },
    createPage: (secId, title) => {
      const id = `pg-new-${pages.length + 1}`;
      pages = [...pages, { id, sectionId: secId ?? 'sec-1', title: title ?? '无标题', order: pages.length + 1, createdAt: 99, updatedAt: 99 }];
      return id;
    },
    addTextBlock: (pageId, x, y, html) => {
      const id = `blk-new-${blocks.length + 1}`;
      blocks.push({ id, pageId, type: 'text', x, y, width: 700, html, table: null, z: 9, bg: null, updatedAt: 99 });
      return id;
    },
    deletePages: async (ids) => {
      const set = new Set(ids);
      pages = pages.filter((p) => !set.has(p.id));
    },
    notify: (m) => notices.push(m),
  };

  // 1) Read-only mode blocks writes
  const blockedWrite = await executeMcpToolCall(
    { requestId: 'r1', toolName: 'rename_section', arguments: { sectionId: 'sec-1', newName: '电化学原理' }, allowWrite: false },
    adapter,
  );
  assert.equal(blockedWrite.isError, true);
  assert.ok(blockedWrite.text.includes('仅只读模式'));

  // 2) Encrypted page & section strictly fail closed on read_page, list_pages, rename_section
  const blockedSecretRead = await executeMcpToolCall(
    { requestId: 'r2', toolName: 'read_page', arguments: { pageId: 'pg-secret' }, allowWrite: true },
    adapter,
  );
  assert.equal(blockedSecretRead.isError, true);
  assert.ok(!blockedSecretRead.text.includes('绝密内容'));

  const blockedSecretRename = await executeMcpToolCall(
    { requestId: 'r3', toolName: 'rename_section', arguments: { sectionId: 'sec-lock', newName: '绕过' }, allowWrite: true },
    adapter,
  );
  assert.equal(blockedSecretRename.isError, true);

  const listPagesRes = await executeMcpToolCall(
    { requestId: 'r4', toolName: 'list_pages', arguments: {}, allowWrite: false },
    adapter,
  );
  assert.equal(listPagesRes.isError, false);
  assert.ok(!listPagesRes.text.includes('pg-secret'));

  // 3) Read unlocked page includes structured text + image anchor metadata
  const readUnlocked = await executeMcpToolCall(
    { requestId: 'r5', toolName: 'read_page', arguments: { pageId: 'pg-1' }, allowWrite: false },
    adapter,
  );
  assert.equal(readUnlocked.isError, false);
  const parsedRead = JSON.parse(readUnlocked.text) as { content: string; images: Array<{ token: string; caption: string }> };
  assert.ok(parsedRead.content.includes('{{IMG:1}}'));
  assert.equal(parsedRead.images[0]?.caption, 'CV图');

  // 4) Write tools work when allowWrite=true: rename_section + organize_section_tree + create_page
  const renameOk = await executeMcpToolCall(
    { requestId: 'r6', toolName: 'rename_section', arguments: { sectionId: 'sec-1', newName: '电化学原理' }, allowWrite: true },
    adapter,
  );
  assert.equal(renameOk.isError, false);
  assert.equal(sections.find((s) => s.id === 'sec-1')?.name, '电化学原理');

  const treeOk = await executeMcpToolCall(
    {
      requestId: 'r7',
      toolName: 'organize_section_tree',
      arguments: { sectionId: 'sec-1', pages: [{ pageId: 'pg-1', parentId: null }, { pageId: 'pg-2', parentId: 'pg-1' }] },
      allowWrite: true,
    },
    adapter,
  );
  assert.equal(treeOk.isError, false);
  assert.equal(pages.find((p) => p.id === 'pg-2')?.parentId, 'pg-1');

  const cfgJson = buildMcpClientConfigJson('http://127.0.0.1:27225/mcp', 'xyn_mcp_test');
  const parsedCfg = JSON.parse(cfgJson) as { mcpServers: { xingyuenote: { url: string; headers: { Authorization: string } } } };
  assert.equal(parsedCfg.mcpServers.xingyuenote.url, 'http://127.0.0.1:27225/mcp');
  assert.equal(parsedCfg.mcpServers.xingyuenote.headers.Authorization, 'Bearer xyn_mcp_test');
  assert.ok(notices.length >= 2);
});
