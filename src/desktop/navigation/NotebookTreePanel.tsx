import { useEffect, useRef, useState } from 'react';
import {
  Add24Regular,
  Checkmark24Regular,
  ChevronDown24Regular,
  ChevronRight24Regular,
  Color24Regular,
  Delete24Regular,
  Edit24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  MoreHorizontal24Regular,
  Notebook24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { confirmDialog, promptDialog } from '../../shared/ui/ConfirmDialog';
import { SECTION_COLORS, type Notebook as NotebookType, type Section as SectionType } from '../../types';
import { ExportContextSubmenu } from './ExportContextSubmenu';
import { SectionMoveContextSubmenu } from './MoveContextSubmenu';
import './NavigationPanels.css';

const COLLAPSED_KEY = 'xingyuenote.notebookTree.collapsed.v1';

function loadCollapsedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((id): id is string => typeof id === 'string'));
    }
  } catch {
    /* ignore */
  }
  return new Set();
}

function saveCollapsedIds(ids: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...ids]));
  } catch {
    /* ignore */
  }
}

export function NotebookTreePanel() {
  const notebooks = useStore((s) => s.notebooks);
  const sections = useStore((s) => s.sections);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const selectNotebook = useStore((s) => s.selectNotebook);
  const selectSection = useStore((s) => s.selectSection);
  const createNotebook = useStore((s) => s.createNotebook);
  const renameNotebook = useStore((s) => s.renameNotebook);
  const deleteNotebook = useStore((s) => s.deleteNotebook);
  const createSection = useStore((s) => s.createSection);
  const renameSection = useStore((s) => s.renameSection);
  const reorderSection = useStore((s) => s.reorderSection);
  const reorderSections = useStore((s) => s.reorderSections);
  const deleteSection = useStore((s) => s.deleteSection);
  const setSectionColor = useStore((s) => s.setSectionColor);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const openLockPrompt = useStore((s) => s.openLockPrompt);
  const lockTarget = useStore((s) => s.lockTarget);

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(loadCollapsedIds);
  const [nbMenu, setNbMenu] = useState<{ notebook: NotebookType; x: number; y: number } | null>(null);
  const [secMenu, setSecMenu] = useState<{ section: SectionType; x: number; y: number } | null>(null);
  const [paletteFor, setPaletteFor] = useState<string | null>(null);
  const [renamingSecId, setRenamingSecId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [dropSectionId, setDropSectionId] = useState<string | null>(null);
  const [dragSectionId, setDragSectionId] = useState<string | null>(null);
  const [reorderHint, setReorderHint] = useState<{ id: string; side: 'before' | 'after' } | null>(null);

  const startSectionRename = (section: SectionType) => {
    setRenamingSecId(section.id);
    setRenameDraft(section.name);
    requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  };

  const commitSectionRename = (section: SectionType) => {
    const next = renameDraft.trim();
    setRenamingSecId(null);
    if (next && next !== section.name) renameSection(section.id, next);
  };

  // Always ensure the currently active notebook is expanded when switched externally.
  useEffect(() => {
    if (!currentNotebookId) return;
    setCollapsedIds((prev) => {
      if (!prev.has(currentNotebookId)) return prev;
      const next = new Set(prev);
      next.delete(currentNotebookId);
      saveCollapsedIds(next);
      return next;
    });
  }, [currentNotebookId]);

  const toggleNotebookExpand = (notebookId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(notebookId)) next.delete(notebookId);
      else next.add(notebookId);
      saveCollapsedIds(next);
      return next;
    });
  };

  const expandNotebook = (notebookId: string) => {
    setCollapsedIds((prev) => {
      if (!prev.has(notebookId)) return prev;
      const next = new Set(prev);
      next.delete(notebookId);
      saveCollapsedIds(next);
      return next;
    });
  };

  const closeMenus = () => {
    setNbMenu(null);
    setSecMenu(null);
    setPaletteFor(null);
  };

  return (
    <aside className="sections-panel notebook-tree-panel" aria-label="笔记本与分节导航">
      <div className="panel-head">
        <span className="panel-title">笔记本</span>
        <div className="panel-head-actions">
          <button
            type="button"
            className="icon-btn xs"
            title="新建笔记本"
            aria-label="新建笔记本"
            onClick={() => createNotebook()}
          >
            <FluentIcon icon={Add24Regular} size={15} />
          </button>
        </div>
      </div>

      <div className="panel-scroll notebook-tree-scroll">
        {notebooks.map((nb) => {
          const isCollapsed = collapsedIds.has(nb.id);
          const isActiveNb = nb.id === currentNotebookId;
          const nbSections = sections
            .filter((s) => s.notebookId === nb.id)
            .sort((a, b) => a.order - b.order);

          return (
            <div className={`notebook-tree-group ${isActiveNb ? 'is-current-notebook' : ''}`} key={nb.id}>
              <div
                className={`notebook-tree-header ${isActiveNb ? 'is-active' : ''}`}
                role="button"
                tabIndex={0}
                aria-expanded={!isCollapsed}
                onClick={() => {
                  if (nb.id !== currentNotebookId) {
                    selectNotebook(nb.id);
                    expandNotebook(nb.id);
                  } else {
                    toggleNotebookExpand(nb.id);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    if (nb.id !== currentNotebookId) {
                      selectNotebook(nb.id);
                      expandNotebook(nb.id);
                    } else {
                      toggleNotebookExpand(nb.id);
                    }
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  closeMenus();
                  setNbMenu({ notebook: nb, x: event.clientX, y: event.clientY });
                }}
              >
                <button
                  type="button"
                  className="notebook-tree-chevron"
                  aria-label={isCollapsed ? `展开「${nb.name}」` : `收起「${nb.name}」`}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleNotebookExpand(nb.id);
                  }}
                >
                  <FluentIcon icon={isCollapsed ? ChevronRight24Regular : ChevronDown24Regular} size={12} />
                </button>
                <FluentIcon icon={Notebook24Regular} size={15} style={{ color: nb.color, flexShrink: 0 }} />
                <span className="notebook-tree-name" title={nb.name}>{nb.name}</span>
                <div className="notebook-tree-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="icon-btn xs"
                    title={`在「${nb.name}」中新建分节`}
                    aria-label={`在「${nb.name}」中新建分节`}
                    onClick={() => {
                      expandNotebook(nb.id);
                      const newSecId = createSection(undefined, { notebookId: nb.id });
                      if (newSecId) selectSection(newSecId);
                    }}
                  >
                    <FluentIcon icon={Add24Regular} size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn xs"
                    title="笔记本操作"
                    aria-label={`「${nb.name}」操作`}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      closeMenus();
                      setNbMenu({ notebook: nb, x: rect.left, y: rect.bottom + 4 });
                    }}
                  >
                    <FluentIcon icon={MoreHorizontal24Regular} size={13} />
                  </button>
                </div>
              </div>

              {!isCollapsed && (
                <div className="notebook-tree-sections" role="group" aria-label={`${nb.name}的分节`}>
                  {nbSections.map((section) => (
                    <div
                      key={section.id}
                      draggable={renamingSecId !== section.id && nbSections.length > 1}
                      className={`section-row notebook-tree-section ${section.id === currentSectionId ? 'is-active' : ''} ${
                        dropSectionId === section.id ? 'drop-target' : ''
                      } ${dragSectionId === section.id ? 'is-dragging' : ''} ${
                        reorderHint?.id === section.id ? (reorderHint.side === 'before' ? 'drop-before' : 'drop-after') : ''
                      }`}
                      role="button"
                      tabIndex={0}
                      aria-current={section.id === currentSectionId ? 'location' : undefined}
                      aria-label={`分节：${section.name}`}
                      onClick={() => selectSection(section.id)}
                      onDoubleClick={() => startSectionRename(section)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          selectSection(section.id);
                        }
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        closeMenus();
                        setSecMenu({ section, x: event.clientX, y: event.clientY });
                      }}
                      onDragStart={(event) => {
                        if (renamingSecId === section.id) {
                          event.preventDefault();
                          return;
                        }
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('application/x-mynote-section-reorder', section.id);
                        event.dataTransfer.setData('text/plain', section.name);
                        setDragSectionId(section.id);
                        setReorderHint(null);
                        closeMenus();
                      }}
                      onDragEnd={() => {
                        setDragSectionId(null);
                        setReorderHint(null);
                        setDropSectionId(null);
                      }}
                      onDragOver={(event) => {
                        const isSectionDrag = Boolean(dragSectionId)
                          || event.dataTransfer.types.includes('application/x-mynote-section-reorder');
                        if (isSectionDrag) {
                          if (!dragSectionId || dragSectionId === section.id) return;
                          const draggedSec = sections.find((s) => s.id === dragSectionId);
                          if (!draggedSec || draggedSec.notebookId !== section.notebookId) return;
                          event.preventDefault();
                          event.dataTransfer.dropEffect = 'move';
                          const rect = event.currentTarget.getBoundingClientRect();
                          const side: 'before' | 'after' = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                          setDropSectionId(null);
                          setReorderHint((cur) => (cur?.id === section.id && cur.side === side ? cur : { id: section.id, side }));
                          return;
                        }
                        const hasPage = event.dataTransfer.types.includes('application/x-mynote-page-reorder')
                          || event.dataTransfer.types.includes('application/x-mynote-pages-batch');
                        if (!hasPage) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        if (dropSectionId !== section.id) setDropSectionId(section.id);
                      }}
                      onDragLeave={() => {
                        if (dropSectionId === section.id) setDropSectionId(null);
                        setReorderHint((cur) => (cur?.id === section.id ? null : cur));
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        setDropSectionId(null);
                        const draggedSecId = event.dataTransfer.getData('application/x-mynote-section-reorder') || dragSectionId;
                        const activeHint = reorderHint;
                        setDragSectionId(null);
                        setReorderHint(null);
                        if (draggedSecId) {
                          if (draggedSecId === section.id) return;
                          const draggedSec = sections.find((s) => s.id === draggedSecId);
                          if (!draggedSec || draggedSec.notebookId !== nb.id) return;
                          const rect = event.currentTarget.getBoundingClientRect();
                          const side = activeHint?.id === section.id
                            ? activeHint.side
                            : (event.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
                          const ids = nbSections.map((s) => s.id).filter((id) => id !== draggedSecId);
                          const targetIdx = ids.indexOf(section.id);
                          if (targetIdx === -1) return;
                          const insertAt = side === 'before' ? targetIdx : targetIdx + 1;
                          ids.splice(insertAt, 0, draggedSecId);
                          reorderSections(nb.id, ids);
                          return;
                        }
                        const pageId = event.dataTransfer.getData('application/x-mynote-page-reorder');
                        if (!pageId) return;
                        const state = useStore.getState();
                        const batchRaw = event.dataTransfer.getData('application/x-mynote-pages-batch');
                        if (batchRaw) {
                          try {
                            const batchIds = JSON.parse(batchRaw) as unknown;
                            if (Array.isArray(batchIds) && batchIds.length > 1) {
                              const validIds = batchIds.filter((id): id is string => typeof id === 'string');
                              const moved = state.movePagesToSection(validIds, section.id);
                              if (moved > 0) {
                                state.selectSection(section.id);
                                const first = validIds.find((id) => state.pages.some((p) => p.id === id));
                                if (first) state.selectPage(first);
                              }
                              return;
                            }
                          } catch {
                            /* Fall back to single page drop below. */
                          }
                        }
                        const page = state.pages.find((p) => p.id === pageId);
                        if (!page || page.sectionId === section.id) return;
                        const topLevel = state.pages.filter(
                          (p) => p.sectionId === section.id && !p.parentId,
                        ).length;
                        state.movePage({
                          pageId,
                          targetSectionId: section.id,
                          targetParentId: null,
                          index: topLevel,
                        });
                        state.selectSection(section.id);
                        state.selectPage(pageId);
                      }}
                    >
                      <span
                        className="notebook-tree-dot"
                        style={{ backgroundColor: section.color }}
                        aria-hidden="true"
                      />
                      {section.lockHash && (
                        <span className="section-lock-icon" aria-hidden="true">
                          {unlockedIds.includes(section.id)
                            ? <FluentIcon icon={LockOpen24Regular} size={11} />
                            : <FluentIcon icon={LockClosed24Regular} size={11} />}
                        </span>
                      )}
                      {renamingSecId === section.id ? (
                        <input
                          ref={renameInputRef}
                          className="notebook-tree-section-rename"
                          aria-label="重命名分节"
                          value={renameDraft}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => commitSectionRename(section)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitSectionRename(section);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setRenamingSecId(null);
                            }
                          }}
                        />
                      ) : (
                        <span className="notebook-tree-section-name" title={section.name}>{section.name}</span>
                      )}
                      <div className="row-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="icon-btn xs"
                          title="分节操作"
                          aria-label={`「${section.name}」操作`}
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            closeMenus();
                            setSecMenu({ section, x: rect.left, y: rect.bottom + 4 });
                          }}
                        >
                          <FluentIcon icon={MoreHorizontal24Regular} size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                  {nbSections.length === 0 && (
                    <button
                      type="button"
                      className="notebook-tree-empty-add"
                      onClick={() => {
                        const newSecId = createSection(undefined, { notebookId: nb.id });
                        if (newSecId) selectSection(newSecId);
                      }}
                    >
                      <FluentIcon icon={Add24Regular} size={12} /> 新建分节
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {nbMenu && (
        <ContextMenu
          x={nbMenu.x}
          y={nbMenu.y}
          label="笔记本操作"
          className="notebook-menu"
          onClose={closeMenus}
        >
          <button
            className="menu-item"
            onClick={() => {
              const target = nbMenu.notebook;
              closeMenus();
              expandNotebook(target.id);
              const newSecId = createSection(undefined, { notebookId: target.id });
              if (newSecId) selectSection(newSecId);
            }}
          >
            <FluentIcon icon={Add24Regular} size={14} /> 新建分节
          </button>
          <button
            className="menu-item"
            onClick={async () => {
              const target = nbMenu.notebook;
              closeMenus();
              const name = await promptDialog({ title: '重命名笔记本', defaultValue: target.name });
              if (name?.trim()) renameNotebook(target.id, name.trim());
            }}
          >
            <FluentIcon icon={Edit24Regular} size={14} /> 重命名
          </button>
          <ExportContextSubmenu
            scope="notebook"
            notebookId={nbMenu.notebook.id}
            onClose={closeMenus}
          />
          <div className="menu-divider" role="separator" />
          <button
            className="menu-item danger"
            onClick={async () => {
              const target = nbMenu.notebook;
              closeMenus();
              if (await confirmDialog({ title: '删除笔记本', message: `删除笔记本「${target.name}」？其中的页面会进入回收站。`, confirmLabel: '删除' })) {
                deleteNotebook(target.id);
              }
            }}
          >
            <FluentIcon icon={Delete24Regular} size={14} /> 删除笔记本
          </button>
        </ContextMenu>
      )}

      {secMenu && (() => {
        const siblings = sections
          .filter((s) => s.notebookId === secMenu.section.notebookId)
          .sort((a, b) => a.order - b.order);
        const secIdx = siblings.findIndex((s) => s.id === secMenu.section.id);
        return (
          <ContextMenu
            x={secMenu.x}
            y={secMenu.y}
            label="分节操作"
            className="section-menu"
            onClose={closeMenus}
          >
            <button
              className="menu-item"
              onClick={() => {
                const targetSec = secMenu.section;
                closeMenus();
                startSectionRename(targetSec);
              }}
            >
              <FluentIcon icon={Edit24Regular} size={14} /> 重命名
            </button>
            <SectionMoveContextSubmenu
              section={secMenu.section}
              orientation="vertical"
              canMovePrev={secIdx > 0}
              canMoveNext={secIdx !== -1 && secIdx < siblings.length - 1}
              onMovePrev={() => reorderSection(secMenu.section.id, 'prev')}
              onMoveNext={() => reorderSection(secMenu.section.id, 'next')}
              onClose={closeMenus}
            />
            <button
              className="menu-item"
              onClick={() => setPaletteFor(paletteFor === secMenu.section.id ? null : secMenu.section.id)}
            >
              <FluentIcon icon={Color24Regular} size={14} /> 颜色
            </button>
            {paletteFor === secMenu.section.id && (
              <div className="menu-color-grid">
                {SECTION_COLORS.map((color) => (
                  <button
                    key={color}
                    className={`menu-swatch ${secMenu.section.color === color ? 'is-current' : ''}`}
                    style={{ background: color }}
                    aria-label={`分节颜色 ${color}`}
                    aria-pressed={secMenu.section.color === color}
                    onClick={() => {
                      setSectionColor(secMenu.section.id, color);
                      closeMenus();
                    }}
                  >
                    {secMenu.section.color === color && <FluentIcon icon={Checkmark24Regular} size={11} />}
                  </button>
                ))}
              </div>
            )}
            {secMenu.section.lockHash ? (
              <>
                {unlockedIds.includes(secMenu.section.id) && (
                  <button
                    className="menu-item"
                    onClick={() => { lockTarget(secMenu.section.id); closeMenus(); }}
                  >
                    <FluentIcon icon={LockClosed24Regular} size={14} /> 立即锁定分节
                  </button>
                )}
                <button
                  className="menu-item"
                  onClick={() => { openLockPrompt({ kind: 'section', id: secMenu.section.id, mode: 'clear' }); closeMenus(); }}
                >
                  <FluentIcon icon={LockOpen24Regular} size={14} /> 移除密码保护
                </button>
              </>
            ) : (
              <button
                className="menu-item"
                onClick={() => { openLockPrompt({ kind: 'section', id: secMenu.section.id, mode: 'set' }); closeMenus(); }}
              >
                <FluentIcon icon={LockClosed24Regular} size={14} /> 设置密码锁
              </button>
            )}
            <div className="menu-divider" role="separator" />
            <ExportContextSubmenu
              scope="section"
              sectionId={secMenu.section.id}
              onClose={closeMenus}
            />
            <div className="menu-divider" role="separator" />
            <button
              className="menu-item danger"
              onClick={async () => {
                const target = secMenu.section;
                closeMenus();
                if (await confirmDialog({ title: '删除分节', message: `删除分节「${target.name}」？其中的页面会进入回收站。`, confirmLabel: '删除' })) {
                  deleteSection(target.id);
                }
              }}
            >
              <FluentIcon icon={Delete24Regular} size={14} /> 删除分节
            </button>
          </ContextMenu>
        );
      })()}
    </aside>
  );
}
