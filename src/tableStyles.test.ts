import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyTableStylePreset,
  buildExportTableStyleCss,
  DEFAULT_TABLE_STYLE_STATE,
  isValidTableStylePreset,
  readTableDataStyle,
  TABLE_STYLE_PRESETS,
} from './tableStyles.ts';

test('table style presets define 8 distinct palettes and valid ids', () => {
  assert.equal(TABLE_STYLE_PRESETS.length, 8);
  const ids = new Set(TABLE_STYLE_PRESETS.map((p) => p.id));
  assert.equal(ids.size, 8);
  for (const id of ['default', 'blue', 'green', 'purple', 'amber', 'slate', 'minimal', 'three-line']) {
    assert.equal(isValidTableStylePreset(id), true);
  }
  assert.equal(isValidTableStylePreset('unknown-style'), false);
  assert.equal(isValidTableStylePreset(''), false);
});

test('applyTableStylePreset applies header, banded rows, and first column defaults cleanly', () => {
  assert.deepEqual(
    applyTableStylePreset(DEFAULT_TABLE_STYLE_STATE, 'blue'),
    { preset: 'blue', header: true, bandedRows: true, firstCol: false },
  );
  assert.deepEqual(
    applyTableStylePreset({ preset: 'blue', header: true, bandedRows: true, firstCol: true }, 'green'),
    { preset: 'green', header: true, bandedRows: true, firstCol: true },
  );
  assert.deepEqual(
    applyTableStylePreset({ preset: 'blue', header: true, bandedRows: true, firstCol: true }, 'minimal'),
    { preset: 'minimal', header: true, bandedRows: false, firstCol: true },
  );
  assert.deepEqual(
    applyTableStylePreset({ preset: 'blue', header: true, bandedRows: true, firstCol: true }, 'three-line'),
    { preset: 'three-line', header: true, bandedRows: false, firstCol: false },
  );
  assert.deepEqual(
    applyTableStylePreset({ preset: 'slate', header: true, bandedRows: true, firstCol: true }, 'default'),
    { preset: 'default', header: true, bandedRows: false, firstCol: false },
  );
});

test('readTableDataStyle safely falls back to default for unknown presets', () => {
  assert.deepEqual(
    readTableDataStyle({ header: true, stylePreset: 'amber', bandedRows: true, firstCol: false }),
    { preset: 'amber', header: true, bandedRows: true, firstCol: false },
  );
  assert.deepEqual(
    readTableDataStyle({ header: false, stylePreset: 'invalid' as 'default' }),
    { preset: 'default', header: false, bandedRows: false, firstCol: false },
  );
});

test('buildExportTableStyleCss includes all preset skins, striping, first-col, three-line, and print color adjust', () => {
  const css = buildExportTableStyleCss();
  for (const id of ['blue', 'green', 'purple', 'amber', 'slate', 'minimal', 'three-line']) {
    assert.match(css, new RegExp(`data-table-style="${id}"`));
  }
  assert.match(css, /data-banded-rows="true"/);
  assert.match(css, /data-first-col="true"/);
  assert.match(css, /print-color-adjust:\s*exact/);
  assert.ok(!css.includes('!important'), 'preset CSS must never use !important so manual cell fills win');
});
