import { useEffect, useRef, useState } from 'react';
import { ExportContextSubmenu } from './ExportContextSubmenu';
import {
  Add24Regular,
  Checkmark24Regular,
  ChevronDown24Regular,
  Delete24Regular,
  Edit24Regular,
  MoreHorizontal24Regular,
  Notebook24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { Popover } from '../../shared/ui/Popover';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { confirmDialog, promptDialog } from '../../shared/ui/ConfirmDialog';
import './NavigationPanels.css';
import type { Notebook as NotebookType } from '../../types';

export function NotebookPicker() {
  const notebooks = useStore((s) => s.notebooks);
  const currentNotebookId = useStore((s) => s.currentNotebookId);
  const selectNotebook = useStore((s) => s.selectNotebook);
  const createNotebook = useStore((s) => s.createNotebook);
  const renameNotebook = useStore((s) => s.renameNotebook);
  const deleteNotebook = useStore((s) => s.deleteNotebook);
  const notebook = notebooks.find((item) => item.id === currentNotebookId);
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{ notebook: NotebookType; x: number; y: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      (list.current?.querySelector<HTMLButtonElement>('[aria-current]') ?? list.current?.querySelector('button'))?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  return (
    <nav className="notebook-picker" aria-label="笔记本导航">
      <button
        ref={trigger}
        type="button"
        className="notebook-picker-trigger"
        title={notebook?.name ?? '笔记本'}
        aria-label={notebook ? `切换笔记本：${notebook.name}` : '选择笔记本'}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <FluentIcon icon={Notebook24Regular} size={17} style={{ color: notebook?.color }} />
        <span>{notebook?.name ?? '笔记本'}</span>
        <FluentIcon icon={ChevronDown24Regular} size={13} />
      </button>
      {open && (
        <Popover anchorRef={trigger} onClose={close}>
          <div ref={list} className="notebook-picker-list" role="group" aria-label="笔记本">
            {notebooks.map((item) => (
              <div className="notebook-picker-row" key={item.id}>
                <button
                  type="button"
                  className="notebook-picker-option"
                  aria-current={item.id === currentNotebookId ? 'true' : undefined}
                  onClick={() => { if (item.id !== currentNotebookId) selectNotebook(item.id); close(); }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setMenu({ notebook: item, x: event.clientX, y: event.clientY });
                  }}
                >
                  <FluentIcon icon={Notebook24Regular} size={16} style={{ color: item.color }} />
                  <span>{item.name}</span>
                  {item.id === currentNotebookId && <FluentIcon icon={Checkmark24Regular} size={15} />}
                </button>
                <button
                  type="button"
                  className="notebook-picker-more"
                  title="笔记本操作"
                  aria-label={`“${item.name}”操作`}
                  aria-haspopup="menu"
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setMenu({ notebook: item, x: rect.left, y: rect.bottom + 4 });
                  }}
                >
                  <FluentIcon icon={MoreHorizontal24Regular} size={14} />
                </button>
              </div>
            ))}
            <button type="button" className="notebook-picker-option notebook-picker-add" onClick={() => { createNotebook(); close(); }}>
              <FluentIcon icon={Add24Regular} size={16} /> <span>新建笔记本</span>
            </button>
          </div>
        </Popover>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="笔记本操作"
          className="notebook-menu"
          onClose={() => setMenu(null)}
        >
          <button
            className="menu-item"
            onClick={async () => {
              const target = menu.notebook;
              setMenu(null);
              setOpen(false);
              const name = await promptDialog({ title: '重命名笔记本', defaultValue: target.name });
              if (name?.trim()) renameNotebook(target.id, name.trim());
            }}
          >
            <FluentIcon icon={Edit24Regular} size={14} /> 重命名
          </button>
          <ExportContextSubmenu
            scope="notebook"
            notebookId={menu.notebook.id}
            onClose={() => { setMenu(null); setOpen(false); }}
          />
          <div className="menu-divider" role="separator" />
          <button
            className="menu-item danger"
            onClick={async () => {
              const target = menu.notebook;
              setMenu(null);
              setOpen(false);
              if (await confirmDialog({ title: '删除笔记本', message: `删除笔记本「${target.name}」？其中的页面会进入回收站。`, confirmLabel: '删除' })) {
                deleteNotebook(target.id);
              }
            }}
          >
            <FluentIcon icon={Delete24Regular} size={14} /> 删除笔记本
          </button>
        </ContextMenu>
      )}
    </nav>
  );
}
