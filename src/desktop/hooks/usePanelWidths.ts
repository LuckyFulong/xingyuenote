import { useCallback, useEffect, useState } from 'react';

const SECTIONS_W_KEY = 'mynote.sectionsPanelWidth';
const PAGES_W_KEY = 'mynote.pagesPanelWidth';
const INSPECTOR_W_KEY = 'mynote.rightInspectorWidth';

export type PanelResizeTarget = 'sections' | 'pages' | 'inspector';

interface PanelWidths {
  sections: number;
  pages: number;
  inspector: number;
}

const BOUNDS: Record<PanelResizeTarget, { min: number; max: number; fallback: number }> = {
  sections: { min: 170, max: 320, fallback: 218 },
  pages: { min: 210, max: 420, fallback: 272 },
  inspector: { min: 280, max: 560, fallback: 340 },
};

function clampWidth(target: PanelResizeTarget, value: number): number {
  const { min, max, fallback } = BOUNDS[target];
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
}

function readStoredWidth(key: string, target: PanelResizeTarget): number {
  try {
    const raw = Number(localStorage.getItem(key));
    return raw > 0 ? clampWidth(target, raw) : BOUNDS[target].fallback;
  } catch {
    return BOUNDS[target].fallback;
  }
}

export function usePanelWidths() {
  const [widths, setWidths] = useState<PanelWidths>(() => ({
    sections: readStoredWidth(SECTIONS_W_KEY, 'sections'),
    pages: readStoredWidth(PAGES_W_KEY, 'pages'),
    inspector: readStoredWidth(INSPECTOR_W_KEY, 'inspector'),
  }));
  const [resizing, setResizing] = useState<PanelResizeTarget | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(SECTIONS_W_KEY, String(widths.sections));
      localStorage.setItem(PAGES_W_KEY, String(widths.pages));
      localStorage.setItem(INSPECTOR_W_KEY, String(widths.inspector));
    } catch {
      /* noop */
    }
  }, [widths]);

  const startResize = useCallback((target: PanelResizeTarget, startX: number) => {
    const originWidth = widths[target];
    const direction = target === 'inspector' ? -1 : 1;
    setResizing(target);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (event: PointerEvent) => {
      const next = clampWidth(target, originWidth + (event.clientX - startX) * direction);
      setWidths((prev) => (prev[target] === next ? prev : { ...prev, [target]: next }));
    };

    const onUp = () => {
      setResizing(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [widths]);

  return { widths, resizing, startResize };
}
