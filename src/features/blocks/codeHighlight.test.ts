import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_LANGUAGE_META,
  getCodeLanguageMeta,
  normalizeCodeLang,
  renderHighlightedCodeHtml,
  tokenizeCode,
} from './codeHighlight.ts';

test('codeHighlight normalizes aliases and exposes all 8 built-in languages', () => {
  assert.equal(CODE_LANGUAGE_META.length, 8);
  assert.equal(normalizeCodeLang(''), 'plaintext');
  assert.equal(normalizeCodeLang('text'), 'plaintext');
  assert.equal(normalizeCodeLang('js'), 'typescript');
  assert.equal(normalizeCodeLang('TSX'), 'typescript');
  assert.equal(normalizeCodeLang('py'), 'python');
  assert.equal(normalizeCodeLang('svg'), 'html');
  assert.equal(normalizeCodeLang('sh'), 'bash');
  assert.equal(getCodeLanguageMeta('plaintext').short, '');
  assert.equal(getCodeLanguageMeta('typescript').short, 'TS / JS');
  assert.equal(getCodeLanguageMeta('sql').dot, '#8b5cf6');
});

test('codeHighlight leaves plaintext uncolored and escapes HTML safely', () => {
  assert.deepEqual(tokenizeCode('const x = 1; <script>', 'plaintext'), []);
  const html = renderHighlightedCodeHtml('<script>alert("x")</script> & ok', 'plaintext');
  assert.equal(html, '&lt;script&gt;alert("x")&lt;/script&gt; &amp; ok');
});

test('codeHighlight produces non-overlapping tokens across all 7 colored languages', () => {
  const samples: Record<string, string> = {
    typescript: '// note\nexport async function run(id: string): Promise<number> {\n  return 42;\n}',
    python: '# note\n@cache\ndef f(x: int) -> str:\n    return "ok"',
    html: '<!-- comment -->\n<div class="box" data-id="1">hi</div>',
    css: '/* css */\n.card { --bg: #fff; color: var(--bg); padding: 12px; }',
    json: '{\n  "name": "xingyuenote",\n  "count": 3,\n  "active": true\n}',
    sql: '-- query\nSELECT id, COUNT(id) FROM pages WHERE locked = 0 LIMIT 10;',
    bash: '# build\nexport TAG="v1.0.19"\npnpm run build && echo "$TAG"',
  };

  for (const [lang, source] of Object.entries(samples)) {
    const tokens = tokenizeCode(source, lang);
    assert.ok(tokens.length >= 3, `expected tokens for ${lang}`);
    let prevEnd = 0;
    for (const token of tokens) {
      assert.ok(token.start >= prevEnd, `overlapping token in ${lang}`);
      assert.ok(token.end > token.start, `empty token in ${lang}`);
      assert.ok(token.end <= source.length, `out-of-bounds token in ${lang}`);
      prevEnd = token.end;
    }
    const html = renderHighlightedCodeHtml(source, lang);
    assert.ok(html.includes('<span class="tk-'), `expected span markup for ${lang}`);
    assert.ok(!html.includes('<script>'), `unexpected raw script in ${lang}`);
  }
});

test('codeHighlight escapes XSS payloads inside highlighted HTML/JS tokens', () => {
  const ts = 'const s = "<img src=x onerror=alert(1)>";';
  const rendered = renderHighlightedCodeHtml(ts, 'typescript');
  assert.ok(rendered.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!rendered.includes('<img '));
});
