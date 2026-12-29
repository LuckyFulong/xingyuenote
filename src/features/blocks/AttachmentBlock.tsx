import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownload24Regular,
  Checkmark24Regular,
  Copy24Regular,
  Delete24Regular,
  Dismiss24Regular,
  Document24Regular,
  DocumentCode24Regular,
  DocumentTable24Regular,
  DocumentText24Regular,
  Eye24Regular,
  FolderZip24Regular,
  MoreHorizontal24Regular,
  Open24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { MobileBottomSheet } from '../../mobile/MobileBottomSheet';
import { formatFileSize } from '../../assets';
import {
  classifyAttachmentFileKind,
  downloadAttachment,
  isPreviewableAttachment,
  loadAttachmentPreview,
  normalizeAttachmentVariant,
  openAttachmentNative,
  type AttachmentPreviewPayload,
} from '../../inlineAttachment';
import { isNativeShell } from '../../platform';
import { useStore } from '../../store';
import type { AttachmentVariant, Block } from '../../types';
import { isAudioAttachment } from '../audio/audioRecorder';
import { AudioAttachmentCard } from './AudioAttachmentCard';
import { isPdfAttachment } from './pdfPrintout';
import { PdfPrintoutDialog, type PdfPrintoutTarget } from './PdfPrintoutDialog';

function pickFileIcon(name: string, mime: string) {
  const kind = classifyAttachmentFileKind(name, mime);
  if (kind === 'xls') return DocumentTable24Regular;
  if (kind === 'zip') return FolderZip24Regular;
  if (kind === 'code') return DocumentCode24Regular;
  if (kind === 'pdf' || kind === 'doc') return DocumentText24Regular;
  return Document24Regular;
}

const VARIANT_CHOICES: { value: AttachmentVariant; label: string }[] = [
  { value: 'card', label: '卡片' },
  { value: 'chip', label: '胶囊' },
];

export function AttachmentBlock({ block, mobile = false, readOnly = false }: { block: Block; mobile?: boolean; readOnly?: boolean }) {
  const att = block.attachment;
  const updateBlock = useStore((s) => s.updateBlock);
  const storeReadMode = useStore((s) => s.readMode);
  const isReadOnly = storeReadMode || readOnly;
  const [preview, setPreview] = useState<AttachmentPreviewPayload | null>(null);
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null);
  const [printoutTarget, setPrintoutTarget] = useState<PdfPrintoutTarget | null>(null);

  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreview(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (preview.mode === 'pdf' && preview.url?.startsWith('blob:')) {
        URL.revokeObjectURL(preview.url);
      }
    };
  }, [preview]);

  if (!att) return null;
  const Icon = pickFileIcon(att.name, att.mime);
  const fileKind = classifyAttachmentFileKind(att.name, att.mime);
  const ext = (att.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 6);
  const canPreview = isPreviewableAttachment(att.name, att.mime);
  const nativeShell = isNativeShell();
  const variant = normalizeAttachmentVariant(att.variant, 'card');

  const handleOpenNative = async () => {
    await openAttachmentNative(att);
  };

  const handleDownload = async () => {
    await downloadAttachment(att);
  };

  const handlePreview = async () => {
    if (!canPreview) return;
    if (canPreview === 'pdf' && nativeShell) {
      await handleOpenNative();
      return;
    }
    const payload = await loadAttachmentPreview(att);
    if (payload) setPreview(payload);
  };

  const handlePrimaryAction = () => {
    if (canPreview) void handlePreview();
    else if (nativeShell) void handleOpenNative();
    else void handleDownload();
  };

  const handleCopyForInline = () => {
    const state = useStore.getState();
    state.selectBlock(block.id, false);
    state.copySelection();
    state.notify('已复制附件：点击文本框或表格单元格后按 Ctrl+V 即可嵌入');
    setMoreMenu(null);
  };

  const setVariant = (nextVariant: AttachmentVariant) => {
    const patchWidth = nextVariant === 'chip'
      ? Math.min(block.width, 210)
      : nextVariant === 'card' && block.width < 220
        ? 260
        : undefined;
    updateBlock(block.id, {
      ...(patchWidth !== undefined ? { width: patchWidth } : {}),
      attachment: {
        ...att,
        variant: nextVariant,
        sizePreset: 'sm',
      },
    });
    setMoreMenu(null);
  };

  if (isAudioAttachment(att.name, att.mime)) {
    return (
      <div className="attachment-card-wrap is-audio" contentEditable={false}>
        <AudioAttachmentCard
          block={block}
          readOnly={isReadOnly}
          onDownload={() => { void handleDownload(); }}
          onOpenNative={() => { void handleOpenNative(); }}
          showOpenNative={nativeShell}
        />
      </div>
    );
  }

  const iconPx = variant === 'chip' ? 14 : 17;

  return (
    <div
      className="attachment-card-wrap"
      data-att-variant={variant}
      data-att-size="sm"
      data-ft={fileKind}
      contentEditable={false}
    >
      <div
        className="attachment-card"
        role="button"
        tabIndex={0}
        title={mobile ? att.name : `${att.name}（单击选中，双击打开；Ctrl+C 复制后可粘贴进文本框或表格）`}
        onClick={isReadOnly ? handlePrimaryAction : undefined}
        onDoubleClick={isReadOnly ? undefined : handlePrimaryAction}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMoreMenu({ x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handlePrimaryAction();
          }
        }}
        style={{ cursor: 'pointer' }}
      >
        <div className="attachment-icon">
          <FluentIcon icon={Icon} size={iconPx} />
        </div>
        <div className="attachment-meta">
          <div className="attachment-name" title={att.name}>{att.name}</div>
          <div className="attachment-sub">
            <span className="attachment-ext">{ext}</span>
            <span>{formatFileSize(att.size)}</span>
          </div>
        </div>
        <div
          className="attachment-actions"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="icon-btn xs"
            title="更多操作与样式"
            aria-label="更多操作与样式"
            aria-haspopup="menu"
            aria-expanded={Boolean(moreMenu)}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMoreMenu((cur) => (cur ? null : { x: rect.right, y: rect.bottom + 4 }));
            }}
          >
            <FluentIcon icon={MoreHorizontal24Regular} size={15} />
          </button>
        </div>
      </div>

      {mobile ? (
        <MobileBottomSheet open={Boolean(moreMenu)} onClose={() => setMoreMenu(null)} ariaLabel="附件操作">
          {canPreview && !(canPreview === 'pdf' && nativeShell) && (
            <button
              type="button"
              className="mobile-sheet-item"
              onClick={() => {
                setMoreMenu(null);
                void handlePreview();
              }}
            >
              <FluentIcon icon={Eye24Regular} size={18} /> 预览附件
            </button>
          )}
          {nativeShell && (
            <button
              type="button"
              className="mobile-sheet-item"
              onClick={() => {
                setMoreMenu(null);
                void handleOpenNative();
              }}
            >
              <FluentIcon icon={Open24Regular} size={18} /> 用系统应用打开
            </button>
          )}
          <button
            type="button"
            className="mobile-sheet-item"
            onClick={() => {
              setMoreMenu(null);
              void handleDownload();
            }}
          >
            <FluentIcon icon={ArrowDownload24Regular} size={18} /> 保存到本地
          </button>
          {!isReadOnly && nativeShell && isPdfAttachment(att.name, att.mime) && (
            <button
              type="button"
              className="mobile-sheet-item"
              onClick={() => {
                setMoreMenu(null);
                setPrintoutTarget({
                  assetId: att.assetId,
                  fileName: att.name,
                  pageId: block.pageId,
                  anchorX: block.x,
                  anchorY: block.y + (block.height ?? 72) + 18,
                });
              }}
            >
              <FluentIcon icon={DocumentText24Regular} size={18} /> 展开 PDF 到页面
            </button>
          )}
          {!isReadOnly && (
            <button
              type="button"
              className="mobile-sheet-item is-danger"
              onClick={() => {
                setMoreMenu(null);
                useStore.getState().deleteBlock(block.id);
              }}
            >
              <FluentIcon icon={Delete24Regular} size={18} /> 删除附件
            </button>
          )}
        </MobileBottomSheet>
      ) : moreMenu && (
        <ContextMenu
          x={moreMenu.x}
          y={moreMenu.y}
          onClose={() => setMoreMenu(null)}
          label="附件操作"
        >
          {canPreview && !(canPreview === 'pdf' && nativeShell) && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                setMoreMenu(null);
                void handlePreview();
              }}
            >
              <FluentIcon icon={Eye24Regular} size={15} />
              <span>预览</span>
            </button>
          )}
          {nativeShell && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                setMoreMenu(null);
                void handleOpenNative();
              }}
            >
              <FluentIcon icon={Open24Regular} size={15} />
              <span>用系统应用打开</span>
            </button>
          )}
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setMoreMenu(null);
              void handleDownload();
            }}
          >
            <FluentIcon icon={ArrowDownload24Regular} size={15} />
            <span>下载到本地</span>
          </button>

          {!isReadOnly && (
            <>
              {nativeShell && isPdfAttachment(att.name, att.mime) && (
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenu(null);
                    setPrintoutTarget({
                      assetId: att.assetId,
                      fileName: att.name,
                      pageId: block.pageId,
                      anchorX: block.x,
                      anchorY: block.y + (block.height ?? 72) + 18,
                    });
                  }}
                >
                  <FluentIcon icon={DocumentText24Regular} size={15} />
                  <span>展开到页面（打印输出）</span>
                </button>
              )}
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={handleCopyForInline}
              >
                <FluentIcon icon={Copy24Regular} size={15} />
                <span>复制（可粘贴进文本/表格）</span>
              </button>
              <div className="menu-sep" />
              {VARIANT_CHOICES.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="menu-item"
                  role="menuitemradio"
                  aria-checked={variant === opt.value}
                  onClick={() => setVariant(opt.value)}
                >
                  <FluentIcon icon={Checkmark24Regular} size={14} style={{ opacity: variant === opt.value ? 1 : 0 }} />
                  <span>样式：{opt.label}</span>
                </button>
              ))}
              <div className="menu-sep" />
              <button
                type="button"
                className="menu-item danger"
                role="menuitem"
                onClick={() => {
                  setMoreMenu(null);
                  useStore.getState().deleteBlock(block.id);
                }}
              >
                <FluentIcon icon={Delete24Regular} size={15} />
                <span>删除附件</span>
              </button>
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
            aria-label={`预览：${att.name}`}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-head">
              <h2>{att.name}</h2>
              <div style={{ display: 'inline-flex', gap: 6 }}>
                {nativeShell && (
                  <button type="button" className="btn compact" onClick={() => void handleOpenNative()}>
                    <FluentIcon icon={Open24Regular} size={14} /> 用系统应用打开
                  </button>
                )}
                <button type="button" className="btn compact" onClick={() => void handleDownload()}>
                  <FluentIcon icon={ArrowDownload24Regular} size={14} /> 下载
                </button>
                <button type="button" className="icon-btn" aria-label="关闭预览" onClick={() => setPreview(null)}>
                  <FluentIcon icon={Dismiss24Regular} size={16} />
                </button>
              </div>
            </div>
            <div className="attachment-preview-body">
              {preview.mode === 'pdf' && preview.url ? (
                <iframe
                  className="attachment-pdf-frame"
                  src={preview.url}
                  title={att.name}
                />
              ) : (
                <pre className="attachment-text-pre">{preview.text ?? ''}</pre>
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
    </div>
  );
}
