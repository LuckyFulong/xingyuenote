import { useMemo, useRef, useState } from 'react';
import { Dismiss24Regular, FullScreenMaximize24Regular } from '@fluentui/react-icons';
import { blockToText } from '../blocks';
import { computeBezierConnector, getAnchorPoint, getSideNormal, type BlockRect } from '../connectorGeometry';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { normalizeCustomBlockBg, type Block, type BlockConnector } from '../types';

interface MobileConnectorsPreviewCardProps {
  blocks: Block[];
  connectors?: BlockConnector[];
  onJumpToBlock?: (blockId: string) => void;
}

function summarizeNodeLabel(block: Block): string {
  if (block.type === 'image') return '[图片]';
  if (block.type === 'table') return '[表格]';
  if (block.type === 'ink') return '[手绘]';
  if (block.type === 'attachment') return block.attachment?.name || '[附件]';
  const raw = blockToText(block).replace(/\s+/g, ' ').trim();
  if (!raw) return '空白卡片';
  return raw.length > 18 ? `${raw.slice(0, 17)}…` : raw;
}

function nodeFillColor(bg: Block['bg']): string {
  const custom = normalizeCustomBlockBg(bg);
  if (custom) {
    return `color-mix(in srgb, ${custom} 34%, var(--mobile-surface, #ffffff))`;
  }
  switch (bg) {
    case 'accent':
      return 'var(--block-accent, #eff6ff)';
    case 'note':
      return 'var(--block-note, #fefce8)';
    case 'mint':
      return 'var(--block-mint, #ecfdf5)';
    case 'warn':
      return 'var(--block-warn, #fff7ed)';
    default:
      return 'var(--mobile-surface, #ffffff)';
  }
}

function clampScale(value: number): number {
  return Math.max(0.5, Math.min(3, +value.toFixed(2)));
}

export function MobileConnectorsPreviewCard({
  blocks,
  connectors,
  onJumpToBlock,
}: MobileConnectorsPreviewCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gestureRef = useRef<{
    mode: 'pan' | 'pinch' | null;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
    startDist: number;
    startScale: number;
    moved: boolean;
  }>({
    mode: null,
    startX: 0,
    startY: 0,
    originPanX: 0,
    originPanY: 0,
    startDist: 0,
    startScale: 1,
    moved: false,
  });

  const graph = useMemo(() => {
    if (!connectors?.length) return null;
    const blockMap = new Map<string, Block>();
    for (const b of blocks) blockMap.set(b.id, b);

    const validConnectors = connectors.filter(
      (c) => blockMap.has(c.fromBlockId) && blockMap.has(c.toBlockId),
    );
    if (validConnectors.length === 0) return null;

    const involvedIds = new Set<string>();
    for (const c of validConnectors) {
      involvedIds.add(c.fromBlockId);
      involvedIds.add(c.toBlockId);
    }

    const rects: (BlockRect & { label: string; bg: Block['bg'] })[] = [];
    const rectById = new Map<string, BlockRect>();
    for (const id of involvedIds) {
      const b = blockMap.get(id)!;
      const r: BlockRect = {
        id: b.id,
        x: b.x,
        y: b.y,
        width: Math.max(140, b.width),
        height: Math.max(54, Math.min(180, b.height ?? 78)),
      };
      rectById.set(b.id, r);
      rects.push({ ...r, label: summarizeNodeLabel(b), bg: b.bg });
    }

    const boundXs: number[] = [];
    const boundYs: number[] = [];
    for (const r of rects) {
      boundXs.push(r.x, r.x + r.width);
      boundYs.push(r.y, r.y + r.height);
    }

    const edges = validConnectors.map((c) => {
      const fromRect = rectById.get(c.fromBlockId)!;
      const toRect = rectById.get(c.toBlockId)!;
      const fromPt = getAnchorPoint(fromRect, c.fromSide);
      const toPt = getAnchorPoint(toRect, c.toSide);
      const geo = computeBezierConnector(fromPt, c.fromSide, toPt, c.toSide, {
        startArrow: Boolean(c.startArrow),
        endArrow: c.endArrow !== false,
      });
      // Include Bezier control-point hull & midpoint so arching curves never clip at SVG edges
      const n1 = getSideNormal(c.fromSide);
      const n2 = getSideNormal(c.toSide);
      const dist = Math.hypot(toPt.x - fromPt.x, toPt.y - fromPt.y);
      const offset = Math.max(36, Math.min(180, dist * 0.42));
      boundXs.push(
        fromPt.x,
        toPt.x,
        geo.midPt.x,
        fromPt.x + n1.dx * offset * 0.75,
        toPt.x + n2.dx * offset * 0.75,
      );
      boundYs.push(
        fromPt.y,
        toPt.y,
        geo.midPt.y,
        fromPt.y + n1.dy * offset * 0.75,
        toPt.y + n2.dy * offset * 0.75,
      );
      return { connector: c, geo };
    });

    const pad = 44;
    const minX = Math.min(...boundXs) - pad;
    const minY = Math.min(...boundYs) - pad;
    const maxX = Math.max(...boundXs) + pad;
    const maxY = Math.max(...boundYs) + pad;
    const width = Math.max(240, maxX - minX);
    const height = Math.max(160, maxY - minY);

    return {
      rects,
      edges,
      viewBox: `${minX} ${minY} ${width} ${height}`,
      width,
      height,
    };
  }, [blocks, connectors]);

  if (!graph) return null;

  const resetView = () => {
    setZoomScale(1);
    setPan({ x: 0, y: 0 });
  };

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pts = Array.from(pointersRef.current.values());
    if (pts.length === 1) {
      gestureRef.current = {
        mode: 'pan',
        startX: pts[0].x,
        startY: pts[0].y,
        originPanX: pan.x,
        originPanY: pan.y,
        startDist: 0,
        startScale: zoomScale,
        moved: false,
      };
    } else if (pts.length >= 2) {
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      gestureRef.current = {
        mode: 'pinch',
        startX: midX,
        startY: midY,
        originPanX: pan.x,
        originPanY: pan.y,
        startDist: dist,
        startScale: zoomScale,
        moved: true,
      };
    }
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = Array.from(pointersRef.current.values());
    const g = gestureRef.current;

    if (pts.length >= 2 && g.mode === 'pinch') {
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const nextScale = clampScale(g.startScale * (dist / g.startDist));
      setZoomScale(nextScale);
      setPan({
        x: g.originPanX + (midX - g.startX),
        y: g.originPanY + (midY - g.startY),
      });
      return;
    }

    if (pts.length === 1 && g.mode === 'pan') {
      const dx = pts[0].x - g.startX;
      const dy = pts[0].y - g.startY;
      if (Math.hypot(dx, dy) > 5) g.moved = true;
      setPan({
        x: g.originPanX + dx,
        y: g.originPanY + dy,
      });
    }
  };

  const handleViewportPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    const pts = Array.from(pointersRef.current.values());
    if (pts.length === 1) {
      gestureRef.current = {
        mode: 'pan',
        startX: pts[0].x,
        startY: pts[0].y,
        originPanX: pan.x,
        originPanY: pan.y,
        startDist: 0,
        startScale: zoomScale,
        moved: true,
      };
    } else if (pts.length === 0) {
      gestureRef.current.mode = null;
    }
  };

  const renderSvg = (interactiveNodes: boolean) => (
    <svg
      className={interactiveNodes ? 'mobile-connectors-modal-svg' : 'mobile-connectors-svg'}
      viewBox={graph.viewBox}
      preserveAspectRatio="xMidYMid meet"
    >
      {graph.edges.map(({ connector, geo }) => {
        const strokeColor = connector.color || 'var(--mobile-muted, #94a3b8)';
        const showStart = Boolean(connector.startArrow);
        const showEnd = connector.endArrow !== false;
        return (
          <g key={connector.id}>
            <path
              d={geo.path}
              fill="none"
              stroke={strokeColor}
              strokeWidth={2.4}
              strokeDasharray={connector.dashed ? '6 5' : undefined}
              strokeLinecap="round"
            />
            {showStart && <polygon points={geo.startArrowPoints} fill={strokeColor} />}
            {showEnd && <polygon points={geo.endArrowPoints} fill={strokeColor} />}
            {connector.label && (
              <g transform={`translate(${geo.midPt.x}, ${geo.midPt.y})`}>
                <rect
                  x={-Math.min(72, connector.label.length * 6 + 10)}
                  y={-11}
                  width={Math.min(144, connector.label.length * 12 + 20)}
                  height={22}
                  rx={11}
                  fill="var(--mobile-surface, #ffffff)"
                  stroke="var(--mobile-rule, #cbd5e1)"
                  strokeWidth={1}
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={12}
                  fill="var(--mobile-text, #1e293b)"
                >
                  {connector.label.length > 10 ? `${connector.label.slice(0, 9)}…` : connector.label}
                </text>
              </g>
            )}
          </g>
        );
      })}

      {graph.rects.map((node) => (
        <g
          key={node.id}
          className={interactiveNodes ? 'mobile-connectors-node is-tappable' : 'mobile-connectors-node'}
          onClick={
            interactiveNodes
              ? () => {
                  if (gestureRef.current.moved) return;
                  setExpanded(false);
                  onJumpToBlock?.(node.id);
                }
              : undefined
          }
        >
          <rect
            x={node.x}
            y={node.y}
            width={node.width}
            height={node.height}
            rx={10}
            fill={nodeFillColor(node.bg)}
            stroke="var(--mobile-rule, #cbd5e1)"
            strokeWidth={1.6}
          />
          <text
            x={node.x + node.width / 2}
            y={node.y + node.height / 2}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={14}
            fill="var(--mobile-text, #1e293b)"
          >
            {node.label}
          </text>
        </g>
      ))}
    </svg>
  );

  return (
    <>
      <div
        className="mobile-connectors-card"
        role="button"
        tabIndex={0}
        aria-label={`查看思维关系图，共 ${graph.edges.length} 条连线`}
        onClick={() => {
          resetView();
          setExpanded(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            resetView();
            setExpanded(true);
          }
        }}
      >
        <div className="mobile-connectors-header">
          <span className="mobile-connectors-label">
            关系图预览（{graph.rects.length} 个节点 · {graph.edges.length} 条连线，桌面端可编辑）
          </span>
          <span className="mobile-connectors-expand-hint">
            <FluentIcon icon={FullScreenMaximize24Regular} size={14} />
          </span>
        </div>
        {renderSvg(false)}
      </div>

      {expanded && (
        <div
          className="mobile-connectors-modal"
          role="dialog"
          aria-modal="true"
          aria-label="思维关系图预览"
          onClick={() => setExpanded(false)}
        >
          <div className="mobile-connectors-modal-panel" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-connectors-modal-bar">
              <span className="mobile-connectors-modal-title">思维关系图</span>
              <div className="mobile-connectors-modal-actions">
                <button
                  type="button"
                  className="mobile-connectors-zoom-btn"
                  aria-label="缩小"
                  onClick={() => setZoomScale((z) => clampScale(z - 0.25))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="mobile-connectors-zoom-btn"
                  aria-label="重置视图"
                  onClick={resetView}
                >
                  {Math.round(zoomScale * 100)}%
                </button>
                <button
                  type="button"
                  className="mobile-connectors-zoom-btn"
                  aria-label="放大"
                  onClick={() => setZoomScale((z) => clampScale(z + 0.25))}
                >
                  +
                </button>
                <button
                  type="button"
                  className="mobile-connectors-close-btn"
                  aria-label="关闭预览"
                  onClick={() => setExpanded(false)}
                >
                  <FluentIcon icon={Dismiss24Regular} size={18} />
                </button>
              </div>
            </div>
            <div
              className="mobile-connectors-modal-viewport"
              onPointerDown={handleViewportPointerDown}
              onPointerMove={handleViewportPointerMove}
              onPointerUp={handleViewportPointerUp}
              onPointerCancel={handleViewportPointerUp}
            >
              <div
                className="mobile-connectors-modal-stage"
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoomScale})`,
                }}
              >
                {renderSvg(true)}
              </div>
            </div>
            <div className="mobile-connectors-modal-hint">
              单指任意拖动 · 双指缩放 · 点击节点定位正文
            </div>
          </div>
        </div>
      )}
    </>
  );
}
