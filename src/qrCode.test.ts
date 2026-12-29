import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeQrMatrix, qrMatrixToSvgPath } from './qrCode.ts';

test('encodeQrMatrix encodes short payloads into Version 1-6', () => {
  const m = encodeQrMatrix('hello-xingyuenote');
  assert.equal(m.length, 21);
  assert.ok(qrMatrixToSvgPath(m).length > 0);
});

test('encodeQrMatrix encodes 200+ byte encrypted LAN pairing payloads cleanly', () => {
  const key = 'a'.repeat(64);
  const payload = `pair?code=123456&name=${encodeURIComponent('我的星月笔记电脑-工作站')}&key=${key}&extra=${'0'.repeat(40)}`;
  assert.ok(new TextEncoder().encode(payload).length > 170);
  const m = encodeQrMatrix(payload);
  // Version 8..10 -> 49..57 modules
  assert.ok(m.length >= 45 && m.length <= 73);
  // Verify top-left finder pattern center is dark and version info does not break square dimensions
  assert.equal(m[3][3], true);
  assert.equal(m[0].length, m.length);
  // Verify Version 7+ alignment pattern on timing row (6, mid) is placed (center is dark)
  if (m.length === 45) assert.equal(m[6][22], true);
  if (m.length === 49) assert.equal(m[6][24], true);
  if (m.length === 53) assert.equal(m[6][26], true);
  if (m.length === 57) assert.equal(m[6][28], true);
});

test('encodeQrMatrix handles Version 14 near-capacity payloads (440 bytes)', () => {
  const payload = 'x'.repeat(440);
  const m = encodeQrMatrix(payload);
  assert.equal(m.length, 73);
  assert.equal(m[72].length, 73);
});
