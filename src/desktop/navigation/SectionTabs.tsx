import { useEffect, useRef, useState } from 'react';
import { ExportContextSubmenu } from './ExportContextSubmenu';
import { SectionMoveContextSubmenu } from './MoveContextSubmenu';
import {
  Add24Regular,
  CalendarLtr24Regular,
  CheckboxChecked24Regular,
  Checkmark24Regular,
  Color24Regular,
  Delete24Regular,
  Edit24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  Sparkle24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { SECTION_COLORS } from '../../types';
import type { Section } from '../../types';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import './NavigationPanels.css';

interface MenuState {
  section: Section;
  x: number;
  y: number;
}

const SECTION_COLOR_NAMES: Record<string, string> = {
  '#0078D4': '蓝色', '#8764B8': '紫色', '#C239B3': '洋红', '#E3008C': '品红',
  '#EF6950': '珊瑚红', '#FF8C00': '橙色', '#F5C518': '金黄', '#498205': '深绿',
  '#00B294': '青绿', '#00A4EF': '天蓝', '#6B69D6': '蓝紫', '#8E8E93': '灰色',
};

function colorLabel(color: string): string {
  return SECTION_COLOR_NAMES[color.toUpperCase()] ?? color;
}

export function SectionTabs() {
  const sections = useStore((s) => s.sections);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const selectSection = useStore((s) => s.selectSection);
  const createSection = useStore((s) => s.createSection);
  const renameSection = useStore((s) => s.renameSection);
  const reorderSection = useStore((s) => s.reorderSection);
  const reorderSections = useStore((s) => s.reorderSections);
  const deleteSection = useStore((s) => s.deleteSection);
  const setSectionColor = useStore((s) => s.setSectionColor);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const openLockPrompt = useStore((s) => s.openLockPrompt);
  const lockTarget = useStore((s) => s.lockTarget);
  const todosOpen = useStore((s) => s.todosOpen);
  const toggleTodos = useStore((s) => s.toggleTodos);
  const calendarOpen = useStore((s) => s.calendarOpen);
  const toggleCalendar = useStore((s) => s.toggleCalendar);
  const aiPanelOpen = useStore((s) => s.aiPanelOpen);
  const toggleAiPanel = useStore((s) => s.toggleAiPanel);

  const [menu, setMenu] = useState<MenuState | null>(null);
  const [paletteFor, setPaletteFor] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dragSectionId, setDragSectionId] = useState<string | null>(null);
  const [reorderHint, setReorderHint] = useState<{ id: string; side: 'before' | 'after' } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const pressTimer = useRef<number | null>(null);
  const longPressed = useRef(false);

  useEffect(() => {
    if (!renamingId) return;
    window.requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [renamingId]);

  const startInlineRename = (section: Section) => {
    setRenamingId(section.id);
    setRenameDraft(section.name);
  };

  const commitInlineRename = (section: Section) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (trimmed && trimmed !== section.name) {
      renameSection(section.id, trimmed);
    }
  };

  const openMenuAt = (section: Section, rect: DOMRect) => {
    setPaletteFor(null);
    setMenu({ section, x: rect.left, y: rect.bottom + 4 });
  };

  const clearPress = () => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  const list = sections
    .filter((s) => s.notebookId === currentNotebookId)
    .sort((a, b) => a.order - b.order);

  const openMenu = (event: React.MouseEvent, section: Section) => {
    event.preventDefault();
    event.stopPropagation();
    setPaletteFor(null);
    setMenu({ section, x: event.clientX, y: event.clientY });
  };

  const closeMenu = () => {
    setMenu(null);
    setPaletteFor(null);
  };

  return (
    <div className="section-tabs" role="tablist" aria-label="分节">
      <div className="section-tab-scroll">
        {list.map((section) => (
          <div className="section-tab-item" role="presentation" key={section.id}>
          <button
            role="tab"
            aria-selected={section.id === currentSectionId}
            tabIndex={section.id === currentSectionId ? 0 : -1}
            draggable={renamingId !== section.id && list.length > 1}
            className={`section-tab ${section.id === currentSectionId ? 'is-active' : ''} ${
              dropTarget === section.id ? 'drop-target' : ''
            } ${dragSectionId === section.id ? 'is-dragging' : ''} ${
              reorderHint?.id === section.id ? (reorderHint.side === 'before' ? 'drop-before' : 'drop-after') : ''
            }`}
            style={{ ['--tab-color' as string]: section.color }}
            title={`${section.name}（可拖动排序，双击重命名，右键更多）`}
            onClick={() => {
              if (longPressed.current) {
                longPressed.current = false;
                return;
              }
              selectSection(section.id);
            }}
            onContextMenu={(event) => openMenu(event, section)}
            onDragStart={(event) => {
              if (renamingId === section.id) {
                event.preventDefault();
                return;
              }
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-mynote-section-reorder', section.id);
              event.dataTransfer.setData('text/plain', section.name);
              setDragSectionId(section.id);
              setReorderHint(null);
              closeMenu();
            }}
            onDragEnd={() => {
              setDragSectionId(null);
              setReorderHint(null);
              setDropTarget(null);
            }}
            onPointerDown={(event) => {
              if (event.pointerType !== 'touch') return;
              longPressed.current = false;
              clearPress();
              pressTimer.current = window.setTimeout(() => {
                longPressed.current = true;
                openMenuAt(section, event.currentTarget.getBoundingClientRect());
              }, 500);
            }}
            onPointerUp={clearPress}
            onPointerCancel={clearPress}
            onPointerLeave={clearPress}
            onKeyDown={(event) => {
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                openMenuAt(section, event.currentTarget.getBoundingClientRect());
                return;
              }
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const tabs = [...event.currentTarget.closest('.section-tab-scroll')!.querySelectorAll<HTMLElement>('[role="tab"]')];
                const at = tabs.indexOf(event.currentTarget);
                const next = event.key === 'Home' ? 0
                  : event.key === 'End' ? tabs.length - 1
                    : event.key === 'ArrowLeft' ? (at - 1 + tabs.length) % tabs.length
                      : (at + 1) % tabs.length;
                tabs[next]?.focus();
                tabs[next]?.click();
              }
            }}
            onDragOver={(event) => {
              const isSectionDrag = Boolean(dragSectionId)
                || event.dataTransfer.types.includes('application/x-mynote-section-reorder');
              if (isSectionDrag) {
                if (dragSectionId === section.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                const rect = event.currentTarget.getBoundingClientRect();
                const side: 'before' | 'after' = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                setDropTarget(null);
                setReorderHint((cur) => (cur?.id === section.id && cur.side === side ? cur : { id: section.id, side }));
                return;
              }
              if (!event.dataTransfer.types.includes('application/x-mynote-page-reorder')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDropTarget(section.id);
            }}
            onDragLeave={() => {
              setDropTarget((current) => (current === section.id ? null : current));
              setReorderHint((current) => (current?.id === section.id ? null : current));
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDropTarget(null);
              const draggedSecId = event.dataTransfer.getData('application/x-mynote-section-reorder') || dragSectionId;
              const activeHint = reorderHint;
              setDragSectionId(null);
              setReorderHint(null);
              if (draggedSecId) {
                if (draggedSecId === section.id || !currentNotebookId) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const side = activeHint?.id === section.id
                  ? activeHint.side
                  : (event.clientX < rect.left + rect.width / 2 ? 'before' : 'after');
                const ids = list.map((s) => s.id).filter((id) => id !== draggedSecId);
                const targetIdx = ids.indexOf(section.id);
                if (targetIdx === -1) return;
                const insertAt = side === 'before' ? targetIdx : targetIdx + 1;
                ids.splice(insertAt, 0, draggedSecId);
                reorderSections(currentNotebookId, ids);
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
            onDoubleClick={(event) => {
              event.stopPropagation();
              startInlineRename(section);
            }}
          >
            <span className="section-tab-dot" />
            {section.lockHash && (
              <span className="section-lock-icon" aria-hidden="true">
                {unlockedIds.includes(section.id) ? <FluentIcon icon={LockOpen24Regular} size={11} /> : <FluentIcon icon={LockClosed24Regular} size={11} />}
              </span>
            )}
            {renamingId === section.id ? (
              <input
                ref={renameInputRef}
                className="section-tab-rename-input"
                aria-label="重命名分节"
                value={renameDraft}
                size={Math.max(4, Math.min(24, renameDraft.length + 2))}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onChange={(event) => setRenameDraft(event.target.value)}
                onBlur={() => commitInlineRename(section)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitInlineRename(section);
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setRenamingId(null);
                  }
                }}
              />
            ) : (
              <span className="section-tab-name">{section.name}</span>
            )}
          </button>
          </div>
        ))}
      </div>

      <button className="section-tab-add" title="新建分节" aria-label="新建分节" onClick={() => createSection()}>
        <FluentIcon icon={Add24Regular} size={13} />
      </button>

      <div className="section-tabs-utilities">
        <button
          type="button"
          className={`icon-btn xs ${todosOpen ? 'is-active' : ''}`}
          title="待办汇总"
          aria-label="待办汇总"
          aria-pressed={todosOpen}
          onClick={() => toggleTodos()}
        >
          <FluentIcon icon={CheckboxChecked24Regular} size={16} />
        </button>
        <button
          type="button"
          className={`icon-btn xs ${calendarOpen ? 'is-active' : ''}`}
          title="日历回顾"
          aria-label="日历回顾"
          aria-pressed={calendarOpen}
          onClick={() => toggleCalendar()}
        >
          <FluentIcon icon={CalendarLtr24Regular} size={16} />
        </button>
        <button
          type="button"
          className={`icon-btn xs ${aiPanelOpen ? 'is-active' : ''}`}
          title="AI 助手"
          aria-label="AI 助手"
          aria-pressed={aiPanelOpen}
          onClick={() => toggleAiPanel()}
        >
          <FluentIcon icon={Sparkle24Regular} size={16} />
        </button>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="分节操作"
          className="section-menu"
          onClose={closeMenu}
        >
            <button
              className="menu-item"
              onClick={() => {
                const targetSection = menu.section;
                closeMenu();
                selectSection(targetSection.id);
                startInlineRename(targetSection);
              }}
            >
              <FluentIcon icon={Edit24Regular} size={14} /> 重命名
            </button>
            {(() => {
              const secIdx = list.findIndex((s) => s.id === menu.section.id);
              return (
                <SectionMoveContextSubmenu
                  section={menu.section}
                  orientation="horizontal"
                  canMovePrev={secIdx > 0}
                  canMoveNext={secIdx !== -1 && secIdx < list.length - 1}
                  onMovePrev={() => reorderSection(menu.section.id, 'prev')}
                  onMoveNext={() => reorderSection(menu.section.id, 'next')}
                  onClose={closeMenu}
                />
              );
            })()}
            <button
              className="menu-item"
              onClick={() => {
                setPaletteFor(paletteFor === menu.section.id ? null : menu.section.id);
              }}
            >
              <FluentIcon icon={Color24Regular} size={14} /> 颜色
            </button>
            {paletteFor === menu.section.id && (
              <div className="menu-color-grid">
                {SECTION_COLORS.map((color) => (
                  <button
                    key={color}
                    className={`menu-swatch ${
                      menu.section.color === color ? 'is-current' : ''
                    }`}
                    style={{ background: color }}
                    title={colorLabel(color)}
                    aria-label={`分节颜色：${colorLabel(color)}`}
                    aria-pressed={menu.section.color === color}
                    onClick={() => {
                      setSectionColor(menu.section.id, color);
                      closeMenu();
                    }}
                  >
                    {menu.section.color === color && <FluentIcon icon={Checkmark24Regular} size={11} />}
                  </button>
                ))}
              </div>
            )}
            {menu.section.lockHash ? (
              <>
                {unlockedIds.includes(menu.section.id) && (
                  <button
                    className="menu-item"
                    onClick={() => { lockTarget(menu.section.id); closeMenu(); }}
                  >
                    <FluentIcon icon={LockClosed24Regular} size={14} /> 立即锁定分节
                  </button>
                )}
                <button
                  className="menu-item"
                  onClick={() => { openLockPrompt({ kind: 'section', id: menu.section.id, mode: 'clear' }); closeMenu(); }}
                >
                  <FluentIcon icon={LockOpen24Regular} size={14} /> 移除密码保护
                </button>
              </>
            ) : (
              <button
                className="menu-item"
                onClick={() => { openLockPrompt({ kind: 'section', id: menu.section.id, mode: 'set' }); closeMenu(); }}
              >
                <FluentIcon icon={LockClosed24Regular} size={14} /> 设置密码锁
              </button>
            )}
            <div className="menu-divider" role="separator" />
            <ExportContextSubmenu
              scope="section"
              sectionId={menu.section.id}
              onClose={closeMenu}
            />
            <div className="menu-divider" role="separator" />
            <button
              className="menu-item danger"
              onClick={async () => {
                const target = menu.section;
                closeMenu();
                if (await confirmDialog({ title: '删除分节', message: `删除分节「${target.name}」及其所有页面？`, confirmLabel: '删除' })) {
                  deleteSection(target.id);
                }
              }}
            >
              <FluentIcon icon={Delete24Regular} size={14} /> 删除分节
            </button>
        </ContextMenu>
      )}
    </div>
  );
}
