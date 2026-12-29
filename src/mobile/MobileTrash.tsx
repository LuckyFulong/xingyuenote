import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowReset24Regular,
  BookOpen24Regular,
  CheckmarkCircle24Filled,
  ChevronLeft24Regular,
  Circle24Regular,
  Delete24Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  FolderOpen24Regular,
  LockClosed24Regular,
  Search24Regular,
  Warning24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { confirmDialog } from '../shared/ui/ConfirmDialog';
import { blockToText, countNoteCharacters } from '../blocks';
import { isPageLocked } from '../security';
import { useStore } from '../store';
import { relativeTime } from '../utils';
import { renderInkStrokeElement } from '../features/blocks/InkBlock';
import { strokesBoundingBox } from '../inkGeometry';
import { compareMobileBlocks } from './mobileFlow';
import { HistoryBlock, useHistoryAssetImages } from './MobileVersionHistory';
import type { StructureTrashItem } from '../types';
import './MobileTrash.css';

const KIND_LABELS: Record<StructureTrashItem['kind'], string> = {
  page: '页面',
  section: '分节',
  notebook: '笔记本',
};

function TrashKindIcon({ kind }: { kind: StructureTrashItem['kind'] }) {
  if (kind === 'notebook') return <FluentIcon icon={BookOpen24Regular} size={18} />;
  if (kind === 'section') return <FluentIcon icon={FolderOpen24Regular} size={18} />;
  return <FluentIcon icon={DocumentText24Regular} size={18} />;
}

function formatFullDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatTrashNoteDate(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const isToday =
    d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
  if (isToday) return `今天 ${time}`;
  const mmdd = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (d.getFullYear() === now.getFullYear()) return `${mmdd} ${time}`;
  return `${d.getFullYear()}-${mmdd} ${time}`;
}

function buildOverlayView(strokes?: import('../types').InkStroke[]) {
  if (!strokes?.length) return null;
  const box = strokesBoundingBox(strokes, strokes.map((_, idx) => idx));
  if (!box) return null;
  const pad = 16;
  return {
    viewBox: `${Math.max(0, Math.floor(box.x - pad))} ${Math.max(0, Math.floor(box.y - pad))} ${Math.max(120, Math.ceil(box.w + pad * 2))} ${Math.max(80, Math.ceil(box.h + pad * 2))}`,
    strokes,
  };
}

export function MobileTrash() {
  const open = useStore((s) => s.trashOpen);
  const trashFocusId = useStore((s) => s.trashFocusId);
  const trash = useStore((s) => s.trash);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const toggleTrash = useStore((s) => s.toggleTrash);
  const restoreTrash = useStore((s) => s.restoreTrash);
  const restoreTrashMany = useStore((s) => s.restoreTrashMany);
  const purgeTrash = useStore((s) => s.purgeTrash);
  const purgeTrashMany = useStore((s) => s.purgeTrashMany);
  const emptyTrash = useStore((s) => s.emptyTrash);

  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'page' | 'section' | 'notebook'>('all');
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [previewPageId, setPreviewPageId] = useState<string | null>(null);

  const noteReaderRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);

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

  const previewItem = useMemo(
    () => (previewId ? structureTrash.find((item) => item.id === previewId) ?? null : null),
    [structureTrash, previewId],
  );
  const activePreviewPage = useMemo(() => {
    if (!previewItem) return null;
    if (previewPageId) return previewItem.pages.find((p) => p.id === previewPageId) ?? null;
    if (previewItem.kind === 'page') return previewItem.pages.find((p) => p.id === previewItem.rootId) ?? previewItem.pages[0] ?? null;
    return null;
  }, [previewItem, previewPageId]);

  useHistoryAssetImages(noteReaderRef, activePreviewPage ? `${previewItem?.id}:${activePreviewPage.id}` : null, false);

  const allSelected = filtered.length > 0 && filtered.every((item) => selected.has(item.id));

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setKindFilter('all');
    setSelectMode(false);
    setSelected(new Set());
    setPreviewId(trashFocusId ?? null);
    const focusItem = trashFocusId ? structureTrash.find((item) => item.id === trashFocusId) : null;
    setPreviewPageId(focusItem?.kind === 'page' ? (focusItem.pages.find((p) => p.id === focusItem.rootId)?.id ?? focusItem.pages[0]?.id ?? null) : null);
  }, [open, trashFocusId]);

  useEffect(() => {
    if (!open) return;
    const onBack = (event: Event) => {
      if (document.querySelector('.confirm-dialog')) return;
      if (previewItem && previewItem.kind !== 'page' && previewPageId) {
        event.preventDefault();
        setPreviewPageId(null);
        return;
      }
      if (previewId) {
        event.preventDefault();
        setPreviewId(null);
        setPreviewPageId(null);
        return;
      }
      if (selectMode) {
        event.preventDefault();
        setSelectMode(false);
        setSelected(new Set());
        return;
      }
      event.preventDefault();
      toggleTrash(false);
    };
    document.addEventListener('backbutton', onBack);
    return () => document.removeEventListener('backbutton', onBack);
  }, [open, previewItem, previewPageId, previewId, selectMode, toggleTrash]);

  useEffect(() => () => {
    if (longPressTimerRef.current !== null) window.clearTimeout(longPressTimerRef.current);
  }, []);

  if (!open) return null;

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  };

  const startLongPress = (id: string, x: number, y: number) => {
    cancelLongPress();
    pressOriginRef.current = { x, y };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      suppressClickRef.current = true;
      setSelectMode(true);
      setSelected((prev) => {
        const next = new Set(prev);
        next.add(id);
        return next;
      });
    }, 440);
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (next.size === 0) setSelectMode(false);
      return next;
    });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelected(new Set());
  };

  if (previewItem && activePreviewPage) {
    const sec = previewItem.sections.find((s) => s.id === activePreviewPage.sectionId);
    const locked = isPageLocked(activePreviewPage, sec, unlockedIds);
    const noteBlocks = locked
      ? []
      : previewItem.blocks
          .filter((b) => b.pageId === activePreviewPage.id)
          .slice()
          .sort(compareMobileBlocks);
    const wordCount = locked ? null : countNoteCharacters(noteBlocks);
    const overlayPreview = locked ? null : buildOverlayView(activePreviewPage.overlayStrokes);

    const handleBackFromReader = () => {
      if (previewItem.kind !== 'page') {
        setPreviewPageId(null);
      } else {
        setPreviewId(null);
        setPreviewPageId(null);
      }
    };

    return (
      <section className="mobile-trash-note-stage" aria-label="回收站笔记只读预览">
        <header className="mobile-trash-note-header">
          <button
            type="button"
            className="mobile-circle-btn"
            aria-label={previewItem.kind !== 'page' ? '返回上级预览' : '返回回收站列表'}
            onClick={handleBackFromReader}
          >
            <FluentIcon icon={ChevronLeft24Regular} size={21} />
          </button>
          <span className="mobile-trash-readonly-pill">
            <FluentIcon icon={Delete24Regular} size={14} />
            回收站 · 只读预览
          </span>
        </header>

        <div ref={noteReaderRef} className="mobile-trash-note-scroll">
          <div className="mobile-trash-warning-banner" role="status">
            <FluentIcon icon={Warning24Regular} size={17} />
            <div>
              <strong>此笔记位于回收站中（不可编辑）</strong>
              <span>删除于 {formatFullDateTime(previewItem.deletedAt)} · 恢复后可继续编辑</span>
            </div>
          </div>

          <div className="mobile-page-header">
            <h1 className="mobile-trash-note-title">{activePreviewPage.title || '未命名页面'}</h1>
            <div className="mobile-page-meta-row">
              <time dateTime={new Date(activePreviewPage.createdAt).toISOString()}>
                {formatTrashNoteDate(activePreviewPage.createdAt)}
              </time>
              {wordCount !== null && <span className="mobile-page-word-count">共 {wordCount} 字</span>}
              {sec && (
                <span
                  className="mobile-trash-note-sec-pill"
                  style={sec.color ? {
                    color: sec.color,
                    backgroundColor: `color-mix(in oklab, ${sec.color} 12%, transparent)`,
                  } : undefined}
                >
                  {sec.name}
                </span>
              )}
            </div>
          </div>

          {locked ? (
            <div className="mobile-locked-panel">
              <div className="mobile-locked-badge" aria-hidden="true">
                <FluentIcon icon={LockClosed24Regular} size={26} />
              </div>
              <p className="mobile-locked-title">此笔记已密码锁定</p>
              <p className="mobile-locked-hint">请先从回收站恢复此{KIND_LABELS[previewItem.kind]}，再输入密码解锁查看</p>
            </div>
          ) : (
            <div className="mobile-trash-note-body">
              {overlayPreview && (
                <div className="mobile-history-overlay-card">
                  <span>页面手写标注（共 {overlayPreview.strokes.length} 笔）</span>
                  <svg viewBox={overlayPreview.viewBox} preserveAspectRatio="xMidYMid meet">
                    {overlayPreview.strokes.map((stroke, idx) => renderInkStrokeElement(stroke, idx))}
                  </svg>
                </div>
              )}
              {noteBlocks.length === 0 && !overlayPreview ? (
                <p className="mobile-trash-note-blank">（此页面暂无正文内容）</p>
              ) : (
                <div className="mobile-flow-blocks">
                  {noteBlocks.map((block) => (
                    <HistoryBlock key={block.id} block={block} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mobile-trash-bottom-bar">
          <button
            type="button"
            className="mobile-trash-action-btn is-primary"
            onClick={async () => {
              const id = previewItem.id;
              setPreviewId(null);
              setPreviewPageId(null);
              await restoreTrash(id);
            }}
          >
            <FluentIcon icon={ArrowReset24Regular} size={18} />
            <span>恢复此{KIND_LABELS[previewItem.kind]}</span>
          </button>
          <button
            type="button"
            className="mobile-trash-action-btn is-danger"
            onClick={async () => {
              const ok = await confirmDialog({
                title: '彻底删除',
                message: `彻底删除“${previewItem.title || '未命名'}”？此操作不可撤销。`,
                confirmLabel: '彻底删除',
              });
              if (!ok) return;
              const id = previewItem.id;
              setPreviewId(null);
              setPreviewPageId(null);
              await purgeTrash(id);
            }}
          >
            <FluentIcon icon={Delete24Regular} size={18} />
            <span>彻底删除</span>
          </button>
        </div>
      </section>
    );
  }

  if (previewItem) {
    return (
      <section className="mobile-trash-screen" aria-label="删除项详情预览">
        <header className="mobile-trash-header">
          <button
            type="button"
            className="mobile-circle-btn"
            aria-label="返回回收站列表"
            onClick={() => {
              setPreviewId(null);
              setPreviewPageId(null);
            }}
          >
            <FluentIcon icon={ChevronLeft24Regular} size={21} />
          </button>
          <div className="mobile-trash-header-title">
            <h1>{previewItem.title || '未命名'}</h1>
            <span>{KIND_LABELS[previewItem.kind]} · 删除于 {formatFullDateTime(previewItem.deletedAt)}</span>
          </div>
        </header>

        <div className="mobile-trash-preview-scroll">
          <div className="mobile-trash-warning-banner" role="status">
            <FluentIcon icon={Warning24Regular} size={17} />
            <div>
              <strong>回收站只读目录</strong>
              <span>点击下方任意笔记可进入完整只读阅读视图</span>
            </div>
          </div>

          {previewItem.sections.length > 0 && (
            <div className="mobile-trash-preview-card">
              <div className="mobile-trash-preview-card-label">包含分节（{previewItem.sections.length}）</div>
              <div className="mobile-trash-chip-list">
                {previewItem.sections.map((sec) => (
                  <span key={sec.id} className="mobile-trash-sec-chip">
                    <i style={{ background: sec.color || 'var(--f2-accent)' }} />
                    {sec.name}
                  </span>
                ))}
              </div>
            </div>
          )}

          {previewItem.pages.map((pg) => {
            const sec = previewItem.sections.find((s) => s.id === pg.sectionId);
            const locked = isPageLocked(pg, sec, unlockedIds);
            const pgBlocks = previewItem.blocks
              .filter((b) => b.pageId === pg.id)
              .sort((a, b) => a.y - b.y || a.x - b.x);
            const snippetText = locked ? '受密码保护内容，恢复后解锁查看' : (pgBlocks.map(blockToText).filter(Boolean).join(' ') || '（空白页面）');
            return (
              <button
                key={pg.id}
                type="button"
                className="mobile-trash-preview-card is-clickable"
                onClick={() => setPreviewPageId(pg.id)}
              >
                <div className="mobile-trash-card-title-row">
                  <span className="mobile-trash-kind-badge">{sec?.name ?? '页面'}</span>
                  <h2 className="mobile-trash-preview-page-title">{pg.title || '未命名页面'}</h2>
                  {locked && <FluentIcon icon={LockClosed24Regular} size={14} className="mobile-trash-lock" />}
                </div>
                <p className="mobile-trash-preview-snippet">{snippetText}</p>
              </button>
            );
          })}
        </div>

        <div className="mobile-trash-bottom-bar">
          <button
            type="button"
            className="mobile-trash-action-btn is-primary"
            onClick={async () => {
              const id = previewItem.id;
              setPreviewId(null);
              setPreviewPageId(null);
              await restoreTrash(id);
            }}
          >
            <FluentIcon icon={ArrowReset24Regular} size={18} />
            <span>恢复此{KIND_LABELS[previewItem.kind]}</span>
          </button>
          <button
            type="button"
            className="mobile-trash-action-btn is-danger"
            onClick={async () => {
              const ok = await confirmDialog({
                title: '彻底删除',
                message: `彻底删除“${previewItem.title || '未命名'}”？此操作不可撤销。`,
                confirmLabel: '彻底删除',
              });
              if (!ok) return;
              const id = previewItem.id;
              setPreviewId(null);
              setPreviewPageId(null);
              await purgeTrash(id);
            }}
          >
            <FluentIcon icon={Delete24Regular} size={18} />
            <span>彻底删除</span>
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="mobile-trash-screen" aria-label="笔记本回收站">
      {selectMode ? (
        <header className="mobile-trash-header is-select">
          <button
            type="button"
            className="mobile-trash-text-btn"
            onClick={exitSelectMode}
          >
            取消
          </button>
          <div className="mobile-trash-select-title">已选 {selected.size} 项</div>
          <button
            type="button"
            className="mobile-trash-text-btn is-accent"
            onClick={() => {
              setSelected(allSelected ? new Set() : new Set(filtered.map((item) => item.id)));
            }}
          >
            {allSelected ? '全不选' : '全选'}
          </button>
        </header>
      ) : (
        <header className="mobile-trash-header">
          <button
            type="button"
            className="mobile-circle-btn"
            aria-label="返回笔记列表"
            onClick={() => toggleTrash(false)}
          >
            <FluentIcon icon={ChevronLeft24Regular} size={21} />
          </button>
          <div className="mobile-trash-header-title">
            <h1>笔记本回收站</h1>
            <span>
              {structureTrash.length > 0
                ? `共 ${structureTrash.length} 项 · 长按可多选，点击可预览`
                : '删除的笔记本、分节与页面会保存在这里'}
            </span>
          </div>
          {structureTrash.length > 0 && (
            <button
              type="button"
              className="mobile-trash-text-btn is-danger"
              aria-label="清空回收站"
              onClick={async () => {
                if (
                  await confirmDialog({
                    title: '清空回收站',
                    message: '彻底删除回收站中的全部记录？此操作不可撤销。',
                    confirmLabel: '全部删除',
                  })
                ) {
                  emptyTrash();
                }
              }}
            >
              清空
            </button>
          )}
        </header>
      )}

      {structureTrash.length === 0 ? (
        <div className="mobile-trash-empty">
          <div className="mobile-trash-empty-icon">
            <FluentIcon icon={Delete24Regular} size={34} />
          </div>
          <p>回收站是空的</p>
          <span>删除的笔记本、分节与页面会集中保留在这里，支持预览或恢复。</span>
        </div>
      ) : (
        <>
          <div className="mobile-trash-controls">
            <label className="mobile-trash-search-box">
              <FluentIcon icon={Search24Regular} size={17} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索已删除的页面、分节或关键词…"
                aria-label="搜索回收站"
              />
              {query && (
                <button
                  type="button"
                  className="mobile-trash-clear-btn"
                  aria-label="清空搜索"
                  onClick={() => setQuery('')}
                >
                  <FluentIcon icon={Dismiss24Regular} size={15} />
                </button>
              )}
            </label>

            <div className="mobile-trash-filter-row" role="tablist" aria-label="按类型筛选">
              {([
                ['all', '全部'],
                ['page', '页面'],
                ['section', '分节'],
                ['notebook', '笔记本'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={kindFilter === id}
                  className={`mobile-trash-filter-pill ${kindFilter === id ? 'is-active' : ''}`}
                  onClick={() => setKindFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="mobile-trash-list-scroll" role="list" aria-label="已删除笔记列表">
            {filtered.length === 0 ? (
              <div className="mobile-trash-no-match">没有匹配的删除记录</div>
            ) : (
              filtered.map((item) => {
                const isSelected = selected.has(item.id);
                const subMeta = item.kind === 'notebook'
                  ? `${item.sections.length} 个分节 · ${item.pages.length} 页`
                  : item.kind === 'section'
                    ? `${item.pages.length} 页`
                    : item.pages.length > 1
                      ? `含 ${item.pages.length - 1} 个子页面`
                      : '';
                const secById = new Map(item.sections.map((s) => [s.id, s]));
                const hasLocked = item.pages.some((p) => isPageLocked(p, secById.get(p.sectionId), unlockedIds));

                return (
                  <button
                    key={item.id}
                    type="button"
                    role="listitem"
                    className={`mobile-trash-card ${isSelected ? 'is-selected' : ''}`}
                    onPointerDown={(event) => {
                      if (selectMode) return;
                      startLongPress(item.id, event.clientX, event.clientY);
                    }}
                    onPointerMove={(event) => {
                      const origin = pressOriginRef.current;
                      if (!origin) return;
                      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 8) {
                        cancelLongPress();
                      }
                    }}
                    onPointerUp={cancelLongPress}
                    onPointerCancel={cancelLongPress}
                    onContextMenu={(event) => event.preventDefault()}
                    onClick={() => {
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false;
                        return;
                      }
                      if (selectMode) {
                        toggleSelect(item.id);
                      } else {
                        setPreviewId(item.id);
                        setPreviewPageId(item.kind === 'page' ? (item.pages.find((p) => p.id === item.rootId)?.id ?? item.pages[0]?.id ?? null) : null);
                      }
                    }}
                  >
                    {selectMode ? (
                      <span className={`mobile-trash-check ${isSelected ? 'is-checked' : ''}`}>
                        <FluentIcon icon={isSelected ? CheckmarkCircle24Filled : Circle24Regular} size={22} />
                      </span>
                    ) : (
                      <span className={`mobile-trash-kind-icon is-${item.kind}`}>
                        <TrashKindIcon kind={item.kind} />
                      </span>
                    )}
                    <div className="mobile-trash-card-body">
                      <div className="mobile-trash-card-title-row">
                        <span className="mobile-trash-kind-badge">{KIND_LABELS[item.kind]}</span>
                        <span className="mobile-trash-card-title">{item.title || '未命名'}</span>
                        {hasLocked && <FluentIcon icon={LockClosed24Regular} size={13} className="mobile-trash-lock" />}
                      </div>
                      <div className="mobile-trash-card-meta">
                        {subMeta ? `${subMeta} · ` : ''}
                        {relativeTime(item.deletedAt)}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {selectMode && (
            <div className="mobile-trash-bottom-bar">
              <button
                type="button"
                className="mobile-trash-action-btn is-primary"
                disabled={selected.size === 0}
                onClick={async () => {
                  await restoreTrashMany([...selected]);
                  exitSelectMode();
                }}
              >
                <FluentIcon icon={ArrowReset24Regular} size={18} />
                <span>恢复 ({selected.size})</span>
              </button>
              <button
                type="button"
                className="mobile-trash-action-btn is-danger"
                disabled={selected.size === 0}
                onClick={async () => {
                  if (
                    await confirmDialog({
                      title: '彻底删除',
                      message: `彻底删除所选 ${selected.size} 项？此操作不可撤销。`,
                      confirmLabel: '彻底删除',
                    })
                  ) {
                    await purgeTrashMany([...selected]);
                    exitSelectMode();
                  }
                }}
              >
                <FluentIcon icon={Delete24Regular} size={18} />
                <span>彻底删除</span>
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
