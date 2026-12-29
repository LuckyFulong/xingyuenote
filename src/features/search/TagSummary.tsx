import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckboxChecked24Filled,
  CheckboxUnchecked24Regular,
  Diamond24Regular,
  Dismiss24Regular,
  ErrorCircle24Regular,
  NumberSymbol24Regular,
  Search24Regular,
  Star24Filled,
  TagMultiple24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { collectTagSummary, type TagSummaryKind } from '../../tagSummary';
import './TodoSummary.css';

type FilterTab = 'all' | 'important' | 'issue' | 'definition' | 'todo-open' | 'hashtag';
type ScopeTab = 'all' | 'notebook' | 'page';

const KIND_FILTERS: { id: FilterTab; label: string }[] = [
  { id: 'all', label: '全部标记' },
  { id: 'important', label: '★ 重要' },
  { id: 'issue', label: '! 问题' },
  { id: 'definition', label: '◆ 定义' },
  { id: 'todo-open', label: '未完成待办' },
  { id: 'hashtag', label: '#自定义标签' },
];

function KindIcon({ kind }: { kind: TagSummaryKind }) {
  if (kind === 'important') return <FluentIcon icon={Star24Filled} size={15} />;
  if (kind === 'issue') return <FluentIcon icon={ErrorCircle24Regular} size={15} />;
  if (kind === 'definition') return <FluentIcon icon={Diamond24Regular} size={15} />;
  if (kind === 'todo-done') return <FluentIcon icon={CheckboxChecked24Filled} size={15} />;
  if (kind === 'todo-open') return <FluentIcon icon={CheckboxUnchecked24Regular} size={15} />;
  return <FluentIcon icon={NumberSymbol24Regular} size={15} />;
}

export function TagSummary() {
  const open = useStore((s) => s.tagSummaryOpen);
  if (!open) return null;
  return <TagSummaryInner />;
}

function TagSummaryInner() {
  const open = true;
  const toggleTagSummary = useStore((s) => s.toggleTagSummary);
  const blocks = useStore((s) => s.blocks);
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const notebooks = useStore((s) => s.notebooks);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const currentPageId = useStore((s) => s.currentPageId);
  const locateBlock = useStore((s) => s.locateBlock);

  const [kindFilter, setKindFilter] = useState<FilterTab>('all');
  const [scope, setScope] = useState<ScopeTab>('all');
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const entries = useMemo(
    () => (open ? collectTagSummary(blocks, pages, sections, notebooks, unlockedIds) : []),
    [open, blocks, pages, sections, notebooks, unlockedIds],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((item) => {
      if (scope === 'notebook' && item.notebookId !== currentNotebookId) return false;
      if (scope === 'page' && item.pageId !== currentPageId) return false;
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (q && !item.text.toLowerCase().includes(q) && !item.label.toLowerCase().includes(q) && !item.pageTitle.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, scope, kindFilter, query, currentNotebookId, currentPageId]);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery('');
    setSelectedKey(null);
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const active = document.activeElement;
      if (!asideRef.current?.contains(active) && active !== document.body) return;
      event.preventDefault();
      event.stopPropagation();
      toggleTagSummary(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('keydown', onKeyDown, true);
      if (previousFocusRef.current?.isConnected) previousFocusRef.current.focus();
    };
  }, [open, toggleTagSummary]);

  if (!open) return null;

  return (
    <aside
      ref={asideRef}
      className="side-inspector tag-sidebar tag-summary"
      role="complementary"
      aria-labelledby="tag-summary-title"
    >
      <div className="side-inspector-head">
        <span className="side-inspector-title" id="tag-summary-title"><FluentIcon icon={TagMultiple24Regular} size={15} /> 查找标记</span>
        <span className="search-count">{filtered.length} 条</span>
        <button className="icon-btn xs" type="button" title="关闭" aria-label="关闭查找标记" onClick={() => toggleTagSummary(false)}>
          <FluentIcon icon={Dismiss24Regular} size={15} />
        </button>
      </div>

      <div className="tag-summary-scope-bar" role="group" aria-label="查找范围">
        {([
          ['all', '全部笔记'],
          ['notebook', '当前笔记本'],
          ['page', '当前页面'],
        ] as const).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={scope === id} onClick={() => setScope(id)}>
            {label}
          </button>
        ))}
      </div>

      <div className="search-input-row tag-summary-search">
        <FluentIcon icon={Search24Regular} size={15} />
        <input
          ref={inputRef}
          value={query}
          placeholder="过滤标记、#标签 或所属页面…"
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="icon-btn xs"
            title="清空过滤"
            aria-label="清空过滤"
            onClick={() => { setQuery(''); inputRef.current?.focus(); }}
          >
            <FluentIcon icon={Dismiss24Regular} size={13} />
          </button>
        )}
      </div>

      <div className="todo-summary-filters tag-summary-filters" role="group" aria-label="标记类型">
        {KIND_FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={kindFilter === item.id}
            onClick={() => setKindFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="search-results">
        {filtered.length === 0 && (
          <div className="search-empty">没有找到匹配的标记。可在正文插入语义标签、待办，或输入 #标签 进行归档。</div>
        )}
        {filtered.map((item) => (
          <button
            key={item.key}
            className={`search-result todo-summary-result ${selectedKey === item.key ? 'is-selected' : ''}`}
            onClick={() => {
              setSelectedKey(item.key);
              locateBlock(item.blockId);
            }}
          >
            <span className={`search-result-icon tag-kind-icon is-${item.kind}`}>
              <KindIcon kind={item.kind} />
            </span>
            <span className="search-result-body">
              <span className="search-result-title">
                <span className={`tag-summary-pill is-${item.kind}`}>{item.label}</span>
                <span>{item.text}</span>
              </span>
              <span className="search-result-crumb">{[item.crumb, item.pageTitle].filter(Boolean).join(' / ')}</span>
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}
