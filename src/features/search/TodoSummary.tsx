import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckboxChecked24Filled, CheckboxUnchecked24Regular, ChevronLeft24Regular, Dismiss24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { collectTodos } from '../../todos';
import { isPageLocked } from '../../security';
import './TodoSummary.css';

interface TodoSummaryProps {
  onClose: () => void;
  mobile?: boolean;
  onSelectTodo?: (pageId: string, blockId: string) => void;
}

export function TodoSummary({ onClose, mobile = false, onSelectTodo }: TodoSummaryProps) {
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const blocks = useStore((s) => s.blocks);
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const notebooks = useStore((s) => s.notebooks);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const locateBlock = useStore((s) => s.locateBlock);

  const todos = useMemo(() => {
    const pageById = new Map(pages.map((p) => [p.id, p]));
    const sectionById = new Map(sections.map((s) => [s.id, s]));
    return collectTodos(blocks, pages, sections, notebooks).filter((item) => {
      const p = pageById.get(item.pageId);
      const s = p ? sectionById.get(p.sectionId) : undefined;
      return !isPageLocked(p, s, unlockedIds);
    });
  }, [blocks, pages, sections, notebooks, unlockedIds]);
  const shown = filter === 'open' ? todos.filter((todo) => !todo.checked) : todos;

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const active = document.activeElement;
      if (!asideRef.current?.contains(active) && active !== document.body) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (previousFocusRef.current?.isConnected) previousFocusRef.current.focus();
    };
  }, [onClose]);

  const handleSelectTodo = (pageId: string, blockId: string) => {
    if (onSelectTodo) {
      onSelectTodo(pageId, blockId);
      return;
    }
    locateBlock(blockId);
  };

  if (mobile) {
    return (
      <section
        ref={asideRef}
        className="mobile-todo-screen"
        role="dialog"
        aria-modal="true"
        aria-labelledby="todo-summary-title"
      >
        <header className="mobile-todo-header">
          <button
            ref={closeButtonRef}
            type="button"
            className="mobile-circle-btn"
            aria-label="返回"
            onClick={onClose}
          >
            <FluentIcon icon={ChevronLeft24Regular} size={22} />
          </button>
          <h1 id="todo-summary-title" className="mobile-todo-title">待办汇总</h1>
          <span className="mobile-todo-badge">{shown.length} 条</span>
        </header>

        <div className="mobile-todo-filters" role="group" aria-label="待办筛选">
          <button
            type="button"
            className={`mobile-todo-filter-pill${filter === 'open' ? ' is-active' : ''}`}
            aria-pressed={filter === 'open'}
            onClick={() => setFilter('open')}
          >
            未完成 ({todos.filter((t) => !t.checked).length})
          </button>
          <button
            type="button"
            className={`mobile-todo-filter-pill${filter === 'all' ? ' is-active' : ''}`}
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            全部 ({todos.length})
          </button>
        </div>

        <div className="mobile-todo-list">
          {shown.length === 0 ? (
            <div className="mobile-todo-empty">
              {filter === 'open' ? '暂无未完成的待办事项' : '暂无待办事项'}
            </div>
          ) : (
            shown.map((todo) => (
              <button
                key={todo.key}
                type="button"
                className={`mobile-todo-card${todo.checked ? ' is-done' : ''}`}
                onClick={() => handleSelectTodo(todo.pageId, todo.blockId)}
              >
                <span className="mobile-todo-icon">
                  {todo.checked
                    ? <FluentIcon icon={CheckboxChecked24Filled} size={20} />
                    : <FluentIcon icon={CheckboxUnchecked24Regular} size={20} />}
                </span>
                <span className="mobile-todo-copy">
                  <span className="mobile-todo-text">{todo.text}</span>
                  <span className="mobile-todo-crumb">{[todo.crumb, todo.title].filter(Boolean).join(' / ')}</span>
                </span>
              </button>
            ))
          )}
        </div>
      </section>
    );
  }

  return (
    <aside
      ref={asideRef}
      className="side-inspector todo-sidebar todo-summary"
      role="complementary"
      aria-labelledby="todo-summary-title"
    >
      <div className="side-inspector-head">
        <span className="side-inspector-title" id="todo-summary-title">
          <FluentIcon icon={CheckboxChecked24Filled} size={15} /> 待办汇总
        </span>
        <span className="search-count">{shown.length} 条</span>
        <button
          ref={closeButtonRef}
          className="icon-btn xs"
          type="button"
          title="关闭"
          aria-label="关闭"
          onClick={onClose}
        >
          <FluentIcon icon={Dismiss24Regular} size={15} />
        </button>
      </div>
      <div className="todo-summary-filters" role="group" aria-label="待办筛选">
        <button type="button" aria-pressed={filter === 'open'} onClick={() => setFilter('open')}>未完成</button>
        <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部</button>
        <span>{shown.length} 条</span>
      </div>
      <div className="search-results">
        {shown.length === 0 && <div className="search-empty">{filter === 'open' ? '没有未完成的待办' : '没有待办'}</div>}
        {shown.map((todo) => (
          <button
            key={todo.key}
            type="button"
            className="search-result todo-summary-result"
            onClick={() => handleSelectTodo(todo.pageId, todo.blockId)}
          >
            <span className="search-result-icon">
              {todo.checked ? <FluentIcon icon={CheckboxChecked24Filled} size={16} /> : <FluentIcon icon={CheckboxUnchecked24Regular} size={16} />}
            </span>
            <span className="search-result-body">
              <span className="search-result-title">{todo.text}</span>
              <span className="search-result-crumb">{[todo.crumb, todo.title].filter(Boolean).join(' / ')}</span>
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}
