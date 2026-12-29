import * as db from './db';
import { resolveRawAssetBlob } from './assets';
import { extractInlineAssetIds } from './blocks';
import { revisionAssetIds } from './pageRevisions';
import type { PageRevision } from './pageRevisions';
import { isAssetEncrypted } from './security';
import type { Block, EncryptedAssetEnvelope, TrashItem } from './types';
import { collectTemplateAssetIds, loadCustomTemplates, type PageTemplate } from './pageTemplates';

export interface ExportedEncryptedAssetMeta {
  mime: string;
  name: string;
  naturalWidth: number;
  naturalHeight: number;
  size?: number;
  encrypted: EncryptedAssetEnvelope;
}

function collectBlockAssetIds(blocks: readonly Block[], into: Set<string>) {
  for (const block of blocks) {
    if (block.image?.assetId) into.add(block.image.assetId);
    if (block.attachment?.assetId) into.add(block.attachment.assetId);
    // Images pasted into a text block live in its HTML, not in block.image.
    for (const id of extractInlineAssetIds(block.html)) into.add(id);
    for (const row of block.table?.rows ?? []) for (const cell of row) {
      for (const id of extractInlineAssetIds(cell)) into.add(id);
    }
    for (const id of block.encrypted?.assetIds ?? []) {
      if (id) into.add(id);
    }
  }
}

async function encodeAssetMap(assetIds: Iterable<string>): Promise<{
  assets: Record<string, string>;
  assetMeta: Record<string, ExportedEncryptedAssetMeta>;
}> {
  const assets: Record<string, string> = {};
  const assetMeta: Record<string, ExportedEncryptedAssetMeta> = {};
  for (const id of assetIds) {
    const asset = await db.getAsset(id);
    if (!asset) throw new Error(`缺少图片资源：${id}`);
    const blob = await resolveRawAssetBlob(asset);
    if (!blob) throw new Error(`缺少附件文件内容：${id}`);
    assets[id] = await blobToDataUrl(blob);
    if (isAssetEncrypted(asset)) {
      assetMeta[id] = {
        mime: asset.mime,
        name: asset.name,
        naturalWidth: asset.naturalWidth,
        naturalHeight: asset.naturalHeight,
        ...(typeof asset.size === 'number' ? { size: asset.size } : {}),
        encrypted: asset.encrypted,
      };
    }
  }
  return { assets, assetMeta };
}

export interface SnapshotExportExtras {
  trash?: TrashItem[];
  pageRevisions?: (PageRevision & { epoch?: number })[];
  customTemplates?: PageTemplate[];
  archives?: db.NotebookArchive[];
  currentHistoryEpoch?: number;
}

/** Serialize a complete notebook snapshot, including every referenced image. */
export async function exportSnapshotJSON(
  { notebooks, sections, pages, blocks }: db.Snapshot,
  extra?: SnapshotExportExtras,
): Promise<string> {
  const assetIds = new Set<string>();
  collectBlockAssetIds(blocks, assetIds);
  if (extra?.trash) {
    for (const item of extra.trash) {
      collectBlockAssetIds('block' in item ? [item.block] : item.blocks, assetIds);
    }
  }
  if (extra?.pageRevisions) {
    for (const rev of extra.pageRevisions) {
      for (const id of revisionAssetIds(rev.snapshot)) assetIds.add(id);
    }
  }
  if (extra?.customTemplates) {
    for (const id of collectTemplateAssetIds(extra.customTemplates)) assetIds.add(id);
  }
  if (extra?.archives) {
    for (const archive of extra.archives) {
      collectBlockAssetIds(archive.snapshot.blocks, assetIds);
      for (const item of archive.trash ?? []) {
        collectBlockAssetIds('block' in item ? [item.block] : item.blocks, assetIds);
      }
    }
  }
  const { assets, assetMeta } = await encodeAssetMap(assetIds);
  const payload: Record<string, unknown> = {
    app: 'mynote',
    version: extra ? 3 : 2,
    exportedAt: Date.now(),
    notebooks,
    sections,
    pages,
    blocks,
    ...(extra?.trash ? { trash: extra.trash } : {}),
    ...(extra?.pageRevisions ? { pageRevisions: extra.pageRevisions } : {}),
    ...(extra?.customTemplates ? { customTemplates: extra.customTemplates } : {}),
    ...(extra?.archives ? { archives: extra.archives } : {}),
    ...(extra?.currentHistoryEpoch !== undefined ? { currentHistoryEpoch: extra.currentHistoryEpoch } : {}),
    assets,
    ...(Object.keys(assetMeta).length > 0 ? { assetMeta } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

/** Serialize a full disaster-recovery backup (excludes cloud credentials and OAuth tokens). */
export async function exportFullBackupJSON(snapshot: db.Snapshot): Promise<string> {
  const [trash, pageRevisions, archives, currentHistoryEpoch] = await Promise.all([
    db.loadTrash(),
    db.loadAllRevisions(),
    db.loadArchives(),
    db.loadCurrentHistoryEpoch(),
  ]);
  const customTemplates = loadCustomTemplates();
  return exportSnapshotJSON(snapshot, {
    trash,
    pageRevisions,
    customTemplates,
    archives,
    currentHistoryEpoch,
  });
}

/** Serialize archived page history with all images referenced by its revisions. */
export async function exportArchivedHistoryJSON(epoch: number): Promise<string> {
  const revisions = await db.loadArchivedRevisions(epoch);
  const ids = new Set(revisions.flatMap((revision) => revisionAssetIds(revision.snapshot)));
  const assets = await encodeAssetMap(ids);
  return JSON.stringify({ app: 'mynote-page-history-archive', version: 1, epoch, revisions, assets }, null, 2);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
