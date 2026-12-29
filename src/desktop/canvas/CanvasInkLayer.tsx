import { memo, useEffect, useRef, useState } from 'react';
import { Copy24Regular, Delete24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { renderInkStrokeElement } from '../../features/blocks/InkBlock';
import { getDrawToolCursor, INK_COLORS } from '../../inkCursors';
import {
  findAnchorBlockForStroke,
  hitStroke,
  scaleStroke,
  strokeInsideLasso,
  strokesBoundingBox,
  translateStroke,
} from '../../inkGeometry';
import { PAGE_TITLE_BAND } from '../../types';
import type { Block, InkStroke, Page } from '../../types';

type HandleKind = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const RESIZE_HANDLES: { kind: HandleKind; cursor: string }[] = [
  { kind: 'nw', cursor: 'nwse-resize' },
  { kind: 'n', cursor: 'ns-resize' },
  { kind: 'ne', cursor: 'nesw-resize' },
  { kind: 'e', cursor: 'ew-resize' },
  { kind: 'se', cursor: 'nwse-resize' },
  { kind: 's', cursor: 'ns-resize' },
  { kind: 'sw', cursor: 'nesw-resize' },
  { kind: 'w', cursor: 'ew-resize' },
];

interface CanvasInkLayerProps {
  page: Page;
  blocks: readonly Block[];
  canvasWidth: number;
  canvasHeight: number;
  inlineHistoryActive: boolean;
  historyOverlayStrokes?: readonly InkStroke[];
  pageLocked: boolean;
  selectedIndices: number[];
  onSelectIndices: React.Dispatch<React.SetStateAction<number[]>>;
}

export const CanvasInkLayer = memo(function CanvasInkLayer({
  page,
  blocks,
  canvasWidth,
  canvasHeight,
  inlineHistoryActive,
  historyOverlayStrokes,
  pageLocked,
  selectedIndices,
  onSelectIndices,
}: CanvasInkLayerProps) {
  const drawMode = useStore((s) => s.drawMode);
  const drawTool = useStore((s) => s.drawTool);
  const drawColor = useStore((s) => s.drawColor);
  const drawWidth = useStore((s) => s.drawWidth);
  const demoMode = useStore((s) => s.demoMode);
  const addPageOverlayStroke = useStore((s) => s.addPageOverlayStroke);
  const updatePageOverlayStrokes = useStore((s) => s.updatePageOverlayStrokes);

  const svgRef = useRef<SVGSVGElement>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => pointerCleanupRef.current?.(), []);
  const [draftStroke, setDraftStroke] = useState<InkStroke | null>(null);
  const [lassoPoly, setLassoPoly] = useState<[number, number][] | null>(null);

  const attachWindowPointerSession = (onMove: (e: PointerEvent) => void, onEnd: () => void, onCancelExtra?: () => void) => {
    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (pointerCleanupRef.current === cancel) pointerCleanupRef.current = null;
    };
    const cancel = () => {
      detach();
      onCancelExtra?.();
    };
    const onUp = () => {
      detach();
      onEnd();
    };
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = cancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const strokes: readonly InkStroke[] = inlineHistoryActive
    ? (historyOverlayStrokes ?? [])
    : (page.overlayStrokes ?? []);
  const overlayHeight = Math.max(400, canvasHeight - PAGE_TITLE_BAND);
  const canEditOverlay = !inlineHistoryActive && !pageLocked && !demoMode;
  const overlayActive = drawMode && canEditOverlay;

  const validSelected = selectedIndices.filter((i) => i >= 0 && i < strokes.length);
  const selectionBox = canEditOverlay ? strokesBoundingBox(strokes, validSelected) : null;

  const toOverlayPoint = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const scale = useStore.getState().zoom || 1;
    return [
      Math.max(0, Math.round(((clientX - rect.left) / scale) * 10) / 10),
      Math.max(0, Math.round(((clientY - rect.top) / scale) * 10) / 10),
    ];
  };

  const startMoveSelection = (clientX: number, clientY: number, indicesToMove: number[]) => {
    const startPt = toOverlayPoint(clientX, clientY);
    if (!startPt || indicesToMove.length === 0) return;
    const originStrokes = [...strokes];
    const pickedSet = new Set(indicesToMove);
    let moved = false;
    let latestStrokes = originStrokes;
    let moveFrame: number | null = null;
    let pendingCur: [number, number] | null = null;

    const flushMove = () => {
      moveFrame = null;
      if (!pendingCur) return;
      const dx = pendingCur[0] - startPt[0];
      const dy = pendingCur[1] - startPt[1];
      if (!moved) {
        if (Math.hypot(dx, dy) < 2) return;
        moved = true;
        useStore.getState().pushSnapshot('layout');
      }
      latestStrokes = originStrokes.map((s, idx) => (pickedSet.has(idx) ? translateStroke(s, dx, dy) : s));
      updatePageOverlayStrokes(page.id, latestStrokes, { history: false });
    };

    const onMove = (move: PointerEvent) => {
      const cur = toOverlayPoint(move.clientX, move.clientY);
      if (!cur) return;
      pendingCur = cur;
      if (moveFrame === null) moveFrame = window.requestAnimationFrame(flushMove);
    };

    attachWindowPointerSession(
      onMove,
      () => {
        if (moveFrame !== null) {
          window.cancelAnimationFrame(moveFrame);
          flushMove();
        }
        if (moved) {
          const reanchored = latestStrokes.map((s, idx) => {
            if (!pickedSet.has(idx)) return s;
            const nextAnchor = findAnchorBlockForStroke(s, blocks);
            if (nextAnchor) return { ...s, anchorBlockId: nextAnchor };
            const { anchorBlockId: _removed, ...rest } = s;
            return rest;
          });
          updatePageOverlayStrokes(page.id, reanchored, { history: false });
        }
      },
      () => {
        if (moveFrame !== null) {
          window.cancelAnimationFrame(moveFrame);
          moveFrame = null;
        }
      },
    );
  };

  const startResizeSelection = (event: React.PointerEvent<HTMLDivElement>, handle: HandleKind) => {
    if (!selectionBox || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const startPt = toOverlayPoint(event.clientX, event.clientY);
    if (!startPt) return;

    const originBox = { ...selectionBox };
    const originStrokes = [...strokes];
    const pickedSet = new Set(validSelected);
    let moved = false;
    let latestStrokes = originStrokes;
    let resizeFrame: number | null = null;
    let pendingCur: [number, number] | null = null;
    let pendingShift = false;

    const flushResize = () => {
      resizeFrame = null;
      if (!pendingCur) return;
      const dx = pendingCur[0] - startPt[0];
      const dy = pendingCur[1] - startPt[1];
      if (!moved) {
        if (Math.hypot(dx, dy) < 2) return;
        moved = true;
        useStore.getState().pushSnapshot('layout');
      }

      const affectsLeft = handle === 'nw' || handle === 'w' || handle === 'sw';
      const affectsRight = handle === 'ne' || handle === 'e' || handle === 'se';
      const affectsTop = handle === 'nw' || handle === 'n' || handle === 'ne';
      const affectsBottom = handle === 'sw' || handle === 's' || handle === 'se';

      const originX = affectsLeft ? originBox.x + originBox.w : originBox.x;
      const originY = affectsTop ? originBox.y + originBox.h : originBox.y;

      let nextW = originBox.w;
      let nextH = originBox.h;
      if (affectsRight) nextW = Math.max(16, originBox.w + dx);
      if (affectsLeft) nextW = Math.max(16, originBox.w - dx);
      if (affectsBottom) nextH = Math.max(16, originBox.h + dy);
      if (affectsTop) nextH = Math.max(16, originBox.h - dy);

      let sx = affectsLeft || affectsRight ? nextW / originBox.w : 1;
      let sy = affectsTop || affectsBottom ? nextH / originBox.h : 1;

      if (pendingShift && (affectsLeft || affectsRight) && (affectsTop || affectsBottom)) {
        const uniform = Math.max(sx, sy);
        sx = uniform;
        sy = uniform;
      }

      latestStrokes = originStrokes.map((s, idx) =>
        pickedSet.has(idx) ? scaleStroke(s, originX, originY, sx, sy) : s,
      );
      updatePageOverlayStrokes(page.id, latestStrokes, { history: false });
    };

    const onMove = (move: PointerEvent) => {
      const cur = toOverlayPoint(move.clientX, move.clientY);
      if (!cur) return;
      pendingCur = cur;
      pendingShift = move.shiftKey;
      if (resizeFrame === null) resizeFrame = window.requestAnimationFrame(flushResize);
    };

    attachWindowPointerSession(
      onMove,
      () => {
        if (resizeFrame !== null) {
          window.cancelAnimationFrame(resizeFrame);
          flushResize();
        }
        if (moved) {
          const reanchored = latestStrokes.map((s, idx) => {
            if (!pickedSet.has(idx)) return s;
            const nextAnchor = findAnchorBlockForStroke(s, blocks);
            if (nextAnchor) return { ...s, anchorBlockId: nextAnchor };
            const { anchorBlockId: _removed, ...rest } = s;
            return rest;
          });
          updatePageOverlayStrokes(page.id, reanchored, { history: false });
        }
      },
      () => {
        if (resizeFrame !== null) {
          window.cancelAnimationFrame(resizeFrame);
          resizeFrame = null;
        }
      },
    );
  };

  const onOverlayPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!overlayActive || event.button !== 0) return;
    const pt = toOverlayPoint(event.clientX, event.clientY);
    if (!pt) return;
    event.stopPropagation();
    event.preventDefault();

    if (drawTool === 'lasso') {
      if (
        selectionBox
        && pt[0] >= selectionBox.x && pt[0] <= selectionBox.x + selectionBox.w
        && pt[1] >= selectionBox.y && pt[1] <= selectionBox.y + selectionBox.h
      ) {
        startMoveSelection(event.clientX, event.clientY, validSelected);
        return;
      }
      const poly: [number, number][] = [pt];
      let lassoFrame: number | null = null;
      onSelectIndices([]);
      setLassoPoly([pt]);
      const onMove = (move: PointerEvent) => {
        const cur = toOverlayPoint(move.clientX, move.clientY);
        if (!cur) return;
        poly.push(cur);
        if (lassoFrame === null) {
          lassoFrame = window.requestAnimationFrame(() => {
            lassoFrame = null;
            setLassoPoly([...poly]);
          });
        }
      };
      attachWindowPointerSession(
        onMove,
        () => {
          if (lassoFrame !== null) {
            window.cancelAnimationFrame(lassoFrame);
            lassoFrame = null;
          }
          setLassoPoly(null);
          const hits: number[] = [];
          strokes.forEach((s, idx) => {
            if (strokeInsideLasso(s, poly)) hits.push(idx);
          });
          onSelectIndices(hits);
        },
        () => {
          if (lassoFrame !== null) {
            window.cancelAnimationFrame(lassoFrame);
            lassoFrame = null;
          }
          setLassoPoly(null);
        },
      );
      return;
    }

    onSelectIndices([]);

    if (drawTool === 'eraser') {
      let current = [...strokes];
      const eraseAt = (px: number, py: number) => {
        const next = current.filter((s) => !hitStroke(s, px, py));
        if (next.length !== current.length) {
          current = next;
          updatePageOverlayStrokes(page.id, current);
        }
      };
      eraseAt(pt[0], pt[1]);
      const onMove = (move: PointerEvent) => {
        const cur = toOverlayPoint(move.clientX, move.clientY);
        if (cur) eraseAt(cur[0], cur[1]);
      };
      attachWindowPointerSession(onMove, () => {});
      return;
    }

    const p0 = event.pressure > 0 ? event.pressure : 0.5;
    const points: [number, number][] = [pt];
    const pressures: number[] | undefined = drawTool === 'pen' ? [p0] : undefined;
    const buildWorking = (): InkStroke => ({
      tool: drawTool,
      color: drawColor,
      width: drawWidth,
      points: [...points],
      ...(pressures ? { pressures: [...pressures] } : {}),
    });
    let draftFrame: number | null = null;
    setDraftStroke(buildWorking());
    const onMove = (move: PointerEvent) => {
      const cur = toOverlayPoint(move.clientX, move.clientY);
      if (!cur) return;
      if (drawTool === 'pen' || drawTool === 'highlighter') {
        points.push(cur);
        if (pressures) pressures.push(move.pressure > 0 ? move.pressure : 0.5);
      } else if (points.length === 1) {
        points.push(cur);
      } else {
        points[1] = cur;
      }
      if (draftFrame === null) {
        draftFrame = window.requestAnimationFrame(() => {
          draftFrame = null;
          setDraftStroke(buildWorking());
        });
      }
    };
    attachWindowPointerSession(
      onMove,
      () => {
        if (draftFrame !== null) {
          window.cancelAnimationFrame(draftFrame);
          draftFrame = null;
        }
        setDraftStroke(null);
        const working = buildWorking();
        if (working.points.length > 0) {
          const anchorBlockId = findAnchorBlockForStroke(working, blocks);
          addPageOverlayStroke(page.id, anchorBlockId ? { ...working, anchorBlockId } : working);
        }
      },
      () => {
        if (draftFrame !== null) {
          window.cancelAnimationFrame(draftFrame);
          draftFrame = null;
        }
        setDraftStroke(null);
      },
    );
  };

  const recolorSelection = (nextColor: string) => {
    if (validSelected.length === 0) return;
    const picked = new Set(validSelected);
    updatePageOverlayStrokes(
      page.id,
      strokes.map((s, idx) => (picked.has(idx) ? { ...s, color: nextColor } : s)),
    );
  };

  const rewidthSelection = (nextWidth: number) => {
    if (validSelected.length === 0) return;
    const picked = new Set(validSelected);
    updatePageOverlayStrokes(
      page.id,
      strokes.map((s, idx) => (picked.has(idx) ? { ...s, width: nextWidth } : s)),
    );
  };

  const duplicateSelection = () => {
    if (validSelected.length === 0) return;
    const copies = validSelected.map((idx) => translateStroke(strokes[idx], 18, 18));
    const startIdx = strokes.length;
    updatePageOverlayStrokes(page.id, [...strokes, ...copies]);
    onSelectIndices(copies.map((_, i) => startIdx + i));
  };

  const deleteSelectedStrokes = () => {
    if (validSelected.length === 0) return;
    const picked = new Set(validSelected);
    onSelectIndices([]);
    updatePageOverlayStrokes(
      page.id,
      strokes.filter((_, idx) => !picked.has(idx)),
    );
  };

  if (!overlayActive && strokes.length === 0 && !draftStroke) return null;

  return (
    <>
      <svg
        ref={svgRef}
        className={`canvas-ink-overlay ${overlayActive ? 'is-drawing' : ''} ${drawTool === 'eraser' ? 'is-eraser' : ''}`}
        style={{
          top: PAGE_TITLE_BAND,
          width: canvasWidth,
          height: overlayHeight,
          cursor: overlayActive ? getDrawToolCursor(drawTool, drawColor, drawWidth) : undefined,
        }}
        viewBox={`0 0 ${canvasWidth} ${overlayHeight}`}
        onPointerDown={onOverlayPointerDown}
      >
        {strokes.map((s, idx) => {
          const hitElement = !overlayActive && canEditOverlay
            ? renderInkStrokeElement(
                { ...s, tool: s.tool, color: 'transparent', width: Math.max(14, s.width + 10) },
                `hit-${idx}`,
              )
            : null;
          return (
            <g
              key={idx}
              className={!overlayActive && canEditOverlay ? 'ink-stroke-selectable' : undefined}
              onPointerDown={(event) => {
                if (overlayActive || !canEditOverlay || event.button !== 0) return;
                event.stopPropagation();
                event.preventDefault();
                useStore.getState().clearSelection();
                if (event.shiftKey) {
                  onSelectIndices((prev) =>
                    prev.includes(idx) ? prev.filter((i) => i !== idx) : [...prev, idx],
                  );
                  return;
                }
                const nextSelection = validSelected.includes(idx) ? validSelected : [idx];
                onSelectIndices(nextSelection);
                startMoveSelection(event.clientX, event.clientY, nextSelection);
              }}
            >
              {renderInkStrokeElement(s, `vis-${idx}`)}
              {hitElement && (
                <g style={{ pointerEvents: 'stroke', cursor: 'move' }}>
                  {hitElement}
                </g>
              )}
            </g>
          );
        })}
        {draftStroke && renderInkStrokeElement(draftStroke, 'overlay-draft')}
        {lassoPoly && lassoPoly.length > 1 && (
          <polygon
            points={lassoPoly.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}
            fill="rgba(0, 103, 192, 0.08)"
            stroke="var(--accent)"
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
        )}
      </svg>

      {selectionBox && (
        <>
          <div
            className="ink-selection-box"
            role="region"
            aria-label="已选绘图笔迹"
            style={{
              left: selectionBox.x,
              top: selectionBox.y + PAGE_TITLE_BAND,
              width: selectionBox.w,
              height: selectionBox.h,
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              event.preventDefault();
              startMoveSelection(event.clientX, event.clientY, validSelected);
            }}
          >
            {RESIZE_HANDLES.map((h) => (
              <div
                key={h.kind}
                className={`ink-resize-dot is-${h.kind}`}
                style={{ cursor: h.cursor }}
                aria-label={`缩放墨迹 ${h.kind}`}
                onPointerDown={(event) => startResizeSelection(event, h.kind)}
              />
            ))}
          </div>

          <div
            className="ink-selection-actions"
            aria-label="所选墨迹操作"
            style={{
              left: selectionBox.x + selectionBox.w / 2,
              top: Math.max(4, selectionBox.y + PAGE_TITLE_BAND - 38),
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className="selection-count">{validSelected.length} 笔</span>
            {INK_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className="ink-color-dot"
                style={{ background: c }}
                title={`修改颜色 ${c}`}
                aria-label={`修改选中墨迹颜色 ${c}`}
                onClick={() => recolorSelection(c)}
              />
            ))}
            <span className="ink-sep" />
            <input
              type="range"
              className="ink-width-slider is-compact"
              min={1}
              max={20}
              step={1}
              value={Math.max(1, Math.min(20, Math.round(strokes[validSelected[0]]?.width ?? drawWidth)))}
              aria-label="修改选中墨迹线宽"
              title="拖动调整选中墨迹粗细"
              onChange={(e) => rewidthSelection(Number(e.target.value))}
            />
            <span className="ink-sep" />
            <button
              type="button"
              title="创建墨迹副本"
              aria-label="创建墨迹副本"
              onClick={duplicateSelection}
            >
              <FluentIcon icon={Copy24Regular} size={13} />
            </button>
            <button
              type="button"
              className="danger"
              title="删除所选墨迹 (Delete)"
              aria-label="删除所选墨迹"
              onClick={deleteSelectedStrokes}
            >
              <FluentIcon icon={Delete24Regular} size={13} />
            </button>
          </div>
        </>
      )}
    </>
  );
});
