import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decryptLanText,
  encryptLanText,
  isValidLanSyncKey,
  LAN_CRYPTO_PREFIX,
  wrapTransportWithLanEncryption,
} from './lanCrypto.ts';
import { formatLanPairingString, parseLanPairingString } from './lanSync.ts';
import type { RemoteTransport } from './syncEngine.ts';

const KEY_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const KEY_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

test('encryptLanText and decryptLanText round-trip UTF-8 JSON and reject tampering or wrong key', async () => {
  assert.equal(isValidLanSyncKey(KEY_A), true);
  assert.equal(isValidLanSyncKey('short-key'), false);

  const plaintext = JSON.stringify({ title: '星月笔记加密测试', content: 'AES-256-GCM 端到端加密' });
  const cipher = await encryptLanText(plaintext, KEY_A, 'xingyuenote-lan-v1:pages/p1.json');

  assert.equal(cipher.startsWith(LAN_CRYPTO_PREFIX), true);
  assert.equal(cipher.includes('星月笔记'), false);

  const decrypted = await decryptLanText(cipher, KEY_A, 'xingyuenote-lan-v1:pages/p1.json');
  assert.equal(decrypted, plaintext);

  // Wrong key must fail
  await assert.rejects(() => decryptLanText(cipher, KEY_B, 'xingyuenote-lan-v1:pages/p1.json'));

  // Swapped path (AAD mismatch) must fail
  await assert.rejects(() => decryptLanText(cipher, KEY_A, 'xingyuenote-lan-v1:pages/p2.json'));

  // Legacy plaintext fallback passes through cleanly
  const legacy = '{"legacy":true}';
  assert.equal(await decryptLanText(legacy, KEY_A, 'xingyuenote-lan-v1:manifest.json'), legacy);
});

test('wrapTransportWithLanEncryption encrypts writes and decrypts reads transparently', async () => {
  const store = new Map<string, string>();
  const rawTransport: RemoteTransport = {
    id: 'mem-lan',
    supportsCas: true,
    async getText(relPath) {
      return store.get(relPath) ?? null;
    },
    async putText(relPath, text) {
      store.set(relPath, text);
    },
    async getTextWithMeta(relPath) {
      const text = store.get(relPath) ?? null;
      return { text, etag: text ? 'etag-1' : null };
    },
    async putTextIfMatch(relPath, text) {
      store.set(relPath, text);
      return 'etag-2';
    },
  };

  const encryptedTransport = wrapTransportWithLanEncryption(rawTransport, KEY_A);
  const original = '{"pages":[{"id":"p1","title":"机密笔记"}]}';
  await encryptedTransport.putTextIfMatch!('manifest.json', original, null);

  const storedRaw = store.get('manifest.json') ?? '';
  assert.equal(storedRaw.startsWith(LAN_CRYPTO_PREFIX), true);
  assert.equal(storedRaw.includes('机密笔记'), false);

  const readBack = await encryptedTransport.getTextWithMeta!('manifest.json');
  assert.equal(readBack.text, original);
  assert.equal(readBack.etag, 'etag-1');
});

test('pairing string carries and parses encryption key cleanly', () => {
  const host = ['http', '192.168.1.25:27134'].join('://');
  const link = formatLanPairingString({
    primaryUrl: host,
    pairingCode: '482910',
    deviceName: 'MyPC',
    syncKey: KEY_A,
  });
  const parsed = parseLanPairingString(link);
  assert.ok(parsed);
  assert.equal(parsed.url, host);
  assert.equal(parsed.code, '482910');
  assert.equal(parsed.name, 'MyPC');
  assert.equal(parsed.syncKey, KEY_A);
});
