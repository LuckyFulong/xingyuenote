import type { Block, ConnectorSide } from './types.ts';

export interface ObsidianCanvasNode {
  id: string;
  type: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
  color?: string;
}

export interface ObsidianCanvasEdge {
  id?: string;
  fromNode: string;
  fromSide?: string;
  fromEnd?: string;
  toNode: string;
  toSide?: string;
  toEnd?: string;
  color?: string;
  label?: string;
}

export interface ParsedCanvasBlock {
  sourceNodeId?: string;
  kind: 'text' | 'file' | 'link';
  x: number;
  y: number;
  width: number;
  height?: number;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  bg?: Block['bg'];
}

export interface ParsedCanvasEdge {
  id?: string;
  fromNode: string;
  fromSide: ConnectorSide;
  toNode: string;
  toSide: ConnectorSide;
  label?: string;
  color?: string;
  startArrow: boolean;
  endArrow: boolean;
}

export interface ParsedObsidianCanvas {
  blocks: ParsedCanvasBlock[];
  edges: ParsedCanvasEdge[];
  edgeCount: number;
}

const VALID_SIDES = new Set<ConnectorSide>(['top', 'right', 'bottom', 'left']);

function isConnectorSide(value: unknown): value is ConnectorSide {
  return typeof value === 'string' && VALID_SIDES.has(value as ConnectorSide);
}

function mapObsidianColor(color?: string): Block['bg'] {
  switch ((color ?? '').trim()) {
    case '1': // red
    case '2': // orange
      return 'warn';
    case '3': // yellow
      return 'note';
    case '4': // green
      return 'mint';
    case '5': // cyan
    case '6': // purple
      return 'accent';
    default:
      return null;
  }
}

function mapObsidianEdgeColor(color?: string): string | undefined {
  const trimmed = (color ?? '').trim();
  if (!trimmed) return undefined;
  switch (trimmed) {
    case '1':
      return '#d9534f';
    case '2':
      return '#e67e22';
    case '3':
      return '#ca9a04';
    case '4':
      return '#2e9e62';
    case '5':
      return '#1f9eb7';
    case '6':
      return '#7c5cc4';
    default:
      return /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ? trimmed : undefined;
  }
}

function inferSidesFromGeometry(
  from: ParsedCanvasBlock | undefined,
  to: ParsedCanvasBlock | undefined,
): { fromSide: ConnectorSide; toSide: ConnectorSide } {
  if (!from || !to) return { fromSide: 'right', toSide: 'left' };
  const fx = from.x + from.width / 2;
  const fy = from.y + (from.height ?? 100) / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + (to.height ?? 100) / 2;
  const dx = tx - fx;
  const dy = ty - fy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { fromSide: 'right', toSide: 'left' }
      : { fromSide: 'left', toSide: 'right' };
  }
  return dy >= 0
    ? { fromSide: 'bottom', toSide: 'top' }
    : { fromSide: 'top', toSide: 'bottom' };
}

/**
 * Parse an Obsidian JSON Canvas (`.canvas`) file into normalized freeform blocks
 * and directed Bezier edges ready for insertion into XingYueNote's canvas.
 */
export function parseObsidianCanvasJson(raw: string): ParsedObsidianCanvas {
  const parsed = JSON.parse(raw) as {
    nodes?: ObsidianCanvasNode[];
    edges?: ObsidianCanvasEdge[];
  };
  const nodes = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
  const rawEdges = Array.isArray(parsed?.edges) ? parsed.edges : [];

  const valid = nodes.filter(
    (n) => n
      && typeof n === 'object'
      && Number.isFinite(n.x)
      && Number.isFinite(n.y)
      && (n.type === 'text' || n.type === 'file' || n.type === 'link' || n.type === 'group'),
  );

  if (valid.length === 0) {
    return { blocks: [], edges: [], edgeCount: rawEdges.length };
  }

  const minX = Math.min(...valid.map((n) => n.x));
  const minY = Math.min(...valid.map((n) => n.y));
  const offsetX = 48 - minX;
  const offsetY = 36 - minY;

  const blocks: ParsedCanvasBlock[] = [];
  const blockBySourceId = new Map<string, ParsedCanvasBlock>();

  for (const node of valid) {
    const x = Math.round(node.x + offsetX);
    const y = Math.round(node.y + offsetY);
    const width = Math.max(180, Math.min(920, Math.round(Number.isFinite(node.width) ? node.width! : 320)));
    const height = Number.isFinite(node.height) ? Math.max(48, Math.round(node.height!)) : undefined;
    const bg = mapObsidianColor(node.color) ?? 'card';
    const sourceNodeId = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : undefined;

    if (node.type === 'group') {
      if (node.label?.trim()) {
        const blk: ParsedCanvasBlock = {
          sourceNodeId,
          kind: 'text',
          x,
          y,
          width,
          height,
          text: `### ${node.label.trim()}`,
          bg,
        };
        blocks.push(blk);
        if (sourceNodeId) blockBySourceId.set(sourceNodeId, blk);
      }
      continue;
    }

    let blk: ParsedCanvasBlock | null = null;
    if (node.type === 'file' && node.file) {
      blk = { sourceNodeId, kind: 'file', x, y, width, height, file: node.file, subpath: node.subpath, bg };
    } else if (node.type === 'link' && node.url) {
      blk = { sourceNodeId, kind: 'link', x, y, width, height, url: node.url, bg };
    } else if (typeof node.text === 'string' && node.text.trim()) {
      blk = { sourceNodeId, kind: 'text', x, y, width, height, text: node.text, bg };
    }

    if (blk) {
      blocks.push(blk);
      if (sourceNodeId) blockBySourceId.set(sourceNodeId, blk);
    }
  }

  const edges: ParsedCanvasEdge[] = [];
  for (const edge of rawEdges) {
    if (!edge || typeof edge !== 'object') continue;
    const fromNode = typeof edge.fromNode === 'string' ? edge.fromNode.trim() : '';
    const toNode = typeof edge.toNode === 'string' ? edge.toNode.trim() : '';
    if (!fromNode || !toNode || fromNode === toNode) continue;

    const inferred = inferSidesFromGeometry(blockBySourceId.get(fromNode), blockBySourceId.get(toNode));
    const fromSide: ConnectorSide = isConnectorSide(edge.fromSide) ? edge.fromSide : inferred.fromSide;
    const toSide: ConnectorSide = isConnectorSide(edge.toSide) ? edge.toSide : inferred.toSide;
    const startArrow = edge.fromEnd === 'arrow';
    // Obsidian JSON Canvas defaults toEnd to 'arrow' when omitted.
    const endArrow = edge.toEnd !== 'none';
    const label = typeof edge.label === 'string' && edge.label.trim() ? edge.label.trim() : undefined;
    const color = mapObsidianEdgeColor(edge.color);

    edges.push({
      id: typeof edge.id === 'string' && edge.id.trim() ? edge.id.trim() : undefined,
      fromNode,
      fromSide,
      toNode,
      toSide,
      ...(label ? { label } : {}),
      ...(color ? { color } : {}),
      startArrow,
      endArrow,
    });
  }

  return { blocks, edges, edgeCount: edges.length };
}
