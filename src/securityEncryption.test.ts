import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAllSessionLockKeys,
  clearSessionLockKey,
  decryptAssetBytes,
  decryptBlockFromRest,
  deriveEncryptionKey,
  encryptAssetBytes,
  encryptBlockAtRest,
  EncryptedSectionLockedError,
  extractBlockAssetIds,
  generateSalt,
  getSessionLockKey,
  hashPassword,
  isBlockEncrypted,
  isIdleLockSuspended,
  setSessionLockKey,
  suspendIdleLock,
  verifyPassword,
} from './security.ts';
import type { Block } from './types.ts';

function makeSampleBlock(): Block {
  return {
    id: 'blk_secret_1',
    pageId: 'page_secret_1',
    type: 'text',
    x: 40,
    y: 60,
    width: 600,
    height: null,
    html: '<p>核心商业机密：PEM 催化剂 PtCo 负载量 0.12 mg/cm2</p>',
    table: {
      rows: [['样品', '活性'], ['A1', '1.92 A/cm2']],
      colWidths: [140, 140],
      header: true,
    },
    z: 1,
    bg: 'note',
    updatedAt: 1700000000000,
  };
}

test('AES-256-GCM block encryption scrubs plaintext at rest and round-trips losslessly', async () => {
  const salt = generateSalt();
  const password = 'XingYue!2026#Strong';
  const hash = await hashPassword(password, salt);
  assert.equal(await verifyPassword(password, salt, hash), true);
  assert.equal(await verifyPassword('wrong-password', salt, hash), false);

  const key = await deriveEncryptionKey(password, salt);
  const original = makeSampleBlock();

  const encrypted = await encryptBlockAtRest(original, 'page_secret_1', key);
  assert.equal(isBlockEncrypted(encrypted), true);
  assert.equal(encrypted.html, '');
  assert.equal(encrypted.table, null);
  assert.ok(encrypted.encrypted?.ct && !encrypted.encrypted.ct.includes('商业机密'));
  assert.equal(encrypted.encrypted?.alg, 'AES-256-GCM');

  const decrypted = await decryptBlockFromRest(encrypted, key);
  assert.equal(isBlockEncrypted(decrypted), false);
  assert.equal(decrypted.html, original.html);
  assert.deepEqual(decrypted.table, original.table);
  assert.equal(decrypted.bg, original.bg);
});

test('AES-256-GCM rejects wrong password key and detects ciphertext or AAD tampering', async () => {
  const salt = generateSalt();
  const keyRight = await deriveEncryptionKey('right-pass', salt);
  const keyWrong = await deriveEncryptionKey('wrong-pass', salt);
  const encrypted = await encryptBlockAtRest(makeSampleBlock(), 'sec_1', keyRight);

  await assert.rejects(() => decryptBlockFromRest(encrypted, keyWrong));

  // Tampering with pageId (bound via GCM AAD) must fail authentication
  const tamperedAad: Block = { ...encrypted, pageId: 'page_other' };
  await assert.rejects(() => decryptBlockFromRest(tamperedAad, keyRight));

  // Tampering with ciphertext must fail authentication
  const badCt = encrypted.encrypted!.ct.slice(0, -2) + (encrypted.encrypted!.ct.endsWith('AA') ? 'BB' : 'AA');
  const tamperedCt: Block = {
    ...encrypted,
    encrypted: { ...encrypted.encrypted!, ct: badCt },
  };
  await assert.rejects(() => decryptBlockFromRest(tamperedCt, keyRight));
});

test('In-memory session keyring isolates and clears CryptoKeys cleanly', async () => {
  clearAllSessionLockKeys();
  const salt = generateSalt();
  const key = await deriveEncryptionKey('session-pass', salt);
  setSessionLockKey('sec_a', key);
  assert.equal(getSessionLockKey('sec_a'), key);
  clearSessionLockKey('sec_a');
  assert.equal(getSessionLockKey('sec_a'), undefined);
});

test('AES-256-GCM asset encryption round-trips binary payloads and rejects wrong key or lockTargetId', async () => {
  const salt = generateSalt();
  const keyRight = await deriveEncryptionKey('asset-right-pass', salt);
  const keyWrong = await deriveEncryptionKey('asset-wrong-pass', salt);
  const plain = new TextEncoder().encode('%PDF-1.7 secret attachment bytes 1234567890');

  const { cipherBytes, envelope } = await encryptAssetBytes(plain, 'page_secret_1', keyRight);
  assert.equal(envelope.alg, 'AES-256-GCM');
  assert.equal(envelope.lockTargetId, 'page_secret_1');
  assert.notEqual(new TextDecoder().decode(cipherBytes).includes('%PDF-1.7'), true);

  const decrypted = await decryptAssetBytes(cipherBytes, envelope, keyRight);
  assert.deepEqual(decrypted, plain);

  await assert.rejects(() => decryptAssetBytes(cipherBytes, envelope, keyWrong));
  await assert.rejects(() => decryptAssetBytes(cipherBytes, { ...envelope, lockTargetId: 'page_other' }, keyRight));
  const tampered = cipherBytes.slice();
  tampered[0] ^= 0xff;
  await assert.rejects(() => decryptAssetBytes(tampered, envelope, keyRight));
});

test('encryptBlockAtRest preserves opaque assetIds for GC, sync, and backups without leaking content', async () => {
  const salt = generateSalt();
  const key = await deriveEncryptionKey('asset-ids-pass', salt);
  const block: Block = {
    ...makeSampleBlock(),
    html: '<p>Secret <img data-asset-id="ast-inline-1" /></p>',
    attachment: { assetId: 'ast-pdf-2', name: '机密合同.pdf', size: 1024, mime: 'application/pdf' },
  };
  const encrypted = await encryptBlockAtRest(block, 'page_secret_1', key);
  assert.deepEqual(encrypted.encrypted?.assetIds?.sort(), ['ast-inline-1', 'ast-pdf-2']);
  assert.deepEqual(extractBlockAssetIds(encrypted).sort(), ['ast-inline-1', 'ast-pdf-2']);
  assert.equal(encrypted.attachment, null);
});

test('suspendIdleLock reference-counts nested imports and EncryptedSectionLockedError signals Fail-Closed', () => {
  assert.equal(isIdleLockSuspended(), false);
  const resume1 = suspendIdleLock();
  assert.equal(isIdleLockSuspended(), true);
  const resume2 = suspendIdleLock();
  assert.equal(isIdleLockSuspended(), true);
  resume1();
  assert.equal(isIdleLockSuspended(), true);
  resume1(); // idempotent double-call must not underflow
  assert.equal(isIdleLockSuspended(), true);
  resume2();
  assert.equal(isIdleLockSuspended(), false);

  const err = new EncryptedSectionLockedError('sec_locked');
  assert.equal(err.name, 'EncryptedSectionLockedError');
  assert.equal(err.lockTargetId, 'sec_locked');
  assert.ok(err instanceof Error);
});
