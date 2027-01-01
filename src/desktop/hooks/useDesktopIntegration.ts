import { useEffect } from 'react';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { audioRecorder, formatAudioTime } from '../../features/audio/audioRecorder';
import { stopAndSaveActiveRecording } from '../../features/audio/GlobalVoiceRecorderPill';
import { flushSync } from 'react-dom';
import { createAsset } from '../../assets';
import * as db from '../../db';
import { escapeHtml, sanitizeHtml, sanitizePastedHtml } from '../../editor';
import { blockToText } from '../../blocks';
import { executeMcpToolCall, type McpStoreAdapter, type PendingMcpRequest } from '../../features/ai/mcpBridge';
import { ingestWebClipAsync } from '../../features/clipper/ingest';
import { markdownToHtml } from '../../markdownImport';
import { isTauriRuntime, listenTauriEvent, tauriInvoke } from '../../platform';
import { isPageLocked, isSectionLocked } from '../../security';
import { runActiveCloudSync } from '../../cloudSyncActions';
import { readActiveSyncChannel, readSyncEnabled } from '../../syncChannels';
import { useStore } from '../../store';
import { nextOrder, uid } from '../../utils';
import type { Block, Page } from '../../types';
import { WEB_CLIP_SECTION_NAME, type WebClipIngestResult, type WebClipPayload, type WebClipSectionRef } from '../../features/clipper/types';
import type { QuickCaptureListPayload, QuickCaptureNoteSummary, QuickCaptureSavePayload } from '../quickCapture/QuickCaptureApp';

const DESKTOP_ACTION_EVENT = 'mynote-desktop-action';
const CLIP_RECEIPTS_STORAGE_KEY = 'mynote.clipper.receipts.v1';

interface ClipReceipt {
  pageId: string;
  blockIds: string[];
  assetCount?: number;
  missingAssetCount?: number;
}

const clipReceipts = new Map<string, ClipReceipt>();
try {
  const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(CLIP_RECEIPTS_STORAGE_KEY);
  const saved = raw ? JSON.parse(raw) as Record<string, ClipReceipt> : null;
  if (saved && typeof saved === 'object') {
    for (const [clipId, receipt] of Object.entries(saved)) {
      if (clipId && receipt && typeof receipt.pageId === 'string' && Array.isArray(receipt.blockIds)) {
        clipReceipts.set(clipId, receipt);
      }
    }
  }
} catch {
  /* A corrupt legacy receipt cache must never block clipping. */
}

function persistClipReceipts(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Array.from(clipReceipts.entries());
    if (entries.length > 2000) {
      for (const [clipId] of entries.slice(0, entries.length - 2000)) clipReceipts.delete(clipId);
    }
    localStorage.setItem(CLIP_RECEIPTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(clipReceipts)));
  } catch {
    /* The in-memory receipt still protects retries for the current app session. */
  }
}

function rememberClipReceipt(clipId: string, result: WebClipIngestResult): void {
  if (!clipId || !result.ok || !result.pageId) return;
  clipReceipts.set(clipId, {
    pageId: result.pageId,
    blockIds: [...result.blockIds],
    ...(typeof result.assetCount === 'number' ? { assetCount: result.assetCount } : {}),
    ...(typeof result.missingAssetCount === 'number' ? { missingAssetCount: result.missingAssetCount } : {}),
  });
  persistClipReceipts();
}

function currentWriteErrorForPage(pageId: string): string | null {
  const s = useStore.getState();
  const page = s.pages.find((p) => p.id === pageId);
  if (!page) return '目标页面已不存在，无法写入网页剪辑';
  const section = s.sections.find((item) => item.id === page.sectionId);
  if (!section) return '目标页面的分节已不存在，无法写入网页剪辑';
  const unlocked = new Set(s.unlockedIds);
  if ((page.lockHash && !unlocked.has(page.id)) || (section.lockHash && !unlocked.has(section.id))) {
    return '目标页面或所在分节已密码锁定，请先在星月笔记中解锁后再剪辑';
  }
  return null;
}

function measureBlockHeight(blockId: string): number | null {
  const el = document.querySelector<HTMLElement>(`.canvas-surface [data-block-id="${CSS.escape(blockId)}"]`);
  if (!el) return null;
  const zoom = useStore.getState().zoom || 1;
  const height = el.getBoundingClientRect().height / zoom;
  return Number.isFinite(height) && height > 0 ? Math.ceil(height) : null;
}

function measureCurrentPageBlocks(): ReturnType<typeof useStore.getState>['blocks'] {
  const s = useStore.getState();
  return s.blocks.map((block) => {
    if (block.pageId !== s.currentPageId) return block;
    const measured = measureBlockHeight(block.id);
    return measured ? { ...block, height: measured } : block;
  });
}

export type DesktopAction =
  | { kind: 'quick-note' }
  | { kind: 'open-file' }
  | { kind: 'web-clip' }
  | { kind: 'lan-sync-toggle' }
  | { kind: 'quit' };

let drainingMcp = false;
async function drainPendingMcpRequests(): Promise<void> {
  if (!isTauriRuntime() || drainingMcp) return;
  drainingMcp = true;
  try {
    while (true) {
      const pending = await tauriInvoke<PendingMcpRequest[]>('take_pending_mcp_requests').catch(() => []);
      if (pending.length === 0) break;
      const adapter: McpStoreAdapter = {
        getSnapshot: () => {
          const s = useStore.getState();
          return {
            ready: s.ready && !s.replacing,
            demoMode: s.demoMode,
            notebooks: s.notebooks,
            sections: s.sections,
            pages: s.pages,
            blocks: s.blocks,
            unlockedIds: s.unlockedIds,
            currentNotebookId: s.currentNotebookId,
            currentSectionId: s.currentSectionId,
            currentPageId: s.currentPageId,
          };
        },
        ensureAllBlocksLoaded: () => useStore.getState().ensureAllBlocksLoaded(),
        blockToPlainText: blockToText,
        createSection: (name, opts) => useStore.getState().createSection(name, opts),
        renameSection: (id, name) => useStore.getState().renameSection(id, name),
        reorderSections: (nbId, ids) => useStore.getState().reorderSections(nbId, ids),
        renamePage: (id, title) => useStore.getState().renamePage(id, title),
        movePagesToSection: (ids, targetSecId) => useStore.getState().movePagesToSection(ids, targetSecId),
        applySectionPageStructure: (secId, entries) => useStore.getState().applySectionPageStructure(secId, entries),
        updatePageTags: (ids, tags, mode) => useStore.getState().updatePageTags(ids, tags, mode),
        createPage: (secId, title) => useStore.getState().createPage(secId, title),
        addTextBlock: (pgId, x, y, html, opts) => useStore.getState().addTextBlock(pgId, x, y, html, opts),
        deletePages: (ids) => useStore.getState().deletePages(ids),
        notify: (msg) => useStore.getState().notify(msg),
      };
      for (const req of pending) {
        let result;
        try {
          result = await executeMcpToolCall(req, adapter);
        } catch (err) {
          result = {
            isError: true,
            text: err instanceof Error ? err.message : '执行 MCP 工具时发生未知错误',
          };
        }
        await tauriInvoke('resolve_mcp_request', {
          requestId: req.requestId,
          result,
        }).catch(() => {});
      }
    }
  } finally {
    drainingMcp = false;
  }
}

interface DesktopOpenFile {
  name: string;
  content: string;
}

interface PendingWebClip {
  requestId: string;
  payload: unknown;
}

async function importPendingFiles(): Promise<void> {
  const files = await tauriInvoke<DesktopOpenFile[]>('take_pending_desktop_files');
  if (files.length === 0) return;
  if (useStore.getState().demoMode) {
    useStore.getState().notify('本地存储不可用：演示模式下无法导入文件');
    return;
  }
  const { importDocumentFileToPage } = await import('../../markdownImport');
  for (const file of files) {
    const isMarkdown = /\.(md|markdown)$/i.test(file.name);
    const payload = new File([file.content], file.name, { type: isMarkdown ? 'text/markdown' : 'text/plain' });
    const result = await importDocumentFileToPage(payload, useStore.getState());
    useStore.getState().notify(`已从「${file.name}」导入并创建页面「${result.title}」`);
  }
}

function buildClipperCatalogSnapshot() {
  const s = useStore.getState();
  const currentPage = s.pages.find((p) => p.id === s.currentPageId);
  return {
    ready: s.ready && !s.replacing,
    demoMode: s.demoMode,
    appVersion: '',
    currentNotebookId: s.currentNotebookId,
    currentSectionId: s.currentSectionId,
    currentPageId: s.currentPageId,
    currentPageTitle: currentPage?.title ?? null,
    notebooks: [...s.notebooks]
      .sort((a, b) => a.order - b.order)
      .map((nb) => ({ id: nb.id, name: nb.name, order: nb.order })),
    sections: [...s.sections]
      .sort((a, b) => a.order - b.order)
      .map((sec) => ({
        id: sec.id,
        notebookId: sec.notebookId,
        name: sec.name,
        order: sec.order,
        locked: isSectionLocked(sec, s.unlockedIds),
      })),
  };
}

let webClipDrainRunning = false;
async function drainPendingWebClips(): Promise<void> {
  if (webClipDrainRunning) return;
  webClipDrainRunning = true;
  try {
    for (;;) {
      const pending = await tauriInvoke<PendingWebClip[]>('take_pending_web_clips').catch(() => []);
      if (pending.length === 0) break;
      for (const item of pending) {
        let result: Record<string, unknown>;
        try {
          const s = useStore.getState();
          if (!s.ready || s.replacing) {
            result = { ok: false, blockIds: [], skippedReason: 'not-ready', error: '星月笔记尚未就绪' };
          } else if (s.demoMode) {
            result = { ok: false, blockIds: [], skippedReason: 'demo-mode', error: '演示模式下无法保存网页剪辑' };
          } else {
            const payload = item.payload as WebClipPayload | null;
            const clipId = payload && typeof payload.clipId === 'string' ? payload.clipId : '';
            const receipt = clipId ? clipReceipts.get(clipId) : undefined;
            if (clipId && receipt && s.pages.some((page) => page.id === receipt.pageId)) {
              result = { ok: true, deduplicated: true, skippedReason: 'duplicate-clip-id', ...receipt };
            } else {
              if (clipId && receipt) clipReceipts.delete(clipId);
              s.toggleSettings(false);
              s.toggleTrash(false);
              const res = await ingestWebClipAsync(
                item.payload,
                {
                  currentPageId: s.currentPageId,
                  currentSectionId: s.currentSectionId,
                  sections: s.sections,
                  pages: s.pages,
                  unlockedIds: s.unlockedIds,
                  blocks: measureCurrentPageBlocks(),
                  checkWriteAllowed: (pageId) => currentWriteErrorForPage(pageId),
                  getBlockHeight: (blockId) => measureBlockHeight(blockId),
                  deleteBlocks: (blockIds) => {
                    flushSync(() => {
                      for (const id of blockIds) useStore.getState().deleteBlock(id, { toast: false });
                    });
                  },
                  ensureClipSection: (preferredNotebookId) =>
                    flushSync(() => findOrCreateWebClipSection(preferredNotebookId)),
                  createPage: (sectionId, title) => flushSync(() => useStore.getState().createPage(sectionId, title)),
                  selectPage: (id) => flushSync(() => useStore.getState().selectPage(id)),
                  addTextBlock: (pageId, x, y, html, opts) =>
                    flushSync(() => useStore.getState().addTextBlock(pageId, x, y, html, opts)),
                  addImageBlock: async (pageId, x, y, blob, name) => {
                    const id = await useStore.getState().addImageBlock(pageId, x, y, blob, name ?? 'web-clip-image.png');
                    flushSync(() => {});
                    return id;
                  },
                  createImageAsset: (blob, name) => createAsset(blob, name),
                  notify: (msg) => useStore.getState().notify(msg),
                },
                {
                  seenClipIds: new Set(clipReceipts.keys()),
                  sanitizeHtml: sanitizePastedHtml,
                  markdownToHtml,
                },
              );
              result = { ...res };
              if (res.ok && clipId) rememberClipReceipt(clipId, res);
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          result = { ok: false, blockIds: [], error: message };
        }
        await tauriInvoke('resolve_web_clip_request', {
          requestId: item.requestId,
          result,
        }).catch(() => {});
        flushSync(() => {});
      }
      await tauriInvoke('update_clipper_catalog', { catalog: buildClipperCatalogSnapshot() }).catch(() => {});
    }
  } finally {
    webClipDrainRunning = false;
  }
}

const quickCaptureDraftPageMap = new Map<string, string>();

function findOrCreateQuickSectionId(): string | null {
  const state = useStore.getState();
  const quickSectionName = '快速笔记';
  const existing = state.sections.find(
    (sec) => sec.notebookId === state.currentNotebookId && sec.name === quickSectionName && !isSectionLocked(sec, state.unlockedIds),
  ) ?? state.sections.find(
    (sec) => sec.name === quickSectionName && !isSectionLocked(sec, state.unlockedIds),
  );
  if (existing) return existing.id;
  const newId = state.createSection(quickSectionName);
  return newId || null;
}

function findOrCreateWebClipSection(preferredNotebookId?: string): WebClipSectionRef | null {
  const state = useStore.getState();
  const targetNbId =
    (preferredNotebookId && state.notebooks.some((n) => n.id === preferredNotebookId) ? preferredNotebookId : null)
    ?? (state.currentNotebookId && state.notebooks.some((n) => n.id === state.currentNotebookId) ? state.currentNotebookId : null)
    ?? state.notebooks[0]?.id
    ?? null;
  if (!targetNbId) return null;

  const sameNbMatches = state.sections.filter(
    (sec) => sec.notebookId === targetNbId && sec.name.trim() === WEB_CLIP_SECTION_NAME,
  );
  const existing =
    sameNbMatches.find((sec) => !isSectionLocked(sec, state.unlockedIds))
    ?? sameNbMatches[0];
  if (existing) {
    return {
      id: existing.id,
      notebookId: existing.notebookId,
      ...(existing.lockHash ? { lockHash: existing.lockHash } : {}),
    };
  }

  if (state.currentNotebookId !== targetNbId) {
    state.selectNotebook(targetNbId);
  }
  const newId = useStore.getState().createSection(WEB_CLIP_SECTION_NAME, { silent: true, skipDefaultPage: true });
  if (!newId) return null;
  const created = useStore.getState().sections.find((sec) => sec.id === newId);
  if (created) {
    return {
      id: created.id,
      notebookId: created.notebookId,
      ...(created.lockHash ? { lockHash: created.lockHash } : {}),
    };
  }
  return { id: newId, notebookId: targetNbId };
}

function buildQuickCaptureListPayload(ack?: { ackDraftId: string; savedPageId: string }): QuickCaptureListPayload {
  const state = useStore.getState();
  const quickSectionName = '快速笔记';
  const quickSection = state.sections.find(
    (sec) => sec.notebookId === state.currentNotebookId && sec.name === quickSectionName && !isSectionLocked(sec, state.unlockedIds),
  ) ?? state.sections.find(
    (sec) => sec.name === quickSectionName && !isSectionLocked(sec, state.unlockedIds),
  );
  const notes: QuickCaptureNoteSummary[] = [];
  if (quickSection) {
    const quickPages = state.pages
      .filter((p) => p.sectionId === quickSection.id && !isPageLocked(p, quickSection, state.unlockedIds))
      .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
      .slice(0, 30);
    for (const page of quickPages) {
      const pageBlocks = state.blocks
        .filter((b) => b.pageId === page.id)
        .sort((a, b) => a.y - b.y || a.x - b.x);
      const plain = pageBlocks.map((b) => blockToText(b)).filter(Boolean).join('\n').trim();
      const richHtml = pageBlocks
        .filter((b) => b.type === 'text' && b.html)
        .map((b) => sanitizeHtml(b.html || ''))
        .filter(Boolean)
        .join('');
      notes.push({
        id: page.id,
        title: page.title || '未命名页面',
        content: plain,
        html: richHtml || quickCapturePlainTextToHtml(plain),
        createdAt: page.createdAt,
        updatedAt: page.updatedAt || page.createdAt,
      });
    }
  }
  const theme: 'light' | 'dark' =
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark'
      ? 'dark'
      : 'light';
  return {
    notes,
    theme,
    ...(ack ? { ackDraftId: ack.ackDraftId, savedPageId: ack.savedPageId } : {}),
  };
}

function quickCapturePlainTextToHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length === 0 || (lines.length === 1 && !lines[0])) return '<p><br></p>';
  return lines.map((line) => (line ? `<p>${escapeHtml(line)}</p>` : '<p><br></p>')).join('');
}

function upsertQuickCaptureNote(payload: QuickCaptureSavePayload): void {
  const state = useStore.getState();
  if (!state.ready || state.replacing || state.demoMode) return;
  const resolvedTitle = payload.title.trim() || '快速笔记';
  const html = payload.html?.trim()
    ? sanitizeHtml(payload.html)
    : quickCapturePlainTextToHtml(payload.content ?? '');
  const now = Date.now();
  const mappedId = payload.pageId || quickCaptureDraftPageMap.get(payload.clientDraftId) || null;
  const existingPage = mappedId ? state.pages.find((p) => p.id === mappedId) : undefined;

  if (existingPage) {
    const updatedPage: Page = {
      ...existingPage,
      title: resolvedTitle,
      updatedAt: now,
    };
    const pageBlocks = state.blocks.filter((b) => b.pageId === existingPage.id && b.type === 'text');
    const firstText = pageBlocks.sort((a, b) => a.y - b.y || a.x - b.x)[0];
    let nextBlocks = state.blocks;
    let persistedBlock: Block;
    if (firstText) {
      persistedBlock = {
        ...firstText,
        html,
        updatedAt: now,
      };
      nextBlocks = state.blocks.map((b) => (b.id === firstText.id ? persistedBlock : b));
    } else {
      persistedBlock = {
        id: uid('blk'),
        pageId: existingPage.id,
        type: 'text',
        x: 48,
        y: 36,
        width: 560,
        z: 1,
        html,
        table: null,
        bg: 'none',
        updatedAt: now,
      };
      nextBlocks = [...state.blocks, persistedBlock];
    }
    useStore.setState({
      pages: state.pages.map((p) => (p.id === existingPage.id ? updatedPage : p)),
      blocks: nextBlocks,
    });
    db.persistPut('pages', updatedPage);
    db.persistPut('blocks', persistedBlock);
    quickCaptureDraftPageMap.set(payload.clientDraftId, existingPage.id);
    void tauriInvoke('quick_capture_publish_list', {
      payload: buildQuickCaptureListPayload({ ackDraftId: payload.clientDraftId, savedPageId: existingPage.id }),
    }).catch(() => {});
    return;
  }

  const sectionId = findOrCreateQuickSectionId();
  if (!sectionId) return;
  const latest = useStore.getState();
  const siblings = latest.pages.filter((p) => p.sectionId === sectionId);
  const newPage: Page = {
    id: uid('pg'),
    sectionId,
    title: resolvedTitle,
    order: nextOrder(siblings),
    createdAt: payload.createdAt || now,
    updatedAt: now,
  };
  const newBlock: Block = {
    id: uid('blk'),
    pageId: newPage.id,
    type: 'text',
    x: 48,
    y: 36,
    width: 560,
    z: 1,
    html,
    table: null,
    bg: 'none',
    updatedAt: now,
  };
  useStore.setState({
    pages: [...latest.pages, newPage],
    blocks: [...latest.blocks, newBlock],
  });
  db.persistPut('pages', newPage);
  db.persistPut('blocks', newBlock);
  quickCaptureDraftPageMap.set(payload.clientDraftId, newPage.id);
  void tauriInvoke('quick_capture_publish_list', {
    payload: buildQuickCaptureListPayload({ ackDraftId: payload.clientDraftId, savedPageId: newPage.id }),
  }).catch(() => {});
}

function createQuickNote(): void {
  const state = useStore.getState();
  if (!state.ready || state.replacing) return;
  state.toggleSearch(false);
  state.openQuickNote();
}

async function quitAfterFlush(): Promise<void> {
  const rec = audioRecorder.getSnapshot();
  if (rec.status === 'recording' || rec.status === 'paused') {
    const ok = await confirmDialog({
      title: '正在录制语音笔记',
      message: `当前已录制 ${formatAudioTime(rec.elapsedSec)}，退出前将自动保存录音到原页面。是否保存并退出？`,
      confirmLabel: '保存录音并退出',
      cancelLabel: '继续录音',
    });
    if (!ok) return;
    try {
      await stopAndSaveActiveRecording();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useStore.getState().notify(`保存录音失败，已取消退出：${message}`);
      return;
    }
  }
  try {
    await db.flush();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useStore.getState().notify(`保存失败，已取消退出：${message}`);
    return;
  }
  await tauriInvoke('quit_app').catch(() => {});
}

export function useDesktopIntegration(): void {
  const ready = useStore((s) => s.ready);
  const replacing = useStore((s) => s.replacing);
  const importing = useStore((s) => s.importing);
  const demoMode = useStore((s) => s.demoMode);
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const currentPageId = useStore((s) => s.currentPageId);
  const unlockedIds = useStore((s) => s.unlockedIds);

  useEffect(() => {
    if (!isTauriRuntime() || importing) return;
    void tauriInvoke('update_clipper_catalog', { catalog: buildClipperCatalogSnapshot() }).catch(() => {});
  }, [ready, replacing, importing, demoMode, notebooks, sections, pages, currentNotebookId, currentSectionId, currentPageId, unlockedIds]);

  useEffect(() => {
    if (!isTauriRuntime() || !ready) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    const handleAction = (action: DesktopAction) => {
      if (disposed || !action || typeof action.kind !== 'string') return;
      if (action.kind === 'quick-note') {
        createQuickNote();
      } else if (action.kind === 'open-file') {
        void importPendingFiles().catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          useStore.getState().notify(`打开文件失败：${message}`);
        });
      } else if (action.kind === 'web-clip') {
        void drainPendingWebClips();
      } else if (action.kind === 'lan-sync-toggle') {
        try {
          sessionStorage.setItem('mynote.settings.pendingTab', 'sync');
          sessionStorage.setItem('mynote.settings.pendingSyncChannel', 'lan');
        } catch { /* ignore */ }
        window.dispatchEvent(new CustomEvent('xingyuenote:open-settings-tab', { detail: { tab: 'sync', syncChannel: 'lan' } }));
        useStore.getState().toggleSettings(true);
      } else if (action.kind === 'quit') {
        void quitAfterFlush();
      }
    };

    let unlistenLanUpdated: (() => void) | null = null;
    let unlistenQcSave: (() => void) | null = null;
    let unlistenQcListReq: (() => void) | null = null;
    let unlistenQcOpenMain: (() => void) | null = null;
    let unlistenMcpPending: (() => void) | null = null;
    const syncMcpState = () => {
      const s = useStore.getState();
      void tauriInvoke('update_mcp_frontend_state', {
        ready: s.ready && !s.replacing,
        demoMode: s.demoMode,
      }).catch(() => {});
    };
    syncMcpState();
    const unsubMcpState = useStore.subscribe((s, prev) => {
      if (s.ready !== prev.ready || s.replacing !== prev.replacing || s.demoMode !== prev.demoMode) {
        syncMcpState();
      }
    });
    const start = async () => {
      unlisten = await listenTauriEvent<DesktopAction>(DESKTOP_ACTION_EVENT, handleAction);
      unlistenMcpPending = await listenTauriEvent('mynote-mcp-pending', () => {
        if (disposed) return;
        void drainPendingMcpRequests();
      });
      unlistenLanUpdated = await listenTauriEvent('mynote-lan-sync-updated', () => {
        if (disposed || !readSyncEnabled() || readActiveSyncChannel() !== 'lan') return;
        void runActiveCloudSync({ channel: 'lan', mode: 'incremental', background: true })
          .then((res) => {
            if (res.status === 'success' && (res.syncStatus === 'pulled' || res.syncStatus === 'synced')) {
              useStore.getState().notify('已自动接收来自手机的局域网同步');
            } else if (res.status === 'conflict') {
              useStore.getState().notify('局域网同步检测到冲突，请到设置 → 多端同步处理');
            } else if (res.status === 'error') {
              useStore.getState().notify(res.message);
            }
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            useStore.getState().notify(`局域网自动合并失败：${msg}`);
          });
      });
      unlistenQcSave = await listenTauriEvent<QuickCaptureSavePayload>('quick-capture-save', (payload) => {
        if (disposed || !payload) return;
        upsertQuickCaptureNote(payload);
      });
      unlistenQcListReq = await listenTauriEvent('quick-capture-request-list', () => {
        if (disposed) return;
        void tauriInvoke('quick_capture_publish_list', {
          payload: buildQuickCaptureListPayload(),
        }).catch(() => {});
      });
      unlistenQcOpenMain = await listenTauriEvent<string>('quick-capture-open-in-main', (pageId) => {
        if (disposed || typeof pageId !== 'string' || !pageId) return;
        const st = useStore.getState();
        const targetPage = st.pages.find((p) => p.id === pageId);
        if (!targetPage) return;
        const targetSec = st.sections.find((s) => s.id === targetPage.sectionId);
        st.toggleSettings(false);
        st.toggleTrash(false);
        if (targetSec && targetSec.notebookId !== st.currentNotebookId) {
          st.selectNotebook(targetSec.notebookId);
        }
        if (targetSec) st.selectSection(targetSec.id);
        st.selectPage(targetPage.id);
      });
      if (disposed) {
        unlisten();
        unlistenLanUpdated?.();
        unlistenQcSave?.();
        unlistenQcListReq?.();
        unlistenQcOpenMain?.();
        unlistenMcpPending?.();
        return;
      }
      const queued = await tauriInvoke<DesktopAction[]>('mark_desktop_listener_ready').catch(() => []);
      for (const action of queued) handleAction(action);
      void drainPendingWebClips();
      void drainPendingMcpRequests();
    };
    void start();

    return () => {
      disposed = true;
      unsubMcpState();
      unlisten?.();
      unlistenLanUpdated?.();
      unlistenQcSave?.();
      unlistenQcListReq?.();
      unlistenQcOpenMain?.();
      unlistenMcpPending?.();
    };
  }, [ready]);
}
