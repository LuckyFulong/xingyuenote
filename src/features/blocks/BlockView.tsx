import { memo, useEffect, useRef, useState } from 'react';
import {
  Copy24Regular,
  Dismiss24Regular,
  LockClosed24Regular,
  LockOpen24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { useStore } from '../../store';
import { copyImageAssetToClipboard } from '../../assets';
import { isVisuallyEmpty } from '../../editor';
import { cx } from '../../utils';
import {
  BLOCK_BG_OPTIONS,
  normalizeCustomBlockBg,
  PAGE_TITLE_BAND,
  readRecentBlockBgColors,
  RECENT_BLOCK_BG_EVENT,
  rememberBlockBgColor,
} from '../../types';
import type { Block } from '../../types';
import type { OutlineEntry } from '../../outline';
import { TextBlock } from './TextBlock';
import { TableBlock } from './TableBlock';
import { ImageBlock } from './ImageBlock';
import { AttachmentBlock } from './AttachmentBlock';
import { InkBlock } from './InkBlock';
import { Popover } from '../../shared/ui/Popover';
import '../../desktop/canvas/CanvasToolbar.css';

export const BlockView = memo(function BlockView({
  block,
  outlineLabels,
  selected,
  soloSelected,
  showResize,
  onStartMove,
  onStartResize,
  onStartResizeHeight,
  onStartResizeCorner,
}: {
  block: Block;
  outlineLabels?: OutlineEntry[];
  selected: boolean;
  soloSelected: boolean;
  showResize: boolean;
  onStartMove: (event: React.PointerEvent, id: string, collapseOnClick?: boolean | 'toggle') => void;
  onStartResize: (event: React.PointerEvent, id: string) => void;
  onStartResizeHeight: (event: React.PointerEvent, id: string) => void;
  onStartResizeCorner: (
    event: React.PointerEvent,
    id: string,
    corner?: 'se' | 'ne' | 'sw' | 'nw',
  ) => void;
}) {
  const deleteBlock = useStore((s) => s.deleteBlock);
  const bringToFront = useStore((s) => s.bringToFront);
  const readMode = useStore((s) => s.readMode);
  const isFocusedBlock = useStore((s) => s.focusBlockId === block.id);
  const consumeFocus = useStore((s) => s.consumeFocus);

  const rootRef = useRef<HTMLDivElement>(null);
  const bgTriggerRef = useRef<HTMLButtonElement>(null);
  const [bgMenuOpen, setBgMenuOpen] = useState(false);
  const [recentBgColors, setRecentBgColors] = useState<string[]>(() => readRecentBlockBgColors());

  useEffect(() => {
    const sync = () => setRecentBgColors(readRecentBlockBgColors());
    window.addEventListener(RECENT_BLOCK_BG_EVENT, sync);
    return () => window.removeEventListener(RECENT_BLOCK_BG_EVENT, sync);
  }, []);

  /**
   * An empty text box is just a caret on the page: no frame, no move bar, no
   * placeholder. OneNote only shows the container once there is something in
   * it, which is also what keeps "click blank page to type" unobtrusive.
   */
  const isEmpty = block.type === 'text' && isVisuallyEmpty(block.html);

  useEffect(() => {
    if (!isFocusedBlock) return;
    consumeFocus();
    const root = rootRef.current;
    if (!root) return;
    root.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const editable = root.querySelector<HTMLElement>('.block-editable, .cell-editable');
    editable?.focus();
  }, [isFocusedBlock, consumeFocus]);

  /**
   * Clicking anywhere on the box picks it. A plain click replaces the
   * selection unless the box is already part of it — that way dragging one of
   * several picked boxes moves the whole set instead of dropping back to one.
   */
  const handleSelect = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = useStore.getState();
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      state.selectBlock(block.id, true);
    } else if (!state.selection.includes(block.id)) {
      state.selectBlock(block.id, false);
    }
    state.bringToFront(block.id);
  };

  /**
   * Body press: Ctrl/Cmd/Shift + click toggles this block in the selection
   * without focusing text (and still lets Ctrl+drag move with grid snap).
   * Plain press on one of several picked boxes moves the group on drag, or
   * collapses to this box for editing on a stationary click.
   */
  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const state = useStore.getState();
    if (state.readMode) return;
    const toggleMod = event.ctrlKey || event.metaKey || event.shiftKey;
    const isSelected = state.selection.includes(block.id);
    if (toggleMod) {
      event.preventDefault();
      event.stopPropagation();
      if (isSelected && !block.positionLocked) {
        onStartMove(event, block.id, 'toggle');
        return;
      }
      state.selectBlock(block.id, true);
      state.bringToFront(block.id);
      return;
    }
    const inMultiSelection = state.selection.length > 1 && isSelected;
    if (inMultiSelection && !block.positionLocked) {
      event.preventDefault();
      onStartMove(event, block.id, true);
      return;
    }
    if (
      block.type !== 'text'
      && block.type !== 'table'
      && !(event.target instanceof Element && event.target.closest('input, textarea, select, button'))
    ) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !rootRef.current?.contains(active)) {
        active.blur();
      }
    }
    handleSelect(event);
  };

  const handleDelete = () => {
    const state = useStore.getState();
    if (state.selection.length > 1 && state.selection.includes(block.id)) {
      state.deleteSelection();
    } else {
      deleteBlock(block.id);
    }
  };

  const handleCopy = () => {
    const state = useStore.getState();
    if (!(state.selection.length > 1 && state.selection.includes(block.id))) {
      state.selectBlock(block.id, false);
    }
    const next = useStore.getState();
    next.copySelection();
    const picked = next.blocks.filter((item) => next.selection.includes(item.id));
    if (picked.length === 1 && picked[0].type === 'image' && picked[0].image?.assetId) {
      void copyImageAssetToClipboard(picked[0].image.assetId).catch(() => {
        /* Clipboard permission denied; the internal copy still works. */
      });
    }
  };

  const applyBlockBg = (value: string | null, closePopover = true) => {
    const state = useStore.getState();
    if (!(state.selection.length > 1 && state.selection.includes(block.id))) {
      state.selectBlock(block.id, false);
    }
    useStore.getState().setSelectionBg(value);
    if (closePopover) setBgMenuOpen(false);
  };

  const customBg = normalizeCustomBlockBg(block.bg);

  return (
    <div
      ref={rootRef}
      className={cx(
        'block',
        `block-${block.type}`,
        customBg ? 'block-bg-custom' : block.bg ? `block-bg-${block.bg}` : '',
        selected ? 'is-selected' : '',
        soloSelected ? 'solo-selected' : '',
        block.positionLocked ? 'is-position-locked' : '',
        isEmpty ? 'is-empty' : '',
      )}
      data-block-id={block.id}
      style={{
        left: block.x,
        top: block.y + PAGE_TITLE_BAND,
        width: block.width,
        /* minHeight, not height: content can still grow past the pinned size. */
        minHeight: block.height ?? undefined,
        zIndex: block.z,
        ...(customBg ? { '--block-custom-bg': customBg } as React.CSSProperties : {}),
      }}
      onPointerDown={handlePointerDown}
    >
      {/* OneNote-style move bar: the entire top strip moves the container, so a
          drag inside the text keeps meaning "select this text". */}
      {!readMode && (
      <div
          className="move-bar"
          contentEditable={false}
          title={block.positionLocked ? '位置已锁定（右键更多操作）' : '拖动顶部移动（右键更多操作）'}
          aria-label={block.positionLocked ? '位置已锁定' : '拖动顶部移动区块'}
          data-movable={!block.positionLocked}
          onPointerDown={(event) => {
            const toggleMod = event.ctrlKey || event.metaKey || event.shiftKey;
            const isSelected = useStore.getState().selection.includes(block.id);
            if (toggleMod && block.positionLocked) {
              event.preventDefault();
              event.stopPropagation();
              useStore.getState().selectBlock(block.id, true);
              return;
            }
            onStartMove(event, block.id, toggleMod && isSelected ? 'toggle' : false);
          }}
        >
        <div
          className="move-bar-actions"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            ref={bgTriggerRef}
            type="button"
            className="move-bar-bg-btn"
            title="切换底色"
            aria-label="切换底色"
            aria-expanded={bgMenuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setBgMenuOpen((open) => !open);
            }}
          >
            <i
              className={`move-bar-bg-dot ${customBg ? 'is-custom' : `is-${block.bg ?? 'none'}`}`}
              style={customBg ? { background: customBg } : undefined}
              aria-hidden="true"
            />
            <span>底色</span>
          </button>
          {bgMenuOpen && (
            <Popover
              anchorRef={bgTriggerRef}
              align="end"
              preserveFocus
              ariaLabel="选择内容块底色"
              onClose={() => setBgMenuOpen(false)}
            >
              <div className="block-bg-popover" role="group" aria-label="选择内容块底色">
                <div className="block-bg-row">
                  {BLOCK_BG_OPTIONS.map((option) => (
                    <button
                      key={option.label}
                      type="button"
                      className={`block-bg-swatch is-${option.value ?? 'none'} ${(block.bg ?? null) === option.value ? 'is-current' : ''}`}
                      title={option.label}
                      aria-label={option.label}
                      aria-pressed={(block.bg ?? null) === option.value}
                      onClick={(e) => {
                        e.stopPropagation();
                        applyBlockBg(option.value);
                      }}
                    />
                  ))}
                  <label
                    className={`block-bg-swatch block-bg-custom-trigger ${customBg ? 'is-current' : ''}`}
                    title="自定义底色"
                    aria-label="自定义底色"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="color"
                      className="block-bg-color-input"
                      aria-label="选择自定义底色"
                      value={customBg ?? recentBgColors[0] ?? '#a78bfa'}
                      onInput={(e) => {
                        const hex = normalizeCustomBlockBg((e.target as HTMLInputElement).value);
                        if (hex) applyBlockBg(hex, false);
                      }}
                      onChange={(e) => {
                        const hex = normalizeCustomBlockBg(e.target.value);
                        if (hex) {
                          setRecentBgColors(rememberBlockBgColor(hex));
                          applyBlockBg(hex, true);
                        }
                      }}
                    />
                  </label>
                </div>
                {recentBgColors.length > 0 && (
                  <div className="block-bg-recent-row" role="group" aria-label="最近使用的自定义底色">
                    <span className="block-bg-recent-label">最近</span>
                    {recentBgColors.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className={`block-bg-swatch ${customBg?.toLowerCase() === hex ? 'is-current' : ''}`}
                        style={{ background: hex }}
                        title={`自定义颜色 ${hex.toUpperCase()}`}
                        aria-label={`自定义颜色 ${hex.toUpperCase()}`}
                        aria-pressed={customBg?.toLowerCase() === hex}
                        onClick={(e) => {
                          e.stopPropagation();
                          setRecentBgColors(rememberBlockBgColor(hex));
                          applyBlockBg(hex);
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </Popover>
          )}
          <button
            type="button"
            title={block.positionLocked ? '解锁位置' : '锁定位置'}
            aria-label={block.positionLocked ? '解锁位置' : '锁定位置'}
            aria-pressed={!!block.positionLocked}
            onClick={(e) => {
              e.stopPropagation();
              useStore.getState().updateBlock(block.id, { positionLocked: !block.positionLocked });
            }}
          >
            <FluentIcon icon={block.positionLocked ? LockClosed24Regular : LockOpen24Regular} size={13} />
            <span>{block.positionLocked ? '解锁' : '锁定'}</span>
          </button>
          <button
            type="button"
            title="复制"
            onClick={(e) => {
              e.stopPropagation();
              handleCopy();
            }}
          >
            <FluentIcon icon={Copy24Regular} size={13} />
            <span>复制</span>
          </button>
          <button
            type="button"
            title="删除"
            onClick={(e) => {
              e.stopPropagation();
              handleDelete();
            }}
          >
            <FluentIcon icon={Dismiss24Regular} size={13} />
            <span>删除</span>
          </button>
        </div>
      </div>
      )}

      <div className="block-body">
        {block.type === 'text' && <TextBlock block={block} outlineLabels={outlineLabels} />}
        {block.type === 'table' && (
          <TableBlock
            block={block}
            onDeleteTable={() => {
              useStore.getState().deleteBlock(block.id);
              useStore.getState().notify('已删除整个表格（Ctrl+Z 可撤销）');
            }}
          />
        )}
        {block.type === 'image' && <ImageBlock block={block} />}
        {block.type === 'attachment' && <AttachmentBlock block={block} />}
        {block.type === 'ink' && <InkBlock block={block} selected={selected} />}
      </div>

      {!readMode && showResize && !isEmpty && !block.positionLocked && (
        <div
          className="resize-edge"
          title="拖动调整宽度"
          onPointerDown={(event) => onStartResize(event, block.id)}
        />
      )}

      {!readMode && showResize && !isEmpty && !block.positionLocked && (
        <div
          className="resize-edge-bottom"
          title="拖动调整高度"
          onPointerDown={(event) => onStartResizeHeight(event, block.id)}
        />
      )}

      {!readMode && showResize && !isEmpty && !block.positionLocked && (
        <div
          className="resize-corner is-se"
          title="拖动同时调整宽高"
          onPointerDown={(event) => onStartResizeCorner(event, block.id, 'se')}
        />
      )}

      {/* Pictures and ink blocks get all four corners so the grip is easy to find. */}
      {!readMode && (block.type === 'image' || block.type === 'ink') && showResize && !isEmpty && !block.positionLocked && (
        <>
          <div
            className="resize-corner is-nw"
            title="拖动缩放图片"
            onPointerDown={(event) => onStartResizeCorner(event, block.id, 'nw')}
          />
          <div
            className="resize-corner is-ne"
            title="拖动缩放图片"
            onPointerDown={(event) => onStartResizeCorner(event, block.id, 'ne')}
          />
          <div
            className="resize-corner is-sw"
            title="拖动缩放图片"
            onPointerDown={(event) => onStartResizeCorner(event, block.id, 'sw')}
          />
        </>
      )}
    </div>
  );
});
