import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

for (const rel of [
  'browser-extension/dist/manifest.json',
  'browser-extension/dist/background.js',
  'browser-extension/dist/content.js',
  'browser-extension/dist/popup.js',
  'browser-extension/dist/popup.html',
  'browser-extension/dist/popup.css',
  'browser-extension/dist/icons/32x32.png',
  'browser-extension/dist/icons/128x128.png',
]) {
  await access(join(process.cwd(), rel));
}

const profile = await mkdtemp(join(tmpdir(), 'mynote-web-clipper-'));
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer().on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
const port = await freePort();
const vitePort = await freePort();
const url = `http://127.0.0.1:${vitePort}/`;
const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
  { stdio: 'ignore' },
);
let chrome;
let ws;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  for (let i = 0; i < 300; i++) {
    try {
      if ((await fetch(url)).ok) break;
    } catch {}
    if (i === 299) throw new Error('Vite did not start');
    await delay(100);
  }
  chrome = spawn(
    process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    ['--headless=new', '--disable-gpu', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url],
    { stdio: 'ignore' },
  );
  let targets;
  for (let i = 0; i < 300; i++) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (targets.length) break;
    } catch {}
    await delay(100);
  }
  if (!targets?.length) throw new Error('Chrome did not start');
  ws = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    message.error ? task.reject(new Error(message.error.message)) : task.resolve(message.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  };
  for (let i = 0; i < 300; i++) {
    if (await evaluate('!!window.__mynote?.store.getState().ready')) break;
    await delay(50);
  }

  const res = await evaluate(`(async () => {
    const { extractPageDraft, extractElementDraft } = await import('/browser-extension/src/extractors/extractPage.ts');
    const { isRestrictedTabUrl, clipPayloadToMarkdown, draftFingerprint } = await import('/browser-extension/src/shared.ts');
    const { ingestWebClipAsync } = await import('/src/features/clipper/ingest.ts');
    const { sanitizePastedHtml } = await import('/src/editor.ts');
    const { createAsset } = await import('/src/assets.ts');
    const parser = new DOMParser();

    const wechatDoc = parser.parseFromString(\`
      <html><head><title>fallback</title></head><body>
        <h1 id="activity-name">微信深度长文</h1>
        <a id="js_name">星月研究所</a>
        <div id="js_content" style="visibility: hidden;">
          <mp-common-profile>公众号名片</mp-common-profile>
          <p>第一段公众号正文内容，包含丰富细节与测试文字。</p>
          <img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc/0" alt="微信配图" />
        </div>
      </body></html>\`, 'text/html');
    const wechat = extractPageDraft(wechatDoc, 'https://mp.weixin.qq.com/s/demo', 'article');

    const zhihuDoc = parser.parseFromString(\`
      <html><body>
        <h1 class="Post-Title">知乎数学推导</h1>
        <div class="Post-RichTextContainer"><div class="RichText">
          <p>能量公式如下：<img class="ztext-math" data-formula="E = mc^2" alt="E = mc^2" /></p>
          <div class="ContentItem-actions"><button>赞同 999</button></div>
        </div></div>
      </body></html>\`, 'text/html');
    const zhihu = extractPageDraft(zhihuDoc, 'https://zhuanlan.zhihu.com/p/12345', 'article');

    const csdnDoc = parser.parseFromString(\`
      <html><body>
        <h1 class="title-article">CSDN 算法笔记</h1>
        <div id="content_views">
          <p>示例代码如下，用于验证代码块与行号清理效果：</p>
          <pre><code class="language-python">def hello():\n    return 42</code><ul class="pre-numbering"><li>1</li><li>2</li></ul><div class="hljs-button">复制</div></pre>
        </div>
      </body></html>\`, 'text/html');
    const csdn = extractPageDraft(csdnDoc, 'https://blog.csdn.net/user/article/details/1', 'article');

    const githubDoc = parser.parseFromString(\`
      <html><body>
        <article class="markdown-body">
          <h1>Repo Title <a class="anchor" href="#repo-title">§</a></h1>
          <p>查看 <a href="/org/repo/docs">文档</a></p>
          <div class="zeroclipboard-container"><button>Copy</button></div>
          <table><thead><tr><th>列A</th><th>列B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
          <img src="./banner.png" alt="banner" />
        </article>
      </body></html>\`, 'text/html');
    const github = extractPageDraft(githubDoc, 'https://github.com/org/repo', 'article');

    const genericDoc = parser.parseFromString(\`
      <html><head><title>通用博客</title></head><body>
        <nav><a href="/a">首页</a><a href="/b">分类</a><a href="/c">关于</a></nav>
        <aside class="sidebar">侧边栏推荐链接</aside>
        <div id="app">
          <div class="topbar"><a href="/">首页</a><input placeholder="搜索" /><button>复制</button></div>
          <article>
            <p>这是通用博客文章的第一段较长正文内容，用于验证 Readability 启发式评分提取器是否能准确绕过导航栏与侧边栏。</p>
            <p>带有 KaTeX 公式：<span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">a^2+b^2=c^2</annotation></semantics></math></span></span></p>
          </article>
        </div>
        <div id="comments">评论区内容</div>
      </body></html>\`, 'text/html');
    const generic = extractPageDraft(genericDoc, 'https://blog.example.org/post/1', 'article');

    const baijiahaoDoc = parser.parseFromString(\`
      <html><body>
        <div class="topbar"><a href="/">百度首页</a><a href="/u">个人中心</a><span>搜索</span><span>复制</span></div>
        <h1 data-testid="article-title">百家号深度测试</h1>
        <div data-testid="article">
          <p>微信公众号也上线了加热工具，用于测试百家号正文提取是否排除顶部导航与搜索栏。</p>
        </div>
      </body></html>\`, 'text/html');
    const baijiahao = extractPageDraft(baijiahaoDoc, 'https://baijiahao.baidu.com/s?id=123', 'article');
    const tieba = extractPageDraft(baijiahaoDoc, 'https://tieba.baidu.com/p/123', 'article');
    const brDoc = parser.parseFromString('<article class="markdown-body"><p>Code line break fixture with enough text.</p><pre><code>line1<br>line2</code></pre></article>', 'text/html');
    const brCode = extractPageDraft(brDoc, 'https://github.com/org/repo', 'article');
    const srcsetDoc = parser.parseFromString('<article><p>Responsive image fixture paragraph has enough text.</p><img data-srcset="https://images.example/c_scale,w_400/pic.jpg 400w, https://images.example/c_scale,w_800/pic.jpg 800w" alt="响应式图"></article>', 'text/html');
    const srcset = extractPageDraft(srcsetDoc, 'https://blog.example.org/srcset', 'article');
    const opusDoc = parser.parseFromString('<div class="opus-module-content"><p>B 站新版本专栏内容，用于确认适配器匹配范围以及正文选择器是否能正确命中。</p></div>', 'text/html');
    const opus = extractPageDraft(opusDoc, 'https://www.bilibili.com/opus/123456', 'article');

    const picked = extractElementDraft(genericDoc.querySelector('article'), genericDoc, 'https://blog.example.org/post/1');
    const markdown = clipPayloadToMarkdown({
      clipId: 'md-fixture', url: 'https://example.com/a', title: 'Markdown Fixture', mode: 'article', clippedAt: 1700000000000,
      html: '<h2>小节</h2><p>Hello <a href="https://example.com/link">link</a></p><p><img src="https://example.com/a.png" alt="图片"></p>',
    });
    const fingerprint = draftFingerprint(generic, '标题', ['a'], { targetSectionId: 's1' });
    const fingerprintChanged = draftFingerprint(generic, '标题', ['a'], { targetSectionId: 's2' });

    // Feed Zhihu + offline PNG asset into live store ingestWebClipAsync
    const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0XcAAAAASUVORK5CYII=';
    const store = window.__mynote.store;
    const s = store.getState();
    const ingestRes = await ingestWebClipAsync(
      {
        clipId: 'e2e-clip-1',
        url: 'https://zhuanlan.zhihu.com/p/12345',
        title: zhihu.title,
        mode: 'article',
        siteName: zhihu.siteName,
        html: zhihu.html + '<p>附图：<img src="https://pic1.zhimg.com/demo.png" alt="配图"></p>' + csdn.html + github.html,
        assets: [{ url: 'https://pic1.zhimg.com/demo.png', dataUrl: pngDataUrl, alt: '配图' }],
        tags: ['集成测试', '网页剪辑'],
        clippedAt: 1700000000000,
      },
      {
        currentPageId: s.currentPageId,
        currentSectionId: s.currentSectionId,
        sections: s.sections,
        pages: s.pages,
        unlockedIds: s.unlockedIds,
        blocks: s.blocks,
        createPage: (sec, title) => store.getState().createPage(sec, title),
        selectPage: (id) => store.getState().selectPage(id),
        addTextBlock: (p, x, y, html, opts) => store.getState().addTextBlock(p, x, y, html, opts),
        addImageBlock: (p, x, y, blob, name) => store.getState().addImageBlock(p, x, y, blob, name),
        createImageAsset: (blob, name) => createAsset(blob, name),
        notify: (msg) => store.getState().notify(msg),
      },
      { sanitizeHtml: sanitizePastedHtml },
    );
    await new Promise((r) => setTimeout(r, 200));

    const renderedBlocks = document.querySelectorAll('.canvas-surface .block');
    const renderedBlockWidth = renderedBlocks[0] ? parseFloat(getComputedStyle(renderedBlocks[0]).width) : 0;
    const renderedCallout = document.querySelector('.canvas-surface .callout-box')?.textContent ?? '';
    const renderedOfflineImg = Boolean(document.querySelector('.canvas-surface img[data-asset-id]'));
    const renderedEquation = document.querySelector('.canvas-surface .inline-equation')?.getAttribute('data-latex') ?? '';
    const renderedCodeLang = document.querySelector('.canvas-surface pre.code-block')?.getAttribute('data-lang') ?? '';
    const renderedTable = Boolean(document.querySelector('.canvas-surface table.inline-table'));

    // Also test full-page multi-page clip auto-creating "网页剪辑" section and rendering 2 hydrated blob images
    const sBeforeFp = store.getState();
    const fpIngestRes = await ingestWebClipAsync(
      {
        clipId: 'e2e-fullpage-1',
        url: 'https://example.com/fullpage',
        title: '整页分页测试',
        mode: 'full-page',
        targetSectionId: '__web_clip_default__',
        html: '<p><img src="https://clip.xingyuenote.local/fullpage-page-1.png" alt="第1页" /></p><p><img src="https://clip.xingyuenote.local/fullpage-page-2.png" alt="第2页" /></p>',
        assets: [
          { url: 'https://clip.xingyuenote.local/fullpage-page-1.png', mime: 'image/png', dataUrl: pngDataUrl, alt: '整页分页测试（第 1/2 页）' },
          { url: 'https://clip.xingyuenote.local/fullpage-page-2.png', mime: 'image/png', dataUrl: pngDataUrl, alt: '整页分页测试（第 2/2 页）' },
        ],
        clippedAt: 1700000001000,
      },
      {
        currentPageId: sBeforeFp.currentPageId,
        currentSectionId: sBeforeFp.currentSectionId,
        sections: sBeforeFp.sections,
        pages: sBeforeFp.pages,
        unlockedIds: sBeforeFp.unlockedIds,
        blocks: sBeforeFp.blocks,
        ensureClipSection: (preferredNotebookId) => {
          const st = store.getState();
          const nbId = (preferredNotebookId && st.notebooks.some((n) => n.id === preferredNotebookId) ? preferredNotebookId : null) ?? st.currentNotebookId;
          const existing = st.sections.find((sec) => sec.notebookId === nbId && sec.name === '网页剪辑');
          if (existing) return existing;
          if (nbId && st.currentNotebookId !== nbId) st.selectNotebook(nbId);
          const id = store.getState().createSection('网页剪辑', { silent: true, skipDefaultPage: true });
          return store.getState().sections.find((sec) => sec.id === id) ?? null;
        },
        createPage: (sec, title) => store.getState().createPage(sec, title),
        selectPage: (id) => store.getState().selectPage(id),
        addTextBlock: (p, x, y, html, opts) => store.getState().addTextBlock(p, x, y, html, opts),
        addImageBlock: (p, x, y, blob, name) => store.getState().addImageBlock(p, x, y, blob, name),
        createImageAsset: (blob, name) => createAsset(blob, name),
        notify: (msg) => store.getState().notify(msg),
      },
      { sanitizeHtml: sanitizePastedHtml },
    );
    await new Promise((r) => setTimeout(r, 250));
    const sAfterFp = store.getState();
    const fpSection = sAfterFp.sections.find((sec) => sec.name === '网页剪辑');
    const fpSectionPages = fpSection ? sAfterFp.pages.filter((p) => p.sectionId === fpSection.id) : [];
    const fpBlocks = document.querySelectorAll('.canvas-surface .block');
    const fpBlockWidth = fpBlocks[0] ? parseFloat(getComputedStyle(fpBlocks[0]).width) : 0;
    const fpImgs = Array.from(document.querySelectorAll('.canvas-surface img[data-asset-id]')).map((el) => ({
      assetId: el.getAttribute('data-asset-id') || '',
      src: el.getAttribute('src') || '',
    }));

    return {
      wechat,
      zhihu,
      csdn,
      github,
      generic,
      baijiahao,
      tiebaAdapter: tieba.adapterName,
      brCodeHtml: brCode.html,
      srcsetHtml: srcset.html,
      opusAdapter: opus.adapterName,
      markdown,
      fingerprint,
      fingerprintChanged,
      pickedHasFormula: picked.html.includes('a^2+b^2=c^2'),
      restrictedChrome: Boolean(isRestrictedTabUrl('chrome://settings')),
      restrictedStore: Boolean(isRestrictedTabUrl('https://chromewebstore.google.com/detail/xyz')),
      restrictedNormal: isRestrictedTabUrl('https://example.com/a'),
      ingestRes,
      renderedBlockCount: renderedBlocks.length,
      renderedBlockWidth,
      renderedCallout,
      renderedOfflineImg,
      renderedEquation,
      renderedCodeLang,
      renderedTable,
      fpIngestRes,
      fpSectionName: fpSection?.name ?? null,
      fpCurrentSectionMatches: Boolean(fpSection && sAfterFp.currentSectionId === fpSection.id),
      fpSectionPageCount: fpSectionPages.length,
      fpBlockWidth,
      fpImgs,
    };
  })()`);

  assert.equal(res.wechat.title, '微信深度长文');
  assert.equal(res.wechat.author, '星月研究所');
  assert.ok(res.wechat.html.includes('src="https://mmbiz.qpic.cn/mmbiz_png/abc/0"'));
  assert.ok(!res.wechat.html.includes('公众号名片'));

  assert.equal(res.zhihu.title, '知乎数学推导');
  assert.ok(res.zhihu.html.includes('data-latex="E = mc^2"'));
  assert.ok(!res.zhihu.html.includes('赞同 999'));

  assert.equal(res.csdn.title, 'CSDN 算法笔记');
  assert.ok(res.csdn.html.includes('<pre class="code-block" data-lang="python">'));
  assert.ok(!res.csdn.html.includes('pre-numbering'));
  assert.ok(!res.csdn.html.includes('复制'));

  assert.ok(res.github.html.includes('https://github.com/org/repo/docs'));
  assert.ok(res.github.html.includes('https://github.com/org/banner.png'));
  assert.ok(res.github.html.includes('<table>'));
  assert.ok(!res.github.html.includes('Copy'));

  assert.ok(res.generic.html.includes('Readability 启发式评分提取器'));
  assert.ok(!res.generic.html.includes('侧边栏推荐链接'));
  assert.ok(!res.generic.html.includes('评论区内容'));
  assert.ok(res.generic.html.includes('a^2+b^2=c^2'));
  assert.equal(res.baijiahao.title, '百家号深度测试');
  assert.ok(res.baijiahao.html.includes('微信公众号也上线了加热工具'));
  assert.ok(!res.baijiahao.html.includes('百度首页'));
  assert.notEqual(res.tiebaAdapter, '百度百家号', '百家号适配器必须限定在百家号域名，不能匹配全部百度子域');
  assert.match(res.brCodeHtml, /line1\s+line2/, 'code blocks joined by <br> keep their line break');
  assert.match(res.brCodeHtml, /line1\nline2/);
  assert.ok(res.srcsetHtml.includes('src="https://images.example/c_scale,w_800/pic.jpg"'), 'srcset with commas inside a URL selects the intended candidate');
  assert.equal(res.opusAdapter, 'B站专栏', 'Bilibili opus pages now use the article adapter');
  assert.match(res.markdown, /## 小节/);
  assert.match(res.markdown, /\[link\]\(https:\/\/example\.com\/link\)/);
  assert.match(res.markdown, /!\[图片\]\(https:\/\/example\.com\/a\.png\)/);
  assert.match(res.fingerprint, /^[0-9a-f]{8}$/);
  assert.notEqual(res.fingerprint, res.fingerprintChanged, 'draft fingerprints change when the save target changes');
  assert.equal(res.pickedHasFormula, true);

  assert.equal(res.restrictedChrome, true);
  assert.equal(res.restrictedStore, true);
  assert.equal(res.restrictedNormal, null);

  assert.equal(res.ingestRes.ok, true);
  assert.equal(res.ingestRes.blockIds.length, 1);
  assert.equal(res.ingestRes.assetCount, 1);
  assert.equal(res.renderedBlockCount, 1);
  assert.equal(res.renderedBlockWidth, 820);
  assert.ok(res.renderedCallout.includes('知乎数学推导'));
  assert.equal(res.renderedOfflineImg, true);
  assert.equal(res.renderedEquation, 'E = mc^2');
  assert.equal(res.renderedCodeLang, 'python');
  assert.equal(res.renderedTable, true);

  assert.equal(res.fpIngestRes.ok, true);
  assert.equal(res.fpIngestRes.assetCount, 2);
  assert.equal(res.fpSectionName, '网页剪辑', 'auto-creates the 网页剪辑 section');
  assert.equal(res.fpCurrentSectionMatches, true, 'switches active section to newly created 网页剪辑');
  assert.equal(res.fpSectionPageCount, 1, 'creates no extra blank page in the new 网页剪辑 section');
  assert.equal(res.fpBlockWidth, 1080, 'renders full-page screenshots in a 1080px wide block');
  assert.equal(res.fpImgs.length, 2, 'renders both full-page screenshot pages as inline imgs');
  assert.ok(res.fpImgs.every((img) => img.assetId && img.src.startsWith('blob:')), 'both full-page images hydrate blob URLs');

  console.log('PASS web-clipper: site adapters, readability, math/code/lazy-image normalization, restricted URL detection, and offline asset ingestion');
} finally {
  ws?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill();
    await new Promise((r) => chrome.once('exit', r));
  }
  if (vite.exitCode === null) {
    vite.kill();
    await new Promise((r) => vite.once('exit', r));
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
