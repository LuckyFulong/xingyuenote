import type { RemoteTransport } from './syncEngine.ts';

export const LAN_CRYPTO_PREFIX = 'XYENC1:';

const IV_BYTES = 12;

export function isValidLanSyncKey(keyHex: string | undefined | null): boolean {
  return typeof keyHex === 'string' && /^[0-9a-f]{64}$/i.test(keyHex.trim());
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function importAesGcmKey(keyHex: string, usages: KeyUsage[]): Promise<CryptoKey> {
  if (!isValidLanSyncKey(keyHex)) {
    throw new Error('局域网加密密钥无效，请重新扫码配对');
  }
  const raw = hexToBytes(keyHex);
  return globalThis.crypto.subtle.importKey('raw', toArrayBuffer(raw), { name: 'AES-GCM' }, false, usages);
}

export async function encryptLanText(plaintext: string, keyHex: string, aad: string): Promise<string> {
  const key = await importAesGcmKey(keyHex, ['encrypt']);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plainBytes = new TextEncoder().encode(plaintext);
  const aadBytes = new TextEncoder().encode(aad);
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
    },
    key,
    toArrayBuffer(plainBytes),
  );
  const cipherBytes = new Uint8Array(cipherBuf);
  const combined = new Uint8Array(IV_BYTES + cipherBytes.length);
  combined.set(iv, 0);
  combined.set(cipherBytes, IV_BYTES);
  return `${LAN_CRYPTO_PREFIX}${bytesToBase64(combined)}`;
}

export async function decryptLanText(payload: string, keyHex: string, aad: string): Promise<string> {
  if (!payload.startsWith(LAN_CRYPTO_PREFIX)) {
    // Graceful fallback for legacy plaintext files written before encryption was enabled.
    return payload;
  }
  const b64 = payload.slice(LAN_CRYPTO_PREFIX.length).trim();
  let combined: Uint8Array;
  try {
    combined = base64ToBytes(b64);
  } catch {
    throw new Error('局域网加密数据格式损坏，请重新扫码配对');
  }
  if (combined.length <= IV_BYTES + 16) {
    throw new Error('局域网加密数据长度异常，请重新扫码配对');
  }
  const iv = combined.subarray(0, IV_BYTES);
  const cipherBytes = combined.subarray(IV_BYTES);
  const aadBytes = new TextEncoder().encode(aad);
  const key = await importAesGcmKey(keyHex, ['decrypt']);
  try {
    const plainBuf = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aadBytes),
      },
      key,
      toArrayBuffer(cipherBytes),
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    throw new Error('局域网数据解密失败（密钥不匹配或数据被篡改），请重新扫码配对');
  }
}

export function wrapTransportWithLanEncryption(transport: RemoteTransport, keyHex: string): RemoteTransport {
  if (!isValidLanSyncKey(keyHex)) {
    return transport;
  }
  const normalizedKey = keyHex.trim().toLowerCase();
  const aadFor = (relPath: string) => `xingyuenote-lan-v1:${relPath.replace(/^\/+/, '')}`;

  const getTextWithMeta = transport.getTextWithMeta
    ? async (relPath: string) => {
        const res = await transport.getTextWithMeta!(relPath);
        if (res.text === null) return res;
        return {
          text: await decryptLanText(res.text, normalizedKey, aadFor(relPath)),
          etag: res.etag,
        };
      }
    : undefined;

  const putTextIfMatch = transport.putTextIfMatch
    ? async (relPath: string, text: string, expectedEtag: string | null, contentType?: string) => {
        const encrypted = await encryptLanText(text, normalizedKey, aadFor(relPath));
        return transport.putTextIfMatch!(relPath, encrypted, expectedEtag, contentType);
      }
    : undefined;

  return {
    ...transport,
    async getText(relPath: string) {
      const raw = await transport.getText(relPath);
      if (raw === null) return null;
      return decryptLanText(raw, normalizedKey, aadFor(relPath));
    },
    async putText(relPath: string, text: string, contentType?: string) {
      const encrypted = await encryptLanText(text, normalizedKey, aadFor(relPath));
      return transport.putText(relPath, encrypted, contentType);
    },
    getTextWithMeta,
    putTextIfMatch,
  };
}
