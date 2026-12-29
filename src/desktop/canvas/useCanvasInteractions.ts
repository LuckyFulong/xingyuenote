import { useCallback } from 'react';
import { flushSync } from 'react-dom';
import { useStore } from '../../store';
import { strokeIntersectsBox, translateStroke } from '../../inkGeometry';
import { computeInsertSpaceShift } from '../../layout';
import { marqueeCatches, normalizeBox } from '../../utils';
import type { Box } from '../../utils';
import { BLOCK_DEFAULT_WIDTH, MAX_BLOCK_WIDTH, MIN_BLOCK_WIDTH, PAGE_TITLE_BAND } from '../../types';
import type { Block, Page } from '../../types';
import { canvasPointer } from '../../linkInsertion';
import { MARQUEE_MIN_DRAG, snapBox, type TrackedBox } from './canvasLayout';

export interface UseCanvasInteractionsParams {
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  guideXRef: React.RefObject<HTMLDivElement | null>;
  guideYRef: React.RefObject<HTMLDivElement | null>;
  pointerCleanupRef: React.MutableRefObject<(() => void) | null>;
  page: Page | undefined;
  blocks: Block[];
  inlineHistoryActive: boolean;
  pageLocked: boolean;
  zoom: number;
  baseWidth: number;
  setSpaceDrag: (drag: { splitY: number; deltaY: number } | null) => void;
  setInsertSpaceMode: (active: boolean) => void;
  setMarquee: (box: Box | null) => void;
  setOverlaySelectedIndices: (indices: number[]) => void;
  createTextBoxAt: (clientX: number, clientY: number) => void;
}

export function useCanvasInteractions({
  surfaceRef,
  scrollRef,
  guideXRef,
  guideYRef,
  pointerCleanupRef,
  page,
  blocks,
  inlineHistoryActive,
  pageLocked,
  zoom,
  baseWidth,
  setSpaceDrag,
  setInsertSpaceMode,
  setMarquee,
  setOverlaySelectedIndices,
  createTextBoxAt,
}: UseCanvasInteractionsParams) {
  /** Surface-relative boxes of every block on the page, measured live. */
  const trackBoxes = (): TrackedBox[] => {
    const surface = surfaceRef.current;
    if (!surface) return [];
    return [...surface.querySelectorAll<HTMLElement>('.block')].map((el) => ({
      id: el.dataset.blockId ?? '',
      x: el.offsetLeft,
      y: el.offsetTop,
      w: el.offsetWidth,
      h: el.offsetHeight,
    }));
  };

  const startMove = useCallback(
    (event: React.PointerEvent, anchorId: string, collapseOnClick: boolean | 'toggle' = false) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const state = useStore.getState();
      if (state.blocks.find((b) => b.id === anchorId)?.positionLocked) return;
      let ids = state.selection;
      if (!ids.includes(anchorId)) {
        state.selectBlock(anchorId, event.shiftKey || event.ctrlKey || event.metaKey);
        ids = useStore.getState().selection;
      }

      // Alt + drag leaves the original behind and drags a copy.
      const isAltDrag = event.altKey;
      if (isAltDrag) {
        // Render the copies before measuring, otherwise trackBoxes() cannot see
        // them yet and the drag bails out with an empty moving set.
        flushSync(() => useStore.getState().duplicateSelection());
        ids = useStore.getState().selection;
      }

      ids = ids.filter((id) => !useStore.getState().blocks.find((b) => b.id === id)?.positionLocked);

      const boxes = trackBoxes();
      const movingIds = new Set(ids);
      const moving = boxes.filter((b) => movingIds.has(b.id));
      const others = boxes.filter((b) => !movingIds.has(b.id));
      if (moving.length === 0) return;

      const bounds = {
        x: Math.min(...moving.map((b) => b.x)),
        y: Math.min(...moving.map((b) => b.y)),
        w: 0,
        h: 0,
      };
      bounds.w = Math.max(...moving.map((b) => b.x + b.w)) - bounds.x;
      bounds.h = Math.max(...moving.map((b) => b.y + b.h)) - bounds.y;

      const surface = surfaceRef.current;
      const liveState = useStore.getState();
      const curPage = liveState.pages.find((p) => p.id === liveState.currentPageId);
      const hasAnchoredStrokes = Boolean(
        curPage?.overlayStrokes?.some((stroke) => stroke.anchorBlockId && movingIds.has(stroke.anchorBlockId)),
      );
      const hasConnectedBlocks = Boolean(
        curPage?.connectors?.some((c) => movingIds.has(c.fromBlockId) || movingIds.has(c.toBlockId)),
      );
      const needsLiveLayoutSync = hasAnchoredStrokes || hasConnectedBlocks;
      const movingNodes: Array<{ el: HTMLElement; originX: number; originY: number }> = [];
      if (surface && !needsLiveLayoutSync) {
        for (const id of ids) {
          const blockData = liveState.blocks.find((b) => b.id === id);
          const el = surface.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`);
          if (blockData && el) {
            movingNodes.push({ el, originX: blockData.x, originY: blockData.y });
          }
        }
      }
      const useGpuTransform = !needsLiveLayoutSync && movingNodes.length === ids.length;

      const startX = event.clientX;
      const startY = event.clientY;
      let started = false;
      let pointerX = startX;
      let pointerY = startY;
      let lastGridSnap = event.ctrlKey || event.metaKey;
      let lastDx = 0;
      let lastDy = 0;
      let lastGuideX: number | null = null;
      let lastGuideY: number | null = null;
      let scrolledX = 0;
      let scrolledY = 0;
      let edgeFrame: number | null = null;
      let moveFrame: number | null = null;
      const scrollRect = scrollRef.current?.getBoundingClientRect() ?? null;
      const AUTO_SCROLL_MARGIN = 48;

      const syncGuides = (gx: number | null, gy: number | null) => {
        if (gx === lastGuideX && gy === lastGuideY) return;
        lastGuideX = gx;
        lastGuideY = gy;
        const xEl = guideXRef.current;
        if (xEl) {
          if (gx !== null) {
            xEl.style.transform = `translate3d(${gx}px, 0, 0)`;
            xEl.style.opacity = '0.55';
          } else {
            xEl.style.opacity = '0';
          }
        }
        const yEl = guideYRef.current;
        if (yEl) {
          if (gy !== null) {
            yEl.style.transform = `translate3d(0, ${gy}px, 0)`;
            yEl.style.opacity = '0.55';
          } else {
            yEl.style.opacity = '0';
          }
        }
      };

      /** Apply the drag using the latest pointer plus auto-scroll distance. */
      const applyMove = (moveEvent?: PointerEvent) => {
        if (moveEvent) {
          pointerX = moveEvent.clientX;
          pointerY = moveEvent.clientY;
          lastGridSnap = moveEvent.ctrlKey || moveEvent.metaKey;
        }
        const scale = useStore.getState().zoom || 1;
        let dx = (pointerX - startX + scrolledX) / scale;
        let dy = (pointerY - startY + scrolledY) / scale;
        if (!started) {
          if (Math.hypot(dx, dy) < 4) return;
          started = true;
          document.body.classList.add('is-dragging');
          if (useGpuTransform) {
            for (const node of movingNodes) node.el.classList.add('is-being-dragged');
          }
          useStore.getState().beginDrag(ids, { history: !isAltDrag });
        }
        let guideX: number | null = null;
        let guideY: number | null = null;
        if (lastGridSnap) {
          const GRID = 20;
          dx = Math.round(dx / GRID) * GRID;
          dy = Math.round(dy / GRID) * GRID;
        } else {
          const snap = snapBox({ ...bounds, x: bounds.x + dx, y: bounds.y + dy }, others);
          dx += snap.dx;
          dy += snap.dy;
          guideX = snap.guideX;
          guideY = snap.guideY;
        }
        lastDx = dx;
        lastDy = dy;
        if (useGpuTransform) {
          for (const node of movingNodes) {
            const tx = Math.max(-node.originX, Math.round(dx));
            const ty = Math.max(-node.originY, Math.round(dy));
            node.el.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
          }
        } else {
          useStore.getState().applyDrag(dx, dy);
        }
        syncGuides(guideX, guideY);
      };

      const isNearScrollEdge = () => {
        if (!scrollRect) return false;
        return (
          pointerX - scrollRect.left < AUTO_SCROLL_MARGIN
          || scrollRect.right - pointerX < AUTO_SCROLL_MARGIN
          || pointerY - scrollRect.top < AUTO_SCROLL_MARGIN
          || scrollRect.bottom - pointerY < AUTO_SCROLL_MARGIN
        );
      };

      /** Nudge the scroll viewport when the pointer reaches its edge. */
      const autoScroll = () => {
        edgeFrame = null;
        const scroll = scrollRef.current;
        if (!scroll || !started || !scrollRect) return;
        const margin = AUTO_SCROLL_MARGIN;
        const speedFor = (distance: number) =>
          Math.max(0, Math.min(18, Math.round(((margin - distance) / margin) * 18)));
        const left = pointerX - scrollRect.left;
        const right = scrollRect.right - pointerX;
        const top = pointerY - scrollRect.top;
        const bottom = scrollRect.bottom - pointerY;
        const vx = left < margin ? -speedFor(left) : right < margin ? speedFor(right) : 0;
        const vy = top < margin ? -speedFor(top) : bottom < margin ? speedFor(bottom) : 0;
        if (vx === 0 && vy === 0) return;
        const beforeX = scroll.scrollLeft;
        const beforeY = scroll.scrollTop;
        scroll.scrollBy({ left: vx, top: vy });
        scrolledX += scroll.scrollLeft - beforeX;
        scrolledY += scroll.scrollTop - beforeY;
        applyMove();
        edgeFrame = window.requestAnimationFrame(autoScroll);
      };

      const onMove = (moveEvent: PointerEvent) => {
        pointerX = moveEvent.clientX;
        pointerY = moveEvent.clientY;
        lastGridSnap = moveEvent.ctrlKey || moveEvent.metaKey;
        if (moveFrame === null) {
          moveFrame = window.requestAnimationFrame(() => {
            moveFrame = null;
            applyMove();
            if (started && edgeFrame === null && isNearScrollEdge()) {
              edgeFrame = window.requestAnimationFrame(autoScroll);
            }
          });
        }
      };
      const clearTransforms = () => {
        for (const node of movingNodes) {
          node.el.style.transform = '';
          node.el.classList.remove('is-being-dragged');
        }
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (moveFrame !== null) {
          window.cancelAnimationFrame(moveFrame);
          moveFrame = null;
        }
        if (edgeFrame !== null) window.cancelAnimationFrame(edgeFrame);
        clearTransforms();
        document.body.classList.remove('is-dragging');
        syncGuides(null, null);
        if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
      };
      const onUp = () => {
        if (moveFrame !== null) {
          window.cancelAnimationFrame(moveFrame);
          moveFrame = null;
          applyMove();
        }
        if (started && useGpuTransform) {
          // Pre-position inline left/top before clearing transform so the block never flickers back for 1 frame.
          for (const node of movingNodes) {
            const nx = Math.max(0, Math.round(node.originX + lastDx));
            const ny = Math.max(0, Math.round(node.originY + lastDy));
            node.el.style.left = `${nx}px`;
            node.el.style.top = `${ny + PAGE_TITLE_BAND}px`;
          }
        }
        cleanup();
        if (!started) {
          useStore.getState().endDrag();
          useStore.getState().bringToFront(anchorId);
          if (collapseOnClick === 'toggle') {
            useStore.getState().selectBlock(anchorId, true);
          } else if (collapseOnClick) {
            // A press without a drag: collapse a multi-selection to this box and focus it for editing.
            useStore.getState().selectBlock(anchorId, false);
            useStore.setState({ focusBlockId: anchorId });
          }
          return;
        }
        if (useGpuTransform) {
          useStore.getState().applyDrag(lastDx, lastDy);
        }
        useStore.getState().bringToFront(anchorId);
        useStore.getState().endDrag();
      };
      pointerCleanupRef.current?.();
      pointerCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [],
  );

  const startResize = useCallback((event: React.PointerEvent, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const state = useStore.getState();
    const block = state.blocks.find((b) => b.id === id);
    if (!block || block.positionLocked) return;

    state.selectBlock(id, false);

    const startX = event.clientX;
    const originWidth = block.width;
    let moved = false;
    let latestX = startX;
    let frame: number | null = null;
    const applyResize = () => {
      if (!moved) {
        if (Math.abs(latestX - startX) < 1) return;
        moved = true;
        useStore.getState().pushSnapshot('layout');
      }
      const scale = useStore.getState().zoom || 1;
      const minW = block.type === 'attachment' ? 84 : MIN_BLOCK_WIDTH;
      const width = Math.min(
        MAX_BLOCK_WIDTH,
        Math.max(minW, originWidth + (latestX - startX) / scale),
      );
      useStore.getState().resizeBlock(id, width);
    };
    const onMove = (moveEvent: PointerEvent) => {
      latestX = moveEvent.clientX;
      if (frame === null) {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          applyResize();
        });
      }
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
        applyResize();
      }
      document.body.classList.remove('is-resizing');
      if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
    };
    pointerCleanupRef.current?.();
    pointerCleanupRef.current = cleanup;
    document.body.classList.add('is-resizing');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  }, []);

  /** Drag the bottom edge to pin a taller box (content can still grow it). */
  const startResizeHeight = useCallback((event: React.PointerEvent, id: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const state = useStore.getState();
    const block = state.blocks.find((b) => b.id === id);
    if (!block || block.positionLocked) return;
    state.selectBlock(id, false);

    const el = surfaceRef.current?.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
    const startY = event.clientY;
    const originHeight = el?.offsetHeight ?? 80;
    const isImage = block.type === 'image';
    const originWidth = block.width;
    let moved = false;
    let latestY = startY;
    let frame: number | null = null;

    const applyHeight = () => {
      if (!moved) {
        if (Math.abs(latestY - startY) < 1) return;
        moved = true;
        useStore.getState().pushSnapshot('layout');
      }
      const scale = useStore.getState().zoom || 1;
      const dh = (latestY - startY) / scale;
      if (isImage) {
        // Pictures scale proportionally, so the bottom edge drives width too.
        const nextHeight = Math.max(30, originHeight + dh);
        useStore.getState().resizeBlock(id, originWidth * (nextHeight / Math.max(1, originHeight)));
        return;
      }
      const next = Math.max(40, Math.round(originHeight + dh));
      useStore.getState().resizeBlockHeight(id, next);
    };
    const onMove = (moveEvent: PointerEvent) => {
      latestY = moveEvent.clientY;
      if (frame === null) {
        frame = window.requestAnimationFrame(() => {
          frame = null;
          applyHeight();
        });
      }
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
        applyHeight();
      }
      document.body.classList.remove('is-resizing-v');
      if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
    };

    pointerCleanupRef.current?.();
    pointerCleanupRef.current = cleanup;
    document.body.classList.add('is-resizing-v');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  }, []);

  /** Corner resize. Pictures keep their ratio and anchor the opposite corner. */
  const startResizeCorner = useCallback(
    (event: React.PointerEvent, id: string, corner: 'se' | 'ne' | 'sw' | 'nw' = 'se') => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const state = useStore.getState();
      const block = state.blocks.find((b) => b.id === id);
      if (!block || block.positionLocked) return;
      state.selectBlock(id, false);

      const el = surfaceRef.current?.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
      const startX = event.clientX;
      const startY = event.clientY;
      const originX = block.x;
      const originY = block.y;
      const originWidth = block.width;
      const isImage = block.type === 'image';
      const originHeight = isImage
        ? el?.querySelector<HTMLElement>('.image-viewport')?.offsetHeight
          ?? el?.querySelector<HTMLImageElement>('img')?.offsetHeight
          ?? el?.offsetHeight
          ?? 80
        : el?.offsetHeight ?? 80;
      const minW = isImage ? 160 : block.type === 'attachment' ? 84 : block.type === 'table' && block.table ? 48 * block.table.colWidths.length : MIN_BLOCK_WIDTH;
      let moved = false;
      let latestX = startX;
      let latestY = startY;
      let frame: number | null = null;

      const applyCorner = () => {
        if (!moved) {
          if (Math.hypot(latestX - startX, latestY - startY) < 1) return;
          moved = true;
          useStore.getState().pushSnapshot('layout');
        }
        const scale = useStore.getState().zoom || 1;
        const dx = (latestX - startX) / scale;
        const dy = (latestY - startY) / scale;
        const live = useStore.getState();

        // Dragging a left corner grows width as the pointer moves left.
        const horizontal = corner === 'se' || corner === 'ne' ? dx : -dx;
        const vertical = corner === 'se' || corner === 'sw' ? dy : -dy;

        if (isImage) {
          const nextWidth = Math.min(MAX_BLOCK_WIDTH, Math.max(minW, Math.round(originWidth + horizontal)));
          const ratio = nextWidth / Math.max(1, originWidth);
          const nextHeight = originHeight * ratio;
          let nx = originX;
          let ny = originY;
          if (corner === 'sw' || corner === 'nw') nx = Math.max(0, originX + (originWidth - nextWidth));
          if (corner === 'ne' || corner === 'nw') ny = Math.max(0, originY + (originHeight - nextHeight));
          const liveBlock = live.blocks.find((b) => b.id === id);
          live.updateBlock(
            id,
            {
              width: nextWidth,
              ...(liveBlock?.image ? { image: { ...liveBlock.image, width: nextWidth } } : {}),
              x: Math.round(nx),
              y: Math.round(ny),
            },
            { history: false },
          );
          return;
        }

        const nextWidth = Math.min(MAX_BLOCK_WIDTH, Math.max(minW, Math.round(originWidth + horizontal)));
        const nextHeight = Math.max(40, originHeight + vertical);
        let nx = originX;
        let ny = originY;
        if (corner === 'sw' || corner === 'nw') nx = Math.max(0, originX + (originWidth - nextWidth));
        if (corner === 'ne' || corner === 'nw') ny = Math.max(0, originY + (originHeight - nextHeight));
        const liveBlock = live.blocks.find((b) => b.id === id);
        if (liveBlock?.type === 'table' && liveBlock.table) {
          const currentSum = liveBlock.table.colWidths.reduce((a, b) => a + b, 0);
          if (currentSum > 0) {
            const ratio = nextWidth / currentSum;
            const nextWidths = liveBlock.table.colWidths.map((col) => Math.max(48, Math.round(col * ratio)));
            live.updateBlock(
              id,
              {
                width: nextWidths.reduce((a, b) => a + b, 0),
                table: { ...liveBlock.table, colWidths: nextWidths },
                height: Math.round(nextHeight),
                x: Math.round(nx),
                y: Math.round(ny),
              },
              { history: false },
            );
            return;
          }
        }
        live.updateBlock(
          id,
          {
            width: nextWidth,
            height: Math.round(nextHeight),
            x: Math.round(nx),
            y: Math.round(ny),
          },
          { history: false },
        );
      };
      const onMove = (moveEvent: PointerEvent) => {
        latestX = moveEvent.clientX;
        latestY = moveEvent.clientY;
        if (frame === null) {
          frame = window.requestAnimationFrame(() => {
            frame = null;
            applyCorner();
          });
        }
      };
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        if (frame !== null) {
          window.cancelAnimationFrame(frame);
          frame = null;
          applyCorner();
        }
        document.body.classList.remove('is-resizing-corner');
        if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
      };

      pointerCleanupRef.current?.();
      pointerCleanupRef.current = cleanup;
      document.body.classList.add('is-resizing-corner');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [],
  );

  const startInsertSpace = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !page || inlineHistoryActive || pageLocked || useStore.getState().demoMode) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    event.preventDefault();
    event.stopPropagation();

    const rect = surface.getBoundingClientRect();
    const scale = useStore.getState().zoom || 1;
    const splitY = Math.max(0, Math.round((event.clientY - rect.top) / scale - PAGE_TITLE_BAND));
    const startClientY = event.clientY;
    const originBlocks = blocks.map((b) => ({ id: b.id, y: b.y, positionLocked: b.positionLocked }));
    const originStrokes = [...(page.overlayStrokes ?? [])];

    let snapshotTaken = false;
    let frame: number | null = null;
    let pendingClientY = event.clientY;
    let latestMovedBlocks: { id: string; y: number }[] = [];
    let latestStrokes: typeof originStrokes | null = originStrokes.length > 0 ? originStrokes : null;
    let latestDeltaY = 0;

    setSpaceDrag({ splitY, deltaY: 0 });

    const flush = () => {
      frame = null;
      const curScale = useStore.getState().zoom || 1;
      const rawDeltaY = Math.round((pendingClientY - startClientY) / curScale);
      const shift = computeInsertSpaceShift(originBlocks, originStrokes, splitY, rawDeltaY);
      if (!snapshotTaken && Math.abs(shift.deltaY) < 4) {
        setSpaceDrag({ splitY, deltaY: 0 });
        return;
      }
      if (!snapshotTaken) {
        snapshotTaken = true;
        useStore.getState().pushSnapshot('layout');
      }
      const movedStrokeSet = new Set(shift.movedStrokeIndices);
      const nextStrokes = originStrokes.length > 0
        ? originStrokes.map((s, idx) => (movedStrokeSet.has(idx) ? translateStroke(s, 0, shift.deltaY) : s))
        : null;
      latestMovedBlocks = shift.movedBlocks;
      latestStrokes = nextStrokes;
      latestDeltaY = shift.deltaY;
      useStore.getState().applyVerticalSpace(page.id, shift.movedBlocks, nextStrokes, { persist: false });
      setSpaceDrag({ splitY, deltaY: shift.deltaY });
    };

    const onMove = (moveEvent: PointerEvent) => {
      pendingClientY = moveEvent.clientY;
      if (frame === null) frame = window.requestAnimationFrame(flush);
    };

    const cleanupListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
      if (pointerCleanupRef.current === onCancel) pointerCleanupRef.current = null;
    };

    const onUp = () => {
      if (frame !== null) flush();
      cleanupListeners();
      setSpaceDrag(null);
      if (snapshotTaken && latestDeltaY !== 0) {
        useStore.getState().applyVerticalSpace(page.id, latestMovedBlocks, latestStrokes, { persist: true });
        setInsertSpaceMode(false);
        useStore.getState().notify(
          latestDeltaY > 0 ? `已向下插入 ${latestDeltaY}px 空间` : `已向上收拢 ${Math.abs(latestDeltaY)}px 空间`,
        );
      }
    };

    const onCancel = () => {
      cleanupListeners();
      setSpaceDrag(null);
      if (snapshotTaken) {
        useStore.getState().applyVerticalSpace(
          page.id,
          originBlocks.map((b) => ({ id: b.id, y: b.y })),
          originStrokes.length > 0 ? originStrokes : null,
          { persist: false },
        );
      }
    };

    pointerCleanupRef.current?.();
    pointerCleanupRef.current = onCancel;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  /* -------------------- marquee on empty canvas -------------------- */
  const handleSurfacePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (useStore.getState().demoMode) return;
    const target = event.target as HTMLElement;
    if (target.closest('.block')) return;
    if (target.closest('.page-title-band')) return;
    if (target.closest('.selection-actions')) return;
    if (target.closest('.ink-selection-box') || target.closest('.ink-selection-actions')) return;

    const surface = surfaceRef.current;
    if (!surface) return;

    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    const active = document.activeElement;
    if (active instanceof HTMLElement && surface.contains(active)) {
      active.blur();
    }
    document.body.classList.add('is-marquee');

    const rect = surface.getBoundingClientRect();
    const scale = zoom || 1;
    const startX = (event.clientX - rect.left) / scale;
    const startY = (event.clientY - rect.top) / scale;
    const marqueeToggle = event.ctrlKey || event.metaKey;
    const marqueeAdditive = event.shiftKey;
    const maxX = Math.max(16, baseWidth - BLOCK_DEFAULT_WIDTH - 24);
    canvasPointer.x = Math.round(Math.min(Math.max(0, startX - 8), maxX));
    canvasPointer.y = Math.round(Math.max(0, startY - PAGE_TITLE_BAND - 8));

    let moved = false;
    let box: Box = { x: startX, y: startY, w: 0, h: 0 };

    const onMove = (moveEvent: PointerEvent) => {
      const liveRect = surface.getBoundingClientRect();
      const x = (moveEvent.clientX - liveRect.left) / scale;
      const y = (moveEvent.clientY - liveRect.top) / scale;
      if (!moved && Math.hypot(x - startX, y - startY) < MARQUEE_MIN_DRAG) return;
      if (!moved) window.getSelection()?.removeAllRanges();
      moved = true;
      box = normalizeBox(startX, startY, x, y);
      setMarquee(box);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.body.classList.remove('is-marquee');
      setMarquee(null);
      if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
    };

    const onCancel = () => {
      cleanup();
    };

    const onUp = () => {
      cleanup();
      const state = useStore.getState();
      if (!moved) {
        // One click on empty page always drops a caret where they clicked, so
        // typing can start immediately — OneNote's rule. An untouched box
        // removes itself when the caret leaves.
        setOverlaySelectedIndices([]);
        state.clearSelection();
        createTextBoxAt(event.clientX, event.clientY);
        return;
      }
      const hits = trackBoxes()
        .filter((candidate) => marqueeCatches(box, candidate))
        .map((candidate) => candidate.id);
      if (marqueeToggle) {
        const nextSet = new Set(state.selection);
        for (const id of hits) {
          if (nextSet.has(id)) nextSet.delete(id);
          else nextSet.add(id);
        }
        const next = Array.from(nextSet);
        if (next.length) state.selectMany(next);
        else state.clearSelection();
      } else if (marqueeAdditive) {
        const next = Array.from(new Set([...state.selection, ...hits]));
        if (next.length) state.selectMany(next);
        else state.clearSelection();
      } else if (hits.length) {
        state.selectMany(hits);
      } else {
        state.clearSelection();
      }

      const curPage = state.pages.find((p) => p.id === state.currentPageId);
      const curStrokes = curPage?.overlayStrokes ?? [];
      if (curStrokes.length > 0 && hits.length === 0) {
        const inkBox = { x: box.x, y: box.y - PAGE_TITLE_BAND, w: box.w, h: box.h };
        const inkHits: number[] = [];
        curStrokes.forEach((s, idx) => {
          if (strokeIntersectsBox(s, inkBox)) inkHits.push(idx);
        });
        setOverlaySelectedIndices(inkHits);
      } else {
        setOverlaySelectedIndices([]);
      }
    };

    pointerCleanupRef.current?.();
    pointerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  return {
    startMove,
    startResize,
    startResizeHeight,
    startResizeCorner,
    startInsertSpace,
    handleSurfacePointerDown,
  };
}
