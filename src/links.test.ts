import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInternalLinkHref, parseInternalLinkHref, safeLinkHref, textToHtml } from './editor.ts';
import { makeInternalLink, renameInternalLinks } from './links.ts';

test('parseInternalLinkHref parses hash internal links', () => {
  assert.deepEqual(
    parseInternalLinkHref('#page/p_1/block/b_2/anchor/paragraph-abc'),
    { pageId: 'p_1', blockId: 'b_2', anchorId: 'paragraph-abc' },
  );
  assert.deepEqual(
    parseInternalLinkHref('#page/p_1/block/b_2'),
    { pageId: 'p_1', blockId: 'b_2' },
  );
  assert.deepEqual(
    parseInternalLinkHref('#page/p_1'),
    { pageId: 'p_1' },
  );
  assert.equal(parseInternalLinkHref('https://example.com'), null);
});

test('buildInternalLinkHref preserves page, block, and paragraph anchor', () => {
  assert.equal(buildInternalLinkHref('p_1'), '#page/p_1');
  assert.equal(buildInternalLinkHref('p_1', 'b_2'), '#page/p_1/block/b_2');
  assert.equal(buildInternalLinkHref('p_1', 'b_2', 'paragraph-1'), '#page/p_1/block/b_2/anchor/paragraph-1');
});

test('safeLinkHref accepts https and rejects javascript links', () => {
  assert.equal(safeLinkHref('https://example.com'), 'https://example.com');
  assert.equal(safeLinkHref('javascript:alert(1)'), null);
});

test('textToHtml converts pasted plain-text paragraph links and external links', () => {
  const internalRes = textToHtml('参考 #page/p_1/block/b_2/anchor/paragraph-77。');
  assert.equal(internalRes.hasLink, true);
  assert.match(internalRes.html, /class="internal-link"/);
  assert.match(internalRes.html, /data-page-id="p_1"/);
  assert.match(internalRes.html, /data-block-id="b_2"/);
  assert.match(internalRes.html, /data-anchor-id="paragraph-77"/);
  assert.match(internalRes.html, /href="#page\/p_1\/block\/b_2\/anchor\/paragraph-77"/);
  assert.ok(internalRes.html.endsWith('。'));

  const externalRes = textToHtml('访问 https://example.com，谢谢');
  assert.equal(externalRes.hasLink, true);
  assert.match(externalRes.html, /class="external-link"/);
  assert.match(externalRes.html, /href="https:\/\/example\.com"/);
  assert.ok(externalRes.html.endsWith('，谢谢'));
});

test('renameInternalLinks updates page links without overwriting paragraph link text', () => {
  const pageLink = makeInternalLink('p_1', '旧标题');
  const paraLink = makeInternalLink('p_1', '关键段落摘录', { blockId: 'b_2', anchorId: 'paragraph-1' });
  const updated = renameInternalLinks(`<p>${pageLink} / ${paraLink}</p>`, 'p_1', '新标题');
  assert.match(updated, />新标题<\/a>/);
  assert.match(updated, />关键段落摘录<\/a>/);
});
