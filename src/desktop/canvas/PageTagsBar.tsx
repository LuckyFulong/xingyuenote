import { useMemo, useRef, useState } from 'react';
import { Dismiss24Regular, Tag24Regular } from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';

export function PageTagsBar({ pageId, tags, readOnly }: { pageId: string; tags?: string[]; readOnly?: boolean }) {
  const pages = useStore((s) => s.pages);
  const updatePageTags = useStore((s) => s.updatePageTags);
  const toggleSearch = useStore((s) => s.toggleSearch);
  const setSearchQuery = useStore((s) => s.setSearchQuery);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const list = tags ?? [];

  const suggestions = useMemo(() => {
    if (!adding) return [];
    const existing = new Set(list);
    const freq = new Map<string, number>();
    for (const p of pages) {
      for (const t of p.tags ?? []) {
        if (!existing.has(t)) freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    const q = draft.trim().replace(/^#+/, '').toLowerCase();
    return Array.from(freq.entries())
      .filter(([t]) => !q || t.toLowerCase().includes(q))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .slice(0, 6)
      .map(([t]) => t);
  }, [adding, draft, list, pages]);

  const commitDraft = (rawValue = draft) => {
    const clean = rawValue
      .split(/[,，\s]+/)
      .map((t) => t.trim().replace(/^#+/, ''))
      .filter(Boolean);
    if (clean.length > 0) {
      updatePageTags([pageId], clean, 'add');
    }
    setDraft('');
    setAdding(false);
  };

  if (readOnly && list.length === 0) return null;

  return (
    <div className="page-tags-inline" aria-label="页面标签">
      <span className="page-tags-sep" aria-hidden="true">·</span>
      {list.map((tag) => (
        <span key={tag} className="page-tag-chip">
          <button
            type="button"
            className="page-tag-chip-label"
            title={`按标签 #${tag} 搜索`}
            onClick={() => {
              setSearchQuery(tag);
              toggleSearch(true, 'all');
            }}
          >
            <span className="page-tag-hash">#</span>{tag}
          </button>
          {!readOnly && (
            <button
              type="button"
              className="page-tag-chip-remove"
              title={`移除 #${tag}`}
              aria-label={`移除标签 #${tag}`}
              onClick={() => updatePageTags([pageId], [tag], 'remove')}
            >
              <FluentIcon icon={Dismiss24Regular} size={10} />
            </button>
          )}
        </span>
      ))}
      {!readOnly && (
        adding ? (
          <div className="page-tag-editor-wrap">
            <input
              ref={inputRef}
              type="text"
              autoFocus
              className="page-tag-inline-input"
              placeholder="输入标签，回车确认"
              aria-label="添加页面标签"
              value={draft}
              onFocus={() => useStore.getState().clearSelection()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => commitDraft()}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' || e.key === ',') {
                  e.preventDefault();
                  commitDraft();
                } else if (e.key === 'Escape') {
                  setDraft('');
                  setAdding(false);
                }
              }}
            />
            {suggestions.length > 0 && (
              <div className="page-tag-suggest-menu" role="listbox" aria-label="常用标签建议">
                {suggestions.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className="page-tag-suggest-item"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      commitDraft(tag);
                    }}
                  >
                    <span className="page-tag-hash">#</span>{tag}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            className="page-tag-trigger"
            title="为当前页面添加标签"
            onClick={() => {
              useStore.getState().clearSelection();
              setAdding(true);
              window.setTimeout(() => inputRef.current?.focus(), 0);
            }}
          >
            <FluentIcon icon={Tag24Regular} size={12} />
            {list.length === 0 && <span>添加标签</span>}
          </button>
        )
      )}
    </div>
  );
}
