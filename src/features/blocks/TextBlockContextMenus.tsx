import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRotateClockwise24Regular,
  ClipboardPaste24Regular,
  Clock24Regular,
  Copy24Regular,
  Cut24Regular,
  Delete24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Edit24Regular,
  Link24Regular,
  LinkDismiss24Regular,
  Open24Regular,
  Save24Regular,
  ScanText24Regular,
  SelectAllOn24Regular,
  Table24Regular,
  TextAlignCenter24Regular,
  TextAlignLeft24Regular,
  TextAlignRight24Regular,
  TextClearFormatting24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { useStore } from '../../store';
import { exec, insertPastedClipboard, insertPlainTextAtCaret } from '../../editor';
import { markdownToHtml } from '../../markdownImport';
import { insertTimestampAtCaret } from '../../inputRules';
import { externalHref } from '../../links';
import { isLocalFileUrl, isTauriRuntime, openExternalUrl } from '../../platform';
import { acquireAssetPreviewUrl, copyImageAssetToClipboard, createAsset, releaseAssetPreviewUrl, resolveAssetBlob } from '../../assets';
import { deleteAsset, getAsset } from '../../db';
import { clearSelectionFormatting } from '../../tableCellFormatting';
import { ocrEngineDisplayName, parseOcrBoxes, recognizeImageBlob, rotateOcrBoxes90Cw, serializeOcrBoxes } from '../ocr/imageOcr';
import { readSystemClipboardPayload } from './textBlockClipboard';
import { saveImageAs } from './saveImageAs';
import type { InlineImageSelection } from './textBlockDomHelpers';
import type { Block } from '../../types';

export interface TextBlockContextMenusProps {
  blockId: string;
  mobile: boolean;
  demoMode: boolean;
  editorRef: React.RefObject<HTMLDivElement>;
  lastWritten: React.MutableRefObject<string | null>;
  contextRange: React.MutableRefObject<Range | null>;
  serialize: (host: HTMLElement) => string;
  updateBlock: (id: string, patch: Partial<Block>) => void;
  imageSel: InlineImageSelection | null;
  setImageSel: (sel: InlineImageSelection | null) => void;
  startImageResize: (corner: 'nw' | 'ne' | 'sw' | 'se', event: React.PointerEvent) => void;
  selectionMenu: { x: number; y: number; inTableCell?: boolean; inCodeBlock?: boolean } | null;
  setSelectionMenu: (menu: { x: number; y: number; inTableCell?: boolean; inCodeBlock?: boolean } | null) => void;
  caretMenu: { x: number; y: number; inTableCell?: boolean; multiCellCount?: number; canSplitCell?: boolean; inCodeBlock?: boolean } | null;
  setCaretMenu: (menu: { x: number; y: number; inTableCell?: boolean; multiCellCount?: number; canSplitCell?: boolean; inCodeBlock?: boolean } | null) => void;
  inlineImageMenu: { x: number; y: number; img: HTMLImageElement } | null;
  setInlineImageMenu: (menu: { x: number; y: number; img: HTMLImageElement } | null) => void;
  linkMenu: { x: number; y: number; anchor: HTMLAnchorElement; href: string; text: string; isInternal: boolean } | null;
  setLinkMenu: (menu: { x: number; y: number; anchor: HTMLAnchorElement; href: string; text: string; isInternal: boolean } | null) => void;
  setEditLinkDialog: (dlg: { anchor: HTMLAnchorElement; x: number; y: number; url: string; text: string; error: string } | null) => void;
  copyParagraphLink: (overrideRange?: Range) => Promise<void> | void;
  openInternalAnchor: (anchor: HTMLAnchorElement) => void;
  unwrapAnchor: (anchor: HTMLAnchorElement) => void;
  sendTableAction?: (action: string) => void;
  openTableToolbarAtSelection?: () => void;
}

export function TextBlockContextMenus({
  blockId,
  mobile,
  demoMode,
  editorRef,
  lastWritten,
  contextRange,
  serialize,
  updateBlock,
  imageSel,
  setImageSel,
  startImageResize,
  selectionMenu,
  setSelectionMenu,
  caretMenu,
  setCaretMenu,
  inlineImageMenu,
  setInlineImageMenu,
  linkMenu,
  setLinkMenu,
  setEditLinkDialog,
  copyParagraphLink,
  openInternalAnchor,
  unwrapAnchor,
  sendTableAction,
  openTableToolbarAtSelection,
}: TextBlockContextMenusProps) {
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrModal, setOcrModal] = useState<{ img: HTMLImageElement; text: string } | null>(null);
  const [captionModal, setCaptionModal] = useState<{ img: HTMLImageElement; text: string } | null>(null);
  const captionInputRef = useRef<HTMLInputElement>(null);
  const captionCommittedRef = useRef(false);

  useEffect(() => {
    if (!captionModal) return;
    captionCommittedRef.current = false;
    const id = window.requestAnimationFrame(() => {
      const el = captionInputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [captionModal?.img]);

  const saveInlineImageOcr = (img: HTMLImageElement, nextText: string, boxesJson?: string) => {
    const host = editorRef.current;
    if (!host || !img.isConnected) return;
    const cleaned = nextText.trim();
    if (cleaned) {
      img.setAttribute('data-ocr-text', cleaned);
    } else {
      img.removeAttribute('data-ocr-text');
      img.removeAttribute('data-ocr-boxes');
    }
    if (boxesJson !== undefined) {
      if (boxesJson) img.setAttribute('data-ocr-boxes', boxesJson);
      else img.removeAttribute('data-ocr-boxes');
    }
    lastWritten.current = serialize(host);
    updateBlock(blockId, { html: lastWritten.current });
  };

  const saveInlineImageCaption = (img: HTMLImageElement, nextCaption: string) => {
    const host = editorRef.current;
    if (!host || !img.isConnected) return;
    const cleaned = nextCaption.trim();
    if (cleaned) {
      img.setAttribute('data-caption', cleaned);
      img.setAttribute('alt', cleaned);
      img.setAttribute('title', cleaned);
    } else {
      img.removeAttribute('data-caption');
      img.removeAttribute('title');
    }
    lastWritten.current = serialize(host);
    updateBlock(blockId, { html: lastWritten.current });
  };

  const runInlineImageOcr = async (
    img: HTMLImageElement,
    options?: { copyAfter?: boolean; openModal?: boolean },
  ) => {
    const host = editorRef.current;
    const assetId = img.getAttribute('data-asset-id');
    if (!host || !img.isConnected || !assetId) return;
    const copyAfter = options?.copyAfter ?? false;
    const openModal = options?.openModal ?? true;
    setOcrBusy(true);
    try {
      const asset = await getAsset(assetId);
      const blob = await resolveAssetBlob(asset);
      if (!blob) {
        useStore.getState().notify('无法读取图片数据，请确认图片已同步到本地');
        return;
      }
      const res = await recognizeImageBlob(blob, { allowAiFallback: true });
      if (!res.text) {
        useStore.getState().notify('未在图片中检测到可识别文字');
        return;
      }
      saveInlineImageOcr(img, res.text, serializeOcrBoxes(res.boxes));
      if (openModal) {
        setOcrModal({ img, text: res.text });
      } else {
        setOcrModal((prev) => (prev && prev.img === img ? { img, text: res.text } : prev));
      }
      if (copyAfter) {
        await navigator.clipboard?.writeText(res.text).catch(() => {});
      }
      const engineLabel = ocrEngineDisplayName(res.engine);
      useStore.getState().notify(
        copyAfter
          ? `${engineLabel} 已识别 ${res.text.length} 字并复制到剪贴板（已写入全文搜索）`
          : `${engineLabel} 已识别 ${res.text.length} 字并写入全文搜索`,
      );
    } catch (err) {
      useStore.getState().notify(err instanceof Error ? err.message : '图片文字识别失败');
    } finally {
      setOcrBusy(false);
    }
  };

  return (
    <>
      {imageSel && (
        <div
          className="inline-image-frame"
          style={{
            left: imageSel.x,
            top: imageSel.y,
            width: imageSel.w,
            height: imageSel.h,
          }}
        >
          {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
            <div
              key={corner}
              className={`inline-image-handle is-${corner}`}
              title="拖动调整图片大小"
              onPointerDown={(event) => startImageResize(corner, event)}
            />
          ))}
          <span className="inline-image-size">{Math.round(imageSel.w)} px</span>
          {!mobile && !demoMode && (
            <button
              type="button"
              className={`inline-image-caption-btn ${imageSel.el.getAttribute('data-caption')?.trim() ? 'has-ocr' : ''}`}
              title={imageSel.el.getAttribute('data-caption')?.trim() ? `编辑图片备注：${imageSel.el.getAttribute('data-caption')?.trim()}` : '添加图片备注（支持全文与画廊搜索）'}
              aria-label="编辑图片备注"
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setCaptionModal({
                  img: imageSel.el,
                  text: imageSel.el.getAttribute('data-caption') ?? '',
                });
              }}
            >
              <FluentIcon icon={Edit24Regular} size={13} />
            </button>
          )}
          {!mobile && (
            <button
              type="button"
              className={`inline-image-ocr-btn ${imageSel.el.getAttribute('data-ocr-text') ? 'has-ocr' : ''}`}
              disabled={ocrBusy}
              title={ocrBusy ? '正在识别图片文字…' : imageSel.el.getAttribute('data-ocr-text') ? '查看或校对已识别文字（已写入全文搜索）' : '识别图片文字 (OCR) 并写入全文搜索'}
              aria-label="识别图片文字"
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const existing = imageSel.el.getAttribute('data-ocr-text')?.trim();
                if (existing) {
                  setOcrModal({ img: imageSel.el, text: existing });
                  return;
                }
                void runInlineImageOcr(imageSel.el, { openModal: true });
              }}
            >
              <FluentIcon icon={ScanText24Regular} size={13} />
            </button>
          )}
          {!mobile && (
            <button
              type="button"
              className="inline-image-rotate-btn"
              title="向右旋转 90°"
              aria-label="向右旋转 90°"
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const img = imageSel.el;
                const host = editorRef.current;
                if (!img || !img.isConnected || !host) return;
                void (async () => {
                  try {
                    const prevAssetId = img.getAttribute('data-asset-id');
                    let sourceBitmap: ImageBitmap | null = null;
                    let nw = img.naturalWidth;
                    let nh = img.naturalHeight;
                    if (prevAssetId && typeof createImageBitmap === 'function') {
                      const prevAsset = await getAsset(prevAssetId).catch(() => undefined);
                      const prevBlob = await resolveAssetBlob(prevAsset).catch(() => null);
                      if (prevBlob) {
                        sourceBitmap = await createImageBitmap(prevBlob).catch(() => null);
                        if (sourceBitmap) {
                          nw = sourceBitmap.width;
                          nh = sourceBitmap.height;
                        }
                      }
                    }
                    if (!nw || !nh) {
                      sourceBitmap?.close();
                      useStore.getState().notify('图片尚未加载完成，请稍后重试');
                      return;
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = nh;
                    canvas.height = nw;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) {
                      sourceBitmap?.close();
                      throw new Error('无法创建绘图上下文');
                    }
                    ctx.translate(nh / 2, nw / 2);
                    ctx.rotate(Math.PI / 2);
                    ctx.drawImage(sourceBitmap ?? img, -nw / 2, -nh / 2);
                    sourceBitmap?.close();
                    const blob = await new Promise<Blob | null>((resolve) =>
                      canvas.toBlob(resolve, 'image/png'),
                    );
                    canvas.width = 0;
                    canvas.height = 0;
                    if (!blob) throw new Error('生成旋转图片失败');

                    const asset = await createAsset(blob, 'rotated-image.png');
                    const url = await acquireAssetPreviewUrl(asset.id, 'canvas');
                    if (!url) {
                      await deleteAsset(asset.id).catch(() => {});
                      throw new Error('读取旋转后图片失败');
                    }

                    const prevW = parseFloat(img.style.width) || img.getBoundingClientRect().width / (useStore.getState().zoom || 1) || nw;
                    const prevH = parseFloat(img.style.height) || img.getBoundingClientRect().height / (useStore.getState().zoom || 1) || nh;
                    const nextW = Math.max(40, Math.round(prevH));
                    const nextH = Math.max(40, Math.round(prevW));

                    img.removeAttribute('data-rotation');
                    img.style.removeProperty('transform');
                    img.style.removeProperty('transform-origin');
                    img.setAttribute('data-asset-id', asset.id);
                    img.setAttribute('src', url);
                    img.setAttribute('width', String(nextW));
                    img.style.width = `${nextW}px`;
                    img.style.height = `${nextH}px`;

                    const rawBoxes = img.getAttribute('data-ocr-boxes');
                    if (rawBoxes) {
                      const parsedBoxes = parseOcrBoxes(rawBoxes);
                      const rotatedBoxes = parsedBoxes.length > 0 ? rotateOcrBoxes90Cw(parsedBoxes) : [];
                      const rotatedJson = serializeOcrBoxes(rotatedBoxes);
                      if (rotatedJson) img.setAttribute('data-ocr-boxes', rotatedJson);
                      else img.removeAttribute('data-ocr-boxes');
                    }

                    if (prevAssetId && prevAssetId !== asset.id) {
                      releaseAssetPreviewUrl(prevAssetId, 'canvas');
                    }

                    lastWritten.current = serialize(host);
                    updateBlock(blockId, { html: lastWritten.current });

                    window.requestAnimationFrame(() => {
                      if (!img.isConnected || !host.isConnected) return;
                      const hostRect = host.getBoundingClientRect();
                      const imgRect = img.getBoundingClientRect();
                      const scale = useStore.getState().zoom || 1;
                      setImageSel({
                        el: img,
                        x: (imgRect.left - hostRect.left) / scale,
                        y: (imgRect.top - hostRect.top) / scale,
                        w: imgRect.width / scale,
                        h: imgRect.height / scale,
                      });
                    });
                  } catch (err) {
                    useStore.getState().notify(`旋转失败：${err instanceof Error ? err.message : String(err)}`);
                  }
                })();
              }}
            >
              <FluentIcon icon={ArrowRotateClockwise24Regular} size={13} />
            </button>
          )}
        </div>
      )}
      {!mobile && selectionMenu && (
        <ContextMenu
          x={selectionMenu.x}
          y={selectionMenu.y}
          label="选中文本操作"
          className="text-selection-menu"
          onClose={() => {
            contextRange.current = null;
            setSelectionMenu(null);
          }}
        >
          <button className="menu-item" onClick={() => void copyParagraphLink()}><FluentIcon icon={Link24Regular} size={14} /> 复制指向段落链接</button>
          {!selectionMenu.inCodeBlock && (
            <button
              className="menu-item"
              onClick={() => {
                const range = contextRange.current;
                const sel = window.getSelection();
                if (range && sel) {
                  sel.removeAllRanges();
                  sel.addRange(range);
                  clearSelectionFormatting();
                }
                contextRange.current = null;
                setSelectionMenu(null);
              }}
            >
              <FluentIcon icon={TextClearFormatting24Regular} size={14} /> 清除格式
            </button>
          )}
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => {
              const range = contextRange.current;
              const host = editorRef.current;
              const sel = window.getSelection();
              if (host && range && sel) {
                host.focus({ preventScroll: true });
                sel.removeAllRanges();
                sel.addRange(range);
                const text = sel.toString();
                exec('copy');
                if (text) void navigator.clipboard?.writeText(text).catch(() => {});
              }
              contextRange.current = null;
              setSelectionMenu(null);
            }}
          >
            <FluentIcon icon={Copy24Regular} size={14} /> 复制
          </button>
          {!demoMode && (
            <button
              className="menu-item"
              onClick={() => {
                const range = contextRange.current;
                const host = editorRef.current;
                const sel = window.getSelection();
                if (host && range && sel) {
                  host.focus({ preventScroll: true });
                  sel.removeAllRanges();
                  sel.addRange(range);
                  const text = sel.toString();
                  if (text) void navigator.clipboard?.writeText(text).catch(() => {});
                  exec('cut');
                  host.dispatchEvent(new Event('input', { bubbles: true }));
                }
                contextRange.current = null;
                setSelectionMenu(null);
              }}
            >
              <FluentIcon icon={Cut24Regular} size={14} /> 剪切
            </button>
          )}
          {!demoMode && (
            <button
              className="menu-item"
              onClick={async () => {
                const range = contextRange.current;
                const host = editorRef.current;
                const sel = window.getSelection();
                const plainOnly = Boolean(selectionMenu.inCodeBlock);
                setSelectionMenu(null);
                const payload = await readSystemClipboardPayload();
                if (!payload || !host || !range) return;
                host.focus({ preventScroll: true });
                sel?.removeAllRanges();
                sel?.addRange(range);
                if (plainOnly) {
                  if (payload.text) insertPlainTextAtCaret(payload.text);
                } else {
                  insertPastedClipboard(payload);
                }
                contextRange.current = null;
              }}
            >
              <FluentIcon icon={ClipboardPaste24Regular} size={14} /> 粘贴
            </button>
          )}
          {!demoMode && !selectionMenu.inCodeBlock && (
            <button
              className="menu-item"
              onClick={async () => {
                const range = contextRange.current;
                const host = editorRef.current;
                const sel = window.getSelection();
                setSelectionMenu(null);
                const payload = await readSystemClipboardPayload();
                if (!payload?.text?.trim() || !host || !range) {
                  useStore.getState().notify('剪贴板为空或无纯文本内容');
                  return;
                }
                host.focus({ preventScroll: true });
                sel?.removeAllRanges();
                sel?.addRange(range);
                exec('insertHTML', markdownToHtml(payload.text));
                lastWritten.current = serialize(host);
                updateBlock(blockId, { html: lastWritten.current });
                contextRange.current = null;
                useStore.getState().notify('已粘贴并转换为 Markdown 富文本');
              }}
            >
              <FluentIcon icon={DocumentText24Regular} size={14} /> 粘贴为 Markdown 富文本
            </button>
          )}
          {!demoMode && !selectionMenu.inCodeBlock && (
            <button
              className="menu-item"
              onClick={() => {
                const range = contextRange.current;
                const host = editorRef.current;
                const sel = window.getSelection();
                const selectedText = range?.toString() ?? '';
                setSelectionMenu(null);
                if (!selectedText.trim() || !host || !range) return;
                host.focus({ preventScroll: true });
                sel?.removeAllRanges();
                sel?.addRange(range);
                exec('insertHTML', markdownToHtml(selectedText));
                lastWritten.current = serialize(host);
                updateBlock(blockId, { html: lastWritten.current });
                contextRange.current = null;
                useStore.getState().notify('已将选中文本按 Markdown 排版');
              }}
            >
              <FluentIcon icon={DocumentText24Regular} size={14} /> 按 Markdown 转换选中文本
            </button>
          )}
          {!demoMode && selectionMenu.inTableCell && openTableToolbarAtSelection && (
            <>
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={() => {
                  setSelectionMenu(null);
                  openTableToolbarAtSelection();
                }}
              >
                <FluentIcon icon={Table24Regular} size={14} /> 显示表格工具栏
              </button>
            </>
          )}
        </ContextMenu>
      )}
      {!mobile && caretMenu && (
        <ContextMenu
          x={caretMenu.x}
          y={caretMenu.y}
          label={caretMenu.inTableCell ? '单元格操作' : '文本编辑操作'}
          className="text-caret-menu"
          onClose={() => {
            contextRange.current = null;
            setCaretMenu(null);
          }}
        >
          {caretMenu.inTableCell && (caretMenu.multiCellCount ?? 1) > 1 && sendTableAction ? (
            <>
              <button className="menu-item" onClick={() => { sendTableAction('copyCells'); setCaretMenu(null); }}>
                <FluentIcon icon={Copy24Regular} size={14} /> 复制选中单元格
              </button>
              <button className="menu-item" onClick={() => { sendTableAction('cutCells'); setCaretMenu(null); }}>
                <FluentIcon icon={Cut24Regular} size={14} /> 剪切选中单元格
              </button>
              <button className="menu-item" onClick={() => { sendTableAction('pasteCells'); setCaretMenu(null); }}>
                <FluentIcon icon={ClipboardPaste24Regular} size={14} /> 粘贴
              </button>
              <button className="menu-item" onClick={() => { sendTableAction('clearCells'); setCaretMenu(null); }}>
                <FluentIcon icon={Delete24Regular} size={14} /> 清空选中内容
              </button>
            </>
          ) : caretMenu.inTableCell ? (
            <>
              {!demoMode && (
                <button
                  className="menu-item"
                  onClick={async () => {
                    const range = contextRange.current;
                    const host = editorRef.current;
                    const sel = window.getSelection();
                    setCaretMenu(null);
                    const payload = await readSystemClipboardPayload();
                    if (!payload || !host) {
                      useStore.getState().notify('剪贴板为空或无法读取');
                      return;
                    }
                    host.focus({ preventScroll: true });
                    if (range && host.contains(range.startContainer)) {
                      sel?.removeAllRanges();
                      sel?.addRange(range);
                    }
                    insertPastedClipboard(payload);
                    contextRange.current = null;
                  }}
                >
                  <FluentIcon icon={ClipboardPaste24Regular} size={14} /> 粘贴
                </button>
              )}
              {!demoMode && (
                <button
                  className="menu-item"
                  onClick={async () => {
                    const range = contextRange.current;
                    const host = editorRef.current;
                    const sel = window.getSelection();
                    setCaretMenu(null);
                    const payload = await readSystemClipboardPayload();
                    if (!payload?.text || !host) return;
                    host.focus({ preventScroll: true });
                    if (range && host.contains(range.startContainer)) {
                      sel?.removeAllRanges();
                      sel?.addRange(range);
                    }
                    insertPlainTextAtCaret(payload.text);
                    contextRange.current = null;
                  }}
                >
                  <FluentIcon icon={ClipboardPaste24Regular} size={14} /> 粘贴为纯文本
                </button>
              )}
              {!demoMode && (
                <button
                  className="menu-item"
                  onClick={async () => {
                    const range = contextRange.current;
                    const host = editorRef.current;
                    const sel = window.getSelection();
                    setCaretMenu(null);
                    const payload = await readSystemClipboardPayload();
                    if (!payload?.text?.trim() || !host) {
                      useStore.getState().notify('剪贴板为空，请先复制 Markdown 文本');
                      return;
                    }
                    host.focus({ preventScroll: true });
                    if (range && host.contains(range.startContainer)) {
                      sel?.removeAllRanges();
                      sel?.addRange(range);
                    }
                    exec('insertHTML', markdownToHtml(payload.text));
                    lastWritten.current = serialize(host);
                    updateBlock(blockId, { html: lastWritten.current });
                    contextRange.current = null;
                    useStore.getState().notify('已粘贴并转换为 Markdown 富文本');
                  }}
                >
                  <FluentIcon icon={DocumentText24Regular} size={14} /> 粘贴为 Markdown 富文本
                </button>
              )}
              <button
                className="menu-item"
                onClick={() => {
                  const host = editorRef.current;
                  const range = contextRange.current;
                  const sel = window.getSelection();
                  const startNode = range?.startContainer;
                  const startEl = startNode instanceof Element ? startNode : startNode?.parentElement;
                  const cell = startEl?.closest('td, th');
                  if (host && cell && host.contains(cell) && sel) {
                    host.focus({ preventScroll: true });
                    const r = document.createRange();
                    r.selectNodeContents(cell);
                    sel.removeAllRanges();
                    sel.addRange(r);
                  }
                  setCaretMenu(null);
                }}
              >
                <FluentIcon icon={SelectAllOn24Regular} size={14} /> 全选当前单元格
              </button>
              {!demoMode && (
                <>
                  <button
                    className="menu-item"
                    onClick={() => {
                      const range = contextRange.current;
                      const host = editorRef.current;
                      const sel = window.getSelection();
                      if (host && range && sel && host.contains(range.startContainer)) {
                        host.focus({ preventScroll: true });
                        sel.removeAllRanges();
                        sel.addRange(range);
                      }
                      insertTimestampAtCaret('datetime');
                      contextRange.current = null;
                      setCaretMenu(null);
                    }}
                  >
                    <FluentIcon icon={Clock24Regular} size={14} /> 插入日期时间
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      const range = contextRange.current;
                      const host = editorRef.current;
                      const sel = window.getSelection();
                      if (host && range && sel && host.contains(range.startContainer)) {
                        host.focus({ preventScroll: true });
                        sel.removeAllRanges();
                        sel.addRange(range);
                      }
                      clearSelectionFormatting();
                      contextRange.current = null;
                      setCaretMenu(null);
                    }}
                  >
                    <FluentIcon icon={TextClearFormatting24Regular} size={14} /> 清除本格格式
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {!demoMode && (
                <button
                  className="menu-item"
                  onClick={async () => {
                    const range = contextRange.current;
                    const host = editorRef.current;
                    const sel = window.getSelection();
                    const plainOnly = Boolean(caretMenu.inCodeBlock);
                    setCaretMenu(null);
                    const payload = await readSystemClipboardPayload();
                    if (!payload || !host) {
                      useStore.getState().notify('剪贴板为空或无法读取');
                      return;
                    }
                    host.focus({ preventScroll: true });
                    if (range && host.contains(range.startContainer)) {
                      sel?.removeAllRanges();
                      sel?.addRange(range);
                    }
                    if (plainOnly) {
                      if (payload.text) insertPlainTextAtCaret(payload.text);
                    } else {
                      insertPastedClipboard(payload);
                    }
                    contextRange.current = null;
                  }}
                >
                  <FluentIcon icon={ClipboardPaste24Regular} size={14} /> 粘贴
                </button>
              )}
              {!demoMode && (
                <button
                  className="menu-item"
                  onClick={async () => {
                    const range = contextRange.current;
                    const host = editorRef.current;
                    const sel = window.getSelection();
                    setCaretMenu(null);
                    const payload = await readSystemClipboardPayload();
                    if (!payload?.text || !host) return;
                    host.focus({ preventScroll: true });
                    if (range && host.contains(range.startContainer)) {
                      sel?.removeAllRanges();
                      sel?.addRange(range);
                    }
                    insertPlainTextAtCaret(payload.text);
                    contextRange.current = null;
                  }}
                >
                  <FluentIcon icon={ClipboardPaste24Regular} size={14} /> 粘贴为纯文本
                </button>
              )}
              {!demoMode && !caretMenu.inCodeBlock && (
                <button
                  className="menu-item"
                  onClick={async () => {
                    const range = contextRange.current;
                    const host = editorRef.current;
                    const sel = window.getSelection();
                    setCaretMenu(null);
                    const payload = await readSystemClipboardPayload();
                    if (!payload?.text?.trim() || !host) {
                      useStore.getState().notify('剪贴板为空，请先复制 Markdown 文本');
                      return;
                    }
                    host.focus({ preventScroll: true });
                    if (range && host.contains(range.startContainer)) {
                      sel?.removeAllRanges();
                      sel?.addRange(range);
                    }
                    exec('insertHTML', markdownToHtml(payload.text));
                    lastWritten.current = serialize(host);
                    updateBlock(blockId, { html: lastWritten.current });
                    contextRange.current = null;
                    useStore.getState().notify('已粘贴并转换为 Markdown 富文本');
                  }}
                >
                  <FluentIcon icon={DocumentText24Regular} size={14} /> 粘贴为 Markdown 富文本
                </button>
              )}
              {caretMenu.inCodeBlock ? (
                <button
                  className="menu-item"
                  onClick={() => {
                    const host = editorRef.current;
                    const range = contextRange.current;
                    const sel = window.getSelection();
                    const startNode = range?.startContainer;
                    const startEl = startNode instanceof Element ? startNode : startNode?.parentElement;
                    const pre = startEl?.closest('pre.code-block');
                    if (host && pre && host.contains(pre) && sel) {
                      host.focus({ preventScroll: true });
                      const childCodes = Array.from(pre.children).filter((el) => el.tagName === 'CODE');
                      const selectTarget = childCodes.length === 1 ? childCodes[0] : pre;
                      const r = document.createRange();
                      r.selectNodeContents(selectTarget);
                      sel.removeAllRanges();
                      sel.addRange(r);
                    }
                    setCaretMenu(null);
                  }}
                >
                  <FluentIcon icon={SelectAllOn24Regular} size={14} /> 全选当前代码块
                </button>
              ) : (
                <button
                  className="menu-item"
                  onClick={() => {
                    const host = editorRef.current;
                    const sel = window.getSelection();
                    if (host && sel) {
                      host.focus({ preventScroll: true });
                      const r = document.createRange();
                      r.selectNodeContents(host);
                      sel.removeAllRanges();
                      sel.addRange(r);
                    }
                    setCaretMenu(null);
                  }}
                >
                  <FluentIcon icon={SelectAllOn24Regular} size={14} /> 全选本块内容
                </button>
              )}
              {!demoMode && (
                <>
                  <button
                    className="menu-item"
                    onClick={() => {
                      const range = contextRange.current;
                      const host = editorRef.current;
                      const sel = window.getSelection();
                      if (host && range && sel && host.contains(range.startContainer)) {
                        host.focus({ preventScroll: true });
                        sel.removeAllRanges();
                        sel.addRange(range);
                      }
                      insertTimestampAtCaret('datetime');
                      contextRange.current = null;
                      setCaretMenu(null);
                    }}
                  >
                    <FluentIcon icon={Clock24Regular} size={14} /> 插入日期时间
                  </button>
                  {!caretMenu.inCodeBlock && (
                    <button
                      className="menu-item"
                      onClick={() => {
                        const range = contextRange.current;
                        const host = editorRef.current;
                        const sel = window.getSelection();
                        if (host && range && sel && host.contains(range.startContainer)) {
                          host.focus({ preventScroll: true });
                          sel.removeAllRanges();
                          sel.addRange(range);
                        }
                        clearSelectionFormatting();
                        contextRange.current = null;
                        setCaretMenu(null);
                      }}
                    >
                      <FluentIcon icon={TextClearFormatting24Regular} size={14} /> 清除本段格式
                    </button>
                  )}
                </>
              )}
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={() => {
                  useStore.getState().selectBlock(blockId, false);
                  useStore.getState().copySelection();
                  setCaretMenu(null);
                }}
              >
                <FluentIcon icon={Copy24Regular} size={14} /> 复制当前块
              </button>
              {!demoMode && (
                <button
                  className="menu-item danger"
                  onClick={() => {
                    useStore.getState().deleteBlock(blockId);
                    setCaretMenu(null);
                  }}
                >
                  <FluentIcon icon={Delete24Regular} size={14} /> 删除当前块
                </button>
              )}
            </>
          )}
        </ContextMenu>
      )}
      {!mobile && inlineImageMenu && (
        <ContextMenu
          x={inlineImageMenu.x}
          y={inlineImageMenu.y}
          label="行内图片操作"
          className="inline-image-menu"
          onClose={() => setInlineImageMenu(null)}
        >
          <button
            className="menu-item"
            onClick={() => {
              const img = inlineImageMenu.img;
              useStore.getState().copyImage(img.outerHTML);
              const assetId = img.dataset.assetId;
              if (assetId) void copyImageAssetToClipboard(assetId).catch(() => {});
              useStore.getState().notify('已复制图片');
              setInlineImageMenu(null);
            }}
          >
            <FluentIcon icon={Copy24Regular} size={14} /> 复制图片
          </button>
          <button
            className="menu-item"
            onClick={() => {
              const img = inlineImageMenu.img;
              setInlineImageMenu(null);
              void saveImageAs({
                assetId: img.dataset.assetId,
                fallbackSrc: img.getAttribute('src'),
                caption: img.getAttribute('data-caption') || img.getAttribute('alt'),
              });
            }}
          >
            <FluentIcon icon={Save24Regular} size={14} /> 图片另存为…
          </button>
          {inlineImageMenu.img.getAttribute('data-ocr-text')?.trim() && (
            <button
              className="menu-item"
              onClick={() => {
                const img = inlineImageMenu.img;
                const text = img.getAttribute('data-ocr-text')?.trim() ?? '';
                setInlineImageMenu(null);
                setOcrModal({ img, text });
              }}
            >
              <FluentIcon icon={ScanText24Regular} size={14} /> 查看 / 校对已识别文字
            </button>
          )}
          <button
            className="menu-item"
            onClick={() => {
              const img = inlineImageMenu.img;
              const current = img.getAttribute('data-caption') ?? '';
              setInlineImageMenu(null);
              setCaptionModal({ img, text: current });
            }}
          >
            <FluentIcon icon={Edit24Regular} size={14} /> {inlineImageMenu.img.getAttribute('data-caption')?.trim() ? '编辑图片备注' : '添加图片备注'}
          </button>
          <button
            className="menu-item"
            onClick={() => {
              const img = inlineImageMenu.img;
              setInlineImageMenu(null);
              void runInlineImageOcr(img, { openModal: true });
            }}
          >
            <FluentIcon icon={ScanText24Regular} size={14} /> {inlineImageMenu.img.getAttribute('data-ocr-text')?.trim() ? '重新识别图片文字 (OCR)' : '识别图片文字 (OCR)'}
          </button>
          {inlineImageMenu.img.getAttribute('data-ocr-text')?.trim() && (
            <button
              className="menu-item"
              onClick={() => {
                const text = inlineImageMenu.img.getAttribute('data-ocr-text')?.trim() ?? '';
                setInlineImageMenu(null);
                void navigator.clipboard?.writeText(text).then(
                  () => useStore.getState().notify(`已复制图片文字（${text.length} 字）`),
                  () => useStore.getState().notify('复制失败，请检查剪贴板权限'),
                );
              }}
            >
              <FluentIcon icon={Copy24Regular} size={14} /> 复制已识别文字
            </button>
          )}
          <button
            className="menu-item"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('mynote:align-inline-image', { detail: { align: 'left' } }));
              setInlineImageMenu(null);
            }}
          >
            <FluentIcon icon={TextAlignLeft24Regular} size={14} /> 左对齐
          </button>
          <button
            className="menu-item"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('mynote:align-inline-image', { detail: { align: 'center' } }));
              setInlineImageMenu(null);
            }}
          >
            <FluentIcon icon={TextAlignCenter24Regular} size={14} /> 居中对齐
          </button>
          <button
            className="menu-item"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('mynote:align-inline-image', { detail: { align: 'right' } }));
              setInlineImageMenu(null);
            }}
          >
            <FluentIcon icon={TextAlignRight24Regular} size={14} /> 右对齐
          </button>
          {!demoMode && (
            <>
              <div className="menu-sep" />
              <button
                className="menu-item danger"
                onClick={() => {
                  inlineImageMenu.img.remove();
                  setImageSel(null);
                  const host = editorRef.current;
                  if (host) {
                    lastWritten.current = serialize(host);
                    updateBlock(blockId, { html: lastWritten.current });
                  }
                  setInlineImageMenu(null);
                }}
              >
                <FluentIcon icon={Delete24Regular} size={14} /> 删除图片
              </button>
            </>
          )}
        </ContextMenu>
      )}
      {linkMenu && createPortal(
        <>
          <div
            className="menu-scrim text-selection-menu-scrim"
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={() => setLinkMenu(null)}
            onClick={() => setLinkMenu(null)}
          />
          <div
            className={`context-menu text-selection-menu link-context-menu${mobile ? ' is-mobile-bubble' : ''}`}
            role="menu"
            aria-label="链接操作"
            style={{ position: 'fixed', left: linkMenu.x, top: linkMenu.y, right: 'auto' }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.preventDefault()}
          >
            {mobile && (
              <div className="mobile-link-bubble-url" title={linkMenu.isInternal ? linkMenu.text : linkMenu.href}>
                {linkMenu.isInternal ? (linkMenu.text.trim() || '内部页面链接') : linkMenu.href}
              </div>
            )}
            <div className={mobile ? 'mobile-link-bubble-actions' : undefined}>
              {linkMenu.isInternal ? (
                <button
                  className="menu-item"
                  onClick={() => {
                    openInternalAnchor(linkMenu.anchor);
                    setLinkMenu(null);
                  }}
                >
                  <FluentIcon icon={Open24Regular} size={13} /> {mobile ? '打开' : '打开页面'}
                </button>
              ) : (
                <>
                  <button
                    className="menu-item"
                    onClick={() => {
                      const href = externalHref(linkMenu.anchor);
                      if (href) {
                        void openExternalUrl(href).then((ok) => {
                          if (!ok) {
                            const msg = isLocalFileUrl(href)
                              ? (isTauriRuntime() ? '无法打开本地路径，请确认该文件或文件夹存在' : '该链接指向电脑本地路径，请在 PC 端打开')
                              : '无法打开外部链接，请检查系统默认浏览器设置';
                            useStore.getState().notify(msg);
                          }
                        });
                      }
                      setLinkMenu(null);
                    }}
                  >
                    <FluentIcon icon={Open24Regular} size={13} /> {mobile ? '打开' : '打开链接'}
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      const href = linkMenu.href;
                      if (href) {
                        void navigator.clipboard?.writeText(href)
                          .then(() => useStore.getState().notify('链接地址已复制'))
                          .catch(() => {});
                      }
                      setLinkMenu(null);
                    }}
                  >
                    <FluentIcon icon={Copy24Regular} size={13} /> {mobile ? '复制' : '复制链接地址'}
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      const rect = linkMenu.anchor.getBoundingClientRect();
                      const x = Math.max(8, Math.min(rect.left || linkMenu.x, window.innerWidth - 312));
                      const y = Math.max(8, Math.min((rect.bottom ? rect.bottom + 6 : linkMenu.y), window.innerHeight - 210));
                      setEditLinkDialog({
                        anchor: linkMenu.anchor,
                        x,
                        y,
                        url: linkMenu.href,
                        text: linkMenu.text,
                        error: '',
                      });
                      setLinkMenu(null);
                    }}
                  >
                    <FluentIcon icon={Edit24Regular} size={13} /> {mobile ? '编辑' : '编辑链接'}
                  </button>
                </>
              )}
              <button
                className="menu-item danger"
                onClick={() => {
                  unwrapAnchor(linkMenu.anchor);
                  setLinkMenu(null);
                }}
              >
                <FluentIcon icon={LinkDismiss24Regular} size={13} /> 取消链接
              </button>
            </div>
          </div>
        </>,
        document.body,
      )}
      {ocrModal && createPortal(
        <div
          className="overlay"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            if (event.target === event.currentTarget) setOcrModal(null);
          }}
        >
          <div
            className="ocr-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="图片 OCR 识别文字"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="dialog-head">
              <h2>图片 OCR 识别文字</h2>
              <button
                type="button"
                className="icon-btn"
                title="关闭"
                aria-label="关闭"
                onClick={() => setOcrModal(null)}
              >
                <FluentIcon icon={Dismiss24Regular} size={16} />
              </button>
            </div>
            <div className="dialog-body">
              <textarea
                className="image-ocr-textarea"
                aria-label="OCR 识别文字"
                rows={9}
                value={ocrModal.text}
                onChange={(event) => setOcrModal({ ...ocrModal, text: event.target.value })}
                placeholder="未识别到文字，可手动补充关键词以便全文搜索"
              />
            </div>
            <div className="ocr-dialog-foot">
              <div className="ocr-dialog-foot-group">
                <button
                  type="button"
                  className="btn compact"
                  disabled={ocrBusy}
                  onClick={() => void runInlineImageOcr(ocrModal.img, { openModal: true })}
                >
                  <FluentIcon icon={ScanText24Regular} size={14} /> {ocrBusy ? '识别中…' : '重新识别'}
                </button>
                <button
                  type="button"
                  className="btn compact"
                  onClick={() => {
                    void navigator.clipboard?.writeText(ocrModal.text).then(
                      () => useStore.getState().notify('已复制识别文字'),
                      () => useStore.getState().notify('复制失败，请检查剪贴板权限'),
                    );
                  }}
                >
                  <FluentIcon icon={Copy24Regular} size={14} /> 复制文字
                </button>
              </div>
              <div className="ocr-dialog-foot-group">
                <button
                  type="button"
                  className="btn compact"
                  onClick={() => setOcrModal(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn compact primary"
                  onClick={() => {
                    saveInlineImageOcr(ocrModal.img, ocrModal.text);
                    setOcrModal(null);
                    useStore.getState().notify('已保存图片识别文字并更新搜索索引');
                  }}
                >
                  保存
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
      {captionModal && captionModal.img.isConnected && createPortal(
        (() => {
          const rect = captionModal.img.getBoundingClientRect();
          const width = Math.max(220, Math.min(420, Math.round(rect.width)));
          const left = Math.max(12, Math.min(window.innerWidth - width - 12, Math.round(rect.left)));
          const top = Math.min(window.innerHeight - 44, Math.round(rect.bottom + 6));
          const commitCaption = (raw: string) => {
            if (captionCommittedRef.current) return;
            captionCommittedRef.current = true;
            const prev = (captionModal.img.getAttribute('data-caption') ?? '').trim();
            const next = raw.trim();
            if (next !== prev) {
              saveInlineImageCaption(captionModal.img, next);
              useStore.getState().notify(next ? '已保存图片备注' : '已清除图片备注');
            }
            setCaptionModal(null);
          };
          return (
            <div
              className="inline-image-caption-bar"
              style={{ left, top, width }}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
            >
              <input
                ref={captionInputRef}
                type="text"
                className="inline-image-caption-input"
                value={captionModal.text}
                placeholder="添加图片备注（回车保存，清空即移除）"
                aria-label="图片备注"
                onChange={(event) =>
                  setCaptionModal((prev) => (prev ? { ...prev, text: event.target.value } : null))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitCaption(captionModal.text);
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    captionCommittedRef.current = true;
                    setCaptionModal(null);
                  }
                }}
                onBlur={() => commitCaption(captionModal.text)}
              />
              {captionModal.text.trim() && (
                <button
                  type="button"
                  className="inline-image-caption-clear"
                  title="清除备注"
                  aria-label="清除备注"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    commitCaption('');
                  }}
                >
                  <FluentIcon icon={Dismiss24Regular} size={13} />
                </button>
              )}
            </div>
          );
        })(),
        document.body,
      )}
    </>
  );
}
