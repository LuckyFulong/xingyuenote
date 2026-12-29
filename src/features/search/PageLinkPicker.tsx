import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowEnterLeft24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Link24Regular,
  Search24Regular,
  Star24Filled,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { captureLinkTarget, consumePendingLinkTarget, insertLinkAtTarget, type LinkInsertionTarget } from '../../linkInsertion';
import { makeInternalLink } from '../../links';
import { Popover } from '../../shared/ui/Popover';
import { extractBacklinkEntries } from './backlinksHelper';

/**
 * Page picker used to build internal links: either from the toolbar or by
 * typing `[[` inside a text block.
 */
export function PageLinkPicker() {
  const open = useStore((s) => s.linkPicker);
  if (!open) return null;
  return <PageLinkPickerInner />;
}

function PageLinkPickerInner() {
  const open = true;
  const linkCaretPos = useStore((s) => s.linkCaretPos);
  const openLinkPicker = useStore((s) => s.openLinkPicker);
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const blocks = useStore((s) => s.blocks);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const recentPageIds = useStore((s) => s.recentPageIds);
  const currentPageId = useStore((s) => s.currentPageId);
  const notify = useStore((s) => s.notify);

  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const linkTarget = useRef<LinkInsertionTarget | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const insertedRef = useRef(false);

  useLayoutEffect(() => {
    if (!open) {
      linkTarget.current = null;
      return;
    }
    const pending = consumePendingLinkTarget();
    linkTarget.current = pending ?? captureLinkTarget();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    insertedRef.current = false;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setCursor(0);
    const timer = setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      clearTimeout(timer);
      if (!insertedRef.current) {
        previousFocus.current?.focus({ preventScroll: true });
      }
    };
  }, [open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const score = (pageId: string) => {
      if (pageId === currentPageId) return 999;
      const fav = favoritePageIds.indexOf(pageId);
      if (fav >= 0) return fav;
      const rec = recentPageIds.indexOf(pageId);
      if (rec >= 0) return 100 + rec;
      return 500;
    };
    return pages
      .map((page) => {
        const section = sections.find((s) => s.id === page.sectionId);
        return {
          page,
          sectionName: section?.name ?? '',
          crumb: section?.name ?? '',
          isFavorite: favoritePageIds.includes(page.id),
        };
      })
      .filter((item) =>
        q
          ? item.page.title.toLowerCase().includes(q) ||
            item.sectionName.toLowerCase().includes(q)
          : true,
      )
      .sort((a, b) => (q ? a.page.order - b.page.order : score(a.page.id) - score(b.page.id) || a.page.order - b.page.order));
  }, [pages, sections, query, favoritePageIds, recentPageIds, currentPageId]);

  useEffect(() => setCursor(0), [query]);

  const caretStyle = useMemo(() => {
    if (!linkCaretPos) return undefined;
    const width = 360;
    const estHeight = 320;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const left = Math.max(12, Math.min(linkCaretPos.x, vw - width - 12));
    const top = linkCaretPos.y + estHeight + 12 <= vh
      ? Math.max(12, linkCaretPos.y + 6)
      : Math.max(12, linkCaretPos.y - estHeight - 26);
    return { position: 'fixed' as const, left, top, width, margin: 0 };
  }, [linkCaretPos]);

  if (!open) return null;

  const choose = (index: number) => {
    const item = items[index];
    if (!item) return;

    if (linkTarget.current && insertLinkAtTarget(linkTarget.current, makeInternalLink(item.page.id, item.page.title))) {
      insertedRef.current = true;
    } else {
      notify(linkTarget.current ? '请先选择一个页面' : '请先在内容框中放置光标');
    }
    openLinkPicker(false);
  };

  const previewOf = (pageId: string) => {
    const pageBlocks = blocks.filter((b) => b.pageId === pageId);
    return `${pageBlocks.length} 个内容块`;
  };

  const isMobile = typeof document !== 'undefined' && Boolean(document.querySelector('.mobile-app-shell'));

  if (isMobile) {
    return (
      <div className="mobile-link-picker-backdrop" onMouseDown={() => openLinkPicker(false)}>
        <div
          className="mobile-link-picker-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="插入页面链接"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="mobile-sheet-grab" aria-hidden="true" />
          <div className="mobile-link-picker-head">
            <h2 className="mobile-link-picker-title">插入页面链接</h2>
            <button
              type="button"
              className="mobile-link-picker-close"
              aria-label="关闭"
              onClick={() => openLinkPicker(false)}
            >
              <FluentIcon icon={Dismiss24Regular} size={18} />
            </button>
          </div>

          <div className="mobile-link-picker-search">
            <FluentIcon icon={Search24Regular} size={18} className="mobile-link-picker-search-icon" />
            <input
              ref={inputRef}
              type="search"
              className="mobile-link-picker-input"
              value={query}
              placeholder="搜索笔记标题或分区…"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  choose(cursor);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  openLinkPicker(false);
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="mobile-link-picker-clear"
                aria-label="清空搜索"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <FluentIcon icon={Dismiss24Regular} size={15} />
              </button>
            )}
          </div>

          <div className="mobile-link-picker-count">共 {items.length} 篇笔记</div>

          <div className="mobile-link-picker-list">
            {items.length === 0 ? (
              <div className="mobile-link-picker-empty">没有找到匹配的笔记</div>
            ) : (
              items.map((item, index) => (
                <button
                  key={item.page.id}
                  type="button"
                  className="mobile-link-picker-item"
                  onClick={() => choose(index)}
                >
                  <span className="mobile-link-picker-item-icon">
                    {item.isFavorite
                      ? <FluentIcon icon={Star24Filled} size={18} className="is-favorite-star" />
                      : <FluentIcon icon={DocumentText24Regular} size={18} />}
                  </span>
                  <span className="mobile-link-picker-item-body">
                    <span className="mobile-link-picker-item-title">{item.page.title || '未命名页面'}</span>
                    <span className="mobile-link-picker-item-meta">
                      {item.sectionName || '未分类'} · {previewOf(item.page.id)}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`overlay ${linkCaretPos ? 'is-caret-picker' : ''}`} onMouseDown={() => openLinkPicker(false)}>
      <div
        className={`search-panel ${linkCaretPos ? 'is-caret-picker' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="链接到页面"
        style={caretStyle}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="search-input-row">
          <FluentIcon icon={Search24Regular} size={17} />
          <input
            ref={inputRef}
            value={query}
            placeholder={linkCaretPos ? '输入页面名或选择引用…' : '链接到哪个页面？'}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setCursor((c) => Math.min(c + 1, items.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setCursor((c) => Math.max(c - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(cursor);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                openLinkPicker(false);
              }
            }}
          />
          <span className="search-count">{items.length} 个页面</span>
        </div>

        <div className="search-results">
          {items.length === 0 && <div className="search-empty">没有匹配的页面</div>}
          {items.map((item, index) => (
            <button
              key={item.page.id}
              className={`search-result ${index === cursor ? 'is-active' : ''}`}
              onMouseEnter={() => setCursor(index)}
              onClick={() => choose(index)}
            >
              <span className="search-result-icon">
                {item.isFavorite ? <FluentIcon icon={Star24Filled} size={14} className="is-favorite-star" /> : <FluentIcon icon={DocumentText24Regular} size={14} />}
              </span>
              <span className="search-result-body">
                <span className="search-result-title">{item.page.title}</span>
                <span className="search-result-crumb">
                  {item.sectionName} · {previewOf(item.page.id)}
                </span>
              </span>
              {index === cursor && <FluentIcon icon={ArrowEnterLeft24Regular} size={14} className="search-enter" />}
            </button>
          ))}
        </div>

        <div className="search-footer">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>Enter</kbd> 插入链接
          </span>
          <span>
            <kbd>Esc</kbd> 取消
          </span>
        </div>
      </div>
    </div>
  );
}

export function PageBacklinks() {
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const blocks = useStore((s) => s.blocks);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const currentPageId = useStore((s) => s.currentPageId);
  const selectPage = useStore((s) => s.selectPage);
  const locateBlock = useStore((s) => s.locateBlock);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const firstLink = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => firstLink.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const deferredBlocks = useDeferredValue(blocks);
  const backlinks = useMemo(
    () => extractBacklinkEntries(currentPageId, pages, sections, deferredBlocks, unlockedIds),
    [currentPageId, pages, sections, deferredBlocks, unlockedIds],
  );

  if (backlinks.length === 0) return null;

  return (
    <div className="page-backlinks" onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      <button ref={anchor} type="button" className="backlinks-trigger" aria-expanded={open}
        title={`被 ${backlinks.length} 个页面引用`} aria-label={`被 ${backlinks.length} 个页面引用`}
        onClick={() => setOpen(!open)}>
        <FluentIcon icon={Link24Regular} size={14} /> {backlinks.length}
      </button>
      {open && <Popover anchorRef={anchor} onClose={() => setOpen(false)} width={312}>
        <div className="backlinks-list backlinks-list-rich" role="group" aria-label="引用此页的页面">
          {backlinks.map((entry, index) => (
            <button
              ref={index === 0 ? firstLink : undefined}
              key={entry.page.id}
              type="button"
              className="popover-item backlink-item"
              onClick={() => {
                setOpen(false);
                selectPage(entry.page.id);
                if (!entry.locked) {
                  window.setTimeout(() => locateBlock(entry.blockId), 60);
                }
              }}
            >
              <span className="backlink-item-title">{entry.page.title}</span>
              {entry.excerpt && (
                <span className={`backlink-item-excerpt ${entry.locked ? 'is-locked' : ''}`}>
                  {entry.excerpt}
                </span>
              )}
            </button>
          ))}
        </div>
      </Popover>}
    </div>
  );
}
