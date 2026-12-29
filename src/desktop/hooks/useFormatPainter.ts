import { useEffect } from 'react';
import { applyFormatPaintStyle } from '../../editor';
import { useStore } from '../../store';

/**
 * Listens for pointer-up selections while format painter mode is active and applies
 * the captured inline style to the selected text range.
 */
export function useFormatPainter() {
  const formatPainter = useStore((s) => s.formatPainter);

  useEffect(() => {
    document.body.classList.toggle('has-format-painter', Boolean(formatPainter));
    if (!formatPainter) return;
    const onPointerUp = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.ribbon, .text-selection-toolbar, .popover')) return;
      window.setTimeout(() => {
        const state = useStore.getState();
        if (state.readMode || state.demoMode) return;
        const painter = state.formatPainter;
        if (!painter) return;
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString()) return;
        const applied = applyFormatPaintStyle(painter.style);
        if (applied && !painter.locked) {
          useStore.getState().clearFormatPainter();
        }
      }, 15);
    };
    window.addEventListener('pointerup', onPointerUp, true);
    return () => window.removeEventListener('pointerup', onPointerUp, true);
  }, [formatPainter]);
}
