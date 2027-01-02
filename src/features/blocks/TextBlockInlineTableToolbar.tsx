import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type React from 'react';
import {
  Add24Regular,
  ChevronDown24Regular,
  ChevronRight24Regular,
  MoreHorizontal24Regular,
  TextAlignCenter24Regular,
  TextAlignLeft24Regular,
  TextAlignRight24Regular,
  TextBold24Regular,
  TextFont24Regular,
} from '@fluentui/react-icons';
import { FONT_OPTIONS, SWATCHES } from '../../editor';
import { tableRows, type CellRect } from '../../tableSelection';
import { colIndexToLetters, getColumnFormulas } from '../../tableFormula';
import { useStore } from '../../store';
import { FontSizeMenu } from '../../shared/ui/FontSizeMenu';
import { Popover } from '../../shared/ui/Popover';
import { CellFillPalette } from './CellFillPalette';
import { TableStyleGallery } from './TableStyleGallery';
import { readInlineTableStyle } from '../../tableStyles';
import {
  CellAlignBottomIcon,
  CellAlignMiddleIcon,
  CellAlignTopIcon,
  ClearFormatIcon,
  ColorToolbarIcon,
  DeleteColumnIcon,
  DeleteRowIcon,
  InsertColumnLeftIcon,
  InsertColumnRightIcon,
  InsertRowAboveIcon,
  InsertRowBelowIcon,
  TableMergeIcon,
  TableSplitIcon,
  ToolbarIcon,
} from '../../shared/ui/ToolbarIcons';
import type { InlineTableSelection } from './textBlockDomHelpers';

export interface TableToolbarFormatState {
  fontFamily?: string;
  mixedFontFamily?: boolean;
  fontSize?: string;
  mixedFontSize?: boolean;
  bold?: boolean;
  mixedBold?: boolean;
  color: string;
  isAutoColor?: boolean;
  mixedColor?: boolean;
}

export interface TextBlockInlineTableToolbarProps {
  tableToolbarRef: React.RefObject<HTMLDivElement>;
  tableSel: InlineTableSelection;
  selectedRect: CellRect;
  selectedCells: HTMLTableCellElement[];
  selectedGrid: HTMLTableCellElement[][] | null;
  selectedColumnCount: number;
  selectedNumericStats: string | null;
  toolbarAnchor: { x: number; y: number };
  toolbarPosition: { x: number; y: number } | null;
  extendingSelection: boolean;
  currentTableFormat: TableToolbarFormatState | null;
  fillColor: string | undefined;
  fontAnchor: React.RefObject<HTMLButtonElement>;
  sizeAnchor: React.RefObject<HTMLButtonElement>;
  colorAnchor: React.RefObject<HTMLButtonElement>;
  fillAnchor: React.RefObject<HTMLButtonElement>;
  cellAlignAnchor: React.RefObject<HTMLButtonElement>;
  tableAlignAnchor: React.RefObject<HTMLButtonElement>;
  fontMenuOpen: boolean;
  setFontMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sizeMenuOpen: boolean;
  setSizeMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  colorMenuOpen: boolean;
  setColorMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  fillMenuOpen: boolean;
  setFillMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  cellAlignOpen: boolean;
  setCellAlignOpen: React.Dispatch<React.SetStateAction<boolean>>;
  tableAlignOpen: boolean;
  setTableAlignOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sendTableAction: (action: string) => void;
  copyWholeTable: () => void;
  cellAlignment: (prop: 'textAlign' | 'verticalAlign', value: string, fallback: string) => boolean;
}

export function InlineTableEdgeHandles({
  tableSel,
  hostRef,
  extendingSelection,
  isWholeTableSelected,
  sendTableAction,
}: {
  tableSel: InlineTableSelection;
  hostRef: React.RefObject<HTMLDivElement>;
  extendingSelection: boolean;
  isWholeTableSelected?: boolean;
  sendTableAction: (action: string) => void;
}) {
  const [edgeBox, setEdgeBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const tableEl = tableSel.table;
    const hostWrap = hostRef.current;
    if (!tableEl || !tableEl.isConnected || !hostWrap) {
      setEdgeBox(null);
      return;
    }
    const measure = () => {
      if (!tableEl.isConnected || !hostWrap.isConnected) return;
      const scale = useStore.getState().zoom || 1;
      const wrapRect = hostWrap.getBoundingClientRect();
      const tableRect = tableEl.getBoundingClientRect();
      const next = {
        left: (tableRect.left - wrapRect.left) / scale,
        top: (tableRect.top - wrapRect.top) / scale,
        width: tableRect.width / scale,
        height: tableRect.height / scale,
      };
      setEdgeBox((prev) =>
        prev
        && Math.abs(prev.left - next.left) < 0.5
        && Math.abs(prev.top - next.top) < 0.5
        && Math.abs(prev.width - next.width) < 0.5
        && Math.abs(prev.height - next.height) < 0.5
          ? prev
          : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(tableEl);
    ro.observe(hostWrap);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [tableSel, hostRef]);

  if (!edgeBox || extendingSelection) return null;
  return (
    <>
      <button
        type="button"
        className={`table-edge-select-all${isWholeTableSelected ? ' is-active' : ''}`}
        contentEditable={false}
        style={{
          left: edgeBox.left - 20,
          top: edgeBox.top - 18,
        }}
        title={isWholeTableSelected ? '已选中整个表格' : '点击选中整个表格'}
        aria-label="选中整个表格"
        aria-pressed={Boolean(isWholeTableSelected)}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => sendTableAction('selectTable')}
      >
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" aria-hidden="true">
          <path d="M9.5 2.5v7h-7L9.5 2.5z" fill="currentColor" />
        </svg>
      </button>
      <button
        type="button"
        className="table-edge-add table-edge-add--row"
        contentEditable={false}
        style={{
          left: edgeBox.left,
          top: edgeBox.top + edgeBox.height + 2,
          width: edgeBox.width,
        }}
        title="在表格底部新增一行"
        aria-label="在表格底部新增一行"
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => sendTableAction('appendRowEnd')}
      >
        <span className="table-edge-plus-dot" aria-hidden="true">
          <ToolbarIcon icon={Add24Regular} />
        </span>
      </button>
      <button
        type="button"
        className="table-edge-add table-edge-add--col"
        contentEditable={false}
        style={{
          left: edgeBox.left + edgeBox.width + 2,
          top: edgeBox.top,
          height: edgeBox.height,
        }}
        title="在表格右侧新增一列"
        aria-label="在表格右侧新增一列"
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => sendTableAction('appendColEnd')}
      >
        <span className="table-edge-plus-dot" aria-hidden="true">
          <ToolbarIcon icon={Add24Regular} />
        </span>
      </button>
    </>
  );
}

export function TextBlockInlineTableToolbar({
  tableToolbarRef,
  tableSel,
  selectedRect,
  selectedCells,
  selectedGrid,
  selectedColumnCount,
  selectedNumericStats,
  toolbarAnchor,
  toolbarPosition,
  extendingSelection,
  currentTableFormat,
  fillColor,
  fontAnchor,
  sizeAnchor,
  colorAnchor,
  fillAnchor,
  cellAlignAnchor,
  fontMenuOpen,
  setFontMenuOpen,
  sizeMenuOpen,
  setSizeMenuOpen,
  colorMenuOpen,
  setColorMenuOpen,
  fillMenuOpen,
  setFillMenuOpen,
  cellAlignOpen,
  setCellAlignOpen,
  setTableAlignOpen,
  sendTableAction,
  copyWholeTable,
  cellAlignment,
}: TextBlockInlineTableToolbarProps) {
  const formulaAnchor = useRef<HTMLButtonElement>(null);
  const moreAnchor = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const modalBlocking = useStore((s) => Boolean(s.readMode || s.demoMode || s.settingsOpen || s.trashOpen || s.lockPromptTarget || s.lightbox || s.galleryOpen));
  const [formulaMenuOpen, setFormulaMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [subFlipLeft, setSubFlipLeft] = useState(false);
  const [openSub, setOpenSub] = useState<'style' | 'appearance' | 'export' | null>(null);
  const [, setMenuTick] = useState(0);
  const [colFormulaDraft, setColFormulaDraft] = useState('');
  const [cellFormulaDraft, setCellFormulaDraft] = useState('');

  const updateSubFlip = () => {
    const rect = moreMenuRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSubFlipLeft((window.innerWidth - rect.right) < 212);
  };

  useLayoutEffect(() => {
    if (!moreMenuOpen) {
      setOpenSub(null);
      return;
    }
    const raf = window.requestAnimationFrame(updateSubFlip);
    return () => window.cancelAnimationFrame(raf);
  }, [moreMenuOpen]);

  const anchorRow = tableSel.anchor.row;
  const anchorCol = tableSel.anchor.col;
  const anchorColLetter = colIndexToLetters(anchorCol);
  const anchorCellRef = `${anchorColLetter}${anchorRow + 1}`;
  const anchorCellEl = selectedGrid?.[anchorRow]?.[anchorCol] ?? null;
  const currentColFormulas = getColumnFormulas(tableSel.table);
  const activeColFormula = currentColFormulas[anchorCol] ?? '';
  const activeCellFormula = anchorCellEl?.getAttribute('data-formula') ?? '';
  const hasAnySelectedCellFormula = selectedCells.some((c) => Boolean(c.getAttribute('data-formula')?.trim()));
  const canMerge = selectedCells.length >= 2;
  const canSplit = selectedCells.some((c) => c.rowSpan > 1 || c.colSpan > 1);
  const totalRows = selectedGrid ? selectedGrid.length : tableRows(tableSel.table).length;
  const totalCols = selectedColumnCount;
  const selectionRowCount = selectedRect.bottom - selectedRect.top + 1;
  const selectionColCount = selectedRect.right - selectedRect.left + 1;
  const isWholeTableSelected = totalRows > 0 && totalCols > 0
    && selectionRowCount >= totalRows
    && selectionColCount >= totalCols;
  const canDeleteRow = totalRows > 1 && selectionRowCount < totalRows;
  const canDeleteCol = totalCols > 1 && selectionColCount < totalCols;
  const selectionLabel = selectedCells.length > 1
    ? `${selectionRowCount}×${selectionColCount}`
    : anchorCellRef;

  const closeAllMenus = () => {
    setFontMenuOpen(false);
    setSizeMenuOpen(false);
    setColorMenuOpen(false);
    setFillMenuOpen(false);
    setCellAlignOpen(false);
    setTableAlignOpen(false);
    setFormulaMenuOpen(false);
    setMoreMenuOpen(false);
  };

  const openFormulaMenu = () => {
    setFormulaMenuOpen((open) => {
      const next = !open;
      if (next) {
        setColFormulaDraft(activeColFormula);
        setCellFormulaDraft(activeCellFormula);
        setFontMenuOpen(false);
        setSizeMenuOpen(false);
        setColorMenuOpen(false);
        setFillMenuOpen(false);
        setCellAlignOpen(false);
        setTableAlignOpen(false);
        setMoreMenuOpen(false);
      }
      return next;
    });
  };

  const openMoreMenu = () => {
    setMoreMenuOpen((open) => {
      const next = !open;
      if (next) {
        setFontMenuOpen(false);
        setSizeMenuOpen(false);
        setColorMenuOpen(false);
        setFillMenuOpen(false);
        setCellAlignOpen(false);
        setTableAlignOpen(false);
        setFormulaMenuOpen(false);
      }
      return next;
    });
  };

  const currentBorderWidth = (() => {
    const raw = tableSel.table.style.getPropertyValue('--inline-border-width').trim();
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) ? parsed : 1;
  })();
  const currentStyleState = readInlineTableStyle(tableSel.table);
  const currentTableAlign: 'left' | 'center' | 'right' = (() => {
    const ml = tableSel.table.style.marginLeft;
    const mr = tableSel.table.style.marginRight;
    if (ml === 'auto' && mr === 'auto') return 'center';
    if (ml === 'auto' && (mr === '0px' || mr === '0')) return 'right';
    return 'left';
  })();

  if (modalBlocking) return null;

  return createPortal(
    <>
      <div
        ref={tableToolbarRef}
        className="inline-table-toolbar table-toolbar is-slim is-portal"
        role="toolbar"
        aria-label="表格工具"
        contentEditable={false}
        style={{
          position: 'fixed',
          left: toolbarPosition?.x ?? toolbarAnchor.x,
          top: toolbarPosition?.y ?? toolbarAnchor.y,
          visibility: toolbarPosition && !extendingSelection ? 'visible' : 'hidden',
        }}
        onPointerDown={(event) => {
          event.stopPropagation();
          window.dispatchEvent(new CustomEvent('mynote:dismiss-context-menus'));
        }}
        onMouseDown={(event) => {
          if (!(event.target instanceof Element && event.target.closest('input, select, label'))) {
            event.preventDefault();
          }
        }}
      >
        <div className="table-toolbar-row">
          <button
            type="button"
            className={`table-toolbar-label is-clickable${isWholeTableSelected ? ' is-all-selected' : ''}`}
            title={isWholeTableSelected ? '已选中整个表格' : '点击选中整个表格'}
            aria-label={`选中${selectionRowCount}行${selectionColCount}列，点击选中整个表格`}
            aria-pressed={isWholeTableSelected}
            onClick={() => sendTableAction('selectTable')}
          >
            {selectionLabel}
          </button>
          {selectedNumericStats && (
            <span className="table-stat-pill">
              <span>{selectedNumericStats}</span>
              <button
                type="button"
                className="table-stat-mini-btn"
                title="智能写入求和公式到选区末格或相邻格"
                onClick={() => sendTableAction('insertSumBelow')}
              >
                写入和
              </button>
              <button
                type="button"
                className="table-stat-mini-btn"
                title="智能写入平均公式到选区末格或相邻格"
                onClick={() => sendTableAction('insertAvgBelow')}
              >
                写入均
              </button>
            </span>
          )}

          <div className="table-toolbar-group" role="group" aria-label="文字格式">
            <button
              ref={fontAnchor}
              type="button"
              className="table-toolbar-value-button font-value-button"
              aria-label="字体"
              title={`字体：${currentTableFormat?.mixedFontFamily ? '混合' : currentTableFormat?.fontFamily ?? '默认字体'}`}
              aria-expanded={fontMenuOpen}
              onClick={() => {
                const next = !fontMenuOpen;
                closeAllMenus();
                setFontMenuOpen(next);
              }}
            >
              <ToolbarIcon icon={TextFont24Regular} />
              <span>{currentTableFormat?.mixedFontFamily ? '混合' : currentTableFormat?.fontFamily ?? '字体'}</span>
              <ToolbarIcon icon={ChevronDown24Regular} />
            </button>
            {fontMenuOpen && (
              <Popover anchorRef={fontAnchor} onClose={() => setFontMenuOpen(false)} width={204}>
                <div className="font-popover table-font-popover">
                  {FONT_OPTIONS.map((font) => (
                    <button
                      key={font.label}
                      type="button"
                      className={`popover-item font-item ${!currentTableFormat?.mixedFontFamily && currentTableFormat?.fontFamily === font.label ? 'is-selected' : ''}`}
                      style={font.value ? { fontFamily: font.value } : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        sendTableAction(`fontFamily:${font.value || 'inherit'}`);
                        setFontMenuOpen(false);
                      }}
                    >
                      {font.label}
                    </button>
                  ))}
                </div>
              </Popover>
            )}

            <button
              ref={sizeAnchor}
              type="button"
              className="table-toolbar-value-button size-value-button"
              aria-label="字号"
              title={`字号：${currentTableFormat?.mixedFontSize ? '混合' : currentTableFormat?.fontSize ?? '默认'}`}
              aria-expanded={sizeMenuOpen}
              onClick={() => {
                const next = !sizeMenuOpen;
                closeAllMenus();
                setSizeMenuOpen(next);
              }}
            >
              <span>{currentTableFormat?.mixedFontSize ? '混合' : currentTableFormat?.fontSize ?? '字号'}</span>
              <ToolbarIcon icon={ChevronDown24Regular} />
            </button>
            {sizeMenuOpen && (
              <Popover anchorRef={sizeAnchor} onClose={() => setSizeMenuOpen(false)} width={144} ariaLabel="字号">
                <FontSizeMenu
                  className="table-size-popover"
                  currentSize={currentTableFormat?.fontSize}
                  mixed={currentTableFormat?.mixedFontSize}
                  onSelect={(size) => {
                    sendTableAction(`fontSize:${size}`);
                    setSizeMenuOpen(false);
                  }}
                />
              </Popover>
            )}

            <button
              type="button"
              className="toolbar-icon-button"
              aria-label="加粗"
              title="加粗"
              aria-pressed={Boolean(currentTableFormat?.bold && !currentTableFormat.mixedBold)}
              onClick={() => sendTableAction('bold')}
            >
              <ToolbarIcon icon={TextBold24Regular} />
            </button>

            <button
              ref={colorAnchor}
              type="button"
              className="toolbar-icon-button text-color-value-button"
              aria-label="字体颜色"
              title={`字体颜色：${currentTableFormat?.mixedColor ? '混合' : currentTableFormat?.isAutoColor ? '自动' : currentTableFormat?.color ?? '默认'}`}
              aria-expanded={colorMenuOpen}
              onClick={() => {
                const next = !colorMenuOpen;
                closeAllMenus();
                setColorMenuOpen(next);
              }}
            >
              <ColorToolbarIcon
                kind="text"
                barClass="text-color-bar"
                color={
                  currentTableFormat?.mixedColor
                    ? 'linear-gradient(90deg, #2563eb 50%, #f5c518 50%)'
                    : currentTableFormat?.isAutoColor
                      ? 'var(--text)'
                      : currentTableFormat?.color
                }
              />
            </button>
            {colorMenuOpen && (
              <Popover anchorRef={colorAnchor} onClose={() => setColorMenuOpen(false)} width={210}>
                <div className="swatch-popover table-text-color-swatches">
                  <button
                    type="button"
                    className={`auto-color-option ${currentTableFormat?.isAutoColor && !currentTableFormat.mixedColor ? 'is-selected' : ''}`}
                    title="自动字体颜色（随浅色/深色主题自动适应）"
                    aria-label="字体颜色：自动（跟随主题）"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      sendTableAction('textColor:auto');
                      setColorMenuOpen(false);
                    }}
                  >
                    <span className="auto-color-chip" aria-hidden="true" />
                    <span>自动（跟随主题）</span>
                  </button>
                  {SWATCHES.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`swatch ${!currentTableFormat?.isAutoColor && !currentTableFormat?.mixedColor && currentTableFormat?.color.toLowerCase() === color.toLowerCase() ? 'is-current' : ''}`}
                      style={{ background: color }}
                      title={color}
                      aria-label={`字体颜色 ${color}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        sendTableAction(`textColor:${color}`);
                        setColorMenuOpen(false);
                      }}
                    />
                  ))}
                  <label className="custom-color-option">
                    <span>自定义颜色</span>
                    <input
                      aria-label="自定义字体颜色"
                      type="color"
                      value={currentTableFormat?.color ?? '#242424'}
                      onChange={(event) => {
                        sendTableAction(`textColor:${event.target.value}`);
                        setColorMenuOpen(false);
                      }}
                    />
                  </label>
                </div>
              </Popover>
            )}

            <button
              ref={fillAnchor}
              type="button"
              className="toolbar-icon-button inline-table-color"
              aria-label="单元格底色"
              title="单元格底色"
              aria-expanded={fillMenuOpen}
              onClick={() => {
                const next = !fillMenuOpen;
                closeAllMenus();
                setFillMenuOpen(next);
              }}
            >
              <ColorToolbarIcon kind="fill" color={fillColor === 'transparent' ? undefined : fillColor} />
            </button>
            {fillMenuOpen && (
              <Popover anchorRef={fillAnchor} onClose={() => setFillMenuOpen(false)} width={210}>
                <CellFillPalette
                  color={fillColor}
                  onPick={(color) => {
                    sendTableAction(`fill:${color}`);
                    setFillMenuOpen(false);
                  }}
                  onCustomColor={(color) => sendTableAction(`fill:${color}`)}
                />
              </Popover>
            )}

            <button
              ref={cellAlignAnchor}
              type="button"
              className="toolbar-icon-button"
              aria-label="文本对齐"
              title="文本对齐"
              aria-expanded={cellAlignOpen}
              onClick={() => {
                const next = !cellAlignOpen;
                closeAllMenus();
                setCellAlignOpen(next);
              }}
            >
              <ToolbarIcon icon={TextAlignLeft24Regular} />
            </button>
            {cellAlignOpen && (
              <Popover anchorRef={cellAlignAnchor} onClose={() => setCellAlignOpen(false)} width={152}>
                <div className="table-alignment-menu cell-align-menu" role="group" aria-label="文本对齐方式">
                  <span>水平</span>
                  <button type="button" className="toolbar-icon-button" title="左对齐" aria-label="左对齐" aria-pressed={cellAlignment('textAlign', 'left', 'left')} onClick={() => { sendTableAction('alignLeft'); setCellAlignOpen(false); }}><ToolbarIcon icon={TextAlignLeft24Regular} /></button>
                  <button type="button" className="toolbar-icon-button" title="居中" aria-label="水平居中" aria-pressed={cellAlignment('textAlign', 'center', 'left')} onClick={() => { sendTableAction('alignCenter'); setCellAlignOpen(false); }}><ToolbarIcon icon={TextAlignCenter24Regular} /></button>
                  <button type="button" className="toolbar-icon-button" title="右对齐" aria-label="右对齐" aria-pressed={cellAlignment('textAlign', 'right', 'left')} onClick={() => { sendTableAction('alignRight'); setCellAlignOpen(false); }}><ToolbarIcon icon={TextAlignRight24Regular} /></button>
                  <span>垂直</span>
                  <button type="button" className="toolbar-icon-button" title="顶端对齐" aria-label="顶端对齐" aria-pressed={cellAlignment('verticalAlign', 'top', 'top')} onClick={() => { sendTableAction('alignTop'); setCellAlignOpen(false); }}><CellAlignTopIcon /></button>
                  <button type="button" className="toolbar-icon-button" title="垂直居中" aria-label="垂直居中" aria-pressed={cellAlignment('verticalAlign', 'middle', 'top')} onClick={() => { sendTableAction('alignMiddle'); setCellAlignOpen(false); }}><CellAlignMiddleIcon /></button>
                  <button type="button" className="toolbar-icon-button" title="底端对齐" aria-label="底端对齐" aria-pressed={cellAlignment('verticalAlign', 'bottom', 'top')} onClick={() => { sendTableAction('alignBottom'); setCellAlignOpen(false); }}><CellAlignBottomIcon /></button>
                </div>
              </Popover>
            )}

            <button
              type="button"
              className="toolbar-icon-button"
              aria-label="清除单元格格式"
              title="清除单元格格式"
              onClick={() => {
                closeAllMenus();
                sendTableAction('clearFormat');
              }}
            >
              <ClearFormatIcon />
            </button>
          </div>

          <div className="table-toolbar-group" role="group" aria-label="合并与公式">
            <button
              type="button"
              className={`table-toolbar-label-btn ${canMerge ? 'is-ready' : ''}`}
              title="合并选中单元格"
              aria-label="合并单元格"
              disabled={!canMerge}
              onClick={() => sendTableAction('merge')}
            >
              <TableMergeIcon />
              <span>合并</span>
            </button>
            {canSplit && (
              <button
                type="button"
                className="table-toolbar-label-btn is-ready"
                title="拆分单元格"
                aria-label="拆分单元格"
                onClick={() => sendTableAction('split')}
              >
                <TableSplitIcon />
                <span>拆分</span>
              </button>
            )}
            <button
              ref={formulaAnchor}
              type="button"
              className={`table-fx-btn ${activeColFormula || hasAnySelectedCellFormula ? 'is-active' : ''}`}
              title={`表格公式（当前 ${anchorCellRef}${activeColFormula ? ` · ${anchorColLetter}列: ${activeColFormula}` : ''}）`}
              aria-label="表格公式"
              aria-expanded={formulaMenuOpen}
              onClick={openFormulaMenu}
            >
              fx
            </button>
            {formulaMenuOpen && (
              <Popover anchorRef={formulaAnchor} onClose={() => setFormulaMenuOpen(false)} width={286} ariaLabel="表格公式设置">
                <div className="table-formula-popover">
                  <div className="table-formula-head">
                    <strong>表格公式</strong>
                    <span>当前 {anchorCellRef}（{anchorColLetter} 列）</span>
                  </div>
                  <div className="table-formula-section">
                    <label className="table-formula-label">{anchorColLetter} 列整列公式（自动套用每一行）</label>
                    <div className="table-formula-input-row">
                      <input
                        type="text"
                        value={colFormulaDraft}
                        placeholder="如 =A*B 或 =0.5A"
                        onChange={(e) => setColFormulaDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            sendTableAction(`setColFormula:${anchorCol}:${colFormulaDraft.trim()}`);
                            setFormulaMenuOpen(false);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="table-formula-apply"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          sendTableAction(`setColFormula:${anchorCol}:${colFormulaDraft.trim()}`);
                          setFormulaMenuOpen(false);
                        }}
                      >
                        应用
                      </button>
                    </div>
                    <div className="table-formula-presets">
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setColFormulaDraft('=A*B')}>=A*B</button>
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setColFormulaDraft('=0.5A')}>=0.5A</button>
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setColFormulaDraft('=A+B')}>=A+B</button>
                      {activeColFormula && (
                        <button
                          type="button"
                          className="is-clear"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            sendTableAction(`setColFormula:${anchorCol}:`);
                            setColFormulaDraft('');
                            setFormulaMenuOpen(false);
                          }}
                        >
                          清除列公式
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="table-formula-section">
                    <label className="table-formula-label">{anchorCellRef} 当前格公式</label>
                    <div className="table-formula-input-row">
                      <input
                        type="text"
                        value={cellFormulaDraft}
                        placeholder="如 =SUM(ABOVE) 或 =A2*B2"
                        onChange={(e) => setCellFormulaDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            sendTableAction(`setCellFormula:${cellFormulaDraft.trim()}`);
                            setFormulaMenuOpen(false);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="table-formula-apply"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          sendTableAction(`setCellFormula:${cellFormulaDraft.trim()}`);
                          setFormulaMenuOpen(false);
                        }}
                      >
                        应用
                      </button>
                    </div>
                    <div className="table-formula-presets">
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setCellFormulaDraft('=SUM(ABOVE)')}>列求和</button>
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setCellFormulaDraft('=AVG(ABOVE)')}>列平均</button>
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setCellFormulaDraft('=SUM(LEFT)')}>行求和</button>
                      {hasAnySelectedCellFormula && (
                        <button
                          type="button"
                          className="is-clear"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            sendTableAction('setCellFormula:');
                            setCellFormulaDraft('');
                            setFormulaMenuOpen(false);
                          }}
                        >
                          {selectedCells.length > 1 ? '清除选中公式' : '清除公式'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="table-formula-tip">支持 + - * /、0.5A 简写，以及 SUM / AVG / MIN / MAX</div>
                </div>
              </Popover>
            )}
          </div>

          <div className="table-toolbar-group" role="group" aria-label="更多表格操作">
            <button
              ref={moreAnchor}
              type="button"
              className="toolbar-icon-button table-more-icon-btn"
              title="更多表格操作"
              aria-label="更多表格操作"
              aria-expanded={moreMenuOpen}
              onClick={openMoreMenu}
            >
              <ToolbarIcon icon={MoreHorizontal24Regular} />
            </button>
            {moreMenuOpen && (
              <Popover
                anchorRef={moreAnchor}
                onClose={() => { setOpenSub(null); setMoreMenuOpen(false); }}
                align="end"
                width={246}
                allowOverflow
                ariaLabel="更多表格操作"
              >
                <div ref={moreMenuRef} className="table-more-menu" role="menu">
                  <div className="table-more-matrix" role="group" aria-label="快捷增删行列">
                    <button
                      type="button"
                      className="table-more-mx-btn"
                      title="在上方插入行"
                      aria-label="在上方插入行"
                      onClick={() => { sendTableAction('addRowAbove'); setMoreMenuOpen(false); }}
                    >
                      <InsertRowAboveIcon />
                      <span>上行</span>
                    </button>
                    <button
                      type="button"
                      className="table-more-mx-btn"
                      title="在下方插入行"
                      aria-label="在下方插入行"
                      onClick={() => { sendTableAction('addRow'); setMoreMenuOpen(false); }}
                    >
                      <InsertRowBelowIcon />
                      <span>下行</span>
                    </button>
                    <button
                      type="button"
                      className="table-more-mx-btn"
                      title="在左侧插入列"
                      aria-label="在左侧插入列"
                      onClick={() => { sendTableAction('addColLeft'); setMoreMenuOpen(false); }}
                    >
                      <InsertColumnLeftIcon />
                      <span>左列</span>
                    </button>
                    <button
                      type="button"
                      className="table-more-mx-btn"
                      title="在右侧插入列"
                      aria-label="在右侧插入列"
                      onClick={() => { sendTableAction('addCol'); setMoreMenuOpen(false); }}
                    >
                      <InsertColumnRightIcon />
                      <span>右列</span>
                    </button>
                    <span className="table-more-matrix-vsep" aria-hidden="true" />
                    <button
                      type="button"
                      className="table-more-mx-btn is-del"
                      title={!canDeleteRow ? (totalRows <= 1 ? '仅剩 1 行，无法继续删除' : '当前选区已覆盖全部行，无法删空表格；如需移除请使用「删除整个表格」') : '删除选中行'}
                      aria-label="删除选中行"
                      disabled={!canDeleteRow}
                      onClick={() => { sendTableAction('delRow'); setMoreMenuOpen(false); }}
                    >
                      <ToolbarIcon icon={DeleteRowIcon} />
                      <span>删行</span>
                    </button>
                    <button
                      type="button"
                      className="table-more-mx-btn is-del"
                      title={!canDeleteCol ? (totalCols <= 1 ? '仅剩 1 列，无法继续删除' : '当前选区已覆盖全部列（含通栏合并单元格），无法删空表格；请点选具体列或使用「删除整个表格」') : '删除选中列'}
                      aria-label="删除选中列"
                      disabled={!canDeleteCol}
                      onClick={() => { sendTableAction('delCol'); setMoreMenuOpen(false); }}
                    >
                      <ToolbarIcon icon={DeleteColumnIcon} />
                      <span>删列</span>
                    </button>
                  </div>

                  <div className="table-more-sep" />

                  <div
                    className={`table-more-row table-more-subtrigger ${subFlipLeft ? 'is-flip-left' : ''} ${openSub === 'style' ? 'is-sub-open' : ''}`}
                    role="menuitem"
                    aria-haspopup="true"
                    aria-expanded={openSub === 'style'}
                    tabIndex={0}
                    onMouseEnter={() => { updateSubFlip(); setOpenSub('style'); }}
                    onMouseLeave={() => setOpenSub((cur) => (cur === 'style' ? null : cur))}
                    onClick={() => { updateSubFlip(); setOpenSub((cur) => (cur === 'style' ? null : 'style')); }}
                  >
                    <span>表格样式</span>
                    <span className="table-more-caret"><ToolbarIcon icon={ChevronRight24Regular} size={13} /></span>
                    <div className="table-more-submenu" style={{ width: 264 }} onClick={(event) => event.stopPropagation()}>
                      <TableStyleGallery
                        compact
                        state={currentStyleState}
                        onSelectPreset={(preset) => { sendTableAction(`tableStyle:${preset}`); setMenuTick((n) => n + 1); }}
                        onToggleHeader={() => { sendTableAction('header'); setMenuTick((n) => n + 1); }}
                        onToggleBandedRows={() => { sendTableAction('bandedRows'); setMenuTick((n) => n + 1); }}
                        onToggleFirstCol={() => { sendTableAction('firstCol'); setMenuTick((n) => n + 1); }}
                      />
                    </div>
                  </div>

                  <div className="table-more-static-row">
                    <span>按当前列排序</span>
                    <span className="table-more-mini-pair">
                      <button type="button" className="table-more-pill-btn" title="按当前列升序排列" onClick={() => { sendTableAction('sortAsc'); setMoreMenuOpen(false); }}>↑ 升</button>
                      <button type="button" className="table-more-pill-btn" title="按当前列降序排列" onClick={() => { sendTableAction('sortDesc'); setMoreMenuOpen(false); }}>↓ 降</button>
                    </span>
                  </div>

                  <div
                    className={`table-more-row table-more-subtrigger ${subFlipLeft ? 'is-flip-left' : ''} ${openSub === 'appearance' ? 'is-sub-open' : ''}`}
                    role="menuitem"
                    aria-haspopup="true"
                    aria-expanded={openSub === 'appearance'}
                    tabIndex={0}
                    onMouseEnter={() => { updateSubFlip(); setOpenSub('appearance'); }}
                    onMouseLeave={() => setOpenSub((cur) => (cur === 'appearance' ? null : cur))}
                    onClick={() => { updateSubFlip(); setOpenSub((cur) => (cur === 'appearance' ? null : 'appearance')); }}
                  >
                    <span>外观与边框</span>
                    <span className="table-more-caret"><ToolbarIcon icon={ChevronRight24Regular} size={13} /></span>
                    <div className="table-more-submenu" onClick={(event) => event.stopPropagation()}>
                      <div className="table-more-sub-field">
                        <span className="table-more-sub-label">表格位置</span>
                        <div className="table-more-seg" role="group" aria-label="表格位置">
                          {([
                            ['left', '靠左', 'tableAlignLeft'],
                            ['center', '居中', 'tableAlignCenter'],
                            ['right', '靠右', 'tableAlignRight'],
                          ] as const).map(([value, label, action]) => (
                            <button
                              key={value}
                              type="button"
                              className={currentTableAlign === value ? 'is-on' : ''}
                              title={`表格${label}`}
                              onClick={() => { sendTableAction(action); setMenuTick((n) => n + 1); }}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="table-more-sub-field">
                        <span className="table-more-sub-label">边框粗细</span>
                        <div className="table-more-seg" role="group" aria-label="表格边框粗细">
                          {([0, 1, 2, 3] as const).map((size) => (
                            <button
                              key={size}
                              type="button"
                              className={currentBorderWidth === size ? 'is-on' : ''}
                              title={size === 0 ? '无边框' : `${size}px 边框`}
                              onClick={() => { sendTableAction(`border${size}`); setMenuTick((n) => n + 1); }}
                            >
                              {size === 0 ? '无' : `${size}px`}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div
                    className={`table-more-row table-more-subtrigger ${subFlipLeft ? 'is-flip-left' : ''} ${openSub === 'export' ? 'is-sub-open' : ''}`}
                    role="menuitem"
                    aria-haspopup="true"
                    aria-expanded={openSub === 'export'}
                    tabIndex={0}
                    onMouseEnter={() => { updateSubFlip(); setOpenSub('export'); }}
                    onMouseLeave={() => setOpenSub((cur) => (cur === 'export' ? null : cur))}
                    onClick={() => { updateSubFlip(); setOpenSub((cur) => (cur === 'export' ? null : 'export')); }}
                  >
                    <span>复制与导出</span>
                    <span className="table-more-caret"><ToolbarIcon icon={ChevronRight24Regular} size={13} /></span>
                    <div className="table-more-submenu" style={{ minWidth: 168 }} onClick={(event) => event.stopPropagation()}>
                      <button type="button" className="table-more-row" onClick={() => { copyWholeTable(); setMoreMenuOpen(false); }}>
                        <span>复制整张表格</span>
                      </button>
                      <button type="button" className="table-more-row" onClick={() => { sendTableAction('copyMarkdown'); setMoreMenuOpen(false); }}>
                        <span>复制为 Markdown</span>
                      </button>
                      <button type="button" className="table-more-row" onClick={() => { sendTableAction('copyCsv'); setMoreMenuOpen(false); }}>
                        <span>复制为 CSV</span>
                      </button>
                    </div>
                  </div>

                  <div className="table-more-sep" />
                  <button type="button" className="table-more-row is-subtle-danger" onClick={() => { sendTableAction('clearCells'); setMoreMenuOpen(false); }}>
                    <span>清空选中内容</span>
                  </button>
                  <button type="button" className="table-more-row is-danger" onClick={() => { sendTableAction('deleteTable'); setMoreMenuOpen(false); }}>
                    <span>删除整个表格</span>
                  </button>
                </div>
              </Popover>
            )}
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}
