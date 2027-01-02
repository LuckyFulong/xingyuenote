import { createAsset, createFileAsset, imageDataFor, registerPreStagedFileAsset } from '../../assets';
import { extractSearchableAttachmentText } from '../../attachmentVault';
import { blockToText } from '../../blocks';
import * as db from '../../db';
import { isVisuallyEmpty, sanitizeHtml } from '../../editor';
import { cloneBlock } from '../../history';
import { shiftAnchoredStrokes } from '../../inkGeometry';
import { layoutBlocks } from '../../layout';
import { makeInternalLink } from '../../links';
import { isPageLocked } from '../../security';
import { tableBlockToDocument } from '../../tableDocument';
import {
  BLOCK_BG_OPTIONS,
  isCustomBlockBg,
  BLOCK_DEFAULT_WIDTH,
  MAX_BLOCK_WIDTH,
  MIN_BLOCK_WIDTH,
  type Block,
  type BlockConnector,
  type InkData,
  type Page,
} from '../../types';
import { clamp, uid } from '../../utils';
import { clipboardHtmlForBlock, emptyTable, encodeClipboardBlocks, placePastedBlocks } from '../helpers';
import { schedulePageTouch, storeRuntime } from '../runtime';
import type { EditorState, StoreGet, StoreSet } from '../types';

type BlocksSliceKeys =
  | 'addTextBlock'
  | 'addTableBlock'
  | 'addImageBlock'
  | 'addAttachmentBlock'
  | 'addInkBlock'
  | 'applyRichTemplate'
  | 'addLinkBlock'
  | 'updateBlock'
  | 'applyBatchBlockReplace'
  | 'deleteBlock'
  | 'discardBlock'
  | 'pruneEphemeralBlocks'
  | 'bringToFront'
  | 'bringSelectionToFront'
  | 'consumeFocus'
  | 'clearFlash'
  | 'locateBlock'
  | 'selectBlock'
  | 'selectMany'
  | 'clearSelection'
  | 'beginDrag'
  | 'applyDrag'
  | 'endDrag'
  | 'resizeBlock'
  | 'resizeBlockHeight'
  | 'shiftBlocks'
  | 'applyVerticalSpace'
  | 'nudgeSelection'
  | 'alignSelection'
  | 'distributeSelection'
  | 'sendToBack'
  | 'sendSelectionToBack'
  | 'setSelectionBg'
  | 'deleteSelection'
  | 'duplicateSelection'
  | 'copySelection'
  | 'cutSelection'
  | 'pasteClipboard'
  | 'pasteBlocks'
  | 'setClipboardSource'
  | 'copyImage'
  | 'copyTable'
  | 'addPageOverlayStroke'
  | 'updatePageOverlayStrokes'
  | 'addPageConnector'
  | 'updatePageConnector'
  | 'deletePageConnector'
  | 'setPageConnectors';

export function createBlocksSlice(set: StoreSet, get: StoreGet): Pick<EditorState, BlocksSliceKeys> {
  const pruneOrphanConnectors = (pageId: string, removedIds: Set<string>): Page | null => {
    const page = get().pages.find((p) => p.id === pageId);
    if (!page?.connectors?.length) return null;
    const kept = page.connectors.filter(
      (c) => !removedIds.has(c.fromBlockId) && !removedIds.has(c.toBlockId),
    );
    if (kept.length === page.connectors.length) return null;
    return { ...page, connectors: kept.length > 0 ? kept : undefined, updatedAt: Date.now() };
  };

  return {
    addTextBlock(pageId, x, y, html = '', options) {
      if (get().demoMode) return '';
      const ephemeral = isVisuallyEmpty(html);
      if (!ephemeral && options?.history !== false) get().pushSnapshot('insert');
      const pageBlocks = get().blocks.filter((b) => b.pageId === pageId);
      const block: Block = {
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
        z: pageBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 1,
        bg: null,
        updatedAt: Date.now(),
      };
      if (ephemeral) {
        storeRuntime.ephemeralBlockIds.add(block.id);
      }
      set({ blocks: [...get().blocks, block], ...(options?.focus === false ? {} : { focusBlockId: block.id }) });
      if (!ephemeral) {
        db.persistPut('blocks', block);
      }
      return block.id;
    },

    addTableBlock(pageId, x, y, rows = 3, cols = 3, options) {
      if (get().demoMode) return '';
      const width = options?.width ?? 600;
      if (options?.history !== false) get().pushSnapshot('insert');
      const pageBlocks = get().blocks.filter((b) => b.pageId === pageId);
      const block: Block = {
        id: uid('blk'),
        pageId,
        type: 'table',
        x: Math.max(0, options?.precisePosition ? x : Math.round(x)),
        y: Math.max(0, options?.precisePosition ? y : Math.round(y)),
        width,
        html: '',
        table: emptyTable(cols, rows, width),
        image: null,
        z: pageBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 1,
        bg: null,
        updatedAt: Date.now(),
      };
      set({ blocks: [...get().blocks, block], ...(options?.focus === false ? {} : { focusBlockId: block.id }) });
      db.persistPut('blocks', block);
      return block.id;
    },

    async addImageBlock(pageId, x, y, blob, name) {
      let asset;
      try {
        asset = await createAsset(blob, name, { targetPageId: pageId });
      } catch (error) {
        get().notify((error as Error).message);
        return '';
      }
      const image = imageDataFor(asset);
      get().pushSnapshot('insert');
      const pageBlocks = get().blocks.filter((b) => b.pageId === pageId);
      const block: Block = {
        id: uid('blk'),
        pageId,
        type: 'image',
        x: Math.max(0, Math.round(x)),
        y: Math.max(0, Math.round(y)),
        width: image.width,
        html: '',
        table: null,
        image,
        z: pageBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 1,
        bg: null,
        updatedAt: Date.now(),
      };
      set({ blocks: [...get().blocks, block] });
      db.persistPut('blocks', block);
      return block.id;
    },

    async addAttachmentBlock(pageId, x, y, blob, name, mime, audio, options) {
      if (get().demoMode) return '';
      let asset;
      let extractedText: string | undefined;
      try {
        const assetPromise = options?.preStaged
          ? registerPreStagedFileAsset({
              ...options.preStaged,
              name,
              mime,
              targetPageId: pageId,
            }).then((registered) => registered ?? createFileAsset(blob, name, mime, { targetPageId: pageId }))
          : createFileAsset(blob, name, mime, { targetPageId: pageId });
        [asset, extractedText] = await Promise.all([
          assetPromise,
          extractSearchableAttachmentText(blob, name, mime),
        ]);
      } catch (error) {
        get().notify((error as Error).message);
        return '';
      }
      if (options?.history !== false) get().pushSnapshot('insert');
      const pageBlocks = get().blocks.filter((b) => b.pageId === pageId);
      const isAudio = Boolean(audio) || (asset.mime || '').startsWith('audio/');
      const block: Block = {
        id: uid('blk'),
        pageId,
        type: 'attachment',
        x: Math.max(0, options?.precisePosition ? x : Math.round(x)),
        y: Math.max(0, options?.precisePosition ? y : Math.round(y)),
        width: isAudio ? 380 : 340,
        html: '',
        table: null,
        image: null,
        attachment: {
          assetId: asset.id,
          name: name || asset.name,
          size: options?.preStaged ? options.preStaged.size : blob.size,
          mime: asset.mime,
          ...(extractedText ? { extractedText } : {}),
          ...(audio ? { audio } : {}),
        },
        z: pageBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 1,
        bg: null,
        updatedAt: Date.now(),
      };
      set({
        blocks: [...get().blocks, block],
        ...(options?.select === false ? {} : { selection: [block.id] }),
      });
      db.persistPut('blocks', block);
      return block.id;
    },

    addInkBlock(pageId, x, y, ink, options) {
      if (get().demoMode) return '';
      if (options?.history !== false) get().pushSnapshot('insert');
      const pageBlocks = get().blocks.filter((b) => b.pageId === pageId);
      const initialInk: InkData = ink ?? { width: 480, height: 260, strokes: [] };
      const block: Block = {
        id: uid('blk'),
        pageId,
        type: 'ink',
        x: Math.max(0, options?.precisePosition ? x : Math.round(x)),
        y: Math.max(0, options?.precisePosition ? y : Math.round(y)),
        width: Math.max(MIN_BLOCK_WIDTH, Math.min(MAX_BLOCK_WIDTH, initialInk.width)),
        html: '',
        table: null,
        image: null,
        ink: initialInk,
        z: pageBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 1,
        bg: null,
        updatedAt: Date.now(),
      };
      set({ blocks: [...get().blocks, block], selection: [block.id] });
      db.persistPut('blocks', block);
      return block.id;
    },

    applyRichTemplate(pageId, template, baseY = 80) {
      if (get().demoMode) return '';
      const page = get().pages.find((p) => p.id === pageId);
      if (!page) return '';
      const existingBlocks = get().blocks.filter((b) => b.pageId === pageId);
      const blueprints = template.blocks ?? [];
      const strokes = template.overlayStrokes ?? [];
      if (!blueprints.length && !strokes.length) return '';

      if (get().currentPageId === pageId) {
        get().pushSnapshot('template');
      }

      const minY = blueprints.length > 0 ? Math.min(...blueprints.map((b) => b.y)) : 80;
      const offsetY = Math.round(baseY - minY);
      const maxZ = existingBlocks.reduce((m, b) => Math.max(m, b.z), 0);
      const now = Date.now();
      const created: Block[] = blueprints.map((bp, idx) => {
        const raw: Block = {
          id: uid('blk'),
          pageId,
          type: bp.type,
          x: Math.max(0, Math.round(bp.x)),
          y: Math.max(0, Math.round(bp.y + offsetY)),
          width: bp.width,
          ...(bp.height !== undefined ? { height: bp.height } : {}),
          ...(bp.positionLocked !== undefined ? { positionLocked: bp.positionLocked } : {}),
          html: bp.html,
          table: bp.table ? structuredClone(bp.table) : null,
          ...(bp.image ? { image: structuredClone(bp.image) } : {}),
          ...(bp.attachment ? { attachment: structuredClone(bp.attachment) } : {}),
          ...(bp.ink ? { ink: structuredClone(bp.ink) } : {}),
          z: maxZ + idx + 1,
          bg: bp.bg,
          updatedAt: now,
        };
        return tableBlockToDocument(raw);
      });

      let nextPages = get().pages;
      let updatedPage: Page | undefined;
      if (strokes.length > 0) {
        const shiftedStrokes = strokes.map((s) => ({
          ...structuredClone(s),
          anchorBlockId: undefined,
          points: s.points.map(([px, py]) => [px, py + offsetY] as [number, number]),
        }));
        updatedPage = {
          ...page,
          overlayStrokes: [...(page.overlayStrokes ?? []), ...shiftedStrokes],
          updatedAt: now,
        };
        nextPages = nextPages.map((p) => (p.id === pageId ? updatedPage! : p));
      }

      set({
        blocks: [...get().blocks, ...created],
        pages: nextPages,
        focusBlockId: created[0]?.id ?? null,
      });
      created.forEach((blk) => {
        storeRuntime.touchedBlockIdsDuringBoot.add(blk.id);
        db.persistPut('blocks', blk);
      });
      if (updatedPage) db.persistPut('pages', updatedPage);
      return created[0]?.id ?? '';
    },

    addLinkBlock(pageId, x, y, targetPageId, title, options) {
      if (options?.history !== false) get().pushSnapshot('insert');
      const pageBlocks = get().blocks.filter((b) => b.pageId === pageId);
      const block: Block = {
        id: uid('blk'),
        pageId,
        type: 'text',
        x: Math.max(0, Math.round(x)),
        y: Math.max(0, Math.round(y)),
        width: 240,
        html: `<p>${makeInternalLink(targetPageId, title)}</p>`,
        table: null,
        image: null,
        z: pageBlocks.reduce((m, b) => Math.max(m, b.z), 0) + 1,
        bg: 'link',
        updatedAt: Date.now(),
      };
      set({ blocks: [...get().blocks, block], focusBlockId: null });
      db.persistPut('blocks', block);
      return block.id;
    },

    updateBlock(id, patch, options = {}) {
      if (get().demoMode) return;
      const prev = get().blocks.find((b) => b.id === id);
      if (!prev) return;

      if (prev.positionLocked && (patch.x !== undefined || patch.y !== undefined)) {
        const { x: _x, y: _y, ...remaining } = patch;
        patch = remaining;
        if (Object.keys(patch).length === 0) return;
      }

      const wasEphemeral = storeRuntime.ephemeralBlockIds.has(id);
      const minWidth = prev.type === 'attachment' ? 84 : MIN_BLOCK_WIDTH;
      const next: Block = {
        ...prev,
        ...patch,
        width:
          patch.width !== undefined
            ? clamp(patch.width, minWidth, MAX_BLOCK_WIDTH)
            : prev.width,
        updatedAt: Date.now(),
      };

      if (wasEphemeral) {
        const stillEmpty =
          next.type === 'text' &&
          isVisuallyEmpty(next.html) &&
          !next.table &&
          !next.image &&
          !next.attachment &&
          !next.ink &&
          !next.bg;
        if (stillEmpty) {
          set({ blocks: get().blocks.map((b) => (b.id === id ? next : b)) });
          return;
        }
        storeRuntime.ephemeralBlockIds.delete(id);
      }

      const patchKeys = Object.keys(patch);
      const pureZ = patchKeys.length === 1 && patch.z !== undefined;
      if (!pureZ && options.history !== false) {
        // Content-ish edits merge into one undo step; geometry edits do not.
        const isContent =
          patch.html !== undefined || patch.table !== undefined || patch.image !== undefined || patch.ink !== undefined || patch.attachment !== undefined;
        get().pushSnapshot(isContent ? 'typing' : 'layout', isContent ? `${prev.pageId}:${id}` : undefined);
      }

      set({ blocks: get().blocks.map((b) => (b.id === id ? next : b)) });
      storeRuntime.touchedBlockIdsDuringBoot.add(id);
      db.persistPut('blocks', next);

      schedulePageTouch(next.pageId, get, set);
    },

    applyBatchBlockReplace(updates, label = 'replace') {
      if (get().demoMode || updates.length === 0) return;
      const pageId = get().currentPageId;
      if (!pageId) return;
      const updateMap = new Map(updates.map((u) => [u.id, u]));
      const targets = get().blocks.filter((b) => b.pageId === pageId && updateMap.has(b.id));
      if (targets.length === 0) return;
      get().pushSnapshot(label);
      const now = Date.now();
      const touched: Block[] = [];
      const nextBlocks = get().blocks.map((b) => {
        if (b.pageId !== pageId) return b;
        const patch = updateMap.get(b.id);
        if (!patch) return b;
        const updated: Block = {
          ...b,
          ...(patch.html !== undefined ? { html: patch.html } : {}),
          ...(patch.table !== undefined ? { table: patch.table } : {}),
          updatedAt: now,
        };
        touched.push(updated);
        storeRuntime.touchedBlockIdsDuringBoot.add(b.id);
        return updated;
      });
      set({ blocks: nextBlocks });
      for (const block of touched) db.persistPut('blocks', block);
      schedulePageTouch(pageId, get, set);
    },

    discardBlock(id) {
      if (get().demoMode) return;
      const block = get().blocks.find((b) => b.id === id);
      if (!block) {
        storeRuntime.ephemeralBlockIds.delete(id);
        return;
      }

      if (storeRuntime.ephemeralBlockIds.delete(id)) {
        set({
          blocks: get().blocks.filter((b) => b.id !== id),
          selection: get().selection.filter((item) => item !== id),
          ...(get().focusBlockId === id ? { focusBlockId: null } : {}),
        });
        return;
      }

      // An empty box that never got typed into leaves no history either: drop
      // the "insert" snapshot that created it, if that is the one on top for the same page.
      const stack = get().undoStack;
      const last = stack[stack.length - 1];
      if (last && last.pageId === block.pageId && last.label === 'insert' && !last.blocks.some((b) => b.id === id)) {
        set({ undoStack: stack.slice(0, -1) });
      }

      storeRuntime.deletedBlockIdsDuringBoot.add(id);
      const nextPage = pruneOrphanConnectors(block.pageId, new Set([id]));
      set({
        blocks: get().blocks.filter((b) => b.id !== id),
        selection: get().selection.filter((item) => item !== id),
        ...(nextPage ? { pages: get().pages.map((p) => (p.id === nextPage.id ? nextPage : p)) } : {}),
      });
      db.persistDelete('blocks', id);
      if (nextPage) db.persistPut('pages', nextPage);
    },

    pruneEphemeralBlocks(pageId) {
      if (storeRuntime.ephemeralBlockIds.size === 0) return;
      const state = get();
      const toDrop = new Set<string>();
      for (const block of state.blocks) {
        if (!storeRuntime.ephemeralBlockIds.has(block.id)) continue;
        if (pageId && block.pageId !== pageId) continue;
        toDrop.add(block.id);
      }
      if (toDrop.size === 0) return;
      for (const id of toDrop) storeRuntime.ephemeralBlockIds.delete(id);
      set({
        blocks: state.blocks.filter((b) => !toDrop.has(b.id)),
        selection: state.selection.filter((item) => !toDrop.has(item)),
        ...(state.focusBlockId && toDrop.has(state.focusBlockId) ? { focusBlockId: null } : {}),
      });
    },

    deleteBlock(id, options) {
      if (get().demoMode) return;
      const block = get().blocks.find((b) => b.id === id);
      if (!block) {
        storeRuntime.ephemeralBlockIds.delete(id);
        return;
      }
      if (storeRuntime.ephemeralBlockIds.delete(id)) {
        set({
          blocks: get().blocks.filter((b) => b.id !== id),
          selection: get().selection.filter((item) => item !== id),
          ...(get().focusBlockId === id ? { focusBlockId: null } : {}),
        });
        return;
      }

      get().pushSnapshot('delete');
      storeRuntime.deletedBlockIdsDuringBoot.add(id);
      const nextPage = pruneOrphanConnectors(block.pageId, new Set([id]));
      set({
        blocks: get().blocks.filter((b) => b.id !== id),
        selection: get().selection.filter((item) => item !== id),
        ...(nextPage ? { pages: get().pages.map((p) => (p.id === nextPage.id ? nextPage : p)) } : {}),
      });
      db.persistDelete('blocks', id);
      if (nextPage) db.persistPut('pages', nextPage);
      schedulePageTouch(block.pageId, get, set);
      if (options?.toast !== false) get().notify('已删除内容块（可用 Ctrl+Z 撤销）');
    },

    bringToFront(id, options = {}) {
      const current = get().blocks.find((b) => b.id === id);
      if (!current) return;
      const maxZ = get().blocks.reduce((m, b) => Math.max(m, b.z), 0);
      if (current.z === maxZ) return;
      if (options.history) get().pushSnapshot('z');
      get().updateBlock(id, { z: maxZ + 1 });
    },

    /** Raise the whole selection, keeping the relative stacking order. */
    bringSelectionToFront() {
      const pageId = get().currentPageId;
      const ids = new Set(get().selection);
      if (ids.size === 0 || !pageId) return;
      const ordered = get().blocks.filter((b) => b.pageId === pageId && ids.has(b.id)).sort((a, b) => a.z - b.z);
      if (ordered.length === 0) return;
      const maxZ = get().blocks.filter((b) => b.pageId === pageId).reduce((m, b) => Math.max(m, b.z), 0);
      const levels = new Map(ordered.map((block, index) => [block.id, maxZ + index + 1]));
      get().pushSnapshot('z');
      const blocks = get().blocks.map((block) =>
        levels.has(block.id) ? { ...block, z: levels.get(block.id)!, updatedAt: Date.now() } : block,
      );
      set({ blocks });
      for (const block of blocks) {
        if (levels.has(block.id)) {
          storeRuntime.touchedBlockIdsDuringBoot.add(block.id);
          db.persistPut('blocks', block);
        }
      }
    },

    consumeFocus() {
      set({ focusBlockId: null });
    },

    selectBlock(id, additive = false) {
      if (!id) {
        set({ selection: [] });
        return;
      }
      const current = get().selection;
      if (!additive) {
        set({ selection: current.length === 1 && current[0] === id ? current : [id] });
        return;
      }
      set({
        selection: current.includes(id)
          ? current.filter((item) => item !== id)
          : [...current, id],
      });
    },

    selectMany(ids) {
      set({ selection: ids });
    },

    clearSelection() {
      if (get().selection.length === 0) return;
      set({ selection: [] });
    },

    beginDrag(ids, options = {}) {
      if (get().demoMode) return;
      const origins: Record<string, { x: number; y: number }> = {};
      for (const block of get().blocks) {
        if (ids.includes(block.id) && !block.positionLocked) origins[block.id] = { x: block.x, y: block.y };
      }
      if (Object.keys(origins).length === 0) return;
      if (options.history !== false) get().pushSnapshot('layout');
      set({ dragOrigins: origins });
    },

    applyDrag(dx, dy) {
      const origins = get().dragOrigins;
      if (!origins) return;
      const blockDeltas = new Map<string, { dx: number; dy: number }>();
      const touchedPages = new Set<string>();
      const nextBlocks = get().blocks.map((block) => {
        const origin = origins[block.id];
        if (!origin || block.positionLocked) return block;
        const x = Math.max(0, Math.round(origin.x + dx));
        const y = Math.max(0, Math.round(origin.y + dy));
        if (block.x === x && block.y === y) return block;
        blockDeltas.set(block.id, { dx: x - block.x, dy: y - block.y });
        touchedPages.add(block.pageId);
        return { ...block, x, y };
      });

      if (blockDeltas.size === 0) return;

      let pagesChanged = false;
      const nextPages = get().pages.map((page) => {
        if (!touchedPages.has(page.id) || !page.overlayStrokes?.length) return page;
        const shifted = shiftAnchoredStrokes(page.overlayStrokes, blockDeltas);
        if (!shifted) return page;
        pagesChanged = true;
        return { ...page, overlayStrokes: shifted };
      });

      set(pagesChanged ? { blocks: nextBlocks, pages: nextPages } : { blocks: nextBlocks });
    },

    endDrag() {
      const origins = get().dragOrigins;
      if (!origins) return;
      set({ dragOrigins: null });
      const touchedPages = new Set<string>();
      for (const block of get().blocks) {
        if (origins[block.id]) {
          db.persistPut('blocks', block);
          touchedPages.add(block.pageId);
        }
      }
      for (const page of get().pages) {
        if (touchedPages.has(page.id) && page.overlayStrokes?.length) {
          db.persistPut('pages', page);
        }
      }
    },

    /** Width changes during a resize drag: no snapshot, the caller pushes one. */
    resizeBlock(id, width) {
      const block = get().blocks.find((b) => b.id === id);
      if (!block) return;
      const minWidth = block.type === 'attachment' ? 84 : MIN_BLOCK_WIDTH;
      const w = clamp(Math.round(width), minWidth, MAX_BLOCK_WIDTH);
      if (block.width === w) return;

      let next: Block;
      if (block.type === 'table' && block.table) {
        // A table's box is its columns, so scale them proportionally.
        const currentSum = block.table.colWidths.reduce((a, b) => a + b, 0);
        if (currentSum <= 0) return;
        const ratio = w / currentSum;
        const nextWidths = block.table.colWidths.map((col) => Math.max(48, Math.round(col * ratio)));
        next = {
          ...block,
          width: nextWidths.reduce((a, b) => a + b, 0),
          table: { ...block.table, colWidths: nextWidths },
          updatedAt: Date.now(),
        };
      } else if (block.type === 'image' && block.image) {
        next = { ...block, width: w, image: { ...block.image, width: w }, updatedAt: Date.now() };
      } else {
        next = { ...block, width: w, updatedAt: Date.now() };
      }

      set({ blocks: get().blocks.map((b) => (b.id === id ? next : b)) });
      db.persistPut('blocks', next);
    },

    resizeBlockHeight(id, height) {
      const block = get().blocks.find((b) => b.id === id);
      if (!block) return;
      const next: Block = { ...block, height, updatedAt: Date.now() };
      set({ blocks: get().blocks.map((b) => (b.id === id ? next : b)) });
      db.persistPut('blocks', next);
    },

    shiftBlocks(updates) {
      if (updates.length === 0) return;
      const target = new Map(updates.map((u) => [u.id, u.y]));
      const next = get().blocks.map((b) => {
        const y = target.get(b.id);
        if (y === undefined || b.positionLocked || b.y === y) return b;
        return { ...b, y };
      });
      set({ blocks: next });
      for (const block of next) {
        if (target.has(block.id)) db.persistPut('blocks', block);
      }
    },

    applyVerticalSpace(pageId, blockUpdates, nextStrokes, options) {
      const target = new Map(blockUpdates.map((u) => [u.id, u.y]));
      const touchedBlocks: Block[] = [];
      const nextBlocks = target.size > 0
        ? get().blocks.map((b) => {
            if (b.pageId !== pageId || b.positionLocked) return b;
            const y = target.get(b.id);
            if (y === undefined) return b;
            const updated = b.y === y ? b : { ...b, y };
            touchedBlocks.push(updated);
            return updated;
          })
        : get().blocks;

      let touchedPage: Page | null = null;
      const nextPages = nextStrokes
        ? get().pages.map((p) => {
            if (p.id !== pageId) return p;
            touchedPage = { ...p, overlayStrokes: nextStrokes };
            return touchedPage;
          })
        : get().pages;

      set({ blocks: nextBlocks, pages: nextPages });

      if (options?.persist !== false) {
        for (const block of touchedBlocks) db.persistPut('blocks', block);
        if (touchedPage) db.persistPut('pages', touchedPage);
      }
    },

    nudgeSelection(dx, dy) {
      const pageId = get().currentPageId;
      if (!pageId) return;
      const ids = get().selection.filter((id) => get().blocks.some((b) => b.id === id && b.pageId === pageId && !b.positionLocked));
      if (ids.length === 0) return;
      if (dx === 0 && dy === 0) return;
      get().pushSnapshot('nudge');
      const idSet = new Set(ids);
      const next = get().blocks.map((b) =>
        idSet.has(b.id)
          ? { ...b, x: Math.max(0, b.x + dx), y: Math.max(0, b.y + dy) }
          : b,
      );
      set({ blocks: next });
      for (const block of next) {
        if (idSet.has(block.id)) {
          storeRuntime.touchedBlockIdsDuringBoot.add(block.id);
          db.persistPut('blocks', block);
        }
      }
    },

    alignSelection(alignment, sizes = {}) {
      const { blocks, selection, currentPageId } = get();
      if (!currentPageId) return;
      const pageSelection = selection.filter((id) => blocks.some((b) => b.id === id && b.pageId === currentPageId));
      if (pageSelection.length === 0) return;
      const next = layoutBlocks(blocks, pageSelection, alignment, sizes);
      if (next === blocks) return;
      get().pushSnapshot('layout');
      set({ blocks: next });
      const selectedIds = new Set(pageSelection);
      for (const block of next) {
        if (selectedIds.has(block.id) && !block.positionLocked) {
          storeRuntime.touchedBlockIdsDuringBoot.add(block.id);
          db.persistPut('blocks', block);
        }
      }
    },

    distributeSelection(axis, sizes = {}) {
      const { blocks, selection, currentPageId } = get();
      if (!currentPageId) return;
      const pageSelection = selection.filter((id) => blocks.some((b) => b.id === id && b.pageId === currentPageId));
      if (pageSelection.length === 0) return;
      const next = layoutBlocks(blocks, pageSelection, axis === 'horizontal' ? 'distribute-horizontal' : 'distribute-vertical', sizes);
      if (next === blocks) return;
      get().pushSnapshot('layout');
      set({ blocks: next });
      const selectedIds = new Set(pageSelection);
      for (const block of next) {
        if (selectedIds.has(block.id) && !block.positionLocked) {
          storeRuntime.touchedBlockIdsDuringBoot.add(block.id);
          db.persistPut('blocks', block);
        }
      }
    },

    sendToBack(id, options = {}) {
      const block = get().blocks.find((b) => b.id === id);
      if (!block) return;
      const minZ = get().blocks.reduce((m, b) => Math.min(m, b.z), Number.POSITIVE_INFINITY);
      if (block.z === minZ) return;
      if (options.history) get().pushSnapshot('z');
      get().updateBlock(id, { z: minZ - 1 });
    },

    /** Lower the whole selection, keeping the relative stacking order. */
    sendSelectionToBack() {
      const pageId = get().currentPageId;
      const ids = new Set(get().selection);
      if (ids.size === 0 || !pageId) return;
      const ordered = get().blocks.filter((b) => b.pageId === pageId && ids.has(b.id)).sort((a, b) => a.z - b.z);
      if (ordered.length === 0) return;
      const minZ = get().blocks.filter((b) => b.pageId === pageId).reduce((m, b) => Math.min(m, b.z), Number.POSITIVE_INFINITY);
      const levels = new Map(
        ordered.map((block, index) => [block.id, minZ - ordered.length + index]),
      );
      get().pushSnapshot('z');
      const blocks = get().blocks.map((block) =>
        levels.has(block.id) ? { ...block, z: levels.get(block.id)!, updatedAt: Date.now() } : block,
      );
      set({ blocks });
      for (const block of blocks) {
        if (levels.has(block.id)) {
          storeRuntime.touchedBlockIdsDuringBoot.add(block.id);
          db.persistPut('blocks', block);
        }
      }
    },

    /** Paint the picked boxes (or the given one) with a background tone. */
    setSelectionBg(bg) {
      const pageId = get().currentPageId;
      const ids = get().selection;
      if (ids.length === 0 || !pageId) return;
      const idSet = new Set(ids);
      const targets = get().blocks.filter((b) => b.pageId === pageId && idSet.has(b.id));
      if (targets.length === 0) return;
      // Re-picking the colour that is already there must not cost an undo step.
      if (targets.every((b) => (b.bg ?? null) === bg)) return;
      get().pushSnapshot('bg');
      const targetIds = new Set(targets.map((b) => b.id));
      const next = get().blocks.map((b) => (targetIds.has(b.id) ? { ...b, bg } : b));
      set({ blocks: next });
      for (const block of next) {
        if (targetIds.has(block.id)) {
          storeRuntime.touchedBlockIdsDuringBoot.add(block.id);
          db.persistPut('blocks', block);
        }
      }
    },

    deleteSelection() {
      const pageId = get().currentPageId;
      const ids = get().selection;
      if (ids.length === 0 || !pageId) return;

      const removed = get().blocks.filter((b) => b.pageId === pageId && ids.includes(b.id));
      if (removed.length === 0) {
        set({ selection: [] });
        return;
      }

      // One snapshot for the whole batch, so a single undo brings them all back.
      get().pushSnapshot('delete');

      const removedIds = new Set(removed.map((b) => b.id));
      const nextPage = pruneOrphanConnectors(pageId, removedIds);
      set({
        blocks: get().blocks.filter((b) => !removedIds.has(b.id)),
        selection: [],
        ...(nextPage ? { pages: get().pages.map((p) => (p.id === nextPage.id ? nextPage : p)) } : {}),
      });

      removedIds.forEach((id) => {
        storeRuntime.deletedBlockIdsDuringBoot.add(id);
        db.persistDelete('blocks', id);
      });
      if (nextPage) db.persistPut('pages', nextPage);
      get().notify(
        removed.length === 1
          ? '已删除内容块（可用 Ctrl+Z 撤销）'
          : `已删除 ${removed.length} 个内容块（可用 Ctrl+Z 撤销）`,
      );
    },

    copySelection() {
      const pageId = get().currentPageId;
      const ids = get().selection;
      if (ids.length === 0 || !pageId) return;
      const items = get()
        .blocks.filter((b) => b.pageId === pageId && ids.includes(b.id))
        .map(cloneBlock);
      if (items.length === 0) return;
      set({ clipboard: items, clipboardSource: 'blocks' });
      get().notify(`已复制 ${items.length} 个内容块`);
      // Also reach the OS clipboard: other apps get readable content, and the
      // marker lets another mynote tab paste the boxes with their layout.
      const html = items.map(clipboardHtmlForBlock).join('\n');
      const text = items.map(blockToText).join('\n\n');
      const marker = `<!--mynote-blocks:${encodeClipboardBlocks(items)}-->`;
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        void navigator.clipboard
          .write([
            new ClipboardItem({
              'text/html': new Blob([`${marker}${html}`], { type: 'text/html' }),
              'text/plain': new Blob([text], { type: 'text/plain' }),
            }),
          ])
          .catch(() => {
            /* Permission denied: the in-memory clipboard still works. */
          });
      }
    },

    copyImage(outerHtml) {
      set({ clipboardImage: outerHtml, clipboardSource: 'image' });
      get().notify('已复制图片');
    },

    copyTable(outerHtml, plainText) {
      let plain = plainText ?? '';
      if (!plain && typeof DOMParser !== 'undefined') {
        const doc = new DOMParser().parseFromString(outerHtml, 'text/html');
        const rows = [...doc.querySelectorAll('tr')];
        plain = rows
          .map((row) => [...row.querySelectorAll('th, td')].map((cell) => (cell.textContent ?? '').trim()).join('\t'))
          .join('\n');
      }
      set({
        clipboardTable: outerHtml,
        clipboardTableText: plain,
        clipboardSource: 'table',
        clipboardTableSynced: false,
      });
      const htmlPayload = `<!doctype html><html><body><!--mynote-table-->${outerHtml}</body></html>`;
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        void navigator.clipboard
          .write([
            new ClipboardItem({
              'text/html': new Blob([htmlPayload], { type: 'text/html' }),
              'text/plain': new Blob([plain], { type: 'text/plain' }),
            }),
          ])
          .then(() => {
            if (get().clipboardTable === outerHtml) set({ clipboardTableSynced: true });
          })
          .catch(() => {
            /* Permission denied: keep in-memory table fallback. */
          });
      }
      get().notify('已复制表格，可粘贴到页面或文本框中');
    },

    setClipboardSource(source) {
      if (get().clipboardSource !== source) set({ clipboardSource: source });
    },

    cutSelection() {
      const ids = get().selection;
      if (ids.length === 0) return;
      get().copySelection();
      get().deleteSelection();
    },

    pasteClipboard(point) {
      const clipboard = get().clipboard;
      const pageId = get().currentPageId;
      if (clipboard.length === 0 || !pageId) return;
      get().pushSnapshot('paste');
      const maxZ = get().blocks.reduce((m, b) => Math.max(m, b.z), 0);
      const existing = get().blocks.filter((block) => block.pageId === pageId);
      const positions = placePastedBlocks(clipboard, existing, point);
      const copies: Block[] = clipboard.map((block, index) => ({
        ...cloneBlock(block),
        id: uid('blk'),
        pageId,
        x: positions[index].x,
        y: positions[index].y,
        z: maxZ + index + 1,
        updatedAt: Date.now(),
      }));
      set({
        blocks: [...get().blocks, ...copies],
        selection: copies.map((b) => b.id),
      });
      copies.forEach((block) => db.persistPut('blocks', block));
      get().notify(`已粘贴 ${copies.length} 个内容块`);
    },

    /** Paste boxes copied in another tab (payload carried by the OS clipboard). */
    pasteBlocks(payload, point) {
      const state = get();
      if (state.demoMode) return;
      const pageId = state.currentPageId;
      if (!pageId || !Array.isArray(payload) || payload.length === 0) return;
      const page = state.pages.find((p) => p.id === pageId);
      const section = page ? state.sections.find((s) => s.id === page.sectionId) : undefined;
      if (isPageLocked(page, section, state.unlockedIds)) return;
      const validBg = new Set(BLOCK_BG_OPTIONS.map((o) => o.value));
      const valid = payload
        .slice(0, 100)
        .filter((block): block is Block => Boolean(block) && typeof block === 'object'
          && ['text', 'table', 'image', 'attachment', 'ink'].includes((block as Block).type));
      if (valid.length === 0) return;
      state.pushSnapshot('paste');
      const maxZ = state.blocks.reduce((m, b) => Math.max(m, b.z), 0);
      const existing = state.blocks.filter((block) => block.pageId === pageId);
      const positions = placePastedBlocks(valid, existing, point);
      const copies = valid.map((block, index) => {
        const cloned = cloneBlock(block);
        const sanitizedTable = cloned.table
          ? {
              ...cloned.table,
              rows: Array.isArray(cloned.table.rows)
                ? cloned.table.rows.map((row) => (Array.isArray(row) ? row.map((cell) => sanitizeHtml(String(cell ?? ''))) : []))
                : [],
            }
          : null;
        const base: Block = {
          ...cloned,
          id: uid('blk'),
          pageId,
          x: positions[index].x,
          y: positions[index].y,
          width: Number.isFinite(cloned.width) ? clamp(Math.round(cloned.width), cloned.type === 'attachment' ? 84 : MIN_BLOCK_WIDTH, MAX_BLOCK_WIDTH) : BLOCK_DEFAULT_WIDTH,
          height: typeof cloned.height === 'number' && Number.isFinite(cloned.height) ? Math.max(40, Math.round(cloned.height)) : null,
          bg: (validBg.has(cloned.bg) || isCustomBlockBg(cloned.bg)) ? cloned.bg : null,
          html: cloned.html ? sanitizeHtml(cloned.html) : '',
          table: sanitizedTable,
          z: maxZ + index + 1,
          updatedAt: Date.now(),
        };
        return base.type === 'table' ? tableBlockToDocument(base) : base;
      });
      set({ blocks: [...state.blocks, ...copies], selection: copies.map((b) => b.id) });
      copies.forEach((block) => db.persistPut('blocks', block));
      state.notify(`已粘贴 ${copies.length} 个内容块`);
    },

    duplicateSelection() {
      const pageId = get().currentPageId;
      const ids = get().selection;
      if (ids.length === 0 || !pageId) return;
      const currentBlocks = get().blocks.filter((b) => b.pageId === pageId && ids.includes(b.id));
      if (currentBlocks.length === 0) return;
      get().pushSnapshot('duplicate');
      const maxZ = get().blocks.filter((b) => b.pageId === pageId).reduce((m, b) => Math.max(m, b.z), 0);
      const copies = currentBlocks.map((block, index) => ({
        ...cloneBlock(block),
        id: uid('blk'),
        x: block.x + 24,
        y: block.y + 24,
        z: maxZ + index + 1,
        updatedAt: Date.now(),
      }));
      set({
        blocks: [...get().blocks, ...copies],
        selection: copies.map((b) => b.id),
      });
      copies.forEach((block) => db.persistPut('blocks', block));
      get().notify(`已复制 ${copies.length} 个内容块`);
    },

    clearFlash() {
      set({ flashBlockId: null, flashAssetId: null });
    },

    locateBlock(blockId, options) {
      const block = get().blocks.find((b) => b.id === blockId);
      if (!block) return;
      const page = get().pages.find((p) => p.id === block.pageId);
      if (!page) return;
      const section = get().sections.find((s) => s.id === page.sectionId);
      const samePage = get().currentPageId === page.id;
      set({
        currentPageId: page.id,
        currentSectionId: page.sectionId,
        currentNotebookId: section?.notebookId ?? get().currentNotebookId,
        trashOpen: false,
        galleryOpen: false,
        flashBlockId: blockId,
        flashAssetId: options?.assetId ?? null,
        ...(samePage ? {} : { undoStack: [], redoStack: [], selection: [] }),
      });
    },

    addPageOverlayStroke(pageId, stroke) {
      if (get().demoMode) return;
      const page = get().pages.find((p) => p.id === pageId);
      if (!page) return;
      get().pushSnapshot('insert');
      const nextStrokes = [...(page.overlayStrokes ?? []), stroke];
      const nextPage = { ...page, overlayStrokes: nextStrokes, updatedAt: Date.now() };
      set({ pages: get().pages.map((p) => (p.id === pageId ? nextPage : p)) });
      db.persistPut('pages', nextPage);
    },

    updatePageOverlayStrokes(pageId, strokes, options = {}) {
      if (get().demoMode) return;
      const page = get().pages.find((p) => p.id === pageId);
      if (!page) return;
      if (options.history !== false) get().pushSnapshot('edit');
      const nextPage = { ...page, overlayStrokes: strokes, updatedAt: Date.now() };
      set({ pages: get().pages.map((p) => (p.id === pageId ? nextPage : p)) });
      db.persistPut('pages', nextPage);
    },

    addPageConnector(pageId, input) {
      if (get().demoMode) return null;
      if (!input.fromBlockId || !input.toBlockId || input.fromBlockId === input.toBlockId) return null;
      const page = get().pages.find((p) => p.id === pageId);
      if (!page) return null;
      // Promote any newly created ephemeral endpoint block so it persists alongside the connector.
      for (const blkId of [input.fromBlockId, input.toBlockId]) {
        if (storeRuntime.ephemeralBlockIds.delete(blkId)) {
          const blk = get().blocks.find((b) => b.id === blkId);
          if (blk) {
            storeRuntime.touchedBlockIdsDuringBoot.add(blk.id);
            db.persistPut('blocks', blk);
          }
        }
      }
      const existing = page.connectors ?? [];
      const duplicate = existing.find(
        (c) =>
          c.fromBlockId === input.fromBlockId
          && c.fromSide === input.fromSide
          && c.toBlockId === input.toBlockId
          && c.toSide === input.toSide,
      );
      if (duplicate) return duplicate.id;
      get().pushSnapshot('insert');
      const created: BlockConnector = {
        id: input.id ?? uid('con'),
        fromBlockId: input.fromBlockId,
        fromSide: input.fromSide,
        toBlockId: input.toBlockId,
        toSide: input.toSide,
        ...(input.label ? { label: input.label } : {}),
        ...(input.color ? { color: input.color } : {}),
        ...(input.dashed ? { dashed: true } : {}),
        ...(input.startArrow ? { startArrow: true } : {}),
        endArrow: input.endArrow ?? true,
      };
      const nextPage = { ...page, connectors: [...existing, created], updatedAt: Date.now() };
      set({ pages: get().pages.map((p) => (p.id === pageId ? nextPage : p)) });
      db.persistPut('pages', nextPage);
      return created.id;
    },

    updatePageConnector(pageId, connectorId, patch) {
      if (get().demoMode) return;
      const page = get().pages.find((p) => p.id === pageId);
      if (!page?.connectors?.length) return;
      const idx = page.connectors.findIndex((c) => c.id === connectorId);
      if (idx < 0) return;
      get().pushSnapshot('edit');
      const nextConnectors = page.connectors.map((c) => (c.id === connectorId ? { ...c, ...patch } : c));
      const nextPage = { ...page, connectors: nextConnectors, updatedAt: Date.now() };
      set({ pages: get().pages.map((p) => (p.id === pageId ? nextPage : p)) });
      db.persistPut('pages', nextPage);
    },

    deletePageConnector(pageId, connectorId) {
      if (get().demoMode) return;
      const page = get().pages.find((p) => p.id === pageId);
      if (!page?.connectors?.length) return;
      const nextConnectors = page.connectors.filter((c) => c.id !== connectorId);
      if (nextConnectors.length === page.connectors.length) return;
      get().pushSnapshot('delete');
      const nextPage = {
        ...page,
        connectors: nextConnectors.length > 0 ? nextConnectors : undefined,
        updatedAt: Date.now(),
      };
      set({ pages: get().pages.map((p) => (p.id === pageId ? nextPage : p)) });
      db.persistPut('pages', nextPage);
    },

    setPageConnectors(pageId, connectors, options = {}) {
      if (get().demoMode) return;
      const page = get().pages.find((p) => p.id === pageId);
      if (!page) return;
      if (options.history !== false) get().pushSnapshot('edit');
      const nextPage = {
        ...page,
        connectors: connectors.length > 0 ? connectors : undefined,
        updatedAt: Date.now(),
      };
      set({ pages: get().pages.map((p) => (p.id === pageId ? nextPage : p)) });
      db.persistPut('pages', nextPage);
    },
  };
}
