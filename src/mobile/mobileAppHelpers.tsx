import { useEffect, useRef, useState } from 'react';
import { acquireAssetPreviewUrl, releaseAssetPreviewUrl } from '../assets';
import { htmlToText } from '../editor';
import { strokesBoundingBox } from '../inkGeometry';
import { isPageLocked } from '../security';
import type { Block, InkStroke, Page, Section } from '../types';
import type { FlowInsertionAnchor } from './mobileFlow';

export type MobileScreen = 'list' | 'editor';
export type ViewMode = 'list' | 'grid';

export interface FlipMetrics {
  cx: string;
  cy: string;
  scale: string;
}

export function computeCardFlipMetrics(originEl?: Element | null): FlipMetrics | null {
  if (!originEl || typeof window === 'undefined') return null;
  const cardEl = originEl.closest('.mobile-list-card, .mobile-grid-card');
  if (!cardEl) return null;
  const rect = cardEl.getBoundingClientRect();
  const vw = window.innerWidth || 390;
  if (rect.width <= 0 || rect.height <= 0 || vw <= 0) return null;
  const cx = Math.round(rect.left + rect.width / 2);
  const cy = Math.round(rect.top + rect.height / 2);
  const scale = Math.max(0.48, Math.min(0.84, (rect.width / vw) * 0.9));
  return {
    cx: `${cx}px`,
    cy: `${cy}px`,
    scale: scale.toFixed(3),
  };
}

export const VIEW_MODE_KEY = 'mynote.mobile.viewMode';
export const TIP_DISMISSED_KEY = 'mynote.mobile.tipDismissed';

export interface OverlayPreview {
  viewBox: string;
  strokes: InkStroke[];
}

export interface PageCardMeta {
  snippet: string;
  imageAssetId: string | null;
  inkBlock: Block | null;
  overlayPreview: OverlayPreview | null;
  accentColor: string;
  sectionName: string;
  locked: boolean;
}

export const MOBILE_PAGE_BATCH = 60;
export const OBJECT_LABELS = { image: '图片', attachment: '附件', ink: '手写' } as const;
export type MobileObjectKind = keyof typeof OBJECT_LABELS;
export type InkSession =
  | { kind: 'new-note'; sectionId: string }
  | { kind: 'insert' | 'edit'; pageId: string; anchor?: FlowInsertionAnchor; blockId?: string };
export const INSERTED_TABLE_WIDTH = 280;

export function editableTitleValue(title?: string): string {
  return !title || title === '未命名页面' ? '' : title;
}

export function buildOverlayPreview(strokes?: InkStroke[]): OverlayPreview | null {
  if (!strokes?.length) return null;
  const box = strokesBoundingBox(strokes, strokes.map((_, idx) => idx));
  if (!box) return null;
  const pad = 16;
  const vx = Math.max(0, Math.floor(box.x - pad));
  const vy = Math.max(0, Math.floor(box.y - pad));
  const vw = Math.max(120, Math.ceil(box.w + pad * 2));
  const vh = Math.max(80, Math.ceil(box.h + pad * 2));
  return { viewBox: `${vx} ${vy} ${vw} ${vh}`, strokes };
}

export function computePageCardMeta(
  pg: Page,
  sec: Section | undefined,
  pgBlocks: Block[] | undefined,
  unlockedIds: readonly string[],
): PageCardMeta {
  const locked = isPageLocked(pg, sec, unlockedIds);
  const accentColor = sec?.color || 'var(--accent)';
  const sectionName = sec?.name || '未分类';
  if (locked) {
    return {
      snippet: '已密码锁定，点击解锁查看',
      imageAssetId: null,
      inkBlock: null,
      overlayPreview: null,
      accentColor,
      sectionName,
      locked: true,
    };
  }
  const list = pgBlocks ?? [];
  const textSnippets = list
    .filter((b) => b.type === 'text')
    .map((b) => htmlToText(b.html).replace(/\u200B/g, '').trim())
    .filter(Boolean);
  const imgBlocks = list.filter((b) => b.type === 'image' && b.image?.assetId);
  const inkBlock = list.find((b) => b.type === 'ink' && (b.ink?.strokes.length ?? 0) > 0) ?? null;
  const overlayPreview = inkBlock ? null : buildOverlayPreview(pg.overlayStrokes);

  let snippet = textSnippets.join(' ');
  if (!snippet && imgBlocks.length > 0) snippet = `${imgBlocks.length} 张图片`;
  if (!snippet && (inkBlock || overlayPreview)) snippet = '手写涂鸦笔记';
  if (!snippet) snippet = '空白笔记';

  return {
    snippet,
    imageAssetId: imgBlocks[0]?.image?.assetId ?? null,
    inkBlock,
    overlayPreview,
    accentColor,
    sectionName,
    locked: false,
  };
}

export function MobileImageThumb({ assetId }: { assetId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const placeholderRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setUrl(null);
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    setVisible(false);
    const el = placeholderRef.current;
    if (!el) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '220px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [assetId]);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    let acquired = false;
    void acquireAssetPreviewUrl(assetId, 'thumb').then((resolved) => {
      if (!alive) {
        if (resolved) releaseAssetPreviewUrl(assetId, 'thumb');
        return;
      }
      if (resolved) acquired = true;
      setUrl(resolved);
    });
    return () => {
      alive = false;
      if (acquired) releaseAssetPreviewUrl(assetId, 'thumb');
    };
  }, [assetId, visible]);

  if (!url) return <div ref={placeholderRef} className="mobile-thumb-placeholder" />;
  return <img src={url} alt="" className="mobile-thumb-img" loading="lazy" />;
}
