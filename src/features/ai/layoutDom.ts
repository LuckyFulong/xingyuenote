/**
 * Measures real rendered block heights from the active canvas surface DOM.
 * Matches Canvas.tsx's `trackBoxes()` strategy so auto-height blocks report accurate overlap data.
 */
export function measureRenderedBlockHeights(blockIds: readonly string[]): Record<string, number> {
  if (typeof document === 'undefined') return {};
  const heights: Record<string, number> = {};
  for (const id of blockIds) {
    const el = document.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`);
    if (el && el.offsetHeight > 0) {
      heights[id] = el.offsetHeight;
    }
  }
  return heights;
}
