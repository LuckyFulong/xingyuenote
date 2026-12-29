import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowEnterLeft24Regular,
  Checkmark16Regular,
  ChevronDown24Regular,
  ChevronUp24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Image24Regular,
  Search24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { Popover } from '../../shared/ui/Popover';
import { useStore } from '../../store';
import { isPageLocked, isSectionLocked } from '../../security';
import { cachedBlockSearchText, sharedSearchIndex } from '../../searchIndex';
import { snippet } from '../../utils';
import './SearchPalette.css';

function cachedSearchBlockText(block: Parameters<typeof cachedBlockSearchText>[0]): string {
  return cachedBlockSearchText(block).text;
}

interface Hit {
  key: string;
  pageId: string;
  blockId: string | null;
  title: string;
  crumb: string;
  text: string;
  notebookId: string;
  sectionId: string;
  updatedAt: number;
  trash?: boolean;
  trashId?: string;
  score?: number;
}

type UpdatedRange = 'any' | 'day' | 'week' | 'month';

function Highlighted({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = query.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let index = lower.indexOf(needle);
  if (index < 0) return <>{text}</>;
  let key = 0;
  while (index >= 0) {
    if (index > cursor) parts.push(text.slice(cursor, index));
    parts.push(<mark key={key++}>{text.slice(index, index + query.length)}</mark>);
    cursor = index + query.length;
    index = lower.indexOf(needle, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

const SEARCH_HISTORY_KEY = 'mynote.searchHistory';
const RESULT_PAGE_SIZE = 120;

function readSearchHistory(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function SearchPalette({ closeOnSelect = false }: { closeOnSelect?: boolean } = {}) {
  const open = useStore((s) => s.searchOpen);
  const [pageOnlySignal, setPageOnlySignal] = useState(0);

  useEffect(() => {
    const onOpenPageSearch = () => {
      useStore.getState().setSearchScope('page');
      setPageOnlySignal((n) => n + 1);
    };
    window.addEventListener('mynote:open-page-search', onOpenPageSearch);
    return () => window.removeEventListener('mynote:open-page-search', onOpenPageSearch);
  }, []);

  if (!open) return null;
  return (
    <SearchPaletteInner
      closeOnSelect={closeOnSelect}
      pageOnlySignal={pageOnlySignal}
    />
  );
}

function SearchPaletteInner({
  closeOnSelect,
  pageOnlySignal,
}: {
  closeOnSelect: boolean;
  pageOnlySignal: number;
}) {
  const open = true;
  const toggleSearch = useStore((s) => s.toggleSearch);
  const searchScope = useStore((s) => s.searchScope);
  const setSearchScope = useStore((s) => s.setSearchScope);
  const currentPageId = useStore((s) => s.currentPageId);
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const notebooks = useStore((s) => s.notebooks);
  const blocks = useStore((s) => s.blocks);
  const locateBlock = useStore((s) => s.locateBlock);
  const selectPage = useStore((s) => s.selectPage);
  const requestMobileOpenPage = useStore((s) => s.requestMobileOpenPage);
  const trash = useStore((s) => s.trash);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const recentPageIds = useStore((s) => s.recentPageIds);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const setSearchQuery = useStore((s) => s.setSearchQuery);
  const searchMatchIndex = useStore((s) => s.searchMatchIndex);
  const pageMatchCount = useStore((s) => s.searchPageMatchCount);
  const pageMatches = useStore((s) => s.searchPageMatches);
  const setSearchMatchIndex = useStore((s) => s.setSearchMatchIndex);
  const bumpSearchScrollTick = useStore((s) => s.bumpSearchScrollTick);
  const setSearchJumpBlockId = useStore((s) => s.setSearchJumpBlockId);
  const ensureAllBlocksLoaded = useStore((s) => s.ensureAllBlocksLoaded);

  useEffect(() => {
    if (open) void ensureAllBlocksLoaded();
  }, [open, ensureAllBlocksLoaded]);

  const query = useStore((s) => s.searchQuery);
  const deferredQuery = useDeferredValue(query);
  const setQuery = setSearchQuery;
  const [cursor, setCursor] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(RESULT_PAGE_SIZE);
  const currentPageOnly = searchScope === 'page';
  const [includeTrash, setIncludeTrash] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(readSearchHistory);
  const [notebookFilter, setNotebookFilter] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [updatedFilter, setUpdatedFilter] = useState<UpdatedRange>('any');
  const [filterMenu, setFilterMenu] = useState<'notebook' | 'section' | 'updated' | null>(null);
  const [selectedHitKey, setSelectedHitKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const notebookBtnRef = useRef<HTMLButtonElement>(null);
  const sectionBtnRef = useRef<HTMLButtonElement>(null);
  const updatedBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const indexRevRef = useRef(0);
  const isModalMode = closeOnSelect;

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCursor(0);
    setVisibleLimit(RESULT_PAGE_SIZE);
    setIncludeTrash(false);
    setSelectedHitKey(null);
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Tab' && isModalMode && asideRef.current) {
        const focusables = Array.from(
          asideRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = document.activeElement as HTMLElement | null;
          if (!asideRef.current.contains(active)) {
            event.preventDefault();
            first.focus();
            return;
          }
          if (event.shiftKey && active === first) {
            event.preventDefault();
            last.focus();
            return;
          }
          if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
            return;
          }
        }
        return;
      }
      if (event.key !== 'Escape') return;
      const otherDialogs = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).filter(
        (el) => el !== asideRef.current,
      );
      if (otherDialogs.length > 0) return;
      const active = document.activeElement;
      if (!isModalMode && !asideRef.current?.contains(active) && active !== document.body) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      toggleSearch(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown, true);
      if (previousFocusRef.current?.isConnected) previousFocusRef.current.focus();
    };
  }, [open, toggleSearch, isModalMode]);

  useEffect(() => {
    if (pageOnlySignal > 0) {
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [pageOnlySignal]);

  const clearRecentSearches = () => {
    setRecentSearches([]);
    try {
      localStorage.removeItem(SEARCH_HISTORY_KEY);
    } catch {
      /* noop */
    }
  };

  const rememberSearch = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const next = [trimmed, ...recentSearches.filter((item) => item !== trimmed)].slice(0, 8);
    setRecentSearches(next);
    try {
      localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
    } catch {
      /* noop */
    }
  };

  // Incrementally synchronize the persistent inverted index only for pages that changed.
  const indexRevision = useMemo(() => {
    if (!open) return 0;
    sharedSearchIndex.sync(pages, sections, notebooks, blocks, unlockedIds);
    indexRevRef.current += 1;
    return indexRevRef.current;
  }, [open, pages, sections, notebooks, blocks, unlockedIds]);

  const allHits = useMemo<Hit[]>(() => {
    void indexRevision;
    const trimmed = deferredQuery.trim();
    const q = trimmed.toLowerCase();
    const now = Date.now();
    const minUpdatedAt = updatedFilter === 'day'
      ? now - 86_400_000
      : updatedFilter === 'week'
        ? now - 7 * 86_400_000
        : updatedFilter === 'month'
          ? now - 30 * 86_400_000
          : undefined;

    const indexedHits = sharedSearchIndex.search(trimmed, {
      notebookId: notebookFilter || undefined,
      sectionId: sectionFilter || undefined,
      minUpdatedAt,
      limit: 1000,
    });

    const scopedHits = currentPageOnly && currentPageId
      ? indexedHits.filter((hit) => hit.pageId === currentPageId)
      : indexedHits;

    const result: Hit[] = scopedHits.map((hit) => ({
      key: `page:${hit.pageId}`,
      pageId: hit.pageId,
      blockId: hit.blockId,
      title: hit.title,
      crumb: hit.crumb,
      text: hit.matchedBlockText
        ? snippet(hit.matchedBlockText, trimmed)
        : hit.matchedTag
          ? `#${hit.matchedTag}`
          : '',
      notebookId: hit.notebookId,
      sectionId: hit.sectionId,
      updatedAt: hit.updatedAt,
      score: hit.score,
    }));

    if (q && includeTrash && !currentPageOnly) {
      const liveSectionById = new Map(sections.map((s) => [s.id, s]));
      for (const item of trash) {
        if (!('title' in item)) continue;
        if (!matchesUpdated(item.deletedAt, updatedFilter)) continue;
        const trashSectionById = new Map(item.sections.map((s) => [s.id, s]));
        const hasLocked = item.sections.some((s) => isSectionLocked(s, unlockedIds))
          || item.pages.some((p) => isPageLocked(p, trashSectionById.get(p.sectionId) ?? liveSectionById.get(p.sectionId), unlockedIds));
        const bodyText = hasLocked ? '' : item.blocks.map(cachedSearchBlockText).join(' ');
        const text = `${item.title} ${item.kind === 'page' ? '页面' : item.kind === 'section' ? '分节' : '笔记本'} ${bodyText}`;
        if (!text.toLowerCase().includes(q)) continue;
        result.push({
          key: `trash:${item.id}`,
          pageId: item.rootId,
          blockId: null,
          title: item.title || '未命名',
          crumb: '最近删除',
          text: hasLocked ? '受密码锁保护，恢复并解锁后可查看正文' : snippet(text, trimmed),
          notebookId: '',
          sectionId: '',
          updatedAt: item.deletedAt,
          trash: true,
          trashId: item.id,
          score: 30,
        });
      }
      result.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.updatedAt - a.updatedAt);
    }
    return result.slice(0, 1000);
  }, [indexRevision, deferredQuery, notebookFilter, sectionFilter, updatedFilter, includeTrash, currentPageOnly, currentPageId, trash, sections, unlockedIds]);

  const hits = useMemo(() => allHits.slice(0, visibleLimit), [allHits, visibleLimit]);

  const filteredSections = sections.filter((section) => !notebookFilter || section.notebookId === notebookFilter);

  useEffect(() => {
    setCursor(0);
    setVisibleLimit(RESULT_PAGE_SIZE);
  }, [query, notebookFilter, sectionFilter, updatedFilter, includeTrash, currentPageOnly]);

  useEffect(() => {
    setCursor((current) => Math.min(current, Math.max(hits.length - 1, 0)));
  }, [hits.length]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${cursor}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  if (!open) return null;

  const openPageFromPalette = (pageId: string, blockId: string | null = null) => {
    setSearchJumpBlockId(blockId);
    if (closeOnSelect) {
      requestMobileOpenPage(pageId, blockId);
      toggleSearch(false);
    } else if (blockId) {
      locateBlock(blockId);
    } else {
      selectPage(pageId);
    }
  };

  const choose = (hit: Hit | undefined) => {
    if (!hit) return;
    rememberSearch(query);
    setSelectedHitKey(hit.key);
    if (hit.trash) {
      if (closeOnSelect) toggleSearch(false);
      toggleTrash(true, hit.trashId ?? null);
      return;
    }
    openPageFromPalette(hit.pageId, hit.blockId);
  };

  const panel = (
    <aside
      ref={asideRef}
      className={`side-inspector search-sidebar search-panel${isModalMode ? ' is-modal' : ''}`}
      role={isModalMode ? 'dialog' : 'complementary'}
      aria-modal={isModalMode ? true : undefined}
      aria-label={currentPageOnly ? '页内搜索' : '搜索笔记'}
      onMouseDown={isModalMode ? (e) => e.stopPropagation() : undefined}
    >
      <div className="side-inspector-head">
        <span className="side-inspector-title">
          <FluentIcon icon={Search24Regular} size={15} /> {currentPageOnly ? '页内搜索' : '搜索笔记'}
        </span>
        <span className="search-count-badge">
          {currentPageOnly
            ? (query.trim() ? `${pageMatchCount} 处` : '当前页')
            : hits.length < allHits.length
              ? `${hits.length} / ${allHits.length} 条`
              : `${hits.length} 条`}
        </span>
        <button className="icon-btn xs" type="button" title="关闭搜索" aria-label="关闭搜索" onClick={() => toggleSearch(false)}>
          <FluentIcon icon={Dismiss24Regular} size={15} />
        </button>
      </div>

      <div className="search-top-controls">
        <div className="search-input-row">
          <FluentIcon icon={Search24Regular} size={15} />
          <input
            ref={inputRef}
            value={query}
            placeholder={currentPageOnly ? '在当前页面内搜索关键词…' : '搜索标题和正文内容…'}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => Math.min(c + 1, Math.max(0, hits.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => Math.max(c - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(hits[cursor]);
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="icon-btn xs"
              title="清空关键词"
              aria-label="清空关键词"
              onClick={() => { setQuery(''); inputRef.current?.focus(); }}
            >
              <FluentIcon icon={Dismiss24Regular} size={13} />
            </button>
          )}
        </div>

        <div className="search-scope-seg" role="tablist" aria-label="搜索范围">
          <button
            type="button"
            role="tab"
            aria-selected={!currentPageOnly}
            className={`search-scope-btn ${!currentPageOnly ? 'is-active' : ''}`}
            onClick={() => {
              setSearchScope('all');
              setFilterMenu(null);
              inputRef.current?.focus();
            }}
          >
            全部笔记
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={currentPageOnly}
            className={`search-scope-btn ${currentPageOnly ? 'is-active' : ''}`}
            onClick={() => {
              setSearchScope('page');
              setFilterMenu(null);
              inputRef.current?.focus();
            }}
          >
            仅当前页
          </button>
        </div>
      </div>

      {!currentPageOnly && (
        <div className="search-filters" aria-label="搜索筛选">
          <div className="search-filters-row">
            <div className="search-filter-item">
              <button
                ref={notebookBtnRef}
                type="button"
                className={`search-filter-btn ${notebookFilter ? 'is-filtered' : ''}`}
                aria-label="筛选笔记本"
                aria-haspopup="menu"
                aria-expanded={filterMenu === 'notebook'}
                onClick={() => setFilterMenu((cur) => (cur === 'notebook' ? null : 'notebook'))}
              >
                <span className="search-filter-value">
                  {notebookFilter ? (notebooks.find((n) => n.id === notebookFilter)?.name ?? '全部笔记本') : '全部笔记本'}
                </span>
                <FluentIcon icon={ChevronDown24Regular} size={12} />
              </button>
              {filterMenu === 'notebook' && (
                <Popover anchorRef={notebookBtnRef} onClose={() => setFilterMenu(null)} width={196} ariaLabel="筛选笔记本">
                  <div className="search-filter-menu" role="menu">
                    <button
                      type="button"
                      role="menuitemradio"
                      data-filter-value=""
                      aria-checked={!notebookFilter}
                      className={`search-filter-option ${!notebookFilter ? 'is-selected' : ''}`}
                      onClick={() => { setNotebookFilter(''); setSectionFilter(''); setFilterMenu(null); }}
                    >
                      <span className="search-filter-option-label">全部笔记本</span>
                      {!notebookFilter && <FluentIcon icon={Checkmark16Regular} size={14} className="search-filter-check" />}
                    </button>
                    {notebooks.map((notebook) => (
                      <button
                        key={notebook.id}
                        type="button"
                        role="menuitemradio"
                        data-filter-value={notebook.id}
                        aria-checked={notebookFilter === notebook.id}
                        className={`search-filter-option ${notebookFilter === notebook.id ? 'is-selected' : ''}`}
                        onClick={() => { setNotebookFilter(notebook.id); setSectionFilter(''); setFilterMenu(null); }}
                      >
                        <span className="search-filter-dot" style={{ background: notebook.color || 'var(--accent)' }} aria-hidden="true" />
                        <span className="search-filter-option-label">{notebook.name}</span>
                        {notebookFilter === notebook.id && <FluentIcon icon={Checkmark16Regular} size={14} className="search-filter-check" />}
                      </button>
                    ))}
                  </div>
                </Popover>
              )}
            </div>

            <div className="search-filter-item">
              <button
                ref={sectionBtnRef}
                type="button"
                className={`search-filter-btn ${sectionFilter ? 'is-filtered' : ''}`}
                aria-label="筛选分节"
                aria-haspopup="menu"
                aria-expanded={filterMenu === 'section'}
                onClick={() => setFilterMenu((cur) => (cur === 'section' ? null : 'section'))}
              >
                <span className="search-filter-value">
                  {sectionFilter ? (filteredSections.find((s) => s.id === sectionFilter)?.name ?? '全部分节') : '全部分节'}
                </span>
                <FluentIcon icon={ChevronDown24Regular} size={12} />
              </button>
              {filterMenu === 'section' && (
                <Popover anchorRef={sectionBtnRef} onClose={() => setFilterMenu(null)} width={196} ariaLabel="筛选分节">
                  <div className="search-filter-menu" role="menu">
                    <button
                      type="button"
                      role="menuitemradio"
                      data-filter-value=""
                      aria-checked={!sectionFilter}
                      className={`search-filter-option ${!sectionFilter ? 'is-selected' : ''}`}
                      onClick={() => { setSectionFilter(''); setFilterMenu(null); }}
                    >
                      <span className="search-filter-option-label">全部分节</span>
                      {!sectionFilter && <FluentIcon icon={Checkmark16Regular} size={14} className="search-filter-check" />}
                    </button>
                    {filteredSections.map((section) => (
                      <button
                        key={section.id}
                        type="button"
                        role="menuitemradio"
                        data-filter-value={section.id}
                        aria-checked={sectionFilter === section.id}
                        className={`search-filter-option ${sectionFilter === section.id ? 'is-selected' : ''}`}
                        onClick={() => { setSectionFilter(section.id); setFilterMenu(null); }}
                      >
                        <span className="search-filter-dot" style={{ background: section.color || 'var(--accent)' }} aria-hidden="true" />
                        <span className="search-filter-option-label">{section.name}</span>
                        {sectionFilter === section.id && <FluentIcon icon={Checkmark16Regular} size={14} className="search-filter-check" />}
                      </button>
                    ))}
                  </div>
                </Popover>
              )}
            </div>

            <div className="search-filter-item">
              <button
                ref={updatedBtnRef}
                type="button"
                className={`search-filter-btn ${updatedFilter !== 'any' ? 'is-filtered' : ''}`}
                aria-label="筛选更新时间"
                aria-haspopup="menu"
                aria-expanded={filterMenu === 'updated'}
                onClick={() => setFilterMenu((cur) => (cur === 'updated' ? null : 'updated'))}
              >
                <span className="search-filter-value">
                  {{ any: '不限时间', day: '最近一天', week: '最近一周', month: '最近一个月' }[updatedFilter]}
                </span>
                <FluentIcon icon={ChevronDown24Regular} size={12} />
              </button>
              {filterMenu === 'updated' && (
                <Popover anchorRef={updatedBtnRef} onClose={() => setFilterMenu(null)} width={164} ariaLabel="筛选更新时间">
                  <div className="search-filter-menu" role="menu">
                    {(
                      [
                        ['any', '不限时间'],
                        ['day', '最近一天'],
                        ['week', '最近一周'],
                        ['month', '最近一个月'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        role="menuitemradio"
                        data-filter-value={val}
                        aria-checked={updatedFilter === val}
                        className={`search-filter-option ${updatedFilter === val ? 'is-selected' : ''}`}
                        onClick={() => { setUpdatedFilter(val); setFilterMenu(null); }}
                      >
                        <span className="search-filter-option-label">{label}</span>
                        {updatedFilter === val && <FluentIcon icon={Checkmark16Regular} size={14} className="search-filter-check" />}
                      </button>
                    ))}
                  </div>
                </Popover>
              )}
            </div>
          </div>

          <label className="search-trash-toggle">
            <input type="checkbox" checked={includeTrash} onChange={(e) => setIncludeTrash(e.target.checked)} />
            <span>包含回收站</span>
          </label>
        </div>
      )}

      {(currentPageOnly || query.trim()) && (
        <div className="search-page-nav" role="group" aria-label="页内匹配导航">
          <span className="search-page-nav-label">
            {!query.trim()
              ? '输入关键词在当前页内定位'
              : pageMatchCount > 0
                ? `本页匹配：第 ${(searchMatchIndex % pageMatchCount) + 1} / ${pageMatchCount} 处`
                : '当前页无匹配'}
          </span>
          {query.trim() && (
            <div className="search-page-nav-btns">
              <button
                type="button"
                className="btn compact ghost"
                disabled={pageMatchCount === 0}
                title="跳转到当前页上一个匹配词"
                aria-label="上一个匹配"
                onClick={() => {
                  setSearchMatchIndex((searchMatchIndex - 1 + pageMatchCount) % pageMatchCount);
                  bumpSearchScrollTick();
                }}
              >
                <FluentIcon icon={ChevronUp24Regular} size={13} /> 上一处
              </button>
              <button
                type="button"
                className="btn compact ghost"
                disabled={pageMatchCount === 0}
                title="跳转到当前页下一个匹配词"
                aria-label="下一个匹配"
                onClick={() => {
                  setSearchMatchIndex((searchMatchIndex + 1) % pageMatchCount);
                  bumpSearchScrollTick();
                }}
              >
                下一处 <FluentIcon icon={ChevronDown24Regular} size={13} />
              </button>
            </div>
          )}
        </div>
      )}

      <div className="search-results" ref={listRef} role="listbox" aria-label="搜索结果">
        {!currentPageOnly && !query && (recentPageIds.length > 0 || favoritePageIds.length > 0) && (
          <div className="search-suggestions">
            {favoritePageIds.length > 0 && (
              <div className="search-chip-group">
                <div className="search-suggestion-head">
                  <span className="search-suggestion-label">收藏</span>
                </div>
                <div className="search-chip-list">
                  {favoritePageIds.slice(0, 5).map((pageId) => {
                    const page = pages.find((candidate) => candidate.id === pageId);
                    return page ? (
                      <button key={pageId} type="button" onClick={() => openPageFromPalette(pageId)}>
                        {page.title}
                      </button>
                    ) : null;
                  })}
                </div>
              </div>
            )}
            {recentPageIds.length > 0 && (
              <div className="search-chip-group">
                <div className="search-suggestion-head">
                  <span className="search-suggestion-label">最近打开</span>
                </div>
                <div className="search-chip-list">
                  {recentPageIds.slice(0, 6).map((pageId) => {
                    const page = pages.find((candidate) => candidate.id === pageId);
                    return page ? (
                      <button key={pageId} type="button" onClick={() => openPageFromPalette(pageId)}>
                        {page.title}
                      </button>
                    ) : null;
                  })}
                </div>
              </div>
            )}
          </div>
        )}
        {!currentPageOnly && !query && recentSearches.length > 0 && (
          <div className="search-recent">
            <div className="search-suggestion-head">
              <span className="search-suggestion-label">最近搜索</span>
              <button type="button" className="search-clear-history" onClick={clearRecentSearches}>清空</button>
            </div>
            <div className="search-chip-list">
              {recentSearches.map((item) => (
                <button key={item} type="button" onClick={() => setQuery(item)}>{item}</button>
              ))}
            </div>
          </div>
        )}
        {currentPageOnly && query.trim() ? (
          pageMatches.length === 0 ? (
            <div className="search-empty">当前页没有找到「{query.trim()}」</div>
          ) : (
            pageMatches.map((match) => {
              const isCurrent = pageMatchCount > 0 && (searchMatchIndex % pageMatchCount) === match.index;
              return (
                <button
                  key={`${match.blockId}:${match.index}`}
                  data-index={match.index}
                  role="option"
                  className={`search-result ${isCurrent ? 'is-active is-selected' : ''}`}
                  aria-selected={isCurrent}
                  onClick={() => {
                    rememberSearch(query);
                    setSearchJumpBlockId(null);
                    setSearchMatchIndex(match.index);
                    bumpSearchScrollTick();
                  }}
                >
                  <span className="search-result-icon">
                    <FluentIcon icon={match.kind === 'image' ? Image24Regular : DocumentText24Regular} size={15} />
                  </span>
                  <span className="search-result-body">
                    <span className="search-result-title">
                      第 {match.index + 1} 处{match.label ? ` · ${match.label}` : ''}
                    </span>
                    <span className="search-result-text">
                      <Highlighted text={match.snippet} query={query.trim()} />
                    </span>
                  </span>
                  {isCurrent && <FluentIcon icon={ArrowEnterLeft24Regular} size={14} className="search-enter" />}
                </button>
              );
            })
          )
        ) : (
          <>
            {hits.length === 0 && (
              <div className="search-empty">
                {query ? `没有找到「${query}」` : notebookFilter || sectionFilter || updatedFilter !== 'any' ? '当前筛选条件下没有页面' : '还没有任何页面'}
              </div>
            )}
            {hits.map((hit, i) => (
              <button
                key={hit.key}
                data-index={i}
                role="option"
                className={`search-result ${i === cursor ? 'is-active' : ''} ${selectedHitKey === hit.key ? 'is-selected' : ''}`}
                aria-selected={i === cursor}
                onMouseEnter={() => setCursor(i)}
                onClick={() => choose(hit)}
              >
                <span className="search-result-icon">
                  <FluentIcon icon={DocumentText24Regular} size={15} />
                </span>
                <span className="search-result-body">
                  <span className="search-result-title">
                    <Highlighted text={hit.title} query={query.trim()} />
                  </span>
                  <span className="search-result-crumb">{hit.crumb}</span>
                  {hit.text && (
                    <span className="search-result-text">
                      <Highlighted text={hit.text} query={query.trim()} />
                    </span>
                  )}
                </span>
                {i === cursor && <FluentIcon icon={ArrowEnterLeft24Regular} size={14} className="search-enter" />}
              </button>
            ))}
            {hits.length < allHits.length && (
              <button
                type="button"
                className="search-load-more"
                onClick={() => setVisibleLimit((limit) => limit + RESULT_PAGE_SIZE)}
              >
                还有 {allHits.length - hits.length} 条，加载更多
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );

  if (isModalMode) {
    return (
      <div className="search-modal-backdrop" onMouseDown={() => toggleSearch(false)}>
        {panel}
      </div>
    );
  }
  return panel;
}

export function matchesUpdated(updatedAt: number, range: UpdatedRange, now = Date.now()) {
  if (range === 'any') return true;
  const days = range === 'day' ? 1 : range === 'week' ? 7 : 30;
  return updatedAt >= now - days * 24 * 60 * 60 * 1000;
}
