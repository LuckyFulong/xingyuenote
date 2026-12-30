import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy24Regular, Dismiss24Regular, DocumentAdd24Regular, Edit24Regular, ImageOff24Regular, ScanText24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { acquireAssetPreviewUrl, cropStyle, imageHeight, releaseAssetPreviewUrl, resolveAssetBlob } from '../../assets';
import { getAsset } from '../../db';
import { matchOcrBoxes, ocrEngineDisplayName, ocrTextToHtml, recognizeImageBlob } from '../ocr/imageOcr';
import type { Block } from '../../types';

export function ImageBlock({ block, mobile = false, showCrop = true, selected = false, readOnly = false, onSelect }: { block: Block; mobile?: boolean; showCrop?: boolean; selected?: boolean; readOnly?: boolean; onSelect?: () => void }) {
  const image = block.image;
  const openLightbox = useStore((s) => s.openLightbox);
  const updateBlock = useStore((s) => s.updateBlock);
  const addTextBlock = useStore((s) => s.addTextBlock);
  const notify = useStore((s) => s.notify);
  const demoMode = useStore((s) => s.demoMode);
  const readMode = useStore((s) => s.readMode);
  const searchOpen = useStore((s) => s.searchOpen);
  const searchQuery = useStore((s) => s.searchQuery);
  const isReadOnly = demoMode || Boolean(readOnly) || (!mobile && readMode);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrOpen, setOcrOpen] = useState(false);
  const [ocrDraft, setOcrDraft] = useState('');
  const [captionEditing, setCaptionEditing] = useState(false);
  const captionInputRef = useRef<HTMLInputElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState<number>();
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const lastTapRef = useRef(0);

  useEffect(() => () => {
    dragCleanupRef.current?.();
  }, []);

  useEffect(() => {
    if (!frameRef.current || typeof ResizeObserver === 'undefined') return;
    const element = frameRef.current;
    const syncWidth = () => {
      const w = element.clientWidth;
      if (w > 0) setViewportWidth(w);
    };
    syncWidth();
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setViewportWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [Boolean(image)]);

  const assetId = image?.assetId;

  useEffect(() => {
    if (!assetId) return;
    let alive = true;
    let acquired = false;
    setFailed(false);
    void acquireAssetPreviewUrl(assetId, 'canvas').then((result) => {
      if (!alive) {
        if (result) releaseAssetPreviewUrl(assetId, 'canvas');
        return;
      }
      if (result) {
        acquired = true;
        setUrl(result);
      } else {
        setFailed(true);
      }
    });
    return () => {
      alive = false;
      if (acquired) releaseAssetPreviewUrl(assetId, 'canvas');
    };
  }, [assetId]);

  if (!image) {
    return (
      <div className="image-missing">
        <FluentIcon icon={ImageOff24Regular} size={18} /> 图片数据缺失
      </div>
    );
  }

  const maxMobileWidth = Math.max(120, viewportWidth ?? block.width);
  const activeWidth = dragWidth ?? block.width;
  const renderWidth = mobile
    ? Math.min(activeWidth, maxMobileWidth)
    : Math.max(120, Math.round(viewportWidth ?? Math.max(120, block.width - 28)));
  const height = imageHeight(image, renderWidth);

  const openOcrModal = (text: string) => {
    setOcrDraft(text);
    setOcrOpen(true);
  };

  const runOcr = async () => {
    setOcrBusy(true);
    try {
      const asset = await getAsset(image.assetId);
      const blob = await resolveAssetBlob(asset);
      if (!blob) {
        notify('无法读取图片数据，请确认图片已同步到本地');
        return;
      }
      const res = await recognizeImageBlob(blob, { allowAiFallback: true });
      if (!res.text) {
        notify('未在图片中检测到可识别文字');
        return;
      }
      updateBlock(block.id, { image: { ...image, ocrText: res.text, ocrBoxes: res.boxes } });
      openOcrModal(res.text);
      const engineLabel = ocrEngineDisplayName(res.engine);
      const boxHint = res.boxes?.length ? '（支持图内搜索精准高亮）' : '';
      notify(`${engineLabel} 已识别 ${res.text.length} 字${boxHint}`);
    } catch (err) {
      notify(err instanceof Error ? err.message : '图片文字识别失败');
    } finally {
      setOcrBusy(false);
    }
  };

  const startMobileResize = (corner: 'nw' | 'ne' | 'sw' | 'se', event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const el = event.currentTarget as HTMLElement & { setPointerCapture?: (id: number) => void };
    el.setPointerCapture?.(event.pointerId);
    const startX = event.clientX;
    const startWidth = renderWidth;
    const containerWidth = frameRef.current?.parentElement?.clientWidth ?? maxMobileWidth;
    let latestWidth = startWidth;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const delta = corner === 'se' || corner === 'ne' ? dx : -dx;
      latestWidth = Math.round(Math.max(48, Math.min(containerWidth, startWidth + delta)));
      setDragWidth(latestWidth);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      setDragWidth(null);
      if (latestWidth !== block.width) {
        updateBlock(block.id, { width: latestWidth });
      }
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div ref={frameRef} className="image-block" style={{ width: '100%' }}>
      {failed ? (
        <div className="image-missing" style={{ width: '100%', height }}>
          <FluentIcon icon={ImageOff24Regular} size={18} /> 图片已丢失
        </div>
      ) : url ? (
        <div
          className="image-viewport"
          data-ocr-text={image.ocrText?.trim() || undefined}
          data-caption={image.caption?.trim() || undefined}
          style={{ width: renderWidth, maxWidth: '100%', height, position: 'relative' }}
          role={onSelect ? 'button' : undefined} tabIndex={onSelect ? 0 : undefined} aria-label={onSelect ? '选择图片' : undefined}
          onMouseDown={(event) => {
            if (mobile) event.preventDefault();
          }}
          onClick={(event) => {
            if (mobile) {
              const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              if (active && active !== event.currentTarget && !active.closest('.image-caption')) {
                window.getSelection()?.removeAllRanges();
                active.blur();
              }
              const now = performance.now();
              if (now - lastTapRef.current < 360) {
                lastTapRef.current = 0;
                openLightbox(image.assetId);
                return;
              }
              lastTapRef.current = now;
            }
            onSelect?.();
          }}
          onKeyDown={(event) => {
            if (onSelect && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault();
              onSelect();
            }
          }}>
          <img
            className="image-content"
            data-asset-id={image.assetId}
            src={url}
            alt={image.caption || '图片'}
            loading="lazy"
            decoding="async"
            draggable={false}
            style={cropStyle(image, renderWidth)}
            onDoubleClick={(event) => {
              event.stopPropagation();
              openLightbox(image.assetId);
            }}
          />
          {searchOpen && searchQuery.trim() && image.ocrBoxes && image.ocrBoxes.length > 0 && (() => {
            const hits = matchOcrBoxes(image.ocrBoxes, searchQuery, image.crop);
            if (hits.length === 0) return null;
            return (
              <div className="image-ocr-highlight-layer" aria-hidden="true">
                {hits.map((rect, idx) => (
                  <span
                    key={`${idx}-${rect.x}-${rect.y}`}
                    className="image-ocr-hit"
                    data-ocr-hit-idx={idx}
                    data-ocr-line={rect.lineText}
                    data-ocr-match-idx={rect.matchIndex}
                    data-ocr-match-len={rect.matchLength}
                    style={{
                      left: `max(0%, calc(${rect.x * 100}% - 2px))`,
                      top: `max(0%, calc(${rect.y * 100}% - 2px))`,
                      width: `min(${(1 - rect.x) * 100}%, calc(${rect.w * 100}% + 4px))`,
                      height: `min(${(1 - rect.y) * 100}%, calc(${rect.h * 100}% + 4px))`,
                    }}
                  />
                ))}
              </div>
            );
          })()}
          {mobile && selected && (
            <div className="inline-image-frame" style={{ inset: 0 }}>
              {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                <div
                  key={corner}
                  className={`inline-image-handle is-${corner}`}
                  title="拖动调整图片大小"
                  onPointerDown={(event) => startMobileResize(corner, event)}
                />
              ))}
              <span className="inline-image-size">{Math.round(renderWidth)} px</span>
            </div>
          )}
        </div>
      ) : (
        <div className="image-loading" style={{ width: renderWidth, height }} />
      )}

      {showCrop && (!isReadOnly || Boolean(image.ocrText?.trim())) && (
        <div className="image-action-group" onPointerDown={(event) => event.stopPropagation()}>
          {(!isReadOnly || Boolean(image.ocrText?.trim())) && (
            <button
              type="button"
              className={`image-crop-btn image-ocr-btn ${image.ocrText ? 'has-ocr' : ''}`}
              disabled={ocrBusy}
              title={ocrBusy ? '正在识别图片文字…' : image.ocrText ? (isReadOnly ? '查看图片识别文字 (OCR)' : '查看或重新识别图片文字 (OCR)') : '识别图片文字 (OCR)'}
              aria-label={ocrBusy ? '正在识别图片文字' : '识别图片文字'}
              onClick={(event) => {
                event.stopPropagation();
                if (image.ocrText?.trim()) {
                  openOcrModal(image.ocrText);
                  return;
                }
                if (!isReadOnly) void runOcr();
              }}
            >
              <FluentIcon icon={ScanText24Regular} size={mobile ? 18 : 14} />
            </button>
          )}
          {!isReadOnly && (
            <button
              type="button"
              className={`image-crop-btn ${image.caption.trim() ? 'has-ocr' : ''}`}
              title={image.caption.trim() ? '编辑图片备注（已纳入全文搜索）' : '添加图片备注（方便全文搜索）'}
              aria-label={image.caption.trim() ? '编辑图片备注' : '添加图片备注'}
              onClick={(event) => {
                event.stopPropagation();
                setCaptionEditing(true);
                requestAnimationFrame(() => {
                  captionInputRef.current?.focus();
                  captionInputRef.current?.select();
                });
              }}
            >
              <FluentIcon icon={Edit24Regular} size={mobile ? 18 : 14} />
            </button>
          )}
        </div>
      )}

      {(captionEditing || image.caption.trim()) && (
        <input
          ref={captionInputRef}
          className="image-caption"
          aria-label="图片备注"
          value={image.caption}
          readOnly={isReadOnly}
          placeholder="添加图片备注（支持全文与画廊搜索）…"
          spellCheck={false}
          onPointerDown={(event) => event.stopPropagation()}
          onChange={(event) => {
            if (isReadOnly) return;
            updateBlock(block.id, { image: { ...image, caption: event.target.value } });
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === 'Escape') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          onBlur={() => {
            if (!image.caption.trim()) setCaptionEditing(false);
          }}
        />
      )}

      {ocrOpen && createPortal(
        <div
          className="overlay"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            if (event.target === event.currentTarget) setOcrOpen(false);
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
                onClick={() => setOcrOpen(false)}
              >
                <FluentIcon icon={Dismiss24Regular} size={16} />
              </button>
            </div>
            <div className="dialog-body">
              <textarea
                className="image-ocr-textarea"
                aria-label="OCR 识别文字"
                rows={9}
                readOnly={isReadOnly}
                value={ocrDraft}
                onChange={(event) => { if (!isReadOnly) setOcrDraft(event.target.value); }}
                placeholder="未识别到文字，可手动补充关键词以便全文搜索"
              />
            </div>
            <div className="ocr-dialog-foot">
              <div className="ocr-dialog-foot-group">
                {!isReadOnly && (
                  <button
                    type="button"
                    className="btn compact"
                    disabled={ocrBusy}
                    onClick={() => { void runOcr(); }}
                  >
                    <FluentIcon icon={ScanText24Regular} size={14} /> {ocrBusy ? '识别中…' : '重新识别'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn compact"
                  onClick={() => {
                    void navigator.clipboard?.writeText(ocrDraft).then(
                      () => notify('已复制 OCR 文字'),
                      () => notify('复制失败，请检查剪贴板权限'),
                    );
                  }}
                >
                  <FluentIcon icon={Copy24Regular} size={14} /> 复制文字
                </button>
                {!isReadOnly && (
                  <button
                    type="button"
                    className="btn compact"
                    onClick={() => {
                      addTextBlock(
                        block.pageId,
                        block.x,
                        block.y + height + 54,
                        ocrTextToHtml(ocrDraft),
                        { focus: true, width: Math.max(block.width, 320) },
                      );
                      setOcrOpen(false);
                      notify('已将 OCR 文字插入为下方文本块');
                    }}
                  >
                    <FluentIcon icon={DocumentAdd24Regular} size={14} /> 转为文本块
                  </button>
                )}
              </div>
              <div className="ocr-dialog-foot-group">
                <button
                  type="button"
                  className="btn compact"
                  onClick={() => setOcrOpen(false)}
                >
                  {isReadOnly ? '关闭' : '取消'}
                </button>
                {!isReadOnly && (
                  <button
                    type="button"
                    className="btn compact primary"
                    onClick={() => {
                      const nextOcr = ocrDraft.trim() || undefined;
                      updateBlock(block.id, {
                        image: {
                          ...image,
                          ocrText: nextOcr,
                          ...(nextOcr ? {} : { ocrBoxes: undefined }),
                        },
                      });
                      setOcrOpen(false);
                      notify('已保存图片识别文字并更新搜索索引');
                    }}
                  >
                    保存
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
