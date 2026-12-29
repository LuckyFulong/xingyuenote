import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPageFromTemplate, pageTemplates } from './pageTemplates.ts';

test('templates create editable text through the normal block actions', () => {
  for (const template of pageTemplates) {
    const calls: unknown[][] = [];
    const actions = {
      createPage: (section?: string, title?: string) => { calls.push(['page', section, title]); return 'page'; },
      addTextBlock: (page: string, x: number, y: number) => { calls.push(['add', page, x, y]); return 'block'; },
      updateBlock: (id: string, patch: { html: string }) => { calls.push(['update', id, patch]); },
      addTableBlock: (page: string, x: number, y: number, rows: number, cols: number) => {
        calls.push(['table', page, x, y, rows, cols]);
        return 'table';
      },
    };
    assert.equal(createPageFromTemplate(template, actions), 'page');
    assert.deepEqual(calls[0], ['page', undefined, template.title]);
    const expected: unknown[][] = [];
    if (template.html) expected.push(['add', 'page', 80, 80], ['update', 'block', { html: template.html }]);
    if (template.table) expected.push(['table', 'page', 80, template.html ? 260 : 80, template.table.rows, template.table.cols]);
    assert.deepEqual(calls.slice(1), expected);
  }
});

test('does not add blocks when page creation fails', () => {
  let added = false;
  assert.equal(createPageFromTemplate(pageTemplates[1], {
    createPage: () => '',
    addTextBlock: () => { added = true; return 'block'; },
    updateBlock: () => { throw new Error('unexpected update'); },
  }), '');
  assert.equal(added, false);
});
