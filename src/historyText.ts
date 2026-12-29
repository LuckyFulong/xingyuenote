import { htmlToText } from './editor';
import type { Block } from './types';

const blockPlainTextCache = new WeakMap<Block, string>();

/** Human-readable text used by the version-history copy and diff views. */
export function blockPlainText(block: Block): string {
  const cached = blockPlainTextCache.get(block);
  if (cached !== undefined) return cached;
  let text: string;
  if (block.type === 'image') text = block.image?.caption ? `[图片] ${block.image.caption}` : '[图片]';
  else if (block.type === 'table' && block.table) {
    text = block.table.rows.map((row) => row.map((cell) => htmlToText(cell)).join(' | ')).join('\n');
  } else {
    text = htmlToText(block.html || '');
  }
  blockPlainTextCache.set(block, text);
  return text;
}

export function historyPlainLines(blocks: readonly Block[]): string[] {
  return [...blocks]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(blockPlainText)
    .join('\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''));
}

export interface HistoryDiffLine {
  type: 'same' | 'add' | 'remove';
  text: string;
}

/** Line diff from a historical snapshot (before) to the current page (after). */
export function computeHistoryDiff(beforeLines: readonly string[], afterLines: readonly string[]): HistoryDiffLine[] {
  const a = beforeLines.slice(0, 220);
  const b = afterLines.slice(0, 220);
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: HistoryDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'remove', text: a[i] }); i += 1; }
    else { out.push({ type: 'add', text: b[j] }); j += 1; }
  }
  while (i < a.length) out.push({ type: 'remove', text: a[i++] });
  while (j < b.length) out.push({ type: 'add', text: b[j++] });
  return out;
}
