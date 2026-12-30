import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMathliveFontsUrl } from './equation.ts';
import { estimateHtmlBlockHeight, runWithConcurrency } from './importHelpers.ts';
import {
  buildOneNoteResourceDownloadCandidates,
  computeOneNoteRetryDelayMs,
  extractOneNoteResourceId,
  formatOneNoteGraphError,
  isFailedOneNotePlaceholderBlocks,
  isOneNotePasswordProtectedError,
  isRetryableOneNoteHttpStatus,
  ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML,
  OneNoteGraphPacer,
  parseOneNoteGraphHtml,
  parseOneNoteRetryAfterMs,
} from './onenoteHtmlParser.ts';

test('parseOneNoteGraphHtml extracts positioned outlines, to-do tags, images, and attachments', () => {
  const sample = `<!doctype html>
<html>
  <head><title>会议记录</title></head>
  <body>
    <div style="position:absolute;left:120px;top:96px;width:624px">
      <p data-tag="to-do">准备演示文稿</p>
      <p data-tag="to-do:completed">发送会议邀请</p>
      <img src="https://graph.microsoft.com/v1.0/me/onenote/resources/abc/content" alt="架构草图" width="420" />
    </div>
    <div style="position:absolute;left:780px;top:96px;width:300px">
      <p>补充备注</p>
      <object data="https://graph.microsoft.com/v1.0/me/onenote/resources/def/content" data-attachment="方案.pdf" type="application/pdf"></object>
    </div>
  </body>
</html>`;

  const parsed = parseOneNoteGraphHtml(sample);
  assert.equal(parsed.title, '会议记录');
  assert.equal(parsed.blocks.length, 2);
  assert.equal(parsed.blocks[0].x, 48);
  assert.equal(parsed.blocks[0].y, 36);
  assert.equal(parsed.blocks[0].width, 624);
  assert.ok(parsed.blocks[0].html.includes('data-checked="false"'));
  assert.ok(parsed.blocks[0].html.includes('data-checked="true"'));
  assert.equal(parsed.blocks[0].images.length, 1);
  assert.equal(parsed.blocks[0].images[0].alt, '架构草图');
  assert.equal(parsed.blocks[0].images[0].width, 420);
  assert.ok(parsed.blocks[0].html.includes(parsed.blocks[0].images[0].token));

  assert.equal(parsed.blocks[1].x, 708);
  assert.equal(parsed.blocks[1].width, 320); // clamped min width
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].name, '方案.pdf');
  assert.equal(parsed.attachments[0].mime, 'application/pdf');
  assert.ok(parsed.attachments[0].token);
  assert.ok(parsed.blocks[1].html.includes(parsed.attachments[0].token));
});

test('parseOneNoteGraphHtml falls back to single flow block when no absolute divs exist', () => {
  const parsed = parseOneNoteGraphHtml('<body><p>普通段落</p></body>');
  assert.equal(parsed.blocks.length, 1);
  assert.equal(parsed.blocks[0].x, 48);
  assert.equal(parsed.blocks[0].y, 36);
  assert.ok(parsed.blocks[0].html.includes('普通段落'));
});

test('parseOneNoteGraphHtml separates data-fullres-src and src without regex collision', () => {
  const html = `<body>
    <img data-fullres-src="https://graph.microsoft.com/v1.0/users('user@example.com')/onenote/resources/0-abc!1-def/$value"
         src="https://graph.microsoft.com/v1.0/users('user@example.com')/onenote/resources/0-abc!1-def/$value?thumb=1"
         data-src-type="image/jpeg"
         alt="配色表" />
  </body>`;
  const parsed = parseOneNoteGraphHtml(html);
  assert.equal(parsed.blocks[0].images.length, 1);
  const img = parsed.blocks[0].images[0];
  assert.equal(img.url, "https://graph.microsoft.com/v1.0/users('user@example.com')/onenote/resources/0-abc!1-def/$value");
  assert.equal(img.fallbackUrl, "https://graph.microsoft.com/v1.0/users('user@example.com')/onenote/resources/0-abc!1-def/$value?thumb=1");
  assert.equal(img.mime, 'image/jpeg');
  assert.equal(img.alt, '配色表');
});

test('buildOneNoteResourceDownloadCandidates rewrites /users and legacy URLs to /me and strips auth for external/publicAuth URLs', () => {
  const userGraphUrl = "https://graph.microsoft.com/v1.0/users('user@example.com')/onenote/resources/0-abc!1-def/$value";
  assert.equal(extractOneNoteResourceId(userGraphUrl), '0-abc!1-def');
  assert.deepEqual(buildOneNoteResourceDownloadCandidates(userGraphUrl), [
    { url: 'https://graph.microsoft.com/v1.0/me/onenote/resources/0-abc!1-def/content', withAuth: true },
    { url: 'https://graph.microsoft.com/v1.0/me/onenote/resources/0-abc!1-def/$value', withAuth: true },
    { url: userGraphUrl, withAuth: true },
  ]);

  const legacyUrl = 'https://www.onenote.com/api/v1.0/me/notes/resources/0-xyz!2-345/$value';
  assert.equal(extractOneNoteResourceId(legacyUrl), '0-xyz!2-345');
  assert.deepEqual(buildOneNoteResourceDownloadCandidates(legacyUrl), [
    { url: 'https://graph.microsoft.com/v1.0/me/onenote/resources/0-xyz!2-345/content', withAuth: true },
    { url: 'https://graph.microsoft.com/v1.0/me/onenote/resources/0-xyz!2-345/$value', withAuth: true },
    { url: legacyUrl, withAuth: true },
  ]);

  assert.deepEqual(buildOneNoteResourceDownloadCandidates('https://cdn.example.com/pic.png'), [
    { url: 'https://cdn.example.com/pic.png', withAuth: false },
  ]);

  const publicAuthUrl = 'https://www.onenote.com/api/v1.0/me/notes/resources/0-pub!1-2/$value?publicAuth=true&token=xyz';
  assert.deepEqual(buildOneNoteResourceDownloadCandidates(publicAuthUrl), [
    { url: publicAuthUrl, withAuth: false },
  ]);
});

test('isRetryableOneNoteHttpStatus retries transient throttling and 5xx errors only', () => {
  for (const status of [429, 500, 502, 503, 504]) {
    assert.equal(isRetryableOneNoteHttpStatus(status), true, `expected ${status} to be retryable`);
  }
  for (const status of [200, 400, 401, 403, 404]) {
    assert.equal(isRetryableOneNoteHttpStatus(status), false, `expected ${status} not to be retryable`);
  }
});

test('parseOneNoteGraphHtml maps OneNote tags to XingYueNote semantic tags and todo markers', () => {
  const html = `<body>
    <p data-tag="to-do,important">确认接口限流策略</p>
    <p data-tag="question">是否需要缓存凭证？</p>
    <p data-tag="idea">可以增加自动配色</p>
    <p data-tag="definition">PKCE 是公开客户端安全授权流程</p>
  </body>`;
  const parsed = parseOneNoteGraphHtml(html);
  const out = parsed.blocks[0].html;
  assert.ok(out.includes('class="todo" data-checked="false"'));
  assert.ok(out.includes('data-semantic-tag="important"'));
  assert.ok(out.includes('data-semantic-tag="issue"'));
  assert.ok(out.includes('data-semantic-tag="definition"'));
  assert.ok(!out.includes('data-tag='));
});

test('isOneNotePasswordProtectedError detects locked sections without misclassifying normal 403 errors', () => {
  assert.equal(isOneNotePasswordProtectedError(403, '{"error":{"code":"10004","message":"section is protected by a password"}}'), true);
  assert.equal(isOneNotePasswordProtectedError(400, 'Password protected section cannot be read'), true);
  assert.equal(isOneNotePasswordProtectedError(403, '{"error":{"code":"40001","message":"Insufficient privileges"}}'), false);
  assert.equal(isOneNotePasswordProtectedError(404, 'password protected'), false);
});

test('parseOneNoteGraphHtml converts MathML conditional comments and bare <math> into inline-equation spans', () => {
  const html = `<body>
    <p>二次方程：<!--[if mathML]><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi><mo>=</mo><mfrac><mrow><mo>-</mo><mi>b</mi><mo>±</mo><msqrt><msup><mi>b</mi><mn>2</mn></msup><mo>-</mo><mn>4</mn><mi>a</mi><mi>c</mi></msqrt></mrow><mrow><mn>2</mn><mi>a</mi></mrow></mfrac></math><![endif]--><!--[if !mathML]><img src="https://graph.microsoft.com/v1.0/me/onenote/resources/fallback/content" /><![endif]--></p>
    <p>欧拉公式：<math><msup><mi>e</mi><mrow><mi>i</mi><mi>π</mi></mrow></msup><mo>+</mo><mn>1</mn><mo>=</mo><mn>0</mn></math></p>
  </body>`;
  const parsed = parseOneNoteGraphHtml(html);
  const out = parsed.blocks[0].html;
  assert.equal(parsed.blocks[0].images.length, 0); // fallback equation image dropped
  assert.ok(out.includes('class="inline-equation"'));
  assert.ok(out.includes('\\frac{-b\\pm\\sqrt{{b}^{2}-4ac}}{2a}'), out);
  assert.ok(out.includes('{e}^{i\\pi}+1=0'), out);
});

test('parseOneNoteGraphHtml converts Cambria Math spans with Unicode math italics and sup/sub while ignoring plain CJK text', () => {
  const html = `<body>
    <p><span style="font-family:'Cambria Math'">𝑥</span><sup>2</sup> + <span style="font-family:Cambria Math">𝑦</span><sup>2</sup> = <span style="font-family:'Cambria Math'">𝑟</span><sup>2</sup></p>
    <p><span style="font-family:'Cambria Math'">这是普通中文说明</span></p>
  </body>`;
  const parsed = parseOneNoteGraphHtml(html);
  const out = parsed.blocks[0].html;
  assert.ok(out.includes('data-latex="x^{2} + y^{2} = r^{2}"'), out);
  assert.ok(out.includes('这是普通中文说明'));
  const eqCount = (out.match(/class="inline-equation"/g) ?? []).length;
  assert.equal(eqCount, 1, out);
});

test('parseOneNoteGraphHtml converts script[type=math/mml], alternate conditional comments, and Cambria Math with digits/vertical-align', () => {
  const html = `<body>
    <p>脚本：<script type="math/mml"><math><mfrac><mi>a</mi><mi>b</mi></mfrac></math></script></p>
    <p>注释1：<!--[if mathML]--><math><mi>x</mi><mo>+</mo><mn>1</mn></math><!--[endif]--><!--[if !mathML]--><img src="https://graph.microsoft.com/v1.0/me/onenote/resources/skip1/content" /><!--[endif]--></p>
    <p>注释2：<![if mathML]><math><msqrt><mi>z</mi></msqrt></math><![endif]><![if !mathML]><img src="https://graph.microsoft.com/v1.0/me/onenote/resources/skip2/content" /><![endif]></p>
    <p>数字：<span style="font-family:'Cambria Math'">𝑥</span> + 1 = <span style="font-family:'Cambria Math'">𝑦</span></p>
    <p>上标：<span style="font-family:'Cambria Math'">𝑒</span><span style="vertical-align:super">𝑖𝜋</span></p>
  </body>`;
  const parsed = parseOneNoteGraphHtml(html);
  const out = parsed.blocks[0].html;
  assert.equal(parsed.blocks[0].images.length, 0);
  assert.ok(out.includes('data-latex="\\frac{a}{b}"'), out);
  assert.ok(out.includes('data-latex="x+1"'), out);
  assert.ok(out.includes('data-latex="\\sqrt{z}"'), out);
  assert.ok(out.includes('data-latex="x + 1 = y"'), out);
  assert.ok(out.includes('data-latex="e^{i\\pi}"'), out);
});

test('resolveMathliveFontsUrl resolves relative base URLs against document origin instead of /assets/', () => {
  assert.equal(
    resolveMathliveFontsUrl('./', 'http://tauri.localhost/index.html'),
    'http://tauri.localhost/mathlive-fonts',
  );
  assert.equal(
    resolveMathliveFontsUrl('./', 'https://example.com/notes/index.html'),
    'https://example.com/notes/mathlive-fonts',
  );
  assert.equal(
    resolveMathliveFontsUrl('/app/', 'https://example.com/app/page'),
    'https://example.com/app/mathlive-fonts',
  );
});

test('parseOneNoteGraphHtml preserves coordinates when style attribute contains single-quoted font names', () => {
  const html = `<body>
    <div style="position:absolute;font-family:'Microsoft YaHei',sans-serif;left:120px;top:96px;width:540px">
      <p>第一块</p>
    </div>
    <div style="font-family:'Segoe UI',sans-serif;position:absolute;left:260px;top:380px;width:540px">
      <p>第二块</p>
    </div>
  </body>`;
  const parsed = parseOneNoteGraphHtml(html);
  assert.equal(parsed.blocks.length, 2);
  assert.equal(parsed.blocks[0].x, 48);
  assert.equal(parsed.blocks[0].y, 36);
  assert.equal(parsed.blocks[0].width, 540);
  assert.equal(parsed.blocks[1].x, 188);
  assert.equal(parsed.blocks[1].y, 320);
  assert.equal(parsed.blocks[1].width, 540);
});

test('parseOneNoteGraphHtml guards against catastrophic backtracking (ReDoS) on huge Cambria Math HTML', () => {
  const repeated = '<span style="font-family:\'Cambria Math\'">a</span> + '.repeat(1200);
  const hugeHtml = `<body><p>${repeated}b</p></body>`;
  const start = Date.now();
  const parsed = parseOneNoteGraphHtml(hugeHtml);
  const elapsed = Date.now() - start;
  assert.ok(parsed.blocks.length > 0);
  assert.ok(elapsed < 500, `Expected linear-time math conversion, took ${elapsed}ms`);
});

test('estimateHtmlBlockHeight scales with paragraphs and images to prevent attachment overlap', () => {
  const shortH = estimateHtmlBlockHeight('<p>短内容</p>');
  const longH = estimateHtmlBlockHeight(`${'<p>段落</p>'.repeat(20)}<img class="inline-image" />`);
  assert.ok(longH > shortH + 400, `Expected longH (${longH}) >> shortH (${shortH})`);
});

test('runWithConcurrency enforces worker cap while preserving result order', async () => {
  let active = 0;
  let maxActive = 0;
  const items = [1, 2, 3, 4, 5, 6, 7];
  const results = await runWithConcurrency(items, 3, async (n) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
    return n * 10;
  });
  assert.deepEqual(results, [10, 20, 30, 40, 50, 60, 70]);
  assert.ok(maxActive <= 3, `Expected maxActive <= 3, got ${maxActive}`);
});

test('parseOneNoteRetryAfterMs and computeOneNoteRetryDelayMs honor Graph Retry-After and backoff cleanly', () => {
  const now = Date.UTC(2026, 11, 30, 8, 0, 0);
  assert.equal(parseOneNoteRetryAfterMs('45', now), 45_000);
  assert.equal(parseOneNoteRetryAfterMs('Wed, 30 Dec 2026 08:01:00 GMT', now), 60_000);
  assert.equal(parseOneNoteRetryAfterMs('invalid', now), null);
  assert.equal(parseOneNoteRetryAfterMs('0', now), null);

  // Respects full 60s Retry-After (previously truncated to 20s) + 500ms buffer
  assert.equal(computeOneNoteRetryDelayMs({ status: 429, attempt: 0, retryAfterHeader: '60', nowMs: now }), 60_500);
  // Caps extreme values safely
  assert.equal(computeOneNoteRetryDelayMs({ status: 429, attempt: 0, retryAfterHeader: '300', maxWaitMs: 90_000, nowMs: now }), 90_000);
  // Exponential 429 fallback when Retry-After is omitted
  assert.equal(computeOneNoteRetryDelayMs({ status: 429, attempt: 0 }), 5_000);
  assert.equal(computeOneNoteRetryDelayMs({ status: 429, attempt: 2 }), 25_000);
  // Shorter backoff for transient 503
  assert.equal(computeOneNoteRetryDelayMs({ status: 503, attempt: 0 }), 1_500);
});

test('formatOneNoteGraphError produces clear Chinese guidance for 429, auth, 5xx, and JSON errors', () => {
  const msg429 = formatOneNoteGraphError(429, '', '45');
  assert.match(msg429, /HTTP 429/);
  assert.match(msg429, /45 秒/);
  assert.match(msg429, /OneNote 离线文件/);

  const msg401 = formatOneNoteGraphError(401);
  assert.match(msg401, /Notes\.Read/);

  const msg503 = formatOneNoteGraphError(503);
  assert.match(msg503, /HTTP 503/);

  const msgJson = formatOneNoteGraphError(400, JSON.stringify({ error: { message: 'Invalid query option' } }));
  assert.match(msgJson, /Invalid query option/);
});

test('isFailedOneNotePlaceholderBlocks detects failed placeholder pages without false positives', () => {
  assert.equal(isFailedOneNotePlaceholderBlocks([{ type: 'text', html: ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML }]), true);
  assert.equal(isFailedOneNotePlaceholderBlocks([{ type: 'text', html: ' <p>（该 OneNote 页面内容下载失败）</p> ' }]), true);
  assert.equal(isFailedOneNotePlaceholderBlocks([]), false);
  assert.equal(isFailedOneNotePlaceholderBlocks([
    { type: 'text', html: ONENOTE_FAILED_PAGE_PLACEHOLDER_HTML },
    { type: 'text', html: '<p>用户自己补写的正文</p>' },
  ]), false);
  assert.equal(isFailedOneNotePlaceholderBlocks([{ type: 'text', html: '<p>正常笔记内容</p>' }]), false);
});

test('parseOneNoteGraphHtml extracts img src even when OCR alt text contains literal > and <div> tags', () => {
  const sample = `<!doctype html>
<html>
  <head><title>网页剪辑截图</title></head>
  <body>
    <div style="position:absolute;left:48px;top:96px;width:680px">
      <p>Clipped from: <a href="http://www.legaldaily.com.cn/index/content/2026-12/19/content_9511509.html">http://www.legaldaily.com.cn/...</a></p>
      <img alt="二氵 却台号 首页>首页即时滚动新闻 src=fake </div> 结束" width="624" data-fullres-src="https://graph.microsoft.com/v1.0/me/onenote/resources/full123/$value" src="https://graph.microsoft.com/v1.0/me/onenote/resources/thumb123/$value" />
      <p>结尾段落</p>
    </div>
  </body>
</html>`;
  const parsed = parseOneNoteGraphHtml(sample);
  assert.equal(parsed.blocks.length, 1);
  assert.equal(parsed.blocks[0].images.length, 1);
  assert.equal(parsed.blocks[0].images[0].url, 'https://graph.microsoft.com/v1.0/me/onenote/resources/full123/$value');
  assert.equal(parsed.blocks[0].images[0].fallbackUrl, 'https://graph.microsoft.com/v1.0/me/onenote/resources/thumb123/$value');
  assert.equal(parsed.blocks[0].images[0].width, 624);
  assert.ok(parsed.blocks[0].html.includes(parsed.blocks[0].images[0].token));
  assert.ok(parsed.blocks[0].html.includes('结尾段落'));
  assert.ok(!parsed.blocks[0].html.includes('<img'), 'Raw un-downloaded <img> tag should be replaced with token');
});

test('OneNoteGraphPacer permits short bursts, staggers sustained traffic, and coordinates 429 cooldowns', () => {
  let now = 10_000;
  const pacer = new OneNoteGraphPacer({ burstCapacity: 3, intervalMs: 750, nowMs: now });

  // First 3 burst requests proceed immediately
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 0, reason: 'none' });
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 0, reason: 'none' });
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 0, reason: 'none' });

  // Concurrent sustained requests stagger cleanly at 750ms intervals
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 750, reason: 'pace' });
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 1500, reason: 'pace' });
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 2250, reason: 'pace' });

  // Recording a 429 cooldown pauses all workers together and staggers them after cooldown
  now = 15_000;
  pacer.recordThrottle(30_000, now);
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 30_000, reason: 'throttle' });
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 30_750, reason: 'throttle' });

  // After sufficient idle time past cooldown, burst refills cleanly
  now = 60_000;
  assert.deepEqual(pacer.reserveSlot(now), { waitMs: 0, reason: 'none' });
});
