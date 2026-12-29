import { isPageLocked } from '../../security.ts';
import type { Block, Notebook, Page, Section } from '../../types.ts';

const INTERNAL_LINK_RE = /<a\b[^>]*?\bdata-page-id="([^"]+)"[^>]*>/gi;

function extractPageIdsFromHtml(html: string): string[] {
  if (!html || !html.includes('data-page-id')) return [];
  const ids: string[] = [];
  INTERNAL_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INTERNAL_LINK_RE.exec(html))) ids.push(match[1]);
  return ids;
}

export type GraphScope = 'all' | 'notebook' | 'local1' | 'local2';

export interface GraphNode {
  id: string;
  kind: 'page' | 'tag';
  label: string;
  notebookId?: string;
  notebookName?: string;
  sectionId?: string;
  sectionName?: string;
  color: string;
  tags: string[];
  inDegree: number;
  outDegree: number;
  degree: number;
  isCurrent: boolean;
  isOrphan: boolean;
  isLocked: boolean;
  matched: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: 'link' | 'tag';
  weight: number;
}

export interface GraphStats {
  totalPages: number;
  visiblePages: number;
  totalLinks: number;
  orphanPages: number;
  tagHubs: number;
}

export interface KnowledgeGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  stats: GraphStats;
  adjacency: Map<string, Set<string>>;
}

export interface BuildGraphOptions {
  notebooks: readonly Notebook[];
  sections: readonly Section[];
  pages: readonly Page[];
  blocks: readonly Block[];
  unlockedIds: readonly string[];
  currentPageId: string | null;
  scope?: GraphScope;
  notebookId?: string | null;
  includeTags?: boolean;
  showOrphans?: boolean;
  query?: string;
}

/**
 * Builds the interactive knowledge graph from internal page links (`data-page-id`)
 * and optional shared tag hubs, with strict fail-closed isolation for locked pages.
 */
export function buildKnowledgeGraph({
  notebooks,
  sections,
  pages,
  blocks,
  unlockedIds,
  currentPageId,
  scope = 'all',
  notebookId = null,
  includeTags = false,
  showOrphans = true,
  query = '',
}: BuildGraphOptions): KnowledgeGraph {
  const notebookMap = new Map(notebooks.map((n) => [n.id, n]));
  const sectionMap = new Map(sections.map((s) => [s.id, s]));
  const pageMap = new Map(pages.map((p) => [p.id, p]));

  const lockedPageIds = new Set<string>();
  for (const page of pages) {
    const section = sectionMap.get(page.sectionId);
    if (isPageLocked(page, section, unlockedIds)) {
      lockedPageIds.add(page.id);
    }
  }

  // Extract directed page-to-page links from unlocked blocks only (fail-closed).
  const linkCounts = new Map<string, number>();
  for (const block of blocks) {
    if (lockedPageIds.has(block.pageId)) continue;
    if (block.encrypted) continue;
    if (!pageMap.has(block.pageId)) continue;

    const targets: string[] = [];
    if (block.html) {
      targets.push(...extractPageIdsFromHtml(block.html));
    }
    if (block.table) {
      for (const row of block.table.rows) {
        for (const cell of row) {
          targets.push(...extractPageIdsFromHtml(cell));
        }
      }
    }

    for (const targetId of targets) {
      if (targetId === block.pageId) continue;
      if (!pageMap.has(targetId)) continue;
      if (lockedPageIds.has(targetId)) continue;
      const key = `${block.pageId}\0${targetId}`;
      linkCounts.set(key, (linkCounts.get(key) ?? 0) + 1);
    }
  }

  // Filter candidate pages by notebook when requested.
  const currentNotebookId = notebookId
    ?? (currentPageId ? sectionMap.get(pageMap.get(currentPageId)?.sectionId ?? '')?.notebookId ?? null : null);

  let candidatePages = pages.filter((p) => !lockedPageIds.has(p.id));
  if (scope === 'notebook' && currentNotebookId) {
    candidatePages = candidatePages.filter((p) => sectionMap.get(p.sectionId)?.notebookId === currentNotebookId);
  }
  const candidateIds = new Set(candidatePages.map((p) => p.id));

  // Build undirected adjacency for neighborhood BFS.
  const fullAdj = new Map<string, Set<string>>();
  for (const id of candidateIds) fullAdj.set(id, new Set());
  for (const key of linkCounts.keys()) {
    const [src, dst] = key.split('\0');
    if (!candidateIds.has(src) || !candidateIds.has(dst)) continue;
    fullAdj.get(src)!.add(dst);
    fullAdj.get(dst)!.add(src);
  }

  // Optional tag hub edges.
  const tagEdges: GraphEdge[] = [];
  const tagNodeIds = new Map<string, string>();
  const tagPageCounts = new Map<string, number>();
  if (includeTags) {
    for (const page of candidatePages) {
      const seen = new Set<string>();
      for (const raw of page.tags ?? []) {
        const clean = raw.trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        tagPageCounts.set(clean, (tagPageCounts.get(clean) ?? 0) + 1);
      }
    }
    for (const [tag, count] of tagPageCounts) {
      if (count < 1) continue;
      const tid = `tag:${tag}`;
      tagNodeIds.set(tag, tid);
      fullAdj.set(tid, new Set());
    }
    for (const page of candidatePages) {
      const seen = new Set<string>();
      for (const raw of page.tags ?? []) {
        const clean = raw.trim();
        const tid = tagNodeIds.get(clean);
        if (!tid || seen.has(clean)) continue;
        seen.add(clean);
        tagEdges.push({
          id: `tag-edge:${page.id}->${tid}`,
          source: page.id,
          target: tid,
          kind: 'tag',
          weight: 1,
        });
        fullAdj.get(page.id)?.add(tid);
        fullAdj.get(tid)?.add(page.id);
      }
    }
  }

  // Local 1-hop / 2-hop neighborhood BFS around currentPageId.
  let allowedIds: Set<string> | null = null;
  if ((scope === 'local1' || scope === 'local2') && currentPageId && candidateIds.has(currentPageId)) {
    const maxDepth = scope === 'local1' ? 1 : 2;
    allowedIds = new Set<string>([currentPageId]);
    let frontier = [currentPageId];
    for (let depth = 0; depth < maxDepth; depth += 1) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const neighbor of fullAdj.get(id) ?? []) {
          if (!allowedIds.has(neighbor)) {
            allowedIds.add(neighbor);
            next.push(neighbor);
          }
        }
      }
      frontier = next;
    }
  }

  const edges: GraphEdge[] = [];
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();

  for (const [key, weight] of linkCounts) {
    const [source, target] = key.split('\0');
    if (!candidateIds.has(source) || !candidateIds.has(target)) continue;
    if (allowedIds && (!allowedIds.has(source) || !allowedIds.has(target))) continue;
    edges.push({ id: `link:${source}->${target}`, source, target, kind: 'link', weight });
    outDeg.set(source, (outDeg.get(source) ?? 0) + 1);
    inDeg.set(target, (inDeg.get(target) ?? 0) + 1);
  }

  for (const edge of tagEdges) {
    if (allowedIds && (!allowedIds.has(edge.source) || !allowedIds.has(edge.target))) continue;
    edges.push(edge);
    outDeg.set(edge.source, (outDeg.get(edge.source) ?? 0) + 1);
    inDeg.set(edge.target, (inDeg.get(edge.target) ?? 0) + 1);
  }

  const normalizedQuery = query.trim().toLowerCase();
  let orphanPages = 0;

  const pageNodes: GraphNode[] = [];
  for (const page of candidatePages) {
    if (allowedIds && !allowedIds.has(page.id)) continue;
    const section = sectionMap.get(page.sectionId);
    const notebook = section ? notebookMap.get(section.notebookId) : undefined;
    const inbound = inDeg.get(page.id) ?? 0;
    const outbound = outDeg.get(page.id) ?? 0;
    const degree = inbound + outbound;
    const isOrphan = degree === 0;
    if (isOrphan) orphanPages += 1;
    if (!showOrphans && isOrphan && page.id !== currentPageId) continue;

    const label = page.title.trim() || '无标题页面';
    const tags = (page.tags ?? []).map((t) => t.trim()).filter(Boolean);
    const matched = !normalizedQuery
      || label.toLowerCase().includes(normalizedQuery)
      || (section?.name ?? '').toLowerCase().includes(normalizedQuery)
      || (notebook?.name ?? '').toLowerCase().includes(normalizedQuery)
      || tags.some((t) => t.toLowerCase().includes(normalizedQuery));

    pageNodes.push({
      id: page.id,
      kind: 'page',
      label,
      notebookId: notebook?.id,
      notebookName: notebook?.name,
      sectionId: section?.id,
      sectionName: section?.name,
      color: section?.color || notebook?.color || '#0078D4',
      tags,
      inDegree: inbound,
      outDegree: outbound,
      degree,
      isCurrent: page.id === currentPageId,
      isOrphan,
      isLocked: false,
      matched,
    });
  }

  const visibleNodeIds = new Set(pageNodes.map((n) => n.id));
  const tagNodes: GraphNode[] = [];
  if (includeTags) {
    for (const [tag, tid] of tagNodeIds) {
      if (allowedIds && !allowedIds.has(tid)) continue;
      const inbound = inDeg.get(tid) ?? 0;
      if (inbound === 0) continue;
      const matched = !normalizedQuery || tag.toLowerCase().includes(normalizedQuery);
      tagNodes.push({
        id: tid,
        kind: 'tag',
        label: `#${tag}`,
        color: '#8764B8',
        tags: [tag],
        inDegree: inbound,
        outDegree: 0,
        degree: inbound,
        isCurrent: false,
        isOrphan: false,
        isLocked: false,
        matched,
      });
      visibleNodeIds.add(tid);
    }
  }

  const finalEdges = edges.filter((e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target));
  const nodes = [...pageNodes, ...tagNodes];

  const adjacency = new Map<string, Set<string>>();
  for (const node of nodes) adjacency.set(node.id, new Set());
  for (const edge of finalEdges) {
    adjacency.get(edge.source)?.add(edge.target);
    adjacency.get(edge.target)?.add(edge.source);
  }

  return {
    nodes,
    edges: finalEdges,
    adjacency,
    stats: {
      totalPages: candidatePages.length,
      visiblePages: pageNodes.length,
      totalLinks: finalEdges.filter((e) => e.kind === 'link').length,
      orphanPages,
      tagHubs: tagNodes.length,
    },
  };
}

export interface LayoutNodeState {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  pinned?: boolean;
  sectionKey: string;
  radius: number;
}

/** Deterministic string hash for reproducible initial node placement. */
function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function nodeRadius(node: GraphNode): number {
  if (node.kind === 'tag') return 7 + Math.min(5, Math.sqrt(node.degree) * 1.4);
  const base = node.isCurrent ? 11 : 7;
  return base + Math.min(10, Math.sqrt(node.degree) * 2.4);
}

export function createForceLayout(
  nodes: readonly GraphNode[],
  prevPositions?: ReadonlyMap<string, { x: number; y: number }>,
): Map<string, LayoutNodeState> {
  const map = new Map<string, LayoutNodeState>();
  const count = Math.max(1, nodes.length);
  const spread = Math.max(140, Math.sqrt(count) * 62);

  nodes.forEach((node, index) => {
    const prev = prevPositions?.get(node.id);
    if (prev && Number.isFinite(prev.x) && Number.isFinite(prev.y)) {
      map.set(node.id, {
        id: node.id,
        x: prev.x,
        y: prev.y,
        vx: 0,
        vy: 0,
        sectionKey: node.sectionId ?? node.kind,
        radius: nodeRadius(node),
      });
      return;
    }
    const h = hashString(node.id);
    const angle = (index / count) * Math.PI * 2 + ((h % 360) * Math.PI) / 1800;
    const dist = node.isCurrent ? 0 : spread * (0.28 + ((h >>> 8) % 100) / 130);
    map.set(node.id, {
      id: node.id,
      x: Math.cos(angle) * dist,
      y: Math.sin(angle) * dist,
      vx: 0,
      vy: 0,
      sectionKey: node.sectionId ?? node.kind,
      radius: nodeRadius(node),
    });
  });
  return map;
}

/**
 * Advances the force-directed layout by one tick and returns total kinetic energy.
 */
export function stepForceLayout(
  layout: Map<string, LayoutNodeState>,
  edges: readonly GraphEdge[],
  alpha = 0.65,
): number {
  const list = Array.from(layout.values());
  const n = list.length;
  if (n === 0) return 0;

  const repulsion = 2600;
  const springLength = 96;
  const springK = 0.042;
  const centerGravity = 0.014;
  const damping = 0.82;
  const maxSpeed = 24;

  // Pairwise repulsion + subtle same-section cohesion.
  for (let i = 0; i < n; i += 1) {
    const a = list[i];
    for (let j = i + 1; j < n; j += 1) {
      const b = list[j];
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let distSq = dx * dx + dy * dy;
      if (distSq < 1) {
        dx = ((i + 1) % 3) - 1 || 0.7;
        dy = ((j + 1) % 3) - 1 || -0.7;
        distSq = dx * dx + dy * dy;
      }
      const dist = Math.sqrt(distSq);
      const minGap = a.radius + b.radius + 14;
      const repulse = (repulsion / distSq) * (dist < minGap ? 2.2 : 1);
      const fx = (dx / dist) * repulse * alpha;
      const fy = (dy / dist) * repulse * alpha;
      if (!a.pinned) {
        a.vx -= fx;
        a.vy -= fy;
      }
      if (!b.pinned) {
        b.vx += fx;
        b.vy += fy;
      }
      if (a.sectionKey === b.sectionKey && dist > 160 && dist < 420) {
        const pull = 0.0025 * alpha;
        if (!a.pinned) {
          a.vx += dx * pull;
          a.vy += dy * pull;
        }
        if (!b.pinned) {
          b.vx -= dx * pull;
          b.vy -= dy * pull;
        }
      }
    }
  }

  // Spring attraction along edges.
  for (const edge of edges) {
    const a = layout.get(edge.source);
    const b = layout.get(edge.target);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
    const targetLen = edge.kind === 'tag' ? springLength * 1.15 : springLength;
    const force = (dist - targetLen) * springK * alpha;
    const fx = (dx / dist) * force;
    const fy = (dy / dist) * force;
    if (!a.pinned) {
      a.vx += fx;
      a.vy += fy;
    }
    if (!b.pinned) {
      b.vx -= fx;
      b.vy -= fy;
    }
  }

  // Center gravity + integration.
  let energy = 0;
  for (const node of list) {
    if (node.pinned) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx = (node.vx - node.x * centerGravity * alpha) * damping;
    node.vy = (node.vy - node.y * centerGravity * alpha) * damping;
    const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
    if (speed > maxSpeed) {
      node.vx = (node.vx / speed) * maxSpeed;
      node.vy = (node.vy / speed) * maxSpeed;
    }
    node.x += node.vx;
    node.y += node.vy;
    energy += node.vx * node.vx + node.vy * node.vy;
  }
  return energy;
}
