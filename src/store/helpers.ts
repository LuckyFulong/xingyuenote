import * as db from '../db';
import { extractInlineAssetIds } from '../blocks';
import { buildInlineAttachmentHtml } from '../inlineAttachmentDom';
import { syncNativeSystemBars } from '../platform';
import type { Block, PaperStyle, TableData, TrashItem } from '../types';
import type { AccentRotateHours, AccentTheme, ChromeStyle, ResolvedTheme, Theme } from './types';

export const ACCENT_THEMES: readonly AccentTheme[] = ['blue', 'mint', 'coral', 'graphite', 'violet', 'gold'];
export const CHROME_STYLES: readonly ChromeStyle[] = ['clean', 'mica', 'silk'];

export const THEME_KEY = 'mynote.theme';
export const ACCENT_KEY = 'mynote.accent';
export const CHROME_STYLE_KEY = 'mynote.chromeStyle';
export const ACCENT_AUTO_ROTATE_KEY = 'mynote.accentAutoRotate';
export const ACCENT_ROTATE_HOURS_KEY = 'mynote.accentRotateHours';
export const ACCENT_LAST_ROTATED_KEY = 'mynote.accentLastRotatedAt';
export const PAPER_KEY = 'mynote.paper';
export const ZOOM_KEY = 'mynote.zoom';
export const OUTLINE_KEY = 'mynote.outlineNumbering';
export const HIGHLIGHT_KEY = 'mynote.highlightColor';
export const LAST_PAGE_KEY = 'mynote.lastPageBySection';
export const LAST_PAGE_ID_KEY = 'mynote.lastPageId';
export const RECENT_KEY = 'mynote.recentPages';
export const FAVORITE_KEY = 'mynote.favoritePages';

export const MIN_ZOOM = 0.4;
export const MAX_ZOOM = 2;

/** Logical paper width used to keep pasted boxes from landing off the page. */
const PASTE_PAGE_WIDTH = 1128;

export function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export function clipboardHtmlForBlock(block: Block): string {
  if (block.type === 'table' && block.table) {
    const rows = block.table.rows
      .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
      .join('');
    return `<table><tbody>${rows}</tbody></table>`;
  }
  if (block.type === 'image' && block.image) {
    return `<figure><img data-asset-id="${escapeAttr(block.image.assetId)}" alt="${escapeAttr(block.image.caption ?? '')}"></figure>`;
  }
  if (block.type === 'attachment' && block.attachment) {
    return `${buildInlineAttachmentHtml({
      assetId: block.attachment.assetId,
      name: block.attachment.name,
      size: block.attachment.size,
      mime: block.attachment.mime,
      variant: block.attachment.variant ?? 'chip',
      sizePreset: 'sm',
      audio: block.attachment.audio,
    })}&nbsp;`;
  }
  return block.html ?? '';
}

export function encodeClipboardBlocks(items: Block[]): string {
  const bytes = new TextEncoder().encode(JSON.stringify(items));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function blockAssetIds(block: Block): string[] {
  const ids = new Set<string>();
  if (block.image?.assetId) ids.add(block.image.assetId);
  if (block.attachment?.assetId) ids.add(block.attachment.assetId);
  for (const id of extractInlineAssetIds(block.html ?? '')) ids.add(id);
  block.table?.rows.forEach((row) => {
    row.forEach((cell) => {
      for (const id of extractInlineAssetIds(cell)) ids.add(id);
    });
  });
  return [...ids];
}

export function trashAssetIds(items: TrashItem[]): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    const blocks = 'block' in item ? [item.block] : item.blocks;
    blocks.forEach((block) => blockAssetIds(block).forEach((id) => ids.add(id)));
  }
  return [...ids];
}

/** A block is gone for good only after its trash row is purged. */
export async function collectTrashAssets(items: TrashItem[]): Promise<void> {
  for (const id of trashAssetIds(items)) {
    try {
      await db.deleteAsset(id);
    } catch {
      /* Still referenced by history or an archive: leave it alone. */
    }
  }
}

/**
 * Position pasted boxes around the pointer instead of always adding +24.
 * The old fixed offset could cover an existing box or push the page wider.
 */
export function placePastedBlocks(
  blocks: Block[],
  existing: Block[],
  point?: { x: number; y: number },
): { x: number; y: number }[] {
  const minX = Math.min(...blocks.map((block) => block.x));
  const minY = Math.min(...blocks.map((block) => block.y));
  const width = Math.max(...blocks.map((block) => block.width));
  const height = Math.max(...blocks.map((block) => block.height ?? 110));
  const targetX = point ? point.x - width / 2 : minX + 24;
  const targetY = point ? point.y - Math.min(28, height / 2) : minY + 24;
  let offsetX = Math.round(targetX - minX);
  let offsetY = Math.round(targetY - minY);
  let baseX = Math.max(0, Math.min(minX + offsetX, PASTE_PAGE_WIDTH - width - 24));
  if (!Number.isFinite(baseX)) baseX = 0;
  let baseY = Math.max(0, minY + offsetY);
  offsetX = baseX - minX;
  offsetY = baseY - minY;

  const overlaps = () => {
    const left = baseX;
    const top = baseY;
    const right = baseX + width;
    const bottom = baseY + height;
    return existing.some((block) => {
      const otherBottom = block.y + (block.height ?? 110);
      return block.x < right && block.x + block.width > left && block.y < bottom && otherBottom > top;
    });
  };
  for (let attempt = 0; attempt < 20 && overlaps(); attempt += 1) {
    offsetY += 24;
    baseY += 24;
  }
  return blocks.map((block) => ({
    x: Math.max(0, block.x + offsetX),
    y: Math.max(0, block.y + offsetY),
  }));
}

export function readZoom(): number {
  try {
    const stored = Number(localStorage.getItem(ZOOM_KEY));
    if (Number.isFinite(stored) && stored >= MIN_ZOOM && stored <= MAX_ZOOM) return stored;
  } catch {
    /* noop */
  }
  return 1;
}

export function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
    return 'system';
  } catch {
    return 'system';
  }
}

export function readAccent(): AccentTheme {
  try {
    const stored = localStorage.getItem(ACCENT_KEY);
    return ACCENT_THEMES.includes(stored as AccentTheme) ? (stored as AccentTheme) : 'blue';
  } catch {
    return 'blue';
  }
}

export function readAccentRotateHours(): AccentRotateHours {
  try {
    const value = Number(localStorage.getItem(ACCENT_ROTATE_HOURS_KEY));
    if (value === 4 || value === 8 || value === 12 || value === 24) return value;
  } catch {
    /* noop */
  }
  return 4;
}

export function readTimestamp(key: string, fallback = 0): number {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch {
    return fallback;
  }
}

export function writeTimestamp(key: string, value: number) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* noop */
  }
}

export function pickNextRandomAccent(current: AccentTheme): AccentTheme {
  const pool = ACCENT_THEMES.filter((item) => item !== current);
  return pool[Math.floor(Math.random() * pool.length)] ?? 'blue';
}

export function resolveTheme(theme: Theme): ResolvedTheme {
  if (theme !== 'system') return theme;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function readStringMap(key: string): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return {};
  }
}

export function writeStringMap(key: string, value: Record<string, string>) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* noop */
  }
}

export function readStringList(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function writeStringList(key: string, value: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* noop */
  }
}

export function readPaper(): PaperStyle {
  try {
    const stored = localStorage.getItem(PAPER_KEY);
    if (stored === 'plain' || stored === 'ruled' || stored === 'grid' || stored === 'dots') {
      return stored;
    }
  } catch {
    /* noop */
  }
  return 'plain';
}

export function readHighlightColor(): string {
  try {
    const stored = localStorage.getItem(HIGHLIGHT_KEY);
    if (stored && /^#[0-9a-f]{6}$/i.test(stored)) return stored;
  } catch {
    /* noop */
  }
  return '#ffe16b';
}

export function readFlag(key: string, fallback: boolean): boolean {
  try {
    const stored = localStorage.getItem(key);
    if (stored === '1') return true;
    if (stored === '0') return false;
  } catch {
    /* noop */
  }
  return fallback;
}

export function writeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* noop */
  }
}

export function applyTheme(theme: Theme): ResolvedTheme {
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  syncNativeSystemBars(resolved === 'dark');
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* noop */
  }
  return resolved;
}

export function readChromeStyle(): ChromeStyle {
  try {
    const stored = localStorage.getItem(CHROME_STYLE_KEY);
    if (stored && (CHROME_STYLES as readonly string[]).includes(stored)) {
      return stored as ChromeStyle;
    }
  } catch {
    /* noop */
  }
  return 'mica';
}

export function applyChromeStyle(style: ChromeStyle): ChromeStyle {
  document.documentElement.dataset.chromeStyle = style;
  try {
    localStorage.setItem(CHROME_STYLE_KEY, style);
  } catch {
    /* noop */
  }
  return style;
}

export function applyAccent(accent: AccentTheme): AccentTheme {
  document.documentElement.dataset.accent = accent;
  try {
    localStorage.setItem(ACCENT_KEY, accent);
  } catch {
    /* noop */
  }
  return accent;
}

export function emptyTable(cols = 3, rows = 3, width = 600): TableData {
  return {
    rows: Array.from({ length: rows }, () => Array.from({ length: cols }, () => '')),
    colWidths: Array.from({ length: cols }, () => Math.floor(width / cols)),
    header: true,
  };
}
