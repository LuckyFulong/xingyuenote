import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildWebClipHeaderHtml,
  dataUrlToImageBlob,
  ingestWebClip,
  ingestWebClipAsync,
  validateWebClipPayload,
} from './ingest.ts';
import { WEB_CLIP_DEFAULT_SECTION, type WebClipTargetActions } from './types.ts';

const ONE_PIXEL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0XcAAAAASUVORK5CYII=';

test('validateWebClipPayload accepts https URLs and rejects javascript/file schemes', () => {
  const valid = validateWebClipPayload({
    url: 'https://example.com/posts/1',
    title: '测试文章',
    mode: 'article',
    clippedAt: 1700000000000,
    tags: ['研究', 'AI'],
  });
  assert.equal(valid.url, 'https://example.com/posts/1');
  assert.deepEqual(valid.tags, ['研究', 'AI']);

  assert.throws(() => validateWebClipPayload({ url: 'javascript:alert(1)', title: 'bad' }), /不支持/);
  assert.throws(() => validateWebClipPayload({ url: 'not-a-url', title: 'bad' }), /缺少有效/);
});

test('ingestWebClip merges header and body into one 820px block and deduplicates clipId', () => {
  const calls: unknown[][] = [];
  const actions: WebClipTargetActions = {
    currentPageId: null,
    currentSectionId: 'sec-1',
    createPage: (sec, title) => { calls.push(['createPage', sec, title]); return 'pg-new'; },
    selectPage: (id) => { calls.push(['selectPage', id]); },
    addTextBlock: (pageId, x, y, html, opts) => {
      calls.push(['addTextBlock', pageId, x, y, html, opts]);
      return `blk-${calls.length}`;
    },
    notify: (msg) => { calls.push(['notify', msg]); },
  };
  const seen = new Set<string>();

  const first = ingestWebClip(
    {
      clipId: 'clip-123',
      url: 'https://example.com/doc?a=1',
      title: '<script>x</script>笔记',
      mode: 'article',
      excerpt: '这段正文开头摘要不应重复出现',
      html: '<p>正文</p><script>alert(1)</script>',
      tags: ['剪辑'],
      clippedAt: 1700000000000,
    },
    actions,
    { seenClipIds: seen },
  );

  assert.equal(first.ok, true);
  assert.equal(first.pageId, 'pg-new');
  assert.equal(first.blockIds.length, 1);
  const blockCall = calls.find((c) => c[0] === 'addTextBlock')!;
  const combinedHtml = blockCall[4] as string;
  const blockOpts = blockCall[5] as { width?: number };
  assert.equal(blockCall[1], 'pg-new');
  assert.equal(blockCall[2], 48);
  assert.equal(blockOpts.width, 820);
  assert.ok(!combinedHtml.includes('<script>'));
  assert.ok(combinedHtml.includes('callout-box'));
  assert.ok(combinedHtml.includes('<p>正文</p>'));
  assert.ok(!combinedHtml.includes('这段正文开头摘要不应重复出现'));

  const dup = ingestWebClip(
    { clipId: 'clip-123', url: 'https://example.com/doc?a=1', title: 'dup', mode: 'bookmark', clippedAt: 1700000001000 },
    actions,
    { seenClipIds: seen },
  );
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.blockIds.length, 0);
});

test('ingestWebClipAsync stores offline image assets in single block, supports region screenshots, and appends safely', async () => {
  const createdAssets: string[] = [];
  const addedImageBlocks: Array<{ pageId: string; y: number; name?: string }> = [];
  const addedTextBlocks: Array<{ pageId: string; y: number; html: string; width?: number }> = [];
  const actions: WebClipTargetActions = {
    currentPageId: 'pg-existing',
    currentSectionId: 'sec-1',
    sections: [{ id: 'sec-1', notebookId: 'nb-1' }],
    pages: [{ id: 'pg-existing', sectionId: 'sec-1' }],
    blocks: [{ pageId: 'pg-existing', y: 120, height: 200 }],
    createPage: () => 'pg-created',
    selectPage: () => {},
    addTextBlock: (pageId, _x, y, html = '', opts) => {
      addedTextBlocks.push({ pageId, y, html, width: opts?.width });
      return `txt-${addedTextBlocks.length}`;
    },
    addImageBlock: async (pageId, _x, y, _blob, name) => {
      addedImageBlocks.push({ pageId, y, name });
      return `img-${addedImageBlocks.length}`;
    },
    createImageAsset: async (_blob, _name) => {
      const id = `ast_${createdAssets.length + 1}`;
      createdAssets.push(id);
      return { id };
    },
  };

  const articleRes = await ingestWebClipAsync(
    {
      clipId: 'clip-art-1',
      url: 'https://mp.weixin.qq.com/s/test',
      title: '公众号测试文章',
      mode: 'article',
      html: '<p>图一：<img src="https://mmbiz.qpic.cn/1.png" alt="配图"></p>',
      assets: [{ url: 'https://mmbiz.qpic.cn/1.png', dataUrl: ONE_PIXEL_PNG_DATA_URL, alt: '配图' }],
      clippedAt: 1700000000000,
    },
    actions,
  );
  assert.equal(articleRes.ok, true);
  assert.equal(articleRes.pageId, 'pg-created');
  assert.equal(articleRes.blockIds.length, 1);
  assert.equal(articleRes.assetCount, 1);
  assert.equal(addedTextBlocks[0].width, 820);
  assert.ok(addedTextBlocks[0].html.includes('callout-box'));
  assert.ok(addedTextBlocks[0].html.includes('data-asset-id="ast_1"'));

  const regionRes = await ingestWebClipAsync(
    {
      clipId: 'clip-region-1',
      url: 'https://example.com/chart',
      title: '图表截图',
      mode: 'region',
      screenshotDataUrl: ONE_PIXEL_PNG_DATA_URL,
      appendToCurrentPage: true,
      clippedAt: 1700000000000,
    },
    actions,
  );
  assert.equal(regionRes.ok, true);
  assert.equal(regionRes.pageId, 'pg-existing');
  assert.equal(regionRes.assetCount, 1);
  assert.equal(addedImageBlocks.length, 0, 'region clip unifies into inline img when createImageAsset is provided');
  assert.equal(addedTextBlocks[1].pageId, 'pg-existing');
  assert.ok(addedTextBlocks[1].y > 320, 'appended clip places block below existing page blocks');
  assert.ok(addedTextBlocks[1].html.includes('data-asset-id="ast_2"'), 'region screenshot stored as inline img asset');
});

test('ingestWebClipAsync fails closed on locked sections and allows retry once unlocked', async () => {
  const seen = new Set<string>();
  const unlockedIds: string[] = [];
  const actions: WebClipTargetActions = {
    currentPageId: null,
    currentSectionId: 'sec-locked',
    sections: [{ id: 'sec-locked', notebookId: 'nb-1', lockHash: 'hash-123' }],
    unlockedIds,
    createPage: () => 'pg-after-unlock',
    selectPage: () => {},
    addTextBlock: () => 'blk-1',
  };

  const blocked = await ingestWebClipAsync(
    { clipId: 'clip-locked-1', url: 'https://example.com/a', title: '保密', mode: 'bookmark', targetSectionId: 'sec-locked', clippedAt: 1700000000000 },
    actions,
    { seenClipIds: seen },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.skippedReason, 'target-locked');
  assert.equal(seen.has('clip-locked-1'), false);

  unlockedIds.push('sec-locked');
  const retried = await ingestWebClipAsync(
    { clipId: 'clip-locked-1', url: 'https://example.com/a', title: '保密', mode: 'bookmark', targetSectionId: 'sec-locked', clippedAt: 1700000000000 },
    actions,
    { seenClipIds: seen },
  );
  assert.equal(retried.ok, true);
  assert.equal(retried.pageId, 'pg-after-unlock');
  assert.ok(dataUrlToImageBlob(ONE_PIXEL_PNG_DATA_URL) instanceof Blob);
});

test('web clip header keeps custom tags plain and does not duplicate bookmark descriptions', () => {
  const header = buildWebClipHeaderHtml({
    url: 'https://example.com/post',
    title: '标题',
    mode: 'article',
    tags: ['研究', '待读'],
    clippedAt: 1700000000000,
  });
  assert.match(header, /标签：#研究 #待读/);
  assert.doesNotMatch(header, /semantic-tag|data-semantic-tag/);
  assert.doesNotMatch(header, /<blockquote>/);
});

test('clipper validates the chosen notebook/section and keeps the frozen append target', () => {
  const created: string[] = [];
  const addedPages: string[] = [];
  const actions: WebClipTargetActions = {
    currentPageId: 'pg-current',
    currentSectionId: 'sec-1',
    sections: [
      { id: 'sec-1', notebookId: 'nb-1' },
      { id: 'sec-2', notebookId: 'nb-2' },
    ],
    pages: [
      { id: 'pg-current', sectionId: 'sec-1' },
      { id: 'pg-target', sectionId: 'sec-1' },
    ],
    blocks: [
      { pageId: 'pg-current', y: 0, height: 100 },
      { pageId: 'pg-target', y: 0, height: 100 },
    ],
    createPage: (sectionId) => {
      created.push(sectionId ?? 'undefined');
      return 'pg-new';
    },
    selectPage: () => {},
    addTextBlock: (pageId) => {
      addedPages.push(pageId);
      return 'blk-1';
    },
  };

  const frozen = ingestWebClip({
    url: 'https://example.com/append',
    title: '追加快照',
    mode: 'article',
    appendToCurrentPage: true,
    targetPageId: 'pg-target',
    clippedAt: 1700000000000,
  }, actions);
  assert.equal(frozen.ok, true);
  assert.equal(frozen.pageId, 'pg-target');
  assert.deepEqual(addedPages, ['pg-target']);

  const byNotebook = ingestWebClip({
    url: 'https://example.com/notebook',
    title: '笔记本目标',
    mode: 'article',
    targetNotebookId: 'nb-2',
    clippedAt: 1700000000000,
  }, actions);
  assert.equal(byNotebook.ok, true);
  assert.equal(byNotebook.pageId, 'pg-new');
  assert.deepEqual(created, ['sec-2']);

  const missing = ingestWebClip({
    url: 'https://example.com/missing',
    title: '失效目标',
    mode: 'article',
    targetSectionId: 'sec-deleted',
    clippedAt: 1700000000000,
  }, actions);
  assert.equal(missing.ok, false);
  assert.equal(missing.skippedReason, 'target-missing');
  assert.deepEqual(created, ['sec-2']);
});

test('clipper reports missing local images and re-checks locks after asynchronous asset work', async () => {
  let writable = true;
  let addedText = 0;
  const actions: WebClipTargetActions = {
    currentPageId: null,
    currentSectionId: 'sec-1',
    sections: [{ id: 'sec-1', notebookId: 'nb-1', lockHash: 'pw' }],
    unlockedIds: ['sec-1'],
    createPage: () => 'pg-1',
    selectPage: () => {},
    addTextBlock: () => {
      addedText += 1;
      return 'txt-1';
    },
    createImageAsset: async (blob, name) => {
      writable = false;
      if (name === 'bad') throw new Error('decode failed');
      return { id: `ast-${name}` };
    },
    checkWriteAllowed: () => (writable ? null : '目标分节已密码锁定'),
  };

  const partial = await ingestWebClipAsync({
    url: 'https://example.com/images',
    title: '图片缺失',
    mode: 'article',
    html: '<p><img src="https://example.com/good.png"><img src="https://example.com/bad.png"></p>',
    assets: [
      { url: 'https://example.com/good.png', dataUrl: ONE_PIXEL_PNG_DATA_URL, alt: 'good' },
      { url: 'https://example.com/bad.png', dataUrl: ONE_PIXEL_PNG_DATA_URL, alt: 'bad' },
    ],
    clippedAt: 1700000000000,
  }, { ...actions, unlockedIds: ['sec-1'], checkWriteAllowed: undefined });
  assert.equal(partial.ok, true);
  assert.equal(partial.assetCount, 1);
  assert.equal(partial.missingAssetCount, 1);

  writable = true;
  addedText = 0;
  const seen = new Set<string>();
  const relocked = await ingestWebClipAsync({
    url: 'https://example.com/relock',
    title: '等待图片时重新上锁',
    mode: 'article',
    html: '<p><img src="https://example.com/good.png"></p>',
    assets: [{ url: 'https://example.com/good.png', dataUrl: ONE_PIXEL_PNG_DATA_URL, alt: 'good' }],
    clipId: 'clip-relocked',
    clippedAt: 1700000000000,
  }, actions, { seenClipIds: seen });
  assert.equal(relocked.ok, false);
  assert.equal(relocked.skippedReason, 'target-locked');
  assert.equal(addedText, 0);
  assert.equal(seen.has('clip-relocked'), false);
});

test('clipper rolls back a partial region clip and never marks a failed write as completed', async () => {
  const deleted: string[] = [];
  const seen = new Set<string>();
  const actions: WebClipTargetActions = {
    currentPageId: null,
    currentSectionId: 'sec-1',
    sections: [{ id: 'sec-1', notebookId: 'nb-1' }],
    createPage: () => 'pg-region',
    selectPage: () => {},
    addTextBlock: () => 'header-1',
    addImageBlock: async () => '',
    deleteBlocks: (ids) => { deleted.push(...ids); },
  };
  const region = await ingestWebClipAsync({
    url: 'https://example.com/chart',
    title: '截图写入失败',
    mode: 'region',
    clipId: 'clip-region-fail',
    screenshotDataUrl: ONE_PIXEL_PNG_DATA_URL,
    clippedAt: 1700000000000,
  }, actions, { seenClipIds: seen });
  assert.equal(region.ok, false);
  assert.deepEqual(deleted, ['header-1']);
  assert.equal(seen.has('clip-region-fail'), false);

  const failedText = ingestWebClip({
    url: 'https://example.com/text-fail',
    title: '文本块失败',
    mode: 'article',
    clipId: 'clip-text-fail',
    html: '<p>正文</p>',
    clippedAt: 1700000000000,
  }, { ...actions, addTextBlock: () => '' }, { seenClipIds: seen });
  assert.equal(failedText.ok, false);
  assert.equal(seen.has('clip-text-fail'), false);
});

test('region screenshot uses the measured header height instead of a fixed offset', async () => {
  let imageY = -1;
  const actions: WebClipTargetActions = {
    currentPageId: null,
    currentSectionId: 'sec-1',
    sections: [{ id: 'sec-1', notebookId: 'nb-1' }],
    createPage: () => 'pg-region-measured',
    selectPage: () => {},
    addTextBlock: () => 'header-measured',
    getBlockHeight: (blockId) => blockId === 'header-measured' ? 132 : null,
    addImageBlock: async (_pageId, _x, y) => {
      imageY = y;
      return 'image-measured';
    },
  };
  const result = await ingestWebClipAsync({
    url: 'https://example.com/graph',
    title: '测量高度截图',
    mode: 'region',
    screenshotDataUrl: ONE_PIXEL_PNG_DATA_URL,
    clippedAt: 1700000000000,
  }, actions);
  assert.equal(result.ok, true);
  assert.equal(imageY, 48 + 132 + 24);
});

test('full-page screenshot stores multiple pages as ordered inline image assets in a 1080px block', async () => {
  const createdAssets: string[] = [];
  const addedHtmls: string[] = [];
  const addedWidths: Array<number | undefined> = [];
  const actions: WebClipTargetActions = {
    currentPageId: null,
    currentSectionId: 'sec-1',
    sections: [{ id: 'sec-1', notebookId: 'nb-1' }],
    createPage: () => 'pg-fullpage',
    selectPage: () => {},
    createImageAsset: async (_blob, name) => {
      const id = `ast_fp_${createdAssets.length + 1}`;
      createdAssets.push(`${id}:${name}`);
      return { id };
    },
    addTextBlock: (_pageId, _x, _y, html, opts) => {
      addedHtmls.push(html ?? '');
      addedWidths.push(opts?.width);
      return 'blk-fullpage';
    },
  };
  const result = await ingestWebClipAsync({
    clipId: 'clip-fp-1',
    url: 'https://example.com/long-article',
    title: '长网页整页截图',
    mode: 'full-page',
    assets: [
      { url: 'xingyue-fullpage-page-1', mime: 'image/png', dataUrl: ONE_PIXEL_PNG_DATA_URL, alt: '长网页整页截图（第 1/2 页）' },
      { url: 'xingyue-fullpage-page-2', mime: 'image/png', dataUrl: ONE_PIXEL_PNG_DATA_URL, alt: '长网页整页截图（第 2/2 页）' },
    ],
    clippedAt: 1700000000000,
  }, actions);
  assert.equal(result.ok, true);
  assert.equal(result.assetCount, 2);
  assert.equal(createdAssets.length, 2);
  assert.equal(addedHtmls.length, 1);
  assert.equal(addedWidths[0], 1080);
  const addedHtml = addedHtmls[0] ?? '';
  assert.ok(addedHtml.includes('模式：整页截图'));
  assert.ok(addedHtml.includes('data-asset-id="ast_fp_1"'));
  assert.ok(addedHtml.includes('data-asset-id="ast_fp_2"'));
});

test('__web_clip_default__ auto-creates web clip section, heals stale notebook id, and respects locked web clip section', async () => {
  const createdPages: Array<string | undefined> = [];
  const ensuredFor: Array<string | undefined> = [];
  let locked = false;

  const actions: WebClipTargetActions = {
    currentPageId: null,
    currentSectionId: 'sec-1',
    sections: [{ id: 'sec-1', notebookId: 'nb-1' }],
    unlockedIds: [],
    ensureClipSection: (preferredNotebookId) => {
      ensuredFor.push(preferredNotebookId);
      return locked
        ? { id: 'sec-web-clip', notebookId: 'nb-1', lockHash: 'pw-hash' }
        : { id: 'sec-web-clip', notebookId: 'nb-1' };
    },
    createPage: (sectionId) => {
      createdPages.push(sectionId);
      return 'pg-web-clip';
    },
    selectPage: () => {},
    addTextBlock: () => 'blk-wc',
  };

  const created = await ingestWebClipAsync({
    clipId: 'clip-auto-sec-1',
    url: 'https://example.com/auto',
    title: '自动建分区',
    mode: 'article',
    html: '<p>正文</p>',
    targetNotebookId: 'nb-deleted',
    targetSectionId: WEB_CLIP_DEFAULT_SECTION,
    clippedAt: 1700000000000,
  }, actions);
  assert.equal(created.ok, true);
  assert.deepEqual(ensuredFor, ['nb-deleted']);
  assert.deepEqual(createdPages, ['sec-web-clip']);

  locked = true;
  const blocked = await ingestWebClipAsync({
    clipId: 'clip-auto-sec-locked',
    url: 'https://example.com/locked',
    title: '锁定剪辑分区',
    mode: 'article',
    html: '<p>正文</p>',
    targetSectionId: WEB_CLIP_DEFAULT_SECTION,
    clippedAt: 1700000000000,
  }, actions);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.skippedReason, 'target-locked');
  assert.deepEqual(createdPages, ['sec-web-clip']);
});
