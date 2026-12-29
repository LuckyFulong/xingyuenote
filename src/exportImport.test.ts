import assert from 'node:assert/strict';
import test from 'node:test';
import { AutoSyncController, DEFAULT_AUTO_SYNC_CONFIG } from './autoSyncScheduler.ts';
import { computeSvgRasterDimensions } from './svgDimensions.ts';
import { buildZipBlob, readZipEntries } from './zip.ts';
import {
  buildStaticHtmlIndex,
  buildYamlFrontmatter,
  dedupeExportName,
  formatOrderPrefix,
  parseYamlFrontmatter,
  safeExportName,
} from './exportHelpers.ts';

test('ZIP buildZipBlob and readZipEntries round-trip UTF-8 Chinese nested paths', async () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder('utf-8');
  const blob = buildZipBlob([
    { name: '01_工作笔记/01_周报/2026总结.md', data: enc.encode('# 2026总结\n\n内容正常') },
    { name: 'assets/chart-01.png', data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) },
  ]);

  const entries = await readZipEntries(await blob.arrayBuffer());
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, '01_工作笔记/01_周报/2026总结.md');
  assert.equal(dec.decode(entries[0].data), '# 2026总结\n\n内容正常');
  assert.equal(entries[1].name, 'assets/chart-01.png');
  assert.deepEqual(Array.from(entries[1].data), [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('export naming helpers sanitize, prefix, and deduplicate cleanly', () => {
  assert.equal(safeExportName('A/B:C*D?E<F>G|H'), 'A_B_C_D_E_F_G_H');
  assert.equal(safeExportName('   '), '未命名');
  assert.equal(formatOrderPrefix(0, 12, true), '01_');
  assert.equal(formatOrderPrefix(9, 120, true), '010_');
  assert.equal(formatOrderPrefix(0, 12, false), '');

  const used = new Set<string>();
  assert.equal(dedupeExportName('会议纪要', 'md', used), '会议纪要.md');
  assert.equal(dedupeExportName('会议纪要', 'md', used), '会议纪要 (2).md');
  assert.equal(dedupeExportName('会议纪要', 'md', used), '会议纪要 (3).md');
});

test('YAML frontmatter build and parse round-trip title and tags', () => {
  const fm = buildYamlFrontmatter(
    {
      id: 'p1',
      sectionId: 's1',
      title: '实验记录: PEM 催化剂',
      order: 0,
      createdAt: 1700000000000,
      updatedAt: 1700003600000,
      tags: ['氢能', '电化学'],
    },
    '研发笔记',
    '课题组',
  );
  const fullMd = `${fm}# 实验记录: PEM 催化剂\n\n正文内容`;
  const parsed = parseYamlFrontmatter(fullMd);
  assert.equal(parsed.title, '实验记录: PEM 催化剂');
  assert.deepEqual(parsed.tags, ['氢能', '电化学']);
  assert.ok(parsed.body.startsWith('# 实验记录: PEM 催化剂'));
});

test('parseYamlFrontmatter handles multiline YAML tag lists', () => {
  const raw = `---\ntitle: 测试页\ntags:\n  - 工作\n  - 复盘\n---\n正文第一行`;
  const parsed = parseYamlFrontmatter(raw);
  assert.equal(parsed.title, '测试页');
  assert.deepEqual(parsed.tags, ['工作', '复盘']);
  assert.equal(parsed.body, '正文第一行');
});

test('buildStaticHtmlIndex generates offline sidebar navigation with escaped titles', () => {
  const html = buildStaticHtmlIndex('测试<笔记本>', [
    {
      notebookName: '研发',
      sections: [
        {
          sectionName: '实验',
          pages: [{ title: '第1页', href: '01_研发/01_实验/01_第1页.html', updatedAt: 1700000000000 }],
        },
      ],
    },
  ]);
  assert.ok(html.includes('测试&lt;笔记本&gt;'));
  assert.ok(html.includes('01_研发/01_实验/01_第1页.html'));
  assert.ok(html.includes('<iframe name="viewer"'));
});

test('readZipEntries enforces entry and total size bounds against zip bombs', async () => {
  const payload = new Uint8Array(1024).fill(65);
  const blob = buildZipBlob([
    { name: 'a.txt', data: payload },
    { name: 'b.txt', data: payload },
  ]);
  const buf = await blob.arrayBuffer();
  await assert.rejects(() => readZipEntries(buf, { maxEntryBytes: 512 }), /单文件超过安全上限/);
  await assert.rejects(() => readZipEntries(buf, { maxTotalBytes: 1500 }), /累计解压体积超过安全上限/);
  await assert.rejects(() => readZipEntries(buf, { maxEntries: 1 }), /条目数过多/);
});

test('AutoSyncController.pause defers pushes until resumed', async () => {
  let runs = 0;
  let clock = 0;
  let nextId = 1;
  const tasks = new Map<number, { fn: () => void; at: number }>();
  const timers = {
    now: () => clock,
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      tasks.set(id, { fn, at: clock + ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (id: ReturnType<typeof setTimeout>) => {
      tasks.delete(id as unknown as number);
    },
  };
  const controller = new AutoSyncController({
    getConfig: () => ({ ...DEFAULT_AUTO_SYNC_CONFIG, enabled: true, idleDebounceMs: 5000, maxWaitMs: 10000 }),
    isConfigured: () => true,
    runSync: async () => {
      runs += 1;
      return { status: 'success' };
    },
    timers,
  });

  const resume = controller.pause();
  controller.markDirty(['p1']);
  await controller.flushNow('blur');
  assert.equal(runs, 0);
  assert.equal(tasks.size, 0);

  resume();
  assert.equal(tasks.size, 2); // debounce + max-wait scheduled once on resume
  for (const [id, t] of Array.from(tasks.entries())) {
    if (t.at === 5000) {
      clock = 5000;
      tasks.delete(id);
      t.fn();
    }
  }
  await Promise.resolve();
  assert.equal(runs, 1);
  controller.dispose();
});

test('computeSvgRasterDimensions honors viewBox and caps huge SVGs at 4096px', () => {
  assert.deepEqual(
    computeSvgRasterDimensions('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 820 460">', 300, 150),
    { width: 820, height: 460 },
  );
  assert.deepEqual(
    computeSvgRasterDimensions('<svg width="20000" height="10000" viewBox="0 0 20000 10000">', 20000, 10000),
    { width: 4096, height: 2048 },
  );
  assert.deepEqual(
    computeSvgRasterDimensions('<svg width="100%" height="100%" viewBox="0 0 600 900">', 300, 150),
    { width: 600, height: 900 },
  );
});
