import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown24Regular, ChevronUp24Regular, Dismiss24Regular, TextReplace24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { collectTextMatchRanges } from '../../searchMatch';
import { serializeRichTextElement } from '../../editor';
import { matchOcrBoxes, parseOcrBoxes } from '../ocr/imageOcr';
import type { TableData } from '../../types';

type HighlightCtor = new (...ranges: Range[]) => unknown;
interface HighlightRegistry {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
}

function getHighlightRegistry(): HighlightRegistry | undefined {
  return typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: HighlightRegistry }).highlights : undefined;
}

function clearFindHighlights(): void {
  const registry = getHighlightRegistry();
  if (!registry) return;
  registry.delete('mynote-find');
  registry.delete('mynote-find-active');
}

function rangeContainsProtectedObject(range: Range): boolean {
  const frag = range.cloneContents();
  return Boolean(frag.querySelector('img, br, hr, svg, .inline-equation, .todo, .semantic-tag, math, table'));
}

function applyRangeReplacement(range: Range, replacement: string): HTMLElement | null {
  if (!range || rangeContainsProtectedObject(range)) return null;
  const host = (range.startContainer.parentElement ?? null)?.closest<HTMLElement>(
    '.block-editable, .cell-editable',
  );
  if (!host) return null;
  range.deleteContents();
  range.insertNode(document.createTextNode(replacement));
  return host;
}

function buildUpdatesFromHosts(touchedHosts: Set<HTMLElement>): { id: string; html?: string; table?: TableData }[] {
  const state = useStore.getState();
  const blockMap = new Map(state.blocks.map((b) => [b.id, b]));
  const updates: { id: string; html?: string; table?: TableData }[] = [];
  const tablePatches = new Map<string, string[][]>();

  for (const host of touchedHosts) {
    const blockEl = host.closest<HTMLElement>('[data-block-id]');
    const blockId = blockEl?.getAttribute('data-block-id');
    if (!blockId) continue;
    const block = blockMap.get(blockId);
    if (!block) continue;

    if (host.classList.contains('block-editable')) {
      updates.push({ id: blockId, html: serializeRichTextElement(host) });
    } else if (host.classList.contains('cell-editable') && block.table) {
      const coord = host.closest('[data-coord]')?.getAttribute('data-coord');
      if (!coord) continue;
      const [rStr, cStr] = coord.split(':');
      const r = Number(rStr);
      const c = Number(cStr);
      if (!Number.isInteger(r) || !Number.isInteger(c)) continue;
      let nextRows = tablePatches.get(blockId);
      if (!nextRows) {
        nextRows = block.table.rows.map((row) => [...row]);
        tablePatches.set(blockId, nextRows);
      }
      if (nextRows[r] && c >= 0 && c < nextRows[r].length) {
        nextRows[r][c] = host.innerHTML;
      }
    }
  }

  for (const [blockId, rows] of tablePatches) {
    const block = blockMap.get(blockId);
    if (block?.table) updates.push({ id: blockId, table: { ...block.table, rows } });
  }
  return updates;
}

/**
 * Page-level find & replace.
 *
 * Matches are painted with the CSS Custom Highlight API so the DOM is never
 * touched while searching — wrapping matches in <mark> would split text nodes
 * inside the contenteditable and wreck the caret.
 */
export function FindReplace() {
  const open = useStore((s) => s.findOpen);
  const toggleFind = useStore((s) => s.toggleFind);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');

  useEffect(() => {
    if (!open) clearFindHighlights();
  }, [open]);

  useEffect(() => () => clearFindHighlights(), []);

  if (!open) return null;

  return (
    <FindReplaceInner
      query={query}
      setQuery={setQuery}
      replacement={replacement}
      setReplacement={setReplacement}
      toggleFind={toggleFind}
    />
  );
}

function FindReplaceInner({
  query,
  setQuery,
  replacement,
  setReplacement,
  toggleFind,
}: {
  query: string;
  setQuery: (q: string) => void;
  replacement: string;
  setReplacement: (r: string) => void;
  toggleFind: (open?: boolean) => void;
}) {
  const pageId = useStore((s) => s.currentPageId);
  const blocks = useStore((s) => s.blocks);
  const readMode = useStore((s) => s.readMode);
  const demoMode = useStore((s) => s.demoMode);

  const [cursor, setCursor] = useState(0);
  const [total, setTotal] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const pageVersion = useMemo(
    () =>
      blocks
        .filter((b) => b.pageId === pageId)
        .map((b) => `${b.id}:${b.updatedAt}:${b.html.length}:${b.table ? b.table.rows.map((r) => r.join(',')).join(';') : ''}`)
        .join('|'),
    [blocks, pageId],
  );

  const registry = getHighlightRegistry();
  const HighlightImpl = (window as unknown as { Highlight?: HighlightCtor }).Highlight;

  /** All match ranges in this page, in reading order (cross-tag, skipping equations/collapsed). */
  const collectRanges = useCallback((): Range[] => {
    if (!query) return [];
    const root = document.querySelector('.canvas-surface');
    if (!root) return [];
    const ranges: Range[] = [];
    root.querySelectorAll<HTMLElement>('.block-editable, .cell-editable').forEach((host) => {
      ranges.push(...collectTextMatchRanges(host, query));
    });
    return ranges;
  }, [query]);

  const ocrHitCount = useMemo(() => {
    const q = query.trim();
    if (!q) return 0;
    const root = document.querySelector('.canvas-surface');
    if (!root) return 0;
    const qLower = q.toLowerCase();
    const blockById = new Map(blocks.map((b) => [b.id, b]));
    let count = 0;
    root.querySelectorAll<HTMLElement>('.image-viewport, img[data-ocr-text], img[data-ocr-boxes], img[data-caption]').forEach((imgEl) => {
      if (imgEl.closest('[data-outline-hidden="true"], .toggle-box[data-collapsed="true"]')) return;
      if (imgEl.classList.contains('image-viewport')) {
        const bId = imgEl.closest<HTMLElement>('[data-block-id]')?.dataset.blockId ?? '';
        const boxes = blockById.get(bId)?.image?.ocrBoxes;
        if (boxes && boxes.length > 0) {
          const hits = matchOcrBoxes(boxes, q, blockById.get(bId)?.image?.crop);
          if (hits.length > 0) {
            count += hits.length;
            return;
          }
        }
      } else {
        const boxes = parseOcrBoxes(imgEl.getAttribute('data-ocr-boxes'));
        if (boxes.length > 0) {
          const hits = matchOcrBoxes(boxes, q);
          if (hits.length > 0) {
            count += hits.length;
            return;
          }
        }
      }
      const ocrRaw = (imgEl.getAttribute('data-ocr-text') ?? '').toLowerCase();
      const capRaw = (imgEl.getAttribute('data-caption') ?? '').toLowerCase();
      if (ocrRaw.includes(qLower) || capRaw.includes(qLower)) count += 1;
    });
    return count;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, pageVersion, pageId]);

  /* Repaint highlights whenever the query, page or content changes. */
  useEffect(() => {
    if (!query) {
      clearFindHighlights();
      setTotal(0);
      setCursor(0);
      return;
    }
    const ranges = collectRanges();
    setTotal(ranges.length);
    setCursor((current) => (ranges.length === 0 ? 0 : Math.min(current, ranges.length - 1)));

    if (ranges.length === 0) {
      clearFindHighlights();
      return;
    }

    if (registry && HighlightImpl) {
      const activeIndex = Math.min(cursor, ranges.length - 1);
      const rest = ranges.filter((_, i) => i !== activeIndex);
      registry.set('mynote-find', new HighlightImpl(...rest));
      registry.set('mynote-find-active', new HighlightImpl(ranges[activeIndex]));
    }
  }, [query, cursor, pageVersion, registry, HighlightImpl, collectRanges]);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      clearTimeout(timer);
      clearFindHighlights();
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const scrollToActive = useCallback(
    (ranges: Range[], index: number) => {
      const range = ranges[index];
      if (!range) return;
      const rect = range.getBoundingClientRect();
      const scroller = document.querySelector('.canvas-scroll');
      if (scroller && rect.height > 0) {
        const box = scroller.getBoundingClientRect();
        if (rect.top < box.top + 40 || rect.bottom > box.bottom - 40) {
          scroller.scrollTop += rect.top - box.top - box.height / 2;
        }
      }
    },
    [],
  );

  const step = (delta: number) => {
    const ranges = collectRanges();
    if (ranges.length === 0) return;
    const next = (cursor + delta + ranges.length) % ranges.length;
    setCursor(next);
    scrollToActive(ranges, next);
  };

  const replaceOne = () => {
    const state = useStore.getState();
    if (state.readMode || state.demoMode) return;
    const ranges = collectRanges();
    if (ranges.length === 0) return;
    const idx = Math.min(cursor, ranges.length - 1);
    const touched = applyRangeReplacement(ranges[idx], replacement);
    if (!touched) return;
    const updates = buildUpdatesFromHosts(new Set([touched]));
    if (updates.length > 0) {
      useStore.getState().applyBatchBlockReplace(updates, 'replace');
    }
    window.requestAnimationFrame(() => {
      const nextRanges = collectRanges();
      if (nextRanges.length > 0) {
        const nextIdx = Math.min(idx, nextRanges.length - 1);
        setCursor(nextIdx);
        scrollToActive(nextRanges, nextIdx);
      } else {
        setCursor(0);
      }
    });
  };

  const replaceAll = () => {
    const state = useStore.getState();
    if (state.readMode || state.demoMode) return;
    if (!query) return;
    const ranges = collectRanges();
    if (ranges.length === 0) return;
    const touchedHosts = new Set<HTMLElement>();
    for (let i = ranges.length - 1; i >= 0; i -= 1) {
      const touched = applyRangeReplacement(ranges[i], replacement);
      if (touched) touchedHosts.add(touched);
    }
    const updates = buildUpdatesFromHosts(touchedHosts);
    if (updates.length > 0) {
      useStore.getState().applyBatchBlockReplace(updates, 'replace');
    }
    setCursor(0);
  };

  return (
    <div className="find-bar">
      <label className="find-field">
        <span>查找</span>
        <input
          ref={inputRef}
          value={query}
          placeholder="在当前页查找"
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) step(-1);
              else step(1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              toggleFind(false);
            }
          }}
        />
      </label>

      <span className="find-count">{query ? `${total === 0 ? 0 : cursor + 1} / ${total}` : ''}</span>

      {query.trim() && ocrHitCount > 0 && (
        <button
          type="button"
          className="find-ocr-jump-btn"
          title="切换到页内搜索以定位并高亮图片内的文字"
          onClick={() => {
            const trimmed = query.trim();
            const st = useStore.getState();
            st.setSearchQuery(trimmed);
            toggleFind(false);
            st.toggleSearch(true, 'page');
          }}
        >
          图片内 {ocrHitCount} 处
        </button>
      )}

      <button className="icon-btn xs" title="上一个" onClick={() => step(-1)} disabled={total === 0}>
        <FluentIcon icon={ChevronUp24Regular} size={14} />
      </button>
      <button className="icon-btn xs" title="下一个" onClick={() => step(1)} disabled={total === 0}>
        <FluentIcon icon={ChevronDown24Regular} size={14} />
      </button>

      {!readMode && !demoMode && (
        <>
          <div className="find-divider" />

          <label className="find-field">
            <span>替换为</span>
            <input
              value={replacement}
              placeholder="留空即删除"
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Escape') toggleFind(false);
              }}
            />
          </label>

          <button className="btn compact" onClick={replaceOne} disabled={total === 0}>
            <FluentIcon icon={TextReplace24Regular} size={14} /> 替换
          </button>
          <button className="btn compact" onClick={replaceAll} disabled={!query}>
            全部替换
          </button>
        </>
      )}

      <button className="icon-btn xs" title="关闭 (Esc)" onClick={() => toggleFind(false)}>
        <FluentIcon icon={Dismiss24Regular} size={14} />
      </button>
    </div>
  );
}
