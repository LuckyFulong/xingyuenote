import { getMetaValue, setMetaValue, type Snapshot } from './db.ts';
import type { Asset, Block, EncryptedAssetEnvelope, Notebook, Page, Section } from './types';
import { collectTemplateAssetIds, loadCustomTemplates, type PageTemplate, type TemplateBlockBlueprint } from './pageTemplates.ts';
import { safeRandomId, sha256BlobHex, sha256Hex as sharedSha256Hex } from './cryptoHash.ts';
import {
  extractExtFromName,
  getVaultAttachmentBlob,
  hasNativeAttachmentVault,
  hasVaultAttachment,
  putVaultAttachment,
} from './attachmentVault.ts';
import { hasNativeSqlite } from './sqliteBridge.ts';

export interface RemoteVersionedText {
  text: string | null;
  etag?: string | null;
}

export interface RemoteConditionalText {
  notModified: boolean;
  text: string | null;
  etag?: string | null;
}

export class RemotePreconditionError extends Error {
  constructor(message = '云端同步清单已被其他设备更新，需要重新合并') {
    super(message);
    this.name = 'RemotePreconditionError';
  }
}

export interface RemoteFileEntry {
  name: string;
  relPath: string;
  lastModifiedMs?: number;
  size?: number;
}

export interface RemoteTransport {
  readonly id: string;
  readonly supportsCas?: boolean;
  /** Optional per-transport concurrency cap (e.g. 2 for strict rate-limited providers like Jianguoyun). */
  readonly preferredConcurrency?: number;
  getText(relPath: string): Promise<string | null>;
  putText(relPath: string, text: string, contentType?: string): Promise<void>;
  getTextWithMeta?(relPath: string): Promise<RemoteVersionedText>;
  /** Optional ETag conditional GET (If-None-Match) returning HTTP 304 fast-path when unchanged. */
  getTextIfModified?(relPath: string, knownEtag: string): Promise<RemoteConditionalText>;
  putTextIfMatch?(relPath: string, text: string, expectedEtag: string | null, contentType?: string): Promise<string | null>;
  /** Optional native streaming binary upload directly from local CAS vault. */
  putVaultFile?(relPath: string, sha256: string, ext: string, contentType?: string): Promise<boolean>;
  /** Optional native streaming binary download directly into local CAS vault. */
  getVaultFile?(relPath: string, sha256: string, ext: string): Promise<{ ok: boolean; bytes: number } | null>;
  /** Optional directory listing for remote orphan asset cleanup. */
  listFiles?(dirPath: string): Promise<RemoteFileEntry[]>;
  /** Optional file deletion for remote orphan asset cleanup. */
  deleteFile?(relPath: string): Promise<boolean>;
}

export interface SyncAssetMeta {
  hash: string;
  mime: string;
  name: string;
  naturalWidth: number;
  naturalHeight: number;
  size?: number;
  ext?: string;
  binaryFormat?: 'bin' | 'json';
  encrypted?: EncryptedAssetEnvelope;
}

export interface SyncPageEntry {
  meta: Page;
  contentHash: string;
  updatedAt: number;
  shardPath?: string;
}

export interface SyncManifest {
  version: 2;
  app: 'mynote';
  updatedAt: number;
  deviceId: string;
  notebooks: Notebook[];
  sections: Section[];
  pages: Record<string, SyncPageEntry>;
  assets: Record<string, SyncAssetMeta>;
  customTemplates?: PageTemplate[];
}

export interface SyncPagePayload {
  version: 2;
  page: Page;
  blocks: Block[];
  assets: Record<string, SyncAssetMeta>;
}

export interface PageConflict {
  pageId: string;
  localPage: Page;
  remotePage: Page;
  localBlockCount: number;
  remoteBlockCount: number;
  remotePayload: SyncPagePayload;
}

export interface EntityConflict {
  kind: 'notebook' | 'section';
  entityId: string;
  name: string;
  conflictingFields: string[];
  local: Notebook | Section;
  remote: Notebook | Section;
}

export type PageConflictResolution = 'local' | 'remote' | 'both';
export type EntityConflictResolution = 'local' | 'remote';

export interface IncrementalSyncStats {
  pushedPages: number;
  pulledPages: number;
  uploadedAssets: number;
  downloadedAssets: number;
}

export type IncrementalSyncResult =
  | {
      status: 'noop' | 'pushed' | 'pulled' | 'synced';
      manifest: SyncManifest;
      stats: IncrementalSyncStats;
      message: string;
      degradedCas?: boolean;
      remoteEtag?: string | null;
    }
  | {
      status: 'conflict';
      conflicts: PageConflict[];
      entityConflicts?: EntityConflict[];
      remoteManifest: SyncManifest;
      message: string;
    };

const INLINE_ASSET_RE = /data-asset-id="([^"]+)"/g;
const IMG_SRC_ATTR_RE = /(<img\b[^>]*?)\s+src="blob:[^"]*"/gi;
const blobHashCache = new WeakMap<Blob, string>();

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  return sharedSha256Hex(input);
}

export async function hashBlob(blob: Blob): Promise<string> {
  const cached = blobHashCache.get(blob);
  if (cached) return cached;
  const h = await sha256BlobHex(blob);
  blobHashCache.set(blob, h);
  return h;
}

export async function hashAsset(asset: Asset): Promise<string> {
  if (asset.sha256) return asset.sha256;
  const h = await hashBlob(asset.blob);
  asset.sha256 = h;
  return h;
}

function stripVolatileBlobSrc(html: string): string {
  return html.replace(IMG_SRC_ATTR_RE, '$1');
}

function normalizeStrokeForSync(s: import('./types').InkStroke) {
  return {
    tool: s.tool,
    color: s.color,
    width: s.width,
    points: s.points,
    pressures: s.pressures ?? null,
    anchorBlockId: s.anchorBlockId ?? null,
  };
}

function normalizeBlockForSync(block: Block): Block {
  return {
    ...block,
    html: stripVolatileBlobSrc(block.html),
    table: block.table
      ? { ...block.table, rows: block.table.rows.map((row) => row.map(stripVolatileBlobSrc)) }
      : block.table,
  };
}

function canonicalBlockForHash(block: Block) {
  const normalized = normalizeBlockForSync(block);
  return {
    id: normalized.id,
    pageId: normalized.pageId,
    type: normalized.type,
    x: normalized.x,
    y: normalized.y,
    positionLocked: normalized.positionLocked ?? false,
    width: normalized.width,
    height: normalized.height ?? null,
    html: normalized.html,
    table: normalized.table ?? null,
    image: normalized.image ?? null,
    attachment: normalized.attachment ?? null,
    ink: normalized.ink
      ? {
          width: normalized.ink.width,
          height: normalized.ink.height,
          strokes: normalized.ink.strokes.map(normalizeStrokeForSync),
        }
      : null,
    z: normalized.z,
    bg: normalized.bg ?? null,
    ...(normalized.encrypted ? { encrypted: normalized.encrypted } : {}),
  };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function collectBlockAssetIds(blocks: readonly Block[]): string[] {
  const ids = new Set<string>();
  const scanHtml = (html: string) => {
    if (!html || !html.includes('data-asset-id')) return;
    INLINE_ASSET_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_ASSET_RE.exec(html))) ids.add(m[1]);
  };
  for (const b of blocks) {
    if (b.image?.assetId) ids.add(b.image.assetId);
    if (b.attachment?.assetId) ids.add(b.attachment.assetId);
    scanHtml(b.html);
    for (const row of b.table?.rows ?? []) {
      for (const cell of row) scanHtml(cell);
    }
    for (const id of b.encrypted?.assetIds ?? []) {
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

function rewriteAssetIdsInHtml(html: string, map: Map<string, string>): string {
  if (!html || !html.includes('data-asset-id')) return html;
  return html.replace(/data-asset-id="([^"]+)"/g, (full, id: string) => {
    const next = map.get(id);
    return next ? `data-asset-id="${next}"` : full;
  });
}

function rewriteAssetIdsInBlock(block: Block, map: Map<string, string>, newPageId?: string): Block {
  if (map.size === 0 && !newPageId) return block;
  const pageId = newPageId ?? block.pageId;
  return {
    ...block,
    pageId,
    html: rewriteAssetIdsInHtml(block.html, map),
    table: block.table
      ? {
          ...block.table,
          rows: block.table.rows.map((row) => row.map((cell) => rewriteAssetIdsInHtml(cell, map))),
        }
      : block.table,
    image: block.image
      ? { ...block.image, assetId: map.get(block.image.assetId) ?? block.image.assetId }
      : block.image,
    attachment: block.attachment
      ? { ...block.attachment, assetId: map.get(block.attachment.assetId) ?? block.attachment.assetId }
      : block.attachment,
  };
}

export async function computePageContentHash(page: Page, blocks: readonly Block[]): Promise<string> {
  const normalizedBlocks = blocks
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(canonicalBlockForHash);
  const canonical = canonicalJson({
    schemaVersion: 2,
    page: {
      id: page.id,
      sectionId: page.sectionId,
      title: page.title,
      order: page.order,
      parentId: page.parentId ?? null,
      collapsed: page.collapsed ?? false,
      ...(page.pinned ? { pinned: true, pinnedAt: page.pinnedAt ?? 0 } : {}),
      lockHash: page.lockHash ?? null,
      lockSalt: page.lockSalt ?? null,
      lockHint: page.lockHint ?? null,
      overlayStrokes: (page.overlayStrokes ?? []).map(normalizeStrokeForSync),
      ...(page.connectors?.length
        ? {
            connectors: page.connectors
              .slice()
              .sort((a, b) => a.id.localeCompare(b.id)),
          }
        : {}),
      createdAt: page.createdAt,
    },
    blocks: normalizedBlocks,
  });
  return sha256Hex(canonical);
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const mime = blob.type || 'application/octet-stream';
  return `data:${mime};base64,${btoa(binary)}`;
}

function dataUrlToBlob(dataUrl: string, fallbackMime: string): Blob {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/i.exec(dataUrl);
  if (!match) throw new Error('云端资源格式无效');
  const mime = (match[1] || fallbackMime || 'application/octet-stream').toLowerCase();
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function rewriteTemplateAssetIds(tpl: PageTemplate, map: Map<string, string>): PageTemplate {
  if (map.size === 0) return tpl;
  const remapBp = (bp: TemplateBlockBlueprint): TemplateBlockBlueprint => ({
    ...bp,
    html: rewriteAssetIdsInHtml(bp.html, map),
    table: bp.table
      ? { ...bp.table, rows: bp.table.rows.map((row) => row.map((cell) => rewriteAssetIdsInHtml(cell, map))) }
      : bp.table,
    image: bp.image ? { ...bp.image, assetId: map.get(bp.image.assetId) ?? bp.image.assetId } : bp.image,
    attachment: bp.attachment ? { ...bp.attachment, assetId: map.get(bp.attachment.assetId) ?? bp.attachment.assetId } : bp.attachment,
  });
  return {
    ...tpl,
    ...(tpl.html !== undefined ? { html: rewriteAssetIdsInHtml(tpl.html, map) } : {}),
    ...(tpl.blocks ? { blocks: tpl.blocks.map(remapBp) } : {}),
  };
}

function mergeEntityRecord<T extends Record<string, unknown>>(
  local: T,
  remote: T,
  base: T | undefined,
  resolution?: EntityConflictResolution,
): { merged: T; conflictingFields: string[] } {
  const keys = new Set([
    ...Object.keys(local),
    ...Object.keys(remote),
    ...(base ? Object.keys(base) : []),
  ]);
  const out: Record<string, unknown> = {};
  const conflictingFields: string[] = [];
  for (const key of keys) {
    const lVal = local[key];
    const rVal = remote[key];
    const bVal = base?.[key];
    const lJson = canonicalJson(lVal);
    const rJson = canonicalJson(rVal);
    const bJson = base ? canonicalJson(bVal) : null;
    if (lJson === rJson) {
      if (lVal !== undefined) out[key] = lVal;
    } else if (bJson !== null && lJson === bJson) {
      if (rVal !== undefined) out[key] = rVal;
    } else if (bJson !== null && rJson === bJson) {
      if (lVal !== undefined) out[key] = lVal;
    } else {
      conflictingFields.push(key);
      if (resolution === 'remote') {
        if (rVal !== undefined) out[key] = rVal;
      } else if (resolution === 'local') {
        if (lVal !== undefined) out[key] = lVal;
      } else {
        if (rVal !== undefined && lVal === undefined) out[key] = rVal;
        else if (lVal !== undefined) out[key] = lVal;
      }
    }
  }
  return { merged: out as T, conflictingFields };
}

function mergeEntities<T extends { id: string }>(
  localList: readonly T[],
  remoteList: readonly T[],
  baseList: readonly T[],
  kind?: 'notebook' | 'section',
  entityResolutions?: Record<string, EntityConflictResolution>,
  conflictsOut?: EntityConflict[],
): T[] {
  const localMap = new Map(localList.map((item) => [item.id, item]));
  const remoteMap = new Map(remoteList.map((item) => [item.id, item]));
  const baseMap = new Map(baseList.map((item) => [item.id, item]));
  const allIds = new Set([...localMap.keys(), ...remoteMap.keys()]);
  const merged: T[] = [];

  for (const id of allIds) {
    const l = localMap.get(id);
    const r = remoteMap.get(id);
    const b = baseMap.get(id);
    if (l && r) {
      const lStr = canonicalJson(l);
      const rStr = canonicalJson(r);
      const bStr = b ? canonicalJson(b) : null;
      if (lStr === rStr) merged.push(l);
      else if (bStr && lStr === bStr) merged.push(r);
      else if (bStr && rStr === bStr) merged.push(l);
      else {
        const res = entityResolutions?.[id];
        const { merged: rec, conflictingFields } = mergeEntityRecord(
          l as Record<string, unknown>,
          r as Record<string, unknown>,
          b as Record<string, unknown> | undefined,
          res,
        );
        if (kind && conflictsOut && conflictingFields.length > 0 && !res) {
          const name = String((l as Record<string, unknown>).name ?? (r as Record<string, unknown>).name ?? id);
          conflictsOut.push({
            kind,
            entityId: id,
            name,
            conflictingFields,
            local: l as unknown as Notebook | Section,
            remote: r as unknown as Notebook | Section,
          });
        }
        merged.push(rec as T);
      }
    } else if (l && !r) {
      // Preserve local entity if created since base OR edited locally after base
      if (!b || canonicalJson(l) !== canonicalJson(b)) merged.push(l);
    } else if (r && !l) {
      // Preserve remote entity if created since base OR edited remotely after base
      if (!b || canonicalJson(r) !== canonicalJson(b)) merged.push(r);
    }
  }
  return merged;
}

const BASE_MANIFEST_PREFIX = 'mynote.sync.baseManifest.v2.';
const BASE_ETAG_PREFIX = 'mynote.sync.baseEtag.v2.';
const SYNC_CONCURRENCY = 5;

function canUseDurableMetaStore(): boolean {
  return hasNativeSqlite() || typeof indexedDB !== 'undefined';
}

export function loadBaseManifest(scopeKey: string): SyncManifest | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${BASE_MANIFEST_PREFIX}${scopeKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SyncManifest;
    return parsed?.version === 2 ? parsed : null;
  } catch {
    return null;
  }
}

export function saveBaseManifest(scopeKey: string, manifest: SyncManifest): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(`${BASE_MANIFEST_PREFIX}${scopeKey}`, JSON.stringify(manifest));
}

/**
 * Load the 3-way sync base manifest from durable SQLite/IndexedDB meta store
 * (bypassing the 5MB localStorage ceiling for large libraries), with seamless
 * one-time migration from legacy localStorage entries.
 */
export async function loadBaseManifestAsync(scopeKey: string): Promise<SyncManifest | null> {
  const key = `${BASE_MANIFEST_PREFIX}${scopeKey}`;
  if (canUseDurableMetaStore()) {
    try {
      const stored = await getMetaValue<SyncManifest>(key);
      if (stored?.version === 2) return stored;
    } catch (err) {
      console.warn('[mynote] failed to read baseManifest from DB meta store:', err);
    }
  }
  const legacy = loadBaseManifest(scopeKey);
  if (legacy && canUseDurableMetaStore()) {
    void setMetaValue(key, legacy, { bumpGeneration: false })
      .then(() => {
        try { localStorage.removeItem(key); } catch { /* noop */ }
      })
      .catch(() => {});
  }
  return legacy;
}

/**
 * Persist the 3-way sync base manifest into durable SQLite/IndexedDB meta store.
 * Surfaces write failures instead of silently swallowing QuotaExceededError.
 */
export async function saveBaseManifestAsync(scopeKey: string, manifest: SyncManifest): Promise<void> {
  const key = `${BASE_MANIFEST_PREFIX}${scopeKey}`;
  if (canUseDurableMetaStore()) {
    await setMetaValue(key, manifest, { bumpGeneration: false });
    try { localStorage.removeItem(key); } catch { /* noop */ }
    return;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(key, JSON.stringify(manifest));
    } catch (err) {
      throw new Error(`保存同步基准清单失败（存储空间不足）：${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

export function loadBaseManifestEtag(scopeKey: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${BASE_ETAG_PREFIX}${scopeKey}`);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveBaseManifestEtag(scopeKey: string, etag: string | null | undefined): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (etag && etag.trim()) localStorage.setItem(`${BASE_ETAG_PREFIX}${scopeKey}`, etag.trim());
    else localStorage.removeItem(`${BASE_ETAG_PREFIX}${scopeKey}`);
  } catch {
    /* noop */
  }
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const maxWorkers = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  let firstError: unknown = null;
  const workers = Array.from({ length: maxWorkers }, async () => {
    while (true) {
      if (firstError !== null) return;
      const idx = cursor++;
      if (idx >= items.length) return;
      try {
        await worker(items[idx], idx);
      } catch (err) {
        if (firstError === null) firstError = err;
        return;
      }
    }
  });
  await Promise.all(workers);
  if (firstError !== null) throw firstError;
}

function createConcurrencyLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  const max = Math.max(1, limit);
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    if (active >= max) return;
    const run = queue.shift();
    if (run) run();
  };
  return <T>(task: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const start = () => {
      active += 1;
      void Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          next();
        });
    };
    if (active < max) start();
    else queue.push(start);
  });
}

function isUntouchedDefaultSeedPage(page: Page): boolean {
  return page.id.startsWith('pg-seed-') && page.createdAt === page.updatedAt;
}

export async function runIncrementalSync(params: {
  transport: RemoteTransport;
  localSnapshot: Snapshot;
  localAssets: readonly Asset[];
  localTemplates?: readonly PageTemplate[];
  baseManifest: SyncManifest | null;
  deviceId: string;
  beforeRemoteCommit?: () => Promise<void> | void;
  applyMerged: (snapshot: Snapshot, newAssets: Asset[], customTemplates?: PageTemplate[]) => Promise<void>;
  resolutions?: Record<string, PageConflictResolution>;
  entityResolutions?: Record<string, EntityConflictResolution>;
  onProgress?: (phase: string) => void;
  /** When false and knownRemoteEtag matches remote via HTTP 304, skip full hashing & download. */
  hasLocalDirty?: boolean;
  knownRemoteEtag?: string | null;
  /** Optional active page/section IDs to prioritize first when pulling multiple pages. */
  priorityPageId?: string | null;
  prioritySectionId?: string | null;
  /** Optional wave checkpoint callback so large pulls can persist progress every batch. */
  onPullCheckpoint?: (
    snapshot: Snapshot,
    newAssets: Asset[],
    checkpointManifest: SyncManifest,
  ) => Promise<boolean | void>;
  /** Number of pages pulled per checkpoint wave (default 25). */
  checkpointBatchSize?: number;
}): Promise<IncrementalSyncResult> {
  const {
    transport,
    localSnapshot,
    localAssets,
    localTemplates = loadCustomTemplates(),
    baseManifest,
    deviceId,
    beforeRemoteCommit,
    applyMerged,
    resolutions,
    entityResolutions,
    onProgress,
    hasLocalDirty,
    knownRemoteEtag,
    priorityPageId,
    prioritySectionId,
    onPullCheckpoint,
    checkpointBatchSize = 25,
  } = params;
  const syncConcurrency = Math.max(
    1,
    Math.min(SYNC_CONCURRENCY, Math.floor(transport.preferredConcurrency ?? SYNC_CONCURRENCY)),
  );
  const assetConcurrency = Math.min(4, syncConcurrency);
  const limitAssetTransfer = createConcurrencyLimiter(assetConcurrency);

  // Zero-work ETag 304 fast-path: when local is clean and remote manifest ETag is unchanged,
  // skip hashing all local assets/pages and downloading manifest.json.
  if (
    hasLocalDirty === false
    && baseManifest
    && knownRemoteEtag
    && transport.getTextIfModified
    && !resolutions
    && !entityResolutions
  ) {
    onProgress?.('正在快速校验云端版本…');
    const cond = await transport.getTextIfModified('manifest.json', knownRemoteEtag);
    if (cond.notModified) {
      return {
        status: 'noop',
        manifest: baseManifest,
        stats: { pushedPages: 0, pulledPages: 0, uploadedAssets: 0, downloadedAssets: 0 },
        message: '本地与云端已是最新一致状态',
        remoteEtag: cond.etag ?? knownRemoteEtag,
      };
    }
  }

  onProgress?.('正在校验本地资产索引…');
  const assetById = new Map<string, Asset>();
  const assetHashById = new Map<string, string>();
  const assetByHash = new Map<string, Asset>();
  for (const a of localAssets) {
    assetById.set(a.id, a);
    const h = await hashAsset(a);
    assetHashById.set(a.id, h);
    if (!assetByHash.has(h)) assetByHash.set(h, a);
  }

  const blocksByPage = new Map<string, Block[]>();
  for (const b of localSnapshot.blocks) {
    const arr = blocksByPage.get(b.pageId);
    if (arr) arr.push(normalizeBlockForSync(b));
    else blocksByPage.set(b.pageId, [normalizeBlockForSync(b)]);
  }

  onProgress?.('正在计算本地页面指纹…');
  const localPagesMap = new Map<string, { page: Page; blocks: Block[]; contentHash: string }>();
  for (const p of localSnapshot.pages) {
    const pgBlocks = blocksByPage.get(p.id) ?? [];
    const contentHash = await computePageContentHash(p, pgBlocks);
    localPagesMap.set(p.id, { page: p, blocks: pgBlocks, contentHash });
  }

  const buildLocalManifest = (): SyncManifest => {
    const pagesRecord: Record<string, SyncPageEntry> = {};
    const assetsRecord: Record<string, SyncAssetMeta> = {};
    const addAssetMeta = (astId: string) => {
      const a = assetById.get(astId);
      const h = assetHashById.get(astId);
      if (a && h && !assetsRecord[astId]) {
        assetsRecord[astId] = {
          hash: h,
          mime: a.mime,
          name: a.name,
          naturalWidth: a.naturalWidth,
          naturalHeight: a.naturalHeight,
          ...(typeof a.size === 'number' ? { size: a.size } : {}),
          ...(a.ext ? { ext: a.ext } : {}),
          ...(a.encrypted ? { encrypted: a.encrypted } : {}),
        };
      }
    };
    for (const [id, entry] of localPagesMap) {
      pagesRecord[id] = { meta: entry.page, contentHash: entry.contentHash, updatedAt: entry.page.updatedAt };
      for (const astId of collectBlockAssetIds(entry.blocks)) addAssetMeta(astId);
    }
    for (const astId of collectTemplateAssetIds(localTemplates)) addAssetMeta(astId);
    return {
      version: 2,
      app: 'mynote',
      updatedAt: Date.now(),
      deviceId,
      notebooks: localSnapshot.notebooks.slice(),
      sections: localSnapshot.sections.slice(),
      pages: pagesRecord,
      assets: assetsRecord,
      ...(localTemplates.length > 0 ? { customTemplates: localTemplates.slice() } : {}),
    };
  };

  const readManifestWithMeta = async (): Promise<RemoteVersionedText> => {
    if (transport.getTextWithMeta) return transport.getTextWithMeta('manifest.json');
    return { text: await transport.getText('manifest.json'), etag: undefined };
  };

  const commitManifest = async (
    nextManifest: SyncManifest,
    expectedEtag: string | null | undefined,
  ): Promise<{ casVerified: boolean; etag?: string | null }> => {
    const body = JSON.stringify(nextManifest);
    if (transport.putTextIfMatch) {
      const etag = await transport.putTextIfMatch('manifest.json', body, expectedEtag ?? null, 'application/json;charset=utf-8');
      return { casVerified: transport.supportsCas !== false && expectedEtag !== undefined, etag };
    }
    await transport.putText('manifest.json', body);
    return { casVerified: false, etag: null };
  };

  const pageShardWritePath = (pid: string, contentHash: string) => `pages/${pid}.${contentHash}.json`;

  const loadAndVerifyRemotePage = async (
    pid: string,
    remoteEntry: SyncPageEntry,
  ): Promise<SyncPagePayload> => {
    const primaryPath = remoteEntry.shardPath ?? `pages/${pid}.json`;
    let rawPage = await transport.getText(primaryPath);
    if (rawPage === null && remoteEntry.shardPath && remoteEntry.shardPath !== `pages/${pid}.json`) {
      rawPage = await transport.getText(`pages/${pid}.json`);
    }
    if (!rawPage) {
      throw new Error(`云端缺少页面分片：${pid}`);
    }
    let payload: SyncPagePayload;
    try {
      payload = JSON.parse(rawPage) as SyncPagePayload;
    } catch {
      throw new Error(`云端页面分片 JSON 损坏：${pid}`);
    }
    if (!payload || payload.version !== 2 || payload.page?.id !== pid || !Array.isArray(payload.blocks)) {
      throw new Error(`云端页面分片结构无效：${pid}`);
    }
    for (const block of payload.blocks) {
      if (!block || block.pageId !== pid) {
        throw new Error(`云端页面分片包含跨页或无效内容块：${pid}`);
      }
    }
    if (remoteEntry.contentHash) {
      const actualHash = await computePageContentHash(payload.page, payload.blocks);
      if (actualHash !== remoteEntry.contentHash) {
        throw new Error(`云端页面分片内容校验失败：${pid}`);
      }
    }
    return payload;
  };

  const MAX_CAS_RETRIES = 3;
  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    const { text: remoteRaw, etag: remoteEtag } = await readManifestWithMeta();
    if (remoteRaw === null) {
      const localManifest = buildLocalManifest();
      const uniqueAssetUploads: Array<{ meta: SyncAssetMeta; asset: Asset }> = [];
      const seenHashes = new Set<string>();
      for (const [astId, meta] of Object.entries(localManifest.assets)) {
        const asset = assetById.get(astId);
        if (!asset || seenHashes.has(meta.hash)) continue;
        seenHashes.add(meta.hash);
        uniqueAssetUploads.push({ meta, asset });
      }
      let uploadedAssets = 0;
      await runWithConcurrency(uniqueAssetUploads, assetConcurrency, async ({ meta, asset }) => {
        const ext = asset.ext || extractExtFromName(asset.name, asset.mime);
        if (asset.storage === 'fs' && transport.putVaultFile) {
          const ok = await transport.putVaultFile(`assets/${meta.hash}.bin`, meta.hash, ext, asset.mime || 'application/octet-stream');
          if (ok) {
            meta.binaryFormat = 'bin';
            meta.ext = ext;
            uploadedAssets += 1;
            onProgress?.(`正在上传附件 (${uploadedAssets}/${uniqueAssetUploads.length})…`);
            return;
          }
        }
        const resolvedBlob = asset.storage === 'fs'
          ? (await getVaultAttachmentBlob(meta.hash, ext, asset.mime)) ?? asset.blob
          : asset.blob;
        const dataUrl = await blobToDataUrl(resolvedBlob);
        await transport.putText(`assets/${meta.hash}.json`, JSON.stringify({ ...meta, dataUrl }));
        uploadedAssets += 1;
        onProgress?.(`正在上传附件 (${uploadedAssets}/${uniqueAssetUploads.length})…`);
      });
      // Propagate binaryFormat to any duplicate asset IDs sharing the same content hash.
      const binHashSet = new Set(uniqueAssetUploads.filter((u) => u.meta.binaryFormat === 'bin').map((u) => u.meta.hash));
      for (const meta of Object.values(localManifest.assets)) {
        if (binHashSet.has(meta.hash)) meta.binaryFormat = 'bin';
      }

      const pageEntries = Array.from(localPagesMap.entries());
      let pushedPages = 0;
      await runWithConcurrency(pageEntries, syncConcurrency, async ([pid, entry]) => {
        const pageAssetMeta: Record<string, SyncAssetMeta> = {};
        for (const astId of collectBlockAssetIds(entry.blocks)) {
          if (localManifest.assets[astId]) pageAssetMeta[astId] = localManifest.assets[astId];
        }
        const payload: SyncPagePayload = {
          version: 2,
          page: entry.page,
          blocks: entry.blocks,
          assets: pageAssetMeta,
        };
        const shardPath = pageShardWritePath(pid, entry.contentHash);
        await transport.putText(shardPath, JSON.stringify(payload));
        localManifest.pages[pid] = { ...localManifest.pages[pid], shardPath };
        pushedPages += 1;
        onProgress?.(`正在上传页面 (${pushedPages}/${pageEntries.length})…`);
      });
      try {
        const { casVerified, etag: committedEtag } = await commitManifest(localManifest, null);
        return {
          status: 'pushed',
          manifest: localManifest,
          stats: { pushedPages, pulledPages: 0, uploadedAssets, downloadedAssets: 0 },
          message: `首次增量同步完成：上传 ${pushedPages} 页、${uploadedAssets} 个资源`,
          ...(!casVerified ? { degradedCas: true } : {}),
          ...(committedEtag !== undefined ? { remoteEtag: committedEtag } : {}),
        };
      } catch (err) {
        if (err instanceof RemotePreconditionError && attempt + 1 < MAX_CAS_RETRIES) continue;
        throw err;
      }
    }

    let remoteManifest: SyncManifest;
    try {
      remoteManifest = JSON.parse(remoteRaw) as SyncManifest;
      if (remoteManifest?.version !== 2 || remoteManifest.app !== 'mynote') {
        throw new Error('云端同步清单版本不受支持');
      }
    } catch (err) {
      throw new Error(`解析云端清单失败：${err instanceof Error ? err.message : String(err)}`);
    }

    const basePages = baseManifest?.pages ?? {};
    const allPageIds = new Set([
      ...localPagesMap.keys(),
      ...Object.keys(remoteManifest.pages),
    ]);

    const toPushIds: string[] = [];
    const toPullIds: string[] = [];
    const conflicts: PageConflict[] = [];
    const copyConflictIds: string[] = [];
    const deletedRemoteIds = new Set<string>();

    for (const pid of allPageIds) {
      const localEntry = localPagesMap.get(pid);
      const remoteEntry = remoteManifest.pages[pid];
      const baseEntry = basePages[pid];

      if (localEntry && !remoteEntry) {
        if (!baseEntry) {
          toPushIds.push(pid);
        } else if (localEntry.contentHash !== baseEntry.contentHash) {
          toPushIds.push(pid);
        } else {
          deletedRemoteIds.add(pid);
        }
        continue;
      }

      if (!localEntry && remoteEntry) {
        if (!baseEntry) {
          toPullIds.push(pid);
        } else if (remoteEntry.contentHash !== baseEntry.contentHash) {
          toPullIds.push(pid);
        }
        continue;
      }

      if (localEntry && remoteEntry) {
        if (localEntry.contentHash === remoteEntry.contentHash) continue;
        if (baseEntry && remoteEntry.contentHash === baseEntry.contentHash) {
          toPushIds.push(pid);
        } else if (baseEntry && localEntry.contentHash === baseEntry.contentHash) {
          toPullIds.push(pid);
        } else if (!baseManifest && isUntouchedDefaultSeedPage(localEntry.page)) {
          // Brand-new device connecting to an existing cloud vault: let remote replace untouched default seed pages.
          toPullIds.push(pid);
        } else {
          const res = resolutions?.[pid];
          if (res === 'local') {
            toPushIds.push(pid);
          } else if (res === 'remote') {
            toPullIds.push(pid);
          } else if (res === 'both') {
            toPushIds.push(pid);
            copyConflictIds.push(pid);
          } else {
            const remotePayload = await loadAndVerifyRemotePage(pid, remoteEntry);
            conflicts.push({
              pageId: pid,
              localPage: localEntry.page,
              remotePage: remotePayload.page,
              localBlockCount: localEntry.blocks.length,
              remoteBlockCount: remotePayload.blocks.length,
              remotePayload,
            });
          }
        }
      }
    }

    const entityConflicts: EntityConflict[] = [];
    const rawMergedNotebooks = mergeEntities(
      localSnapshot.notebooks,
      remoteManifest.notebooks,
      baseManifest?.notebooks ?? [],
      'notebook',
      entityResolutions,
      entityConflicts,
    );
    // Deduplicate identical untouched default "我的笔记本" created on separate devices
    // before deterministic seed IDs existed, remapping sections so zero notes are lost.
    const defaultNbCandidates = rawMergedNotebooks.filter((n) => n.name.trim() === '我的笔记本');
    const canonicalDefaultNb = defaultNbCandidates.length > 1
      ? (defaultNbCandidates.find((n) => n.id === 'nb-seed-default')
          ?? defaultNbCandidates.slice().sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))[0])
      : null;
    const duplicateDefaultNbIds = new Set(
      canonicalDefaultNb
        ? defaultNbCandidates.filter((n) => n.id !== canonicalDefaultNb.id).map((n) => n.id)
        : [],
    );
    const mergedNotebooks = duplicateDefaultNbIds.size > 0
      ? rawMergedNotebooks.filter((n) => !duplicateDefaultNbIds.has(n.id))
      : rawMergedNotebooks;
    const validNotebookIds = new Set(mergedNotebooks.map((n) => n.id));
    const fallbackNotebookId = mergedNotebooks[0]?.id;
    const rawMergedSections = mergeEntities(
      localSnapshot.sections,
      remoteManifest.sections,
      baseManifest?.sections ?? [],
      'section',
      entityResolutions,
      entityConflicts,
    ).map((sec) => (
      canonicalDefaultNb && duplicateDefaultNbIds.has(sec.notebookId)
        ? { ...sec, notebookId: canonicalDefaultNb.id }
        : sec
    ));

    if (conflicts.length > 0 || entityConflicts.length > 0) {
      const parts: string[] = [];
      if (conflicts.length > 0) parts.push(`${conflicts.length} 个页面`);
      if (entityConflicts.length > 0) parts.push(`${entityConflicts.length} 个笔记本/分节元数据`);
      return {
        status: 'conflict',
        conflicts,
        ...(entityConflicts.length > 0 ? { entityConflicts } : {}),
        remoteManifest,
        message: `检测到 ${parts.join('和')}在本地和云端均有独立修改，请选择保留方式。`,
      };
    }

    onProgress?.('正在合并页面、模板与资源…');
    const downloadedAssets: Asset[] = [];
    const downloadedByHash = new Map<string, Asset>();
    const inFlightAssetDownloads = new Map<string, Promise<string>>();
    const newAssetHashById = new Map(assetHashById);
    const newAssetById = new Map(assetById);

    const downloadLocalAssetImpl = async (remoteAssetId: string, resolvedMeta: SyncAssetMeta, hash: string): Promise<string> => {
      const existing = assetByHash.get(hash) ?? downloadedByHash.get(hash);
      if (existing && (!resolvedMeta.encrypted || existing.id === remoteAssetId)) return existing.id;

      const targetId = resolvedMeta.encrypted
        ? remoteAssetId
        : (newAssetById.has(remoteAssetId) ? `asset-sync-${safeRandomId()}` : remoteAssetId);
      const ext = resolvedMeta.ext || (resolvedMeta.encrypted ? 'enc' : extractExtFromName(resolvedMeta.name || 'synced', resolvedMeta.mime));

      // Prefer reusing existing local CAS vault file or native streaming binary download.
      if (resolvedMeta.binaryFormat === 'bin' && hasNativeAttachmentVault()) {
        const alreadyInVault = await hasVaultAttachment(hash, ext).catch(() => false);
        if (alreadyInVault) {
          const asset: Asset = {
            id: targetId,
            blob: new Blob([], { type: resolvedMeta.encrypted ? 'application/octet-stream' : (resolvedMeta.mime || 'application/octet-stream') }),
            mime: resolvedMeta.mime || 'application/octet-stream',
            name: resolvedMeta.name || 'synced',
            naturalWidth: resolvedMeta.naturalWidth ?? 0,
            naturalHeight: resolvedMeta.naturalHeight ?? 0,
            createdAt: Date.now(),
            sha256: hash,
            size: resolvedMeta.size ?? 0,
            ext,
            storage: 'fs',
            ...(resolvedMeta.encrypted ? { encrypted: resolvedMeta.encrypted } : {}),
          };
          downloadedAssets.push(asset);
          downloadedByHash.set(hash, asset);
          newAssetById.set(targetId, asset);
          newAssetHashById.set(targetId, hash);
          return targetId;
        }
        if (transport.getVaultFile) {
          const dl = await limitAssetTransfer(() => transport.getVaultFile!(`assets/${hash}.bin`, hash, ext));
          if (dl?.ok) {
            const asset: Asset = {
              id: targetId,
              blob: new Blob([], { type: resolvedMeta.encrypted ? 'application/octet-stream' : (resolvedMeta.mime || 'application/octet-stream') }),
              mime: resolvedMeta.mime || 'application/octet-stream',
              name: resolvedMeta.name || 'synced',
              naturalWidth: resolvedMeta.naturalWidth ?? 0,
              naturalHeight: resolvedMeta.naturalHeight ?? 0,
              createdAt: Date.now(),
              sha256: hash,
              size: resolvedMeta.size ?? dl.bytes,
              ext,
              storage: 'fs',
              ...(resolvedMeta.encrypted ? { encrypted: resolvedMeta.encrypted } : {}),
            };
            downloadedAssets.push(asset);
            downloadedByHash.set(hash, asset);
            newAssetById.set(targetId, asset);
            newAssetHashById.set(targetId, hash);
            return targetId;
          }
        }
      }

      const rawAsset = await limitAssetTransfer(() => transport.getText(`assets/${hash}.json`));
      if (!rawAsset) throw new Error(`云端缺少资源分片：${hash}`);
      const parsed = JSON.parse(rawAsset) as SyncAssetMeta & { dataUrl: string };
      const blob = dataUrlToBlob(parsed.dataUrl, parsed.mime);
      const actualHash = await hashBlob(blob);
      if (actualHash !== hash) {
        throw new Error(`云端资源哈希校验失败：${hash}`);
      }
      const parsedMime = parsed.mime || blob.type || 'application/octet-stream';
      const parsedEncrypted = parsed.encrypted ?? resolvedMeta.encrypted;
      const parsedExt = parsed.ext || (parsedEncrypted ? 'enc' : extractExtFromName(parsed.name || 'synced', parsedMime));
      let storage: Asset['storage'] = 'idb';
      let storedBlob: Blob = blob;
      if ((parsedEncrypted || (parsed.naturalWidth ?? 0) === 0) && hasNativeAttachmentVault()) {
        const offloaded = await putVaultAttachment(hash, parsedExt, blob).catch(() => null);
        if (offloaded) {
          storage = 'fs';
          storedBlob = new Blob([], { type: parsedEncrypted ? 'application/octet-stream' : parsedMime });
        }
      }
      const asset: Asset = {
        id: targetId,
        blob: storedBlob,
        mime: parsedMime,
        name: parsed.name || 'synced',
        naturalWidth: parsed.naturalWidth ?? 0,
        naturalHeight: parsed.naturalHeight ?? 0,
        createdAt: Date.now(),
        sha256: hash,
        size: parsed.size ?? blob.size,
        ext: parsedExt,
        storage,
        ...(parsedEncrypted ? { encrypted: parsedEncrypted } : {}),
      };
      downloadedAssets.push(asset);
      downloadedByHash.set(hash, asset);
      newAssetById.set(targetId, asset);
      newAssetHashById.set(targetId, hash);
      return targetId;
    };

    const ensureLocalAsset = async (remoteAssetId: string, meta: SyncAssetMeta | undefined): Promise<string> => {
      const resolvedMeta = meta ?? remoteManifest.assets[remoteAssetId];
      const hash = resolvedMeta?.hash;
      if (!hash) {
        throw new Error(`云端缺少资源元数据：${remoteAssetId}`);
      }
      const existing = assetByHash.get(hash) ?? downloadedByHash.get(hash);
      if (existing && (!resolvedMeta.encrypted || existing.id === remoteAssetId)) return existing.id;
      const inflightKey = resolvedMeta.encrypted ? `${hash}:${remoteAssetId}` : hash;
      const pending = inFlightAssetDownloads.get(inflightKey);
      if (pending) return pending;
      const job = downloadLocalAssetImpl(remoteAssetId, resolvedMeta, hash).finally(() => {
        inFlightAssetDownloads.delete(inflightKey);
      });
      inFlightAssetDownloads.set(inflightKey, job);
      return job;
    };

    const mergedSections = rawMergedSections
      .map((s) => (
        validNotebookIds.has(s.notebookId) || !fallbackNotebookId
          ? s
          : { ...s, notebookId: fallbackNotebookId }
      ))
      .filter((s) => validNotebookIds.has(s.notebookId));

    const mergedPages = new Map<string, { page: Page; blocks: Block[] }>();
    for (const [pid, entry] of localPagesMap) {
      if (!deletedRemoteIds.has(pid)) {
        mergedPages.set(pid, { page: entry.page, blocks: entry.blocks });
      }
    }

    // Priority-ordered concurrent pull:
    // P0: user's active page -> P1: active section's recent pages -> P2: remaining pages by updatedAt desc
    const prioritizedPullIds = toPullIds.slice().sort((a, b) => {
      if (priorityPageId) {
        if (a === priorityPageId && b !== priorityPageId) return -1;
        if (b === priorityPageId && a !== priorityPageId) return 1;
      }
      const ea = remoteManifest.pages[a];
      const eb = remoteManifest.pages[b];
      if (prioritySectionId) {
        const aInSec = ea?.meta?.sectionId === prioritySectionId ? 1 : 0;
        const bInSec = eb?.meta?.sectionId === prioritySectionId ? 1 : 0;
        if (aInSec !== bInSec) return bInSec - aInSec;
      }
      return (eb?.updatedAt ?? 0) - (ea?.updatedAt ?? 0);
    });

    let pulledPages = 0;
    let flushedAssetCount = 0;
    const waveSize = Math.max(1, Math.floor(checkpointBatchSize));
    const useCheckpoints = Boolean(
      onPullCheckpoint
      && prioritizedPullIds.length > waveSize
      && copyConflictIds.length === 0,
    );
    const checkpointManifestPages: Record<string, SyncPageEntry> = { ...(baseManifest?.pages ?? {}) };
    const checkpointManifestAssets: Record<string, SyncAssetMeta> = { ...(baseManifest?.assets ?? {}) };
    const checkpointPagesMap = new Map<string, { page: Page; blocks: Block[] }>();
    if (useCheckpoints) {
      for (const [pid, entry] of localPagesMap) {
        checkpointPagesMap.set(pid, { page: entry.page, blocks: entry.blocks });
      }
    }

    for (let waveStart = 0; waveStart < prioritizedPullIds.length; waveStart += waveSize) {
      const waveEnd = Math.min(prioritizedPullIds.length, waveStart + waveSize);
      const waveIds = prioritizedPullIds.slice(waveStart, waveEnd);
      await runWithConcurrency(waveIds, syncConcurrency, async (pid) => {
        const remoteEntry = remoteManifest.pages[pid];
        if (!remoteEntry) throw new Error(`云端清单缺少页面记录：${pid}`);
        const payload = await loadAndVerifyRemotePage(pid, remoteEntry);
        const idMap = new Map<string, string>();
        const assetIds = collectBlockAssetIds(payload.blocks);
        await runWithConcurrency(assetIds, assetConcurrency, async (astId) => {
          const localAstId = await ensureLocalAsset(astId, payload.assets?.[astId]);
          if (localAstId !== astId) idMap.set(astId, localAstId);
        });
        const mappedBlocks = payload.blocks.map((b) => rewriteAssetIdsInBlock(b, idMap));
        const mergedEntry = { page: payload.page, blocks: mappedBlocks };
        mergedPages.set(pid, mergedEntry);
        if (useCheckpoints) checkpointPagesMap.set(pid, mergedEntry);
        pulledPages += 1;
        if (prioritizedPullIds.length > 1) {
          onProgress?.(`正在拉取页面 (${pulledPages}/${prioritizedPullIds.length})…`);
        }
      });

      if (useCheckpoints && onPullCheckpoint && waveEnd < prioritizedPullIds.length) {
        const cpPages: Page[] = [];
        const cpBlocks: Block[] = [];
        for (const entry of checkpointPagesMap.values()) {
          cpPages.push(entry.page);
          cpBlocks.push(...entry.blocks);
        }
        const waveAssets = downloadedAssets.slice(flushedAssetCount);
        const nextCpPages = { ...checkpointManifestPages };
        const nextCpAssets = { ...checkpointManifestAssets };
        for (const pid of waveIds) {
          const remoteEntry = remoteManifest.pages[pid];
          if (remoteEntry) nextCpPages[pid] = remoteEntry;
          const entry = checkpointPagesMap.get(pid);
          if (!entry) continue;
          for (const astId of collectBlockAssetIds(entry.blocks)) {
            const a = newAssetById.get(astId);
            const h = newAssetHashById.get(astId);
            if (a && h) {
              nextCpAssets[astId] = {
                hash: h,
                mime: a.mime,
                name: a.name,
                naturalWidth: a.naturalWidth,
                naturalHeight: a.naturalHeight,
                ...(typeof a.size === 'number' ? { size: a.size } : a.blob.size > 0 ? { size: a.blob.size } : {}),
                ...(a.ext ? { ext: a.ext } : {}),
                ...(a.encrypted ? { encrypted: a.encrypted } : {}),
              };
            }
          }
        }
        const checkpointManifest: SyncManifest = {
          version: 2,
          app: 'mynote',
          updatedAt: Date.now(),
          deviceId,
          notebooks: mergedNotebooks,
          sections: mergedSections,
          pages: nextCpPages,
          assets: nextCpAssets,
          ...(localTemplates.length > 0 ? { customTemplates: [...localTemplates] } : {}),
        };
        onProgress?.(`正在保存进度 (${pulledPages}/${prioritizedPullIds.length})…`);
        const committed = await onPullCheckpoint(
          {
            notebooks: mergedNotebooks,
            sections: mergedSections,
            pages: cpPages,
            blocks: cpBlocks,
          },
          waveAssets,
          checkpointManifest,
        );
        if (committed !== false) {
          flushedAssetCount = downloadedAssets.length;
          Object.assign(checkpointManifestPages, nextCpPages);
          Object.assign(checkpointManifestAssets, nextCpAssets);
        }
      }
    }

    for (const pid of copyConflictIds) {
      const remoteEntry = remoteManifest.pages[pid];
      if (!remoteEntry) throw new Error(`云端清单缺少冲突页面记录：${pid}`);
      const payload = await loadAndVerifyRemotePage(pid, remoteEntry);
      if (payload.blocks.some((b) => Boolean(b.encrypted))) {
        throw new Error(
          `加密页面「${payload.page.title || '未命名页面'}」不支持「保留两端副本」（密文与页面 ID 绑定），请为该冲突页选择「保留本地」或「使用云端」`,
        );
      }
      const idMap = new Map<string, string>();
      for (const astId of collectBlockAssetIds(payload.blocks)) {
        const localAstId = await ensureLocalAsset(astId, payload.assets?.[astId]);
        if (localAstId !== astId) idMap.set(astId, localAstId);
      }
      const copyId = `pg-conflict-${safeRandomId().slice(0, 8)}`;
      const copyPage: Page = {
        ...payload.page,
        id: copyId,
        title: `${payload.page.title || '未命名页面'} (云端冲突副本)`,
        updatedAt: Date.now(),
      };
      const copyBlocks = payload.blocks.map((b, idx) =>
        rewriteAssetIdsInBlock({ ...b, id: `${b.id}-copy-${idx}` }, idMap, copyId),
      );
      mergedPages.set(copyId, { page: copyPage, blocks: copyBlocks });
      toPushIds.push(copyId);
      pulledPages += 1;
    }

    const mergedTemplatesRaw = mergeEntities(
      localTemplates,
      remoteManifest.customTemplates ?? [],
      baseManifest?.customTemplates ?? [],
    );
    const localTemplateById = new Map(localTemplates.map((t) => [t.id, t]));
    const mergedTemplates: PageTemplate[] = [];
    for (const tpl of mergedTemplatesRaw) {
      const localMatch = localTemplateById.get(tpl.id);
      if (localMatch && canonicalJson(localMatch) === canonicalJson(tpl)) {
        mergedTemplates.push(tpl);
        continue;
      }
      const tplIdMap = new Map<string, string>();
      for (const astId of collectTemplateAssetIds([tpl])) {
        if (!newAssetById.has(astId) && remoteManifest.assets[astId]) {
          const localAstId = await ensureLocalAsset(astId, remoteManifest.assets[astId]);
          if (localAstId !== astId) tplIdMap.set(astId, localAstId);
        }
      }
      mergedTemplates.push(rewriteTemplateAssetIds(tpl, tplIdMap));
    }

    const validSectionIds = new Set(mergedSections.map((s) => s.id));
    const fallbackSectionId = mergedSections[0]?.id;

    // Validate page section & parentId consistency (parent and child in same section, no cycles)
    const rawPageMap = new Map<string, Page>();
    for (const [pid, entry] of mergedPages) {
      const sectionFixed = validSectionIds.has(entry.page.sectionId) || !fallbackSectionId
        ? entry.page
        : { ...entry.page, sectionId: fallbackSectionId };
      rawPageMap.set(pid, sectionFixed);
    }

    let hierarchyFixedLocally = false;
    const fixedPageMap = new Map<string, Page>();
    for (const [pid, page] of rawPageMap) {
      let nextPage = page;
      if (nextPage.parentId) {
        const seen = new Set<string>([pid]);
        let curParentId: string | null | undefined = nextPage.parentId;
        let validParent = true;
        while (curParentId) {
          if (seen.has(curParentId) || !rawPageMap.has(curParentId)) {
            validParent = false;
            break;
          }
          seen.add(curParentId);
          curParentId = rawPageMap.get(curParentId)?.parentId;
        }
        if (!validParent) {
          nextPage = { ...nextPage, parentId: null };
          hierarchyFixedLocally = true;
        } else {
          const directParent = rawPageMap.get(nextPage.parentId)!;
          if (directParent.sectionId !== nextPage.sectionId) {
            nextPage = { ...nextPage, sectionId: directParent.sectionId };
            hierarchyFixedLocally = true;
          }
        }
      }
      if (nextPage !== mergedPages.get(pid)?.page) {
        mergedPages.set(pid, { ...mergedPages.get(pid)!, page: nextPage });
        if (!toPushIds.includes(pid) && !toPullIds.includes(pid)) toPushIds.push(pid);
      }
      fixedPageMap.set(pid, nextPage);
    }

    const remoteUploadedHashes = new Set<string>(
      Object.values(remoteManifest.assets).map((m) => m.hash),
    );
    let uploadedAssets = 0;
    let pushedPages = 0;
    const nextManifestAssets: Record<string, SyncAssetMeta> = {};
    const nextManifestPages: Record<string, SyncPageEntry> = {};

    const uploadedFormatByHash = new Map<string, 'bin' | 'json'>();
    for (const meta of Object.values(remoteManifest.assets)) {
      if (meta.hash && meta.binaryFormat) uploadedFormatByHash.set(meta.hash, meta.binaryFormat);
    }

    const buildSyncMeta = (a: Asset, h: string): SyncAssetMeta => {
      const ext = a.ext || (a.encrypted ? 'enc' : extractExtFromName(a.name, a.mime));
      const binaryFormat = uploadedFormatByHash.get(h);
      return {
        hash: h,
        mime: a.mime,
        name: a.name,
        naturalWidth: a.naturalWidth,
        naturalHeight: a.naturalHeight,
        ...(typeof a.size === 'number' ? { size: a.size } : a.blob.size > 0 ? { size: a.blob.size } : {}),
        ext,
        ...(binaryFormat ? { binaryFormat } : {}),
        ...(a.encrypted ? { encrypted: a.encrypted } : {}),
      };
    };

    const inFlightAssetUploads = new Map<string, Promise<void>>();
    const uploadAssetIfNeeded = async (a: Asset, h: string): Promise<SyncAssetMeta> => {
      const ext = a.ext || extractExtFromName(a.name, a.mime);
      if (!remoteUploadedHashes.has(h)) {
        let pending = inFlightAssetUploads.get(h);
        if (!pending) {
          pending = limitAssetTransfer(async () => {
            if (a.storage === 'fs' && transport.putVaultFile) {
              const ok = await transport.putVaultFile(`assets/${h}.bin`, h, ext, a.mime || 'application/octet-stream');
              if (ok) {
                uploadedFormatByHash.set(h, 'bin');
                remoteUploadedHashes.add(h);
                uploadedAssets += 1;
                return;
              }
            }
            const resolvedBlob = a.storage === 'fs'
              ? (await getVaultAttachmentBlob(h, ext, a.mime)) ?? a.blob
              : a.blob;
            const meta = buildSyncMeta(a, h);
            const dataUrl = await blobToDataUrl(resolvedBlob);
            await transport.putText(`assets/${h}.json`, JSON.stringify({ ...meta, dataUrl }));
            uploadedFormatByHash.set(h, 'json');
            remoteUploadedHashes.add(h);
            uploadedAssets += 1;
          }).finally(() => {
            inFlightAssetUploads.delete(h);
          });
          inFlightAssetUploads.set(h, pending);
        }
        await pending;
      }
      return buildSyncMeta(a, h);
    };

    const pushedHashById = new Map<string, string>();
    const toPushSet = new Set(toPushIds);
    const toPullSet = new Set(toPullIds);
    await runWithConcurrency(toPushIds, syncConcurrency, async (pid) => {
      const entry = mergedPages.get(pid);
      if (!entry) return;
      const pageAssetMeta: Record<string, SyncAssetMeta> = {};
      const assetIds = collectBlockAssetIds(entry.blocks);
      await runWithConcurrency(assetIds, assetConcurrency, async (astId) => {
        const a = newAssetById.get(astId);
        const h = newAssetHashById.get(astId);
        if (!a || !h) return;
        pageAssetMeta[astId] = await uploadAssetIfNeeded(a, h);
      });
      const localPrecomputed = localPagesMap.get(pid);
      const contentHash = localPrecomputed && localPrecomputed.page === entry.page && localPrecomputed.blocks === entry.blocks
        ? localPrecomputed.contentHash
        : await computePageContentHash(entry.page, entry.blocks);
      pushedHashById.set(pid, contentHash);
      const shardPath = pageShardWritePath(pid, contentHash);
      const payload: SyncPagePayload = {
        version: 2,
        page: entry.page,
        blocks: entry.blocks,
        assets: pageAssetMeta,
      };
      await transport.putText(shardPath, JSON.stringify(payload));
      pushedPages += 1;
      if (toPushIds.length > 1) {
        onProgress?.(`正在上传页面 (${pushedPages}/${toPushIds.length})…`);
      }
    });

    const finalPages: Page[] = [];
    const finalBlocks: Block[] = [];
    for (const [pid, entry] of mergedPages) {
      finalPages.push(entry.page);
      finalBlocks.push(...entry.blocks);
      const localPrecomputed = localPagesMap.get(pid);
      const contentHash = pushedHashById.get(pid)
        ?? (!toPullSet.has(pid) && localPrecomputed && localPrecomputed.page === entry.page && localPrecomputed.blocks === entry.blocks
          ? localPrecomputed.contentHash
          : await computePageContentHash(entry.page, entry.blocks));
      const existingRemote = remoteManifest.pages[pid];
      const shardPath = toPushSet.has(pid)
        ? pageShardWritePath(pid, contentHash)
        : (existingRemote?.contentHash === contentHash ? existingRemote.shardPath : pageShardWritePath(pid, contentHash));
      nextManifestPages[pid] = {
        meta: entry.page,
        contentHash,
        updatedAt: entry.page.updatedAt,
        ...(shardPath ? { shardPath } : {}),
      };
      for (const astId of collectBlockAssetIds(entry.blocks)) {
        const a = newAssetById.get(astId);
        const h = newAssetHashById.get(astId);
        if (a && h) {
          nextManifestAssets[astId] = buildSyncMeta(a, h);
        }
      }
    }

    // Upload any assets referenced by merged custom templates and include their metadata.
    for (const astId of collectTemplateAssetIds(mergedTemplates)) {
      const a = newAssetById.get(astId);
      const h = newAssetHashById.get(astId);
      if (!a || !h) continue;
      nextManifestAssets[astId] = await uploadAssetIfNeeded(a, h);
    }

    const mergedSnapshot: Snapshot = {
      notebooks: mergedNotebooks,
      sections: mergedSections,
      pages: finalPages,
      blocks: finalBlocks,
    };

    const localStructureHash = await sha256Hex(
      canonicalJson({ n: localSnapshot.notebooks, s: localSnapshot.sections, t: localTemplates }),
    );
    const mergedStructureHash = await sha256Hex(
      canonicalJson({ n: mergedNotebooks, s: mergedSections, t: mergedTemplates }),
    );
    const remoteStructureHash = await sha256Hex(
      canonicalJson({ n: remoteManifest.notebooks, s: remoteManifest.sections, t: remoteManifest.customTemplates ?? [] }),
    );

    const localChanged = pulledPages > 0 || deletedRemoteIds.size > 0 || hierarchyFixedLocally || localStructureHash !== mergedStructureHash;
    const remoteManifestPagesChanged =
      Object.keys(remoteManifest.pages).length !== Object.keys(nextManifestPages).length
      || Object.keys(nextManifestPages).some((pid) => {
        const prev = remoteManifest.pages[pid];
        const next = nextManifestPages[pid];
        return !prev || prev.contentHash !== next.contentHash || prev.shardPath !== next.shardPath;
      });
    const remoteChanged = pushedPages > 0 || remoteManifestPagesChanged || remoteStructureHash !== mergedStructureHash;

    const nextManifest: SyncManifest = {
      version: 2,
      app: 'mynote',
      updatedAt: Date.now(),
      deviceId,
      notebooks: mergedNotebooks,
      sections: mergedSections,
      pages: nextManifestPages,
      assets: nextManifestAssets,
      ...(mergedTemplates.length > 0 ? { customTemplates: mergedTemplates } : {}),
    };

    let casVerified = true;
    let finalRemoteEtag: string | null | undefined = remoteEtag;
    if (remoteChanged) {
      if (beforeRemoteCommit) {
        onProgress?.('正在核对本地编辑状态…');
        await beforeRemoteCommit();
      }
      onProgress?.('正在提交云端同步清单…');
      try {
        const res = await commitManifest(nextManifest, remoteEtag);
        casVerified = res.casVerified;
        if (res.etag !== undefined) finalRemoteEtag = res.etag;
      } catch (err) {
        if (err instanceof RemotePreconditionError && attempt + 1 < MAX_CAS_RETRIES) {
          continue;
        }
        throw err;
      }
    }

    if (localChanged) {
      onProgress?.('正在应用合并到本地数据库…');
      await applyMerged(mergedSnapshot, downloadedAssets.slice(flushedAssetCount), mergedTemplates);
    }

    if (pushedPages === 0 && pulledPages === 0 && !localChanged && !remoteChanged) {
      return {
        status: 'noop',
        manifest: nextManifest,
        stats: { pushedPages: 0, pulledPages: 0, uploadedAssets: 0, downloadedAssets: 0 },
        message: '本地与云端已是最新一致状态',
        ...(finalRemoteEtag !== undefined ? { remoteEtag: finalRemoteEtag } : {}),
      };
    }

    const status =
      pushedPages > 0 && pulledPages > 0
        ? 'synced'
        : pushedPages > 0
          ? 'pushed'
          : 'pulled';

    return {
      status,
      manifest: nextManifest,
      stats: { pushedPages, pulledPages, uploadedAssets, downloadedAssets: downloadedAssets.length },
      message: `增量同步完成：上传 ${pushedPages} 页（${uploadedAssets} 资源），拉取 ${pulledPages} 页（${downloadedAssets.length} 资源）`,
      ...(remoteChanged && !casVerified ? { degradedCas: true } : {}),
      ...(finalRemoteEtag !== undefined ? { remoteEtag: finalRemoteEtag } : {}),
    };
  }
  throw new RemotePreconditionError('并发同步冲突次数过多，请重试');
}

export interface RemoteOrphanCleanupResult {
  scanned: number;
  deleted: number;
  skippedRecent: number;
  freedBytes: number;
}

const REMOTE_ASSET_FILE_RE = /^([a-f0-9]{64})\.(bin|json)$/i;
const DEFAULT_REMOTE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Safely delete remote asset files under `assets/` that are no longer referenced
 * by the remote manifest or any active remote page shard, and are older than
 * `gracePeriodMs` (default 7 days) to protect other offline devices.
 */
export async function cleanupRemoteOrphanAssets(
  transport: RemoteTransport,
  options: {
    gracePeriodMs?: number;
    now?: number;
    signal?: AbortSignal;
    onProgress?: (phase: string) => void;
  } = {},
): Promise<RemoteOrphanCleanupResult> {
  if (!transport.listFiles || !transport.deleteFile) {
    throw new Error('当前同步渠道暂不支持清理云端附件');
  }
  const gracePeriodMs = options.gracePeriodMs ?? DEFAULT_REMOTE_GRACE_MS;
  const now = options.now ?? Date.now();
  const { signal, onProgress } = options;

  onProgress?.('正在读取云端同步清单…');
  const rawManifest = await transport.getText('manifest.json');
  if (!rawManifest) {
    throw new Error('云端尚未找到同步清单，请先执行一次同步');
  }
  const manifest = JSON.parse(rawManifest) as SyncManifest;
  if (!manifest || manifest.version !== 2 || manifest.app !== 'mynote') {
    throw new Error('云端同步清单格式不支持清理');
  }

  const activeHashes = new Set<string>();
  for (const meta of Object.values(manifest.assets ?? {})) {
    if (meta?.hash) activeHashes.add(meta.hash.toLowerCase());
  }

  const pageEntries = Object.entries(manifest.pages ?? {});
  onProgress?.(`正在校验 ${pageEntries.length} 个云端页面的资源引用…`);
  for (const [pageId, entry] of pageEntries) {
    if (signal?.aborted) throw new Error('已取消云端清理');
    const shardPath = entry.shardPath || `pages/${pageId}.json`;
    const rawShard = await transport.getText(shardPath);
    if (!rawShard) {
      // Fail-closed: if any active page shard cannot be read, abort so we never delete an in-use asset.
      throw new Error(`无法读取云端页面分片 (${shardPath})，已中止清理以防误删`);
    }
    const payload = JSON.parse(rawShard) as SyncPagePayload;
    for (const meta of Object.values(payload.assets ?? {})) {
      if (meta?.hash) activeHashes.add(meta.hash.toLowerCase());
    }
  }

  onProgress?.('正在扫描云端附件目录…');
  const remoteFiles = await transport.listFiles('assets');
  let scanned = 0;
  let deleted = 0;
  let skippedRecent = 0;
  let freedBytes = 0;

  for (const file of remoteFiles) {
    if (signal?.aborted) throw new Error('已取消云端清理');
    const match = REMOTE_ASSET_FILE_RE.exec(file.name);
    if (!match) continue;
    scanned += 1;
    const hash = match[1].toLowerCase();
    if (activeHashes.has(hash)) continue;
    // Safety grace period: require a valid timestamp older than gracePeriodMs.
    if (gracePeriodMs > 0) {
      if (typeof file.lastModifiedMs !== 'number' || !Number.isFinite(file.lastModifiedMs) || now - file.lastModifiedMs < gracePeriodMs) {
        skippedRecent += 1;
        continue;
      }
    }
    onProgress?.(`正在清理云端未使用附件（已清理 ${deleted} 个）…`);
    const removed = await transport.deleteFile(file.relPath);
    if (removed) {
      deleted += 1;
      if (typeof file.size === 'number' && file.size > 0) freedBytes += file.size;
    }
  }

  // Also safely reclaim superseded content-addressed page shards (`pages/<pid>.<oldHash>.json`)
  // older than gracePeriodMs so long-term editing never bloats OneDrive/WebDAV directories.
  const activePagePaths = new Set<string>();
  for (const [pageId, entry] of pageEntries) {
    activePagePaths.add(entry.shardPath || `pages/${pageId}.json`);
    activePagePaths.add(`pages/${pageId}.json`);
  }
  try {
    onProgress?.('正在扫描云端历史页面分片…');
    const remotePageFiles = await transport.listFiles('pages');
    for (const file of remotePageFiles) {
      if (signal?.aborted) throw new Error('已取消云端清理');
      if (!file.name.endsWith('.json')) continue;
      if (activePagePaths.has(file.relPath)) continue;
      scanned += 1;
      if (gracePeriodMs > 0) {
        if (typeof file.lastModifiedMs !== 'number' || !Number.isFinite(file.lastModifiedMs) || now - file.lastModifiedMs < gracePeriodMs) {
          skippedRecent += 1;
          continue;
        }
      }
      onProgress?.(`正在清理历史页面碎片（已清理 ${deleted} 个）…`);
      const removed = await transport.deleteFile(file.relPath);
      if (removed) {
        deleted += 1;
        if (typeof file.size === 'number' && file.size > 0) freedBytes += file.size;
      }
    }
  } catch {
    /* Non-fatal if remote pages directory listing is unavailable */
  }

  return { scanned, deleted, skippedRecent, freedBytes };
}
