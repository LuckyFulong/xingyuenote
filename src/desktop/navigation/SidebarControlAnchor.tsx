import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../store';
import { hasAnyLeftSidebarOpen } from '../../store/sidebarState';
import { useUiPreferences } from '../../features/settings/uiPreferences';

interface SidebarControlAnchorProps {
  isNarrow?: boolean;
  mobileNavigationOpen?: boolean;
  onToggleMobileNavigation?: () => void;
  toggleButtonRef?: RefObject<HTMLButtonElement>;
}

const HOVER_OPEN_DELAY_MS = 240;
const HOVER_CLOSE_DELAY_MS = 180;

export function SidebarControlAnchor({
  isNarrow = false,
  mobileNavigationOpen = false,
  onToggleMobileNavigation,
  toggleButtonRef,
}: SidebarControlAnchorProps) {
  const railOpen = useStore((s) => s.railOpen);
  const pagePanelOpen = useStore((s) => s.pagePanelOpen);
  const trashOpen = useStore((s) => s.trashOpen);
  const trashSidebarOpen = useStore((s) => s.trashSidebarOpen);
  const galleryOpen = useStore((s) => s.galleryOpen);
  const mindmapOpen = useStore((s) => s.mindmapOpen);
  const demoMode = useStore((s) => s.demoMode);
  const toggleRail = useStore((s) => s.toggleRail);
  const togglePagePanel = useStore((s) => s.togglePagePanel);
  const toggleTrashSidebar = useStore((s) => s.toggleTrashSidebar);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const toggleMindmap = useStore((s) => s.toggleMindmap);
  const toggleSidebarSmart = useStore((s) => s.toggleSidebarSmart);

  const uiPrefs = useUiPreferences();
  const isSidebarLayout = uiPrefs.navigationLayout === 'sidebar';

  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 44, left: 12 });

  const hasAnyOpen = hasAnyLeftSidebarOpen(
    { railOpen, pagePanelOpen, trashOpen, trashSidebarOpen },
    isSidebarLayout,
  );
  const isExpanded = isNarrow ? mobileNavigationOpen : hasAnyOpen;

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const updateMenuPosition = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const left = Math.max(8, Math.min(Math.round(rect.left), vw - 228));
    setMenuPos({ top: Math.round(rect.bottom + 6), left });
  }, []);

  const openMenu = useCallback(() => {
    if (isNarrow) return;
    clearTimers();
    updateMenuPosition();
    setMenuOpen(true);
  }, [isNarrow, clearTimers, updateMenuPosition]);

  const closeMenu = useCallback(() => {
    clearTimers();
    setMenuOpen(false);
  }, [clearTimers]);

  const scheduleOpen = useCallback(() => {
    if (isNarrow) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (menuOpen) return;
    if (openTimerRef.current !== null) window.clearTimeout(openTimerRef.current);
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      updateMenuPosition();
      setMenuOpen(true);
    }, HOVER_OPEN_DELAY_MS);
  }, [isNarrow, menuOpen, updateMenuPosition]);

  const scheduleClose = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setMenuOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, []);

  useEffect(() => {
    if (isNarrow && menuOpen) closeMenu();
  }, [isNarrow, menuOpen, closeMenu]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (anchorRef.current?.contains(target) || menuRef.current?.contains(target))) {
        return;
      }
      closeMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
      }
    };
    const onBlurOrResize = () => closeMenu();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onBlurOrResize);
    window.addEventListener('blur', onBlurOrResize);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onBlurOrResize);
      window.removeEventListener('blur', onBlurOrResize);
    };
  }, [menuOpen, closeMenu]);

  const title = isNarrow
    ? (mobileNavigationOpen ? '关闭导航抽屉' : '打开导航抽屉')
    : trashOpen
      ? (trashSidebarOpen ? '收起回收站列表 (Ctrl+\\) · 悬停或右键展开菜单' : '展开回收站列表 (Ctrl+\\) · 悬停或右键展开菜单')
      : hasAnyOpen
        ? '收起侧边栏 (Ctrl+\\) · 悬停或右键单项控制'
        : '恢复侧边栏 (Ctrl+\\) · 悬停或右键单项控制';

  const ariaLabel = isNarrow
    ? (mobileNavigationOpen ? '关闭导航' : '打开导航')
    : trashOpen
      ? (trashSidebarOpen ? '收起回收站列表' : '展开回收站列表')
      : hasAnyOpen
        ? '收起侧边栏'
        : '展开侧边栏';

  const modeBadge = trashOpen ? '回收站' : isSidebarLayout ? '侧边三栏' : '顶部两栏';

  const renderGlyph = () => {
    if (!isNarrow && !trashOpen && isSidebarLayout) {
      if (railOpen && pagePanelOpen) {
        return (
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2.3" />
            <rect x="2.2" y="3.2" width="3.6" height="11.6" rx="1.6" fill="currentColor" fillOpacity="0.22" stroke="none" />
            <rect x="5.8" y="3.2" width="3.8" height="11.6" fill="currentColor" fillOpacity="0.14" stroke="none" />
            <line x1="5.8" y1="2.8" x2="5.8" y2="15.2" />
            <line x1="9.6" y1="2.8" x2="9.6" y2="15.2" />
          </svg>
        );
      }
      if (railOpen && !pagePanelOpen) {
        return (
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2.3" />
            <rect x="2.2" y="3.2" width="3.6" height="11.6" rx="1.6" fill="currentColor" fillOpacity="0.24" stroke="none" />
            <line x1="5.8" y1="2.8" x2="5.8" y2="15.2" />
          </svg>
        );
      }
      if (!railOpen && pagePanelOpen) {
        return (
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2.3" />
            <rect x="2.2" y="3.2" width="4.8" height="11.6" rx="1.6" fill="currentColor" fillOpacity="0.2" stroke="none" />
            <line x1="7.0" y1="2.8" x2="7.0" y2="15.2" />
          </svg>
        );
      }
    }

    if (isExpanded) {
      return (
        <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2.3" />
          <rect x="2.2" y="3.2" width="4.6" height="11.6" rx="1.6" fill="currentColor" fillOpacity="0.22" stroke="none" />
          <line x1="6.8" y1="2.8" x2="6.8" y2="15.2" />
        </svg>
      );
    }

    return (
      <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="1.8" y="2.8" width="14.4" height="12.4" rx="2.3" />
        <line x1="5.2" y1="6.1" x2="5.2" y2="11.9" strokeOpacity="0.55" />
        <polyline points="8.6 6.8 11.1 9 8.6 11.2" strokeWidth="1.5" />
      </svg>
    );
  };

  return (
    <div
      ref={anchorRef}
      className="titlebar-sidebar-anchor is-hide-when-docked"
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return;
        scheduleOpen();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse') return;
        scheduleClose();
      }}
    >
      <button
        ref={toggleButtonRef}
        type="button"
        className={`icon-btn sidebar-toggle-btn ${!isExpanded ? 'is-collapsed' : ''} ${menuOpen ? 'is-menu-open' : ''}`}
        title={title}
        aria-label={ariaLabel}
        aria-expanded={isExpanded}
        aria-controls={isNarrow ? 'mobile-navigation-drawer' : undefined}
        onClick={() => {
          closeMenu();
          if (isNarrow) {
            onToggleMobileNavigation?.();
          } else {
            toggleSidebarSmart(isSidebarLayout);
          }
        }}
        onContextMenu={(event) => {
          if (isNarrow) return;
          event.preventDefault();
          event.stopPropagation();
          if (menuOpen) closeMenu();
          else openMenu();
        }}
      >
        {renderGlyph()}
      </button>

      {menuOpen && !isNarrow && createPortal(
        <div
          ref={menuRef}
          className="sidebar-anchor-menu"
          role="menu"
          aria-label="侧边面板控制"
          style={{ top: `${menuPos.top}px`, left: `${menuPos.left}px` }}
          onPointerEnter={(event) => {
            if (event.pointerType !== 'mouse') return;
            if (closeTimerRef.current !== null) {
              window.clearTimeout(closeTimerRef.current);
              closeTimerRef.current = null;
            }
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'mouse') return;
            scheduleClose();
          }}
        >
          <div className="sidebar-anchor-menu-head">
            <span>侧边面板</span>
            <span className="sidebar-anchor-badge">{modeBadge}</span>
          </div>

          {trashOpen ? (
            <>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={trashSidebarOpen}
                className={`sidebar-anchor-item ${trashSidebarOpen ? 'is-on' : ''}`}
                onClick={() => toggleTrashSidebar()}
              >
                <span className="sidebar-anchor-item-label">回收站列表</span>
                <span className={`sidebar-anchor-switch ${trashSidebarOpen ? 'is-on' : ''}`} aria-hidden="true" />
              </button>
              <div className="sidebar-anchor-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="sidebar-anchor-item"
                onClick={() => {
                  toggleTrash(false);
                  closeMenu();
                }}
              >
                <span className="sidebar-anchor-item-label">返回笔记</span>
              </button>
            </>
          ) : (
            <>
              {isSidebarLayout && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={railOpen}
                  className={`sidebar-anchor-item ${railOpen ? 'is-on' : ''}`}
                  onClick={() => toggleRail()}
                >
                  <span className="sidebar-anchor-item-label">笔记本树栏</span>
                  <span className={`sidebar-anchor-switch ${railOpen ? 'is-on' : ''}`} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={pagePanelOpen}
                className={`sidebar-anchor-item ${pagePanelOpen ? 'is-on' : ''}`}
                onClick={() => togglePagePanel()}
              >
                <span className="sidebar-anchor-item-label">页面栏</span>
                <span className={`sidebar-anchor-switch ${pagePanelOpen ? 'is-on' : ''}`} aria-hidden="true" />
              </button>
              {!demoMode && !galleryOpen && (
                <>
                  <div className="sidebar-anchor-sep" role="separator" />
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={mindmapOpen}
                    className={`sidebar-anchor-item ${mindmapOpen ? 'is-on' : ''}`}
                    onClick={() => {
                      toggleMindmap();
                      closeMenu();
                    }}
                  >
                    <span className="sidebar-anchor-item-label">分区导图</span>
                    <kbd className="sidebar-anchor-kbd">Ctrl+M</kbd>
                  </button>
                </>
              )}
              <div className="sidebar-anchor-sep" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="sidebar-anchor-item is-primary-action"
                onClick={() => {
                  toggleSidebarSmart(isSidebarLayout);
                  closeMenu();
                }}
              >
                <span className="sidebar-anchor-item-label">{hasAnyOpen ? '全部收起' : '恢复上次展开'}</span>
                <kbd className="sidebar-anchor-kbd">Ctrl+\</kbd>
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
