import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft24Regular,
  ChevronDown24Regular,
  Dismiss24Regular,
  Edit24Regular,
  Image24Regular,
  Open24Regular,
  Search24Regular,
} from '@fluentui/react-icons';
import { isPageLocked } from '../../security';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { updateImageCaptionInBlock } from '../blocks/inlineImageMeta';
import { getPdfPrintoutPageNumber, isPdfPrintoutImage } from '../blocks/pdfPrintout';
import {
  clearGalleryThumbCache,
  getCachedThumbnailUrl,
  requestThumbnailUrl,
} from './galleryThumbCache';

interface GalleryItem {
  key: string;
  assetId: string;
  pageId: string;
  blockId: string;
  blockKind: 'image' | 'inline';
  pageTitle: string;
  sectionId: string;
  sectionName: string;
  sectionColor: string;
  caption: string;
  ocrText: string;
  isPdfPrintout: boolean;
  pdfPageNumber: number | null;
  updatedAt: number;
}

type GalleryDensity = 'sm' | 'md' | 'lg';
type GallerySourceFilter = 'normal' | 'pdf' | 'all';

const BATCH_SIZE = 60;
const DENSITY_STORAGE_KEY = 'xingyuenote_gallery_density_v1';

function decodeHtmlAttr(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function readTagAttr(tagHtml: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}="([^"]*)"`, 'i');
  const m = tagHtml.match(re);
  return m && m[1] ? decodeHtmlAttr(m[1]) : '';
}

function GalleryThumb({
  item,
  scrollRoot,
  onPreview,
  onLocate,
  onSaveCaption,
}: {
  item: GalleryItem;
  scrollRoot: HTMLElement | null;
  onPreview: (assetId: string) => void;
  onLocate: (pageId: string, blockId: string, assetId: string) => void;
  onSaveCaption?: (item: GalleryItem, next: string) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const captionInputRef = useRef<HTMLInputElement>(null);
  const captionCommittedRef = useRef(false);
  const [inView, setInView] = useState(false);
  const [thumbUrl, setThumbUrl] = useState<string | null>(() => getCachedThumbnailUrl(item.assetId));
  const [editingCaption, setEditingCaption] = useState(false);
  const [captionDraft, setCaptionDraft] = useState('');

  const startEditCaption = () => {
    if (!onSaveCaption) return;
    captionCommittedRef.current = false;
    setCaptionDraft(item.caption);
    setEditingCaption(true);
    window.requestAnimationFrame(() => {
      const el = captionInputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    });
  };

  const commitCaption = (raw: string) => {
    if (captionCommittedRef.current) return;
    captionCommittedRef.current = true;
    setEditingCaption(false);
    const next = raw.trim();
    if (next !== item.caption.trim()) {
      onSaveCaption?.(item, next);
    }
  };

  // Bidirectional viewport observation: mount thumbnail when entering, evict DOM <img> when far out of view
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setInView(entry.isIntersecting);
      },
      {
        root: scrollRoot,
        rootMargin: '500px 0px',
      },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!inView) {
      setThumbUrl(null);
      return;
    }
    const cached = getCachedThumbnailUrl(item.assetId);
    if (cached) {
      setThumbUrl(cached);
      return;
    }
    let alive = true;
    void requestThumbnailUrl(item.assetId).then((resolved) => {
      if (alive) setThumbUrl(resolved);
    });
    return () => {
      alive = false;
    };
  }, [inView, item.assetId]);

  return (
    <div ref={cardRef} className="gallery-card">
      <button
        type="button"
        className="gallery-thumb-btn"
        title="点击查看大图"
        onClick={() => onPreview(item.assetId)}
      >
        {inView && thumbUrl ? (
          <img src={thumbUrl} alt={item.caption || item.pageTitle} decoding="async" />
        ) : (
          <div className="gallery-thumb-placeholder">
            <FluentIcon icon={Image24Regular} size={22} />
          </div>
        )}
        {item.isPdfPrintout && (
          <span className="gallery-pdf-badge">
            {item.pdfPageNumber ? `PDF · P${item.pdfPageNumber}` : 'PDF 页面'}
          </span>
        )}
      </button>
      <div className="gallery-card-foot">
        <div className="gallery-card-meta">
          {editingCaption ? (
            <div className="gallery-caption-inline">
              <input
                ref={captionInputRef}
                type="text"
                className="gallery-caption-input"
                value={captionDraft}
                placeholder="输入备注（回车保存，清空移除）"
                aria-label="编辑图片备注"
                onChange={(event) => setCaptionDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitCaption(captionDraft);
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    captionCommittedRef.current = true;
                    setEditingCaption(false);
                  }
                }}
                onBlur={() => commitCaption(captionDraft)}
              />
              {captionDraft.trim() && (
                <button
                  type="button"
                  className="gallery-caption-clear"
                  title="清除备注"
                  aria-label="清除备注"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => commitCaption('')}
                >
                  <FluentIcon icon={Dismiss24Regular} size={12} />
                </button>
              )}
            </div>
          ) : (
            <div
              className="gallery-card-title"
              title={item.caption || item.pageTitle}
              onDoubleClick={onSaveCaption ? startEditCaption : undefined}
            >
              {item.caption || item.pageTitle}
            </div>
          )}
          <div className="gallery-card-sub">
            <span className="gallery-sec-dot" style={{ background: item.sectionColor }} />
            <span>{item.caption ? `${item.sectionName} · ${item.pageTitle}` : item.sectionName}</span>
          </div>
        </div>
        <div className="gallery-card-actions">
          {onSaveCaption && !editingCaption && (
            <button
              type="button"
              className="gallery-caption-btn"
              title={item.caption ? '编辑图片备注' : '添加图片备注（方便搜索）'}
              aria-label="编辑图片备注"
              onClick={startEditCaption}
            >
              <FluentIcon icon={Edit24Regular} size={13} />
            </button>
          )}
          <button
            type="button"
            className="gallery-locate-btn"
            title="跳转到所在笔记并高亮定位"
            onClick={() => onLocate(item.pageId, item.blockId, item.assetId)}
          >
            <FluentIcon icon={Open24Regular} size={13} />
            <span>定位</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function GalleryModal() {
  const open = useStore((s) => s.galleryOpen);
  const toggleGallery = useStore((s) => s.toggleGallery);
  const blocks = useStore((s) => s.blocks);
  const pages = useStore((s) => s.pages);
  const sections = useStore((s) => s.sections);
  const unlockedIds = useStore((s) => s.unlockedIds);
  const openLightbox = useStore((s) => s.openLightbox);
  const locateBlock = useStore((s) => s.locateBlock);
  const updateBlock = useStore((s) => s.updateBlock);
  const notify = useStore((s) => s.notify);
  const readMode = useStore((s) => s.readMode);
  const demoMode = useStore((s) => s.demoMode);

  const [query, setQuery] = useState('');
  const [sectionFilter, setSectionFilter] = useState<string>('all');
  // Default to normal inserted images so expanded PDF printouts don't flood the gallery.
  const [sourceFilter, setSourceFilter] = useState<GallerySourceFilter>('normal');
  const [secMenu, setSecMenu] = useState<{ x: number; y: number } | null>(null);
  const [density, setDensity] = useState<GalleryDensity>(() => {
    try {
      const saved = localStorage.getItem(DENSITY_STORAGE_KEY);
      if (saved === 'sm' || saved === 'md' || saved === 'lg') return saved;
    } catch { /* ignore */ }
    return 'md';
  });
  const [visibleCount, setVisibleCount] = useState(BATCH_SIZE);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  // Free all generated offscreen thumbnail Blob URLs whenever gallery unmounts
  useEffect(() => {
    return () => {
      clearGalleryThumbCache();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !useStore.getState().lightbox) {
        toggleGallery(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, toggleGallery]);

  const allItems = useMemo<GalleryItem[]>(() => {
    if (!open) return [];
    const pageById = new Map(pages.map((p) => [p.id, p]));
    const secById = new Map(sections.map((s) => [s.id, s]));
    const seen = new Set<string>();
    const list: GalleryItem[] = [];

    for (const blk of blocks) {
      const page = pageById.get(blk.pageId);
      if (!page) continue;
      const sec = secById.get(page.sectionId);
      if (isPageLocked(page, sec, unlockedIds)) continue;

      const pageTitle = page.title.trim() || '无标题页面';
      const sectionName = sec?.name ?? '未分组';
      const sectionColor = sec?.color ?? '#0f766e';

      if (blk.type === 'image' && blk.image?.assetId) {
        const key = `${blk.id}:${blk.image.assetId}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push({
            key,
            assetId: blk.image.assetId,
            pageId: page.id,
            blockId: blk.id,
            blockKind: 'image',
            pageTitle,
            sectionId: page.sectionId,
            sectionName,
            sectionColor,
            caption: blk.image.caption ?? '',
            ocrText: blk.image.ocrText ?? '',
            isPdfPrintout: isPdfPrintoutImage(blk.image),
            pdfPageNumber: getPdfPrintoutPageNumber(blk.image),
            updatedAt: blk.updatedAt || page.updatedAt,
          });
        }
      } else if (blk.type === 'text' && blk.html && blk.html.includes('<img')) {
        const imgTagRe = /<img\b[^>]*\bdata-asset-id="([^"]+)"[^>]*>/gi;
        let m: RegExpExecArray | null;
        while ((m = imgTagRe.exec(blk.html))) {
          const assetId = m[1];
          const tagHtml = m[0];
          const key = `${blk.id}:${assetId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          list.push({
            key,
            assetId,
            pageId: page.id,
            blockId: blk.id,
            blockKind: 'inline',
            pageTitle,
            sectionId: page.sectionId,
            sectionName,
            sectionColor,
            caption: readTagAttr(tagHtml, 'data-caption'),
            ocrText: readTagAttr(tagHtml, 'data-ocr-text'),
            isPdfPrintout: false,
            pdfPageNumber: null,
            updatedAt: blk.updatedAt || page.updatedAt,
          });
        }
      } else if (blk.type === 'table' && blk.table) {
        for (const row of blk.table.rows) {
          for (const cell of row) {
            if (!cell || !cell.includes('<img')) continue;
            const imgTagRe = /<img\b[^>]*\bdata-asset-id="([^"]+)"[^>]*>/gi;
            let m: RegExpExecArray | null;
            while ((m = imgTagRe.exec(cell))) {
              const assetId = m[1];
              const tagHtml = m[0];
              const key = `${blk.id}:${assetId}`;
              if (seen.has(key)) continue;
              seen.add(key);
              list.push({
                key,
                assetId,
                pageId: page.id,
                blockId: blk.id,
                blockKind: 'inline',
                pageTitle,
                sectionId: page.sectionId,
                sectionName,
                sectionColor,
                caption: readTagAttr(tagHtml, 'data-caption'),
                ocrText: readTagAttr(tagHtml, 'data-ocr-text'),
                isPdfPrintout: false,
                pdfPageNumber: null,
                updatedAt: blk.updatedAt || page.updatedAt,
              });
            }
          }
        }
      }
    }

    list.sort((a, b) => b.updatedAt - a.updatedAt);
    return list;
  }, [blocks, open, pages, sections, unlockedIds]);

  const counts = useMemo(() => {
    let normal = 0;
    let pdf = 0;
    for (const item of allItems) {
      if (item.isPdfPrintout) pdf += 1;
      else normal += 1;
    }
    return { normal, pdf, all: allItems.length };
  }, [allItems]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allItems.filter((item) => {
      if (sourceFilter === 'normal' && item.isPdfPrintout) return false;
      if (sourceFilter === 'pdf' && !item.isPdfPrintout) return false;
      if (sectionFilter !== 'all' && item.sectionId !== sectionFilter) return false;
      if (!q) return true;
      return (
        item.pageTitle.toLowerCase().includes(q)
        || item.sectionName.toLowerCase().includes(q)
        || item.caption.toLowerCase().includes(q)
        || item.ocrText.toLowerCase().includes(q)
      );
    });
  }, [allItems, query, sectionFilter, sourceFilter]);

  // Reset batch window whenever filter or search changes
  useEffect(() => {
    setVisibleCount(BATCH_SIZE);
    if (scrollRoot) scrollRoot.scrollTop = 0;
  }, [query, sectionFilter, sourceFilter, scrollRoot]);

  const hasMore = visibleCount < filteredItems.length;

  // Incremental batched rendering sentinel
  useEffect(() => {
    if (!hasMore) return;
    const sentinel = loadMoreRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((cur) => Math.min(filteredItems.length, cur + BATCH_SIZE));
        }
      },
      {
        root: scrollRoot,
        rootMargin: '400px 0px',
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filteredItems.length, hasMore, scrollRoot]);

  const renderedItems = useMemo(
    () => filteredItems.slice(0, visibleCount),
    [filteredItems, visibleCount],
  );

  const updateDensity = (next: GalleryDensity) => {
    setDensity(next);
    try { localStorage.setItem(DENSITY_STORAGE_KEY, next); } catch { /* ignore */ }
  };

  const handleSaveCaption = (item: GalleryItem, next: string) => {
    if (readMode || demoMode) return;
    const blk = blocks.find((b) => b.id === item.blockId);
    if (!blk) return;
    const patch = updateImageCaptionInBlock(blk, item.assetId, next);
    if (patch) {
      updateBlock(blk.id, patch);
      notify(next.trim() ? '已更新图片备注并写入搜索索引' : '已清除图片备注');
    }
  };

  if (!open) return null;

  return (
    <section className="gallery-workspace" aria-label="图片画廊">
      <div className="gallery-head">
        <div className="gallery-head-title">
          <button
            type="button"
            className="gallery-back-btn"
            onClick={() => toggleGallery(false)}
            title="返回笔记编辑 (Esc)"
          >
            <FluentIcon icon={ArrowLeft24Regular} size={15} />
            <span>返回笔记</span>
          </button>
          <span className="gallery-head-sep" aria-hidden="true" />
          <FluentIcon icon={Image24Regular} size={18} />
          <h2>图片画廊</h2>
          <span className="gallery-count">{filteredItems.length} 张图片</span>
        </div>

        <div className="gallery-head-filters">
          <div className="gallery-density-switch gallery-type-switch" role="group" aria-label="图片类型筛选">
            {([
              ['normal', `普通图片 (${counts.normal})`],
              ['pdf', `PDF 页面 (${counts.pdf})`],
              ['all', `全部 (${counts.all})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={sourceFilter === key ? 'is-active' : ''}
                aria-pressed={sourceFilter === key}
                onClick={() => setSourceFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="gallery-search-box">
            <FluentIcon icon={Search24Regular} size={14} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜笔记标题 / 备注 / 图片 OCR 文字…"
              aria-label="筛选图片"
            />
          </div>

          <button
            type="button"
            className="gallery-sec-trigger"
            aria-label="按分区筛选"
            aria-haspopup="menu"
            aria-expanded={Boolean(secMenu)}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setSecMenu((cur) => (cur ? null : { x: rect.left, y: rect.bottom + 4 }));
            }}
          >
            {sectionFilter !== 'all' && (
              <span
                className="gallery-sec-dot"
                style={{ background: sections.find((s) => s.id === sectionFilter)?.color ?? '#0f766e' }}
              />
            )}
            <span className="gallery-sec-trigger-label">
              {sectionFilter === 'all' ? '全部分区' : (sections.find((s) => s.id === sectionFilter)?.name ?? '全部分区')}
            </span>
            <FluentIcon icon={ChevronDown24Regular} size={13} />
          </button>
          {secMenu && (
            <ContextMenu x={secMenu.x} y={secMenu.y} onClose={() => setSecMenu(null)} label="按分区筛选">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={sectionFilter === 'all'}
                className={`menu-item ${sectionFilter === 'all' ? 'is-active' : ''}`}
                onClick={() => {
                  setSectionFilter('all');
                  setSecMenu(null);
                }}
              >
                <span style={{ display: 'inline-block', width: 14 }}>{sectionFilter === 'all' ? '✓' : ''}</span>
                <span>全部分区</span>
              </button>
              {sections.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sectionFilter === s.id}
                  className={`menu-item ${sectionFilter === s.id ? 'is-active' : ''}`}
                  onClick={() => {
                    setSectionFilter(s.id);
                    setSecMenu(null);
                  }}
                >
                  <span style={{ display: 'inline-block', width: 14 }}>{sectionFilter === s.id ? '✓' : ''}</span>
                  <span className="gallery-sec-dot" style={{ background: s.color }} />
                  <span>{s.name}</span>
                </button>
              ))}
            </ContextMenu>
          )}

          <div className="gallery-density-switch" role="group" aria-label="画廊卡片尺寸">
            {([
              ['sm', '小图'],
              ['md', '中图'],
              ['lg', '大图'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={density === key ? 'is-active' : ''}
                aria-pressed={density === key}
                onClick={() => updateDensity(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div ref={setScrollRoot} className="gallery-grid-scroll">
        {filteredItems.length === 0 ? (
          <div className="gallery-empty">
            <FluentIcon icon={Image24Regular} size={34} />
            <p>
              {allItems.length === 0
                ? '当前笔记库中还没有可展示的图片'
                : sourceFilter === 'normal' && counts.pdf > 0
                  ? `没有普通图片（另有 ${counts.pdf} 张 PDF 展开页面，可切换到「PDF 页面」查看）`
                  : '没有匹配该筛选条件的图片'}
            </p>
          </div>
        ) : (
          <>
            <div className={`gallery-grid density-${density}`}>
              {renderedItems.map((item) => (
                <GalleryThumb
                  key={item.key}
                  item={item}
                  scrollRoot={scrollRoot}
                  onPreview={openLightbox}
                  onLocate={(_pageId, blockId, assetId) => {
                    locateBlock(blockId, { assetId });
                  }}
                  onSaveCaption={!readMode && !demoMode ? handleSaveCaption : undefined}
                />
              ))}
            </div>
            {hasMore && (
              <div ref={loadMoreRef} className="gallery-load-more">
                正在加载更多图片（已显示 {renderedItems.length} / {filteredItems.length}）…
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
