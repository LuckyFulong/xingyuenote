import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown24Regular,
  ChevronLeft24Regular,
  ChevronUp24Regular,
  Delete24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Search24Regular,
  Star24Filled,
} from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { blockToText } from '../blocks';
import { sharedSearchIndex } from '../searchIndex';
import { isPageLocked, isSectionLocked } from '../security';
import { useStore } from '../store';
import type { Block } from '../types';
import { snippet } from '../utils';
import { useDialogFocusTrap } from './MobileDrawer';
import './MobileSearch.css';

const SEARCH_HISTORY_KEY = 'mynote.searchHistory';
const MAX_HITS = 200;

const searchTextCache = new WeakMap<Block, string>();
function cachedBlockText(block: Block): string {
  const hit = searchTextCache.get(block);
  if (hit !== undefined) return hit;
  const text = blockToText(block);
  searchTextCache.set(block, text);
  return text;
}

function readSearchHistory(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

function splitQueryTerms(raw: string): string[] {
  const cleaned = raw.trim().replace(/^#/, '').trim();
  if (!cleaned) return [];
  return Array.from(new Set(cleaned.split(/\s+/).filter(Boolean)));
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const terms = splitQueryTerms(query).sort((a, b) => b.length - a.length);
  if (terms.length === 0 || !text) return <>{text}</>;
  const lower = text.toLowerCase();
  const lowerTerms = terms.map((t) => t.toLowerCase());
  const parts: ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  while (cursor < text.length) {
    let bestIdx = -1;
    let bestLen = 0;
    for (const lt of lowerTerms) {
      const idx = lower.indexOf(lt, cursor);
      if (idx >= 0 && (bestIdx < 0 || idx < bestIdx || (idx === bestIdx && lt.length > bestLen))) {
        bestIdx = idx;
        bestLen = lt.length;
      }
    }
    if (bestIdx < 0) break;
    if (bestIdx > cursor) parts.push(text.slice(cursor, bestIdx));
    parts.push(<mark key={key++}>{text.slice(bestIdx, bestIdx + bestLen)}</mark>);
    cursor = bestIdx + bestLen;
  }
  if (cursor === 0) return <>{text}</>;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

interface SearchHit {
  key: string;
  pageId: string;
  blockId: string | null;
  title: string;
  crumb: string;
  text: string;
  updatedAt: number;
  matchCount?: number;
  trash?: boolean;
  trashId?: string;
  score: number;
}

function countTermsOccurrences(text: string, termsLower: string[]): number {
  if (!text || termsLower.length === 0) return 0;
  const hay = text.toLowerCase();
  let count = 0;
  for (const needle of termsLower) {
    let pos = 0;
    while (true) {
      const idx = hay.indexOf(needle, pos);
      if (idx < 0) break;
      count += 1;
      pos = idx + needle.length;
    }
  }
  return count;
}

function pickSnippetAnchor(text: string, trimmed: string, terms: string[]): string {
  const lower = text.toLowerCase();
  if (lower.includes(trimmed.toLowerCase())) return trimmed;
  for (const t of terms) {
    if (lower.includes(t.toLowerCase())) return t;
  }
  return trimmed;
}

export function MobileGlobalSearch({
  open,
  query,
  onChangeQuery,
  onClose,
  onOpenNote,
}: {
  open: boolean;
  query: string;
  onChangeQuery: (next: string) => void;
  onClose: () => void;
  onOpenNote: (pageId: string, blockId: string | null, query: string) => void;
}) {
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const notebooks = useStore((s) => s.notebooks);
  const blocks = useStore((s) => s.blocks);
  const trash = useStore((s) => s.trash);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const recentPageIds = useStore((s) => s.recentPageIds);
  const favoritePageIds = useStore((s) => s.favoritePageIds);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const ensureAllBlocksLoaded = useStore((s) => s.ensureAllBlocksLoaded);

  const [includeTrash, setIncludeTrash] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(readSearchHistory);
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  useDialogFocusTrap(open, overlayRef, onClose);

  useEffect(() => {
    if (!open) return;
    void ensureAllBlocksLoaded();
    const timer = window.setTimeout(() => {
      if (!query) inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open, ensureAllBlocksLoaded, query]);

  useEffect(() => {
    if (!open) return;
    const onBack = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    document.addEventListener('backbutton', onBack);
    return () => document.removeEventListener('backbutton', onBack);
  }, [open, onClose]);

  const indexSyncToken = useMemo(() => {
    if (!open) return null;
    return sharedSearchIndex.sync(pages, sections, notebooks, blocks, unlockedIds);
  }, [open, pages, sections, notebooks, blocks, unlockedIds]);

  const hits = useMemo<SearchHit[]>(() => {
    if (!open || !indexSyncToken) return [];
    const trimmed = query.trim();
    if (!trimmed) return [];
    const terms = splitQueryTerms(trimmed);
    const termsLower = terms.map((t) => t.toLowerCase());

    const indexedHits = sharedSearchIndex.search(trimmed, { limit: MAX_HITS });
    const result: SearchHit[] = indexedHits.map((hit) => {
      const matchedText = hit.matchedBlockText
        ? snippet(hit.matchedBlockText, pickSnippetAnchor(hit.matchedBlockText, trimmed, terms))
        : hit.matchedTag
          ? `#${hit.matchedTag}`
          : '';
      const occurrences = countTermsOccurrences(
        `${hit.title} ${hit.matchedBlockText ?? ''} ${hit.matchedTag ?? ''}`,
        termsLower,
      );
      return {
        key: `page:${hit.pageId}`,
        pageId: hit.pageId,
        blockId: hit.blockId,
        title: hit.title || '未命名页面',
        crumb: hit.crumb,
        text: matchedText,
        updatedAt: hit.updatedAt,
        matchCount: occurrences > 0 ? occurrences : undefined,
        score: hit.score,
      };
    });

    if (includeTrash && termsLower.length > 0) {
      const liveSectionById = new Map(sections.map((s) => [s.id, s]));
      for (const item of trash) {
        if (!('title' in item)) continue;
        const trashSectionById = new Map(item.sections.map((s) => [s.id, s]));
        const hasLocked =
          item.sections.some((s) => isSectionLocked(s, unlockedIds)) ||
          item.pages.some((p) =>
            isPageLocked(p, trashSectionById.get(p.sectionId) ?? liveSectionById.get(p.sectionId), unlockedIds),
          );
        const bodyText = hasLocked ? '' : item.blocks.map(cachedBlockText).join(' ');
        const text = `${item.title} ${item.kind === 'page' ? '页面' : item.kind === 'section' ? '分节' : '笔记本'} ${bodyText}`;
        const lowerText = text.toLowerCase();
        if (!termsLower.every((t) => lowerText.includes(t))) continue;
        const occurrences = countTermsOccurrences(text, termsLower);
        result.push({
          key: `trash:${item.id}`,
          pageId: item.rootId,
          blockId: null,
          title: item.title || '未命名',
          crumb: '回收站',
          text: hasLocked ? '受密码锁保护，恢复并解锁后可查看正文' : snippet(text, pickSnippetAnchor(text, trimmed, terms)),
          updatedAt: item.deletedAt,
          matchCount: hasLocked ? undefined : occurrences,
          trash: true,
          trashId: item.id,
          score: 30,
        });
      }
    }
    result.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    return result.slice(0, MAX_HITS);
  }, [open, indexSyncToken, query, includeTrash, trash, sections, unlockedIds]);

  if (!open) return null;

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

  const trimmed = query.trim();

  return (
    <div ref={overlayRef} tabIndex={-1} className="mobile-search-overlay" role="dialog" aria-modal="true" aria-label="全局搜索">
      <div className="mobile-search-top">
        <button type="button" className="mobile-circle-btn" aria-label="关闭搜索" onClick={onClose}>
          <FluentIcon icon={ChevronLeft24Regular} size={21} />
        </button>
        <label className="mobile-search-input-pill">
          <FluentIcon icon={Search24Regular} size={17} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => onChangeQuery(e.target.value)}
            placeholder="搜索全部笔记标题与内容…"
            aria-label="全局搜索输入框"
          />
          {query && (
            <button
              type="button"
              className="mobile-search-clear-btn"
              aria-label="清空关键词"
              onClick={() => {
                onChangeQuery('');
                inputRef.current?.focus();
              }}
            >
              <FluentIcon icon={Dismiss24Regular} size={15} />
            </button>
          )}
        </label>
      </div>

      <div className="mobile-search-options">
        <button
          type="button"
          className={`mobile-search-chip ${includeTrash ? 'is-active' : ''}`}
          aria-pressed={includeTrash}
          onClick={() => setIncludeTrash((v) => !v)}
        >
          <FluentIcon icon={Delete24Regular} size={14} />
          <span>含回收站</span>
        </button>
        {trimmed && <span className="mobile-search-count">找到 {hits.length} 条结果</span>}
      </div>

      <div className="mobile-search-results">
        {!trimmed ? (
          <div className="mobile-search-suggestions">
            {recentSearches.length > 0 && (
              <section className="mobile-search-group">
                <div className="mobile-search-group-head">
                  <span>最近搜索</span>
                  <button
                    type="button"
                    onClick={() => {
                      setRecentSearches([]);
                      try {
                        localStorage.removeItem(SEARCH_HISTORY_KEY);
                      } catch {
                        /* noop */
                      }
                    }}
                  >
                    清空
                  </button>
                </div>
                <div className="mobile-search-tags">
                  {recentSearches.map((item) => (
                    <button key={item} type="button" className="mobile-search-tag" onClick={() => onChangeQuery(item)}>
                      {item}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {favoritePageIds.length > 0 && (
              <section className="mobile-search-group">
                <div className="mobile-search-group-head">
                  <span>收藏笔记</span>
                </div>
                <div className="mobile-search-quick-list">
                  {favoritePageIds.slice(0, 5).map((id) => {
                    const pg = pages.find((p) => p.id === id);
                    if (!pg) return null;
                    return (
                      <button
                        key={id}
                        type="button"
                        className="mobile-search-quick-card"
                        onClick={() => onOpenNote(pg.id, null, '')}
                      >
                        <FluentIcon icon={Star24Filled} size={15} className="is-star" />
                        <span>{pg.title || '未命名页面'}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {recentPageIds.length > 0 && (
              <section className="mobile-search-group">
                <div className="mobile-search-group-head">
                  <span>最近打开</span>
                </div>
                <div className="mobile-search-quick-list">
                  {recentPageIds.slice(0, 6).map((id) => {
                    const pg = pages.find((p) => p.id === id);
                    if (!pg) return null;
                    return (
                      <button
                        key={id}
                        type="button"
                        className="mobile-search-quick-card"
                        onClick={() => onOpenNote(pg.id, null, '')}
                      >
                        <FluentIcon icon={DocumentText24Regular} size={15} />
                        <span>{pg.title || '未命名页面'}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        ) : hits.length === 0 ? (
          <div className="mobile-search-empty">没有找到与「{trimmed}」匹配的笔记</div>
        ) : (
          <div className="mobile-search-hit-list" role="listbox" aria-label="搜索结果">
            {hits.map((hit) => (
              <button
                key={hit.key}
                type="button"
                role="option"
                aria-selected={false}
                className="mobile-search-hit-card"
                onClick={() => {
                  rememberSearch(trimmed);
                  if (hit.trash) {
                    onClose();
                    toggleTrash(true, hit.trashId ?? null);
                    return;
                  }
                  onOpenNote(hit.pageId, hit.blockId, trimmed);
                }}
              >
                <div className="mobile-search-hit-top">
                  <span className="mobile-search-hit-title">
                    <HighlightedText text={hit.title} query={trimmed} />
                  </span>
                  <div className="mobile-search-hit-meta">
                    {hit.crumb && <span className="mobile-search-hit-crumb">{hit.crumb}</span>}
                    {typeof hit.matchCount === 'number' && hit.matchCount > 0 && (
                      <span className="mobile-search-hit-badge">共 {hit.matchCount} 处</span>
                    )}
                  </div>
                </div>
                {hit.text && (
                  <div className="mobile-search-hit-snippet">
                    <HighlightedText text={hit.text} query={trimmed} />
                  </div>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function MobileInNoteSearchBar({
  open,
  query,
  matchCount,
  matchIndex,
  autoFocus,
  onChangeQuery,
  onPrev,
  onNext,
  onClose,
}: {
  open: boolean;
  query: string;
  matchCount: number;
  matchIndex: number;
  autoFocus?: boolean;
  onChangeQuery: (next: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || !autoFocus) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(timer);
  }, [open, autoFocus]);

  if (!open) return null;

  const displayCurrent = matchCount > 0 ? (matchIndex % matchCount) + 1 : 0;

  return (
    <div className="mobile-innote-search-bar" role="search" aria-label="在本笔记中搜索">
      <div className="mobile-innote-search-input-wrap">
        <FluentIcon icon={Search24Regular} size={16} />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => onChangeQuery(e.target.value)}
          placeholder="在本笔记中查找…"
          aria-label="页内搜索关键词"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
      </div>
      <span className="mobile-innote-search-counter" aria-live="polite">
        {query.trim() ? `${displayCurrent}/${matchCount}` : '0/0'}
      </span>
      <button
        type="button"
        className="mobile-innote-nav-btn"
        aria-label="查找上一个"
        disabled={matchCount === 0}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onPrev}
      >
        <FluentIcon icon={ChevronUp24Regular} size={18} />
      </button>
      <button
        type="button"
        className="mobile-innote-nav-btn"
        aria-label="查找下一个"
        disabled={matchCount === 0}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onNext}
      >
        <FluentIcon icon={ChevronDown24Regular} size={18} />
      </button>
      <button
        type="button"
        className="mobile-innote-nav-btn"
        aria-label="关闭页内搜索"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClose}
      >
        <FluentIcon icon={Dismiss24Regular} size={17} />
      </button>
    </div>
  );
}
