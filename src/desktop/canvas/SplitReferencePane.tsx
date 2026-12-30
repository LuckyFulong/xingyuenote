import { useEffect, useMemo, useState } from 'react';
import {
  ArrowSwap24Regular,
  Dismiss24Regular,
  LockClosed24Regular,
  Open24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { acquireAssetPreviewUrl, releaseAssetPreviewUrl } from '../../assets';
import { sanitizeHtml } from '../../editor';
import { externalHref, resolveInternalLinkTarget, scrollToInternalAnchor } from '../../links';
import { openExternalUrl } from '../../platform';
import { isPageLocked } from '../../security';
import { useStore } from '../../store';
import type { Block } from '../../types';
import { AttachmentBlock } from '../../features/blocks/AttachmentBlock';
import './SplitReferencePane.css';

function SplitImagePreview({ assetId, caption }: { assetId: string; caption?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const openLightbox = useStore((s) => s.openLightbox);
  useEffect(() => {
    let active = true;
    let acquired = false;
    void acquireAssetPreviewUrl(assetId, 'canvas').then((url) => {
      if (!active) {
        if (url) releaseAssetPreviewUrl(assetId, 'canvas');
        return;
      }
      if (url) {
        acquired = true;
        setSrc(url);
      }
    });
    return () => {
      active = false;
      if (acquired) releaseAssetPreviewUrl(assetId, 'canvas');
    };
  }, [assetId]);
  if (!src) return <div className="split-img-placeholder">图片加载中…</div>;
  return (
    <figure className="split-img-figure">
      <img src={src} alt={caption || '笔记图片'} onClick={() => openLightbox(assetId)} />
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

function SplitBlockItem({ block }: { block: Block }) {
  const selectPage = useStore((s) => s.selectPage);
  const openSplitPage = useStore((s) => s.openSplitPage);

  if (block.type === 'text') {
    const clean = sanitizeHtml(block.html || '');
    if (!clean.replace(/<[^>]+>/g, '').trim() && !clean.includes('<img')) return null;
    return (
      <div
        className="split-block-text"
        dangerouslySetInnerHTML={{ __html: clean }}
        onClick={(event) => {
          const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
          if (!anchor) return;
          const internal = resolveInternalLinkTarget(anchor);
          if (internal) {
            event.preventDefault();
            if (event.shiftKey) {
              selectPage(internal.pageId);
              scrollToInternalAnchor(internal.anchorId, internal.blockId);
            } else {
              openSplitPage(internal.pageId);
            }
            return;
          }
          const href = externalHref(anchor);
          if (href) {
            event.preventDefault();
            void openExternalUrl(href).then((ok) => {
              if (!ok) useStore.getState().notify('无法打开外部链接，请检查系统默认浏览器设置');
            });
          }
        }}
      />
    );
  }

  if (block.type === 'table' && block.table) {
    return (
      <div className="split-block-table-wrap">
        <table
          className="split-block-table"
          onClick={(event) => {
            const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
            if (!anchor) return;
            const internal = resolveInternalLinkTarget(anchor);
            if (internal) {
              event.preventDefault();
              if (event.shiftKey) {
                selectPage(internal.pageId);
                scrollToInternalAnchor(internal.anchorId, internal.blockId);
              } else {
                openSplitPage(internal.pageId);
              }
              return;
            }
            const href = externalHref(anchor);
            if (href) {
              event.preventDefault();
              void openExternalUrl(href).then((ok) => {
                if (!ok) useStore.getState().notify('无法打开外部链接，请检查系统默认浏览器设置');
              });
            }
          }}
        >
          <tbody>
            {block.table.rows.map((row, r) => (
              <tr key={r} className={r === 0 && block.table?.header ? 'is-header' : ''}>
                {row.map((cell, c) => (
                  <td key={c} dangerouslySetInnerHTML={{ __html: sanitizeHtml(cell) }} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (block.type === 'image' && block.image) {
    return <SplitImagePreview assetId={block.image.assetId} caption={block.image.caption} />;
  }

  if (block.type === 'attachment' && block.attachment) {
    return (
      <div className="split-block-attachment">
        <AttachmentBlock block={block} />
      </div>
    );
  }

  if (block.type === 'ink') {
    return <div className="split-block-ink-note">手写墨迹块（切换为主页查看完整绘制）</div>;
  }

  return null;
}

/**
 * Lightweight side-by-side reference pane for reading/comparing a second note
 * while editing the main canvas.
 */
export function SplitReferencePane() {
  const splitPageId = useStore((s) => s.splitPageId);
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const notebooks = useStore((s) => s.notebooks);
  const blocks = useStore((s) => s.blocks);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const currentPageId = useStore((s) => s.currentPageId);
  const selectPage = useStore((s) => s.selectPage);
  const openSplitPage = useStore((s) => s.openSplitPage);
  const closeSplitPage = useStore((s) => s.closeSplitPage);

  const page = useMemo(() => pages.find((p) => p.id === splitPageId) ?? null, [pages, splitPageId]);
  const section = useMemo(() => (page ? sections.find((s) => s.id === page.sectionId) : undefined), [page, sections]);
  const notebook = useMemo(() => (section ? notebooks.find((n) => n.id === section.notebookId) : undefined), [section, notebooks]);

  const pageBlocks = useMemo(() => {
    if (!page) return [];
    return blocks
      .filter((b) => b.pageId === page.id)
      .sort((a, b) => (a.y - b.y) || (a.x - b.x));
  }, [blocks, page]);

  if (!splitPageId || !page) return null;

  const locked = isPageLocked(page, section, unlockedIds);

  const handleSwapWithMain = () => {
    const prevMain = currentPageId;
    selectPage(page.id);
    if (prevMain && prevMain !== page.id) {
      openSplitPage(prevMain);
    } else {
      closeSplitPage();
    }
  };

  return (
    <aside className="split-reference-pane" aria-label="右侧分屏对照页">
      <header className="split-reference-header">
        <div className="split-reference-meta">
          <span className="split-reference-badge">分屏对照</span>
          <span className="split-reference-crumb">
            {[notebook?.name, section?.name].filter(Boolean).join(' / ')}
          </span>
        </div>
        <div className="split-reference-actions">
          <button
            type="button"
            className="icon-btn"
            title="与主编辑页互换"
            aria-label="与主编辑页互换"
            onClick={handleSwapWithMain}
          >
            <FluentIcon icon={ArrowSwap24Regular} size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="在主编辑区打开此页"
            aria-label="在主编辑区打开此页"
            onClick={() => {
              selectPage(page.id);
              closeSplitPage();
            }}
          >
            <FluentIcon icon={Open24Regular} size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="关闭分屏对照"
            aria-label="关闭分屏对照"
            onClick={closeSplitPage}
          >
            <FluentIcon icon={Dismiss24Regular} size={16} />
          </button>
        </div>
      </header>

      <div className="split-reference-body">
        <h2 className="split-reference-title">{page.title || '无标题页面'}</h2>
        {locked ? (
          <div className="split-reference-locked">
            <FluentIcon icon={LockClosed24Regular} size={24} />
            <p>该页面已受密码保护，请在主视图解锁后再对照阅读。</p>
            <button
              type="button"
              className="btn compact"
              onClick={() => selectPage(page.id)}
            >
              前往主视图解锁
            </button>
          </div>
        ) : pageBlocks.length === 0 ? (
          <div className="split-reference-empty">此页面暂无内容</div>
        ) : (
          <div className="split-reference-blocks">
            {pageBlocks.map((block) => (
              <SplitBlockItem key={block.id} block={block} />
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
