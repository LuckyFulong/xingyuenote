import { serializeRichTextElement } from '../editor';
import type { Block } from '../types';

type FlowPosition = Pick<Block, 'x' | 'y'>;

/** Keep the desktop canvas untouched: only position the new block. */
export function planFlowInsertion(previous?: Block, next?: Block): FlowPosition {
  if (!previous) return { x: 36, y: 108 };
  if (!next) return { x: 36, y: previous.y + (previous.height ?? 140) + 24 };
  if (previous.y < next.y) return { x: 36, y: previous.y + (next.y - previous.y) / 2 };
  if (previous.x < next.x) return { x: previous.x + (next.x - previous.x) / 2, y: previous.y };
  // Coincident canvas boxes share a flow position. New blocks are placed
  // after that group by the z-order tie-breaker, without moving locked boxes.
  return { x: previous.x, y: previous.y };
}

export function compareMobileBlocks(a: Block, b: Block): number {
  return a.y - b.y || a.x - b.x || a.z - b.z || a.id.localeCompare(b.id);
}

export interface FlowInsertionAnchor {
  blockId: string;
  boundary?: { host: HTMLElement; after: Node; cursor: Range };
}

/** Insert after the complete paragraph/list/table that owns the caret. */
export function captureFlowInsertion(root: HTMLElement | null): FlowInsertionAnchor | undefined {
  const selection = window.getSelection();
  const anchor = selection?.anchorNode;
  if (!anchor || !root?.contains(anchor)) return undefined;
  const element = anchor instanceof Element ? anchor : anchor.parentElement;
  const blockId = element?.closest<HTMLElement>('.mobile-flow-item')?.dataset.blockId;
  if (!blockId) return undefined;
  const host = element?.closest<HTMLElement>('.block-editable');
  if (!host || !host.contains(anchor) || anchor === host || !selection?.rangeCount) return { blockId };
  let after = anchor;
  while (after.parentNode && after.parentNode !== host) after = after.parentNode;
  return { blockId, boundary: { host, after, cursor: selection.getRangeAt(0).cloneRange() } };
}

export function splitFlowParagraphs(boundary: NonNullable<FlowInsertionAnchor['boundary']>) {
  const { host, after } = boundary;
  if (!host.isConnected || after.parentNode !== host) return null;
  const head = document.createElement('div');
  const tail = document.createElement('div');
  let reachedBoundary = false;
  for (const child of host.childNodes) {
    (reachedBoundary ? tail : head).append(child.cloneNode(true));
    if (child === after) reachedBoundary = true;
  }
  if (!tail.children.length && !tail.textContent?.trim()) return null;
  return { head: serializeRichTextElement(head), tail: serializeRichTextElement(tail) };
}

export function locateFlowInsertion(blocks: Block[], anchor?: FlowInsertionAnchor) {
  const ordered = blocks.slice().sort(compareMobileBlocks);
  const target = anchor ? ordered.findIndex((entry) => entry.id === anchor.blockId) : -1;
  let at = target >= 0 ? target : ordered.length - 1;
  while (ordered[at] && ordered[at + 1]?.x === ordered[at].x && ordered[at + 1]?.y === ordered[at].y) at += 1;
  const prior = ordered[at];
  const next = ordered[at + 1];
  const split = target === at && prior?.type === 'text' && anchor?.boundary ? splitFlowParagraphs(anchor.boundary) : null;
  return { prior, next, split, caretBlock: ordered[target], position: planFlowInsertion(prior, next) };
}
