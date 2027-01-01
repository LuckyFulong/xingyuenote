import { useRef, useState } from 'react';
import type React from 'react';
import {
  MoreHorizontal24Regular,
  Table24Regular,
  TextAlignCenter24Regular,
  TextAlignLeft24Regular,
  TextAlignRight24Regular,
} from '@fluentui/react-icons';
import { Popover } from '../../shared/ui/Popover';
import { CellFillPalette } from './CellFillPalette';
import { TableStyleGallery } from './TableStyleGallery';
import type { TableStylePresetId, TableStyleState } from '../../tableStyles';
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
import {
  TABLE_BORDER_COLORS,
  TABLE_BORDER_SIZES,
  type CellAlign,
  type TableData,
} from '../../types';
import type { SortDirection } from '../../tableSort';
import type { CellCoord, CellRegion } from './tableBlockHelpers';

export interface TableBlockToolbarProps {
  toolbarRef: React.RefObject<HTMLDivElement>;
  table: TableData;
  anchor: CellCoord;
  cellFocus: CellCoord;
  region: CellRegion;
  regionSize: number;
  rowCount: number;
  colCount: number;
  rowAbove: number;
  rowBelow: number;
  columnLeft: number;
  columnRight: number;
  fillColor: string | undefined;
  cellAlign: CellAlign | undefined;
  colorAnchor: React.RefObject<HTMLButtonElement>;
  alignAnchor: React.RefObject<HTMLButtonElement>;
  borderAnchor: React.RefObject<HTMLButtonElement>;
  colorPickerOpen: boolean;
  setColorPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  alignPickerOpen: boolean;
  setAlignPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  borderPickerOpen: boolean;
  setBorderPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  copyWholeTable: () => void;
  sortByColumn: (col: number, dir: SortDirection) => void;
  insertRow: (at: number) => void;
  insertColumn: (at: number) => void;
  removeSelectedRows: () => void;
  removeSelectedColumns: () => void;
  nudgeRowHeight: (delta: number) => void;
  mergeRegion: () => void;
  splitCell: () => void;
  paintCell: (color: string) => void;
  clearCellFormat: () => void;
  setCellAlign: (patch: Partial<CellAlign>) => void;
  setBorder: (size: number, color: string, dashed?: boolean) => void;
  styleState: TableStyleState;
  onSelectStylePreset: (preset: TableStylePresetId) => void;
  toggleHeader: () => void;
  toggleBandedRows: () => void;
  toggleFirstCol: () => void;
  onDeleteTable?: () => void;
}

export function TableBlockToolbar({
  toolbarRef,
  table,
  anchor,
  cellFocus,
  region,
  regionSize,
  rowCount,
  colCount,
  rowAbove,
  rowBelow,
  columnLeft,
  columnRight,
  fillColor,
  cellAlign,
  colorAnchor,
  alignAnchor,
  borderAnchor,
  colorPickerOpen,
  setColorPickerOpen,
  alignPickerOpen,
  setAlignPickerOpen,
  borderPickerOpen,
  setBorderPickerOpen,
  copyWholeTable,
  sortByColumn,
  insertRow,
  insertColumn,
  removeSelectedRows,
  removeSelectedColumns,
  nudgeRowHeight,
  mergeRegion,
  splitCell,
  paintCell,
  clearCellFormat,
  setCellAlign,
  setBorder,
  styleState,
  onSelectStylePreset,
  toggleHeader,
  toggleBandedRows,
  toggleFirstCol,
  onDeleteTable,
}: TableBlockToolbarProps) {
  const moreAnchor = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  let canSplit = false;
  if (table.spans) {
    for (let r = region.r1; r <= region.r2 && !canSplit; r += 1) {
      for (let c = region.c1; c <= region.c2; c += 1) {
        if (table.spans[`${r}:${c}`]) {
          canSplit = true;
          break;
        }
      }
    }
  }
  const canMerge = regionSize > 1;

  const closeAll = () => {
    setColorPickerOpen(false);
    setAlignPickerOpen(false);
    setBorderPickerOpen(false);
    setMoreOpen(false);
  };

  return (
    <div ref={toolbarRef} className="table-toolbar table-block-toolbar is-slim" role="toolbar" aria-label="表格工具" contentEditable={false}>
      <span className="table-toolbar-label" title="当前选区" aria-label="当前单元格或选区">
        {regionSize > 1
          ? `${region.r2 - region.r1 + 1}×${region.c2 - region.c1 + 1}`
          : `R${anchor.r + 1}C${anchor.c + 1}`}
      </span>

      <div className="table-toolbar-group" role="group" aria-label="样式与对齐">
        <button
          ref={colorAnchor}
          type="button"
          className="toolbar-icon-button"
          aria-expanded={colorPickerOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { const next = !colorPickerOpen; closeAll(); setColorPickerOpen(next); }}
          title="单元格底色"
          aria-label="单元格底色"
        >
          <ColorToolbarIcon kind="fill" color={fillColor === 'transparent' ? undefined : fillColor} />
        </button>
        {colorPickerOpen && (
          <Popover anchorRef={colorAnchor} onClose={() => setColorPickerOpen(false)} width={210}>
            <CellFillPalette color={fillColor} onPick={(color) => { paintCell(color); setColorPickerOpen(false); }} onCustomColor={paintCell} />
          </Popover>
        )}

        <button
          ref={alignAnchor}
          type="button"
          className="toolbar-icon-button"
          aria-expanded={alignPickerOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { const next = !alignPickerOpen; closeAll(); setAlignPickerOpen(next); }}
          title="单元格对齐"
          aria-label="单元格对齐"
        >
          <ToolbarIcon icon={TextAlignCenter24Regular} />
        </button>
        {alignPickerOpen && (
          <Popover anchorRef={alignAnchor} onClose={() => setAlignPickerOpen(false)} width={186}>
            <div className="align-popover">
              <span className="align-popover-label">水平</span>
              <div className="align-row">
                <button type="button" className="toolbar-icon-button" aria-pressed={(cellAlign?.h ?? 'left') === 'left'} onMouseDown={(e) => e.preventDefault()} onClick={() => setCellAlign({ h: 'left' })} title="左对齐">
                  <ToolbarIcon icon={TextAlignLeft24Regular} />
                </button>
                <button type="button" className="toolbar-icon-button" aria-pressed={cellAlign?.h === 'center'} onMouseDown={(e) => e.preventDefault()} onClick={() => setCellAlign({ h: 'center' })} title="居中">
                  <ToolbarIcon icon={TextAlignCenter24Regular} />
                </button>
                <button type="button" className="toolbar-icon-button" aria-pressed={cellAlign?.h === 'right'} onMouseDown={(e) => e.preventDefault()} onClick={() => setCellAlign({ h: 'right' })} title="右对齐">
                  <ToolbarIcon icon={TextAlignRight24Regular} />
                </button>
              </div>
              <span className="align-popover-label">垂直</span>
              <div className="align-row">
                <button type="button" className="toolbar-icon-button" aria-pressed={(cellAlign?.v ?? 'top') === 'top'} onMouseDown={(e) => e.preventDefault()} onClick={() => setCellAlign({ v: 'top' })} title="顶端对齐">
                  <CellAlignTopIcon />
                </button>
                <button type="button" className="toolbar-icon-button" aria-pressed={cellAlign?.v === 'middle'} onMouseDown={(e) => e.preventDefault()} onClick={() => setCellAlign({ v: 'middle' })} title="垂直居中">
                  <CellAlignMiddleIcon />
                </button>
                <button type="button" className="toolbar-icon-button" aria-pressed={cellAlign?.v === 'bottom'} onMouseDown={(e) => e.preventDefault()} onClick={() => setCellAlign({ v: 'bottom' })} title="底端对齐">
                  <CellAlignBottomIcon />
                </button>
              </div>
            </div>
          </Popover>
        )}

        <button
          ref={borderAnchor}
          type="button"
          className="toolbar-icon-button"
          aria-expanded={borderPickerOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { const next = !borderPickerOpen; closeAll(); setBorderPickerOpen(next); }}
          title="表格边框"
          aria-label="表格边框"
        >
          <ToolbarIcon icon={Table24Regular} />
        </button>
        {borderPickerOpen && (
          <Popover anchorRef={borderAnchor} onClose={() => setBorderPickerOpen(false)} width={196}>
            <div className="border-popover">
              <span className="align-popover-label">粗细</span>
              <div className="align-row">
                {TABLE_BORDER_SIZES.map((size) => (
                  <button
                    key={size}
                    type="button"
                    className={size === (table.border?.size ?? 1) ? 'is-on' : ''}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      setBorder(size, table.border?.color ?? TABLE_BORDER_COLORS[0], table.border?.dashed)
                    }
                    title={size === 0 ? '无边框' : `${size}px`}
                  >
                    {size === 0 ? '无' : `${size}px`}
                  </button>
                ))}
              </div>
              <span className="align-popover-label">颜色</span>
              <div className="cell-color-grid border-grid">
                {TABLE_BORDER_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className="cell-color-swatch"
                    style={{ background: color }}
                    title={color}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      setBorder(
                        table.border?.size ?? 1,
                        color,
                        table.border?.dashed,
                      )
                    }
                  />
                ))}
              </div>
              <button
                type="button"
                className={`border-style-btn ${table.border?.dashed ? 'is-on' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  setBorder(
                    table.border?.size ?? 1,
                    table.border?.color ?? TABLE_BORDER_COLORS[0],
                    !table.border?.dashed,
                  )
                }
              >
                虚线
              </button>
            </div>
          </Popover>
        )}

        <button
          type="button"
          className="toolbar-icon-button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { closeAll(); clearCellFormat(); }}
          title="清除单元格格式"
          aria-label="清除单元格格式"
        >
          <ClearFormatIcon />
        </button>
      </div>

      <div className="table-toolbar-group" role="group" aria-label="合并单元格">
        <button
          type="button"
          className={`table-toolbar-label-btn ${canMerge ? 'is-ready' : ''}`}
          aria-label="合并选中单元格"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => mergeRegion()}
          disabled={!canMerge}
          title="把选中的单元格合并成一格"
        >
          <TableMergeIcon />
          <span>合并</span>
        </button>
        {canSplit && (
          <button
            type="button"
            className="table-toolbar-label-btn is-ready"
            aria-label="拆回单个单元格"
            onMouseDown={(e) => e.preventDefault()}
            onClick={splitCell}
            title="拆回单个单元格"
          >
            <TableSplitIcon />
            <span>拆分</span>
          </button>
        )}
      </div>

      <div className="table-toolbar-group" role="group" aria-label="更多表格操作">
        <button
          ref={moreAnchor}
          type="button"
          className="toolbar-icon-button table-more-icon-btn"
          aria-label="更多表格操作"
          title="更多表格操作"
          aria-expanded={moreOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { const next = !moreOpen; closeAll(); setMoreOpen(next); }}
        >
          <ToolbarIcon icon={MoreHorizontal24Regular} />
        </button>
        {moreOpen && (
          <Popover anchorRef={moreAnchor} onClose={() => setMoreOpen(false)} align="end" width={264} ariaLabel="更多表格操作">
            <div className="table-more-menu" role="menu">
              <div className="table-more-matrix" role="group" aria-label="快捷增删行列">
                <button
                  type="button"
                  className="table-more-mx-btn"
                  title="在上方插入行"
                  aria-label="在上方插入行"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { insertRow(rowAbove); setMoreOpen(false); }}
                >
                  <InsertRowAboveIcon />
                  <span>上行</span>
                </button>
                <button
                  type="button"
                  className="table-more-mx-btn"
                  title="在下方插入行"
                  aria-label="在下方插入行"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { insertRow(rowBelow); setMoreOpen(false); }}
                >
                  <InsertRowBelowIcon />
                  <span>下行</span>
                </button>
                <button
                  type="button"
                  className="table-more-mx-btn"
                  title="在左侧插入列"
                  aria-label="在左侧插入列"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { insertColumn(columnLeft); setMoreOpen(false); }}
                >
                  <InsertColumnLeftIcon />
                  <span>左列</span>
                </button>
                <button
                  type="button"
                  className="table-more-mx-btn"
                  title="在右侧插入列"
                  aria-label="在右侧插入列"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { insertColumn(columnRight); setMoreOpen(false); }}
                >
                  <InsertColumnRightIcon />
                  <span>右列</span>
                </button>
                <span className="table-more-matrix-vsep" aria-hidden="true" />
                <button
                  type="button"
                  className="table-more-mx-btn is-del"
                  title={rowCount <= 1 ? '仅剩 1 行，无法继续删除' : (region.r2 - region.r1 + 1) >= rowCount ? '当前选区已覆盖全部行，无法删空表格；如需移除请使用「删除整个表格」' : '删除选中行'}
                  aria-label="删除选中行"
                  disabled={rowCount <= 1 || (region.r2 - region.r1 + 1) >= rowCount}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { removeSelectedRows(); setMoreOpen(false); }}
                >
                  <ToolbarIcon icon={DeleteRowIcon} />
                  <span>删行</span>
                </button>
                <button
                  type="button"
                  className="table-more-mx-btn is-del"
                  title={colCount <= 1 ? '仅剩 1 列，无法继续删除' : (region.c2 - region.c1 + 1) >= colCount ? '当前选区已覆盖全部列（含通栏合并单元格），无法删空表格；请点选具体列或使用「删除整个表格」' : '删除选中列'}
                  aria-label="删除选中列"
                  disabled={colCount <= 1 || (region.c2 - region.c1 + 1) >= colCount}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { removeSelectedColumns(); setMoreOpen(false); }}
                >
                  <ToolbarIcon icon={DeleteColumnIcon} />
                  <span>删列</span>
                </button>
              </div>

              <div className="table-more-sep" />

              <TableStyleGallery
                compact
                state={styleState}
                onSelectPreset={onSelectStylePreset}
                onToggleHeader={toggleHeader}
                onToggleBandedRows={toggleBandedRows}
                onToggleFirstCol={toggleFirstCol}
              />

              <div className="table-more-sep" />

              <div className="table-more-static-row">
                <span>按当前列排序</span>
                <span className="table-more-mini-pair">
                  <button type="button" className="table-more-pill-btn" title="按当前列升序排列" onMouseDown={(e) => e.preventDefault()} onClick={() => { sortByColumn(cellFocus.c, 'asc'); setMoreOpen(false); }}>↑ 升</button>
                  <button type="button" className="table-more-pill-btn" title="按当前列降序排列" onMouseDown={(e) => e.preventDefault()} onClick={() => { sortByColumn(cellFocus.c, 'desc'); setMoreOpen(false); }}>↓ 降</button>
                </span>
              </div>

              <div className="table-more-static-row">
                <span>调整行高</span>
                <span className="table-more-mini-pair">
                  <button type="button" className="table-more-pill-btn" title="加高当前行" onMouseDown={(e) => e.preventDefault()} onClick={() => nudgeRowHeight(6)}>↑ 加高</button>
                  <button type="button" className="table-more-pill-btn" title="压低当前行" onMouseDown={(e) => e.preventDefault()} onClick={() => nudgeRowHeight(-6)}>↓ 压低</button>
                </span>
              </div>

              <button type="button" className="table-more-row" onMouseDown={(e) => e.preventDefault()} onClick={() => { copyWholeTable(); setMoreOpen(false); }}>
                <span>复制整张表格</span>
              </button>

              {onDeleteTable && (
                <>
                  <div className="table-more-sep" />
                  <button type="button" className="table-more-row is-danger" onMouseDown={(e) => e.preventDefault()} onClick={() => { onDeleteTable(); setMoreOpen(false); }}>
                    <span>删除整个表格</span>
                  </button>
                </>
              )}
            </div>
          </Popover>
        )}
      </div>
    </div>
  );
}
