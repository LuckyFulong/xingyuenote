import { useRef, type RefObject } from 'react';
import {
  ArrowSortDown20Regular,
  ArrowSortUp20Regular,
  ChevronDown12Regular,
  Delete20Regular,
  PanelTopGallery20Regular,
  Table20Regular,
  TextAlignCenter20Regular,
  TextAlignLeft20Regular,
  TextAlignRight20Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { Popover } from '../../shared/ui/Popover';
import {
  CellAlignBottomIcon,
  CellAlignMiddleIcon,
  CellAlignTopIcon,
  ClearFormatIcon,
  ColorToolbarIcon,
  DecreaseRowHeightIcon,
  DeleteColumnIcon,
  DeleteRowIcon,
  IncreaseRowHeightIcon,
  InsertColumnLeftIcon,
  InsertColumnRightIcon,
  InsertRowAboveIcon,
  InsertRowBelowIcon,
  TableMergeIcon,
  TableSplitIcon,
  ToolbarIcon,
} from '../../shared/ui/ToolbarIcons';
import { CellFillPalette } from '../../features/blocks/CellFillPalette';
import { TableStyleGallery } from '../../features/blocks/TableStyleGallery';
import type { TableStyleState } from '../../tableStyles';
import type { RibbonPanel } from './ribbonConstants';
import { Group, IconButton } from './RibbonPrimitives';

interface RibbonTableTabProps {
  panel: RibbonPanel;
  setPanel: (panel: RibbonPanel) => void;
  anchorFill: RefObject<HTMLButtonElement>;
  fillColor: string | null | undefined;
  tableSelection: { canMerge: boolean; canSplit: boolean; selectedCount?: number } | null;
  tableBorderSize: number | null;
  tableStyleState: TableStyleState;
  sendTableAction: (action: string) => void;
}

export function RibbonTableTab({
  panel,
  setPanel,
  anchorFill,
  fillColor,
  tableSelection,
  tableBorderSize,
  tableStyleState,
  sendTableAction,
}: RibbonTableTabProps) {
  const anchorBorder = useRef<HTMLButtonElement>(null);
  const anchorStyle = useRef<HTMLButtonElement>(null);
  const borderLabel = tableBorderSize === 0
    ? '无边框'
    : tableBorderSize != null
      ? `${tableBorderSize}px`
      : '边框';

  return (
    <>
      <Group label="插入行列">
        <IconButton compact title="在上方插入行" onClick={() => sendTableAction('addRowAbove')}><InsertRowAboveIcon /></IconButton>
        <IconButton compact title="在下方插入行" onClick={() => sendTableAction('addRow')}><InsertRowBelowIcon /></IconButton>
        <span className="toolbar-icon-divider" aria-hidden="true" />
        <IconButton compact title="在左侧插入列" onClick={() => sendTableAction('addColLeft')}><InsertColumnLeftIcon /></IconButton>
        <IconButton compact title="在右侧插入列" onClick={() => sendTableAction('addCol')}><InsertColumnRightIcon /></IconButton>
      </Group>
      <Group label="删除行列">
        <IconButton compact title="删除选中行" onClick={() => sendTableAction('delRow')}><ToolbarIcon icon={DeleteRowIcon} /></IconButton>
        <IconButton compact title="删除列" onClick={() => sendTableAction('delCol')}><ToolbarIcon icon={DeleteColumnIcon} /></IconButton>
        <IconButton compact title="删除整个表格" onClick={() => sendTableAction('deleteTable')}><FluentIcon icon={Delete20Regular} size={20} /></IconButton>
      </Group>
      <Group label="排序">
        <IconButton compact title="按当前列升序排列" onClick={() => sendTableAction('sortAsc')}><FluentIcon icon={ArrowSortUp20Regular} size={20} /></IconButton>
        <IconButton compact title="按当前列降序排列" onClick={() => sendTableAction('sortDesc')}><FluentIcon icon={ArrowSortDown20Regular} size={20} /></IconButton>
      </Group>

      <Group label="行高">
        <IconButton compact title="增加选中行行高" onClick={() => sendTableAction('rowTaller')}><ToolbarIcon icon={IncreaseRowHeightIcon} /></IconButton>
        <IconButton compact title="减小选中行行高" onClick={() => sendTableAction('rowShorter')}><ToolbarIcon icon={DecreaseRowHeightIcon} /></IconButton>
      </Group>

      <Group label="单元格">
        <button
          type="button"
          className={`table-toolbar-label-btn ${tableSelection?.canMerge ? 'is-ready' : ''}`}
          title="合并选区"
          aria-label="合并选区"
          disabled={!tableSelection?.canMerge}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => sendTableAction('merge')}
        >
          <TableMergeIcon />
          <span>合并</span>
        </button>
        <button
          type="button"
          className={`table-toolbar-label-btn ${tableSelection?.canSplit ? 'is-ready' : ''}`}
          title="拆分单元格"
          aria-label="拆分单元格"
          disabled={!tableSelection?.canSplit}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => sendTableAction('split')}
        >
          <TableSplitIcon />
          <span>拆分</span>
        </button>
      </Group>

      <Group label="字体对齐">
        <IconButton compact title="左对齐" onClick={() => sendTableAction('alignLeft')}><FluentIcon icon={TextAlignLeft20Regular} size={20} /></IconButton>
        <IconButton compact title="水平居中" onClick={() => sendTableAction('alignCenter')}><FluentIcon icon={TextAlignCenter20Regular} size={20} /></IconButton>
        <IconButton compact title="右对齐" onClick={() => sendTableAction('alignRight')}><FluentIcon icon={TextAlignRight20Regular} size={20} /></IconButton>
        <IconButton compact title="顶端对齐" onClick={() => sendTableAction('alignTop')}><CellAlignTopIcon size={20} /></IconButton>
        <IconButton compact title="垂直居中" onClick={() => sendTableAction('alignMiddle')}><CellAlignMiddleIcon size={20} /></IconButton>
        <IconButton compact title="底端对齐" onClick={() => sendTableAction('alignBottom')}><CellAlignBottomIcon size={20} /></IconButton>
      </Group>

      <Group label="表格位置">
        <button type="button" className="table-toolbar-label-btn" title="表格靠左" onMouseDown={(e) => e.preventDefault()} onClick={() => sendTableAction('tableAlignLeft')}>靠左</button>
        <button type="button" className="table-toolbar-label-btn" title="表格居中" onMouseDown={(e) => e.preventDefault()} onClick={() => sendTableAction('tableAlignCenter')}>居中</button>
        <button type="button" className="table-toolbar-label-btn" title="表格靠右" onMouseDown={(e) => e.preventDefault()} onClick={() => sendTableAction('tableAlignRight')}>靠右</button>
      </Group>

      <Group label="底纹与边框">
        <button
          ref={anchorFill}
          type="button"
          className="ribbon-btn toolbar-icon-button"
          title="单元格底色"
          aria-label="单元格底色"
          aria-expanded={panel === 'fill'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setPanel(panel === 'fill' ? null : 'fill')}
        >
          <ColorToolbarIcon kind="fill" color={fillColor === 'transparent' ? undefined : fillColor ?? undefined} />
        </button>
        {panel === 'fill' && (
          <Popover anchorRef={anchorFill} onClose={() => setPanel(null)} width={210}>
            <CellFillPalette
              color={fillColor ?? undefined}
              onPick={(color) => { sendTableAction(`fill:${color}`); setPanel(null); }}
              onCustomColor={(color) => sendTableAction(`fill:${color}`)}
            />
          </Popover>
        )}

        <button
          ref={anchorBorder}
          type="button"
          className="ribbon-border-dropdown"
          title="表格边框粗细"
          aria-label="表格边框粗细"
          aria-expanded={panel === 'border'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setPanel(panel === 'border' ? null : 'border')}
        >
          <FluentIcon icon={Table20Regular} size={16} />
          <span>{borderLabel}</span>
          <FluentIcon icon={ChevronDown12Regular} size={12} />
        </button>
        {panel === 'border' && (
          <Popover anchorRef={anchorBorder} onClose={() => setPanel(null)} width={184} ariaLabel="表格边框粗细">
            <div className="ribbon-border-menu">
              {([
                [0, '无边框', '隐藏线条'],
                [1, '1px', null],
                [2, '2px', null],
                [3, '3px', null],
              ] as const).map(([size, label, note]) => (
                <button
                  key={size}
                  type="button"
                  className={`ribbon-border-opt ${tableBorderSize === size ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { sendTableAction(`border${size}`); setPanel(null); }}
                >
                  <span>{label}</span>
                  {note ? (
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{note}</span>
                  ) : (
                    <span className="ribbon-border-line" style={{ borderTopWidth: size }} />
                  )}
                </button>
              ))}
            </div>
          </Popover>
        )}
      </Group>

      <Group label="结构">
        <button
          ref={anchorStyle}
          type="button"
          className="ribbon-border-dropdown"
          title="表格样式（表头颜色、斑马纹、三线表）"
          aria-label="表格样式"
          aria-expanded={panel === 'tableStyle'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setPanel(panel === 'tableStyle' ? null : 'tableStyle')}
        >
          <FluentIcon icon={PanelTopGallery20Regular} size={16} />
          <span>样式</span>
          <FluentIcon icon={ChevronDown12Regular} size={12} />
        </button>
        {panel === 'tableStyle' && (
          <Popover anchorRef={anchorStyle} onClose={() => setPanel(null)} width={276} ariaLabel="表格样式">
            <TableStyleGallery
              state={tableStyleState}
              onSelectPreset={(preset) => sendTableAction(`tableStyle:${preset}`)}
              onToggleHeader={() => sendTableAction('header')}
              onToggleBandedRows={() => sendTableAction('bandedRows')}
              onToggleFirstCol={() => sendTableAction('firstCol')}
            />
          </Popover>
        )}
        <IconButton compact title="清除单元格格式" onClick={() => sendTableAction('clearFormat')}><ClearFormatIcon /></IconButton>
      </Group>
    </>
  );
}
