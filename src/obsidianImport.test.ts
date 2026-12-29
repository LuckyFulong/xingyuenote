import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractInlineObsidianTags,
  formatObsidianLinkLabel,
  lookupWikilinkTarget,
  parseObsidianImageSize,
  preprocessObsidianMarkdown,
  protectMarkdownCode,
  restoreObsidianCommentTokens,
  rewriteObsidianWikilinks,
  sanitizeCanvasExternalUrl,
  scanBalancedMarkdownLinks,
  splitObsidianLinkInner,
  stripObsidianFragment,
} from './obsidianHelpers.ts';
import { markdownToHtml } from './markdownImport.ts';
import { parseYamlFrontmatter } from './exportHelpers.ts';
import { parseObsidianCanvasJson } from './obsidianCanvasImport.ts';
import { readZipEntries } from './zip.ts';

test('parseObsidianCanvasJson normalizes coordinates and maps color presets', () => {
  const raw = JSON.stringify({
    nodes: [
      { id: 'g1', type: 'group', x: -200, y: -100, width: 600, height: 300, label: '核心思路', color: '5' },
      { id: 'n1', type: 'text', x: -160, y: -40, width: 280, height: 140, text: '第一张卡片', color: '3' },
      { id: 'n2', type: 'link', x: 160, y: -40, width: 260, height: 90, url: 'https://example.com', color: '4' },
      { id: 'n3', type: 'file', x: 160, y: 80, width: 260, height: 120, file: 'notes/demo.md' },
    ],
    edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2', label: '推导出', color: '4' }],
  });

  const parsed = parseObsidianCanvasJson(raw);
  assert.equal(parsed.edgeCount, 1);
  assert.equal(parsed.blocks.length, 4);
  assert.equal(parsed.blocks[0].x, 48);
  assert.equal(parsed.blocks[0].y, 36);
  assert.equal(parsed.blocks[0].bg, 'accent');
  assert.equal(parsed.blocks[1].bg, 'note');
  assert.equal(parsed.blocks[2].kind, 'link');
  assert.equal(parsed.blocks[2].bg, 'mint');
  assert.equal(parsed.blocks[3].kind, 'file');
  assert.equal(parsed.blocks[3].file, 'notes/demo.md');
  assert.equal(parsed.blocks[3].bg, 'card');
  assert.equal(parsed.edges.length, 1);
  assert.equal(parsed.edges[0].fromNode, 'n1');
  assert.equal(parsed.edges[0].toNode, 'n2');
  assert.equal(parsed.edges[0].fromSide, 'right');
  assert.equal(parsed.edges[0].toSide, 'left');
  assert.equal(parsed.edges[0].label, '推导出');
  assert.equal(parsed.edges[0].color, '#2e9e62');
  assert.equal(parsed.edges[0].endArrow, true);
  assert.equal(parsed.edges[0].startArrow, false);
});

test('extractInlineObsidianTags ignores code blocks, inline code, headings, and URLs', () => {
  const md = [
    '# Heading Should Not Match',
    '正文包含 #项目/研发 和 #待办，还有 https://example.com/#anchor',
    '行内代码 `#notATag` 也要忽略',
    '```js',
    'const x = "#codeTag";',
    '```',
  ].join('\n');

  const tags = extractInlineObsidianTags(md);
  assert.deepEqual(tags, ['项目/研发', '待办']);
});

test('parseObsidianImageSize distinguishes numeric widths from alt labels', () => {
  assert.deepEqual(parseObsidianImageSize('400'), { width: 400, height: undefined });
  assert.deepEqual(parseObsidianImageSize('320x240'), { width: 320, height: 240 });
  assert.deepEqual(parseObsidianImageSize('架构图'), { alt: '架构图' });
  assert.deepEqual(parseObsidianImageSize(''), {});
});

test('preprocessObsidianMarkdown preserves folded callout marker, extracts LaTeX, and degrades %% comments losslessly', () => {
  const res = preprocessObsidianMarkdown([
    '> [!tip]- 技巧标题',
    '> 内容',
    '',
    '%%',
    '多行草稿备注',
    '%%',
    '',
    '正文 %%行内草稿%% 继续',
    '',
    '```python',
    '%%time',
    'x = arr[[0]]',
    '```',
    '',
    '行内代码 `%%keep%%` 不变',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '能量公式 $a+b$，价格 $10',
  ].join('\n'));
  assert.ok(res.body.includes('> [!tip]- 技巧标题'));
  assert.equal(res.equations.length, 2);
  assert.ok(res.equations[0].html.includes('data-align="center"'));
  assert.ok(res.equations[1].html.includes('data-align="inline"'));
  assert.ok(res.body.includes('$10'));
  // Lossless comments
  assert.equal(res.comments.length, 2);
  assert.ok(res.comments[0].html.includes('class="toggle-box"'));
  assert.ok(res.comments[0].html.includes('data-collapsed="true"'));
  assert.ok(res.comments[0].html.includes('多行草稿备注'));
  assert.ok(res.comments[1].html.includes('（注释：行内草稿）'));
  // Code blocks untouched
  assert.ok(res.body.includes('%%time'));
  assert.ok(res.body.includes('`%%keep%%`'));
});

test('markdownToHtml maps all Obsidian Callout types via ACL and turns folded `-` into collapsed toggle-box', () => {
  const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const html = decode(markdownToHtml([
    '> [!info] 背景',
    '> 补充信息',
    '',
    '> [!danger] 严禁操作',
    '> 会删除数据',
    '',
    '> [!success]',
    '> 全部通过',
    '',
    '> [!question]- 思考题',
    '> 答案在这里',
    '',
    '> [!custom-box] 自定义标题',
    '> 兜底内容',
  ].join('\n')));
  assert.ok(html.includes('data-callout="info"') && html.includes('背景'), html);
  assert.ok(html.includes('data-callout="important"') && html.includes('严禁操作'), html);
  assert.ok(html.includes('data-callout="tip"') && html.includes('已完成'), html);
  assert.ok(html.includes('class="toggle-box"') && html.includes('data-collapsed="true"') && html.includes('思考题'), html);
  assert.ok(html.includes('data-callout="info"') && html.includes('自定义标题'), html);
  assert.ok(!html.includes('[!'), html);
});

test('protectMarkdownCode shields fenced and inline code from wikilink rewrites', () => {
  const src = '参考 [[A]]，代码 `arr[[0]]` 和\n```js\nconst x = [[1, 2]];\n```';
  const guard = protectMarkdownCode(src);
  const replaced = guard.text.replace(/\[\[([^\]]+)\]\]/g, 'LINK:$1');
  const finalOut = guard.restore(replaced);
  assert.equal(finalOut, '参考 LINK:A，代码 `arr[[0]]` 和\n```js\nconst x = [[1, 2]];\n```');
});

test('lookupWikilinkTarget resolves relative ../ paths and multi-extension targets', () => {
  const index = new Map([
    ['work/01_arch', { pageId: 'p-arch', title: '01_arch' }],
    ['notes/sub/sibling', { pageId: 'p-sib', title: 'Sibling' }],
    ['design', { pageId: 'p-design', title: 'Design' }],
  ]);
  assert.equal(lookupWikilinkTarget('../../work/01_arch.md', index, 'notes/sub')?.pageId, 'p-arch');
  assert.equal(lookupWikilinkTarget('./sibling', index, 'notes/sub')?.pageId, 'p-sib');
  assert.equal(lookupWikilinkTarget('design.canvas#node', index, 'other')?.pageId, 'p-design');
});

test('parseYamlFrontmatter supports singular tag/alias and created/date timestamps', () => {
  const fm = parseYamlFrontmatter('---\ntitle: 笔记\ntag: 科研\nalias: NoteA\ncreated: 2024-05-06 12:30:00\n---\n正文');
  assert.equal(fm.title, '笔记');
  assert.deepEqual(fm.tags, ['科研']);
  assert.deepEqual(fm.aliases, ['NoteA']);
  assert.ok(typeof fm.createdAt === 'number' && fm.createdAt > 0);
  const dt = new Date(fm.createdAt!);
  assert.equal(dt.getFullYear(), 2024);
  assert.equal(dt.getMonth(), 4);
  assert.equal(dt.getDate(), 6);
});

test('rewriteObsidianWikilinks resolves matched pages and leaves unknown links as readable text', () => {
  const index = new Map([
    ['周报', { pageId: 'p-1', title: '周报' }],
    ['work/roadmap', { pageId: 'p-2', title: 'Roadmap' }],
  ]);
  const out = rewriteObsidianWikilinks('参考 [[周报]]、[[work/roadmap|路线图]] 和 [[不存在页面|占位文本]]', index);
  assert.equal(out.resolvedCount, 2);
  assert.equal(out.tokens.length, 2);
  assert.ok(out.tokens[0].html.includes('data-page-id="p-1"'));
  assert.ok(out.tokens[1].html.includes('>路线图</a>'));
  assert.ok(out.text.includes('占位文本'));
});

test('parseYamlFrontmatter parses aliases alongside tags and title', () => {
  const fm = parseYamlFrontmatter('---\ntitle: 架构文档\naliases:\n  - Arch\n  - 系统架构\ntags: [设计, #后端]\n---\n正文');
  assert.equal(fm.title, '架构文档');
  assert.deepEqual(fm.aliases, ['Arch', '系统架构']);
  assert.deepEqual(fm.tags, ['设计', '后端']);
});

test('stripObsidianFragment removes #height, #page and query fragments cleanly', () => {
  assert.equal(stripObsidianFragment('file-20251015142213702.pdf#height=800'), 'file-20251015142213702.pdf');
  assert.equal(stripObsidianFragment('Zot/04-会议交流/report.pdf#page=3&height=600'), 'Zot/04-会议交流/report.pdf');
  assert.equal(stripObsidianFragment('notes/slide.pptx?v=2#4'), 'notes/slide.pptx');
});

test('splitObsidianLinkInner and rewriteObsidianWikilinks handle escaped table pipes and $ characters safely', () => {
  assert.deepEqual(splitObsidianLinkInner('项目A\\|A项目'), { target: '项目A', alias: 'A项目' });
  assert.deepEqual(splitObsidianLinkInner('预算$&决算|2026预算$&决算'), { target: '预算$&决算', alias: '2026预算$&决算' });

  const index = new Map([
    ['项目a', { pageId: 'p-a', title: '项目A' }],
    ['预算$&决算', { pageId: 'p-b', title: '预算$&决算' }],
  ]);
  const out = rewriteObsidianWikilinks('表格 | [[项目A\\|A项目]] | [[预算$&决算|2026$&决算]] | 后文', index);
  assert.equal(out.resolvedCount, 2);
  assert.ok(out.tokens[0].html.includes('data-page-id="p-a"') && out.tokens[0].html.includes('>A项目</a>'));
  assert.ok(out.tokens[1].html.includes('data-page-id="p-b"') && out.tokens[1].html.includes('>2026$&amp;决算</a>'));
  assert.ok(!out.text.includes('后文后文'));
});

test('restoreObsidianCommentTokens unwraps block-level toggle-box without leaving illegal <p><div> nesting', () => {
  const blockHtml = '<div class="toggle-box" data-toggle="true" data-collapsed="true"><div class="toggle-content"><p>备注</p></div></div>';
  const inlineHtml = '<span style="color:#8b949e">（注释：行内）</span>';
  const restored = restoreObsidianCommentTokens(
    '<p>MYNOTECOMMENTTOKEN0END</p><p>正文 MYNOTECOMMENTTOKEN1END 结束</p>',
    [
      { token: 'MYNOTECOMMENTTOKEN0END', html: blockHtml },
      { token: 'MYNOTECOMMENTTOKEN1END', html: inlineHtml },
    ],
  );
  assert.ok(!restored.includes('<p><div'), restored);
  assert.ok(restored.startsWith('<div class="toggle-box"'), restored);
  assert.ok(restored.includes('<p>正文 <span style="color:#8b949e">（注释：行内）</span> 结束</p>'), restored);
});

test('sanitizeCanvasExternalUrl allows only http/https/mailto and blocks javascript: URLs', () => {
  assert.equal(sanitizeCanvasExternalUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');
  assert.equal(sanitizeCanvasExternalUrl('http://docs.local/spec'), 'http://docs.local/spec');
  assert.equal(sanitizeCanvasExternalUrl('mailto:team@example.com'), 'mailto:team@example.com');
  assert.equal(sanitizeCanvasExternalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeCanvasExternalUrl('  JaVaScRiPt:alert(document.cookie)'), null);
  assert.equal(sanitizeCanvasExternalUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeCanvasExternalUrl('vbscript:msgbox(1)'), null);
});

test('scanBalancedMarkdownLinks handles parentheses inside image and attachment filenames', () => {
  const md = '配图：![示意图](assets/image_(1).png) 以及附件 [规范](docs/report_(v2)_(final).pdf)';
  const imgs = scanBalancedMarkdownLinks(md, true);
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].label, '示意图');
  assert.equal(imgs[0].href, 'assets/image_(1).png');

  const links = scanBalancedMarkdownLinks(md, false);
  assert.equal(links.length, 1);
  assert.equal(links[0].label, '规范');
  assert.equal(links[0].href, 'docs/report_(v2)_(final).pdf');
});

test('lookupWikilinkTarget disambiguates duplicate basenames by relative dir and path suffix', () => {
  const index = new Map([
    ['projecta/readme', { pageId: 'p-a', title: 'README' }],
    ['readme', { pageId: 'p-a', title: 'README' }],
    ['projectb/sub/readme', { pageId: 'p-b', title: 'README' }],
  ]);
  assert.equal(lookupWikilinkTarget('Sub/README', index, 'Other')?.pageId, 'p-b');
  assert.equal(lookupWikilinkTarget('README', index, 'ProjectB/Sub')?.pageId, 'p-b');
  assert.equal(lookupWikilinkTarget('README', index, 'ProjectA')?.pageId, 'p-a');
});

test('formatObsidianLinkLabel and rewriteObsidianWikilinks preserve #section heading when unaliased', () => {
  assert.equal(formatObsidianLinkLabel('设计文档#核心架构'), '设计文档 § 核心架构');
  assert.equal(formatObsidianLinkLabel('设计文档#核心架构', '架构速览'), '架构速览');
  assert.equal(formatObsidianLinkLabel('设计文档#^block-id'), '设计文档');

  const index = new Map([['设计文档', { pageId: 'p-doc', title: '设计文档' }]]);
  const out = rewriteObsidianWikilinks('详见 [[设计文档#核心架构]] 与 [[设计文档#核心架构|自定义]]', index);
  assert.equal(out.resolvedCount, 2);
  assert.ok(out.tokens[0].html.includes('>设计文档 § 核心架构</a>'), out.tokens[0].html);
  assert.ok(out.tokens[1].html.includes('>自定义</a>'), out.tokens[1].html);
});

test('readZipEntries reports explicit ZIP64 error instead of corrupt central directory when ZIP64 locator is truncated', async () => {
  // Minimal EOCD with 0xFFFF sentinel + ZIP64 EOCD Locator signature pointing past EOF
  const buf = new Uint8Array(42);
  const dv = new DataView(buf.buffer);
  // ZIP64 EOCD Locator at offset 0 (20 bytes)
  dv.setUint32(0, 0x07064b50, true);
  dv.setUint32(8, 999999, true); // invalid offset
  // Standard EOCD at offset 20 (22 bytes)
  dv.setUint32(20, 0x06054b50, true);
  dv.setUint16(20 + 10, 0xffff, true);
  dv.setUint32(20 + 12, 0xffffffff, true);
  dv.setUint32(20 + 16, 0xffffffff, true);
  await assert.rejects(() => readZipEntries(buf.buffer), /ZIP64/i);
});
