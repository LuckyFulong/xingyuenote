import { useState } from 'react';
import {
  Add24Regular,
  Attach24Regular,
  BookOpen24Regular,
  ClipboardPaste24Regular,
  Copy20Regular,
  Delete20Regular,
  Dismiss24Regular,
  DocumentText24Regular,
  Edit24Regular,
  Image24Regular,
  LockClosed24Regular,
  Map24Regular,
  Mic24Regular,
  Search24Regular,
  Table24Regular,
  TextBulletListTree24Regular,
} from '@fluentui/react-icons';
import {
  AlignBottomCrispIcon,
  AlignCenterHCrispIcon,
  AlignLeftCrispIcon,
  AlignMiddleVCrispIcon,
  AlignRightCrispIcon,
  AlignTopCrispIcon,
  DistributeHCrispIcon,
  DistributeVCrispIcon,
} from '../../shared/ui/ToolbarIcons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { ContextMenu } from '../../shared/ui/ContextMenu';
import { useStore } from '../../store';
import {
  BLOCK_BG_OPTIONS,
  BLOCK_DEFAULT_WIDTH,
  normalizeCustomBlockBg,
  PAGE_TITLE_BAND,
  readRecentBlockBgColors,
  rememberBlockBgColor,
  type Block,
  type Page,
} from '../../types';
import { buildInlineTableHtml } from '../../editor';
import { markdownToHtml } from '../../markdownImport';
import { insertInlineImageDesktop } from '../../inlineImageInsert';
import { audioRecorder } from '../../features/audio/audioRecorder';
import { saveImageAs } from '../../features/blocks/saveImageAs';
import { useUiPreferences } from '../../features/settings/uiPreferences';
import { pickFile } from '../../utils';

export interface CanvasSelectionToolbarProps {
  selectionBox: { x: number; y: number; w: number; h: number } | null;
  selectionCount: number;
  selectionToolbarLeft: number | null;
  movableSelectionCount: number;
  selectionSizes: () => Record<string, { width: number; height: number }>;
  alignSelection: (dir: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom', sizes?: Record<string, { width: number; height: number }>) => void;
  distributeSelection: (axis: 'horizontal' | 'vertical', sizes?: Record<string, { width: number; height: number }>) => void;
  duplicateSelection: () => void;
  deleteSelection: () => void;
}

export function CanvasSelectionToolbar({
  selectionBox,
  selectionCount,
  selectionToolbarLeft,
  movableSelectionCount,
  selectionSizes,
  alignSelection,
  distributeSelection,
  duplicateSelection,
  deleteSelection,
}: CanvasSelectionToolbarProps) {
  if (!selectionBox || selectionCount <= 1) return null;
  return (
    <div
      className="selection-actions"
      aria-label="所选内容操作"
      style={{
        left: selectionToolbarLeft ?? (selectionBox.x + selectionBox.w / 2),
        top: Math.max(4, selectionBox.y - 46),
      }}
    >
      <span className="selection-count">已选 {selectionCount} 项</span>
      <span className="selection-sep" aria-hidden="true" />
      <button type="button" title="左对齐" aria-label="左对齐" disabled={movableSelectionCount < 2} onPointerDown={(e) => e.stopPropagation()} onClick={() => alignSelection('left', selectionSizes())}><AlignLeftCrispIcon /></button>
      <button type="button" title="水平居中对齐" aria-label="水平居中对齐" disabled={movableSelectionCount < 2} onPointerDown={(e) => e.stopPropagation()} onClick={() => alignSelection('center', selectionSizes())}><AlignCenterHCrispIcon /></button>
      <button type="button" title="右对齐" aria-label="右对齐" disabled={movableSelectionCount < 2} onPointerDown={(e) => e.stopPropagation()} onClick={() => alignSelection('right', selectionSizes())}><AlignRightCrispIcon /></button>
      <span className="selection-sep" aria-hidden="true" />
      <button type="button" title="顶端对齐" aria-label="顶端对齐" disabled={movableSelectionCount < 2} onPointerDown={(e) => e.stopPropagation()} onClick={() => alignSelection('top', selectionSizes())}><AlignTopCrispIcon /></button>
      <button type="button" title="垂直居中对齐" aria-label="垂直居中对齐" disabled={movableSelectionCount < 2} onPointerDown={(e) => e.stopPropagation()} onClick={() => alignSelection('middle', selectionSizes())}><AlignMiddleVCrispIcon /></button>
      <button type="button" title="底端对齐" aria-label="底端对齐" disabled={movableSelectionCount < 2} onPointerDown={(e) => e.stopPropagation()} onClick={() => alignSelection('bottom', selectionSizes())}><AlignBottomCrispIcon /></button>
      <span className="selection-sep" aria-hidden="true" />
      <button type="button" title="水平等距分布" aria-label="水平等距分布" disabled={movableSelectionCount < 3} onPointerDown={(e) => e.stopPropagation()} onClick={() => distributeSelection('horizontal', selectionSizes())}><DistributeHCrispIcon /></button>
      <button type="button" title="垂直等距分布" aria-label="垂直等距分布" disabled={movableSelectionCount < 3} onPointerDown={(e) => e.stopPropagation()} onClick={() => distributeSelection('vertical', selectionSizes())}><DistributeVCrispIcon /></button>
      <span className="selection-sep" aria-hidden="true" />
      <button
        type="button"
        title="创建副本 (Ctrl+D)"
        aria-label="创建副本"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => duplicateSelection()}
      >
        <FluentIcon icon={Copy20Regular} size={17} />
      </button>
      <button
        type="button"
        title="删除 (Del)"
        aria-label="删除"
        className="danger"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => deleteSelection()}
      >
        <FluentIcon icon={Delete20Regular} size={17} />
      </button>
    </div>
  );
}

export interface CanvasMinimapProps {
  visible: boolean;
  minimapOpen: boolean;
  onToggleMinimap: () => void;
  displayBlocks: Block[];
  selection: string[];
  canvasWidth: number;
  canvasHeight: number;
  baseWidth: number;
  viewportHeight: number;
  zoom: number;
  scrollPos: { left: number; top: number };
  scrollEl: HTMLDivElement | null;
}

export function CanvasMinimap({
  visible,
  minimapOpen,
  onToggleMinimap,
  displayBlocks,
  selection,
  canvasWidth,
  canvasHeight,
  baseWidth,
  viewportHeight,
  zoom,
  scrollPos,
  scrollEl,
}: CanvasMinimapProps) {
  if (!visible || displayBlocks.length === 0) return null;
  const maxW = 168;
  const maxH = 112;
  const scale = Math.min(maxW / Math.max(1, canvasWidth), maxH / Math.max(1, canvasHeight));
  const boxW = Math.max(56, Math.round(canvasWidth * scale));
  const boxH = Math.max(40, Math.round(canvasHeight * scale));
  const viewW = Math.min(boxW, Math.max(12, (baseWidth / (zoom || 1)) * scale));
  const viewH = Math.min(boxH, Math.max(10, (viewportHeight / (zoom || 1)) * scale));
  const viewL = Math.min(Math.max(0, (scrollPos.left / (zoom || 1)) * scale), Math.max(0, boxW - viewW));
  const viewT = Math.min(Math.max(0, (scrollPos.top / (zoom || 1)) * scale), Math.max(0, boxH - viewH));

  const jumpToPoint = (box: HTMLElement, clientX: number, clientY: number, smooth: boolean) => {
    if (!scrollEl) return;
    const r = box.getBoundingClientRect();
    const cx = (clientX - r.left) / scale;
    const cy = (clientY - r.top) / scale;
    scrollEl.scrollTo({
      left: Math.max(0, cx * zoom - scrollEl.clientWidth / 2),
      top: Math.max(0, cy * zoom - scrollEl.clientHeight / 2),
      behavior: smooth ? 'smooth' : 'auto',
    });
  };

  return (
    <div className="canvas-minimap" aria-label="画布导览与小地图">
      {minimapOpen && (
        <div
          className="canvas-minimap-box"
          style={{ width: boxW, height: boxH }}
          title="点击或按住拖动跳转到对应位置"
          onPointerDown={(event) => {
            if (event.button !== 0 || !scrollEl) return;
            event.preventDefault();
            event.stopPropagation();
            const box = event.currentTarget;
            box.setPointerCapture(event.pointerId);
            let dragged = false;
            const startX = event.clientX;
            const startY = event.clientY;
            jumpToPoint(box, event.clientX, event.clientY, false);
            const onMove = (move: PointerEvent) => {
              if (Math.hypot(move.clientX - startX, move.clientY - startY) > 2) dragged = true;
              jumpToPoint(box, move.clientX, move.clientY, false);
            };
            const onUp = () => {
              if (!dragged) jumpToPoint(box, startX, startY, true);
              box.removeEventListener('pointermove', onMove);
              box.removeEventListener('pointerup', onUp);
              box.removeEventListener('pointercancel', onUp);
            };
            box.addEventListener('pointermove', onMove);
            box.addEventListener('pointerup', onUp);
            box.addEventListener('pointercancel', onUp);
          }}
        >
          {displayBlocks.map((b) => (
            <div
              key={b.id}
              className={`canvas-minimap-block ${selection.includes(b.id) ? 'is-selected' : ''}`}
              style={{
                left: b.x * scale,
                top: (b.y + PAGE_TITLE_BAND) * scale,
                width: Math.max(4, b.width * scale),
                height: Math.max(3, (b.height ?? 48) * scale),
              }}
            />
          ))}
          <div
            className="canvas-minimap-viewport"
            style={{
              left: viewL,
              top: viewT,
              width: viewW,
              height: viewH,
            }}
          />
        </div>
      )}
      <div className="canvas-minimap-actions">
        <button
          type="button"
          className={`canvas-mini-btn ${minimapOpen ? 'is-active' : ''}`}
          title={minimapOpen ? '收起小地图' : '展开画布小地图'}
          aria-label="画布小地图"
          aria-expanded={minimapOpen}
          onClick={onToggleMinimap}
        >
          <FluentIcon icon={Map24Regular} size={14} />
        </button>
      </div>
    </div>
  );
}

export interface CanvasContextMenusProps {
  blockMenu: { id: string; x: number; y: number } | null;
  canvasMenu: { x: number; y: number; canvasX: number; canvasY: number } | null;
  page: Page | undefined;
  blocks: Block[];
  baseWidth: number;
  clipboardCount: number;
  clipboardSource: string | null;
  outlineOpen: boolean;
  onCloseBlockMenu: () => void;
  onCloseCanvasMenu: () => void;
  onAddTextBlock: (pageId: string, x: number, y: number, html?: string, options?: { precisePosition?: boolean }) => string;
  onPasteIntoCanvasAt: (x: number, y: number) => Promise<void>;
  onAddAttachmentBlock: (pageId: string, x: number, y: number, blob: Blob, name: string, mime: string) => Promise<string>;
  onToggleOutline: () => void;
}

export function CanvasContextMenus({
  blockMenu,
  canvasMenu,
  page,
  blocks,
  baseWidth,
  clipboardCount,
  clipboardSource,
  outlineOpen,
  onCloseBlockMenu,
  onCloseCanvasMenu,
  onAddTextBlock,
  onPasteIntoCanvasAt,
  onAddAttachmentBlock,
  onToggleOutline,
}: CanvasContextMenusProps) {
  return (
    <>
      {blockMenu && (() => {
        const targetBlock = blocks.find((b) => b.id === blockMenu.id);
        return (
        <ContextMenu
          x={blockMenu.x}
          y={blockMenu.y}
          label="内容块操作"
          className="block-menu"
          onClose={onCloseBlockMenu}
        >
          {targetBlock?.type === 'image' && targetBlock.image && (
            <>
              <button
                className="menu-item"
                onClick={() => {
                  useStore.getState().openLightbox(targetBlock.image!.assetId);
                  onCloseBlockMenu();
                }}
              >
                查看大图
              </button>
              <button
                className="menu-item"
                onClick={() => {
                  const img = targetBlock.image!;
                  onCloseBlockMenu();
                  void saveImageAs({
                    assetId: img.assetId,
                    caption: img.caption,
                    crop: img.crop,
                  });
                }}
              >
                图片另存为…
              </button>
              {targetBlock.image.ocrText?.trim() && (
                <button
                  className="menu-item"
                  onClick={() => {
                    const text = targetBlock.image!.ocrText!.trim();
                    void navigator.clipboard?.writeText(text).then(
                      () => useStore.getState().notify(`已复制图片文字（${text.length} 字）`),
                      () => useStore.getState().notify('复制失败，请检查剪贴板权限'),
                    );
                    onCloseBlockMenu();
                  }}
                >
                  复制已识别文字
                </button>
              )}
              <div className="menu-sep" />
            </>
          )}
          <button className="menu-item" onClick={() => { useStore.getState().copySelection(); onCloseBlockMenu(); }}>复制块</button>
          <button className="menu-item" onClick={() => { useStore.getState().cutSelection(); onCloseBlockMenu(); }}>剪切块</button>
          <button
            className="menu-item"
            disabled={clipboardCount === 0 || clipboardSource !== 'blocks'}
            onClick={() => { useStore.getState().pasteClipboard(); onCloseBlockMenu(); }}
          >
            粘贴块
          </button>
          <div className="menu-sep" />
          <button className="menu-item" onClick={() => { useStore.getState().duplicateSelection(); onCloseBlockMenu(); }}>创建副本</button>
          <button className="menu-item" onClick={() => { useStore.getState().bringSelectionToFront(); onCloseBlockMenu(); }}>移到顶层</button>
          <button className="menu-item" onClick={() => { useStore.getState().sendSelectionToBack(); onCloseBlockMenu(); }}>移到底层</button>
          <div className="menu-sep" />
          {(() => {
            const activeBg = blocks.find((b) => b.id === blockMenu.id)?.bg ?? null;
            const activeCustomBg = normalizeCustomBlockBg(activeBg);
            const recentColors = readRecentBlockBgColors();
            return (
              <>
                <div className="menu-palette">
                  <span className="menu-palette-label">底色</span>
                  {BLOCK_BG_OPTIONS.map((option) => (
                    <button
                      key={option.label}
                      className={`menu-swatch ${activeBg === option.value ? 'is-on' : ''}`}
                      style={{
                        background:
                          option.value === null
                            ? 'repeating-conic-gradient(#ccc 0% 25%, #fff 0% 50%) 50% / 8px 8px'
                            : option.preview,
                      }}
                      title={option.label}
                      aria-label={option.label}
                      onClick={() => {
                        useStore.getState().setSelectionBg(option.value);
                        onCloseBlockMenu();
                      }}
                    />
                  ))}
                  <label
                    className={`menu-swatch menu-swatch-custom ${activeCustomBg ? 'is-on' : ''}`}
                    title="自定义底色"
                    aria-label="自定义底色"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="color"
                      className="block-bg-color-input"
                      aria-label="选择自定义底色"
                      value={activeCustomBg ?? recentColors[0] ?? '#a78bfa'}
                      onInput={(e) => {
                        const hex = normalizeCustomBlockBg((e.target as HTMLInputElement).value);
                        if (hex) useStore.getState().setSelectionBg(hex);
                      }}
                      onChange={(e) => {
                        const hex = normalizeCustomBlockBg(e.target.value);
                        if (hex) {
                          rememberBlockBgColor(hex);
                          useStore.getState().setSelectionBg(hex);
                          onCloseBlockMenu();
                        }
                      }}
                    />
                  </label>
                </div>
                {recentColors.length > 0 && (
                  <div className="menu-palette menu-palette-recent">
                    <span className="menu-palette-label">最近</span>
                    {recentColors.map((hex) => (
                      <button
                        key={hex}
                        className={`menu-swatch ${activeCustomBg?.toLowerCase() === hex ? 'is-on' : ''}`}
                        style={{ background: hex }}
                        title={`自定义颜色 ${hex.toUpperCase()}`}
                        aria-label={`自定义颜色 ${hex.toUpperCase()}`}
                        onClick={() => {
                          rememberBlockBgColor(hex);
                          useStore.getState().setSelectionBg(hex);
                          onCloseBlockMenu();
                        }}
                      />
                    ))}
                  </div>
                )}
              </>
            );
          })()}
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => {
              const state = useStore.getState();
              const target = state.blocks.find((b) => b.id === blockMenu.id);
              if (target) state.updateBlock(target.id, { positionLocked: !target.positionLocked });
              onCloseBlockMenu();
            }}
          >
            {blocks.find((b) => b.id === blockMenu.id)?.positionLocked ? '解锁位置' : '锁定位置'}
          </button>
          <button
            className="menu-item danger"
            onClick={() => {
              useStore.getState().deleteSelection();
              onCloseBlockMenu();
            }}
          >
            删除
          </button>
        </ContextMenu>
        );
      })()}

      {canvasMenu && page && (
        <ContextMenu
          x={canvasMenu.x}
          y={canvasMenu.y}
          label="画布操作"
          className="canvas-context-menu"
          onClose={onCloseCanvasMenu}
        >
          <button
            className="menu-item"
            onClick={() => {
              onAddTextBlock(page.id, canvasMenu.canvasX, canvasMenu.canvasY);
              onCloseCanvasMenu();
            }}
          >
            <FluentIcon icon={Add24Regular} size={14} /> 新建文本框
          </button>
          <button
            className="menu-item"
            onClick={() => {
              const target = canvasMenu;
              onCloseCanvasMenu();
              void onPasteIntoCanvasAt(target.canvasX, target.canvasY);
            }}
          >
            <FluentIcon icon={ClipboardPaste24Regular} size={14} /> 粘贴
          </button>
          <button
            className="menu-item"
            onClick={async () => {
              const target = canvasMenu;
              onCloseCanvasMenu();
              try {
                const raw = await navigator.clipboard?.readText?.();
                if (!raw?.trim()) {
                  useStore.getState().notify('剪贴板为空，请先复制 Markdown 文本');
                  return;
                }
                const html = markdownToHtml(raw);
                onAddTextBlock(page.id, target.canvasX, target.canvasY, html || '<p><br></p>');
                useStore.getState().notify('已粘贴并转换为 Markdown 富文本');
              } catch {
                useStore.getState().notify('无法读取剪贴板，请允许剪贴板权限');
              }
            }}
          >
            <FluentIcon icon={DocumentText24Regular} size={14} /> 粘贴为 Markdown 富文本
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => {
              const target = canvasMenu;
              onCloseCanvasMenu();
              const maxX = Math.max(16, baseWidth - BLOCK_DEFAULT_WIDTH - 24);
              const x = Math.round(Math.min(Math.max(0, target.canvasX), maxX));
              const y = Math.round(Math.max(0, target.canvasY));
              const id = onAddTextBlock(page.id, x, y, buildInlineTableHtml(3, 3), { precisePosition: true });
              if (id) {
                window.requestAnimationFrame(() => {
                  const firstCell = document.querySelector<HTMLElement>(
                    `[data-block-id="${CSS.escape(id)}"] table.inline-table td`,
                  );
                  if (!firstCell) return;
                  const editable = firstCell.closest<HTMLElement>('.block-editable');
                  editable?.focus();
                  const range = document.createRange();
                  range.selectNodeContents(firstCell);
                  range.collapse(true);
                  const sel = window.getSelection();
                  sel?.removeAllRanges();
                  sel?.addRange(range);
                });
              }
            }}
          >
            <FluentIcon icon={Table24Regular} size={14} /> 插入表格 (3×3)
          </button>
          <button
            className="menu-item"
            onClick={async () => {
              const target = canvasMenu;
              onCloseCanvasMenu();
              const file = await pickFile('image/*');
              if (file) await insertInlineImageDesktop(page.id, target.canvasX, target.canvasY, file, { forceNewBlock: true });
            }}
          >
            <FluentIcon icon={Image24Regular} size={14} /> 插入图片
          </button>
          <button
            className="menu-item"
            onClick={async () => {
              const target = canvasMenu;
              onCloseCanvasMenu();
              const file = await pickFile('*/*');
              if (!file) return;
              if (file.type.startsWith('image/')) await insertInlineImageDesktop(page.id, target.canvasX, target.canvasY, file, { forceNewBlock: true });
              else await onAddAttachmentBlock(page.id, target.canvasX, target.canvasY, file, file.name, file.type);
            }}
          >
            <FluentIcon icon={Attach24Regular} size={14} /> 插入附件
          </button>
          <button
            className="menu-item"
            onClick={async () => {
              const target = canvasMenu;
              onCloseCanvasMenu();
              const state = useStore.getState();
              if (state.demoMode) {
                state.notify('演示模式下无法录制语音笔记');
                return;
              }
              if (state.readMode) {
                state.notify('只读模式下无法插入录音');
                return;
              }
              try {
                await audioRecorder.start(page.id, { x: target.canvasX, y: target.canvasY });
              } catch (err) {
                state.notify(`无法开始录音：${err instanceof Error ? err.message : String(err)}`);
              }
            }}
          >
            <FluentIcon icon={Mic24Regular} size={14} /> 插入录音
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => {
              onToggleOutline();
              onCloseCanvasMenu();
            }}
          >
            <FluentIcon icon={TextBulletListTree24Regular} size={14} /> {outlineOpen ? '隐藏页内目录' : '显示页内目录'}
          </button>
        </ContextMenu>
      )}
    </>
  );
}

export interface CanvasLockShieldProps {
  sectionLocked: boolean;
  lockTargetKind: 'section' | 'page';
  lockTargetId: string;
  lockTargetName?: string;
  lockHint?: string;
}

export function CanvasLockShield({
  sectionLocked,
  lockTargetKind,
  lockTargetId,
  lockTargetName,
  lockHint,
}: CanvasLockShieldProps) {
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockError, setUnlockError] = useState('');

  return (
    <div className="canvas-lock-shield" role="region" aria-label="受密码保护的笔记">
      <div className="canvas-lock-card">
        <div className="canvas-lock-icon"><FluentIcon icon={LockClosed24Regular} size={28} /></div>
        <h2>此{sectionLocked ? '分节' : '页面'}已受密码保护</h2>
        <p className="canvas-lock-subtitle">
          {sectionLocked ? `分节「${lockTargetName}」` : `页面「${lockTargetName || '未命名页面'}」`}已锁定，输入密码后即可查看与编辑。
        </p>
        {lockHint && <p className="canvas-lock-hint">密码提示：{lockHint}</p>}
        <form
          className="canvas-lock-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!unlockPassword.trim()) {
              setUnlockError('请输入密码');
              return;
            }
            try {
              const ok = await useStore.getState().unlockTarget(lockTargetKind, lockTargetId, unlockPassword);
              if (!ok) {
                setUnlockError('密码不正确，请重试');
              } else {
                setUnlockPassword('');
                setUnlockError('');
              }
            } catch (err) {
              setUnlockError(err instanceof Error ? err.message : '无法验证密码');
            }
          }}
        >
          <input
            type="password"
            aria-label="输入解锁密码"
            placeholder="输入密码解锁…"
            autoFocus
            value={unlockPassword}
            onChange={(e) => { setUnlockPassword(e.target.value); setUnlockError(''); }}
          />
          <button type="submit" className="btn primary">解锁</button>
        </form>
        {unlockError && <p className="canvas-lock-error" role="alert">{unlockError}</p>}
      </div>
    </div>
  );
}

export interface CanvasOutlineDrawerProps {
  outlineOpen: boolean;
  outlineNumbering: boolean;
  tocItems: Array<{ blockId: string; index: number; level: number; label: string; text: string }>;
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  onToggleOutline: (open?: boolean) => void;
}

export function CanvasOutlineDrawer({
  outlineOpen,
  outlineNumbering,
  tocItems,
  surfaceRef,
  onToggleOutline,
}: CanvasOutlineDrawerProps) {
  const readMode = useStore((s) => s.readMode);
  const toggleReadMode = useStore((s) => s.toggleReadMode);
  const { focusWritingMode } = useUiPreferences();

  return (
    <>
      {!focusWritingMode && (
        <div className="canvas-top-fabs">
          {readMode && (
            <div className="canvas-readonly-pill" role="status">
              <FluentIcon icon={BookOpen24Regular} size={13} />
              <span>只读中</span>
              <button
                type="button"
                aria-label="退出只读模式，恢复编辑"
                onClick={() => toggleReadMode(false)}
              >
                退出
              </button>
            </div>
          )}
          <button
            type="button"
            className={`canvas-top-icon-btn ${readMode ? 'is-active' : ''}`}
            aria-pressed={readMode}
            aria-label={readMode ? '退出只读模式' : '只读模式'}
            title={readMode ? '退出只读模式 (Ctrl+Shift+R)' : '只读模式 (Ctrl+Shift+R)'}
            onClick={() => toggleReadMode(!readMode)}
          >
            <FluentIcon icon={readMode ? Edit24Regular : BookOpen24Regular} size={16} />
          </button>
          <button
            type="button"
            className="canvas-top-icon-btn"
            aria-label="在当前页面搜索"
            title="页内搜索（打开侧边搜索栏）"
            onClick={() => {
              useStore.getState().toggleSearch(true, 'page');
              window.dispatchEvent(new CustomEvent('mynote:open-page-search'));
            }}
          >
            <FluentIcon icon={Search24Regular} size={16} />
          </button>
          <button
            type="button"
            className={`canvas-top-icon-btn ${outlineOpen ? 'is-active' : ''}`}
            aria-expanded={outlineOpen}
            aria-label="页内大纲目录"
            title={outlineOpen ? '隐藏页内目录' : (tocItems.length > 0 ? `页内目录 (${tocItems.length})` : '页内目录')}
            onClick={() => onToggleOutline()}
          >
            <FluentIcon icon={TextBulletListTree24Regular} size={16} />
            {tocItems.length > 0 && !outlineOpen && <span className="canvas-top-icon-dot" aria-hidden="true" />}
          </button>
        </div>
      )}
      {!focusWritingMode && outlineOpen && (
        <aside className="page-outline-drawer" aria-label="页内目录导航">
          <div className="page-outline-head">
            <span><FluentIcon icon={TextBulletListTree24Regular} size={14} /> 页内目录</span>
            <button type="button" className="icon-btn xs" title="关闭目录" aria-label="关闭目录" onClick={() => onToggleOutline(false)}>
              <FluentIcon icon={Dismiss24Regular} size={13} />
            </button>
          </div>
          {tocItems.length === 0 ? (
            <div className="page-outline-empty">当前页面暂无标题，插入标题 1~4 后会在此自动生成导航目录。</div>
          ) : (
            <div className="page-outline-list" role="navigation" aria-label="标题列表">
              {tocItems.map((entry, idx) => (
                <button
                  key={`${entry.blockId}:${entry.index}:${idx}`}
                  type="button"
                  className={`page-outline-item is-level-${Math.min(entry.level, 4)}`}
                  style={{ paddingLeft: 10 + (Math.min(entry.level, 4) - 1) * 12 }}
                  onClick={() => {
                    const blockEl = surfaceRef.current?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(entry.blockId)}"]`);
                    const headings = blockEl?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6');
                    const target = headings?.item(entry.index) ?? blockEl;
                    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    useStore.getState().locateBlock(entry.blockId);
                  }}
                >
                  {outlineNumbering && <span className="page-outline-num">{entry.label}</span>}
                  <span className="page-outline-text">{entry.text}</span>
                </button>
              ))}
            </div>
          )}
        </aside>
      )}
    </>
  );
}
