import {
  createAsset,
  createFileAsset,
  registerPreStagedFileAsset,
  registerPreStagedImageAsset,
} from './assets.ts';
import { pauseAutoSync } from './autoSyncScheduler.ts';
import * as db from './db.ts';
import { pickNativeImportFiles, pickNativeImportFolder } from './documentImport.ts';
import { escapeHtml, sanitizePastedHtml } from './editor.ts';
import { ensureMathConverter } from './equation.ts';
import {
  createImportAttachmentBlock,
  createImportPage,
  createImportTextBlock,
  estimateHtmlBlockHeight,
  ImportBatchBuffer,
} from './importBatch.ts';
import { buildInlineAttachmentHtml } from './inlineAttachmentDom.ts';
import type { OneNoteImportProgress, OneNoteImportResult } from './onenoteGraphImport.ts';
import { isTauriRuntime, tauriInvoke } from './platform.ts';
import { isPageLocked, suspendIdleLock } from './security.ts';
import { useStore } from './store.ts';
import { SECTION_COLORS } from './types.ts';

export interface OfflineOneNoteImage {
  token: string;
  filename: string;
  mime: string;
  dataBase64: string;
  stagedSha256?: string | null;
  stagedExt?: string | null;
  size?: number;
  width?: number;
  alt?: string;
}

export interface OfflineOneNoteAttachment {
  token?: string | null;
  filename: string;
  mime: string;
  dataBase64: string;
  stagedSha256?: string | null;
  stagedExt?: string | null;
  size?: number;
}

export interface OfflineOneNoteBlock {
  x: number;
  y: number;
  width: number;
  html: string;
  images: OfflineOneNoteImage[];
}

export interface OfflineOneNotePage {
  title: string;
  level: number;
  createdAt?: number | null;
  blocks: OfflineOneNoteBlock[];
  attachments: OfflineOneNoteAttachment[];
}

export interface OfflineOneNoteSection {
  name: string;
  pageCount: number;
  pages: OfflineOneNotePage[];
}

export interface OfflineOneNoteResult {
  sourceName: string;
  sections: OfflineOneNoteSection[];
  warnings: string[];
}

export interface OfflineOneNoteSectionStub {
  name: string;
  filePath: string;
  sizeBytes: number;
}

export interface OfflineOneNoteScanManifest {
  sourceName: string;
  sections: OfflineOneNoteSectionStub[];
  warnings: string[];
}

export interface OfflineOneNoteSectionParseResult {
  section: OfflineOneNoteSection | null;
  warnings: string[];
}

interface StagedVaultCommitResult {
  sha256: string;
  ext: string;
  size: number;
  dedup: boolean;
  width?: number | null;
  height?: number | null;
}

export async function pickOfflineOneNoteFile(): Promise<string | null> {
  const files = await pickNativeImportFiles(
    '选择 OneNote 离线文件（.one / .onepkg / .onetoc2）',
    'OneNote 文件 (*.one;*.onepkg;*.onetoc2)|*.one;*.onepkg;*.onetoc2|所有文件 (*.*)|*.*',
    false,
  );
  return files[0] ?? null;
}

export async function pickOfflineOneNoteFolder(): Promise<string | null> {
  return pickNativeImportFolder('选择 OneNote 笔记本文件夹');
}

/** Legacy single-shot parse (kept for backwards compatibility). */
export async function scanOfflineOneNoteSource(path: string): Promise<OfflineOneNoteResult> {
  return tauriInvoke<OfflineOneNoteResult>('onenote_parse_offline_source', { path });
}

/** Phase 1: Fast lightweight manifest scan (zero HTML/media decoding). */
export async function scanOfflineOneNoteManifest(path: string): Promise<OfflineOneNoteScanManifest> {
  return tauriInvoke<OfflineOneNoteScanManifest>('onenote_scan_offline_source', { path });
}

/** Phase 2: Parse a single `.one` section on demand with Rust `catch_unwind` isolation. */
export async function parseOfflineOneNoteSection(
  filePath: string,
  displayName?: string,
): Promise<OfflineOneNoteSectionParseResult> {
  return tauriInvoke<OfflineOneNoteSectionParseResult>('onenote_parse_offline_section', {
    filePath,
    displayName: displayName ?? null,
  });
}

export async function cleanupOfflineImportStaging(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await tauriInvoke('import_cleanup_staging');
  } catch { /* ignore */ }
}

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

interface OfflineImportContext {
  targetNotebookId: string;
  targetMode: 'new-notebook' | 'current-notebook';
  reusedDefaultSectionId: string | null;
  firstImportedSectionId: string | null;
  firstImportedPageId: string | null;
  doneSections: number;
  donePages: number;
  importedMedia: number;
  importedAttachments: number;
  cancelled: boolean;
  warnings: string[];
  batch: ImportBatchBuffer;
  signal?: AbortSignal;
  onProgress?: (p: OneNoteImportProgress) => void;
}

async function importSingleOfflineSection(
  sec: OfflineOneNoteSection,
  sIdx: number,
  totalWork: number,
  ctx: OfflineImportContext,
): Promise<void> {
  const currentStore = useStore.getState();
  let sectionId: string;
  if (sIdx === 0 && ctx.reusedDefaultSectionId) {
    sectionId = ctx.reusedDefaultSectionId;
    currentStore.renameSection(sectionId, sec.name);
    const starters = useStore.getState().pages.filter((p) => p.sectionId === sectionId);
    if (starters.length === 1 && !useStore.getState().blocks.some((b) => b.pageId === starters[0].id)) {
      useStore.getState().deletePage(starters[0].id);
    }
  } else {
    sectionId = currentStore.createSection(sec.name, { silent: true, skipDefaultPage: true });
  }
  if (!ctx.firstImportedSectionId && sectionId) ctx.firstImportedSectionId = sectionId;
  if (sectionId) {
    const siblingCount = useStore.getState().sections.filter((s) => s.notebookId === ctx.targetNotebookId).length;
    const colorIdx = ctx.targetMode === 'new-notebook' ? sIdx : Math.max(0, siblingCount - 1);
    useStore.getState().setSectionColor(sectionId, SECTION_COLORS[colorIdx % SECTION_COLORS.length]);
  }
  ctx.doneSections += 1;

  let pageOrder = useStore.getState().pages
    .filter((p) => p.sectionId === sectionId)
    .reduce((m, p) => Math.max(m, p.order), 0);

  if (sec.pages.length === 0 && sectionId) {
    pageOrder += 1;
    const emptyPg = createImportPage({ sectionId, title: '未命名页面', order: pageOrder });
    ctx.batch.addPage(emptyPg);
    if (!ctx.firstImportedPageId) ctx.firstImportedPageId = emptyPg.id;
    await ctx.batch.maybeFlush();
    return;
  }

  const targetSec = useStore.getState().sections.find((s) => s.id === sectionId);
  const secHasLock = Boolean(targetSec?.lockHash);
  const lastByLevel: Record<number, string | undefined> = {};

  for (const page of sec.pages) {
    if (ctx.signal?.aborted) {
      ctx.cancelled = true;
      break;
    }
    ctx.donePages += 1;
    ctx.onProgress?.({
      current: ctx.donePages,
      total: Math.max(totalWork, ctx.donePages),
      phase: '导入页面、图片与附件',
      detail: `${sec.name} / ${page.title}`,
    });

    const lvl = Math.max(0, Math.min(2, page.level));
    const parentId = lvl > 0 ? lastByLevel[lvl - 1] : undefined;
    pageOrder += 1;
    const newPage = createImportPage({
      sectionId,
      title: page.title,
      order: pageOrder,
      parentId,
      createdAt: typeof page.createdAt === 'number' && Number.isFinite(page.createdAt) && page.createdAt > 0
        ? page.createdAt
        : undefined,
    });
    const pageId = newPage.id;
    ctx.batch.addPage(newPage);
    if (secHasLock) {
      // Encrypted target section: flush page immediately so activeAssetLockResolver can resolve lock state.
      await ctx.batch.flush();
    }
    if (!ctx.firstImportedPageId) ctx.firstImportedPageId = pageId;
    lastByLevel[lvl] = pageId;

    if (page.blocks.some((b) => b.html.includes('inline-equation'))) {
      await ensureMathConverter().catch(() => {});
    }

    const curState = useStore.getState();
    const targetPage = curState.pages.find((p) => p.id === pageId);
    const pageHasLock = secHasLock || Boolean(targetPage?.lockHash);
    const pageLockedNow = Boolean(targetPage && isPageLocked(targetPage, targetSec, curState.unlockedIds));
    const consumedAttachmentTokens = new Set<string>();
    let blockZ = 0;

    const saveOfflineImage = async (img: OfflineOneNoteImage) => {
      const isSvg = /svg/i.test(img.mime || '') || img.filename.toLowerCase().endsWith('.svg');
      if (img.stagedSha256 && img.stagedExt && isTauriRuntime() && !isSvg && !pageHasLock && !pageLockedNow) {
        const committed = await tauriInvoke<StagedVaultCommitResult>('import_commit_staged_to_vault', {
          sha256: img.stagedSha256,
          ext: img.stagedExt,
        });
        if (typeof committed.width === 'number' && committed.width > 0 && typeof committed.height === 'number' && committed.height > 0) {
          const registered = await registerPreStagedImageAsset({
            sha256: img.stagedSha256,
            ext: img.stagedExt,
            size: img.size ?? committed.size,
            width: committed.width,
            height: committed.height,
            name: img.filename,
            mime: img.mime || 'image/png',
            targetPageId: pageId,
          });
          if (registered) return registered;
        }
      }
      const b64 = img.stagedSha256 && img.stagedExt && isTauriRuntime()
        ? await tauriInvoke<string>('import_read_staged_base64', {
            sha256: img.stagedSha256,
            ext: img.stagedExt,
          })
        : img.dataBase64;
      const blob = base64ToBlob(b64, img.mime);
      return createAsset(blob, img.filename, { targetPageId: pageId });
    };

    const saveOfflineAttachment = async (att: OfflineOneNoteAttachment) => {
      if (att.stagedSha256 && att.stagedExt && isTauriRuntime() && !pageHasLock && !pageLockedNow) {
        const committed = await tauriInvoke<StagedVaultCommitResult>('import_commit_staged_to_vault', {
          sha256: att.stagedSha256,
          ext: att.stagedExt,
        });
        const registered = await registerPreStagedFileAsset({
          sha256: att.stagedSha256,
          ext: att.stagedExt,
          size: att.size ?? committed.size,
          name: att.filename,
          mime: att.mime,
          targetPageId: pageId,
        });
        if (registered) {
          return {
            assetId: registered.id,
            size: registered.size ?? att.size ?? committed.size,
            mime: att.mime || 'application/octet-stream',
          };
        }
      }
      const b64 = att.stagedSha256 && att.stagedExt && isTauriRuntime()
        ? await tauriInvoke<string>('import_read_staged_base64', {
            sha256: att.stagedSha256,
            ext: att.stagedExt,
          })
        : att.dataBase64;
      const blob = base64ToBlob(b64, att.mime);
      const asset = await createFileAsset(blob, att.filename, att.mime, { targetPageId: pageId });
      return {
        assetId: asset.id,
        size: asset.size ?? blob.size,
        mime: att.mime || blob.type || 'application/octet-stream',
      };
    };

    if (page.blocks.length === 0) {
      blockZ += 1;
      ctx.batch.addBlock(createImportTextBlock(pageId, 48, 36, '<p><br></p>', blockZ));
    }

    let maxBottomY = 220;
    for (const blk of page.blocks) {
      let html = blk.html;
      for (const img of blk.images) {
        try {
          const asset = await saveOfflineImage(img);
          const widthStyle = img.width ? `width:${img.width}px;max-width:100%` : 'max-width:100%';
          const altText = img.alt?.trim() || img.filename;
          html = html.split(img.token).join(
            `<img class="inline-image" data-asset-id="${escapeHtml(asset.id)}" alt="${escapeHtml(altText)}" style="${widthStyle}" />`,
          );
          ctx.importedMedia += 1;
        } catch {
          html = html.split(img.token).join('');
          ctx.warnings.push(`图片「${img.filename}」保存失败（页面：${page.title}）`);
        }
      }
      for (const att of page.attachments) {
        if (!att.token || !html.includes(att.token)) continue;
        consumedAttachmentTokens.add(att.token);
        try {
          const saved = await saveOfflineAttachment(att);
          const chipHtml = buildInlineAttachmentHtml({
            assetId: saved.assetId,
            name: att.filename,
            size: saved.size,
            mime: saved.mime,
            variant: 'chip',
            sizePreset: 'sm',
          });
          html = html.split(att.token).join(chipHtml);
          ctx.importedAttachments += 1;
        } catch {
          html = html.split(att.token).join(`<p>📎 ${escapeHtml(att.filename)}</p>`);
          ctx.warnings.push(`附件「${att.filename}」保存失败（页面：${page.title}）`);
        }
      }
      const cleanHtml = sanitizePastedHtml(html) || '<p><br></p>';
      blockZ += 1;
      ctx.batch.addBlock(createImportTextBlock(pageId, blk.x, blk.y, cleanHtml, blockZ, {
        precisePosition: true,
        width: blk.width,
      }));
      maxBottomY = Math.max(maxBottomY, blk.y + estimateHtmlBlockHeight(cleanHtml) + 24);
    }

    let attY = maxBottomY;
    for (const att of page.attachments) {
      if (att.token && consumedAttachmentTokens.has(att.token)) continue;
      try {
        const saved = await saveOfflineAttachment(att);
        blockZ += 1;
        ctx.batch.addBlock(createImportAttachmentBlock(pageId, 48, attY, {
          assetId: saved.assetId,
          name: att.filename,
          size: saved.size,
          mime: saved.mime,
        }, blockZ));
        attY += 76;
        ctx.importedAttachments += 1;
      } catch {
        ctx.warnings.push(`附件「${att.filename}」保存失败（页面：${page.title}）`);
      }
    }

    await ctx.batch.maybeFlush();
  }
}

/**
 * Two-phase streaming importer: parses one `.one` section at a time from Rust,
 * commits pages & blocks in O(N) chunks, and releases each section immediately after import.
 */
export async function importOfflineOneNoteManifest(
  manifest: OfflineOneNoteScanManifest,
  selectedSectionIndices: number[],
  options: { targetMode: 'new-notebook' | 'current-notebook'; notebookName?: string; signal?: AbortSignal },
  onProgress?: (p: OneNoteImportProgress) => void,
): Promise<OneNoteImportResult> {
  const chosen = selectedSectionIndices
    .map((idx) => manifest.sections[idx])
    .filter((s): s is OfflineOneNoteSectionStub => Boolean(s));
  if (chosen.length === 0) {
    throw new Error('请至少勾选一个要导入的分节');
  }

  const { signal } = options;
  await useStore.getState().ensureAllBlocksLoaded();
  await db.flush().catch(() => {});
  const resumeAutoSync = pauseAutoSync();
  const resumeHistory = db.suspendHistoryCapture();
  const resumeAutoFlush = db.suspendAutoFlush();
  const resumeIdleLock = suspendIdleLock();
  useStore.getState().setImporting(true);

  const store = useStore.getState();
  let reusedDefaultSectionId: string | null = null;
  let targetNotebookId = store.currentNotebookId ?? '';
  if (options.targetMode === 'new-notebook') {
    targetNotebookId = store.createNotebook((options.notebookName || manifest.sourceName || 'OneNote 离线导入').trim());
    const firstSec = useStore.getState().sections.find((s) => s.notebookId === targetNotebookId);
    if (firstSec) reusedDefaultSectionId = firstSec.id;
  }

  const ctx: OfflineImportContext = {
    targetNotebookId,
    targetMode: options.targetMode,
    reusedDefaultSectionId,
    firstImportedSectionId: null,
    firstImportedPageId: null,
    doneSections: 0,
    donePages: 0,
    importedMedia: 0,
    importedAttachments: 0,
    cancelled: false,
    warnings: [...manifest.warnings],
    batch: new ImportBatchBuffer(120),
    signal,
    onProgress,
  };

  try {
    for (let sIdx = 0; sIdx < chosen.length; sIdx += 1) {
      if (signal?.aborted) {
        ctx.cancelled = true;
        break;
      }
      const stub = chosen[sIdx];
      onProgress?.({
        current: sIdx,
        total: chosen.length,
        phase: `解析分节（${sIdx + 1}/${chosen.length}）`,
        detail: stub.name,
      });
      let parsed: OfflineOneNoteSectionParseResult;
      try {
        parsed = await parseOfflineOneNoteSection(stub.filePath, stub.name);
      } catch (err) {
        ctx.warnings.push(`分节「${stub.name}」解析失败：${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (parsed.warnings.length > 0) {
        ctx.warnings.push(...parsed.warnings);
      }
      if (!parsed.section) continue;
      if (signal?.aborted) {
        ctx.cancelled = true;
        break;
      }
      const estimatedTotal = ctx.donePages + parsed.section.pages.length;
      await importSingleOfflineSection(parsed.section, sIdx, estimatedTotal, ctx);
      await ctx.batch.flush();
      if (ctx.cancelled) break;
    }
  } finally {
    await ctx.batch.flush().catch(() => {});
    useStore.getState().setImporting(false);
    resumeAutoFlush();
    await db.flush().catch(() => {});
    resumeIdleLock();
    resumeHistory();
    resumeAutoSync();
    if (!ctx.cancelled) {
      await cleanupOfflineImportStaging();
    }
  }

  if (ctx.firstImportedPageId) {
    useStore.getState().selectPage(ctx.firstImportedPageId);
  } else if (ctx.firstImportedSectionId) {
    useStore.getState().selectSection(ctx.firstImportedSectionId);
  }

  if (ctx.cancelled) {
    ctx.warnings.push('导入已手动停止，已导入的页面与图片均已安全保存');
  }

  return {
    sectionCount: ctx.doneSections,
    pageCount: ctx.donePages,
    mediaCount: ctx.importedMedia,
    attachmentCount: ctx.importedAttachments,
    cancelled: ctx.cancelled,
    warnings: ctx.warnings,
  };
}

/** Legacy pre-parsed result importer (uses the same O(N) chunked pipeline). */
export async function importOfflineOneNoteResult(
  result: OfflineOneNoteResult,
  selectedSectionIndices: number[],
  options: { targetMode: 'new-notebook' | 'current-notebook'; notebookName?: string; signal?: AbortSignal },
  onProgress?: (p: OneNoteImportProgress) => void,
): Promise<OneNoteImportResult> {
  const chosen = selectedSectionIndices
    .map((idx) => result.sections[idx])
    .filter((s): s is OfflineOneNoteSection => Boolean(s));
  if (chosen.length === 0) {
    throw new Error('请至少勾选一个要导入的分节');
  }

  const totalPages = Math.max(1, chosen.reduce((sum, s) => sum + s.pages.length, 0));
  const { signal } = options;

  await useStore.getState().ensureAllBlocksLoaded();
  await db.flush().catch(() => {});
  const resumeAutoSync = pauseAutoSync();
  const resumeHistory = db.suspendHistoryCapture();
  const resumeAutoFlush = db.suspendAutoFlush();
  const resumeIdleLock = suspendIdleLock();
  useStore.getState().setImporting(true);

  const store = useStore.getState();
  let reusedDefaultSectionId: string | null = null;
  let targetNotebookId = store.currentNotebookId ?? '';
  if (options.targetMode === 'new-notebook') {
    targetNotebookId = store.createNotebook((options.notebookName || result.sourceName || 'OneNote 离线导入').trim());
    const firstSec = useStore.getState().sections.find((s) => s.notebookId === targetNotebookId);
    if (firstSec) reusedDefaultSectionId = firstSec.id;
  }

  const ctx: OfflineImportContext = {
    targetNotebookId,
    targetMode: options.targetMode,
    reusedDefaultSectionId,
    firstImportedSectionId: null,
    firstImportedPageId: null,
    doneSections: 0,
    donePages: 0,
    importedMedia: 0,
    importedAttachments: 0,
    cancelled: false,
    warnings: [...result.warnings],
    batch: new ImportBatchBuffer(120),
    signal,
    onProgress,
  };

  try {
    for (let sIdx = 0; sIdx < chosen.length; sIdx += 1) {
      if (signal?.aborted) {
        ctx.cancelled = true;
        break;
      }
      await importSingleOfflineSection(chosen[sIdx], sIdx, totalPages, ctx);
      if (ctx.cancelled) break;
    }
  } finally {
    await ctx.batch.flush().catch(() => {});
    useStore.getState().setImporting(false);
    resumeAutoFlush();
    await db.flush().catch(() => {});
    resumeIdleLock();
    resumeHistory();
    resumeAutoSync();
    if (!ctx.cancelled) {
      await cleanupOfflineImportStaging();
    }
  }

  if (ctx.firstImportedPageId) {
    useStore.getState().selectPage(ctx.firstImportedPageId);
  } else if (ctx.firstImportedSectionId) {
    useStore.getState().selectSection(ctx.firstImportedSectionId);
  }

  if (ctx.cancelled) {
    ctx.warnings.push('导入已手动停止，已导入的页面与图片均已安全保存');
  }

  return {
    sectionCount: ctx.doneSections,
    pageCount: ctx.donePages,
    mediaCount: ctx.importedMedia,
    attachmentCount: ctx.importedAttachments,
    cancelled: ctx.cancelled,
    warnings: ctx.warnings,
  };
}
