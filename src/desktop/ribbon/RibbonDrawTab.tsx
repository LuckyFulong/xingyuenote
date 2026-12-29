import { useRef, useState } from 'react';
import {
  ArrowUndo20Regular,
  ArrowUpRight20Regular,
  ChevronDown12Regular,
  Circle20Regular,
  Cursor20Regular,
  Delete20Regular,
  Eraser20Regular,
  Highlight20Regular,
  Lasso20Regular,
  Line20Regular,
  Pen20Regular,
  Square20Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { Popover } from '../../shared/ui/Popover';
import { CollapseSpaceIcon, InsertSpaceIcon } from '../../shared/ui/ToolbarIcons';
import {
  INK_COLOR_PALETTE,
  isPresetInkColor,
  loadRecentInkColors,
  normalizeHexColor,
  saveRecentInkColor,
} from '../../inkCursors';
import type { DrawTool } from '../../store';
import type { InkStroke } from '../../types';
import type { RibbonPanel } from './ribbonConstants';
import { Group, IconButton } from './RibbonPrimitives';

const QUICK_WIDTH_PRESETS = [2, 4, 8, 12] as const;

const SHAPE_TOOLS = [
  ['line', '直线', Line20Regular],
  ['arrow', '箭头', ArrowUpRight20Regular],
  ['rect', '矩形', Square20Regular],
  ['ellipse', '椭圆', Circle20Regular],
] as const;

interface RibbonDrawTabProps {
  panel: RibbonPanel;
  setPanel: (panel: RibbonPanel) => void;
  drawMode: boolean;
  setDrawMode: (enabled: boolean) => void;
  insertSpaceMode: boolean;
  spaceAdjustMode: 'insert' | 'collapse';
  setInsertSpaceMode: (enabled: boolean, mode?: 'insert' | 'collapse') => void;
  drawTool: DrawTool;
  setDrawTool: (tool: DrawTool) => void;
  drawColor: string;
  setDrawColor: (color: string) => void;
  drawWidth: number;
  setDrawWidth: (width: number) => void;
  currentPageId: string | null;
  currentOverlayStrokes: InkStroke[];
  updatePageOverlayStrokes: (pageId: string, strokes: InkStroke[]) => void;
}

export function RibbonDrawTab({
  panel,
  setPanel,
  drawMode,
  setDrawMode,
  insertSpaceMode,
  spaceAdjustMode,
  setInsertSpaceMode,
  drawTool,
  setDrawTool,
  drawColor,
  setDrawColor,
  drawWidth,
  setDrawWidth,
  currentPageId,
  currentOverlayStrokes,
  updatePageOverlayStrokes,
}: RibbonDrawTabProps) {
  const customColorAnchor = useRef<HTMLButtonElement>(null);
  const anchorSpace = useRef<HTMLButtonElement>(null);
  const anchorShapes = useRef<HTMLButtonElement>(null);
  const [colorPopoverOpen, setColorPopoverOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState(() => drawColor.toUpperCase());
  const [recentColors, setRecentColors] = useState<string[]>(() => loadRecentInkColors());
  const isCustomActive = !isPresetInkColor(drawColor);
  const previewDotSize = Math.min(18, Math.max(4, Math.round(drawWidth + 2)));
  const activeShape = SHAPE_TOOLS.find(([id]) => id === drawTool);
  const ActiveShapeIcon = activeShape ? activeShape[2] : ArrowUpRight20Regular;
  const isShapeActive = drawMode && Boolean(activeShape);

  const applyColor = (nextHex: string, recordRecent: boolean) => {
    const norm = normalizeHexColor(nextHex);
    if (!norm) return;
    setDrawColor(norm);
    setHexDraft(norm);
    if (recordRecent) {
      setRecentColors(saveRecentInkColor(norm));
    }
  };

  const cycleWidthPreset = () => {
    const next = QUICK_WIDTH_PRESETS.find((w) => w > drawWidth) ?? QUICK_WIDTH_PRESETS[0];
    setDrawWidth(next);
  };

  return (
    <>
      <Group label="选择">
        <button
          className={`ribbon-toggle is-compact ribbon-tile--auto-icon ${!drawMode && !insertSpaceMode ? 'is-on' : ''}`}
          title="选择对象或键入文字 (Esc)"
          aria-label="选择或键入"
          aria-pressed={!drawMode && !insertSpaceMode}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setDrawMode(false);
            setInsertSpaceMode(false);
          }}
        >
          <FluentIcon icon={Cursor20Regular} size={18} />
          <span>选择</span>
        </button>
        <button
          className={`ribbon-toggle is-compact ribbon-tile--auto-icon ${drawMode && drawTool === 'lasso' ? 'is-on' : ''}`}
          title="套索选择墨迹"
          aria-label="套索"
          aria-pressed={drawMode && drawTool === 'lasso'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setDrawMode(true);
            setDrawTool('lasso');
          }}
        >
          <FluentIcon icon={Lasso20Regular} size={18} />
          <span>套索</span>
        </button>
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorSpace}
            type="button"
            className={`ribbon-toggle is-compact ribbon-tile--keep-label ${insertSpaceMode || panel === 'space' ? 'is-on' : ''}`}
            title="调整画布垂直空间（插入空间 / 收拢空间，Esc 退出）"
            aria-label="画布空间"
            aria-haspopup="menu"
            aria-expanded={panel === 'space'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'space' ? null : 'space')}
          >
            {insertSpaceMode && spaceAdjustMode === 'collapse'
              ? <CollapseSpaceIcon size={18} />
              : <InsertSpaceIcon size={18} />}
            <span>空间</span>
            <FluentIcon icon={ChevronDown12Regular} size={11} />
          </button>
          {panel === 'space' && (
            <Popover anchorRef={anchorSpace} onClose={() => setPanel(null)} width={176} ariaLabel="画布垂直空间">
              <div className="ribbon-compact-menu" role="menu">
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={insertSpaceMode && spaceAdjustMode === 'insert'}
                  className={`popover-item ribbon-menu-item ${insertSpaceMode && spaceAdjustMode === 'insert' ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (insertSpaceMode && spaceAdjustMode === 'insert') setInsertSpaceMode(false);
                    else setInsertSpaceMode(true, 'insert');
                    setPanel(null);
                  }}
                >
                  <InsertSpaceIcon size={18} />
                  <span>插入空间</span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={insertSpaceMode && spaceAdjustMode === 'collapse'}
                  className={`popover-item ribbon-menu-item ${insertSpaceMode && spaceAdjustMode === 'collapse' ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (insertSpaceMode && spaceAdjustMode === 'collapse') setInsertSpaceMode(false);
                    else setInsertSpaceMode(true, 'collapse');
                    setPanel(null);
                  }}
                >
                  <CollapseSpaceIcon size={18} />
                  <span>收拢空间</span>
                </button>
              </div>
            </Popover>
          )}
        </div>
      </Group>
      <Group label="绘图工具">
        {(
          [
            ['pen', '画笔', Pen20Regular],
            ['highlighter', '荧光笔', Highlight20Regular],
            ['eraser', '橡皮擦', Eraser20Regular],
          ] as const
        ).map(([toolId, label, ToolIcon]) => (
          <button
            key={toolId}
            className={`ribbon-toggle is-compact ribbon-tile--auto-icon ${drawMode && drawTool === toolId ? 'is-on' : ''}`}
            title={label}
            aria-label={label}
            aria-pressed={drawMode && drawTool === toolId}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDrawMode(true);
              setDrawTool(toolId);
            }}
          >
            <FluentIcon icon={ToolIcon} size={18} />
            <span>{label}</span>
          </button>
        ))}
      </Group>
      <Group label="形状">
        <div className="ribbon-popover-wrap">
          <button
            ref={anchorShapes}
            type="button"
            className={`ribbon-toggle is-compact ribbon-tile--keep-label ${isShapeActive || panel === 'shapes' ? 'is-on' : ''}`}
            title="绘制形状（直线 / 箭头 / 矩形 / 椭圆）"
            aria-label="形状"
            aria-haspopup="menu"
            aria-expanded={panel === 'shapes'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPanel(panel === 'shapes' ? null : 'shapes')}
          >
            <FluentIcon icon={ActiveShapeIcon} size={18} />
            <span>{isShapeActive && activeShape ? activeShape[1] : '形状'}</span>
            <FluentIcon icon={ChevronDown12Regular} size={11} />
          </button>
          {panel === 'shapes' && (
            <Popover anchorRef={anchorShapes} onClose={() => setPanel(null)} width={152} ariaLabel="绘制形状">
              <div className="ribbon-compact-menu" role="menu">
                {SHAPE_TOOLS.map(([toolId, label, ToolIcon]) => (
                  <button
                    key={toolId}
                    type="button"
                    role="menuitemradio"
                    aria-checked={drawMode && drawTool === toolId}
                    className={`popover-item ribbon-menu-item ${drawMode && drawTool === toolId ? 'is-selected' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setDrawMode(true);
                      setDrawTool(toolId);
                      setPanel(null);
                    }}
                  >
                    <FluentIcon icon={ToolIcon} size={18} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </Popover>
          )}
        </div>
      </Group>
      <Group label="笔迹颜色">
        <div className="ribbon-draw-swatches">
          {INK_COLOR_PALETTE.map((c) => (
            <button
              key={c.hex}
              type="button"
              className={`ink-color-dot ${drawColor.toUpperCase() === c.hex.toUpperCase() ? 'is-active' : ''}`}
              style={{ background: c.hex }}
              title={`${c.name} ${c.hex}`}
              aria-label={`选择批注颜色 ${c.name}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyColor(c.hex, false)}
            />
          ))}
          <button
            ref={customColorAnchor}
            type="button"
            className={`ink-color-custom-btn ${isCustomActive ? 'is-active' : ''}`}
            title="自定义颜色"
            aria-label="自定义批注颜色"
            aria-haspopup="dialog"
            aria-expanded={colorPopoverOpen}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setHexDraft(drawColor.toUpperCase());
              setRecentColors(loadRecentInkColors());
              setColorPopoverOpen((open) => !open);
            }}
          >
            <span className="ink-color-custom-dot" style={{ background: drawColor }} />
          </button>
          {colorPopoverOpen && (
            <Popover
              anchorRef={customColorAnchor}
              onClose={() => setColorPopoverOpen(false)}
              width={236}
              ariaLabel="自定义笔迹颜色"
            >
              <div className="ink-custom-color-popover">
                <div className="ink-custom-color-head">自定义笔迹颜色</div>
                <div className="ink-custom-color-row">
                  <input
                    type="color"
                    className="ink-custom-color-native"
                    aria-label="选择自定义颜色"
                    value={normalizeHexColor(drawColor) ?? '#2563EB'}
                    onChange={(e) => applyColor(e.target.value, true)}
                  />
                  <input
                    type="text"
                    className="ink-custom-color-hex"
                    aria-label="HEX 颜色代码"
                    maxLength={7}
                    value={hexDraft}
                    onChange={(e) => setHexDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const norm = normalizeHexColor(hexDraft);
                        if (norm) {
                          applyColor(norm, true);
                          setColorPopoverOpen(false);
                        }
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary compact"
                    onClick={() => {
                      const norm = normalizeHexColor(hexDraft);
                      if (!norm) return;
                      applyColor(norm, true);
                      setColorPopoverOpen(false);
                    }}
                  >
                    应用
                  </button>
                </div>
                {recentColors.length > 0 && (
                  <div className="ink-custom-color-recent">
                    <span className="ink-custom-color-recent-label">最近自定义色</span>
                    <div className="ink-custom-color-recent-list">
                      {recentColors.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          className={`ink-color-dot ${drawColor.toUpperCase() === hex ? 'is-active' : ''}`}
                          style={{ background: hex }}
                          title={`使用 ${hex}`}
                          aria-label={`使用最近自定义色 ${hex}`}
                          onClick={() => {
                            applyColor(hex, false);
                            setColorPopoverOpen(false);
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Popover>
          )}
        </div>
      </Group>
      <Group label="粗细">
        <div className="ink-width-slider-wrap">
          <div className="ink-width-preview" title={`当前粗细 ${drawWidth}px`}>
            <span
              className="ink-width-preview-dot"
              style={{
                width: previewDotSize,
                height: previewDotSize,
                background: drawColor,
                opacity: drawTool === 'highlighter' ? 0.55 : 1,
              }}
            />
          </div>
          <input
            type="range"
            className="ink-width-slider"
            min={1}
            max={20}
            step={1}
            value={Math.max(1, Math.min(20, Math.round(drawWidth)))}
            aria-label="笔迹粗细"
            title={`拖动调节笔迹粗细 (${drawWidth}px)`}
            onChange={(e) => setDrawWidth(Number(e.target.value))}
          />
          <button
            type="button"
            className="ink-width-readout"
            title="点击循环切换预设粗细 (2/4/8/12px)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={cycleWidthPreset}
          >
            {Math.round(drawWidth)}px
          </button>
        </div>
      </Group>
      <Group label="画布墨迹">
        <IconButton
          title="撤销上一笔页面批注"
          disabled={!currentPageId || currentOverlayStrokes.length === 0}
          onClick={() => {
            if (!currentPageId || currentOverlayStrokes.length === 0) return;
            updatePageOverlayStrokes(currentPageId, currentOverlayStrokes.slice(0, -1));
          }}
        >
          <FluentIcon icon={ArrowUndo20Regular} size={20} />
        </IconButton>
        <IconButton
          title="清空本页全画布批注"
          disabled={!currentPageId || currentOverlayStrokes.length === 0}
          onClick={() => {
            if (!currentPageId || currentOverlayStrokes.length === 0) return;
            updatePageOverlayStrokes(currentPageId, []);
          }}
        >
          <FluentIcon icon={Delete20Regular} size={20} />
        </IconButton>
      </Group>
    </>
  );
}
