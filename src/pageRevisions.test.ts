import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Block, Page } from './types.ts';
import { appendPageRevision, createPageSnapshot, preparePageRevisionRestore, prunePageRevisionsTiered, revisionAssetIds, samePageSnapshot } from './pageRevisions.ts';

const page: Page = { id: 'p', sectionId: 's', title: 'Page', order: 0, createdAt: 1, updatedAt: 1 };
const block: Block = {
  id: 'b', pageId: 'p', type: 'image', x: 0, y: 0, width: 100, html: '', z: 1, bg: null, updatedAt: 1,
  table: { rows: [['a']], colWidths: [100], header: false, spans: { '0:0': { rowSpan: 1, colSpan: 1 } }, cellAlign: { '0:0': { h: 'left' } } },
  image: { assetId: 'asset', naturalWidth: 100, naturalHeight: 100, width: 100, caption: '', crop: { x: 0, y: 0, w: 1, h: 1 } },
};
const snapshot = () => createPageSnapshot(page, [block]);

test('snapshots isolate nested data and retain unique asset references', () => {
  const copy = snapshot();
  copy.blocks[0].table!.spans!['0:0'].rowSpan = 2;
  copy.blocks[0].image!.crop!.x = 0.5;
  assert.equal(block.table!.spans!['0:0'].rowSpan, 1);
  assert.equal(block.image!.crop!.x, 0);
  assert.deepEqual(revisionAssetIds({ page, blocks: [block, block] }), ['asset']);
  const inline = snapshot();
  inline.blocks[0].html = '<img data-asset-id="inline"><img data-asset-id="asset">';
  inline.blocks[0].table!.rows = [['<img data-asset-id="cell">', '<img data-asset-id="inline">']];
  assert.deepEqual(revisionAssetIds(inline), ['asset', 'inline', 'cell']);
  assert.throws(() => createPageSnapshot(page, [{ ...block, pageId: 'other' }]));
});

test('deduplicates consecutive content, ignores timestamps and limits per page', () => {
  const first = snapshot();
  let revisions = appendPageRevision([], first, { id: '1', createdAt: 1 }, 2);
  const changedTime = snapshot();
  changedTime.page.updatedAt = 10;
  changedTime.blocks[0].updatedAt = 10;
  assert.ok(samePageSnapshot(first, changedTime));
  revisions = appendPageRevision(revisions, changedTime, { id: '2', createdAt: 2 }, 2);
  assert.equal(revisions.length, 1);
  for (let i = 2; i <= 3; i++) {
    const next = snapshot(); next.page.title = String(i);
    revisions = appendPageRevision(revisions, next, { id: String(i), createdAt: i }, 2);
  }
  assert.deepEqual(revisions.map((entry) => entry.id), ['3', '2']);
  assert.equal(appendPageRevision(revisions, revisions[0].snapshot, { id: '4', createdAt: 4 }, 1).length, 1);
  assert.throws(() => appendPageRevision(revisions, { ...first, blocks: [{ ...block, pageId: 'other' }] }, { id: '4', createdAt: 4 }));
  assert.throws(() => appendPageRevision(revisions, first, { id: '4', createdAt: 4 }, -1));
});

test('restore captures current state first and returns independent data', () => {
  const target = appendPageRevision([], snapshot(), { id: 'old', createdAt: 1 })[0];
  const current = snapshot(); current.page.title = 'Current';
  const result = preparePageRevisionRestore([target], current, target, { id: 'before', createdAt: 2 });
  assert.equal(result.revisions[0].snapshot.page.title, 'Current');
  assert.equal(result.snapshot.page.title, 'Page');
  result.snapshot.blocks[0].image!.crop!.x = 0.75;
  assert.equal(target.snapshot.blocks[0].image!.crop!.x, 0);
  assert.throws(() => preparePageRevisionRestore([], current, { ...target, pageId: 'other' }, { id: 'x', createdAt: 3 }));
});

test('prunePageRevisionsTiered keeps 10 within 24h, 1/day within 7d, 1/week within 30d, and expires older', () => {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const now = Date.UTC(2026, 11, 22, 12, 0, 0);
  const items: { id: string; createdAt: number }[] = [];
  for (let i = 0; i < 12; i += 1) {
    items.push({ id: `recent-${i}`, createdAt: now - (i + 1) * HOUR });
  }
  items.push({ id: 'd2-new', createdAt: now - 2 * DAY - HOUR });
  items.push({ id: 'd2-old', createdAt: now - 2 * DAY - 5 * HOUR });
  items.push({ id: 'w2-new', createdAt: now - 14 * DAY });
  items.push({ id: 'w2-old', createdAt: now - 15 * DAY });
  items.push({ id: 'expired', createdAt: now - 35 * DAY });

  const { kept, deleteIds } = prunePageRevisionsTiered(items, { now, retentionDays: 30 });
  const keptIds = new Set(kept.map((x) => x.id));
  assert.equal(keptIds.has('recent-0'), true);
  assert.equal(keptIds.has('recent-9'), true);
  assert.equal(keptIds.has('recent-10'), false);
  assert.equal(keptIds.has('recent-11'), false);
  assert.equal(keptIds.has('d2-new'), true);
  assert.equal(keptIds.has('d2-old'), false);
  assert.equal(keptIds.has('w2-new'), true);
  assert.equal(keptIds.has('w2-old'), false);
  assert.equal(keptIds.has('expired'), false);
  assert.ok(deleteIds.includes('expired'));
  assert.ok(deleteIds.includes('recent-11'));
});
