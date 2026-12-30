import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import {
  ArrowReset24Regular,
  Attach24Regular,
  BranchCompare24Regular,
  Checkmark24Regular,
  ChevronLeft24Regular,
  Clock24Regular,
  Copy24Regular,
  Delete24Regular,
  LockClosed24Regular,
  Warning24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../shared/ui/FluentIcon';
import { useStore } from '../store';
import { acquireAssetPreviewUrl, formatFileSize, releaseAssetPreviewUrl } from '../assets';
import { htmlToText, sanitizeHtml } from '../editor';
import { renderInkStrokeElement } from '../features/blocks/InkBlock';
import { confirmDialog } from '../shared/ui/ConfirmDialog';
import { strokesBoundingBox } from '../inkGeometry';
import { formatFullDate } from '../utils';
import { computeHistoryDiff, historyPlainLines } from '../historyText';
import type { PageRevision } from '../pageRevisions';
import { useDialogFocusTrap } from './MobileDrawer';
import { compareMobileBlocks } from './mobileFlow';
import type { Block, TableData } from '../types';

interface MobileVersionHistoryProps {
  pageId: string;
  onRetry: () => void;
}

const HISTORY_IMAGE_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * Stored rich text keeps inline images as data-asset-id without a src. The
 * shared sanitizer drops src-less images, so give them a temporary transparent
 * source first; useHistoryAssetImages replaces it with the real blob URL.
 */
function sanitizeHistoryHtml(html: string): string {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') return sanitizeHtml(html);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('img[data-asset-id]').forEach((img) => {
    const src = img.getAttribute('src') ?? '';
    if (!/^(?:https?:|blob:|data:image\/)/i.test(src)) img.setAttribute('src', HISTORY_IMAGE_PLACEHOLDER);
  });
  return sanitizeHtml(doc.body.innerHTML);
}

function formatHistoryStamp(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${time}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

function revisionSnippet(revision: PageRevision): string {
  const title = revision.snapshot.page.title.trim();
  const joined = historyPlainLines(revision.snapshot.blocks).map((item) => item.trim()).filter(Boolean).join(' · ');
  const withoutTitle = title && joined.startsWith(title)
    ? joined.slice(title.length).replace(/^[\s·]+/, '')
    : joined;
  const line = withoutTitle || title || '空白版本';
  return line.length > 34 ? `${line.slice(0, 34)}…` : line;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Fall back for WebViews without a usable async clipboard. */
  }
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
  document.body.appendChild(area);
  area.focus();
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  return copied;
}

/** Resolve image asset IDs inside read-only snapshot HTML without touching live blocks. */
export function useHistoryAssetImages(rootRef: RefObject<HTMLElement | null>, revisionId: string | null, diffMode: boolean) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let alive = true;
    const acquired = new Set<string>();
    const ids = new Set<string>();
    root.querySelectorAll<HTMLImageElement>('img[data-asset-id]').forEach((image) => {
      if (image.dataset.assetId) ids.add(image.dataset.assetId);
    });
    for (const id of ids) {
      void acquireAssetPreviewUrl(id, 'canvas').then((url) => {
        if (!alive) {
          if (url) releaseAssetPreviewUrl(id, 'canvas');
          return;
        }
        if (!url) return;
        acquired.add(id);
        root.querySelectorAll<HTMLImageElement>('img[data-asset-id]').forEach((image) => {
          if (image.dataset.assetId === id && image.isConnected) image.src = url;
        });
      });
    }
    return () => {
      alive = false;
      for (const id of acquired) releaseAssetPreviewUrl(id, 'canvas');
    };
  }, [rootRef, revisionId, diffMode]);
}

function HistoryTable({ table }: { table: TableData }) {
  const cells = useMemo(() => table.rows.map((row) => row.map((cell) => sanitizeHistoryHtml(cell || ''))), [table.rows]);
  const covered = useMemo(() => {
    const result = new Set<string>();
    for (const [key, span] of Object.entries(table.spans ?? {})) {
      const [row, col] = key.split(':').map(Number);
      for (let r = row; r < row + span.rowSpan; r += 1) {
        for (let c = col; c < col + span.colSpan; c += 1) {
          if (r !== row || c !== col) result.add(`${r}:${c}`);
        }
      }
    }
    return result;
  }, [table.spans]);
  const borderSize = table.border?.size ?? 1;
  const tableStyle = {
    '--tbl-border-w': `${borderSize}px`,
    '--tbl-border-c': table.border?.color ?? 'var(--mobile-rule)',
    '--tbl-border-style': table.border?.dashed ? 'dashed' : 'solid',
  } as CSSProperties;
  return (
    <div className="mobile-history-block mobile-history-table-wrap">
      <table className="mobile-history-table" style={tableStyle}>
        <colgroup>
          {(table.colWidths ?? []).map((width, index) => {
            const total = (table.colWidths ?? []).reduce((sum, item) => sum + item, 0) || 1;
            return <col key={index} style={{ width: `${width / total * 100}%` }} />;
          })}
        </colgroup>
        <tbody>
          {table.rows.map((row, rowIndex) => {
            const isHeader = Boolean(table.header && rowIndex === 0);
            const Tag = isHeader ? 'th' : 'td';
            return (
              <tr key={rowIndex} style={table.rowHeights?.[rowIndex] ? { height: table.rowHeights[rowIndex] } : undefined}>
                {row.map((cell, colIndex) => {
                  const key = `${rowIndex}:${colIndex}`;
                  if (covered.has(key)) return null;
                  const span = table.spans?.[key];
                  const align = table.cellAlign?.[key];
                  return (
                    <Tag
                      key={colIndex}
                      rowSpan={span?.rowSpan && span.rowSpan > 1 ? span.rowSpan : undefined}
                      colSpan={span?.colSpan && span.colSpan > 1 ? span.colSpan : undefined}
                      style={{
                        background: table.cellBg?.[key],
                        textAlign: align?.h,
                        verticalAlign: align?.v,
                      }}
                      dangerouslySetInnerHTML={{ __html: cells[rowIndex]?.[colIndex] ?? '' }}
                    />
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function HistoryText({ html }: { html: string }) {
  const clean = useMemo(() => sanitizeHistoryHtml(html || ''), [html]);
  if (!clean.trim()) return null;
  const hasMedia = /<(?:img|table|hr|video|audio|iframe)\b/i.test(clean);
  if (!hasMedia && !htmlToText(clean).trim()) return null;
  return (
    <div
      className="mobile-history-block mobile-history-text prose"
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}

export function HistoryBlock({ block }: { block: Block }) {
  if (block.type === 'text') return <HistoryText html={block.html} />;
  if (block.type === 'table') {
    if (!block.table) return null;
    return <HistoryTable table={block.table} />;
  }
  if (block.type === 'image') {
    if (!block.image) return null;
    return (
      <figure className="mobile-history-block mobile-history-figure">
        <img
          className="mobile-history-image"
          data-asset-id={block.image.assetId}
          alt={block.image.caption || '历史版本图片'}
        />
        {block.image.caption && <figcaption>{block.image.caption}</figcaption>}
      </figure>
    );
  }
  if (block.type === 'attachment') {
    if (!block.attachment) return null;
    return (
      <div className="mobile-history-block mobile-history-attachment">
        <FluentIcon icon={Attach24Regular} size={16} />
        <span>{block.attachment.name || '附件'}</span>
        <small>{formatFileSize(block.attachment.size)}</small>
      </div>
    );
  }
  if (block.type === 'ink') {
    const ink = block.ink;
    if (!ink || ink.strokes.length === 0) return null;
    return (
      <div className="mobile-history-block mobile-history-ink-card">
        <svg
          className="mobile-history-ink"
          viewBox={`0 0 ${Math.max(1, ink.width)} ${Math.max(1, ink.height)}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="历史版本手写内容"
        >
          {ink.strokes.map((stroke, index) => renderInkStrokeElement(stroke, index))}
        </svg>
      </div>
    );
  }
  return null;
}

/** Full-screen, read-only mobile history browser with diff, copy and restore. */
export function MobileVersionHistory({ pageId, onRetry }: MobileVersionHistoryProps) {
  const revisions = useStore((s) => s.historyRevisions);
  const selectedRevisionId = useStore((s) => s.selectedRevisionId);
  const historyLoading = useStore((s) => s.historyLoading);
  const historyError = useStore((s) => s.historyError);
  const selectHistoryRevision = useStore((s) => s.selectHistoryRevision);
  const closeHistoryPage = useStore((s) => s.closeHistoryPage);
  const restorePageRevision = useStore((s) => s.restorePageRevision);
  const notify = useStore((s) => s.notify);
  const page = useStore((s) => s.pages.find((item) => item.id === pageId));
  const allBlocks = useStore((s) => s.blocks);
  const currentBlocks = useMemo(() => allBlocks.filter((block) => block.pageId === pageId), [allBlocks, pageId]);

  const [diffMode, setDiffMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useDialogFocusTrap(true, screenRef, closeHistoryPage, backRef);

  const activeRevision = useMemo(
    () => revisions.find((revision) => revision.id === selectedRevisionId) ?? revisions[0] ?? null,
    [revisions, selectedRevisionId],
  );
  const revisionBlocks = useMemo(
    () => (activeRevision ? [...activeRevision.snapshot.blocks].sort(compareMobileBlocks) : []),
    [activeRevision],
  );
  const diffLines = useMemo(
    () => (activeRevision
      ? computeHistoryDiff(historyPlainLines(activeRevision.snapshot.blocks), historyPlainLines(currentBlocks))
      : []),
    [activeRevision, currentBlocks],
  );
  const overlay = useMemo(() => {
    const strokes = activeRevision?.snapshot.page.overlayStrokes;
    if (!strokes?.length) return null;
    const box = strokesBoundingBox(strokes, strokes.map((_, index) => index));
    if (!box) return null;
    const pad = 14;
    const vx = Math.max(0, Math.floor(box.x - pad));
    const vy = Math.max(0, Math.floor(box.y - pad));
    const vw = Math.max(120, Math.ceil(box.w + pad * 2));
    const vh = Math.max(80, Math.ceil(box.h + pad * 2));
    return { viewBox: `${vx} ${vy} ${vw} ${vh}`, strokes };
  }, [activeRevision]);

  useHistoryAssetImages(previewRef, activeRevision?.id ?? null, diffMode);

  useEffect(() => {
    setDiffMode(false);
    setCopied(false);
    setRestoring(false);
  }, [activeRevision?.id]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeRevision?.id, diffMode]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  useEffect(() => {
    if (!page) closeHistoryPage();
  }, [page, closeHistoryPage]);

  const handleCopy = async () => {
    if (!activeRevision) return;
    const text = historyPlainLines(activeRevision.snapshot.blocks).join('\n').trim();
    if (!text.trim()) {
      notify('此版本没有可复制的文字');
      return;
    }
    if (!(await copyText(text))) {
      notify('复制失败，请稍后重试');
      return;
    }
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
  };

  const handleRestore = async () => {
    if (!activeRevision || restoring) return;
    const snapshotTitle = activeRevision.snapshot.page.title || '未命名页面';
    const confirmed = await confirmDialog({
      title: '恢复此版本',
      message: `将恢复 ${formatFullDate(activeRevision.createdAt)} 保存的「${snapshotTitle}」。当前页面会先自动存为一个历史版本，恢复后也可以撤销。`,
      confirmLabel: '确认恢复',
      danger: true,
    });
    if (!confirmed) return;
    setRestoring(true);
    try {
      const restored = await restorePageRevision(pageId, activeRevision.id);
      if (restored) closeHistoryPage();
    } finally {
      setRestoring(false);
    }
  };

  const currentPageTitle = page?.title || '未命名页面';
  const hasRevisions = !historyLoading && !historyError && revisions.length > 0 && activeRevision;

  return (
    <div
      ref={screenRef}
      className="mobile-history-screen"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <header className="mobile-history-header">
        <button
          ref={backRef}
          type="button"
          className="mobile-circle-btn mobile-history-back"
          aria-label="关闭版本历史"
          onClick={closeHistoryPage}
        >
          <FluentIcon icon={ChevronLeft24Regular} size={22} />
        </button>
        <div className="mobile-history-heading">
          <h1 id={titleId}>版本历史</h1>
          <p title={currentPageTitle}>{currentPageTitle}</p>
        </div>
        {hasRevisions && (
          <button
            type="button"
            className="btn compact ghost"
            onClick={async () => {
              const ok = await confirmDialog({
                title: '清空本页历史',
                message: '将清空当前页面的全部历史版本，并立即释放仅被历史引用的图片与附件。当前页面内容不受影响。',
                confirmLabel: '清空历史',
                danger: true,
              });
              if (!ok) return;
              await useStore.getState().clearPageRevisions(pageId);
            }}
          >
            清空（{revisions.length}）
          </button>
        )}
      </header>

      <div className="mobile-history-body">
        {historyLoading ? (
          <div className="mobile-history-state" role="status">
            <FluentIcon icon={Clock24Regular} size={30} />
            <h2>正在读取历史版本…</h2>
            <p>正在整理这台设备上保存过的页面快照。</p>
          </div>
        ) : historyError ? (
          <div className="mobile-history-state" role="alert">
            <FluentIcon icon={Warning24Regular} size={30} />
            <h2>无法读取历史版本</h2>
            <p>{historyError}</p>
            <div className="mobile-history-state-actions">
              <button type="button" className="btn primary" onClick={onRetry}>重试</button>
              <button type="button" className="btn" onClick={closeHistoryPage}>返回编辑</button>
            </div>
          </div>
        ) : !activeRevision ? (
          <div className="mobile-history-state">
            <FluentIcon icon={Clock24Regular} size={30} />
            <h2>暂无历史版本</h2>
            <p>编辑并保存后会自动生成页面快照。同一页面每 60 秒最多保留一个版本，最多保留 50 个。</p>
            <button type="button" className="btn primary" onClick={closeHistoryPage}>返回编辑</button>
          </div>
        ) : (
          <>
            <div className="mobile-history-strip-wrap">
              <div className="mobile-history-strip" role="group" aria-label="选择历史版本">
                {revisions.map((revision, index) => (
                  <button
                    key={revision.id}
                    type="button"
                    className="mobile-history-chip"
                    aria-pressed={revision.id === activeRevision.id}
                    onClick={() => selectHistoryRevision(revision.id)}
                  >
                    <span className="mobile-history-chip-top">
                      <time dateTime={new Date(revision.createdAt).toISOString()}>
                        {formatHistoryStamp(revision.createdAt)}
                      </time>
                      {index === 0 && <span className="mobile-history-badge">最新</span>}
                    </span>
                    <span className="mobile-history-chip-snippet">{revisionSnippet(revision)}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="mobile-history-scroll" ref={scrollRef}>
              <div className="mobile-history-meta">
                <span className="mobile-history-readonly"><FluentIcon icon={LockClosed24Regular} size={12} /> 只读历史版本</span>
                <span>保存于 {formatFullDate(activeRevision.createdAt)}</span>
              </div>
              {diffMode ? (
                <div className="mobile-history-diff" role="region" aria-label="版本内容差异">
                  <div className="mobile-history-diff-head">
                    <strong>相比此历史版本，当前页面的文字变化</strong>
                    <span className="mobile-history-diff-legend">
                      <em className="is-add">＋ 当前新增</em>
                      <em className="is-remove">－ 历史原有/已删</em>
                    </span>
                  </div>
                  {diffLines.length === 0 ? (
                    <p className="mobile-history-diff-empty">两个版本的正文文字完全相同。</p>
                  ) : (
                    <div className="mobile-history-diff-lines">
                      {diffLines.map((line, index) => (
                        <div key={`${index}:${line.type}`} className={`mobile-history-diff-line is-${line.type}`}>
                          <span aria-hidden="true">{line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}</span>
                          <span>{line.text || ' '}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mobile-history-preview" ref={previewRef}>
                  <div className="mobile-history-preview-head">
                    <span>当时保存的页面</span>
                    <h2>{activeRevision.snapshot.page.title || '未命名页面'}</h2>
                  </div>
                  {overlay && (
                    <div className="mobile-history-overlay-card">
                      <span>页面手写标注（{overlay.strokes.length} 笔）</span>
                      <svg viewBox={overlay.viewBox} preserveAspectRatio="xMidYMid meet" aria-label="历史版本页面手写标注">
                        {overlay.strokes.map((stroke, index) => renderInkStrokeElement(stroke, index))}
                      </svg>
                    </div>
                  )}
                  {revisionBlocks.length === 0 ? (
                    <p className="mobile-history-empty-copy">此版本没有正文内容。</p>
                  ) : (
                    revisionBlocks.map((block) => <HistoryBlock key={block.id} block={block} />)
                  )}
                </div>
              )}
            </div>

            <footer className="mobile-history-actions" role="toolbar" aria-label="历史版本操作">
              <button
                type="button"
                className="btn"
                aria-pressed={diffMode}
                onClick={() => setDiffMode((value) => !value)}
              >
                <FluentIcon icon={BranchCompare24Regular} size={16} />
                {diffMode ? '返回预览' : '对比当前'}
              </button>
              <button type="button" className="btn" onClick={() => void handleCopy()}>
                <FluentIcon icon={copied ? Checkmark24Regular : Copy24Regular} size={16} />
                {copied ? '已复制' : '复制内容'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  const ok = await confirmDialog({
                    title: '删除此历史版本',
                    message: `将永久删除保存于 ${formatFullDate(activeRevision.createdAt)} 的历史快照，并自动释放不再被引用的图片与附件。`,
                    confirmLabel: '确认删除',
                    danger: true,
                  });
                  if (!ok) return;
                  await useStore.getState().deletePageRevision(pageId, activeRevision.id);
                }}
              >
                <FluentIcon icon={Delete24Regular} size={16} />
                删除
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={restoring}
                onClick={() => void handleRestore()}
              >
                <FluentIcon icon={ArrowReset24Regular} size={16} />
                {restoring ? '恢复中…' : '恢复此版本'}
              </button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
