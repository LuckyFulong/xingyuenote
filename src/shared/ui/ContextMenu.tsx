import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * A floating context menu that is rendered in a portal, so it is never clipped
 * by scrolling panels or by ancestors that create a containing block, and is
 * clamped to the viewport. It also owns the keyboard contract (Esc, arrows,
 * Home/End, Tab loop) and focus restoration, which used to be missing from the
 * ad-hoc menus.
 */
export function ContextMenu({
  x,
  y,
  onClose,
  children,
  className,
  label,
}: {
  x: number;
  y: number;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  label?: string;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const focusedOnce = useRef(false);
  const [position, setPosition] = useState({ left: x, top: y, ready: false });

  /*
   * Clamp with layout sizes (offsetWidth/Height), never with the animated
   * transform, and re-clamp when the content grows (the colour palette opens).
   */
  const clampToViewport = useCallback(() => {
    const el = menuRef.current;
    if (!el) return;
    const pad = 8;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const left = Math.min(Math.max(pad, x), Math.max(pad, window.innerWidth - width - pad));
    const top = Math.min(Math.max(pad, y), Math.max(pad, window.innerHeight - height - pad));
    setPosition((current) =>
      current.left === left && current.top === top && current.ready
        ? current
        : { left, top, ready: true },
    );
  }, [x, y]);

  useLayoutEffect(() => {
    clampToViewport();
    const el = menuRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(clampToViewport);
    observer.observe(el);
    return () => observer.disconnect();
  }, [clampToViewport]);

  const items = useCallback(
    () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? []),
    [],
  );

  useEffect(() => {
    const active = document.activeElement;
    returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
    for (const item of items()) {
      if (!item.hasAttribute('role')) item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
    }
    return () => {
      const target = returnFocus.current;
      const active = document.activeElement;
      const shouldRestore = !active || active === document.body || menuRef.current?.contains(active);
      if (shouldRestore && target?.isConnected) target.focus({ preventScroll: true });
    };
  }, [items]);

  useEffect(() => {
    const dismiss = () => onClose();
    window.addEventListener('mynote:dismiss-context-menus', dismiss);
    return () => window.removeEventListener('mynote:dismiss-context-menus', dismiss);
  }, [onClose]);

  /*
   * Wait until the clamped position is applied: focusing a visibility:hidden
   * menu silently fails, which used to leave the keyboard on <body>.
   */
  useEffect(() => {
    if (!position.ready || focusedOnce.current) return;
    focusedOnce.current = true;
    menuRef.current?.focus({ preventScroll: true });
  }, [position.ready]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      return;
    }
    const list = items();
    if (list.length === 0) return;
    const index = list.indexOf(document.activeElement as HTMLElement);
    const focusAt = (next: number) => {
      const wrapped = (next + list.length) % list.length;
      list[wrapped]?.focus({ preventScroll: true });
    };
    switch (event.key) {
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      case 'Tab':
        event.preventDefault();
        event.stopPropagation();
        focusAt(index < 0 ? 0 : index + (event.shiftKey ? -1 : 1));
        return;
      case 'ArrowDown':
        event.preventDefault();
        event.stopPropagation();
        focusAt(index < 0 ? 0 : index + 1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        event.stopPropagation();
        focusAt(index < 0 ? list.length - 1 : index - 1);
        return;
      case 'Home':
        event.preventDefault();
        event.stopPropagation();
        focusAt(0);
        return;
      case 'End':
        event.preventDefault();
        event.stopPropagation();
        focusAt(list.length - 1);
        return;
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'Backspace':
      case 'Delete':
        event.preventDefault();
        event.stopPropagation();
        return;
      default:
        return;
    }
  };

  return createPortal(
    <>
      <div
        className="menu-scrim"
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        onMouseDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        onContextMenu={(event) => event.preventDefault()}
      />
      <div
        ref={menuRef}
        className={`context-menu is-portal ${className ?? ''}`.trim()}
        role="menu"
        tabIndex={-1}
        aria-label={label}
        style={{
          left: position.left,
          top: position.top,
          visibility: position.ready ? 'visible' : 'hidden',
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

/**
 * Cascading submenu item rendered in a portal so it is never clipped by a
 * scrolling parent ContextMenu and flips left/right automatically within viewport.
 */
export function ContextSubmenu({
  label,
  icon,
  className,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0, ready: false });

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      closeTimerRef.current = null;
    }, 180);
  }, [clearCloseTimer]);

  const positionSubmenu = useCallback(() => {
    const trigger = triggerRef.current;
    const sub = subRef.current;
    if (!trigger || !sub) return;
    const rect = trigger.getBoundingClientRect();
    const pad = 8;
    const width = sub.offsetWidth || 180;
    const height = sub.offsetHeight || 160;
    const openRight = rect.right + 4 + width <= window.innerWidth - pad;
    const left = openRight
      ? rect.right + 2
      : Math.max(pad, rect.left - width - 2);
    const top = Math.min(Math.max(pad, rect.top - 4), Math.max(pad, window.innerHeight - height - pad));
    setPos((current) =>
      current.left === left && current.top === top && current.ready
        ? current
        : { left, top, ready: true },
    );
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    positionSubmenu();
    const el = subRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(positionSubmenu);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, positionSubmenu]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  return (
    <div
      className="menu-submenu-wrap"
      onMouseEnter={() => {
        clearCloseTimer();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`menu-item has-submenu ${open ? 'is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          clearCloseTimer();
          setOpen((v) => !v);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') {
            event.preventDefault();
            event.stopPropagation();
            clearCloseTimer();
            setOpen(true);
          } else if (event.key === 'ArrowLeft' && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        {icon}
        <span style={{ flex: 1 }}>{label}</span>
        <span className="menu-submenu-chevron" aria-hidden="true">▸</span>
      </button>
      {open && createPortal(
        <div
          ref={subRef}
          className={`context-menu is-portal is-submenu ${className ?? ''}`.trim()}
          role="menu"
          aria-label={label}
          style={{
            left: pos.left,
            top: pos.top,
            visibility: pos.ready ? 'visible' : 'hidden',
          }}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {children}
        </div>,
        document.body,
      )}
    </div>
  );
}
