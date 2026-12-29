import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Delete24Regular, Tag24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { isVisuallyEmpty } from '../../editor';
import { useStore } from '../../store';
import { PAGE_TITLE_BAND, type Block, type BlockConnector, type ConnectorSide, type Page } from '../../types';
import {
  CONNECTOR_SIDES,
  computeBezierConnector,
  findNearestBlockAnchor,
  getAnchorPoint,
  inferOppositeSide,
  type BlockRect,
  type Point2D,
  type SnapAnchorMatch,
} from '../../connectorGeometry';
import './CanvasConnectorsLayer.css';

const CONNECTOR_COLORS: { value: string | undefined; label: string; swatch: string }[] = [
  { value: undefined, label: '默认灰', swatch: 'var(--connector-default, #94a3b8)' },
  { value: '#2563eb', label: '蓝色', swatch: '#2563eb' },
  { value: '#2e9e62', label: '绿色', swatch: '#2e9e62' },
  { value: '#d97706', label: '琥珀', swatch: '#d97706' },
  { value: '#dc2626', label: '红色', swatch: '#dc2626' },
  { value: '#7c3aed', label: '紫色', swatch: '#7c3aed' },
];

interface DraftConnectorDrag {
  fromBlockId: string;
  fromSide: ConnectorSide;
  fromPt: Point2D;
  cursorPt: Point2D;
  snapTarget: SnapAnchorMatch | null;
}

interface CanvasConnectorsLayerProps {
  page: Page;
  blocks: Block[];
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  canvasWidth: number;
  canvasHeight: number;
  zoom: number;
  selection: string[];
  inlineHistoryActive: boolean;
  historyConnectors?: readonly BlockConnector[];
  pageLocked: boolean;
  readMode: boolean;
  drawMode: boolean;
}

export function CanvasConnectorsLayer({
  page,
  blocks,
  surfaceRef,
  canvasWidth,
  canvasHeight,
  zoom,
  selection,
  inlineHistoryActive,
  historyConnectors,
  pageLocked,
  readMode,
  drawMode,
}: CanvasConnectorsLayerProps) {
  const demoMode = useStore((s) => s.demoMode);
  const isDraggingBlock = useStore((s) => Boolean(s.dragOrigins));
  const addPageConnector = useStore((s) => s.addPageConnector);
  const updatePageConnector = useStore((s) => s.updatePageConnector);
  const deletePageConnector = useStore((s) => s.deletePageConnector);

  const [measuredRects, setMeasuredRects] = useState<Record<string, { x: number; y: number; width: number; height: number }>>({});
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [selectedConnectorId, setSelectedConnectorId] = useState<string | null>(null);
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState('');
  const [draftDrag, setDraftDrag] = useState<DraftConnectorDrag | null>(null);
  const labelInputRef = useRef<HTMLInputElement>(null);

  const interactive = !inlineHistoryActive && !pageLocked && !readMode && !drawMode && !demoMode;

  const connectors = useMemo(
    () => (inlineHistoryActive ? (historyConnectors ?? []) : (page.connectors ?? [])),
    [inlineHistoryActive, historyConnectors, page.connectors],
  );

  // Reset selected connector when switching pages or when connector disappears
  useEffect(() => {
    setSelectedConnectorId(null);
    setEditingLabelId(null);
  }, [page.id]);

  useEffect(() => {
    if (selectedConnectorId && !connectors.some((c) => c.id === selectedConnectorId)) {
      setSelectedConnectorId(null);
      setEditingLabelId(null);
    }
  }, [connectors, selectedConnectorId]);

  useEffect(() => {
    if (editingLabelId) {
      requestAnimationFrame(() => labelInputRef.current?.focus());
    }
  }, [editingLabelId]);

  // Single DOM geometry source of truth: measure exact offsetLeft/Top/Width/Height synchronously
  // before paint so anchors and Bezier tips align pixel-accurately with rendered card borders.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;

    const measureAll = () => {
      const nodes = surface.querySelectorAll<HTMLElement>('[data-block-id]');
      const next: Record<string, { x: number; y: number; width: number; height: number }> = {};
      nodes.forEach((el) => {
        const id = el.dataset.blockId;
        if (!id) return;
        next[id] = {
          x: el.offsetLeft,
          y: el.offsetTop - PAGE_TITLE_BAND,
          width: Math.max(40, el.offsetWidth),
          height: Math.max(36, el.offsetHeight),
        };
      });
      setMeasuredRects((prev) => {
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (
          prevKeys.length === nextKeys.length
          && nextKeys.every((k) => {
            const a = prev[k];
            const b = next[k];
            return a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
          })
        ) {
          return prev;
        }
        return next;
      });
    };

    measureAll();
    const ro = new ResizeObserver(measureAll);
    const nodes = surface.querySelectorAll<HTMLElement>('[data-block-id]');
    nodes.forEach((el) => ro.observe(el));

    return () => ro.disconnect();
  }, [surfaceRef, blocks]);

  // Track hovered block on the canvas surface; clear immediately on leave (zero linger)
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || !interactive) {
      setHoveredBlockId(null);
      return;
    }

    const handleMove = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.connector-anchor-dot')) return;
      const blockEl = target?.closest<HTMLElement>('[data-block-id]');
      const id = blockEl?.dataset.blockId ?? null;
      setHoveredBlockId((prev) => (prev === id ? prev : id));
    };

    const handleLeave = () => {
      setHoveredBlockId(null);
    };

    surface.addEventListener('pointermove', handleMove);
    surface.addEventListener('pointerleave', handleLeave);
    return () => {
      surface.removeEventListener('pointermove', handleMove);
      surface.removeEventListener('pointerleave', handleLeave);
    };
  }, [surfaceRef, interactive]);

  // Clear connector selection when clicking elsewhere on the canvas or pressing Escape/Delete
  useEffect(() => {
    if (!selectedConnectorId) return;

    const handleDocPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.connector-toolbar, .connector-hit-path, .connector-label-pill')) return;
      setSelectedConnectorId(null);
      setEditingLabelId(null);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedConnectorId(null);
        setEditingLabelId(null);
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && !editingLabelId) {
        const active = document.activeElement;
        if (
          active instanceof HTMLInputElement
          || active instanceof HTMLTextAreaElement
          || (active instanceof HTMLElement && active.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        deletePageConnector(page.id, selectedConnectorId);
        setSelectedConnectorId(null);
      }
    };

    document.addEventListener('pointerdown', handleDocPointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleDocPointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectedConnectorId, editingLabelId, deletePageConnector, page.id]);

  const blockRects = useMemo<BlockRect[]>(() => {
    return blocks.map((b) => {
      const dom = measuredRects[b.id];
      return {
        id: b.id,
        x: dom ? dom.x : b.x,
        y: dom ? dom.y : b.y,
        width: dom ? dom.width : b.width,
        height: dom ? dom.height : (b.height ?? 72),
      };
    });
  }, [blocks, measuredRects]);

  const rectById = useMemo(() => {
    const map = new Map<string, BlockRect>();
    for (const r of blockRects) map.set(r.id, r);
    return map;
  }, [blockRects]);

  const blockById = useMemo(() => {
    const map = new Map<string, Block>();
    for (const b of blocks) map.set(b.id, b);
    return map;
  }, [blocks]);

  const startAnchorDrag = (event: React.PointerEvent, fromBlockId: string, fromSide: ConnectorSide) => {
    if (!interactive || event.button !== 0) return;
    const fromRect = rectById.get(fromBlockId);
    const surface = surfaceRef.current;
    if (!fromRect || !surface) return;

    event.preventDefault();
    event.stopPropagation();
    setSelectedConnectorId(null);
    setEditingLabelId(null);

    const fromPt = getAnchorPoint(fromRect, fromSide);
    const scale = zoom || 1;
    const toCanvasPoint = (clientX: number, clientY: number): Point2D => {
      const rect = surface.getBoundingClientRect();
      return {
        x: Math.max(0, (clientX - rect.left) / scale),
        y: Math.max(0, (clientY - rect.top) / scale - PAGE_TITLE_BAND),
      };
    };

    const initialCursor = toCanvasPoint(event.clientX, event.clientY);
    let latestDrag: DraftConnectorDrag = {
      fromBlockId,
      fromSide,
      fromPt,
      cursorPt: initialCursor,
      snapTarget: null,
    };
    setDraftDrag(latestDrag);

    const handleMove = (moveEvent: PointerEvent) => {
      const cursorPt = toCanvasPoint(moveEvent.clientX, moveEvent.clientY);
      const snapTarget = findNearestBlockAnchor(blockRects, cursorPt, fromBlockId);
      latestDrag = {
        fromBlockId,
        fromSide,
        fromPt,
        cursorPt,
        snapTarget,
      };
      setDraftDrag(latestDrag);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      setDraftDrag(null);

      if (latestDrag.snapTarget) {
        const createdId = addPageConnector(page.id, {
          fromBlockId: latestDrag.fromBlockId,
          fromSide: latestDrag.fromSide,
          toBlockId: latestDrag.snapTarget.blockId,
          toSide: latestDrag.snapTarget.side,
          endArrow: true,
        });
        if (createdId) setSelectedConnectorId(createdId);
        return;
      }

      // Drop onto blank canvas (at least 48px away): auto-create a connected card block!
      const dragDist = Math.hypot(
        latestDrag.cursorPt.x - latestDrag.fromPt.x,
        latestDrag.cursorPt.y - latestDrag.fromPt.y,
      );
      if (dragDist >= 48) {
        const targetSide = inferOppositeSide(latestDrag.fromPt, latestDrag.cursorPt);
        const newWidth = 260;
        const estHeight = 64;
        let nx = latestDrag.cursorPt.x;
        let ny = latestDrag.cursorPt.y;
        if (targetSide === 'left') {
          ny -= estHeight / 2;
        } else if (targetSide === 'right') {
          nx -= newWidth;
          ny -= estHeight / 2;
        } else if (targetSide === 'top') {
          nx -= newWidth / 2;
        } else {
          nx -= newWidth / 2;
          ny -= estHeight;
        }
        const state = useStore.getState();
        const newBlockId = state.addTextBlock(
          page.id,
          Math.max(16, Math.round(nx)),
          Math.max(12, Math.round(ny)),
          '',
          { focus: true, precisePosition: true, width: newWidth },
        );
        if (newBlockId) {
          const srcBlock = blockById.get(latestDrag.fromBlockId);
          if (srcBlock?.bg === 'card') {
            state.updateBlock(newBlockId, { bg: 'card' }, { history: false });
          }
          addPageConnector(page.id, {
            fromBlockId: latestDrag.fromBlockId,
            fromSide: latestDrag.fromSide,
            toBlockId: newBlockId,
            toSide: targetSide,
            endArrow: true,
          });
        }
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  // Which blocks should show their 4-edge anchor dots right now (hidden while dragging a block)
  const anchorBlockIds = useMemo(() => {
    if (!interactive || isDraggingBlock) return [];
    const ids = new Set<string>();
    if (draftDrag) {
      ids.add(draftDrag.fromBlockId);
      if (draftDrag.snapTarget) ids.add(draftDrag.snapTarget.blockId);
    } else {
      if (hoveredBlockId) ids.add(hoveredBlockId);
      if (selection.length === 1) ids.add(selection[0]);
    }
    return Array.from(ids).filter((id) => {
      const blk = blockById.get(id);
      if (!blk) return false;
      if (blk.type === 'text' && isVisuallyEmpty(blk.html)) return false;
      return true;
    });
  }, [interactive, isDraggingBlock, draftDrag, hoveredBlockId, selection, blockById]);

  const renderedConnectors = useMemo(() => {
    const items: { connector: BlockConnector; geo: ReturnType<typeof computeBezierConnector> }[] = [];
    for (const connector of connectors) {
      const fromRect = rectById.get(connector.fromBlockId);
      const toRect = rectById.get(connector.toBlockId);
      if (!fromRect || !toRect) continue;
      const fromPt = getAnchorPoint(fromRect, connector.fromSide);
      const toPt = getAnchorPoint(toRect, connector.toSide);
      const geo = computeBezierConnector(fromPt, connector.fromSide, toPt, connector.toSide, {
        startArrow: Boolean(connector.startArrow),
        endArrow: connector.endArrow !== false,
      });
      items.push({ connector, geo });
    }
    return items;
  }, [connectors, rectById]);

  const draftGeometry = useMemo(() => {
    if (!draftDrag) return null;
    const toPt = draftDrag.snapTarget ? draftDrag.snapTarget.point : draftDrag.cursorPt;
    const toSide = draftDrag.snapTarget
      ? draftDrag.snapTarget.side
      : inferOppositeSide(draftDrag.fromPt, draftDrag.cursorPt);
    return computeBezierConnector(draftDrag.fromPt, draftDrag.fromSide, toPt, toSide, {
      endArrow: true,
    });
  }, [draftDrag]);

  const selectedItem = selectedConnectorId
    ? renderedConnectors.find((item) => item.connector.id === selectedConnectorId) ?? null
    : null;

  const svgHeight = Math.max(200, canvasHeight - PAGE_TITLE_BAND);

  if (renderedConnectors.length === 0 && anchorBlockIds.length === 0 && !draftGeometry) {
    return null;
  }

  const commitLabelEdit = (connectorId: string) => {
    const trimmed = labelDraft.trim();
    updatePageConnector(page.id, connectorId, { label: trimmed || undefined });
    setEditingLabelId(null);
  };

  const cycleArrowMode = (connector: BlockConnector) => {
    const hasStart = Boolean(connector.startArrow);
    const hasEnd = connector.endArrow !== false;
    if (!hasStart && hasEnd) {
      updatePageConnector(page.id, connector.id, { startArrow: true, endArrow: true });
    } else if (hasStart && hasEnd) {
      updatePageConnector(page.id, connector.id, { startArrow: false, endArrow: false });
    } else {
      updatePageConnector(page.id, connector.id, { startArrow: false, endArrow: true });
    }
  };

  return (
    <div
      className="canvas-connectors-layer"
      style={{ top: PAGE_TITLE_BAND, width: canvasWidth, height: svgHeight }}
      aria-label="块间连线层"
    >
      <svg
        className="canvas-connectors-svg"
        width={canvasWidth}
        height={svgHeight}
        viewBox={`0 0 ${canvasWidth} ${svgHeight}`}
      >
        {renderedConnectors.map(({ connector, geo }) => {
          const isSelected = connector.id === selectedConnectorId;
          const strokeColor = connector.color || 'var(--connector-default, #94a3b8)';
          const showStartArrow = Boolean(connector.startArrow);
          const showEndArrow = connector.endArrow !== false;

          return (
            <g
              key={connector.id}
              className={`connector-group${isSelected ? ' is-selected' : ''}`}
            >
              {isSelected && (
                <path
                  d={geo.path}
                  className="connector-selection-halo"
                  fill="none"
                />
              )}
              <path
                d={geo.path}
                className="connector-stroke"
                fill="none"
                stroke={strokeColor}
                strokeWidth={isSelected ? 2.6 : 2}
                strokeDasharray={connector.dashed ? '6 5' : undefined}
                strokeLinecap="round"
              />
              {showStartArrow && (
                <polygon
                  points={geo.startArrowPoints}
                  fill={strokeColor}
                  className="connector-arrowhead"
                />
              )}
              {showEndArrow && (
                <polygon
                  points={geo.endArrowPoints}
                  fill={strokeColor}
                  className="connector-arrowhead"
                />
              )}
              {interactive && (
                <path
                  d={geo.path}
                  className="connector-hit-path"
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    useStore.getState().clearSelection();
                    setSelectedConnectorId(connector.id);
                    setEditingLabelId(null);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setSelectedConnectorId(connector.id);
                    setLabelDraft(connector.label ?? '');
                    setEditingLabelId(connector.id);
                  }}
                />
              )}
            </g>
          );
        })}

        {draftGeometry && (
          <g className="connector-draft-group">
            <path
              d={draftGeometry.path}
              fill="none"
              stroke="var(--accent, #2563eb)"
              strokeWidth={2.2}
              strokeDasharray={draftDrag?.snapTarget ? undefined : '5 4'}
              strokeLinecap="round"
            />
            <polygon
              points={draftGeometry.endArrowPoints}
              fill="var(--accent, #2563eb)"
            />
          </g>
        )}
      </svg>

      {/* Connector midpoint labels */}
      {renderedConnectors.map(({ connector, geo }) => {
        if (!connector.label && editingLabelId !== connector.id) return null;
        const isEditing = editingLabelId === connector.id;
        return (
          <div
            key={`lbl:${connector.id}`}
            className={`connector-label-pill${connector.id === selectedConnectorId ? ' is-selected' : ''}${isEditing ? ' is-editing' : ''}`}
            style={{ left: geo.midPt.x, top: geo.midPt.y }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              if (!interactive) return;
              e.stopPropagation();
              setSelectedConnectorId(connector.id);
            }}
            onDoubleClick={(e) => {
              if (!interactive) return;
              e.stopPropagation();
              setSelectedConnectorId(connector.id);
              setLabelDraft(connector.label ?? '');
              setEditingLabelId(connector.id);
            }}
          >
            {isEditing ? (
              <input
                ref={labelInputRef}
                type="text"
                className="connector-label-input"
                value={labelDraft}
                placeholder="输入连线标签…"
                maxLength={40}
                onChange={(e) => setLabelDraft(e.target.value)}
                onBlur={() => commitLabelEdit(connector.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitLabelEdit(connector.id);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditingLabelId(null);
                  }
                }}
              />
            ) : (
              <span>{connector.label}</span>
            )}
          </div>
        );
      })}

      {/* 4-edge anchor dots for hovered / selected blocks */}
      {interactive && anchorBlockIds.map((blockId) => {
        const rect = rectById.get(blockId);
        if (!rect) return null;
        return CONNECTOR_SIDES.map((side) => {
          const pt = getAnchorPoint(rect, side);
          const isSnapped = draftDrag?.snapTarget?.blockId === blockId && draftDrag.snapTarget.side === side;
          const isSource = draftDrag?.fromBlockId === blockId && draftDrag.fromSide === side;
          return (
            <button
              key={`anchor:${blockId}:${side}`}
              type="button"
              className={`connector-anchor-dot is-${side}${isSnapped ? ' is-snapped' : ''}${isSource ? ' is-source' : ''}`}
              style={{ left: pt.x, top: pt.y }}
              title="按住拖动连接到其他内容块（拖到空白处自动新建块）"
              aria-label="拖动创建块间连线"
              onPointerDown={(e) => startAnchorDrag(e, blockId, side)}
            />
          );
        });
      })}

      {/* Compact floating toolbar for selected connector */}
      {interactive && selectedItem && (
        <div
          className="connector-toolbar"
          style={{
            left: Math.max(120, Math.min(canvasWidth - 120, selectedItem.geo.midPt.x)),
            top: Math.max(18, selectedItem.geo.midPt.y - 42),
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="connector-toolbar-colors" role="group" aria-label="连线颜色">
            {CONNECTOR_COLORS.map((opt) => {
              const active = (selectedItem.connector.color ?? undefined) === opt.value;
              return (
                <button
                  key={opt.label}
                  type="button"
                  className={`connector-color-btn${active ? ' is-active' : ''}`}
                  title={opt.label}
                  aria-label={`连线颜色：${opt.label}`}
                  onClick={() => updatePageConnector(page.id, selectedItem.connector.id, { color: opt.value })}
                >
                  <span style={{ background: opt.swatch }} />
                </button>
              );
            })}
          </div>
          <span className="connector-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className={`connector-tool-btn${selectedItem.connector.dashed ? ' is-active' : ''}`}
            title={selectedItem.connector.dashed ? '切换为实线' : '切换为虚线'}
            onClick={() => updatePageConnector(page.id, selectedItem.connector.id, { dashed: !selectedItem.connector.dashed })}
          >
            {selectedItem.connector.dashed ? '虚线' : '实线'}
          </button>
          <button
            type="button"
            className="connector-tool-btn"
            title="切换箭头样式（单向 / 双向 / 无箭头）"
            onClick={() => cycleArrowMode(selectedItem.connector)}
          >
            {selectedItem.connector.startArrow && selectedItem.connector.endArrow !== false
              ? '↔'
              : selectedItem.connector.endArrow !== false
                ? '→'
                : '—'}
          </button>
          <button
            type="button"
            className={`connector-tool-btn${selectedItem.connector.label ? ' is-active' : ''}`}
            title="编辑连线标签"
            onClick={() => {
              setLabelDraft(selectedItem.connector.label ?? '');
              setEditingLabelId(selectedItem.connector.id);
            }}
          >
            <FluentIcon icon={Tag24Regular} size={14} />
          </button>
          <button
            type="button"
            className="connector-tool-btn is-danger"
            title="删除连线 (Delete)"
            aria-label="删除连线"
            onClick={() => {
              deletePageConnector(page.id, selectedItem.connector.id);
              setSelectedConnectorId(null);
            }}
          >
            <FluentIcon icon={Delete24Regular} size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
