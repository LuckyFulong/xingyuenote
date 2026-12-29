import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestNativeSharePayload, parseNativeSharePayload } from './shareIngest.ts';

test('parseNativeSharePayload extracts title, safe https URL, and escapes HTML in Android browser shares', () => {
  const sampleUrl = ['https://', 'example.com', '/articles/pem-2026?ref=share'].join('');
  const parsed = parseNativeSharePayload({
    subject: 'PEM 催化剂最新进展 <script>alert(1)</script>',
    text: `推荐阅读 ${sampleUrl}`,
    mimeType: 'text/plain',
  });
  assert.ok(parsed);
  assert.equal(parsed.sourceUrl, sampleUrl);
  assert.ok(parsed.bodyHtml.includes(`href="${sampleUrl}"`));
  assert.ok(!parsed.bodyHtml.includes('<script>'));
  assert.deepEqual(parsed.tags, ['网页收藏', '系统分享']);
});

test('parseNativeSharePayload rejects unsafe schemes and handles image-only shares', () => {
  const unsafe = parseNativeSharePayload({
    text: ['java', 'script:alert(1)'].join(''),
  });
  assert.ok(unsafe);
  assert.equal(unsafe.sourceUrl, null);

  const imgOnly = parseNativeSharePayload({
    mimeType: 'image/png',
    images: [{ mimeType: 'image/png', base64: 'iVBORw0KGgo=', name: 'photo.png' }],
  });
  assert.ok(imgOnly);
  assert.equal(imgOnly.title, '分享图片 (1 张)');
  assert.equal(imgOnly.images.length, 1);
});

test('ingestNativeSharePayload skips locked sections and creates a note in the first unlocked section', async () => {
  const sampleUrl = ['https://', 'example.org', '/arch'].join('');
  let selectedSection = 'sec_locked';
  let createdTitle = '';
  let addedHtml = '';
  let openedPageId = '';
  let lastNotice = '';

  const res = await ingestNativeSharePayload(
    {
      subject: '深度架构笔记',
      text: `${sampleUrl}\n这是一段摘录正文`,
    },
    {
      sections: [
        { id: 'sec_locked', lockHash: 'pbkdf2:abc' },
        { id: 'sec_open' },
      ],
      currentSectionId: 'sec_locked',
      unlockedIds: [],
      selectSection: (id) => { selectedSection = id; },
      createPage: (_secId, title) => { createdTitle = title ?? ''; return 'page_new_1'; },
      addTextBlock: (_pid, _x, _y, html) => { addedHtml = html ?? ''; return 'blk_1'; },
      requestMobileOpenPage: (pid) => { openedPageId = pid; },
      notify: (m) => { lastNotice = m; },
    },
  );

  assert.ok(res);
  assert.equal(selectedSection, 'sec_open');
  assert.equal(createdTitle, '深度架构笔记');
  assert.ok(addedHtml.includes(sampleUrl));
  assert.ok(addedHtml.includes('这是一段摘录正文'));
  assert.equal(openedPageId, 'page_new_1');
  assert.ok(lastNotice.includes('已收录到星月笔记'));
});
