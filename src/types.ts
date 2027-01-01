/** Core data model for Mynote. */
import type { TableStylePresetId } from './tableStyles';

export interface Notebook {
  id: string;
  name: string;
  color: string;
  order: number;
  createdAt: number;
}

export interface Section {
  id: string;
  notebookId: string;
  name: string;
  color: string;
  order: number;
  /** Optional PBKDF2 password lock metadata for section-level privacy. */
  lockHash?: string;
  lockSalt?: string;
  lockHint?: string;
  /** Cryptographic encryption version (1 = AES-256-GCM block payloads). */
  encryptionVersion?: number;
  /** Optional default page template id applied when creating new pages here. */
  defaultTemplateId?: string;
}

export interface Page {
  id: string;
  sectionId: string;
  title: string;
  order: number;
  /** Parent page for sub-pages; null/undefined means top level. */
  parentId?: string | null;
  /** Collapsed state of its sub-page list. */
  collapsed?: boolean;
  /** Whether this page is pinned to the top of the list. */
  pinned?: boolean;
  /** Timestamp when this page was pinned (used to sort pinned notes). */
  pinnedAt?: number;
  /** Optional page-level custom tags (e.g. ["会议", "待办"]). */
  tags?: string[];
  /** Optional PBKDF2 password lock metadata for page-level privacy. */
  lockHash?: string;
  lockSalt?: string;
  lockHint?: string;
  /** Cryptographic encryption version (1 = AES-256-GCM block payloads). */
  encryptionVersion?: number;
  /** Full-canvas overlay drawing strokes in canvas coordinates, optionally anchored to blocks. */
  overlayStrokes?: InkStroke[];
  /** Directed or undirected Bezier connectors linking blocks on the canvas. */
  connectors?: BlockConnector[];
  createdAt: number;
  updatedAt: number;
}

export type ConnectorSide = 'top' | 'right' | 'bottom' | 'left';

export interface BlockConnector {
  id: string;
  fromBlockId: string;
  fromSide: ConnectorSide;
  toBlockId: string;
  toSide: ConnectorSide;
  label?: string;
  color?: string;
  dashed?: boolean;
  startArrow?: boolean;
  endArrow?: boolean;
}

export interface FormatPaintStyle {
  fontFamily: string;
  fontSize: string;
  color: string;
  highlight: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  sup: boolean;
  sub: boolean;
}

export interface TableSpan {
  rowSpan: number;
  colSpan: number;
}

export type CellHAlign = 'left' | 'center' | 'right';
export type CellVAlign = 'top' | 'middle' | 'bottom';

export interface CellAlign {
  h?: CellHAlign;
  v?: CellVAlign;
}

/** Grid look: `size: 0` hides the grid entirely. */
export interface TableBorder {
  size: number;
  color: string;
  dashed?: boolean;
}

export const TABLE_BORDER_SIZES = [0, 1, 2, 3];
export const TABLE_BORDER_COLORS = ['#d0d0d0', '#8a8886', '#0078d4', '#8764b8', '#c42b1c'];

export interface TableData {
  /** Cell contents stored as HTML so cells keep inline formatting. */
  rows: string[][];
  /** Column widths in px. Length always equals rows[0].length. */
  colWidths: number[];
  header: boolean;
  /** Merged cells, keyed by the anchor's `row:col`. */
  spans?: Record<string, TableSpan>;
  /** Per-cell background colour, keyed by `row:col`. */
  cellBg?: Record<string, string>;
  /** Extra row heights in px, indexed by row (undefined = auto). */
  rowHeights?: (number | undefined)[];
  /** Per-cell text alignment, keyed by `row:col`. */
  cellAlign?: Record<string, CellAlign>;
  border?: TableBorder;
  /** Optional named table style preset (`default` when omitted). */
  stylePreset?: TableStylePresetId;
  /** Optional alternating row striping (banded rows). */
  bandedRows?: boolean;
  /** Optional emphasized first column. */
  firstCol?: boolean;
}

export const BLOCK_BG_OPTIONS: { value: string | null; label: string; preview: string }[] = [
  { value: null, label: '无底色', preview: 'transparent' },
  { value: 'card', label: '白卡片', preview: 'var(--bg-canvas)' },
  { value: 'accent', label: '浅蓝', preview: 'var(--block-accent)' },
  { value: 'note', label: '暖黄', preview: 'var(--block-note)' },
  { value: 'mint', label: '薄荷', preview: 'var(--block-mint)' },
  { value: 'warn', label: '浅橙', preview: 'var(--block-warn)' },
];

const RECENT_BLOCK_BG_KEY = 'xingyuenote.recentBlockBgColors.v1';
const MAX_RECENT_BLOCK_BG_COLORS = 5;
export const RECENT_BLOCK_BG_EVENT = 'xingyuenote:recent-block-bg-changed';

export function isCustomBlockBg(bg: string | null | undefined): boolean {
  return typeof bg === 'string' && /^#[0-9a-f]{6}$/i.test(bg.trim());
}

export function normalizeCustomBlockBg(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(trimmed) ? trimmed : null;
}

export function readRecentBlockBgColors(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(RECENT_BLOCK_BG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const hex = normalizeCustomBlockBg(typeof item === 'string' ? item : null);
      if (hex && !seen.has(hex)) {
        seen.add(hex);
        out.push(hex);
        if (out.length >= MAX_RECENT_BLOCK_BG_COLORS) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function rememberBlockBgColor(raw: string): string[] {
  const hex = normalizeCustomBlockBg(raw);
  const current = readRecentBlockBgColors();
  if (!hex) return current;
  const next = [hex, ...current.filter((c) => c !== hex)].slice(0, MAX_RECENT_BLOCK_BG_COLORS);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(RECENT_BLOCK_BG_KEY, JSON.stringify(next));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(RECENT_BLOCK_BG_EVENT));
    }
  } catch {
    /* ignore storage failures */
  }
  return next;
}

export interface OcrWordBox {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrTextBox {
  text: string;
  /** Normalized coordinates (0..1) relative to the source image natural size. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Optional native word/character bounding boxes (e.g., from Windows WinRT OCR) for pixel-exact highlighting. */
  words?: OcrWordBox[];
}

export interface ImageSourceMeta {
  kind: 'pdf-printout';
  pdfAssetId?: string;
  pdfName: string;
  pageNumber: number;
}

export type CropBox = { x: number; y: number; w: number; h: number };

export interface ImageData {
  /** Key into the `assets` object store (the binary lives there). */
  assetId: string;
  /** Natural pixel size of the source image. */
  naturalWidth: number;
  naturalHeight: number;
  /** Rendered width in canvas px; height follows the aspect ratio. */
  width: number;
  caption: string;

  crop?: CropBox;
  /** Optional OCR text extracted from this image, indexed for full-text search. */
  ocrText?: string;
  /** Optional normalized bounding boxes for OCR words/lines to highlight search matches in-image. */
  ocrBoxes?: OcrTextBox[];
  /** Optional structured provenance metadata (e.g. expanded from a PDF attachment). */
  source?: ImageSourceMeta;
}

export interface AudioMarker {
  id: string;
  timeSec: number;
  label: string;
}

export type AttachmentVariant = 'chip' | 'card';
export type AttachmentSize = 'sm' | 'md' | 'lg';

export interface AudioAttachmentMeta {
  /** Duration in seconds (when known at recording or metadata load time). */
  durationSec?: number;
  /** User-editable 1-line note/caption, indexed for full-text search. */
  note?: string;
  /** Optional timestamp bookmarks for quick jump during playback. */
  markers?: AudioMarker[];
  /** @deprecated Legacy mini-bar flag; normalized to `AttachmentData.variant = 'chip'`. */
  compact?: boolean;
}

export interface AttachmentData {
  assetId: string;
  name: string;
  size: number;
  mime: string;
  /** Optional plain text extracted from text-based attachments for full-text search. */
  extractedText?: string;
  /** Optional audio metadata for voice/audio note playback cards. */
  audio?: AudioAttachmentMeta;
  /** Display style variant for standalone attachment blocks (defaults to 'card'). */
  variant?: AttachmentVariant;
  /** Display size preset for standalone attachment blocks (defaults to 'md'). */
  sizePreset?: AttachmentSize;
}

export type InkTool = 'pen' | 'highlighter' | 'line' | 'arrow' | 'rect' | 'ellipse';

export interface InkStroke {
  tool: InkTool;
  color: string;
  width: number;
  points: [number, number][];
  /** Optional per-point pointer/stylus pressure (0..1) for dynamic stroke width. */
  pressures?: number[];
  /** Optional block id this overlay stroke is anchored to so moving the block moves the ink. */
  anchorBlockId?: string;
}

export interface InkData {
  width: number;
  height: number;
  strokes: InkStroke[];
}

export type BlockType = 'text' | 'table' | 'image' | 'attachment' | 'ink';

export interface EncryptedBlockEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  /** Lock target id (pageId or sectionId) whose password derived the key. */
  lockTargetId: string;
  /** 12-byte random IV encoded as base64. */
  iv: string;
  /** AES-256-GCM ciphertext + 128-bit auth tag encoded as base64. */
  ct: string;
  /** Opaque asset IDs referenced inside the encrypted payload so GC, sync, and backups retain them. */
  assetIds?: string[];
}

export interface EncryptedAssetEnvelope {
  v: 1;
  alg: 'AES-256-GCM';
  /** Lock target id (pageId or sectionId) whose password derived the key. */
  lockTargetId: string;
  /** 12-byte random IV encoded as base64. */
  iv: string;
}

export interface Block {
  id: string;
  pageId: string;
  type: BlockType;
  x: number;
  y: number;
  /** Prevents the block's position from changing; content remains editable. */
  positionLocked?: boolean;
  /** Text blocks auto-size vertically; width is user controlled. */
  width: number;
  /** Pinned height (px). null/undefined means "as tall as the content". */
  height?: number | null;
  html: string;
  table: TableData | null;
  image?: ImageData | null;
  attachment?: AttachmentData | null;
  ink?: InkData | null;
  /** Present when block content is encrypted at rest with AES-256-GCM. */
  encrypted?: EncryptedBlockEnvelope;
  z: number;
  bg: string | null;
  updatedAt: number;
}

/** Vertical breathing room kept between stacked containers. */
export const BLOCK_GAP = 14;

export type AssetStorageKind = 'idb' | 'fs' | 'remote-only';

/** Binary attachment (images or files) metadata; binary lives in native CAS vault (`fs`) or IndexedDB (`idb`). */
export interface Asset {
  id: string;
  blob: Blob;
  mime: string;
  name: string;
  naturalWidth: number;
  naturalHeight: number;
  createdAt: number;
  /** Cached SHA-256 hex digest of `blob` to avoid re-reading all blobs on every sync. */
  sha256?: string;
  /** Original byte size (persisted even when `blob` is offloaded to native CAS vault). */
  size?: number;
  /** Sanitized lowercase file extension (without dot) used by native CAS vault. */
  ext?: string;
  /** Where the binary bytes are stored (`idb` default for backward compatibility). */
  storage?: AssetStorageKind;
  /** Present when stored binary bytes (vault fs / idb / sync) are encrypted at rest with AES-256-GCM. */
  encrypted?: EncryptedAssetEnvelope;
}

/** A deleted block kept around so it can be restored. */
export interface BlockTrashItem {
  kind?: 'block';
  id: string;
  block: Block;
  pageId: string;
  pageTitle: string;
  sectionName: string;
  deletedAt: number;
}

export interface StructureTrashItem {
  kind: 'page' | 'section' | 'notebook';
  id: string;
  rootId: string;
  title: string;
  deletedAt: number;
  notebooks: Notebook[];
  sections: Section[];
  pages: Page[];
  blocks: Block[];
}

export type TrashItem = BlockTrashItem | StructureTrashItem;

export const SECTION_COLORS = [
  '#0078D4',
  '#8764B8',
  '#C239B3',
  '#E3008C',
  '#EF6950',
  '#FF8C00',
  '#F5C518',
  '#498205',
  '#00B294',
  '#00A4EF',
  '#6B69D6',
  '#8E8E93',
];

export const BLOCK_DEFAULT_WIDTH = 360;
export const MIN_BLOCK_WIDTH = 180;
export const MAX_BLOCK_WIDTH = 1400;

/**
 * Vertical space reserved above the canvas content for the in-page title band
 * (title + date rule), OneNote-style. Blocks keep y=0 as the first content row;
 * rendering adds this offset.
 */
export const PAGE_TITLE_BAND = 96;

/** Page background texture, OneNote-style. */
export type PaperStyle = 'plain' | 'ruled' | 'grid' | 'dots';

/** Heading levels supported by the block format (h1..h6). */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;
