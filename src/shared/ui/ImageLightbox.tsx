import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy24Regular, Dismiss24Regular, Edit24Regular, Save24Regular } from '@fluentui/react-icons';
import { ContextMenu } from './ContextMenu';
import { FluentIcon } from './FluentIcon';
import { useStore } from '../../store';
import { acquireAssetUrl, copyImageAssetToClipboard, releaseAssetUrl } from '../../assets';
import { findImageMetaByAssetId, updateImageCaptionInBlock } from '../../features/blocks/inlineImageMeta';
import { saveImageAs } from '../../features/blocks/saveImageAs';
import { matchOcrBoxes } from '../../features/ocr/imageOcr';
import { isCapacitorRuntime } from '../../platform';

const MIN_SCALE = 0.5;
const MAX_SCALE = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampOffset(x: number, y: number, scale: number, stageEl: HTMLElement | null): { x: number; y: number } {
  if (scale <= 1.01) return { x: 0, y: 0 };
  const baseW = stageEl?.offsetWidth || window.innerWidth * 0.8;
  const baseH = stageEl?.offsetHeight || window.innerHeight * 0.8;
  const maxX = Math.max(80, (baseW * scale - window.innerWidth * 0.35) / 2);
  const maxY = Math.max(80, (baseH * scale - window.innerHeight * 0.35) / 2);
  return {
    x: clamp(x, -maxX, maxX),
    y: clamp(y, -maxY, maxY),
  };
}

export function ImageLightbox() {
  const assetId = useStore((s) => s.lightbox);
  const closeLightbox = useStore((s) => s.closeLightbox);
  const blocks = useStore((s) => s.blocks);
  const updateBlock = useStore((s) => s.updateBlock);
  const readMode = useStore((s) => s.readMode);
  const demoMode = useStore((s) => s.demoMode);
  const searchOpen = useStore((s) => s.searchOpen);
  const searchQuery = useStore((s) => s.searchQuery);
  const searchPageMatches = useStore((s) => s.searchPageMatches);
  const searchMatchIndex = useStore((s) => s.searchMatchIndex);
  const [url, setUrl] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [gesturing, setGesturing] = useState(false);
  const [editingCaption, setEditingCaption] = useState(false);
  const [captionDraft, setCaptionDraft] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scaleRef = useRef(1);
  const offsetRef = useRef({ x: 0, y: 0 });
  const suppressBackdropClickRef = useRef(false);

  const pinchRef = useRef<{
    dist0: number;
    midX0: number;
    midY0: number;
    scale0: number;
    offset0: { x: number; y: number };
  } | null>(null);

  const panRef = useRef<{
    startX: number;
    startY: number;
    offset0: { x: number; y: number };
    moved: boolean;
    source: 'touch' | 'mouse';
  } | null>(null);

  const lastTapRef = useRef<{ at: number; x: number; y: number } | null>(null);

  useEffect(() => {
    scaleRef.current = scale;
  }, [scale]);

  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);

  const applyScale = useCallback((nextScale: number, nextOffset?: { x: number; y: number }) => {
    const clampedScale = Number(clamp(nextScale, MIN_SCALE, MAX_SCALE).toFixed(3));
    const clampedOff = clampedScale <= 1.01
      ? { x: 0, y: 0 }
      : clampOffset(nextOffset?.x ?? offsetRef.current.x, nextOffset?.y ?? offsetRef.current.y, clampedScale, stageRef.current);
    scaleRef.current = clampedScale;
    offsetRef.current = clampedOff;
    setScale(clampedScale);
    setOffset(clampedOff);
  }, []);

  const resetView = useCallback(() => {
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  const imageMeta = useMemo(() => {
    if (!assetId) return null;
    return findImageMetaByAssetId(blocks, assetId);
  }, [assetId, blocks]);

  useEffect(() => {
    resetView();
    setGesturing(false);
    setEditingCaption(false);
    setCtxMenu(null);
    setCaptionDraft(imageMeta?.caption ?? '');
    if (!assetId) {
      setUrl(null);
      return;
    }
    let alive = true;
    let acquired = false;
    void acquireAssetUrl(assetId).then((resolved) => {
      if (!alive) {
        if (resolved) releaseAssetUrl(assetId);
        return;
      }
      if (resolved) acquired = true;
      setUrl(resolved);
    });
    return () => {
      alive = false;
      if (acquired) releaseAssetUrl(assetId);
    };
  }, [assetId, resetView]);

  useEffect(() => {
    if (!editingCaption) {
      setCaptionDraft(imageMeta?.caption ?? '');
    }
  }, [imageMeta?.caption, editingCaption]);

  useEffect(() => {
    if (!assetId) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'));
      if (event.key === 'Escape') {
        if (editingCaption) {
          setEditingCaption(false);
          setCaptionDraft(imageMeta?.caption ?? '');
        } else {
          closeLightbox();
        }
        return;
      }
      if (inInput) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'c') {
        const selectedText = window.getSelection()?.toString() ?? '';
        if (!selectedText && !isCapacitorRuntime()) {
          event.preventDefault();
          void copyImageAssetToClipboard(assetId).then(
            (ok) => useStore.getState().notify(ok ? '已复制原图到剪贴板' : '复制原图失败'),
            () => useStore.getState().notify('复制原图失败'),
          );
          return;
        }
      }
      if (event.key === '+' || event.key === '=') applyScale(scaleRef.current + 0.25);
      else if (event.key === '-') applyScale(scaleRef.current - 0.25);
      else if (event.key === '0') resetView();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assetId, closeLightbox, editingCaption, imageMeta?.caption, applyScale, resetView]);

  // Native non-passive touch listeners for reliable Android WebView pinch-to-zoom & pan
  useEffect(() => {
    const root = rootRef.current;
    if (!assetId || !root) return;

    const isUiTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement && Boolean(target.closest('.lightbox-hud, .lightbox-close'));

    const onTouchStart = (event: TouchEvent) => {
      if (isUiTarget(event.target)) return;
      if (event.touches.length === 2) {
        event.preventDefault();
        const [t1, t2] = [event.touches[0], event.touches[1]];
        const dist0 = Math.max(10, Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY));
        pinchRef.current = {
          dist0,
          midX0: (t1.clientX + t2.clientX) / 2,
          midY0: (t1.clientY + t2.clientY) / 2,
          scale0: scaleRef.current,
          offset0: { ...offsetRef.current },
        };
        panRef.current = null;
        lastTapRef.current = null;
        suppressBackdropClickRef.current = true;
        setGesturing(true);
      } else if (event.touches.length === 1) {
        const t = event.touches[0];
        if (scaleRef.current > 1.01) {
          panRef.current = {
            startX: t.clientX,
            startY: t.clientY,
            offset0: { ...offsetRef.current },
            moved: false,
            source: 'touch',
          };
          setGesturing(true);
        } else {
          panRef.current = null;
        }
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      if (isUiTarget(event.target)) return;
      if (event.touches.length === 2 && pinchRef.current) {
        event.preventDefault();
        const [t1, t2] = [event.touches[0], event.touches[1]];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;
        const p = pinchRef.current;
        const nextScale = clamp(p.scale0 * (dist / p.dist0), MIN_SCALE, MAX_SCALE);
        const ratio = nextScale / p.scale0;
        const cx = window.innerWidth / 2;
        const cy = window.innerHeight / 2;
        const focalX = p.midX0 - cx;
        const focalY = p.midY0 - cy;
        const rawX = (p.offset0.x - focalX) * ratio + focalX + (midX - p.midX0);
        const rawY = (p.offset0.y - focalY) * ratio + focalY + (midY - p.midY0);
        const clampedOff = nextScale <= 1.01
          ? { x: 0, y: 0 }
          : clampOffset(rawX, rawY, nextScale, stageRef.current);
        scaleRef.current = nextScale;
        offsetRef.current = clampedOff;
        setScale(nextScale);
        setOffset(clampedOff);
        return;
      }

      if (event.touches.length === 1 && panRef.current && panRef.current.source === 'touch') {
        event.preventDefault();
        const t = event.touches[0];
        const dx = t.clientX - panRef.current.startX;
        const dy = t.clientY - panRef.current.startY;
        if (Math.hypot(dx, dy) > 4) {
          panRef.current.moved = true;
          suppressBackdropClickRef.current = true;
        }
        const clampedOff = clampOffset(
          panRef.current.offset0.x + dx,
          panRef.current.offset0.y + dy,
          scaleRef.current,
          stageRef.current,
        );
        offsetRef.current = clampedOff;
        setOffset(clampedOff);
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      if (isUiTarget(event.target)) return;

      // Transition smoothly from 2-finger pinch to 1-finger pan without jumping
      if (pinchRef.current && event.touches.length === 1) {
        pinchRef.current = null;
        if (scaleRef.current > 1.01) {
          const t = event.touches[0];
          panRef.current = {
            startX: t.clientX,
            startY: t.clientY,
            offset0: { ...offsetRef.current },
            moved: true,
            source: 'touch',
          };
        } else {
          panRef.current = null;
        }
        return;
      }

      if (event.touches.length === 0) {
        const wasPinching = Boolean(pinchRef.current);
        const wasDragging = Boolean(panRef.current?.moved);
        pinchRef.current = null;
        panRef.current = null;
        setGesturing(false);

        if (scaleRef.current < 1) {
          resetView();
          return;
        }

        // Handle double-tap on the image to zoom in/out on touch devices
        if (!wasPinching && !wasDragging && event.changedTouches.length === 1) {
          const target = event.target as HTMLElement | null;
          if (target?.closest('.lightbox-stage')) {
            const t = event.changedTouches[0];
            const now = performance.now();
            const prev = lastTapRef.current;
            if (prev && now - prev.at < 300 && Math.hypot(t.clientX - prev.x, t.clientY - prev.y) < 36) {
              lastTapRef.current = null;
              event.preventDefault();
              if (scaleRef.current > 1.05) {
                resetView();
              } else {
                const targetScale = 2.2;
                const cx = window.innerWidth / 2;
                const cy = window.innerHeight / 2;
                const focalX = t.clientX - cx;
                const focalY = t.clientY - cy;
                applyScale(targetScale, {
                  x: -focalX * (targetScale - 1),
                  y: -focalY * (targetScale - 1),
                });
              }
            } else {
              lastTapRef.current = { at: now, x: t.clientX, y: t.clientY };
            }
          }
        }

        if (wasPinching || wasDragging) {
          window.setTimeout(() => {
            suppressBackdropClickRef.current = false;
          }, 80);
        }
      }
    };

    root.addEventListener('touchstart', onTouchStart, { passive: false });
    root.addEventListener('touchmove', onTouchMove, { passive: false });
    root.addEventListener('touchend', onTouchEnd, { passive: false });
    root.addEventListener('touchcancel', onTouchEnd, { passive: false });
    return () => {
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [assetId, applyScale, resetView]);

  if (!assetId) return null;

  const canEditCaption = Boolean(imageMeta) && !readMode && !demoMode;
  const saveCaption = () => {
    if (!imageMeta) return;
    const patch = updateImageCaptionInBlock(imageMeta.block, imageMeta.assetId, captionDraft);
    if (patch) {
      updateBlock(imageMeta.block.id, patch);
    }
    setEditingCaption(false);
  };

  const isTouchPrimary = isCapacitorRuntime()
    || (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);

  const handleStageMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || scaleRef.current <= 1.01) return;
    event.preventDefault();
    event.stopPropagation();
    panRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      offset0: { ...offsetRef.current },
      moved: false,
      source: 'mouse',
    };
    setGesturing(true);

    const onMove = (moveEvent: MouseEvent) => {
      if (!panRef.current || panRef.current.source !== 'mouse') return;
      const dx = moveEvent.clientX - panRef.current.startX;
      const dy = moveEvent.clientY - panRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        panRef.current.moved = true;
        suppressBackdropClickRef.current = true;
      }
      const clampedOff = clampOffset(
        panRef.current.offset0.x + dx,
        panRef.current.offset0.y + dy,
        scaleRef.current,
        stageRef.current,
      );
      offsetRef.current = clampedOff;
      setOffset(clampedOff);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const wasDragging = Boolean(panRef.current?.moved);
      panRef.current = null;
      setGesturing(false);
      if (wasDragging) {
        window.setTimeout(() => {
          suppressBackdropClickRef.current = false;
        }, 80);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      ref={rootRef}
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="图片放大查看"
      onClick={(event) => {
        if (suppressBackdropClickRef.current) return;
        if (event.target === event.currentTarget) closeLightbox();
      }}
      onWheel={(event) => {
        event.preventDefault();
        const delta = event.deltaY < 0 ? 0.15 : -0.15;
        applyScale(scaleRef.current + delta);
      }}
    >
      <button
        type="button"
        className="lightbox-close"
        onClick={(event) => {
          event.stopPropagation();
          closeLightbox();
        }}
        title="关闭 (Esc)"
        aria-label="关闭图片预览"
      >
        <FluentIcon icon={Dismiss24Regular} size={18} />
      </button>

      {url && (
        <div
          ref={stageRef}
          className={`lightbox-stage${gesturing ? ' is-gesturing' : ''}${scale > 1.01 ? ' is-pannable' : ''}`}
          style={{
            transform: gesturing
              ? `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`
              : `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          }}
          onMouseDown={handleStageMouseDown}
          onClick={(event) => event.stopPropagation()}
        >
          <img
            className="lightbox-image"
            src={url}
            alt={imageMeta?.caption || '图片预览'}
            draggable={false}
            onContextMenu={(event) => {
              if (isTouchPrimary) return;
              event.preventDefault();
              event.stopPropagation();
              setCtxMenu({ x: event.clientX, y: event.clientY });
            }}
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (scaleRef.current > 1.05) {
                resetView();
              } else {
                applyScale(2);
              }
            }}
          />
          {searchOpen && searchQuery.trim() && imageMeta?.ocrBoxes?.length ? (() => {
            const hits = matchOcrBoxes(imageMeta.ocrBoxes, searchQuery, imageMeta.crop);
            if (hits.length === 0) return null;
            const currentMatch = searchPageMatches.length > 0
              ? searchPageMatches[((searchMatchIndex % searchPageMatches.length) + searchPageMatches.length) % searchPageMatches.length]
              : null;
            const activeHitIdx = currentMatch?.assetId === assetId && currentMatch.assetHitIndex !== undefined
              ? currentMatch.assetHitIndex
              : 0;
            return (
              <div className="image-ocr-highlight-layer" aria-hidden="true">
                {hits.map((rect, idx) => (
                  <span
                    key={`${idx}-${rect.x}-${rect.y}`}
                    className="image-ocr-hit"
                    data-ocr-active={idx === activeHitIdx ? 'true' : undefined}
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
          })() : null}
        </div>
      )}

      {!isTouchPrimary && !(typeof document !== 'undefined' && document.querySelector('.mobile-app-shell')) && (
        <div
          className="lightbox-hud"
          onClick={(event) => event.stopPropagation()}
        >
          <button type="button" onClick={() => applyScale(scaleRef.current - 0.25)} title="缩小 (-)">－</button>
          <button type="button" onClick={resetView} title="重置为 100% (0)">{Math.round(scale * 100)}%</button>
          <button type="button" onClick={() => applyScale(scaleRef.current + 0.25)} title="放大 (+)">＋</button>
          {canEditCaption && (
            editingCaption ? (
              <input
                type="text"
                className="lightbox-caption-input"
                aria-label="编辑图片备注"
                placeholder="输入图片备注，回车保存…"
                value={captionDraft}
                autoFocus
                onChange={(e) => setCaptionDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    saveCaption();
                  }
                }}
                onBlur={saveCaption}
              />
            ) : (
              <button
                type="button"
                className="lightbox-caption-trigger"
                title="点击添加或修改图片备注（支持全文搜索）"
                onClick={() => setEditingCaption(true)}
              >
                <FluentIcon icon={Edit24Regular} size={13} />
                <span>{imageMeta?.caption?.trim() || '添加备注'}</span>
              </button>
            )
          )}
          <button
            type="button"
            className="lightbox-caption-trigger"
            title="复制原图到剪贴板 (Ctrl+C)"
            aria-label="复制原图"
            onClick={() => {
              if (!assetId) return;
              void copyImageAssetToClipboard(assetId).then(
                (ok) => useStore.getState().notify(ok ? '已复制原图到剪贴板' : '复制原图失败'),
                () => useStore.getState().notify('复制原图失败'),
              );
            }}
          >
            <FluentIcon icon={Copy24Regular} size={13} />
            <span>复制原图</span>
          </button>
          <button
            type="button"
            className="lightbox-caption-trigger"
            title="图片另存为…"
            aria-label="图片另存为"
            onClick={() => {
              if (!assetId) return;
              void saveImageAs({
                assetId,
                caption: imageMeta?.caption,
                crop: imageMeta?.crop,
              });
            }}
          >
            <FluentIcon icon={Save24Regular} size={13} />
            <span>另存为</span>
          </button>
          <span className="lightbox-hud-tip">
            Ctrl+C 复制原图 · 滚轮缩放 · 拖动平移 · 点击空白处关闭
          </span>
        </div>
      )}
      {ctxMenu && assetId && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          label="图片操作"
          onClose={() => setCtxMenu(null)}
        >
          <button
            className="menu-item"
            onClick={() => {
              setCtxMenu(null);
              void copyImageAssetToClipboard(assetId).then(
                (ok) => useStore.getState().notify(ok ? '已复制原图到剪贴板' : '复制原图失败'),
                () => useStore.getState().notify('复制原图失败'),
              );
            }}
          >
            <FluentIcon icon={Copy24Regular} size={14} /> 复制原图
          </button>
          <button
            className="menu-item"
            onClick={() => {
              setCtxMenu(null);
              void saveImageAs({
                assetId,
                caption: imageMeta?.caption,
                crop: imageMeta?.crop,
              });
            }}
          >
            <FluentIcon icon={Save24Regular} size={14} /> 图片另存为…
          </button>
        </ContextMenu>
      )}
    </div>
  );
}
