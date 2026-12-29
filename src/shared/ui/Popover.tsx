import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';

/**
 * Floating panel anchored to a trigger button.
 *
 * Rendered into document.body because the ribbon body is a horizontally
 * scrollable strip — anything absolutely positioned inside it gets clipped
 * by `overflow`.
 */
export function Popover({
  anchorRef,
  onClose,
  children,
  align = 'start',
  width,
  ariaLabel = '选项面板',
  preserveFocus = false,
  allowOverflow = false,
}: {
  anchorRef: RefObject<HTMLElement>;
  onClose: () => void;
  children: ReactNode;
  align?: 'start' | 'end';
  width?: number;
  ariaLabel?: string;
  /** Pointer-open editing tools keep the current editor and its IME active. */
  preserveFocus?: boolean;
  /** Allow nested flyout submenus to render outside the popover bounds. */
  allowOverflow?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const focusedOnce = useRef(false);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const el = ref.current;
    if (!anchor || !el) return;

    const updatePosition = () => {
      const rect = anchor.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
      const panelWidth = Math.min(width ?? el.offsetWidth, viewportWidth - 16);
      const panelHeight = Math.min(el.offsetHeight, viewportHeight - 16);

      let left = align === 'end' ? rect.right - panelWidth : rect.left;
      left = Math.max(8, Math.min(left, viewportWidth - panelWidth - 8));

      let top = rect.bottom + 6;
      if (top + panelHeight > viewportHeight - 8) {
        top = rect.top - panelHeight - 6;
      }
      top = Math.max(8, Math.min(top, viewportHeight - panelHeight - 8));

      setPos({ top, left });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    // Capture scroll events from nested scrolling containers as well as the window.
    window.addEventListener('scroll', updatePosition, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition);
    observer?.observe(anchor);
    observer?.observe(el);

    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      observer?.disconnect();
    };
  }, [anchorRef, align, width]);

  useLayoutEffect(() => {
    if (!pos || focusedOnce.current || preserveFocus) return;
    focusedOnce.current = true;
    const panel = ref.current;
    const field = panel?.querySelector<HTMLElement>(
      '[autofocus], input:not([type="hidden"]):not([type="button"]):not([type="submit"]), textarea, select',
    );
    /* The panel is visibility:hidden until it is positioned, so the native
       autoFocus attribute fires too early and the caret stays in the editor. */
    if (field) {
      field.focus({ preventScroll: true });
    } else {
      panel?.focus({ preventScroll: true });
    }
  }, [pos, preserveFocus]);

  useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
        if (!preserveFocus || ref.current?.contains(document.activeElement)) {
          anchorRef.current?.focus({ preventScroll: true });
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const panel = ref.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [anchorRef, onClose, preserveFocus]);

  return createPortal(
    <>
      <div
        className="popover-scrim"
        onMouseDown={(event) => {
          event.preventDefault();
          /*
           * Click-through for the ribbon: dismissing the panel must not eat
           * the click that the user aimed at the button underneath.
           */
          const scrim = event.currentTarget;
          scrim.style.pointerEvents = 'none';
          const under = document.elementFromPoint(event.clientX, event.clientY);
          scrim.style.pointerEvents = '';
          onClose();
          // Icons are SVG elements, which are not HTMLElement instances.
          const button = under instanceof Element ? under.closest('button') : null;
          if (button?.closest('.ribbon, .text-selection-toolbar, .inline-table-toolbar, .inline-att-toolbar')) button.click();
        }}
      />
      <div
        ref={ref}
        className="popover is-floating"
        role="dialog"
        tabIndex={-1}
        aria-label={ariaLabel}
        aria-modal="false"
        /* A portal bubbles through React ancestors, not the DOM; keep native
           paste inside fields from reaching the note surface behind it. */
        onPaste={(event) => event.stopPropagation()}
        style={
          pos
          ? {
              position: 'fixed',
              top: pos.top,
              left: pos.left,
              maxWidth: 'calc(100vw - 16px)',
              maxHeight: allowOverflow ? undefined : 'calc(100dvh - 16px)',
              overflow: allowOverflow ? 'visible' : 'auto',
              overscrollBehavior: allowOverflow ? undefined : 'contain',
              visibility: 'visible',
            }
            : { position: 'fixed', top: 0, left: 0, visibility: 'hidden' }
        }
      >
        {children}
      </div>
    </>,
    document.body,
  );
}
