import { useState } from 'react';
import { ExportContextSubmenu } from './ExportContextSubmenu';
import { SectionMoveContextSubmenu } from './MoveContextSubmenu';
import {
  Add24Regular,
  Checkmark24Regular,
  Color24Regular,
  Delete24Regular,
  DocumentAdd24Regular,
  Edit24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
  MoreHorizontal24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { InlineEdit } from '../../shared/ui/InlineEdit';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { getAllPageTemplates } from '../../pageTemplates';
import { SECTION_COLORS } from '../../types';
import './NavigationPanels.css';

export function SectionsPanel() {
  const sections = useStore((s) => s.sections);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const currentSectionId = useStore((s) => s.currentSectionId);
  const notebooks = useStore((s) => s.notebooks);
  const selectSection = useStore((s) => s.selectSection);
  const createSection = useStore((s) => s.createSection);
  const renameSection = useStore((s) => s.renameSection);
  const reorderSection = useStore((s) => s.reorderSection);
  const reorderSections = useStore((s) => s.reorderSections);
  const deleteSection = useStore((s) => s.deleteSection);
  const setSectionColor = useStore((s) => s.setSectionColor);
  const setSectionDefaultTemplate = useStore((s) => s.setSectionDefaultTemplate);
  const renameNotebook = useStore((s) => s.renameNotebook);
  const deleteNotebook = useStore((s) => s.deleteNotebook);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const openLockPrompt = useStore((s) => s.openLockPrompt);
  const lockTarget = useStore((s) => s.lockTarget);

  const [menuFor, setMenuFor] = useState<{ id: string; x: number; y: number } | null>(null);
  const [blankMenu, setBlankMenu] = useState<{ x: number; y: number } | null>(null);
  const [paletteFor, setPaletteFor] = useState<string | null>(null);
  const [templatePickerFor, setTemplatePickerFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dropSectionId, setDropSectionId] = useState<string | null>(null);
  const [dragSectionId, setDragSectionId] = useState<string | null>(null);
  const [reorderHint, setReorderHint] = useState<{ id: string; side: 'before' | 'after' } | null>(null);

  const notebook = notebooks.find((n) => n.id === currentNotebookId);
  const list = sections
    .filter((s) => s.notebookId === currentNotebookId)
    .sort((a, b) => a.order - b.order);

  return (
      <aside className="sections-panel" aria-label="分节导航">
      <div className="panel-head">
        {notebook ? (
          <InlineEdit
            className="panel-title"
            inputClassName="panel-title"
            value={notebook.name}
            onCommit={(v) => renameNotebook(notebook.id, v)}
          />
        ) : (
          <span className="panel-title">我的笔记本</span>
        )}
        <div className="panel-head-actions">
          {notebook && (
            <button
              className="icon-btn xs"
              title="删除笔记本"
              aria-label={`删除笔记本“${notebook.name}”`}
              onClick={async () => {
                if (await confirmDialog({ title: '删除笔记本', message: `删除笔记本「${notebook.name}」及其全部内容？`, confirmLabel: '删除' })) {
                  deleteNotebook(notebook.id);
                }
              }}
            >
              <FluentIcon icon={Delete24Regular} size={14} />
            </button>
          )}
          <button className="icon-btn xs" title="新建分节" aria-label="新建分节" onClick={() => createSection()}>
            <FluentIcon icon={Add24Regular} size={15} />
          </button>
        </div>
      </div>

      <div
        className="panel-scroll"
        onContextMenu={(event) => {
          if ((event.target as HTMLElement).closest('.section-row')) return;
          event.preventDefault();
          event.stopPropagation();
          setMenuFor(null);
          setBlankMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        {list.map((section) => (
          <div
            key={section.id}
            draggable={renaming !== section.id && list.length > 1}
            className={`section-row ${section.id === currentSectionId ? 'is-active' : ''} ${
              dropSectionId === section.id ? 'drop-target' : ''
            } ${dragSectionId === section.id ? 'is-dragging' : ''} ${
              reorderHint?.id === section.id ? (reorderHint.side === 'before' ? 'drop-before' : 'drop-after') : ''
            }`}
            role="button"
            tabIndex={0}
            aria-current={section.id === currentSectionId ? 'location' : undefined}
            aria-label={`分节：${section.name}`}
            onClick={() => selectSection(section.id)}
            onDoubleClick={() => setRenaming(section.id)}
            onDragStart={(event) => {
              if (renaming === section.id) {
                event.preventDefault();
                return;
              }
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-mynote-section-reorder', section.id);
              event.dataTransfer.setData('text/plain', section.name);
              setDragSectionId(section.id);
              setReorderHint(null);
              setMenuFor(null);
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
                if (dragSectionId === section.id) return;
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
              setDropSectionId(null);
              const draggedSecId = event.dataTransfer.getData('application/x-mynote-section-reorder') || dragSectionId;
              const activeHint = reorderHint;
              setDragSectionId(null);
              setReorderHint(null);
              if (draggedSecId) {
                event.preventDefault();
                event.stopPropagation();
                if (draggedSecId === section.id || !currentNotebookId) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const side = activeHint?.id === section.id
                  ? activeHint.side
                  : (event.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
                const ids = list.map((s) => s.id).filter((id) => id !== draggedSecId);
                const targetIdx = ids.indexOf(section.id);
                if (targetIdx === -1) return;
                const insertAt = side === 'before' ? targetIdx : targetIdx + 1;
                ids.splice(insertAt, 0, draggedSecId);
                reorderSections(currentNotebookId, ids);
                return;
              }
              const batchRaw = event.dataTransfer.getData('application/x-mynote-pages-batch');
              const singleId = event.dataTransfer.getData('application/x-mynote-page-reorder');
              if (!batchRaw && !singleId) return;
              event.preventDefault();
              event.stopPropagation();
              if (batchRaw) {
                try {
                  const ids = JSON.parse(batchRaw) as string[];
                  if (Array.isArray(ids) && ids.length > 0) {
                    useStore.getState().movePagesToSection(ids, section.id);
                    return;
                  }
                } catch { /* fall through to single */ }
              }
              if (singleId) {
                useStore.getState().movePagesToSection([singleId], section.id);
              }
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setBlankMenu(null);
              setPaletteFor(null);
              setTemplatePickerFor(null);
              setMenuFor({ id: section.id, x: event.clientX, y: event.clientY });
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                selectSection(section.id);
              } else if (event.key === 'F2') {
                event.preventDefault();
                setRenaming(section.id);
              }
            }}
          >
            <span className="section-dot" style={{ background: section.color }} />
            {renaming === section.id ? (
              <input
                className="inline-edit-input section-rename"
                autoFocus
                defaultValue={section.name}
                onBlur={(e) => {
                  if (e.currentTarget.dataset.cancelled === 'true') return;
                  renameSection(section.id, e.target.value);
                  setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    renameSection(section.id, (e.target as HTMLInputElement).value);
                    setRenaming(null);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.currentTarget.dataset.cancelled = 'true';
                    setRenaming(null);
                  }
                }}
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span className="section-name">
                {section.name}
                {section.lockHash && (
                  <span className="section-lock-badge" title={unlockedIds.includes(section.id) ? '已临时解锁' : '分节已访问锁定'}>
                    {unlockedIds.includes(section.id) ? <FluentIcon icon={LockOpen24Regular} size={11} /> : <FluentIcon icon={LockClosed24Regular} size={11} />}
                  </span>
                )}
              </span>
            )}
            <div className="row-actions">
              <button
                className="icon-btn xs"
                title="更多"
                aria-label={`“${section.name}”更多操作`}
                aria-haspopup="menu"
                aria-expanded={menuFor?.id === section.id}
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setPaletteFor(null);
                  setMenuFor((current) =>
                    current?.id === section.id
                      ? null
                      : { id: section.id, x: rect.left, y: rect.bottom + 4 },
                  );
                }}
              >
                <FluentIcon icon={MoreHorizontal24Regular} size={14} />
              </button>
            </div>
          </div>
        ))}

        {list.length === 0 && (
          <p className="panel-empty">还没有分节，点右上角 + 新建一个。</p>
        )}
      </div>

      <button className="panel-add" aria-label="新建分节" onClick={() => createSection()}>
        <FluentIcon icon={Add24Regular} size={15} /> 新建分节
      </button>
      {menuFor && (() => {
        const section = sections.find((item) => item.id === menuFor.id);
        if (!section) return null;
        return (
          <ContextMenu
            x={menuFor.x}
            y={menuFor.y}
            label="分节操作"
            className="section-menu"
            onClose={() => { setMenuFor(null); setPaletteFor(null); setTemplatePickerFor(null); }}
          >
            <button
              className="menu-item"
              onClick={() => {
                setRenaming(section.id);
                setMenuFor(null);
              }}
            >
              <FluentIcon icon={Edit24Regular} size={14} /> 重命名
            </button>
            {(() => {
              const secIdx = list.findIndex((s) => s.id === section.id);
              return (
                <SectionMoveContextSubmenu
                  section={section}
                  orientation="vertical"
                  canMovePrev={secIdx > 0}
                  canMoveNext={secIdx !== -1 && secIdx < list.length - 1}
                  onMovePrev={() => reorderSection(section.id, 'prev')}
                  onMoveNext={() => reorderSection(section.id, 'next')}
                  onClose={() => { setMenuFor(null); setPaletteFor(null); setTemplatePickerFor(null); }}
                />
              );
            })()}
            <button
              className="menu-item"
              onClick={() => {
                setPaletteFor(paletteFor === section.id ? null : section.id);
              }}
            >
              <FluentIcon icon={Color24Regular} size={14} /> 颜色
            </button>
            {paletteFor === section.id && (
              <div className="menu-color-grid">
                {SECTION_COLORS.map((color) => (
                  <button
                    key={color}
                    className={`menu-swatch ${section.color === color ? 'is-current' : ''}`}
                    style={{ background: color }}
                    title={color}
                    onClick={() => {
                      setSectionColor(section.id, color);
                      setMenuFor(null);
                      setPaletteFor(null);
                    }}
                  >
                    {section.color === color && <FluentIcon icon={Checkmark24Regular} size={11} />}
                  </button>
                ))}
              </div>
            )}
            <button
              className="menu-item"
              onClick={() => setTemplatePickerFor(templatePickerFor === section.id ? null : section.id)}
            >
              <FluentIcon icon={DocumentAdd24Regular} size={14} /> 默认新建模板
            </button>
            {templatePickerFor === section.id && (
              <div className="menu-template-list">
                {getAllPageTemplates().map((tpl) => {
                  const selected = (section.defaultTemplateId ?? 'blank') === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      className={`menu-item ${selected ? 'is-selected' : ''}`}
                      onClick={() => {
                        setSectionDefaultTemplate(section.id, tpl.id);
                        setTemplatePickerFor(null);
                        setMenuFor(null);
                        useStore.getState().notify(
                          tpl.id === 'blank' ? '已恢复默认空白页面' : `新建页默认套用「${tpl.label}」`,
                        );
                      }}
                    >
                      {selected ? <FluentIcon icon={Checkmark24Regular} size={12} /> : <span style={{ width: 12 }} />}
                      <span>{tpl.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {section.lockHash ? (
              <>
                {unlockedIds.includes(section.id) && (
                  <button
                    className="menu-item"
                    onClick={() => { lockTarget(section.id); setMenuFor(null); }}
                  >
                    <FluentIcon icon={LockClosed24Regular} size={14} /> 立即锁定分节
                  </button>
                )}
                <button
                  className="menu-item"
                  onClick={() => { openLockPrompt({ kind: 'section', id: section.id, mode: 'clear' }); setMenuFor(null); }}
                >
                  <FluentIcon icon={LockOpen24Regular} size={14} /> 移除密码保护
                </button>
              </>
            ) : (
              <button
                className="menu-item"
                onClick={() => { openLockPrompt({ kind: 'section', id: section.id, mode: 'set' }); setMenuFor(null); }}
              >
                <FluentIcon icon={LockClosed24Regular} size={14} /> 设置密码锁
              </button>
            )}
            <div className="menu-divider" role="separator" />
            <ExportContextSubmenu
              scope="section"
              sectionId={section.id}
              onClose={() => { setMenuFor(null); setPaletteFor(null); setTemplatePickerFor(null); }}
            />
            <div className="menu-divider" role="separator" />
            <button
              className="menu-item danger"
              onClick={async () => {
                const target = section;
                setMenuFor(null);
                if (await confirmDialog({ title: '删除分节', message: `删除分节「${target.name}」及其所有页面？`, confirmLabel: '删除' })) {
                  deleteSection(target.id);
                }
              }}
            >
              <FluentIcon icon={Delete24Regular} size={14} /> 删除分节
            </button>
          </ContextMenu>
        );
      })()}
      {blankMenu && (
        <ContextMenu
          x={blankMenu.x}
          y={blankMenu.y}
          label="分节面板操作"
          onClose={() => setBlankMenu(null)}
        >
          <button
            className="menu-item"
            onClick={() => {
              createSection();
              setBlankMenu(null);
            }}
          >
            <FluentIcon icon={Add24Regular} size={14} /> 新建分节
          </button>
        </ContextMenu>
      )}
    </aside>
  );
}
