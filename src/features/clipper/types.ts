export type WebClipMode = 'article' | 'selection' | 'region' | 'bookmark' | 'full-page';

export const WEB_CLIP_DEFAULT_SECTION = '__web_clip_default__';
export const WEB_CLIP_SECTION_NAME = '网页剪辑';

export interface WebClipAsset {
  url: string;
  mime?: string;
  dataUrl?: string;
  alt?: string;
}

export interface WebClipPayload {
  /** Optional idempotency key from the browser extension to prevent duplicate clips. */
  clipId?: string;
  url: string;
  title: string;
  mode: WebClipMode;
  html?: string;
  markdown?: string;
  excerpt?: string;
  siteName?: string;
  author?: string;
  tags?: string[];
  assets?: WebClipAsset[];
  screenshotDataUrl?: string;
  clippedAt: number;
  targetNotebookId?: string;
  targetSectionId?: string;
  targetPageId?: string;
  appendToCurrentPage?: boolean;
}

export interface WebClipIngestResult {
  ok: boolean;
  pageId?: string;
  blockIds: string[];
  skippedReason?: string;
  deduplicated?: boolean;
  error?: string;
  assetCount?: number;
  /** Images the extension supplied but this ingestion could not turn into local assets. */
  missingAssetCount?: number;
}

export interface WebClipSectionRef {
  id: string;
  notebookId: string;
  lockHash?: string;
}

export interface WebClipPageRef {
  id: string;
  sectionId: string;
  lockHash?: string;
}

export interface WebClipBlockRef {
  pageId: string;
  y: number;
  height?: number | null;
}

export interface WebClipTargetActions {
  currentPageId: string | null;
  currentSectionId: string | null;
  sections?: readonly WebClipSectionRef[];
  pages?: readonly WebClipPageRef[];
  unlockedIds?: readonly string[];
  blocks?: readonly WebClipBlockRef[];
  /** Re-check live lock/target state immediately before writing, after async image work. */
  checkWriteAllowed?: (pageId: string) => string | null;
  getBlockHeight?: (blockId: string) => number | null;
  deleteBlocks?: (blockIds: string[]) => void;
  /** Ensures the default "网页剪辑" section exists for the target (or current) notebook. */
  ensureClipSection?: (preferredNotebookId?: string) => WebClipSectionRef | null;
  createPage: (sectionId?: string, title?: string) => string;
  selectPage: (id: string) => void;
  addTextBlock: (
    pageId: string,
    x: number,
    y: number,
    html?: string,
    options?: { focus?: boolean; precisePosition?: boolean; history?: boolean; width?: number },
  ) => string;
  addImageBlock?: (pageId: string, x: number, y: number, blob: Blob, name?: string) => Promise<string>;
  createImageAsset?: (blob: Blob, name?: string) => Promise<{ id: string }>;
  notify?: (message: string) => void;
}
