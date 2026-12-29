import type React from 'react';
import {
  Add24Filled,
  CheckmarkCircle24Filled,
  Circle24Regular,
  Cloud24Regular,
  Delete24Regular,
  Dismiss24Regular,
  FolderArrowRight24Regular,
  LockClosed24Regular,
  Navigation24Regular,
  Pen24Regular,
  Pin24Filled,
  Pin24Regular,
  Search24Regular,
  ShareAndroid24Regular,
  Star24Filled,
  Star24Regular,
} from '@fluentui/react-icons';
import { FluentIcon, ListTodoIcon } from '../shared/ui/FluentIcon';
import { renderInkStrokeElement } from '../features/blocks/InkBlock';
import type { MobileFilter } from './MobileDrawer';
import { formatNoteDate, greetingForNow, gridPreviewSnippet } from './mobileFormat';
import { MobilePullSync } from './MobilePullSync';
import { MobileSyncButton } from './MobileSyncButton';
import type { Page } from '../types';
import {
  MOBILE_PAGE_BATCH,
  MobileImageThumb,
  type FlipMetrics,
  type MobileScreen,
  type PageCardMeta,
  type ViewMode,
} from './mobileAppHelpers';

export interface MobileHomeStageProps {
  homeStageRef: React.RefObject<HTMLDivElement>;
  listScrollRef: React.RefObject<HTMLDivElement>;
  loadMoreSentinelRef: React.RefObject<HTMLDivElement>;
  homeSwipeRef: React.MutableRefObject<{ x: number; y: number; t: number; inSwipeCard: boolean; wasSwipeRowOpen: boolean } | null>;
  swipeRowRefs: React.MutableRefObject<Map<string, HTMLDivElement>>;
  closingSwipeIdsRef: React.MutableRefObject<Set<string>>;
  suppressCardClickRef: React.MutableRefObject<boolean>;
  pressOriginRef: React.MutableRefObject<{ x: number; y: number } | null>;
  returnToSearchRef: React.MutableRefObject<boolean>;
  screen: MobileScreen;
  editorClosing: { x: string; y: string; flip: FlipMetrics | null } | null;
  selectMode: boolean;
  drawerOpen: boolean;
  globalSearchOpen: boolean;
  homeMoreOpen: boolean;
  openSwipeId: string | null;
  setOpenSwipeId: (id: string | null) => void;
  closeSwipeRow: (id?: string) => void;
  setDrawerOpen: (open: boolean) => void;
  exitSelectMode: () => void;
  selectedPageIds: Set<string>;
  setSelectedPageIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  filteredPages: Page[];
  activeFilterTitle: string;
  setGlobalSearchQuery: (q: string) => void;
  setGlobalSearchOpen: (open: boolean) => void;
  setHomeMoreOpen: (open: boolean) => void;
  demoMode: boolean;
  viewMode: ViewMode;
  selectViewMode: (mode: ViewMode) => void;
  filter: MobileFilter;
  setFilter: (filter: MobileFilter) => void;
  tipDismissed: boolean;
  toggleSettings: (open?: boolean) => void;
  dismissTip: () => void;
  handleEmptyCreate: () => void;
  groupedTimeline: Array<{ label: string; totalCount: number; items: Page[] }>;
  summarizePageCard: (pg: Page) => PageCardMeta;
  favoritePageIds: string[];
  toggleSelectPage: (id: string) => void;
  selectPage: (id: string) => void;
  setIsEditingFocus: (focused: boolean) => void;
  switchToEditor: (cardEl?: HTMLElement | null, pageId?: string) => void;
  startCardLongPress: (pageId: string, x: number, y: number) => void;
  cancelCardLongPress: () => void;
  toggleFavorite: (id: string) => void;
  setMoveTargetIds: (ids: string[]) => void;
  togglePagePin: (id: string) => void;
  handleBatchDeletePages: (ids: string[]) => Promise<void> | void;
  visibleLimit: number;
  setVisibleLimit: React.Dispatch<React.SetStateAction<number>>;
  pages: Page[];
  handleSharePages: (ids: string[]) => Promise<void> | void;
  openBatchLockSheet: () => void;
  setPagesFavorite: (ids: string[], fav: boolean) => void;
  setPagesPinned: (ids: string[], pinned: boolean) => void;
  handleCreateNewNote: (kind: 'text' | 'todo' | 'ink', originEl?: HTMLElement | null) => void;
}

export function MobileHomeStage({
  homeStageRef,
  listScrollRef,
  loadMoreSentinelRef,
  homeSwipeRef,
  swipeRowRefs,
  closingSwipeIdsRef,
  suppressCardClickRef,
  pressOriginRef,
  returnToSearchRef,
  screen,
  editorClosing,
  selectMode,
  drawerOpen,
  globalSearchOpen,
  homeMoreOpen,
  openSwipeId,
  setOpenSwipeId,
  closeSwipeRow,
  setDrawerOpen,
  exitSelectMode,
  selectedPageIds,
  setSelectedPageIds,
  filteredPages,
  activeFilterTitle,
  setGlobalSearchQuery,
  setGlobalSearchOpen,
  setHomeMoreOpen,
  demoMode,
  viewMode,
  selectViewMode,
  filter,
  setFilter,
  tipDismissed,
  toggleSettings,
  dismissTip,
  handleEmptyCreate,
  groupedTimeline,
  summarizePageCard,
  favoritePageIds,
  toggleSelectPage,
  selectPage,
  setIsEditingFocus,
  switchToEditor,
  startCardLongPress,
  cancelCardLongPress,
  toggleFavorite,
  setMoveTargetIds,
  togglePagePin,
  handleBatchDeletePages,
  visibleLimit,
  setVisibleLimit,
  pages,
  handleSharePages,
  openBatchLockSheet,
  setPagesFavorite,
  setPagesPinned,
  handleCreateNewNote,
}: MobileHomeStageProps) {
  return (
    <div
      ref={homeStageRef}
      className={`mobile-home-stage${screen === 'editor' ? ' is-underneath' : ''}${editorClosing ? ' is-closing-transition' : ''}`}
      aria-hidden={screen === 'editor'}
      style={screen === 'editor' ? { visibility: 'hidden', pointerEvents: 'none' } : undefined}
      onTouchStart={(event) => {
        if (event.touches.length !== 1 || selectMode || drawerOpen || globalSearchOpen || homeMoreOpen) {
          homeSwipeRef.current = null;
          return;
        }
        const t = event.touches[0];
        const target = event.target instanceof Element ? event.target : null;
        const swipeRow = target?.closest('.mobile-swipe-reveal');
        const isInsideOpenRow = Boolean(openSwipeId && swipeRow && swipeRowRefs.current.get(openSwipeId) === swipeRow);
        if (openSwipeId && !isInsideOpenRow) {
          closeSwipeRow(openSwipeId);
        }
        homeSwipeRef.current = {
          x: t.clientX,
          y: t.clientY,
          t: Date.now(),
          inSwipeCard: Boolean(swipeRow),
          wasSwipeRowOpen: isInsideOpenRow,
        };
      }}
      onTouchEnd={(event) => {
        const start = homeSwipeRef.current;
        homeSwipeRef.current = null;
        if (!start || event.changedTouches.length === 0) return;
        const t = event.changedTouches[0];
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        const dt = Date.now() - start.t;
        if (dt > 800 || Math.abs(dx) < 44 || Math.abs(dx) <= Math.abs(dy) * 1.25) return;
        // Right-swipe anywhere on home opens the left sidebar (except while swiping an open card back closed).
        if (dx > 44 && !start.wasSwipeRowOpen) {
          closeSwipeRow();
          setDrawerOpen(true);
        }
      }}
      onTouchCancel={() => {
        homeSwipeRef.current = null;
      }}
    >
      {selectMode ? (
        <header className="mobile-home-header mobile-select-header">
          <button type="button" className="mobile-select-head-btn" onClick={exitSelectMode}>
            取消
          </button>
          <div className="mobile-select-head-title">已选 {selectedPageIds.size} 项</div>
          <button
            type="button"
            className="mobile-select-head-btn is-accent"
            onClick={() => {
              const allSelected = filteredPages.length > 0 && filteredPages.every((p) => selectedPageIds.has(p.id));
              setSelectedPageIds(allSelected ? new Set() : new Set(filteredPages.map((p) => p.id)));
            }}
          >
            {filteredPages.length > 0 && filteredPages.every((p) => selectedPageIds.has(p.id)) ? '全不选' : '全选'}
          </button>
        </header>
      ) : (
        <header className="mobile-home-header">
          <button
            type="button"
            className="mobile-home-title-btn"
            aria-label="打开笔记本导航"
            onClick={() => {
              closeSwipeRow();
              setDrawerOpen(true);
            }}
          >
            <FluentIcon icon={Navigation24Regular} size={20} />
            <span>{activeFilterTitle}</span>
          </button>
          <div className="mobile-home-actions">
            <MobileSyncButton
              disabled={demoMode}
              onOpenSettings={() => {
                closeSwipeRow();
                toggleSettings(true);
              }}
            />
            <button
              type="button"
              className="mobile-circle-btn"
              aria-label="全局搜索"
              onClick={() => {
                closeSwipeRow();
                returnToSearchRef.current = false;
                setGlobalSearchQuery('');
                setGlobalSearchOpen(true);
              }}
            >
              <FluentIcon icon={Search24Regular} size={19} />
            </button>
          </div>
        </header>
      )}

      <div
        ref={listScrollRef}
        className="mobile-body mobile-home-scroll"
        onScroll={() => {
          if (openSwipeId) closeSwipeRow();
        }}
      >
        <MobilePullSync scrollRef={listScrollRef} disabled={demoMode} />
        <div className="mobile-greeting-row">
          <div className="mobile-greeting">
            {greetingForNow()}，已记 <span className="mobile-greeting-count">{filteredPages.length}</span> 篇~
          </div>
          <div className="mobile-view-switch-pill" role="group" aria-label="视图切换">
            <div
              className="mobile-view-switch-thumb"
              aria-hidden="true"
              style={{ transform: `translateX(${viewMode === 'grid' ? '0%' : '100%'})` }}
            />
            <button
              type="button"
              className={`mobile-view-switch-btn ${viewMode === 'grid' ? 'is-active' : ''}`}
              aria-label="切换为三列卡片视图"
              aria-pressed={viewMode === 'grid'}
              onClick={() => selectViewMode('grid')}
            >
              宫格
            </button>
            <button
              type="button"
              className={`mobile-view-switch-btn ${viewMode === 'list' ? 'is-active' : ''}`}
              aria-label="切换为列表视图"
              aria-pressed={viewMode === 'list'}
              onClick={() => selectViewMode('list')}
            >
              列表
            </button>
          </div>
        </div>

        {(() => {
          const segIdx = filter.kind === 'all' ? 0 : filter.kind === 'favorites' ? 1 : filter.kind === 'todo' ? 2 : -1;
          return (
            <div className="mobile-fluid-seg" role="tablist" aria-label="快速筛选">
              <div
                className="mobile-fluid-thumb"
                aria-hidden="true"
                style={{
                  opacity: segIdx >= 0 ? 1 : 0,
                  transform: `translateX(${Math.max(0, segIdx) * 100}%)`,
                }}
              />
              <button
                type="button"
                role="tab"
                aria-selected={filter.kind === 'all'}
                className={`mobile-fluid-tab ${filter.kind === 'all' ? 'is-active' : ''}`}
                onClick={() => setFilter({ kind: 'all' })}
              >
                全部
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter.kind === 'favorites'}
                className={`mobile-fluid-tab ${filter.kind === 'favorites' ? 'is-active' : ''}`}
                onClick={() => setFilter({ kind: 'favorites' })}
              >
                星标
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter.kind === 'todo'}
                className={`mobile-fluid-tab ${filter.kind === 'todo' ? 'is-active' : ''}`}
                onClick={() => setFilter({ kind: 'todo' })}
              >
                待办
              </button>
            </div>
          );
        })()}

        {!tipDismissed && (
          <div className="mobile-tip-banner">
            <button type="button" className="mobile-tip-main" onClick={() => toggleSettings(true)}>
              <div className="mobile-tip-title">
                <span className="mobile-tip-dot" aria-hidden="true" />
                <FluentIcon icon={Cloud24Regular} size={16} /> 让笔记随身可用
              </div>
              <div className="mobile-tip-sub">在设置中管理同步、备份与外观主题色</div>
            </button>
            <button
              type="button"
              className="mobile-tip-close"
              aria-label="关闭提示"
              onClick={dismissTip}
            >
              <FluentIcon icon={Dismiss24Regular} size={15} />
            </button>
          </div>
        )}

        {filteredPages.length === 0 ? (() => {
          const emptyCopy = filter.kind === 'favorites'
            ? {
                icon: Star24Regular,
                title: '还没有星标笔记',
                sub: '在常用或重要的笔记里点亮星星，就能在这里一眼找到',
                cta: '新建星标笔记',
              }
            : filter.kind === 'todo'
              ? {
                  icon: CheckmarkCircle24Filled,
                  title: '待办全都清空啦',
                  sub: '随时新建一条待办清单，完成一项勾掉一项',
                  cta: '新建待办笔记',
                }
              : filter.kind === 'ink'
                ? {
                    icon: Pen24Regular,
                    title: '还没有手写画板',
                    sub: '随手画草图、写公式或标注思路，支持自由缩放',
                    cta: '开始手写笔记',
                  }
                : {
                    icon: Add24Filled,
                    title: '这里还空着',
                    sub: '随时记下灵光一闪、会议要点或日常清单',
                    cta: '写下第一条笔记',
                  };
          return (
            <div className="mobile-empty-home">
              <div className="mobile-empty-badge" aria-hidden="true">
                <FluentIcon icon={emptyCopy.icon} size={26} />
              </div>
              <h3 className="mobile-empty-title">{emptyCopy.title}</h3>
              <p className="mobile-empty-sub">{emptyCopy.sub}</p>
              <button type="button" className="mobile-empty-cta" onClick={handleEmptyCreate}>
                {emptyCopy.cta}
              </button>
            </div>
          );
        })() : (
          groupedTimeline.map((group) => (
            <section key={group.label} className="mobile-timeline-group">
              <h2 className="mobile-timeline-heading">
                <span>{group.label}</span>
                <span className="mobile-timeline-count">{group.totalCount} 篇</span>
              </h2>
              <div className={viewMode === 'grid' ? 'mobile-cards-grid' : 'mobile-cards-list'}>
                {group.items.map((pg) => {
                  const meta = summarizePageCard(pg);
                  const isFav = favoritePageIds.includes(pg.id);
                  const isPinned = Boolean(pg.pinned);
                  const isSelected = selectedPageIds.has(pg.id);

                  const handleCardClick = (event: React.MouseEvent<HTMLElement>) => {
                    if (suppressCardClickRef.current) {
                      suppressCardClickRef.current = false;
                      return;
                    }
                    if (selectMode) {
                      toggleSelectPage(pg.id);
                      return;
                    }
                    if (openSwipeId === pg.id) {
                      closeSwipeRow(pg.id);
                      return;
                    }
                    if (openSwipeId) closeSwipeRow();
                    const target = event.currentTarget;
                    selectPage(pg.id);
                    setIsEditingFocus(false);
                    switchToEditor(target, pg.id);
                  };

                  const longPressBind = {
                    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
                      if (selectMode) return;
                      startCardLongPress(pg.id, event.clientX, event.clientY);
                    },
                    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
                      const origin = pressOriginRef.current;
                      if (!origin) return;
                      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 8) {
                        cancelCardLongPress();
                      }
                    },
                    onPointerUp: cancelCardLongPress,
                    onPointerCancel: cancelCardLongPress,
                    onContextMenu: (event: React.MouseEvent<HTMLElement>) => event.preventDefault(),
                  };

                  if (viewMode === 'grid') {
                    return (
                      <button
                        key={pg.id}
                        type="button"
                        data-page-card-id={pg.id}
                        className={`mobile-grid-card ${isSelected ? 'is-selected' : ''}`}
                        onClick={handleCardClick}
                        {...longPressBind}
                      >
                        <div className="mobile-grid-preview">
                          <span className="mobile-grid-bookmark" style={{ background: meta.accentColor }} aria-hidden="true" />
                          {selectMode && (
                            <span className={`mobile-grid-select-badge ${isSelected ? 'is-checked' : ''}`}>
                              <FluentIcon icon={isSelected ? CheckmarkCircle24Filled : Circle24Regular} size={20} />
                            </span>
                          )}
                          {!selectMode && isPinned && (
                            <span className="mobile-grid-pin-badge" aria-label="已置顶">
                              <FluentIcon icon={Pin24Filled} size={11} />
                            </span>
                          )}
                          {meta.locked ? (
                            <div className="mobile-grid-locked">
                              <FluentIcon icon={LockClosed24Regular} size={20} />
                            </div>
                          ) : meta.inkBlock?.ink ? (
                            <svg
                              className="mobile-grid-ink"
                              viewBox={`0 0 ${meta.inkBlock.ink.width} ${meta.inkBlock.ink.height}`}
                              preserveAspectRatio="xMidYMid meet"
                            >
                              {meta.inkBlock.ink.strokes.map((s, idx) => renderInkStrokeElement(s, idx))}
                            </svg>
                          ) : meta.overlayPreview ? (
                            <svg
                              className="mobile-grid-ink"
                              viewBox={meta.overlayPreview.viewBox}
                              preserveAspectRatio="xMidYMid meet"
                            >
                              {meta.overlayPreview.strokes.map((s, idx) => renderInkStrokeElement(s, idx))}
                            </svg>
                          ) : meta.imageAssetId ? (
                            <MobileImageThumb assetId={meta.imageAssetId} />
                          ) : (
                            <div className="mobile-grid-text-preview">{gridPreviewSnippet(meta.snippet)}</div>
                          )}
                          <span className="mobile-grid-section">{meta.sectionName}</span>
                        </div>
                        <div className="mobile-grid-title">
                          <span>{pg.title || '未命名页面'}</span>
                        </div>
                        <div className="mobile-grid-date">
                          <span>{formatNoteDate(pg.updatedAt)}</span>
                          {isFav && <FluentIcon icon={Star24Filled} size={12} />}
                        </div>
                      </button>
                    );
                  }

                  return (
                    <div
                      key={pg.id}
                      ref={(node) => {
                        if (node) swipeRowRefs.current.set(pg.id, node);
                        else swipeRowRefs.current.delete(pg.id);
                      }}
                      className={`mobile-swipe-reveal ${selectMode ? 'is-select-mode' : ''}`}
                      onTouchStart={() => {
                        closingSwipeIdsRef.current.delete(pg.id);
                        if (selectMode) return;
                        for (const [otherId, el] of swipeRowRefs.current.entries()) {
                          if (otherId !== pg.id && el.scrollLeft > 4) {
                            closeSwipeRow(otherId);
                          }
                        }
                      }}
                      onScroll={(event) => {
                        if (selectMode) return;
                        const left = event.currentTarget.scrollLeft;
                        if (left <= 4) {
                          closingSwipeIdsRef.current.delete(pg.id);
                          if (openSwipeId === pg.id) setOpenSwipeId(null);
                          return;
                        }
                        if (closingSwipeIdsRef.current.has(pg.id)) return;
                        if (left > 16 && openSwipeId !== pg.id) {
                          for (const [otherId, el] of swipeRowRefs.current.entries()) {
                            if (otherId !== pg.id && el.scrollLeft > 4) {
                              closeSwipeRow(otherId);
                            }
                          }
                          setOpenSwipeId(pg.id);
                        }
                      }}
                    >
                      <button
                        type="button"
                        data-page-card-id={pg.id}
                        className={`mobile-list-card mobile-swipe-content ${isSelected ? 'is-selected' : ''}`}
                        onClick={handleCardClick}
                        {...longPressBind}
                      >
                        {selectMode && (
                          <span className={`mobile-list-select-check ${isSelected ? 'is-checked' : ''}`}>
                            <FluentIcon icon={isSelected ? CheckmarkCircle24Filled : Circle24Regular} size={22} />
                          </span>
                        )}
                        <div className="mobile-list-card-body">
                          <div className="mobile-list-title-row">
                            <span className="mobile-list-bookmark" style={{ background: meta.accentColor }} aria-hidden="true" />
                            <span className="mobile-list-title">{pg.title || '未命名页面'}</span>
                            {isPinned && <FluentIcon icon={Pin24Filled} size={13} className="mobile-list-pin" />}
                            {meta.locked && <FluentIcon icon={LockClosed24Regular} size={13} className="mobile-list-lock" />}
                            {isFav && <FluentIcon icon={Star24Filled} size={13} className="mobile-list-fav" />}
                          </div>
                          <div className="mobile-list-sub">
                            <span className="mobile-list-date">{formatNoteDate(pg.updatedAt)}</span>
                            <span className="mobile-list-snippet">{meta.snippet}</span>
                          </div>
                        </div>
                        {!meta.locked && (meta.inkBlock?.ink || meta.overlayPreview || meta.imageAssetId) && (
                          <div className="mobile-list-thumb">
                            {meta.inkBlock?.ink ? (
                              <svg
                                className="mobile-thumb-ink"
                                viewBox={`0 0 ${meta.inkBlock.ink.width} ${meta.inkBlock.ink.height}`}
                                preserveAspectRatio="xMidYMid meet"
                              >
                                {meta.inkBlock.ink.strokes.map((s, idx) => renderInkStrokeElement(s, idx))}
                              </svg>
                            ) : meta.overlayPreview ? (
                              <svg
                                className="mobile-thumb-ink"
                                viewBox={meta.overlayPreview.viewBox}
                                preserveAspectRatio="xMidYMid meet"
                              >
                                {meta.overlayPreview.strokes.map((s, idx) => renderInkStrokeElement(s, idx))}
                              </svg>
                            ) : meta.imageAssetId ? (
                              <MobileImageThumb assetId={meta.imageAssetId} />
                            ) : null}
                          </div>
                        )}
                      </button>

                      {!selectMode && (
                        <div className="mobile-swipe-actions" role="group" aria-label={`${pg.title || '未命名页面'}操作`}>
                          <button
                            type="button"
                            className={`mobile-swipe-btn is-fav ${isFav ? 'is-on' : ''}`}
                            aria-label={isFav ? '取消收藏' : '收藏'}
                            title={isFav ? '取消收藏' : '收藏'}
                            tabIndex={openSwipeId === pg.id ? 0 : -1}
                            onClick={() => {
                              toggleFavorite(pg.id);
                              closeSwipeRow(pg.id);
                            }}
                          >
                            <FluentIcon icon={isFav ? Star24Filled : Star24Regular} size={18} />
                          </button>
                          <button
                            type="button"
                            className="mobile-swipe-btn is-move"
                            aria-label="移动"
                            title="移动"
                            tabIndex={openSwipeId === pg.id ? 0 : -1}
                            onClick={() => {
                              closeSwipeRow(pg.id);
                              setMoveTargetIds([pg.id]);
                            }}
                          >
                            <FluentIcon icon={FolderArrowRight24Regular} size={18} />
                          </button>
                          <button
                            type="button"
                            className={`mobile-swipe-btn is-pin ${isPinned ? 'is-on' : ''}`}
                            aria-label={isPinned ? '取消置顶' : '置顶'}
                            title={isPinned ? '取消置顶' : '置顶'}
                            tabIndex={openSwipeId === pg.id ? 0 : -1}
                            onClick={() => {
                              togglePagePin(pg.id);
                              closeSwipeRow(pg.id);
                            }}
                          >
                            <FluentIcon icon={isPinned ? Pin24Filled : Pin24Regular} size={18} />
                          </button>
                          <button
                            type="button"
                            className="mobile-swipe-btn is-delete"
                            aria-label="删除"
                            title="删除"
                            tabIndex={openSwipeId === pg.id ? 0 : -1}
                            disabled={demoMode}
                            onClick={() => {
                              void handleBatchDeletePages([pg.id]);
                            }}
                          >
                            <FluentIcon icon={Delete24Regular} size={18} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
        {filteredPages.length > visibleLimit && (
          <div ref={loadMoreSentinelRef} className="mobile-load-more">
            <button
              type="button"
              className="btn"
              onClick={() => setVisibleLimit((prev) => Math.min(filteredPages.length, prev + MOBILE_PAGE_BATCH))}
            >
              继续显示更多（剩余 {filteredPages.length - visibleLimit} 条）
            </button>
          </div>
        )}
      </div>

      {selectMode ? (() => {
        const ids = [...selectedPageIds];
        const selectedPages = pages.filter((p) => selectedPageIds.has(p.id));
        const allFav = ids.length > 0 && ids.every((id) => favoritePageIds.includes(id));
        const allPinned = selectedPages.length > 0 && selectedPages.every((p) => Boolean(p.pinned));
        return (
          <div className="mobile-multi-dock" role="toolbar" aria-label="批量操作">
            <button
              type="button"
              className="mobile-multi-action"
              disabled={ids.length === 0}
              onClick={() => { void handleSharePages(ids); }}
            >
              <FluentIcon icon={ShareAndroid24Regular} size={19} />
              <span>分享</span>
            </button>
            <button
              type="button"
              className="mobile-multi-action"
              disabled={ids.length === 0 || demoMode}
              onClick={() => setMoveTargetIds(ids)}
            >
              <FluentIcon icon={FolderArrowRight24Regular} size={19} />
              <span>移动</span>
            </button>
            <button
              type="button"
              className="mobile-multi-action"
              disabled={ids.length === 0 || demoMode}
              onClick={openBatchLockSheet}
            >
              <FluentIcon icon={LockClosed24Regular} size={19} />
              <span>加锁</span>
            </button>
            <button
              type="button"
              className="mobile-multi-action"
              disabled={ids.length === 0}
              onClick={() => {
                setPagesFavorite(ids, !allFav);
                exitSelectMode();
              }}
            >
              <FluentIcon icon={allFav ? Star24Filled : Star24Regular} size={19} />
              <span>{allFav ? '取消收藏' : '收藏'}</span>
            </button>
            <button
              type="button"
              className="mobile-multi-action"
              disabled={ids.length === 0 || demoMode}
              onClick={() => {
                setPagesPinned(ids, !allPinned);
                exitSelectMode();
              }}
            >
              <FluentIcon icon={allPinned ? Pin24Filled : Pin24Regular} size={19} />
              <span>{allPinned ? '取消置顶' : '置顶'}</span>
            </button>
            <button
              type="button"
              className="mobile-multi-action is-danger"
              disabled={ids.length === 0 || demoMode}
              onClick={() => { void handleBatchDeletePages(ids); }}
            >
              <FluentIcon icon={Delete24Regular} size={19} />
              <span>删除</span>
            </button>
          </div>
        );
      })() : (
        <div className="mobile-home-dock" role="toolbar" aria-label="快速新建">
          <button
            type="button"
            className="mobile-home-dock-btn"
            aria-label="新建手写笔记"
            onClick={() => handleCreateNewNote('ink')}
          >
            <FluentIcon icon={Pen24Regular} size={20} />
          </button>
          <button
            type="button"
            className="mobile-home-dock-primary"
            aria-label="新建笔记"
            onClick={(event) => handleCreateNewNote('text', event.currentTarget)}
          >
            <FluentIcon icon={Add24Filled} size={24} />
          </button>
          <button
            type="button"
            className="mobile-home-dock-btn"
            aria-label="新建待办笔记"
            onClick={(event) => handleCreateNewNote('todo', event.currentTarget)}
          >
            <ListTodoIcon size={20} />
          </button>
        </div>
      )}
    </div>
  );
}
