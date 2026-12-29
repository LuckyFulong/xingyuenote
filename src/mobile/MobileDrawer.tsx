import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  Add24Regular,
  BookOpen24Filled,
  BookOpen24Regular,
  ChevronDown24Regular,
  ChevronRight24Regular,
  Delete24Regular,
  DocumentText24Filled,
  DocumentText24Regular,
  Edit24Regular,
  FolderAdd24Regular,
  LockClosed24Regular,
  Pen24Filled,
  Pen24Regular,
  Settings24Regular,
  Star24Filled,
  Star24Regular,
} from '@fluentui/react-icons';
import { FluentIcon, ListTodoIcon } from '../shared/ui/FluentIcon';
import type { Notebook, Section } from '../types';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** Traps keyboard focus inside an open modal dialog, closes on Escape, and restores prior focus. */
export function useDialogFocusTrap(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const getFocusables = (): HTMLElement[] => {
      const root = containerRef.current;
      if (!root) return [];
      return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true' && el.offsetParent !== null,
      );
    };

    const rafId = window.requestAnimationFrame(() => {
      const target = initialFocusRef?.current ?? getFocusables()[0] ?? containerRef.current;
      target?.focus({ preventScroll: true });
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = containerRef.current;
      if (!root) return;
      const focusables = getFocusables();
      if (focusables.length === 0) {
        event.preventDefault();
        root.focus({ preventScroll: true });
        return;
      }
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!active || !root.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', handleKeyDown, true);
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [open, containerRef, initialFocusRef]);
}

export type MobileFilter =
  | { kind: 'all' }
  | { kind: 'text' }
  | { kind: 'ink' }
  | { kind: 'todo' }
  | { kind: 'favorites' }
  | { kind: 'section'; sectionId: string };

interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  filter: MobileFilter;
  onSelectFilter: (next: MobileFilter) => void;
  notebooks: Notebook[];
  sections: Section[];
  counts: {
    all: number;
    text: number;
    ink: number;
    todo: number;
    favorites: number;
    bySection: Record<string, number>;
  };
  onCreateNotebook: () => void;
  onRenameNotebook: (notebook: Notebook) => void;
  onDeleteNotebook: (notebook: Notebook) => void;
  onCreateSection: (notebookId: string) => void;
  onRenameSection: (section: Section) => void;
  onDeleteSection: (section: Section) => void;
  onOpenTrash: () => void;
  onOpenSettings: () => void;
}

export function MobileDrawer({
  open,
  onClose,
  filter,
  onSelectFilter,
  notebooks,
  sections,
  counts,
  onCreateNotebook,
  onRenameNotebook,
  onDeleteNotebook,
  onCreateSection,
  onRenameSection,
  onDeleteSection,
  onOpenTrash,
  onOpenSettings,
}: MobileDrawerProps) {
  const [editMode, setEditMode] = useState(false);
  const [collapsedNb, setCollapsedNb] = useState<Record<string, boolean>>({});
  // Keep the drawer tree mounted once initialized so opening slides on a warm GPU layer without mount jank.
  const [visible, setVisible] = useState(open);
  const [entered, setEntered] = useState(false);
  const backdropRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number; t: number; locked: 'x' | 'y' | null } | null>(null);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  useDialogFocusTrap(open, drawerRef, onClose);

  useEffect(() => {
    const el = backdropRef.current;
    if (!el) return;
    el.inert = !open;
  }, [open]);

  useEffect(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) {
      setVisible(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setEntered(true));
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }
    swipeStartRef.current = null;
    setDragOffsetX(0);
    setEntered(false);
    setEditMode(false);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setVisible(false);
    }, 400);
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [open]);

  const isSelected = (kind: MobileFilter['kind'], sectionId?: string) => {
    if (filter.kind !== kind) return false;
    if (kind === 'section' && filter.kind === 'section') return filter.sectionId === sectionId;
    return true;
  };

  const pick = (next: MobileFilter) => {
    onSelectFilter(next);
    onClose();
  };

  return (
    <div
      ref={backdropRef}
      className={`mobile-drawer-backdrop ${entered ? 'is-open' : 'is-closing'}`}
      aria-hidden={!open}
      style={visible || open ? undefined : { visibility: 'hidden', pointerEvents: 'none' }}
      onClick={onClose}
      onTouchStart={(event) => {
        if (event.touches.length !== 1) {
          swipeStartRef.current = null;
          setDragOffsetX(0);
          return;
        }
        const t = event.touches[0];
        swipeStartRef.current = { x: t.clientX, y: t.clientY, t: Date.now(), locked: null };
      }}
      onTouchMove={(event) => {
        const start = swipeStartRef.current;
        if (!start || event.touches.length !== 1) return;
        const t = event.touches[0];
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        if (!start.locked) {
          if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
          start.locked = Math.abs(dx) > Math.abs(dy) * 1.2 && dx < 0 ? 'x' : 'y';
        }
        if (start.locked === 'x') {
          setDragOffsetX(Math.min(0, dx));
        }
      }}
      onTouchEnd={(event) => {
        const start = swipeStartRef.current;
        swipeStartRef.current = null;
        if (!start || event.changedTouches.length === 0) {
          setDragOffsetX(0);
          return;
        }
        const t = event.changedTouches[0];
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        const dt = Date.now() - start.t;
        const velocityClose = dt < 450 && dx < -42 && Math.abs(dx) > Math.abs(dy) * 1.15;
        const distanceClose = dx < -84 && Math.abs(dx) > Math.abs(dy) * 1.15;
        setDragOffsetX(0);
        if (velocityClose || distanceClose) {
          onClose();
        }
      }}
      onTouchCancel={() => {
        swipeStartRef.current = null;
        setDragOffsetX(0);
      }}
    >
      <aside
        ref={drawerRef}
        tabIndex={-1}
        className="mobile-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="笔记本与分区"
        style={dragOffsetX < 0 ? { transform: `translate3d(${dragOffsetX}px, 0, 0)`, transition: 'none' } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mobile-drawer-top">
          <img
            className="mobile-drawer-brand-icon"
            src="./app-icon.png"
            alt=""
            aria-hidden="true"
            draggable={false}
          />
          <span className="mobile-drawer-brand">星月笔记</span>
        </div>

        <div className="mobile-drawer-scroll">
          <div className="mobile-drawer-group">
            <button
              type="button"
              className={`mobile-drawer-item ${isSelected('all') ? 'is-active' : ''}`}
              onClick={() => pick({ kind: 'all' })}
            >
              <FluentIcon icon={BookOpen24Regular} filledIcon={BookOpen24Filled} active={isSelected('all')} size={19} />
              <span className="mobile-drawer-label">全部笔记</span>
              <span className="mobile-drawer-count">{counts.all}</span>
            </button>
            <button
              type="button"
              className={`mobile-drawer-item ${isSelected('text') ? 'is-active' : ''}`}
              onClick={() => pick({ kind: 'text' })}
            >
              <FluentIcon icon={DocumentText24Regular} filledIcon={DocumentText24Filled} active={isSelected('text')} size={19} />
              <span className="mobile-drawer-label">文本笔记</span>
              <span className="mobile-drawer-count">{counts.text}</span>
            </button>
            <button
              type="button"
              className={`mobile-drawer-item ${isSelected('ink') ? 'is-active' : ''}`}
              onClick={() => pick({ kind: 'ink' })}
            >
              <FluentIcon icon={Pen24Regular} filledIcon={Pen24Filled} active={isSelected('ink')} size={19} />
              <span className="mobile-drawer-label">手写笔记</span>
              <span className="mobile-drawer-count">{counts.ink}</span>
            </button>
            <button
              type="button"
              className={`mobile-drawer-item ${isSelected('todo') ? 'is-active' : ''}`}
              onClick={() => pick({ kind: 'todo' })}
            >
              <ListTodoIcon size={19} />
              <span className="mobile-drawer-label">待办笔记</span>
              <span className="mobile-drawer-count">{counts.todo}</span>
            </button>
            <button
              type="button"
              className={`mobile-drawer-item ${isSelected('favorites') ? 'is-active' : ''}`}
              onClick={() => pick({ kind: 'favorites' })}
            >
              <FluentIcon icon={Star24Regular} filledIcon={Star24Filled} active={isSelected('favorites')} size={19} />
              <span className="mobile-drawer-label">收藏夹</span>
              <span className="mobile-drawer-count">{counts.favorites}</span>
            </button>
          </div>

          <div className="mobile-drawer-divider" />

          <div className="mobile-drawer-section-head">
            <span>分区</span>
            <button type="button" className="mobile-drawer-edit-btn" onClick={() => setEditMode((v) => !v)}>
              {editMode ? '完成' : '编辑'}
            </button>
          </div>

          <div className="mobile-drawer-tree">
            {notebooks
              .slice()
              .sort((a, b) => a.order - b.order)
              .map((nb) => {
                const nbSections = sections
                  .filter((s) => s.notebookId === nb.id)
                  .sort((a, b) => a.order - b.order);
                const nbTotal = nbSections.reduce((sum, s) => sum + (counts.bySection[s.id] ?? 0), 0);
                const isCollapsed = Boolean(collapsedNb[nb.id]);

                return (
                  <div key={nb.id} className="mobile-drawer-nb">
                    <div className="mobile-drawer-nb-row">
                      <button
                        type="button"
                        className="mobile-drawer-nb-toggle"
                        onClick={() => setCollapsedNb((prev) => ({ ...prev, [nb.id]: !prev[nb.id] }))}
                      >
                        <span className="mobile-drawer-swatch" style={{ background: nb.color || 'var(--accent)' }} />
                        <span className="mobile-drawer-label">{nb.name}</span>
                        <span className="mobile-drawer-count">{nbTotal}</span>
                        <FluentIcon icon={isCollapsed ? ChevronRight24Regular : ChevronDown24Regular} size={15} />
                      </button>
                      {editMode && (
                        <div className="mobile-drawer-edit-actions">
                          <button
                            type="button"
                            className="mobile-drawer-mini-btn"
                            aria-label={`在 ${nb.name} 下新建分区`}
                            onClick={() => onCreateSection(nb.id)}
                          >
                            <FluentIcon icon={Add24Regular} size={15} />
                          </button>
                          <button
                            type="button"
                            className="mobile-drawer-mini-btn"
                            aria-label={`重命名笔记本 ${nb.name}`}
                            onClick={() => onRenameNotebook(nb)}
                          >
                            <FluentIcon icon={Edit24Regular} size={15} />
                          </button>
                          <button
                            type="button"
                            className="mobile-drawer-mini-btn is-danger"
                            aria-label={`删除笔记本 ${nb.name}`}
                            disabled={notebooks.length <= 1}
                            onClick={() => onDeleteNotebook(nb)}
                          >
                            <FluentIcon icon={Delete24Regular} size={15} />
                          </button>
                        </div>
                      )}
                    </div>

                    {!isCollapsed && (
                      <div className="mobile-drawer-sublist">
                        {nbSections.map((sec) => {
                          const active = isSelected('section', sec.id);
                          return (
                            <div key={sec.id} className="mobile-drawer-subrow">
                              <button
                                type="button"
                                className={`mobile-drawer-subitem ${active ? 'is-active' : ''}`}
                                onClick={() => {
                                  if (editMode) {
                                    onRenameSection(sec);
                                  } else {
                                    pick({ kind: 'section', sectionId: sec.id });
                                  }
                                }}
                              >
                                <span className="mobile-drawer-swatch" style={{ background: sec.color }} />
                                <span className="mobile-drawer-label">{sec.name}</span>
                                {sec.lockHash && <FluentIcon icon={LockClosed24Regular} size={13} className="mobile-drawer-lock" />}
                                {!editMode && <span className="mobile-drawer-count">{counts.bySection[sec.id] ?? 0}</span>}
                              </button>
                              {editMode && (
                                <div className="mobile-drawer-edit-actions">
                                  <button
                                    type="button"
                                    className="mobile-drawer-mini-btn"
                                    aria-label={`重命名分区 ${sec.name}`}
                                    onClick={() => onRenameSection(sec)}
                                  >
                                    <FluentIcon icon={Edit24Regular} size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="mobile-drawer-mini-btn is-danger"
                                    aria-label={`删除分区 ${sec.name}`}
                                    disabled={nbSections.length <= 1}
                                    onClick={() => onDeleteSection(sec)}
                                  >
                                    <FluentIcon icon={Delete24Regular} size={14} />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

            <button type="button" className="mobile-drawer-new-folder" onClick={onCreateNotebook}>
              <FluentIcon icon={FolderAdd24Regular} size={17} />
              <span>新建笔记本</span>
            </button>
          </div>
        </div>

        <div className="mobile-drawer-footer">
          <button
            type="button"
            className="mobile-drawer-foot-btn"
            onClick={() => {
              onClose();
              onOpenTrash();
            }}
          >
            <FluentIcon icon={Delete24Regular} size={17} />
            <span>回收站</span>
          </button>
          <button
            type="button"
            className="mobile-drawer-foot-btn"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
          >
            <FluentIcon icon={Settings24Regular} size={17} />
            <span>设置与同步</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
