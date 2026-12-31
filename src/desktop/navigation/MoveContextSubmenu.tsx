import { useMemo, useState } from 'react';
import {
  ArrowDown24Regular,
  ArrowLeft24Regular,
  ArrowMove24Regular,
  ArrowRight24Regular,
  ArrowUp24Regular,
  Book24Regular,
  Checkmark24Regular,
  LockClosed24Regular,
  Search24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { ContextSubmenu } from '../../shared/ui/ContextMenu';
import { useStore } from '../../store';
import { isSectionLocked } from '../../security';
import type { Section } from '../../types';

export function PageMoveContextSubmenu({
  pageIds,
  onMoved,
  onClose,
}: {
  pageIds: string[];
  onMoved?: () => void;
  onClose: () => void;
}) {
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const pages = useStore((s) => s.pages);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const movePagesToSection = useStore((s) => s.movePagesToSection);
  const [query, setQuery] = useState('');

  const targetPages = useMemo(() => {
    const map = new Map(pages.map((p) => [p.id, p]));
    return pageIds.map((id) => map.get(id)).filter((p): p is NonNullable<typeof p> => Boolean(p));
  }, [pages, pageIds]);

  const commonSectionId = useMemo(() => {
    if (targetPages.length === 0) return null;
    const first = targetPages[0].sectionId;
    return targetPages.every((p) => p.sectionId === first) ? first : null;
  }, [targetPages]);

  const showSearch = sections.length >= 7;
  const trimmed = query.trim().toLowerCase();

  const groups = useMemo(() => {
    return notebooks
      .map((nb) => {
        const nbMatches = trimmed && nb.name.toLowerCase().includes(trimmed);
        const items = sections
          .filter((s) => s.notebookId === nb.id)
          .sort((a, b) => a.order - b.order)
          .filter((s) => !trimmed || nbMatches || s.name.toLowerCase().includes(trimmed));
        return { notebook: nb, items };
      })
      .filter((g) => g.items.length > 0);
  }, [notebooks, sections, trimmed]);

  const hasAnyOtherSection = sections.some((s) => s.id !== commonSectionId);
  const label = pageIds.length > 1 ? `移动到 (${pageIds.length})` : '移动到';

  return (
    <ContextSubmenu
      label={label}
      icon={<FluentIcon icon={ArrowMove24Regular} size={14} />}
      className="move-submenu"
    >
      <div className="move-submenu-header">
        <span>选择目标分节</span>
        {pageIds.length > 1 && <span className="move-submenu-count">{pageIds.length} 篇</span>}
      </div>
      {showSearch && (
        <div className="move-submenu-search">
          <FluentIcon icon={Search24Regular} size={13} className="move-submenu-search-icon" />
          <input
            type="text"
            value={query}
            placeholder="筛选笔记本或分节…"
            aria-label="筛选目标分节"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (query) setQuery('');
                else onClose();
              }
            }}
          />
        </div>
      )}
      <div className="move-submenu-scroll">
        {!hasAnyOtherSection ? (
          <div className="move-submenu-empty">暂无其他分节可移动</div>
        ) : groups.length === 0 ? (
          <div className="move-submenu-empty">未找到匹配的分节</div>
        ) : (
          groups.map((group, groupIndex) => (
            <div key={group.notebook.id} className="move-submenu-group">
              {groupIndex > 0 && <div className="menu-divider" role="separator" />}
              {notebooks.length > 1 && (
                <div className="move-submenu-group-label">
                  <FluentIcon icon={Book24Regular} size={12} />
                  <span>{group.notebook.name}</span>
                </div>
              )}
              {group.items.map((sec) => {
                const isCurrent = sec.id === commonSectionId;
                const locked = !isCurrent && isSectionLocked(sec, unlockedIds);
                return (
                  <button
                    key={sec.id}
                    type="button"
                    className={`menu-item move-submenu-item ${isCurrent ? 'is-current' : ''}`}
                    disabled={isCurrent || locked}
                    title={
                      isCurrent
                        ? '已在当前分节'
                        : locked
                          ? '目标分节已锁定，请先解锁'
                          : `移动到「${sec.name}」`
                    }
                    onClick={() => {
                      movePagesToSection(pageIds, sec.id);
                      onMoved?.();
                      onClose();
                    }}
                  >
                    <span className="menu-move-dot" style={{ background: sec.color }} />
                    <span className="move-submenu-name">{sec.name}</span>
                    {isCurrent && (
                      <span className="move-submenu-badge">
                        <FluentIcon icon={Checkmark24Regular} size={12} />
                        <span>当前</span>
                      </span>
                    )}
                    {locked && (
                      <span className="move-submenu-badge">
                        <FluentIcon icon={LockClosed24Regular} size={11} />
                        <span>已锁</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
    </ContextSubmenu>
  );
}

export function SectionMoveContextSubmenu({
  section,
  orientation,
  canMovePrev,
  canMoveNext,
  onMovePrev,
  onMoveNext,
  onClose,
}: {
  section: Section;
  orientation: 'horizontal' | 'vertical';
  canMovePrev: boolean;
  canMoveNext: boolean;
  onMovePrev: () => void;
  onMoveNext: () => void;
  onClose: () => void;
}) {
  const notebooks = useStore((s) => s.notebooks);
  const moveSectionToNotebook = useStore((s) => s.moveSectionToNotebook);
  const otherNotebooks = useMemo(
    () => notebooks.filter((nb) => nb.id !== section.notebookId),
    [notebooks, section.notebookId],
  );

  const prevIcon = orientation === 'horizontal' ? ArrowLeft24Regular : ArrowUp24Regular;
  const nextIcon = orientation === 'horizontal' ? ArrowRight24Regular : ArrowDown24Regular;
  const prevLabel = orientation === 'horizontal' ? '向左移动一位' : '向上移动一位';
  const nextLabel = orientation === 'horizontal' ? '向右移动一位' : '向下移动一位';

  return (
    <ContextSubmenu
      label="移动分节"
      icon={<FluentIcon icon={ArrowMove24Regular} size={14} />}
      className="move-submenu"
    >
      <div className="move-submenu-header">
        <span>调整顺序</span>
      </div>
      <button
        type="button"
        className="menu-item"
        disabled={!canMovePrev}
        onClick={() => {
          onMovePrev();
          onClose();
        }}
      >
        <FluentIcon icon={prevIcon} size={14} />
        <span>{prevLabel}</span>
      </button>
      <button
        type="button"
        className="menu-item"
        disabled={!canMoveNext}
        onClick={() => {
          onMoveNext();
          onClose();
        }}
      >
        <FluentIcon icon={nextIcon} size={14} />
        <span>{nextLabel}</span>
      </button>
      {otherNotebooks.length > 0 && (
        <>
          <div className="menu-divider" role="separator" />
          <div className="move-submenu-group-label">
            <FluentIcon icon={Book24Regular} size={12} />
            <span>移动到其他笔记本</span>
          </div>
          <div className="move-submenu-scroll">
            {otherNotebooks.map((nb) => (
              <button
                key={nb.id}
                type="button"
                className="menu-item move-submenu-item"
                title={`移动到笔记本「${nb.name}」`}
                onClick={() => {
                  moveSectionToNotebook(section.id, nb.id);
                  onClose();
                }}
              >
                <FluentIcon icon={Book24Regular} size={13} className="move-submenu-nb-icon" />
                <span className="move-submenu-name">{nb.name}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </ContextSubmenu>
  );
}
