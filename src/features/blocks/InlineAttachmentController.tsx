import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownload24Regular,
  Checkmark24Regular,
  Copy24Regular,
  Cut24Regular,
  Delete24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Eye24Regular,
  Open24Regular,
  Pause24Filled,
  Play24Filled,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import * as db from '../../db';
import {
  buildInlineAttachmentHtml,
  canPreviewAttachmentInline,
  downloadAttachment,
  isPreviewableAttachment,
  loadAttachmentPreview,
  normalizeInlineAttachmentElement,
  openAttachmentNative,
  readInlineAttachmentPayload,
  type AttachmentPreviewPayload,
  type InlineAttachmentPayload,
} from '../../inlineAttachment';
import { isAudioAttachment } from '../audio/audioRecorder';
import {
  isInlineAudioPlaying,
  stopInlineAudioPlayback,
  subscribeInlineAudioState,
  toggleInlineAudioPlayback,
} from '../audio/inlineAudioPlayer';
import { isPdfAttachment } from './pdfPrintout';
import { PdfPrintoutDialog, type PdfPrintoutTarget } from './PdfPrintoutDialog';
import { isNativeShell } from '../../platform';
import { useStore } from '../../store';
import { encodeClipboardBlocks } from '../../store/helpers';
import type { AttachmentSize, AttachmentVariant, Block } from '../../types';
import { uid } from '../../utils';

const VARIANT_OPTIONS: { value: AttachmentVariant; label: string }[] = [
  { value: 'chip', label: '胶囊' },
  { value: 'card', label: '卡片' },
];

type AudioHostContext =
  | { mode: 'solo'; blockId: string }
  | { mode: 'mixed'; reason: string; blockId: string | null };

function notifyHostEditableChanged(el: HTMLElement | null) {
  const host = el?.closest<HTMLElement>('.cell-editable, .block-editable');
  if (host) {
    host.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

/**
 * Determine whether an inline audio capsule is the sole meaningful content of a TextBlock
 * (so it can convert in-place to a full standalone AudioAttachmentCard) or mixed inside
 * text / table cells.
 */
function detectAudioHostContext(el: HTMLElement): AudioHostContext {
  const blockEl = el.closest<HTMLElement>('[data-block-id]');
  const blockId = blockEl?.getAttribute('data-block-id') ?? null;

  if (el.closest('.cell-editable') || el.closest('table, td, th')) {
    return { mode: 'mixed', reason: '表格单元格', blockId };
  }

  const editable = el.closest<HTMLElement>('.block-editable');
  if (!editable || !blockId) {
    return { mode: 'mixed', reason: '正文内容', blockId };
  }

  // Must be a text block in store (not a table block)
  const blk = useStore.getState().blocks.find((b) => b.id === blockId);
  if (!blk || blk.type !== 'text') {
    return { mode: 'mixed', reason: '正文内容', blockId };
  }

  // Check if any other attachments, images, tables, equations, or todo markers exist in this TextBlock
  const otherEmbedded = editable.querySelectorAll('img, table, .inline-equation, .todo, .semantic-tag');
  if (otherEmbedded.length > 0) {
    return { mode: 'mixed', reason: '正文混排', blockId };
  }
  const allAtts = editable.querySelectorAll('.inline-attachment');
  if (allAtts.length !== 1 || allAtts[0] !== el) {
    return { mode: 'mixed', reason: '正文混排', blockId };
  }

  // Check if any non-whitespace text exists outside this audio capsule
  const walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (el.contains(node)) continue;
    const text = (node.textContent ?? '').replace(/[\u00a0\u200b\s]/g, '');
    if (text.length > 0) {
      return { mode: 'mixed', reason: '正文混排', blockId };
    }
  }

  return { mode: 'solo', blockId };
}

function buildStandaloneBlockFromPayload(
  att: InlineAttachmentPayload,
  pageId: string,
  pos?: { x: number; y: number; z?: number },
): Block {
  const isAudio = isAudioAttachment(att.name, att.mime);
  const width = isAudio
    ? 380
    : att.variant === 'chip'
      ? 210
      : 260;
  return {
    id: uid('blk'),
    pageId,
    type: 'attachment',
    x: pos?.x ?? 40,
    y: pos?.y ?? 40,
    width,
    html: '',
    table: null,
    image: null,
    attachment: {
      assetId: att.assetId,
      name: att.name,
      size: att.size,
      mime: att.mime,
      variant: isAudio ? 'card' : (att.variant ?? 'chip'),
      sizePreset: 'sm',
      ...(isAudio && att.audio ? { audio: att.audio } : {}),
    },
    z: pos?.z ?? 1,
    bg: null,
    updatedAt: Date.now(),
  };
}

export function InlineAttachmentController() {
  const readMode = useStore((s) => s.readMode);
  const demoMode = useStore((s) => s.demoMode);
  const modalBlocking = useStore((s) => Boolean(s.settingsOpen || s.trashOpen || s.lockPromptTarget || s.lightbox || s.galleryOpen));
  const isReadOnly = readMode || demoMode;

  const [selectedEl, setSelectedEl] = useState<HTMLElement | null>(null);
  const [payload, setPayload] = useState<InlineAttachmentPayload | null>(null);
  const [barPos, setBarPos] = useState<{ left: number; top: number } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<{ name: string; assetId: string; mime: string; data: AttachmentPreviewPayload } | null>(null);
  const [printoutTarget, setPrintoutTarget] = useState<PdfPrintoutTarget | null>(null);
  const [, setAudioTick] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return subscribeInlineAudioState(() => setAudioTick((n) => n + 1));
  }, []);

  useEffect(() => {
    return () => {
      stopInlineAudioPlayback();
    };
  }, []);

  const updateBarPosition = useCallback((target: HTMLElement | null) => {
    if (!target || !target.isConnected) {
      setSelectedEl(null);
      setPayload(null);
      setBarPos(null);
      return;
    }
    const rect = target.getBoundingClientRect();
    const barW = barRef.current?.offsetWidth || 340;
    const barH = barRef.current?.offsetHeight || 36;
    const left = Math.max(10, Math.min(window.innerWidth - barW - 10, rect.left + (rect.width - barW) / 2));
    let top = rect.top - barH - 8;
    if (top < 10) top = rect.bottom + 8;
    setBarPos({ left, top });
  }, []);

  const handleDelete = useCallback(() => {
    if (!selectedEl || !selectedEl.isConnected || isReadOnly) return;
    if (isInlineAudioPlaying(selectedEl)) {
      stopInlineAudioPlayback();
    }
    const host = selectedEl.closest<HTMLElement>('.cell-editable, .block-editable');
    useStore.getState().pushSnapshot('delete');
    selectedEl.remove();
    setSelectedEl(null);
    setPayload(null);
    setBarPos(null);
    if (host) host.dispatchEvent(new Event('input', { bubbles: true }));
  }, [isReadOnly, selectedEl]);

  const copySelectedAttachment = useCallback((cut = false) => {
    if (!selectedEl || !payload) return;
    const state = useStore.getState();
    const virtualBlock = buildStandaloneBlockFromPayload(payload, state.currentPageId ?? '');
    useStore.setState({
      clipboard: [virtualBlock],
      clipboardSource: 'blocks',
    });

    const marker = `<!--mynote-blocks:${encodeClipboardBlocks([virtualBlock])}-->`;
    const inlineHtml = buildInlineAttachmentHtml({ ...payload, sizePreset: 'sm' });
    const clipHtml = `${marker}${inlineHtml}`;
    const clipText = payload.name;

    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
        void navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([clipHtml], { type: 'text/html' }),
            'text/plain': new Blob([clipText], { type: 'text/plain' }),
          }),
        ]).catch(() => {
          void navigator.clipboard.writeText(clipText).catch(() => {});
        });
      } else if (typeof navigator.clipboard.writeText === 'function') {
        void navigator.clipboard.writeText(clipText).catch(() => {});
      }
    }

    if (cut && !isReadOnly) {
      handleDelete();
      state.notify(`已剪切附件「${payload.name}」`);
    } else {
      state.notify(`已复制附件「${payload.name}」（可粘贴到画布、文本框或表格）`);
    }
  }, [handleDelete, isReadOnly, payload, selectedEl]);

  const convertSoloAudioToCard = useCallback((blockId: string) => {
    if (!selectedEl || !payload || isReadOnly) return;
    const state = useStore.getState();
    const hostBlock = state.blocks.find((b) => b.id === blockId && b.type === 'text');
    if (!hostBlock) return;

    if (isInlineAudioPlaying(selectedEl)) {
      stopInlineAudioPlayback();
    }
    state.pushSnapshot('edit');
    state.updateBlock(
      hostBlock.id,
      {
        type: 'attachment',
        width: Math.max(360, Math.min(420, hostBlock.width)),
        html: '',
        table: null,
        image: null,
        attachment: {
          assetId: payload.assetId,
          name: payload.name,
          size: payload.size,
          mime: payload.mime,
          variant: 'card',
          sizePreset: 'sm',
          ...(payload.audio ? { audio: payload.audio } : {}),
        },
      },
      { history: false },
    );
    setSelectedEl(null);
    setPayload(null);
    setBarPos(null);
    state.selectBlock(hostBlock.id, false);
    state.notify('已切换为原版录音卡片（备注与标记已保留）');
  }, [isReadOnly, payload, selectedEl]);

  const extractAudioToCanvasCard = useCallback(() => {
    if (!selectedEl || !selectedEl.isConnected || !payload || isReadOnly) return;
    const state = useStore.getState();
    const pageId = state.currentPageId;
    if (!pageId) return;

    if (isInlineAudioPlaying(selectedEl)) {
      stopInlineAudioPlayback();
    }

    const host = selectedEl.closest<HTMLElement>('.cell-editable, .block-editable');
    const hostBlockId = selectedEl.closest<HTMLElement>('[data-block-id]')?.getAttribute('data-block-id') ?? null;
    const hostBlock = hostBlockId ? state.blocks.find((b) => b.id === hostBlockId) : undefined;
    const maxZ = state.blocks.reduce((m, b) => (b.pageId === pageId ? Math.max(m, b.z) : m), 0);

    const newX = hostBlock ? Math.round(hostBlock.x + hostBlock.width + 24) : 48;
    const newY = hostBlock ? Math.round(hostBlock.y) : 48;
    const newBlock = buildStandaloneBlockFromPayload(payload, pageId, { x: newX, y: newY, z: maxZ + 1 });

    // Single undo snapshot covers both removing inline capsule and creating the canvas card
    state.pushSnapshot('edit');
    selectedEl.remove();
    if (host) {
      host.dispatchEvent(new Event('input', { bubbles: true }));
    }

    useStore.setState((s) => ({
      blocks: [...s.blocks, newBlock],
      selection: [newBlock.id],
    }));
    db.persistPut('blocks', newBlock);

    setSelectedEl(null);
    setPayload(null);
    setBarPos(null);
    state.notify('已拆出为画布录音卡片（Ctrl+Z 可撤回）');
  }, [isReadOnly, payload, selectedEl]);

  useEffect(() => {
    if (!selectedEl) return;
    selectedEl.classList.add('is-selected');
    updateBarPosition(selectedEl);
    const raf = requestAnimationFrame(() => updateBarPosition(selectedEl));
    const onScrollOrResize = () => updateBarPosition(selectedEl);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      cancelAnimationFrame(raf);
      selectedEl.classList.remove('is-selected');
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [selectedEl, updateBarPosition]);

  useEffect(() => {
    const triggerPrimary = async (att: InlineAttachmentPayload, el: HTMLElement) => {
      if (isAudioAttachment(att.name, att.mime)) {
        await toggleInlineAudioPlayback(el, att);
        return;
      }
      const mode = isPreviewableAttachment(att.name, att.mime);
      const native = isNativeShell();
      if (mode) {
        if (mode === 'pdf' && native) {
          await openAttachmentNative(att);
          return;
        }
        const data = await loadAttachmentPreview(att);
        if (data) setPreview({ name: att.name, assetId: att.assetId, mime: att.mime, data });
        return;
      }
      if (native) {
        await openAttachmentNative(att);
      } else {
        await downloadAttachment(att);
      }
    };

    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('.inline-att-toolbar, .context-menu')) return;

      const attEl = target.closest<HTMLElement>('.inline-attachment[data-asset-id]');
      if (attEl) {
        if (!attEl.closest('.block-editable, .cell-editable, .mobile-editor-body')) return;
        event.preventDefault();
        event.stopPropagation();
        const nextPayload = readInlineAttachmentPayload(attEl);
        if (!nextPayload) return;

        // Direct click on the circular play button inside an audio capsule toggles playback immediately
        if (target.closest('.att-audio-play') && isAudioAttachment(nextPayload.name, nextPayload.mime)) {
          void toggleInlineAudioPlayback(attEl, nextPayload);
          return;
        }

        // In desktop readMode or mobile read-only mode, single-tap directly opens/previews/plays
        if (isReadOnly || Boolean(attEl.closest('.mobile-editor-stage[data-read-only="true"]'))) {
          setSelectedEl(null);
          setPayload(null);
          setBarPos(null);
          void triggerPrimary(nextPayload, attEl);
          return;
        }

        setSelectedEl(attEl);
        setPayload(nextPayload);
        return;
      }

      setSelectedEl(null);
      setPayload(null);
      setBarPos(null);
      setCtxMenu(null);
    };

    const onContextMenu = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const attEl = target?.closest<HTMLElement>('.inline-attachment[data-asset-id]');
      if (!attEl || !attEl.closest('.block-editable, .cell-editable')) return;
      event.preventDefault();
      event.stopPropagation();
      const nextPayload = readInlineAttachmentPayload(attEl);
      if (!nextPayload) return;
      setSelectedEl(attEl);
      setPayload(nextPayload);
      const r = attEl.getBoundingClientRect();
      setCtxMenu({ x: event.clientX, y: Math.max(event.clientY, Math.round(r.top + 4)) });
    };

    const onDoubleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const attEl = target?.closest<HTMLElement>('.inline-attachment[data-asset-id]');
      if (!attEl || !attEl.closest('.block-editable, .cell-editable, .mobile-editor-body')) return;
      event.preventDefault();
      event.stopPropagation();
      const nextPayload = readInlineAttachmentPayload(attEl);
      if (nextPayload) void triggerPrimary(nextPayload, attEl);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (preview) {
          setPreview(null);
        } else if (selectedEl) {
          setSelectedEl(null);
          setPayload(null);
          setBarPos(null);
        }
        return;
      }

      if (!selectedEl || !payload || preview) return;
      const sel = window.getSelection();
      const hasExpandedTextSel = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
      if (hasExpandedTextSel) return;

      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'c') {
        event.preventDefault();
        event.stopImmediatePropagation();
        copySelectedAttachment(false);
      } else if (mod && key === 'x' && !isReadOnly) {
        event.preventDefault();
        event.stopImmediatePropagation();
        copySelectedAttachment(true);
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && !isReadOnly) {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleDelete();
      }
    };

    const onCopy = (event: ClipboardEvent) => {
      if (!selectedEl || !payload || preview) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
      const state = useStore.getState();
      const virtualBlock = buildStandaloneBlockFromPayload(payload, state.currentPageId ?? '');
      useStore.setState({
        clipboard: [virtualBlock],
        clipboardSource: 'blocks',
      });
      const marker = `<!--mynote-blocks:${encodeClipboardBlocks([virtualBlock])}-->`;
      const inlineHtml = buildInlineAttachmentHtml({ ...payload, sizePreset: 'sm' });
      event.clipboardData?.setData('text/html', `${marker}${inlineHtml}`);
      event.clipboardData?.setData('text/plain', payload.name);
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    document.addEventListener('click', onClick, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('dblclick', onDoubleClick, true);
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('copy', onCopy, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
      document.removeEventListener('dblclick', onDoubleClick, true);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('copy', onCopy, true);
    };
  }, [copySelectedAttachment, handleDelete, isReadOnly, payload, preview, selectedEl]);

  useEffect(() => {
    return () => {
      if (preview?.data.mode === 'pdf' && preview.data.url?.startsWith('blob:')) {
        URL.revokeObjectURL(preview.data.url);
      }
    };
  }, [preview]);

  const applyStyle = (patch: { variant?: AttachmentVariant; sizePreset?: AttachmentSize }) => {
    if (!selectedEl || !selectedEl.isConnected || isReadOnly) return;
    useStore.getState().pushSnapshot('edit');
    if (patch.variant) selectedEl.setAttribute('data-att-variant', patch.variant);
    if (patch.sizePreset) selectedEl.setAttribute('data-att-size', patch.sizePreset);
    normalizeInlineAttachmentElement(selectedEl);
    selectedEl.classList.add('is-selected');
    const updated = readInlineAttachmentPayload(selectedEl);
    setPayload(updated);
    notifyHostEditableChanged(selectedEl);
    requestAnimationFrame(() => updateBarPosition(selectedEl));
  };

  const handleOpenOrPreview = async () => {
    if (!payload) return;
    if (canPreviewAttachmentInline(payload.name, payload.mime)) {
      const data = await loadAttachmentPreview(payload);
      if (data) setPreview({ name: payload.name, assetId: payload.assetId, mime: payload.mime, data });
      return;
    }
    if (isNativeShell()) {
      await openAttachmentNative(payload);
    } else {
      await downloadAttachment(payload);
    }
  };

  const nativeShell = isNativeShell();
  const isAudio = payload ? isAudioAttachment(payload.name, payload.mime) : false;
  const isPdf = payload && !isAudio ? isPdfAttachment(payload.name, payload.mime) : false;
  const audioPlaying = isAudio && selectedEl ? isInlineAudioPlaying(selectedEl) : false;
  const audioCtx = isAudio && selectedEl ? detectAudioHostContext(selectedEl) : null;
  const canInlinePrev = payload && !isAudio ? canPreviewAttachmentInline(payload.name, payload.mime) : false;

  const openInlinePdfPrintout = () => {
    if (!payload || !selectedEl || isReadOnly) return;
    const state = useStore.getState();
    const pageId = state.currentPageId;
    if (!pageId) return;
    const blockEl = selectedEl.closest<HTMLElement>('[data-block-id]');
    const hostBlockId = blockEl?.getAttribute('data-block-id') ?? null;
    const hostBlock = hostBlockId ? state.blocks.find((b) => b.id === hostBlockId) : null;
    const pageBlocks = state.blocks.filter((b) => b.pageId === pageId);
    const anchorX = hostBlock ? hostBlock.x : 56;
    const anchorY = hostBlock
      ? hostBlock.y + (hostBlock.height ?? 140) + 20
      : pageBlocks.reduce((m, b) => Math.max(m, b.y + (b.height ?? 160)), 60) + 24;
    setPrintoutTarget({
      assetId: payload.assetId,
      fileName: payload.name,
      pageId,
      anchorX,
      anchorY,
    });
  };

  const handleSwitchAudioToCard = () => {
    if (!audioCtx) return;
    if (audioCtx.mode === 'solo') {
      convertSoloAudioToCard(audioCtx.blockId);
    } else {
      useStore.getState().notify(`该录音位于${audioCtx.reason}中，无法原位展开为卡片；请点击「拆出为画布卡片」`);
    }
  };

  return (
    <>
      {selectedEl && payload && barPos && !modalBlocking && !preview && !printoutTarget && createPortal(
        <div
          ref={barRef}
          className="inline-att-toolbar"
          role="toolbar"
          aria-label={isAudio ? '行内录音操作' : '行内附件操作'}
          style={{ left: barPos.left, top: barPos.top }}
          onPointerDown={(e) => {
            e.stopPropagation();
            window.dispatchEvent(new CustomEvent('mynote:dismiss-context-menus'));
          }}
        >
          {isAudio ? (
            <button
              type="button"
              className="inline-att-tb-btn"
              title={audioPlaying ? '暂停播放' : '直接播放录音'}
              onClick={() => { void toggleInlineAudioPlayback(selectedEl, payload); }}
            >
              <FluentIcon icon={audioPlaying ? Pause24Filled : Play24Filled} size={13} />
              <span>{audioPlaying ? '暂停' : '播放'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="inline-att-tb-btn"
              title={canInlinePrev ? '预览附件' : nativeShell ? '用系统应用打开' : '下载附件'}
              onClick={() => { void handleOpenOrPreview(); }}
            >
              <FluentIcon icon={canInlinePrev ? Eye24Regular : Open24Regular} size={14} />
              <span>{canInlinePrev ? '预览' : nativeShell ? '打开' : '下载'}</span>
            </button>
          )}

          {isPdf && nativeShell && !isReadOnly && (
            <>
              <span className="inline-att-tb-sep" />
              <button
                type="button"
                className="inline-att-tb-btn is-accent"
                title="将 PDF 逐页渲染为图片展开到当前页面"
                onClick={openInlinePdfPrintout}
              >
                <FluentIcon icon={DocumentText24Regular} size={14} />
                <span>展开到页面</span>
              </button>
            </>
          )}

          {isAudio && !isReadOnly && audioCtx && (
            <>
              <span className="inline-att-tb-sep" />
              <button
                type="button"
                className={`inline-att-tb-btn ${audioCtx.mode === 'solo' ? 'is-accent' : 'is-muted'}`}
                title={audioCtx.mode === 'solo' ? '当前块仅含此录音，可直接切换为原版录音卡片' : `当前位于${audioCtx.reason}中，无法原位展开为卡片`}
                onClick={handleSwitchAudioToCard}
              >
                <span>切回卡片</span>
              </button>
              {audioCtx.mode === 'mixed' && (
                <button
                  type="button"
                  className="inline-att-tb-btn is-accent"
                  title="将此录音移出当前段落/表格，在画布旁生成原版录音卡片（Ctrl+Z 可撤回）"
                  onClick={extractAudioToCanvasCard}
                >
                  <span>拆出为画布卡片</span>
                </button>
              )}
            </>
          )}

          <span className="inline-att-tb-sep" />
          <button
            type="button"
            className="inline-att-tb-btn"
            title="复制此附件（可单独粘贴到画布、文本框或表格）"
            onClick={() => copySelectedAttachment(false)}
          >
            <FluentIcon icon={Copy24Regular} size={14} />
            <span>复制</span>
          </button>
          <button
            type="button"
            className="inline-att-tb-btn"
            title="下载到本地"
            onClick={() => { void downloadAttachment(payload); }}
          >
            <FluentIcon icon={ArrowDownload24Regular} size={14} />
            <span>下载</span>
          </button>

          {!isReadOnly && !isAudio && (
            <>
              <span className="inline-att-tb-sep" />
              {VARIANT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`inline-att-tb-btn ${payload.variant === opt.value ? 'is-active' : ''}`}
                  onClick={() => applyStyle({ variant: opt.value, sizePreset: 'sm' })}
                >
                  {opt.label}
                </button>
              ))}
            </>
          )}

          {!isReadOnly && (
            <>
              <span className="inline-att-tb-sep" />
              <button
                type="button"
                className="inline-att-tb-btn is-danger"
                title="删除此附件"
                aria-label="删除此附件"
                onClick={handleDelete}
              >
                <FluentIcon icon={Delete24Regular} size={14} />
              </button>
            </>
          )}
        </div>,
        document.body,
      )}

      {ctxMenu && selectedEl && payload && !modalBlocking && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          label={isAudio ? '行内录音操作' : '行内附件操作'}
          onClose={() => setCtxMenu(null)}
        >
          {isAudio ? (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void toggleInlineAudioPlayback(selectedEl, payload);
                }}
              >
                <FluentIcon icon={audioPlaying ? Pause24Filled : Play24Filled} size={14} />
                <span>{audioPlaying ? '暂停' : '播放'}</span>
              </button>
              {!isReadOnly && audioCtx && (
                audioCtx.mode === 'solo' ? (
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      setCtxMenu(null);
                      handleSwitchAudioToCard();
                    }}
                  >
                    <FluentIcon icon={DocumentText24Regular} size={14} />
                    <span>切回卡片</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      setCtxMenu(null);
                      extractAudioToCanvasCard();
                    }}
                  >
                    <FluentIcon icon={DocumentText24Regular} size={14} />
                    <span>拆出为画布卡片</span>
                  </button>
                )
              )}
              <div className="menu-sep" />
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  copySelectedAttachment(false);
                }}
              >
                <FluentIcon icon={Copy24Regular} size={14} />
                <span>复制附件</span>
              </button>
              {!isReadOnly && (
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setCtxMenu(null);
                    copySelectedAttachment(true);
                  }}
                >
                  <FluentIcon icon={Cut24Regular} size={14} />
                  <span>剪切附件</span>
                </button>
              )}
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void downloadAttachment(payload);
                }}
              >
                <FluentIcon icon={ArrowDownload24Regular} size={14} />
                <span>下载到本地</span>
              </button>
              {!isReadOnly && (
                <>
                  <div className="menu-sep" />
                  <button
                    type="button"
                    className="menu-item danger"
                    onClick={() => {
                      setCtxMenu(null);
                      handleDelete();
                    }}
                  >
                    <FluentIcon icon={Delete24Regular} size={14} />
                    <span>删除此附件</span>
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void handleOpenOrPreview();
                }}
              >
                <FluentIcon icon={canInlinePrev ? Eye24Regular : Open24Regular} size={14} />
                <span>{canInlinePrev ? '预览' : nativeShell ? '用系统应用打开' : '下载'}</span>
              </button>
              {isPdf && nativeShell && !isReadOnly && (
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setCtxMenu(null);
                    openInlinePdfPrintout();
                  }}
                >
                  <FluentIcon icon={DocumentText24Regular} size={14} />
                  <span>展开到页面（打印输出）</span>
                </button>
              )}
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  copySelectedAttachment(false);
                }}
              >
                <FluentIcon icon={Copy24Regular} size={14} />
                <span>复制附件</span>
              </button>
              {!isReadOnly && (
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setCtxMenu(null);
                    copySelectedAttachment(true);
                  }}
                >
                  <FluentIcon icon={Cut24Regular} size={14} />
                  <span>剪切附件</span>
                </button>
              )}
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setCtxMenu(null);
                  void downloadAttachment(payload);
                }}
              >
                <FluentIcon icon={ArrowDownload24Regular} size={14} />
                <span>下载到本地</span>
              </button>
              {!isReadOnly && (
                <>
                  <div className="menu-sep" />
                  {VARIANT_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className="menu-item"
                      role="menuitemradio"
                      aria-checked={payload.variant === opt.value}
                      onClick={() => {
                        setCtxMenu(null);
                        applyStyle({ variant: opt.value, sizePreset: 'sm' });
                      }}
                    >
                      <FluentIcon icon={Checkmark24Regular} size={14} style={{ opacity: payload.variant === opt.value ? 1 : 0 }} />
                      <span>样式：{opt.label}</span>
                    </button>
                  ))}
                  <div className="menu-sep" />
                  <button
                    type="button"
                    className="menu-item danger"
                    onClick={() => {
                      setCtxMenu(null);
                      handleDelete();
                    }}
                  >
                    <FluentIcon icon={Delete24Regular} size={14} />
                    <span>删除此附件</span>
                  </button>
                </>
              )}
            </>
          )}
        </ContextMenu>
      )}

      {preview && createPortal(
        <div className="overlay" onMouseDown={() => setPreview(null)}>
          <div
            className="attachment-preview-dialog fluent-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`预览：${preview.name}`}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-head">
              <h2>{preview.name}</h2>
              <div style={{ display: 'inline-flex', gap: 6 }}>
                {nativeShell && (
                  <button type="button" className="btn compact" onClick={() => void openAttachmentNative(preview)}>
                    <FluentIcon icon={Open24Regular} size={14} /> 用系统应用打开
                  </button>
                )}
                <button type="button" className="btn compact" onClick={() => void downloadAttachment(preview)}>
                  <FluentIcon icon={ArrowDownload24Regular} size={14} /> 下载
                </button>
                <button type="button" className="icon-btn" aria-label="关闭预览" onClick={() => setPreview(null)}>
                  <FluentIcon icon={Dismiss24Regular} size={16} />
                </button>
              </div>
            </div>
            <div className="attachment-preview-body">
              {preview.data.mode === 'pdf' && preview.data.url ? (
                <iframe
                  className="attachment-pdf-frame"
                  src={preview.data.url}
                  title={preview.name}
                />
              ) : (
                <pre className="attachment-text-pre">{preview.data.text ?? ''}</pre>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {printoutTarget && (
        <PdfPrintoutDialog
          target={printoutTarget}
          onClose={() => setPrintoutTarget(null)}
        />
      )}
    </>
  );
}
