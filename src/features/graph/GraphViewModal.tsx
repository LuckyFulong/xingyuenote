import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowReset24Regular,
  Dismiss24Regular,
  Open24Regular,
  Search24Regular,
  ZoomFit24Regular,
  ZoomIn24Regular,
  ZoomOut24Regular,
} from '@fluentui/react-icons';
import { AppSelect } from '../../shared/ui/AppSelect';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import {
  buildKnowledgeGraph,
  createForceLayout,
  stepForceLayout,
  type GraphNode,
  type GraphScope,
  type LayoutNodeState,
} from './graphModel';
import './GraphView.css';

interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export function GraphViewModal() {
  const open = useStore((s) => s.graphOpen);
  const toggleGraph = useStore((s) => s.toggleGraph);
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const blocks = useStore((s) => s.blocks);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const currentPageId = useStore((s) => s.currentPageId);
  const selectPage = useStore((s) => s.selectPage);

  const [scope, setScope] = useState<GraphScope>('all');
  const [notebookFilter, setNotebookFilter] = useState<string>('all');
  const [includeTags, setIncludeTags] = useState(true);
  const [showOrphans, setShowOrphans] = useState(true);
  const [query, setQuery] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(currentPageId);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [draggingCanvas, setDraggingCanvas] = useState(false);
  const [layoutNonce, setLayoutNonce] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<Map<string, LayoutNodeState>>(new Map());
  const viewportRef = useRef<Viewport>({ x: 0, y: 0, scale: 1 });
  const alphaRef = useRef(0.9);
  const dragNodeIdRef = useRef<string | null>(null);
  const panStartRef = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const hoveredRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(currentPageId);

  hoveredRef.current = hoveredNodeId;
  selectedRef.current = selectedNodeId;

  useEffect(() => {
    if (open) setSelectedNodeId(currentPageId);
  }, [open, currentPageId]);

  const effectiveScope: GraphScope = notebookFilter !== 'all' && scope === 'all' ? 'notebook' : scope;

  const graph = useMemo(
    () =>
      buildKnowledgeGraph({
        notebooks,
        sections,
        pages,
        blocks,
        unlockedIds,
        currentPageId,
        scope: effectiveScope,
        notebookId: notebookFilter === 'all' ? null : notebookFilter,
        includeTags,
        showOrphans,
        query,
      }),
    [notebooks, sections, pages, blocks, unlockedIds, currentPageId, effectiveScope, notebookFilter, includeTags, showOrphans, query],
  );

  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);

  const fitViewport = useCallback(() => {
    const stage = stageRef.current;
    const layout = layoutRef.current;
    if (!stage || layout.size === 0) {
      viewportRef.current = { x: 0, y: 0, scale: 1 };
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pos of layout.values()) {
      if (pos.x < minX) minX = pos.x;
      if (pos.x > maxX) maxX = pos.x;
      if (pos.y < minY) minY = pos.y;
      if (pos.y > maxY) maxY = pos.y;
    }
    const width = Math.max(120, maxX - minX + 140);
    const height = Math.max(120, maxY - minY + 140);
    const scale = Math.max(0.28, Math.min(1.6, Math.min(stage.clientWidth / width, stage.clientHeight / height)));
    viewportRef.current = {
      x: -(minX + maxX) / 2,
      y: -(minY + maxY) / 2,
      scale,
    };
  }, []);

  // Rebuild force layout when graph topology or manual re-layout changes.
  useEffect(() => {
    if (!open) return;
    const prev = layoutNonce === 0 ? layoutRef.current : undefined;
    const nextLayout = createForceLayout(graph.nodes, prev);
    for (let i = 0; i < 90; i += 1) {
      stepForceLayout(nextLayout, graph.edges, Math.max(0.15, 0.85 * (1 - i / 110)));
    }
    layoutRef.current = nextLayout;
    alphaRef.current = 0.32;
    fitViewport();
  }, [open, graph.nodes, graph.edges, layoutNonce, fitViewport]);

  // Escape key closes modal.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        toggleGraph(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, toggleGraph]);

  // High-DPI animation & render loop.
  useEffect(() => {
    if (!open) return;
    let rafId = 0;

    const render = () => {
      const canvas = canvasRef.current;
      const stage = stageRef.current;
      if (!canvas || !stage) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = stage.clientWidth;
      const cssH = stage.clientHeight;
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }

      if (alphaRef.current > 0.015 || dragNodeIdRef.current) {
        stepForceLayout(layoutRef.current, graph.edges, dragNodeIdRef.current ? 0.35 : alphaRef.current);
        alphaRef.current *= 0.965;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      const vp = viewportRef.current;
      ctx.translate(cssW / 2, cssH / 2);
      ctx.scale(vp.scale, vp.scale);
      ctx.translate(vp.x, vp.y);

      const styles = getComputedStyle(stage);
      const textColor = styles.getPropertyValue('--text').trim() || '#1f2328';
      const accentColor = styles.getPropertyValue('--accent').trim() || '#0078d4';
      const isDark = document.documentElement.dataset.theme === 'dark'
        || (document.documentElement.dataset.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

      const focusId = hoveredRef.current ?? selectedRef.current;
      const focusNeighbors = focusId ? graph.adjacency.get(focusId) : undefined;
      const hasQuery = query.trim().length > 0;

      // Draw edges.
      for (const edge of graph.edges) {
        const a = layoutRef.current.get(edge.source);
        const b = layoutRef.current.get(edge.target);
        if (!a || !b) continue;
        const related = !focusId || edge.source === focusId || edge.target === focusId;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        if (edge.kind === 'tag') {
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = related
            ? (isDark ? 'rgba(192, 132, 252, 0.55)' : 'rgba(135, 100, 184, 0.45)')
            : (isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 116, 139, 0.12)');
          ctx.lineWidth = related ? 1.4 : 0.9;
        } else {
          ctx.setLineDash([]);
          ctx.strokeStyle = related
            ? (focusId ? accentColor : isDark ? 'rgba(148, 163, 184, 0.55)' : 'rgba(71, 85, 105, 0.45)')
            : (isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 116, 139, 0.12)');
          ctx.lineWidth = related ? (focusId ? 2 : 1.35) : 0.9;
        }
        ctx.stroke();

        // Directional arrowhead for page-to-page links.
        if (edge.kind === 'link' && related) {
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len > b.radius + 10) {
            const ux = dx / len;
            const uy = dy / len;
            const tipX = b.x - ux * (b.radius + 3);
            const tipY = b.y - uy * (b.radius + 3);
            const arrowSize = 6;
            ctx.beginPath();
            ctx.setLineDash([]);
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(tipX - ux * arrowSize - uy * 3.5, tipY - uy * arrowSize + ux * 3.5);
            ctx.lineTo(tipX - ux * arrowSize + uy * 3.5, tipY - uy * arrowSize - ux * 3.5);
            ctx.closePath();
            ctx.fillStyle = ctx.strokeStyle;
            ctx.fill();
          }
        }
      }
      ctx.setLineDash([]);

      // Draw nodes.
      const showLabels = vp.scale >= 0.45 || graph.nodes.length <= 45;
      for (const node of graph.nodes) {
        const pos = layoutRef.current.get(node.id);
        if (!pos) continue;
        const isFocused = node.id === focusId;
        const isNeighbor = Boolean(focusNeighbors?.has(node.id));
        const dimmedByFocus = Boolean(focusId && !isFocused && !isNeighbor);
        const dimmedBySearch = hasQuery && !node.matched;
        const alpha = dimmedBySearch ? 0.18 : dimmedByFocus ? 0.25 : 1;

        ctx.globalAlpha = alpha;
        ctx.beginPath();
        if (node.kind === 'tag') {
          // Diamond shape for tag hub nodes.
          const r = pos.radius;
          ctx.moveTo(pos.x, pos.y - r);
          ctx.lineTo(pos.x + r, pos.y);
          ctx.lineTo(pos.x, pos.y + r);
          ctx.lineTo(pos.x - r, pos.y);
          ctx.closePath();
        } else {
          ctx.arc(pos.x, pos.y, pos.radius, 0, Math.PI * 2);
        }
        ctx.fillStyle = node.color;
        ctx.fill();

        if (node.isCurrent || isFocused || (hasQuery && node.matched)) {
          ctx.lineWidth = isFocused ? 2.8 : 2.2;
          ctx.strokeStyle = node.isCurrent ? accentColor : textColor;
          ctx.stroke();
        }

        if (showLabels || isFocused || isNeighbor || node.isCurrent || (hasQuery && node.matched)) {
          ctx.font = `${isFocused || node.isCurrent ? '600 ' : ''}12px "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = textColor;
          const shortLabel = node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label;
          ctx.fillText(shortLabel, pos.x, pos.y + pos.radius + 5);
        }
        ctx.globalAlpha = 1;
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, graph, query]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const vp = viewportRef.current;
    return {
      x: (clientX - rect.left - rect.width / 2) / vp.scale - vp.x,
      y: (clientY - rect.top - rect.height / 2) / vp.scale - vp.y,
    };
  };

  const hitTestNode = (clientX: number, clientY: number): GraphNode | null => {
    const pt = screenToWorld(clientX, clientY);
    for (let i = graph.nodes.length - 1; i >= 0; i -= 1) {
      const node = graph.nodes[i];
      const pos = layoutRef.current.get(node.id);
      if (!pos) continue;
      const hitRadius = Math.max(12, pos.radius + 5);
      if (Math.hypot(pt.x - pos.x, pt.y - pos.y) <= hitRadius) {
        return node;
      }
    }
    return null;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const hit = hitTestNode(event.clientX, event.clientY);
    if (hit) {
      setSelectedNodeId(hit.id);
      dragNodeIdRef.current = hit.id;
      const pos = layoutRef.current.get(hit.id);
      if (pos) pos.pinned = true;
      setDraggingCanvas(true);
      return;
    }
    panStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      vx: viewportRef.current.x,
      vy: viewportRef.current.y,
    };
    setDraggingCanvas(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragNodeIdRef.current) {
      const pos = layoutRef.current.get(dragNodeIdRef.current);
      if (pos) {
        const pt = screenToWorld(event.clientX, event.clientY);
        pos.x = pt.x;
        pos.y = pt.y;
      }
      return;
    }
    if (panStartRef.current) {
      const vp = viewportRef.current;
      vp.x = panStartRef.current.vx + (event.clientX - panStartRef.current.x) / vp.scale;
      vp.y = panStartRef.current.vy + (event.clientY - panStartRef.current.y) / vp.scale;
      return;
    }
    const hit = hitTestNode(event.clientX, event.clientY);
    setHoveredNodeId(hit?.id ?? null);
  };

  const handlePointerUp = () => {
    if (dragNodeIdRef.current) {
      const pos = layoutRef.current.get(dragNodeIdRef.current);
      if (pos) pos.pinned = false;
      dragNodeIdRef.current = null;
      alphaRef.current = Math.max(alphaRef.current, 0.2);
    }
    panStartRef.current = null;
    setDraggingCanvas(false);
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = hitTestNode(event.clientX, event.clientY);
    if (hit && hit.kind === 'page') {
      selectPage(hit.id);
      toggleGraph(false);
    } else if (hit && hit.kind === 'tag') {
      setQuery(hit.tags[0] ?? '');
    }
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const vp = viewportRef.current;
    const factor = event.deltaY < 0 ? 1.12 : 0.89;
    const nextScale = Math.max(0.22, Math.min(3, vp.scale * factor));
    const before = screenToWorld(event.clientX, event.clientY);
    vp.scale = nextScale;
    const after = screenToWorld(event.clientX, event.clientY);
    vp.x += after.x - before.x;
    vp.y += after.y - before.y;
  };

  if (!open) return null;

  const selectedNode = selectedNodeId ? nodeById.get(selectedNodeId) ?? null : null;

  return (
    <div className="graph-overlay" onMouseDown={() => toggleGraph(false)}>
      <div
        className="graph-modal"
        role="dialog"
        aria-modal="true"
        aria-label="关系图谱"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="graph-header">
          <div className="graph-title-group">
            <h2>关系图谱</h2>
            <span className="graph-stats-pill">
              {graph.stats.visiblePages} 页面 · {graph.stats.totalLinks} 双链 · {graph.stats.orphanPages} 孤岛
            </span>
          </div>

          <div className="graph-controls">
            <div className="graph-segmented" role="group" aria-label="图谱范围">
              <button type="button" className={scope === 'all' ? 'is-active' : ''} onClick={() => setScope('all')}>全局</button>
              <button type="button" className={scope === 'local1' ? 'is-active' : ''} disabled={!currentPageId} onClick={() => setScope('local1')}>当前页 1 跳</button>
              <button type="button" className={scope === 'local2' ? 'is-active' : ''} disabled={!currentPageId} onClick={() => setScope('local2')}>当前页 2 跳</button>
            </div>

            {scope === 'all' && (
              <AppSelect
                className="graph-select"
                aria-label="按笔记本筛选"
                value={notebookFilter}
                onChange={(event) => setNotebookFilter(event.target.value)}
              >
                <option value="all">全部笔记本</option>
                {notebooks.map((nb) => (
                  <option key={nb.id} value={nb.id}>{nb.name}</option>
                ))}
              </AppSelect>
            )}

            <label className="graph-search-box">
              <FluentIcon icon={Search24Regular} size={14} />
              <input
                type="search"
                placeholder="筛选标题、分节或标签…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>

            <button
              type="button"
              className={`graph-toggle-chip ${includeTags ? 'is-active' : ''}`}
              aria-pressed={includeTags}
              onClick={() => setIncludeTags((v) => !v)}
            >
              标签聚合
            </button>
            <button
              type="button"
              className={`graph-toggle-chip ${showOrphans ? 'is-active' : ''}`}
              aria-pressed={showOrphans}
              onClick={() => setShowOrphans((v) => !v)}
            >
              显示孤岛页
            </button>
            <button type="button" className="icon-btn" title="关闭关系图谱 (Esc)" aria-label="关闭关系图谱" onClick={() => toggleGraph(false)}>
              <FluentIcon icon={Dismiss24Regular} size={17} />
            </button>
          </div>
        </div>

        <div className="graph-stage" ref={stageRef}>
          <canvas
            ref={canvasRef}
            className={`graph-canvas ${draggingCanvas ? 'is-dragging' : ''} ${hoveredNodeId ? 'is-hovering' : ''}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onDoubleClick={handleDoubleClick}
            onWheel={handleWheel}
          />

          {graph.nodes.length === 0 && (
            <div className="graph-empty">
              <strong>当前筛选条件下没有可展示的节点</strong>
              <span>可在笔记中输入 <code>[[</code> 建立页面双链，或开启「显示孤岛页」。</span>
            </div>
          )}

          {selectedNode && (
            <div className="graph-inspector">
              <div className="graph-inspector-head">
                <div className="graph-inspector-title">
                  <span className="graph-dot" style={{ background: selectedNode.color }} />
                  <span>{selectedNode.label}</span>
                </div>
                {selectedNode.kind === 'page' && (
                  <button
                    type="button"
                    className="btn compact primary"
                    onClick={() => {
                      selectPage(selectedNode.id);
                      toggleGraph(false);
                    }}
                  >
                    <FluentIcon icon={Open24Regular} size={13} /> 打开
                  </button>
                )}
              </div>
              <div className="graph-inspector-meta">
                {selectedNode.kind === 'page' ? (
                  <>
                    <span>{selectedNode.notebookName ?? '笔记本'} / {selectedNode.sectionName ?? '分节'}</span>
                    <span>出链 {selectedNode.outDegree} · 反链 {selectedNode.inDegree}</span>
                  </>
                ) : (
                  <span>标签枢纽 · 关联 {selectedNode.degree} 个页面</span>
                )}
              </div>
              {selectedNode.tags.length > 0 && selectedNode.kind === 'page' && (
                <div className="graph-inspector-tags">
                  {selectedNode.tags.map((tag) => (
                    <span key={tag} className="graph-tag-badge">#{tag}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="graph-floating-tools" role="group" aria-label="画布视图控制">
            <button type="button" className="icon-btn" title="放大" aria-label="放大" onClick={() => { viewportRef.current.scale = Math.min(3, viewportRef.current.scale * 1.2); }}>
              <FluentIcon icon={ZoomIn24Regular} size={16} />
            </button>
            <button type="button" className="icon-btn" title="缩小" aria-label="缩小" onClick={() => { viewportRef.current.scale = Math.max(0.22, viewportRef.current.scale / 1.2); }}>
              <FluentIcon icon={ZoomOut24Regular} size={16} />
            </button>
            <button type="button" className="icon-btn" title="适应画布" aria-label="适应画布" onClick={fitViewport}>
              <FluentIcon icon={ZoomFit24Regular} size={16} />
            </button>
            <button type="button" className="icon-btn" title="重新布局" aria-label="重新布局" onClick={() => setLayoutNonce((n) => n + 1)}>
              <FluentIcon icon={ArrowReset24Regular} size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
