import type { Asset, AttachmentData, Block, EncryptedAssetEnvelope, EncryptedBlockEnvelope, ImageData, InkData, Page, Section, TableData } from './types';

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const WEB_CRYPTO_UNAVAILABLE_MSG =
  '当前页面处于非加密 HTTP 环境（或浏览器禁用了 Web Crypto），无法安全设置或验证密码锁；请改用 HTTPS 或 localhost 访问。';

export function generateSalt(): string {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error(WEB_CRYPTO_UNAVAILABLE_MSG);
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/**
 * Derive a salted PBKDF2-SHA256 verifier.
 * Fails closed when Web Crypto is unavailable instead of silently degrading to weak hashes.
 */
export async function hashPassword(password: string, salt: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(WEB_CRYPTO_UNAVAILABLE_MSG);
  }
  const enc = new TextEncoder();
  try {
    const baseKey = await subtle.importKey(
      'raw',
      enc.encode(password),
      'PBKDF2',
      false,
      ['deriveBits'],
    );
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' },
      baseKey,
      256,
    );
    return `pbkdf2:${toHex(new Uint8Array(bits))}`;
  } catch {
    throw new Error('密码派生失败：当前环境无法执行 PBKDF2-SHA256，请使用支持 Web Crypto 的安全上下文（HTTPS 或 localhost）');
  }
}

export async function verifyPassword(password: string, salt: string, expectedHash: string): Promise<boolean> {
  if (!password || !salt || !expectedHash) return false;
  if (!expectedHash.startsWith('pbkdf2:')) {
    throw new Error('检测到不安全的旧版密码哈希格式，已拒绝静默降级验证；请重置该保护锁');
  }
  const candidate = await hashPassword(password, salt);
  if (candidate.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < candidate.length; i += 1) {
    diff |= candidate.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Derive a domain-separated non-extractable AES-256-GCM CryptoKey from password + salt.
 * Uses a distinct salt prefix (`enc:v1:`) so the verification hash can never be reused as an encryption key.
 */
export async function deriveEncryptionKey(password: string, salt: string): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(WEB_CRYPTO_UNAVAILABLE_MSG);
  }
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode(`enc:v1:${salt}`), iterations: 100000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Volatile in-memory session keyring; keys are never serialized to storage or disk. */
const sessionLockKeys = new Map<string, CryptoKey>();

export function setSessionLockKey(targetId: string, key: CryptoKey): void {
  sessionLockKeys.set(targetId, key);
}

export function getSessionLockKey(targetId: string): CryptoKey | undefined {
  return sessionLockKeys.get(targetId);
}

export function clearSessionLockKey(targetId: string): void {
  sessionLockKeys.delete(targetId);
}

export function clearAllSessionLockKeys(): void {
  sessionLockKeys.clear();
}

let idleLockSuspendDepth = 0;

/** Suspend idle auto-lock during long-running bulk imports so unlocked encrypted sections stay writable. */
export function suspendIdleLock(): () => void {
  idleLockSuspendDepth += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    idleLockSuspendDepth = Math.max(0, idleLockSuspendDepth - 1);
  };
}

export function isIdleLockSuspended(): boolean {
  return idleLockSuspendDepth > 0;
}

export class EncryptedSectionLockedError extends Error {
  readonly lockTargetId: string;
  constructor(lockTargetId: string, message = '加密分节或页面已锁定，已阻止明文写入，请先解锁后再继续') {
    super(message);
    this.name = 'EncryptedSectionLockedError';
    this.lockTargetId = lockTargetId;
  }
}

export function isBlockEncrypted(block: Pick<Block, 'encrypted'> | null | undefined): boolean {
  return Boolean(block?.encrypted && block.encrypted.v === 1 && block.encrypted.alg === 'AES-256-GCM' && block.encrypted.ct);
}

export function isAssetEncrypted(asset: Pick<Asset, 'encrypted'> | null | undefined): asset is Asset & { encrypted: EncryptedAssetEnvelope } {
  return Boolean(
    asset?.encrypted
    && asset.encrypted.v === 1
    && asset.encrypted.alg === 'AES-256-GCM'
    && asset.encrypted.iv
    && asset.encrypted.lockTargetId,
  );
}

const INLINE_ASSET_ID_RE = /data-asset-id="([^"]+)"/g;

/** Collect all asset IDs referenced by a block (plaintext or encrypted envelope). */
export function extractBlockAssetIds(block: Pick<Block, 'html' | 'table' | 'image' | 'attachment' | 'encrypted'>): string[] {
  const ids = new Set<string>();
  if (block.image?.assetId) ids.add(block.image.assetId);
  if (block.attachment?.assetId) ids.add(block.attachment.assetId);
  const scan = (html: string | undefined) => {
    if (!html || !html.includes('data-asset-id')) return;
    INLINE_ASSET_ID_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_ASSET_ID_RE.exec(html))) ids.add(m[1]);
  };
  scan(block.html);
  for (const row of block.table?.rows ?? []) {
    for (const cell of row) scan(cell);
  }
  for (const id of block.encrypted?.assetIds ?? []) {
    if (id) ids.add(id);
  }
  return [...ids];
}

/** Encrypt raw attachment/image bytes with AES-256-GCM bound to lockTargetId. */
export async function encryptAssetBytes(
  plainBytes: Uint8Array,
  lockTargetId: string,
  key: CryptoKey,
): Promise<{ cipherBytes: Uint8Array; envelope: EncryptedAssetEnvelope }> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error(WEB_CRYPTO_UNAVAILABLE_MSG);
  }
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const aad = new TextEncoder().encode(`xingyuenote:asset:v1:${lockTargetId}`);
  const cipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    plainBytes as BufferSource,
  );
  return {
    cipherBytes: new Uint8Array(cipherBuf),
    envelope: {
      v: 1,
      alg: 'AES-256-GCM',
      lockTargetId,
      iv: bytesToBase64(iv),
    },
  };
}

/** Decrypt raw attachment/image bytes encrypted with encryptAssetBytes. */
export async function decryptAssetBytes(
  cipherBytes: Uint8Array,
  envelope: EncryptedAssetEnvelope,
  key: CryptoKey,
): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(WEB_CRYPTO_UNAVAILABLE_MSG);
  }
  const iv = base64ToBytes(envelope.iv);
  const aad = new TextEncoder().encode(`xingyuenote:asset:v1:${envelope.lockTargetId}`);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad },
    key,
    cipherBytes as BufferSource,
  );
  return new Uint8Array(plainBuf);
}

interface EncryptedBlockPayload {
  html: string;
  table: TableData | null;
  image?: ImageData | null;
  attachment?: AttachmentData | null;
  ink?: InkData | null;
}

/**
 * Encrypts a block's sensitive content fields into an authenticated AES-256-GCM envelope
 * and scrubs plaintext fields so IndexedDB, local shards, backups, and cloud sync only store ciphertext.
 */
export async function encryptBlockAtRest(
  block: Block,
  lockTargetId: string,
  key: CryptoKey,
): Promise<Block> {
  if (isBlockEncrypted(block) && block.encrypted?.lockTargetId === lockTargetId) {
    return block;
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error(WEB_CRYPTO_UNAVAILABLE_MSG);
  }
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const assetIds = extractBlockAssetIds(block);
  const payload: EncryptedBlockPayload = {
    html: block.html,
    table: block.table,
    image: block.image ?? null,
    attachment: block.attachment ?? null,
    ink: block.ink ?? null,
  };
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const aad = new TextEncoder().encode(`xingyuenote:block:v1:${block.id}:${block.pageId}:${lockTargetId}`);
  const cipherBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    plaintext,
  );
  const envelope: EncryptedBlockEnvelope = {
    v: 1,
    alg: 'AES-256-GCM',
    lockTargetId,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
    ...(assetIds.length > 0 ? { assetIds } : {}),
  };
  return {
    ...block,
    html: '',
    table: null,
    image: null,
    attachment: null,
    ink: null,
    encrypted: envelope,
  };
}

/**
 * Authenticates and decrypts an AES-256-GCM encrypted block back into an editable in-memory Block.
 * Throws if the key is wrong or the ciphertext/metadata was tampered with.
 */
export async function decryptBlockFromRest(block: Block, key: CryptoKey): Promise<Block> {
  if (!isBlockEncrypted(block) || !block.encrypted) {
    return block;
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error(WEB_CRYPTO_UNAVAILABLE_MSG);
  }
  const env = block.encrypted;
  const iv = base64ToBytes(env.iv);
  const ct = base64ToBytes(env.ct);
  const aad = new TextEncoder().encode(`xingyuenote:block:v1:${block.id}:${block.pageId}:${env.lockTargetId}`);
  const plainBuf = await subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad },
    key,
    ct as BufferSource,
  );
  const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as EncryptedBlockPayload;
  const restored: Block = {
    ...block,
    html: typeof parsed.html === 'string' ? parsed.html : '',
    table: parsed.table ?? null,
    image: parsed.image ?? null,
    attachment: parsed.attachment ?? null,
    ink: parsed.ink ?? null,
  };
  delete restored.encrypted;
  return restored;
}

/**
 * Resolves the governing lock target id for a page (page-level lock takes precedence over section-level lock).
 */
export function resolveLockTargetId(
  page: Pick<Page, 'id' | 'sectionId' | 'lockHash'> | null | undefined,
  section: Pick<Section, 'id' | 'lockHash'> | null | undefined,
): string | null {
  if (!page) return null;
  if (page.lockHash) return page.id;
  if (section?.lockHash) return section.id;
  return null;
}

export function isSectionLocked(
  section: Pick<Section, 'id' | 'lockHash'> | null | undefined,
  unlockedIds: readonly string[],
): boolean {
  if (!section?.lockHash) return false;
  return !unlockedIds.includes(section.id);
}

export function isPageLocked(
  page: Pick<Page, 'id' | 'sectionId' | 'lockHash'> | null | undefined,
  section: Pick<Section, 'id' | 'lockHash'> | null | undefined,
  unlockedIds: readonly string[],
): boolean {
  if (!page) return false;
  if (section?.lockHash && !unlockedIds.includes(section.id)) return true;
  if (page.lockHash && !unlockedIds.includes(page.id)) return true;
  return false;
}
