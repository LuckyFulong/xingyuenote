import { useEffect, useRef, useState } from 'react';
import {
  ArrowUndo24Regular,
  ArrowUpRight24Regular,
  Circle24Regular,
  Delete24Regular,
  Eraser24Regular,
  Highlight24Regular,
  Lasso24Regular,
  Line24Regular,
  Pen24Regular,
  Square24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import {
  arrowHeadPoints,
  hasDynamicPressure,
  hitStroke,
  pressureWidthAt,
  smoothStrokeSvgPath,
  strokeBounds,
  strokeInsideLasso,
  translateStroke,
} from '../../inkGeometry';
import type { Block, InkStroke, InkTool } from '../../types';

import { getDrawToolCursor, INK_COLORS, isPresetInkColor, normalizeHexColor } from '../../inkCursors';
export { INK_COLORS };
export type ActiveInkTool = InkTool | 'lasso' | 'eraser';

export const INK_WIDTHS = [2, 4, 8];

export function renderInkStrokeElement(stroke: InkStroke, key: string | number) {
  const pts = stroke.points;
  if (pts.length === 0) return null;
  const isHighlighter = stroke.tool === 'highlighter';
  const strokeWidth = isHighlighter ? stroke.width * 3.5 : stroke.width;
  const opacity = isHighlighter ? 0.35 : 1;

  if (stroke.tool === 'rect' && pts.length >= 2) {
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    return (
      <rect
        key={key}
        x={Math.min(x0, x1)}
        y={Math.min(y0, y1)}
        width={Math.abs(x1 - x0)}
        height={Math.abs(y1 - y0)}
        fill="none"
        stroke={stroke.color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
        strokeOpacity={opacity}
      />
    );
  }

  if (stroke.tool === 'ellipse' && pts.length >= 2) {
    const [x0, y0] = pts[0];
    const [x1, y1] = pts[pts.length - 1];
    return (
      <ellipse
        key={key}
        cx={(x0 + x1) / 2}
        cy={(y0 + y1) / 2}
        rx={Math.abs(x1 - x0) / 2}
        ry={Math.abs(y1 - y0) / 2}
        fill="none"
        stroke={stroke.color}
        strokeWidth={strokeWidth}
        strokeOpacity={opacity}
      />
    );
  }

  if ((stroke.tool === 'line' || stroke.tool === 'arrow') && pts.length >= 2) {
    const from = pts[0];
    const to = pts[pts.length - 1];
    return (
      <g key={key}>
        <line
          x1={from[0]}
          y1={from[1]}
          x2={to[0]}
          y2={to[1]}
          stroke={stroke.color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeOpacity={opacity}
        />
        {stroke.tool === 'arrow' && Math.hypot(to[0] - from[0], to[1] - from[1]) > 6 && (
          <polyline
            points={arrowHeadPoints(from, to, Math.max(10, strokeWidth * 2.8))}
            fill="none"
            stroke={stroke.color}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeOpacity={opacity}
          />
        )}
      </g>
    );
  }

  if (stroke.tool === 'pen' && hasDynamicPressure(stroke) && stroke.pressures) {
    const pressures = stroke.pressures;
    return (
      <g key={key} strokeOpacity={opacity}>
        {pts.slice(1).map((pt, idx) => {
          const prev = pts[idx];
          const pAvg = (pressures[idx] + pressures[idx + 1]) / 2;
          return (
            <line
              key={idx}
              x1={prev[0]}
              y1={prev[1]}
              x2={pt[0]}
              y2={pt[1]}
              stroke={stroke.color}
              strokeWidth={pressureWidthAt(strokeWidth, pAvg)}
              strokeLinecap="round"
            />
          );
        })}
      </g>
    );
  }

  return (
    <path
      key={key}
      d={smoothStrokeSvgPath(pts)}
      fill="none"
      stroke={stroke.color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeOpacity={opacity}
    />
  );
}

export function InkBlock({ block, selected }: { block: Block; selected: boolean }) {
  const ink = block.ink ?? { width: 480, height: 260, strokes: [] };
  const demoMode = useStore((s) => s.demoMode);
  const readMode = useStore((s) => s.readMode);
  const isReadOnly = demoMode || readMode;
  const updateBlock = useStore((s) => s.updateBlock);
  const svgRef = useRef<SVGSVGElement>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => pointerCleanupRef.current?.(), []);
  const [tool, setTool] = useState<ActiveInkTool>('pen');
  const [color, setColor] = useState('#1b1b1b');
  const [width, setWidth] = useState(3);
  const [draftStroke, setDraftStroke] = useState<InkStroke | null>(null);
  const [lassoPoly, setLassoPoly] = useState<[number, number][] | null>(null);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);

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

  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (demoMode || event.button !== 0) return;
    const svg = svgRef.current;
    if (!svg) return;
    event.stopPropagation();
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = ink.height;
    const rect = svg.getBoundingClientRect();
    const scaleY = rect.height > 0 ? ink.height / rect.height : 1;
    const onMove = (move: PointerEvent) => {
      const nextHeight = Math.max(200, Math.min(1200, Math.round(startHeight + (move.clientY - startY) * scaleY)));
      updateBlock(block.id, { ink: { ...ink, height: nextHeight } }, { history: false });
    };
    attachWindowPointerSession(onMove, () => {});
  };

  const toLocalPoint = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = ((clientX - rect.left) / rect.width) * ink.width;
    const y = ((clientY - rect.top) / rect.height) * ink.height;
    return [Math.max(0, Math.min(ink.width, x)), Math.max(0, Math.min(ink.height, y))];
  };

  const selectionBounds = (() => {
    if (selectedIndices.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const idx of selectedIndices) {
      const s = ink.strokes[idx];
      if (!s) continue;
      const b = strokeBounds(s);
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX - 8, y: minY - 8, w: maxX - minX + 16, h: maxY - minY + 16 };
  })();

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (isReadOnly || event.button !== 0) return;
    const pt = toLocalPoint(event.clientX, event.clientY);
    if (!pt) return;
    event.stopPropagation();
    event.preventDefault();
    useStore.getState().selectBlock(block.id, false);

    if (tool === 'lasso') {
      if (
        selectionBounds
        && pt[0] >= selectionBounds.x
        && pt[0] <= selectionBounds.x + selectionBounds.w
        && pt[1] >= selectionBounds.y
        && pt[1] <= selectionBounds.y + selectionBounds.h
      ) {
        const originStrokes = [...ink.strokes];
        const startPt = pt;
        const pickedSet = new Set(selectedIndices);
        const onMove = (move: PointerEvent) => {
          const cur = toLocalPoint(move.clientX, move.clientY);
          if (!cur) return;
          const dx = cur[0] - startPt[0];
          const dy = cur[1] - startPt[1];
          const nextStrokes = originStrokes.map((s, idx) => (pickedSet.has(idx) ? translateStroke(s, dx, dy) : s));
          updateBlock(block.id, { ink: { ...ink, strokes: nextStrokes } }, { history: false });
        };
        attachWindowPointerSession(onMove, () => {});
        return;
      }

      const poly: [number, number][] = [pt];
      let lassoFrame: number | null = null;
      setSelectedIndices([]);
      setLassoPoly([pt]);
      const onMove = (move: PointerEvent) => {
        const cur = toLocalPoint(move.clientX, move.clientY);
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
          ink.strokes.forEach((s, idx) => {
            if (strokeInsideLasso(s, poly)) hits.push(idx);
          });
          setSelectedIndices(hits);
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

    setSelectedIndices([]);

    if (tool === 'eraser') {
      let currentStrokes = [...ink.strokes];
      const eraseAt = (px: number, py: number) => {
        const next = currentStrokes.filter((s) => !hitStroke(s, px, py));
        if (next.length !== currentStrokes.length) {
          currentStrokes = next;
          updateBlock(block.id, { ink: { ...ink, strokes: currentStrokes } });
        }
      };
      eraseAt(pt[0], pt[1]);
      const onMove = (move: PointerEvent) => {
        const p = toLocalPoint(move.clientX, move.clientY);
        if (p) eraseAt(p[0], p[1]);
      };
      attachWindowPointerSession(onMove, () => {});
      return;
    }

    const p0 = event.pressure > 0 ? event.pressure : 0.5;
    const points: [number, number][] = [pt];
    const pressures: number[] | undefined = tool === 'pen' ? [p0] : undefined;
    const buildWorking = (): InkStroke => ({
      tool,
      color,
      width,
      points: [...points],
      ...(pressures ? { pressures: [...pressures] } : {}),
    });
    let draftFrame: number | null = null;
    setDraftStroke(buildWorking());

    const onMove = (move: PointerEvent) => {
      const p = toLocalPoint(move.clientX, move.clientY);
      if (!p) return;
      if (tool === 'pen' || tool === 'highlighter') {
        points.push(p);
        if (pressures) pressures.push(move.pressure > 0 ? move.pressure : 0.5);
      } else if (points.length === 1) {
        points.push(p);
      } else {
        points[1] = p;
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
        const finalStroke = buildWorking();
        if (finalStroke.points.length > 0) {
          updateBlock(block.id, { ink: { ...ink, strokes: [...ink.strokes, finalStroke] } });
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

  const applyColor = (nextColor: string) => {
    setColor(nextColor);
    if (selectedIndices.length > 0) {
      const picked = new Set(selectedIndices);
      updateBlock(block.id, {
        ink: {
          ...ink,
          strokes: ink.strokes.map((s, idx) => (picked.has(idx) ? { ...s, color: nextColor } : s)),
        },
      });
    }
  };

  const applyWidth = (nextWidth: number) => {
    setWidth(nextWidth);
    if (selectedIndices.length > 0) {
      const picked = new Set(selectedIndices);
      updateBlock(block.id, {
        ink: {
          ...ink,
          strokes: ink.strokes.map((s, idx) => (picked.has(idx) ? { ...s, width: nextWidth } : s)),
        },
      });
    }
  };

  return (
    <div className="ink-block-wrap">
      {selected && !isReadOnly && (
        <div
          className="ink-toolbar"
          contentEditable={false}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {(
            [
              ['pen', '画笔', Pen24Regular],
              ['highlighter', '荧光笔', Highlight24Regular],
              ['line', '直线', Line24Regular],
              ['arrow', '箭头', ArrowUpRight24Regular],
              ['rect', '矩形', Square24Regular],
              ['ellipse', '椭圆', Circle24Regular],
              ['lasso', '套索选择', Lasso24Regular],
              ['eraser', '橡皮擦', Eraser24Regular],
            ] as const
          ).map(([id, label, ToolIcon]) => (
            <button
              key={id}
              type="button"
              className={`ink-tool-btn ${tool === id ? 'is-active' : ''}`}
              title={label}
              aria-label={label}
              aria-pressed={tool === id}
              onClick={() => setTool(id)}
            >
              <FluentIcon icon={ToolIcon} size={14} />
            </button>
          ))}
          <span className="ink-sep" />
          {INK_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`ink-color-dot ${color.toUpperCase() === c.toUpperCase() ? 'is-active' : ''}`}
              style={{ background: c }}
              title={`颜色 ${c}`}
              aria-label={`选择颜色 ${c}`}
              onClick={() => applyColor(c)}
            />
          ))}
          <label
            className={`ink-color-custom-btn is-sm ${!isPresetInkColor(color) ? 'is-active' : ''}`}
            title="自定义颜色"
            aria-label="自定义颜色"
          >
            <input
              type="color"
              className="ink-color-custom-native-hidden"
              value={normalizeHexColor(color) ?? '#2563EB'}
              onChange={(e) => applyColor(e.target.value)}
            />
            <span className="ink-color-custom-dot" style={{ background: color }} />
          </label>
          <span className="ink-sep" />
          <input
            type="range"
            className="ink-width-slider is-compact"
            min={1}
            max={20}
            step={1}
            value={Math.max(1, Math.min(20, Math.round(width)))}
            aria-label="笔迹粗细"
            title={`线宽 ${width}px`}
            onChange={(e) => applyWidth(Number(e.target.value))}
          />
          <span className="ink-width-readout is-compact">{Math.round(width)}px</span>
          <span className="ink-sep" />
          <button
            type="button"
            className="ink-tool-btn"
            title="撤销上一笔"
            aria-label="撤销上一笔"
            disabled={ink.strokes.length === 0}
            onClick={() => updateBlock(block.id, { ink: { ...ink, strokes: ink.strokes.slice(0, -1) } })}
          >
            <FluentIcon icon={ArrowUndo24Regular} size={14} />
          </button>
          <button
            type="button"
            className="ink-tool-btn"
            title={selectedIndices.length > 0 ? '删除套索选中笔迹' : '清空画板'}
            aria-label={selectedIndices.length > 0 ? '删除套索选中笔迹' : '清空画板'}
            disabled={ink.strokes.length === 0}
            onClick={() => {
              if (selectedIndices.length > 0) {
                const picked = new Set(selectedIndices);
                setSelectedIndices([]);
                updateBlock(block.id, { ink: { ...ink, strokes: ink.strokes.filter((_, idx) => !picked.has(idx)) } });
              } else {
                updateBlock(block.id, { ink: { ...ink, strokes: [] } });
              }
            }}
          >
            <FluentIcon icon={Delete24Regular} size={14} />
          </button>
        </div>
      )}
      <svg
        ref={svgRef}
        className={`ink-svg ${tool === 'eraser' ? 'is-eraser' : ''}`}
        viewBox={`0 0 ${ink.width} ${ink.height}`}
        preserveAspectRatio="none"
        style={{
          aspectRatio: `${ink.width} / ${ink.height}`,
          cursor: !isReadOnly ? getDrawToolCursor(tool, color, width) : undefined,
        }}
        onPointerDown={handlePointerDown}
      >
        {ink.strokes.map((s, idx) => renderInkStrokeElement(s, idx))}
        {draftStroke && renderInkStrokeElement(draftStroke, 'draft')}
        {lassoPoly && lassoPoly.length > 1 && (
          <polygon
            points={lassoPoly.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')}
            fill="rgba(0, 103, 192, 0.08)"
            stroke="var(--accent)"
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
        )}
        {selectionBounds && (
          <rect
            x={selectionBounds.x}
            y={selectionBounds.y}
            width={selectionBounds.w}
            height={selectionBounds.h}
            fill="rgba(0, 103, 192, 0.05)"
            stroke="var(--accent)"
            strokeWidth={1.5}
            strokeDasharray="5 3"
            style={{ cursor: 'move' }}
          />
        )}
      </svg>
      {ink.strokes.length === 0 && !draftStroke && (
        <div className="ink-placeholder">在此拖动绘制草图或标注</div>
      )}
      {selected && !isReadOnly && (
        <div
          className="ink-resize-handle"
          contentEditable={false}
          role="separator"
          aria-label="拖动调整手写画布高度"
          title="上下拖动调整画布高度"
          onPointerDown={handleResizePointerDown}
        >
          <span className="ink-resize-pill" />
        </div>
      )}
    </div>
  );
}
