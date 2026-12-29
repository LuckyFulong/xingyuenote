import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendPasteSource,
  buildPasteSourceHtml,
  extractSourceUrlFromHtml,
  normalizePastedSourceUrl,
  stripClipboardHtmlHeader,
} from './pasteSource.ts';

test('extracts CF_HTML SourceURL and builds a OneNote-style source line', () => {
  const html = [
    'Version:0.9',
    'StartHTML:0000000105',
    'EndHTML:0000000400',
    'StartFragment:0000000141',
    'EndFragment:0000000360',
    'SourceURL:https://baijiahao.baidu.com/s?id=1884818978375129577&wfr=spider&for=pc',
    '<html><body><!--StartFragment--><p>正文</p><!--EndFragment--></body></html>',
  ].join('\r\n');
  const url = extractSourceUrlFromHtml(html);
  assert.equal(url, 'https://baijiahao.baidu.com/s?id=1884818978375129577&wfr=spider&for=pc');

  const output = appendPasteSource('<p>正文</p>', url);
  assert.match(output, /^<p>正文<\/p><p class="paste-source">来自 &lt;<a /);
  assert.match(output, /href="https:\/\/baijiahao\.baidu\.com\/s\?id=1884818978375129577&amp;wfr=spider&amp;for=pc"/);
  assert.match(output, />https:\/\/baijiahao\.baidu\.com\/s\?id=1884818978375129577&amp;wfr=spider&amp;for=pc<\/a>&gt;<\/p>$/);
  assert.equal(stripClipboardHtmlHeader(html), '<p>正文</p>');
  assert.equal(stripClipboardHtmlHeader('<!--StartFragment--><p>正文</p><!--EndFragment-->'), '<p>正文</p>');
});

test('source URL parsing rejects unsafe values and the current app origin', () => {
  assert.equal(normalizePastedSourceUrl('javascript:alert(1)'), null);
  assert.equal(normalizePastedSourceUrl('file:///C:/secret.html'), null);
  assert.equal(normalizePastedSourceUrl('about:blank'), null);
  assert.equal(normalizePastedSourceUrl('https://example.com/page', 'https://example.com'), null);
  assert.equal(normalizePastedSourceUrl('<https://example.com/page>'), 'https://example.com/page');
  assert.equal(normalizePastedSourceUrl('https%3A%2F%2Fexample.com%2Fpage'), 'https://example.com/page');
  assert.equal(extractSourceUrlFromHtml('<p>no source header</p>'), null);
});

test('buildPasteSourceHtml escapes markup and ignores empty URLs', () => {
  assert.equal(buildPasteSourceHtml(''), '');
  const escaped = buildPasteSourceHtml('https://example.com/?q="><script>');
  assert.match(escaped, /href="https:\/\/example\.com\/\?q=%22%3E%3Cscript%3E"/);
  assert.doesNotMatch(escaped, /<script>/);
  assert.match(buildPasteSourceHtml('https://example.com/?q=1&x=2'), /href="https:\/\/example\.com\/\?q=1&amp;x=2"/);
});
