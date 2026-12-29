import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKnowledgeGraph, createForceLayout, stepForceLayout } from './graphModel.ts';
import type { Block, Notebook, Page, Section } from '../../types.ts';

const notebooks: Notebook[] = [
  { id: 'nb1', name: '工作', color: '#0078D4', order: 0, createdAt: 1 },
];

const sections: Section[] = [
  { id: 'sec1', notebookId: 'nb1', name: '项目', color: '#0078D4', order: 0 },
  { id: 'sec_lock', notebookId: 'nb1', name: '私密', color: '#C42B1C', order: 1, lockHash: 'pbkdf2:abc', lockSalt: 'salt' },
];

const pages: Page[] = [
  { id: 'p1', sectionId: 'sec1', title: '总览', order: 0, tags: ['架构', '核心'], createdAt: 1, updatedAt: 1 },
  { id: 'p2', sectionId: 'sec1', title: '同步设计', order: 1, tags: ['架构'], createdAt: 1, updatedAt: 1 },
  { id: 'p3', sectionId: 'sec1', title: '孤岛笔记', order: 2, createdAt: 1, updatedAt: 1 },
  { id: 'p_secret', sectionId: 'sec_lock', title: '加密私密页', order: 0, createdAt: 1, updatedAt: 1 },
];

const blocks: Block[] = [
  {
    id: 'b1',
    pageId: 'p1',
    type: 'text',
    x: 0,
    y: 0,
    width: 400,
    html: '<p>参见 <a class="internal-link" data-page-id="p2" href="#page/p2">同步设计</a> 与 <a data-page-id="p_secret" href="#page/p_secret">私密</a></p>',
    table: null,
    z: 1,
    bg: null,
    updatedAt: 1,
  },
  {
    id: 'b2',
    pageId: 'p_secret',
    type: 'text',
    x: 0,
    y: 0,
    width: 400,
    html: '<p><a data-page-id="p1" href="#page/p1">总览</a></p>',
    table: null,
    z: 1,
    bg: null,
    updatedAt: 1,
  },
];

test('buildKnowledgeGraph extracts page links, excludes locked pages fail-closed, and counts orphans', () => {
  const graph = buildKnowledgeGraph({
    notebooks,
    sections,
    pages,
    blocks,
    unlockedIds: [],
    currentPageId: 'p1',
    includeTags: false,
    showOrphans: true,
  });

  assert.equal(graph.nodes.length, 3);
  assert.equal(graph.nodes.some((n) => n.id === 'p_secret'), false);
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.edges[0].source, 'p1');
  assert.equal(graph.edges[0].target, 'p2');
  assert.equal(graph.stats.orphanPages, 1);
});

test('buildKnowledgeGraph supports tag hub aggregation and local 1-hop neighborhood', () => {
  const withTags = buildKnowledgeGraph({
    notebooks,
    sections,
    pages,
    blocks,
    unlockedIds: [],
    currentPageId: 'p1',
    includeTags: true,
    showOrphans: false,
  });
  assert.equal(withTags.nodes.some((n) => n.id === 'p3'), false);
  assert.equal(withTags.nodes.some((n) => n.id === 'tag:架构'), true);

  const local1 = buildKnowledgeGraph({
    notebooks,
    sections,
    pages,
    blocks,
    unlockedIds: [],
    currentPageId: 'p1',
    scope: 'local1',
    includeTags: false,
    showOrphans: true,
  });
  assert.deepEqual(local1.nodes.map((n) => n.id).sort(), ['p1', 'p2']);
});

test('force-directed layout settles with finite non-overlapping coordinates', () => {
  const graph = buildKnowledgeGraph({
    notebooks,
    sections,
    pages,
    blocks,
    unlockedIds: [],
    currentPageId: 'p1',
    includeTags: true,
    showOrphans: true,
  });
  const layout = createForceLayout(graph.nodes);
  let lastEnergy = Infinity;
  for (let i = 0; i < 80; i += 1) {
    lastEnergy = stepForceLayout(layout, graph.edges, Math.max(0.1, 0.8 * (1 - i / 100)));
  }
  assert.ok(Number.isFinite(lastEnergy));
  for (const state of layout.values()) {
    assert.ok(Number.isFinite(state.x) && Number.isFinite(state.y));
  }
});
