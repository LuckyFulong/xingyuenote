import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft24Regular,
  ArrowReset24Regular,
  BookOpen24Regular,
  Delete24Regular,
  DocumentText24Regular,
  FolderOpen24Regular,
  Search24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { blockToText } from '../../blocks';
import { BlockView } from '../blocks/BlockView';
import { CanvasInkLayer } from '../../desktop/canvas/CanvasInkLayer';
import { confirmDialog } from '../../shared/ui/ConfirmDialog';
import { isPageLocked } from '../../security';
import { formatFullDate, relativeTime } from '../../utils';
import { PAGE_TITLE_BAND } from '../../types';
import type { StructureTrashItem } from '../../types';
import '../../desktop/navigation/NavigationPanels.css';
import '../../desktop/canvas/CanvasToolbar.css';
import '../../shared/ui/Dialogs.css';

const KIND_LABELS: Record<StructureTrashItem['kind'], string> = {
  page: '页面',
  section: '分节',
  notebook: '笔记本',
};

function KindIcon({ kind }: { kind: StructureTrashItem['kind'] }) {
  if (kind === 'notebook') return <FluentIcon icon={BookOpen24Regular} size={14} />;
  if (kind === 'section') return <FluentIcon icon={FolderOpen24Regular} size={14} />;
  return <FluentIcon icon={DocumentText24Regular} size={14} />;
}

const NOOP_MOVE = () => {};
const NOOP_RESIZE = () => {};
const NOOP_RESIZE_HEIGHT = () => {};
const NOOP_RESIZE_CORNER = () => {};
const NOOP_INDICES: React.Dispatch<React.SetStateAction<number[]>> = () => {};
const EMPTY_INDICES: number[] = [];

export function TrashSidebarPanel() {
  const trashOpen = useStore((s) => s.trashOpen);
  const trashFocusId = useStore((s) => s.trashFocusId);
  const trash = useStore((s) => s.trash);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const restoreTrash = useStore((s) => s.restoreTrash);
  const restoreTrashMany = useStore((s) => s.restoreTrashMany);
  const purgeTrash = useStore((s) => s.purgeTrash);
  const purgeTrashMany = useStore((s) => s.purgeTrashMany);
  const emptyTrash = useStore((s) => s.emptyTrash);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'page' | 'section' | 'notebook'>('all');

  const structureTrash = useMemo(
    () => trash.filter((item): item is StructureTrashItem => 'title' in item),
    [trash],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return structureTrash.filter((item) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (!needle) return true;
      const bodyText = item.blocks.map(blockToText).join(' ');
      return `${KIND_LABELS[item.kind]} ${item.title} ${bodyText}`.toLowerCase().includes(needle);
    });
  }, [structureTrash, query, kindFilter]);

  const activeItem = filtered.find((item) => item.id === trashFocusId) ?? filtered[0] ?? null;
  const selectAllRef = useRef<HTMLInputElement>(null);

  const filteredIds = useMemo(() => filtered.map((item) => item.id), [filtered]);
  const selectedInFilteredCount = useMemo(
    () => filteredIds.reduce((count, id) => count + (selected.has(id) ? 1 : 0), 0),
    [filteredIds, selected],
  );
  const allFilteredSelected = filteredIds.length > 0 && selectedInFilteredCount === filteredIds.length;
  const someFilteredSelected = selectedInFilteredCount > 0 && !allFilteredSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someFilteredSelected;
    }
  }, [someFilteredSelected]);

  // Drop stale selected IDs when items are restored/purged
  useEffect(() => {
    const valid = new Set(structureTrash.map((item) => item.id));
    setSelected((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of current) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : current;
    });
  }, [structureTrash]);

  const toggleSelectAllFiltered = () => {
    setSelected((current) => {
      const next = new Set(current);
      if (allFilteredSelected) {
        for (const id of filteredIds) next.delete(id);
      } else {
        for (const id of filteredIds) next.add(id);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!trashOpen) return;
    setSelected(new Set());
    setQuery('');
    setKindFilter('all');
  }, [trashOpen]);

  useEffect(() => {
    if (!trashOpen) return;
    if (structureTrash.length === 0) return;
    if (!trashFocusId || !structureTrash.some((item) => item.id === trashFocusId)) {
      const first = filtered[0] ?? structureTrash[0];
      if (first) toggleTrash(true, first.id);
    }
  }, [trashOpen, trashFocusId, filtered, structureTrash, toggleTrash]);

  const toggleSelect = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <aside className="pages-panel trash-sidebar-panel" aria-label="回收站列表">
      <div className="panel-head">
        <span className="panel-title">回收站</span>
        <div className="panel-head-actions trash-sidebar-head-actions">
          {structureTrash.length > 0 && (
            <button
              type="button"
              className="btn compact danger trash-sidebar-empty-btn"
              aria-label="清空最近删除"
              title="清空回收站"
              onClick={async () => {
                if (await confirmDialog({ title: '清空最近删除', message: '彻底删除全部记录？此操作不可撤销。', confirmLabel: '全部删除' })) {
                  void emptyTrash();
                }
              }}
            >
              清空
            </button>
          )}
          <button
            type="button"
            className="icon-btn xs"
            data-dialog-close
            title="返回笔记"
            aria-label="关闭最近删除"
            onClick={() => toggleTrash(false)}
          >
            <FluentIcon icon={ArrowLeft24Regular} size={14} />
          </button>
        </div>
      </div>

      {structureTrash.length > 0 && (
        <div className="trash-sidebar-controls">
          <label className="trash-search trash-sidebar-search">
            <FluentIcon icon={Search24Regular} size={13} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索已删除内容…"
              aria-label="搜索最近删除"
            />
          </label>
          <div className="trash-kind-tabs trash-sidebar-tabs" role="group" aria-label="按类型筛选">
            {([
              ['all', '全部'],
              ['page', '页面'],
              ['section', '分节'],
              ['notebook', '笔记本'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={kindFilter === id}
                onClick={() => setKindFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
          {filtered.length > 0 && (
            <div className="trash-sidebar-select-all">
              <label className="trash-select-all-label">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  className="trash-check"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  aria-label={allFilteredSelected ? '取消全选当前列表' : '全选当前列表'}
                />
                <span>
                  {allFilteredSelected ? '取消全选' : '全选'}
                  {selected.size > 0
                    ? `（已选 ${selected.size} / 共 ${filtered.length}）`
                    : `（共 ${filtered.length} 项）`}
                </span>
              </label>
              {selected.size > 0 && (
                <button
                  type="button"
                  className="trash-clear-sel-btn"
                  onClick={() => setSelected(new Set())}
                >
                  清空选择
                </button>
              )}
            </div>
          )}
          {selected.size > 0 && (
            <div className="trash-sidebar-bulk">
              <button
                type="button"
                className="btn compact"
                onClick={() => { void restoreTrashMany([...selected]); setSelected(new Set()); }}
              >
                <FluentIcon icon={ArrowReset24Regular} size={12} /> 恢复（{selected.size}）
              </button>
              <button
                type="button"
                className="btn compact danger"
                onClick={async () => {
                  if (await confirmDialog({ title: '彻底删除', message: `彻底删除所选 ${selected.size} 项？此操作不可撤销。`, confirmLabel: '彻底删除' })) {
                    void purgeTrashMany([...selected]);
                    setSelected(new Set());
                  }
                }}
              >
                <FluentIcon icon={Delete24Regular} size={12} /> 删除
              </button>
            </div>
          )}
        </div>
      )}

      <div className="panel-scroll trash-sidebar-list" role="list" aria-label="已删除笔记列表">
        {structureTrash.length === 0 ? (
          <p className="panel-empty">回收站是空的。</p>
        ) : filtered.length === 0 ? (
          <p className="panel-empty">没有匹配的删除记录。</p>
        ) : (
          filtered.map((item) => {
            const label = `${KIND_LABELS[item.kind]}：${item.title || '未命名'}`;
            const isActive = activeItem?.id === item.id;
            return (
              <div
                role="listitem"
                key={item.id}
                className={`trash-sidebar-row ${selected.has(item.id) ? 'is-selected' : ''} ${isActive ? 'is-active' : ''}`}
                onClick={() => toggleTrash(true, item.id)}
              >
                <input
                  type="checkbox"
                  className="trash-check"
                  checked={selected.has(item.id)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggleSelect(item.id)}
                  aria-label={`选择：${label}`}
                />
                <span className={`trash-sidebar-icon is-${item.kind}`}>
                  <KindIcon kind={item.kind} />
                </span>
                <div className="trash-sidebar-body">
                  <div className="trash-sidebar-title" title={item.title || '未命名'}>
                    {item.kind !== 'page' && <span className="trash-kind-pill">{KIND_LABELS[item.kind]}</span>}
                    <span>{item.title || '未命名'}</span>
                  </div>
                  <div className="trash-meta">
                    {item.kind === 'notebook'
                      ? `${item.sections.length} 分节 · ${item.pages.length} 页 · `
                      : item.kind === 'section'
                        ? `${item.pages.length} 页 · `
                        : item.pages.length > 1
                          ? `含 ${item.pages.length - 1} 子页 · `
                          : ''}
                    {relativeTime(item.deletedAt)}
                  </div>
                </div>
                <div className="trash-sidebar-row-actions">
                  <button
                    type="button"
                    className="icon-btn xs"
                    title={`恢复：${label}`}
                    aria-label={`恢复：${label}`}
                    onClick={(e) => { e.stopPropagation(); void restoreTrash(item.id); }}
                  >
                    <FluentIcon icon={ArrowReset24Regular} size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn xs"
                    title="彻底删除"
                    aria-label={`彻底删除：${label}`}
                    onClick={async (e) => {
                      e.stopPropagation();
                      if (await confirmDialog({ title: '彻底删除', message: '彻底删除此记录？此操作不可撤销。', confirmLabel: '彻底删除' })) {
                        void purgeTrash(item.id);
                      }
                    }}
                  >
                    <FluentIcon icon={Delete24Regular} size={13} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

export function TrashDialog() {
  const open = useStore((s) => s.trashOpen);
  const trashFocusId = useStore((s) => s.trashFocusId);
  const trash = useStore((s) => s.trash);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const paper = useStore((s) => s.paper);
  const zoom = useStore((s) => s.zoom);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const restoreTrash = useStore((s) => s.restoreTrash);
  const purgeTrash = useStore((s) => s.purgeTrash);

  const [activeSubPageId, setActiveSubPageId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 900, height: 700 });

  const structureTrash = useMemo(
    () => trash.filter((item): item is StructureTrashItem => 'title' in item),
    [trash],
  );

  const activeItem = structureTrash.find((item) => item.id === trashFocusId) ?? structureTrash[0] ?? null;

  useEffect(() => {
    setActiveSubPageId(activeItem?.pages[0]?.id ?? null);
  }, [activeItem?.id]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !open) return;
    const update = () => setViewport({ width: el.clientWidth || 900, height: el.clientHeight || 700 });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, activeItem?.id]);

  const activePage = activeItem
    ? (activeItem.pages.find((pg) => pg.id === activeSubPageId) ?? activeItem.pages[0] ?? null)
    : null;
  const activeSection = activeItem && activePage
    ? activeItem.sections.find((s) => s.id === activePage.sectionId)
    : undefined;
  const locked = activePage ? isPageLocked(activePage, activeSection, unlockedIds) : false;

  const pageBlocks = useMemo(() => {
    if (!activeItem || !activePage || locked) return [];
    return activeItem.blocks
      .filter((b) => b.pageId === activePage.id)
      .sort((a, b) => a.z - b.z);
  }, [activeItem, activePage, locked]);

  const canvasSize = useMemo(() => {
    let maxRight = 760;
    let maxBottom = 700;
    for (const b of pageBlocks) {
      maxRight = Math.max(maxRight, b.x + b.width + 80);
      maxBottom = Math.max(maxBottom, b.y + (b.height ?? 160) + 120);
    }
    const scaleZoom = zoom > 0 ? zoom : 1;
    return {
      width: Math.max(760, scaleZoom < 1 ? viewport.width / scaleZoom : viewport.width, maxRight),
      height: Math.max(maxBottom, scaleZoom < 1 ? viewport.height / scaleZoom : viewport.height),
    };
  }, [pageBlocks, viewport.width, viewport.height, zoom]);

  if (!open) return null;

  return (
    <section className="trash-view trash-dialog trash-canvas-view" aria-labelledby="trash-dialog-title">
      <h2 id="trash-dialog-title" className="sr-only">笔记本回收站</h2>
      {!activeItem ? (
        <div className="trash-view-empty">
          <FluentIcon icon={Delete24Regular} size={36} />
          <p>回收站是空的</p>
          <span>删除的笔记本、分节与页面会集中显示在左侧列表中，点击即可预览完整内容。</span>
        </div>
      ) : (
        <>
          <div className="trash-canvas-banner" role="region" aria-label="已删除笔记操作栏">
            <div className="trash-canvas-banner-info">
              <span className="trash-kind-pill">{KIND_LABELS[activeItem.kind]}</span>
              <span className="trash-canvas-banner-time">
                删除于 {new Date(activeItem.deletedAt).toLocaleString()}（{relativeTime(activeItem.deletedAt)}）
              </span>
            </div>
            <div className="trash-canvas-banner-actions">
              <button
                type="button"
                className="btn compact primary"
                onClick={() => void restoreTrash(activeItem.id)}
              >
                <FluentIcon icon={ArrowReset24Regular} size={13} /> 恢复此{KIND_LABELS[activeItem.kind]}
              </button>
              <button
                type="button"
                className="btn compact danger"
                onClick={async () => {
                  if (await confirmDialog({ title: '彻底删除', message: '彻底删除此记录？此操作不可撤销。', confirmLabel: '彻底删除' })) {
                    void purgeTrash(activeItem.id);
                  }
                }}
              >
                <FluentIcon icon={Delete24Regular} size={13} /> 彻底删除
              </button>
              <button
                type="button"
                className="btn compact"
                data-dialog-close
                onClick={() => toggleTrash(false)}
              >
                <FluentIcon icon={ArrowLeft24Regular} size={13} /> 返回笔记
              </button>
            </div>
          </div>

          {activeItem.pages.length > 1 && (
            <div className="trash-canvas-subpages" role="tablist" aria-label="包含的页面">
              {activeItem.pages.map((pg) => (
                <button
                  key={pg.id}
                  type="button"
                  role="tab"
                  aria-selected={pg.id === activePage?.id}
                  className={pg.id === activePage?.id ? 'is-active' : ''}
                  onClick={() => setActiveSubPageId(pg.id)}
                >
                  {pg.title || '未命名页面'}
                </button>
              ))}
            </div>
          )}

          {!activePage ? (
            <div className="trash-view-empty">
              <p>该{KIND_LABELS[activeItem.kind]}没有包含页面</p>
            </div>
          ) : locked ? (
            <div className="trash-view-empty">
              <p>🔒 受密码保护内容</p>
              <span>请先恢复此{KIND_LABELS[activeItem.kind]}后再解锁查看完整内容。</span>
            </div>
          ) : (
            <div className="canvas-scroll trash-canvas-scroll" ref={scrollRef}>
              <div
                className="canvas-zoomer"
                style={{
                  width: canvasSize.width * zoom,
                  height: canvasSize.height * zoom,
                }}
              >
                <div
                  className="canvas-surface is-history-readonly"
                  data-paper={paper}
                  style={{
                    width: canvasSize.width,
                    minHeight: canvasSize.height,
                    zoom,
                  }}
                  onBeforeInputCapture={(e) => e.preventDefault()}
                  onPasteCapture={(e) => e.preventDefault()}
                >
                  <div className="page-title-band" contentEditable={false}>
                    <input
                      className="page-title-input"
                      aria-label="已删除页面标题"
                      value={activePage.title || '未命名页面'}
                      readOnly
                      spellCheck={false}
                    />
                    <div className="page-title-details">
                      <span className="page-title-meta">
                        {formatFullDate(activePage.createdAt)}
                      </span>
                    </div>
                    <div className="page-title-rule" />
                  </div>

                  {pageBlocks.map((block) => (
                    <BlockView
                      key={`${activeItem.id}:${activePage.id}:${block.id}`}
                      block={block}
                      selected={false}
                      soloSelected={false}
                      showResize={false}
                      onStartMove={NOOP_MOVE}
                      onStartResize={NOOP_RESIZE}
                      onStartResizeHeight={NOOP_RESIZE_HEIGHT}
                      onStartResizeCorner={NOOP_RESIZE_CORNER}
                    />
                  ))}

                  <CanvasInkLayer
                    page={activePage}
                    blocks={pageBlocks}
                    canvasWidth={canvasSize.width}
                    canvasHeight={canvasSize.height}
                    inlineHistoryActive={true}
                    historyOverlayStrokes={activePage.overlayStrokes}
                    pageLocked={false}
                    selectedIndices={EMPTY_INDICES}
                    onSelectIndices={NOOP_INDICES}
                  />

                  <div style={{ height: PAGE_TITLE_BAND }} aria-hidden="true" />
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
