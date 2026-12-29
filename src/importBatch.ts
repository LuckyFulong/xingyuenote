import * as db from './db.ts';
import { estimateHtmlBlockHeight, runWithConcurrency } from './importHelpers.ts';
import { makeInternalLink } from './links.ts';
import { useStore } from './store.ts';
import {
  BLOCK_DEFAULT_WIDTH,
  MAX_BLOCK_WIDTH,
  MIN_BLOCK_WIDTH,
  type Block,
  type Page,
  type Section,
} from './types.ts';
import { clamp, uid } from './utils.ts';

export { estimateHtmlBlockHeight, runWithConcurrency };

/** Yield one macrotask so the UI can repaint progress bars and handle cancel clicks. */
export function yieldImportFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function createImportPage(params: {
  sectionId: string;
  title: string;
  order: number;
  parentId?: string;
  createdAt?: number;
  tags?: string[];
}): Page {
  const now = Date.now();
  const createdAt = typeof params.createdAt === 'number' && Number.isFinite(params.createdAt) && params.createdAt > 0
    ? params.createdAt
    : now;
  return {
    id: uid('pg'),
    sectionId: params.sectionId,
    title: params.title || '未命名页面',
    order: params.order,
    ...(params.parentId ? { parentId: params.parentId } : {}),
    ...(params.tags && params.tags.length > 0 ? { tags: params.tags } : {}),
    createdAt,
    updatedAt: now,
  };
}

export function createImportTextBlock(
  pageId: string,
  x: number,
  y: number,
  html: string,
  z: number,
  options?: { width?: number; bg?: string | null; precisePosition?: boolean },
): Block {
  return {
    id: uid('blk'),
    pageId,
    type: 'text',
    x: Math.max(0, options?.precisePosition ? x : Math.round(x)),
    y: Math.max(0, options?.precisePosition ? y : Math.round(y)),
    width: typeof options?.width === 'number' && Number.isFinite(options.width)
      ? clamp(Math.round(options.width), MIN_BLOCK_WIDTH, MAX_BLOCK_WIDTH)
      : BLOCK_DEFAULT_WIDTH,
    html,
    table: null,
    image: null,
    z,
    bg: options?.bg ?? null,
    updatedAt: Date.now(),
  };
}

export function createImportLinkBlock(
  pageId: string,
  x: number,
  y: number,
  targetPageId: string,
  title: string,
  z: number,
  options?: { width?: number; bg?: string | null },
): Block {
  return {
    id: uid('blk'),
    pageId,
    type: 'text',
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: typeof options?.width === 'number' && Number.isFinite(options.width)
      ? clamp(Math.round(options.width), MIN_BLOCK_WIDTH, MAX_BLOCK_WIDTH)
      : 240,
    html: `<p>${makeInternalLink(targetPageId, title)}</p>`,
    table: null,
    image: null,
    z,
    bg: options?.bg ?? 'link',
    updatedAt: Date.now(),
  };
}

export function createImportAttachmentBlock(
  pageId: string,
  x: number,
  y: number,
  info: { assetId: string; name: string; size: number; mime: string },
  z: number,
): Block {
  const isAudio = (info.mime || '').startsWith('audio/');
  return {
    id: uid('blk'),
    pageId,
    type: 'attachment',
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: isAudio ? 380 : 340,
    html: '',
    table: null,
    image: null,
    attachment: {
      assetId: info.assetId,
      name: info.name || 'attachment',
      size: info.size,
      mime: info.mime || 'application/octet-stream',
    },
    z,
    bg: null,
    updatedAt: Date.now(),
  };
}

/**
 * Chunked O(N) importer commit buffer.
 * Accumulates sections/pages/blocks/page-patches and flushes them to Zustand + SQLite
 * in bounded chunks (~120 items) instead of cloning store arrays on every single page/block.
 */
export class ImportBatchBuffer {
  private sections: Section[] = [];
  private pages: Page[] = [];
  private blocks: Block[] = [];
  private updatedPages = new Map<string, Partial<Page>>();
  private pendingOps = 0;
  private readonly chunkSize: number;

  constructor(chunkSize = 120) {
    this.chunkSize = Math.max(10, chunkSize);
  }

  addSection(section: Section): void {
    this.sections.push(section);
    this.pendingOps += 1;
  }

  addPage(page: Page): void {
    this.pages.push(page);
    this.pendingOps += 1;
  }

  addBlock(block: Block): void {
    this.blocks.push(block);
    this.pendingOps += 1;
  }

  patchPage(id: string, patch: Partial<Page>): void {
    const buffered = this.pages.find((p) => p.id === id);
    if (buffered) {
      Object.assign(buffered, patch);
      return;
    }
    const prev = this.updatedPages.get(id);
    this.updatedPages.set(id, prev ? { ...prev, ...patch } : { ...patch });
    this.pendingOps += 1;
  }

  get size(): number {
    return this.pendingOps;
  }

  async maybeFlush(): Promise<void> {
    if (this.pendingOps >= this.chunkSize) {
      await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (
      this.sections.length === 0
      && this.pages.length === 0
      && this.blocks.length === 0
      && this.updatedPages.size === 0
    ) {
      this.pendingOps = 0;
      return;
    }
    const sections = this.sections;
    const pages = this.pages;
    const blocks = this.blocks;
    const updatedPages = Array.from(this.updatedPages.entries()).map(([id, patch]) => ({ id, patch }));
    this.sections = [];
    this.pages = [];
    this.blocks = [];
    this.updatedPages.clear();
    this.pendingOps = 0;

    useStore.getState().commitImportBatch({
      sections,
      pages,
      blocks,
      updatedPages,
    });
    await db.flush();
    await yieldImportFrame();
  }
}
