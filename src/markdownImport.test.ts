import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { extractTitleAndHtmlFromMarkdown, looksLikeMarkdown, markdownToHtml } from './markdownImport.ts';

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

test('markdownToHtml keeps loose nested ordered + unordered lists in one <ol>', () => {
  const md = [
    '查看这两个信息的官方网址如下：',
    '',
    '1. **查看 Google 付款资料（国家/地区）：**',
    '',
    '   - 网址：https://pay.google.com',
    '   - 查看方式：登录后点击“设置”。',
    '',
    '2. **查看 Google 账号关联地区：**',
    '',
    '   - 网址：https://policies.google.com/country-association-form',
    '   - 查看方式：登录后直接显示。',
  ].join('\n');

  const html = decodeEntities(markdownToHtml(md));
  assert.equal((html.match(/<ol\b/g) ?? []).length, 1, 'should render a single <ol>, not reset to 1');
  assert.ok(html.includes('<li><strong>查看 Google 付款资料（国家/地区）：</strong><ul>'));
  assert.ok(html.includes('<li><strong>查看 Google 账号关联地区：</strong><ul>'));
  assert.ok(html.includes('<a class="external-link" href="https://pay.google.com"'));
  assert.ok(html.includes('<a class="external-link" href="https://policies.google.com/country-association-form"'));
});

test('markdownToHtml preserves non-1 starting number and paren markers on ordered lists', () => {
  const html = decodeEntities(markdownToHtml('3. 第三项\n\n4. 第四项'));
  assert.ok(html.startsWith('<ol start="3">'), `expected <ol start="3">, got: ${html}`);

  const parenHtml = decodeEntities(markdownToHtml('2) 乙\n3) 丙'));
  assert.ok(parenHtml.startsWith('<ol start="2">'), `expected <ol start="2">, got: ${parenHtml}`);
});

test('markdownToHtml supports angle-bracket autolinks without double-wrapping', () => {
  const html = decodeEntities(markdownToHtml('详见 <https://example.com/a> 和 [官方](https://example.com/b)'));
  assert.equal((html.match(/<a class="external-link"/g) ?? []).length, 2);
  assert.ok(html.includes('href="https://example.com/a"'));
  assert.ok(html.includes('href="https://example.com/b"'));
});

test('looksLikeMarkdown accurately distinguishes Markdown source from plain prose', () => {
  assert.equal(looksLikeMarkdown('## 标题\n正文内容'), true);
  assert.equal(looksLikeMarkdown('| A | B |\n| --- | --- |\n| 1 | 2 |'), true);
  assert.equal(looksLikeMarkdown('```ts\nconst a = 1;\n```'), true);
  assert.equal(looksLikeMarkdown('- [ ] 待办事项'), true);
  assert.equal(looksLikeMarkdown('参考 [星月笔记](https://example.com)'), true);
  assert.equal(looksLikeMarkdown('1. **第一项**\n2. **第二项**'), true);
  assert.equal(looksLikeMarkdown('- 条目一\n- 条目二\n含 `code` 说明'), true);

  assert.equal(looksLikeMarkdown(''), false);
  assert.equal(looksLikeMarkdown('你好'), false);
  assert.equal(looksLikeMarkdown('https://example.com/page'), false);
  assert.equal(looksLikeMarkdown('这是一段普通的中文笔记内容，没有任何 Markdown 语法。'), false);
});

test('extractTitleAndHtmlFromMarkdown pulls leading H1 into title', () => {
  const res = extractTitleAndHtmlFromMarkdown('# 周会纪要\n\n- 确认进度');
  assert.equal(res.title, '周会纪要');
  const decoded = decodeEntities(res.html);
  assert.ok(!decoded.includes('<h1>'));
  assert.ok(decoded.includes('<ul><li>确认进度</li></ul>'));
});

test('editor sanitizeHtml preserves valid positive start attribute on <ol>', () => {
  const editorSrc = fs.readFileSync(new URL('./editor.ts', import.meta.url), 'utf8');
  assert.match(editorSrc, /child\.tagName === 'OL' && attr\.name === 'start' && \/\^\[1-9\]\\d\*\$\/\.test\(attr\.value\)/);
});

test('export.ts print styles allow tall blocks to flow and prevent title-only blank page 1', () => {
  const exportSrc = fs.readFileSync(new URL('./export.ts', import.meta.url), 'utf8');
  assert.match(exportSrc, /\.page-title-band\s*\{[\s\S]*?break-after:\s*avoid;/);
  assert.match(exportSrc, /\.block\s*\{[\s\S]*?break-inside:\s*auto\s*!important;/);
  assert.match(exportSrc, /\.prose thead\s*\{\s*display:\s*table-header-group;\s*\}/);
  assert.match(exportSrc, /addEventListener\('afterprint'/);
});

test('markdownToHtml converts block $$...$$ (centered) and inline $...$ while keeping currency literal', () => {
  const html = decodeEntities(markdownToHtml('$$\nE = mc^2\n$$\n\n能量 $a+b$，价格 $10 与 `\$c$`'));
  assert.ok(html.includes('data-align="center"'), html);
  assert.ok(html.includes('data-latex="E = mc^2"'), html);
  assert.ok(html.includes('data-latex="a+b"'), html);
  assert.ok(html.includes('$10'), html);
  assert.ok(!html.includes('data-latex="c"'), html);
});

test('markdownToHtml renders remote image host syntax ![](https://...) and Obsidian width as <img>', () => {
  const ossUrl = 'https://krflonne.oss-cn-beijing.aliyuncs.com/img/%E5%BE%AE%E4%BF%A1%E5%9B%BE%E7%89%87_20240118093131_1754214359104.jpg';
  const html = decodeEntities(markdownToHtml(`2020年8月25日，我收到印象笔记啦！哈哈哈 ![](${ossUrl})\n\n![配图|360](https://example.com/a.png)`));
  assert.ok(html.includes(`<img class="inline-image" src="${ossUrl}"`), html);
  assert.ok(!html.includes('![]('), html);
  assert.ok(html.includes('width:360px;max-width:100%'), html);
  assert.ok(html.includes('alt="配图"'), html);
});
