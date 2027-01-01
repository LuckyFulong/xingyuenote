import { useLayoutEffect, useState, type RefObject } from 'react';
import {
  Add24Regular,
  ChevronLeft24Regular,
  Delete24Regular,
  Dismiss24Regular,
  MoreHorizontal24Regular,
  Subtract24Regular,
  Table24Regular,
} from '@fluentui/react-icons';
import { FluentIcon } from '../../shared/ui/FluentIcon';
import { tableGrid, tableRows } from '../../tableSelection';
import { TABLE_BORDER_COLORS, TABLE_BORDER_SIZES, type TableData } from '../../types';
import {
  DEFAULT_TABLE_STYLE_STATE,
  TABLE_STYLE_PRESETS,
  type TableStylePresetId,
  type TableStyleState,
} from '../../tableStyles';
import { useStore } from '../../store';
import { CellFillPalette } from './CellFillPalette';
import './MobileTableBlock.css';

export type MobileTableGrip = { axis: 'row' | 'column'; index: number } | { axis: 'table' };
export type MobileTableAction = 'before' | 'after' | 'remove' | 'merge' | 'split' | 'header' | 'bandedRows' | 'firstCol' | 'copy' | 'delete'
  | 'sortAsc' | 'sortDesc'
  | `tableStyle:${TableStylePresetId}`
  | `fill:${string}` | `align${'Left' | 'Center' | 'Right' | 'Top' | 'Middle' | 'Bottom'}`
  | `border${number}` | `borderColor:${string}` | 'borderDashed';

function columnLabel(index: number) {
  let label = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label;
}

function measureTable(table: HTMLTableElement, frame: HTMLElement, scroll: HTMLElement) {
  const tableBox = table.getBoundingClientRect();
  const frameBox = frame.getBoundingClientRect();
  const scroller = scroll.getBoundingClientRect();
  const grid = tableGrid(table);
  const columns = Math.max(0, ...grid.map((row) => row.length));
  const edges: (number | undefined)[] = Array(columns + 1);
  edges[0] = tableBox.left;
  edges[columns] = tableBox.right;

  // Prefer the actual column edges; interpolate only where every row spans them.
  const colElements = Array.from(table.querySelectorAll<HTMLTableColElement>(':scope > colgroup > col'));
  if (colElements.length === columns && !colElements.some((col) => col.span !== 1)) {
    colElements.forEach((col, index) => {
      const box = col.getBoundingClientRect();
      if (index > 0 && box.width > 0) edges[index] = box.left;
    });
  }
  const seen = new Set<HTMLTableCellElement>();
  grid.forEach((row) => row.forEach((cell, index) => {
    if (seen.has(cell)) return;
    seen.add(cell);
    const box = cell.getBoundingClientRect();
    edges[index] ??= box.left;
    edges[index + cell.colSpan] ??= box.right;
  }));
  for (let i = 1, start = 0; i <= columns; i++) {
    const right = edges[i];
    if (right === undefined) continue;
    const left = edges[start]!;
    for (let j = start + 1; j < i; j++) edges[j] = left + (right - left) * (j - start) / (i - start);
    start = i;
  }

  const rows = tableRows(table).map((row) => {
    const rect = row.getBoundingClientRect();
    return { start: rect.top - frameBox.top, end: rect.bottom - frameBox.top };
  });
  const cols = Array.from({ length: columns }, (_, index) => ({
    start: edges[index]! - scroller.left,
    end: edges[index + 1]! - scroller.left,
  }));
  const editor = frame.closest('.mobile-editor-scroll')?.getBoundingClientRect();
  const viewport = window.visualViewport;
  return {
    rows, cols,
    gridTop: tableBox.top - frameBox.top,
    gridBottom: tableBox.bottom - frameBox.top,
    left: scroller.left - frameBox.left,
    width: Math.min(scroller.width, tableBox.width),
    topLimit: Math.max(editor?.top ?? 0, viewport?.offsetTop ?? 0) - frameBox.top,
    bottomLimit: Math.min(editor?.bottom ?? window.innerHeight, viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - frameBox.top,
  };
}

export function MobileTableChrome({ frameRef, table, grip, onGrip, onAction, fill, border, header, styleState, canMerge, canSplit, canDelete, revision }: {
  frameRef: RefObject<HTMLElement | null>;
  table: HTMLTableElement;
  grip: MobileTableGrip | null;
  onGrip: (grip: MobileTableGrip | null) => void;
  onAction: (action: MobileTableAction) => void;
  fill?: string;
  border?: TableData['border'];
  header?: boolean;
  styleState?: TableStyleState;
  canMerge?: boolean;
  canSplit?: boolean;
  canDelete?: boolean;
  revision?: unknown;
}) {
  const isDark = useStore((s) => s.resolvedTheme === 'dark');
  const [layout, setLayout] = useState<ReturnType<typeof measureTable> | null>(null);
  const [panel, setPanel] = useState<'more' | 'style' | 'fill' | 'align' | 'border' | null>(null);
  const effectiveStyle: TableStyleState = styleState ?? { ...DEFAULT_TABLE_STYLE_STATE, header: Boolean(header) };
  const gripKey = grip ? `${grip.axis}:${grip.axis === 'table' ? '' : grip.index}` : '';

  useLayoutEffect(() => { setPanel(null); }, [gripKey, table]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const scroll = table.parentElement;
    if (!frame || !scroll) return;
    const editorScroll = frame.closest('.mobile-editor-scroll');
    const viewport = window.visualViewport;
    const place = () => {
      if (table.isConnected) setLayout(measureTable(table, frame, scroll));
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(table);
    size.observe(scroll);
    size.observe(frame);
    // Equal-sized grid edits don't necessarily trigger ResizeObserver.
    const changes = new MutationObserver(place);
    changes.observe(table, { childList: true, subtree: true, attributes: true, attributeFilter: ['rowspan', 'colspan', 'style'] });
    scroll.addEventListener('scroll', place, { passive: true });
    editorScroll?.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      size.disconnect();
      changes.disconnect();
      scroll.removeEventListener('scroll', place);
      editorScroll?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [frameRef, table]);

  useLayoutEffect(() => {
    if (!grip) return;
    const grid = tableGrid(table);
    const cells = grip.axis === 'table' ? grid.flat() : grip.axis === 'row' ? grid[grip.index] ?? []
      : grid.map((row) => row[grip.index]);
    const shown = new Set(cells.filter(Boolean));
    shown.forEach((cell) => cell.setAttribute('data-table-picked', 'true'));
    return () => shown.forEach((cell) => cell.removeAttribute('data-table-picked'));
  }, [grip, table, revision]);

  if (!layout || layout.width <= 0) return null;
  const { rows, cols, gridTop, gridBottom, left, width, topLimit, bottomLimit } = layout;
  const title = !grip ? '' : grip.axis === 'table' ? '整张表' : grip.axis === 'row' ? `第 ${grip.index + 1} 行` : `${columnLabel(grip.index)} 列`;
  const axis = grip?.axis === 'row' ? '行' : '列';
  const canRemove = grip?.axis === 'row' ? rows.length > 1 : cols.length > 1;
  const row = grip?.axis === 'row' ? rows[grip.index] : null;
  const preferred = gridTop - 73;
  const alternate = (row?.end ?? gridBottom) + 5;
  const railTop = preferred >= topLimit + 3 ? preferred
    : alternate + 44 <= bottomLimit ? alternate
      : Math.max(topLimit + 3, Math.min((row?.start ?? gridTop) - 47, bottomLimit - 47));
  const choose = (next: MobileTableGrip, selected: boolean) => onGrip(selected ? null : next);
  const close = () => onGrip(null);
  const back = () => setPanel(panel === 'more' || panel === 'style' ? null : 'more');
  const run = (action: MobileTableAction, keepPanel = false) => { if (!keepPanel) setPanel(null); onAction(action); };
  const button = (label: string, action: MobileTableAction, disabled?: boolean) => (
    <button className="mobile-table-tool" type="button" disabled={disabled} onClick={() => run(action)}>{label}</button>
  );

  return (
    <div className="mobile-table-chrome" onPointerDown={(event) => {
      if (event.pointerType === 'touch' && event.target instanceof Element && event.target.closest('button')) event.preventDefault();
    }} onMouseDown={(event) => {
      // Chrome is a sibling of the contenteditable host, never stored HTML.
      // Prevent button focus by pointer so the IME keeps the original host.
      if (event.target instanceof Element && event.target.closest('button')) event.preventDefault();
    }} onKeyDown={(event) => {
      if (event.key !== 'Escape' || !grip) return;
      event.preventDefault();
      event.stopPropagation();
      if (panel) back();
      else close();
    }}>
      <div className="mobile-table-axis-columns" role="group" aria-label="选择表格列" style={{ left, width, top: gridTop - 24 }}>
        {cols.map(({ start, end }, index) => {
          const selected = grip?.axis === 'column' && grip.index === index;
          return <button key={index} type="button" className="mobile-table-grip" data-table-column-grip={index}
            aria-label={`${columnLabel(index)} 列`} aria-pressed={selected} style={{ left: start, width: end - start }}
            onFocus={() => {
              tableGrid(table).find((row) => row[index])?.[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }} onClick={() => choose({ axis: 'column', index }, selected)}>{columnLabel(index)}</button>;
        })}
      </div>
      <div className="mobile-table-axis-rows" role="group" aria-label="选择表格行" style={{ left: left - 20 }}>
        {rows.map(({ start, end }, index) => {
          const selected = grip?.axis === 'row' && grip.index === index;
          return <button key={index} type="button" className="mobile-table-grip" data-table-row-grip={index}
            aria-label={`第 ${index + 1} 行`} aria-pressed={selected} style={{ top: start, height: end - start }}
            onClick={() => choose({ axis: 'row', index }, selected)}>{index + 1}</button>;
        })}
      </div>
      <button className="mobile-table-grip mobile-table-corner" type="button" aria-label="选择整张表" aria-pressed={grip?.axis === 'table'}
        style={{ left: left - 20, top: gridTop - 24 }} onClick={() => choose({ axis: 'table' }, grip?.axis === 'table')}><FluentIcon icon={Table24Regular} size={13} /></button>
      {grip && <div className="mobile-table-rail" role="group" aria-label={`${title}操作`} data-table-context={grip.axis}
        style={{ top: railTop }}>
        {panel && <button className="mobile-table-tool mobile-table-icon" type="button" onClick={back} aria-label="返回" data-mobile-menu-close=""><FluentIcon icon={ChevronLeft24Regular} size={16} /></button>}
        <div className="mobile-table-rail-scroll" key={panel ?? 'primary'}>
          {!panel && <>
            <span className="mobile-table-label" aria-hidden="true">{title}</span>
            {grip.axis === 'table' ? <>
              <button className="mobile-table-tool" type="button" onClick={() => setPanel('style')}>样式</button>
              <button className="mobile-table-tool" type="button" aria-pressed={effectiveStyle.header} onClick={() => run('header')}>表头</button>
              {button('复制', 'copy')}
              {canDelete && <button className="mobile-table-tool mobile-table-danger" type="button" aria-label="删除表格" onClick={() => run('delete')}><FluentIcon icon={Delete24Regular} size={15} /></button>}
            </> : <>
              <button className="mobile-table-tool" type="button" aria-label={grip.axis === 'row' ? '上方插入行' : '左侧插入列'} onClick={() => run('before')}>
                <FluentIcon icon={Add24Regular} size={13} />{grip.axis === 'row' ? '上' : '左'}</button>
              <button className="mobile-table-tool" type="button" aria-label={grip.axis === 'row' ? '下方插入行' : '右侧插入列'} onClick={() => run('after')}>
                <FluentIcon icon={Add24Regular} size={13} />{grip.axis === 'row' ? '下' : '右'}</button>
              <button className="mobile-table-tool mobile-table-danger" type="button" aria-label={`删除${axis}`} disabled={!canRemove} onClick={() => run('remove')}>
                <FluentIcon icon={Subtract24Regular} size={14} />{axis}</button>
            </>}
          </>}
          {panel === 'more' && (grip.axis === 'table' ?
            <button className="mobile-table-tool" type="button" onClick={() => setPanel('border')}>边框</button> : <>
              {button('升序', 'sortAsc')}
              {button('降序', 'sortDesc')}
              {button('合并', 'merge', !canMerge)}
              {button('拆分', 'split', !canSplit)}
              <button className="mobile-table-tool" type="button" onClick={() => setPanel('fill')}>底色</button>
              <button className="mobile-table-tool" type="button" onClick={() => setPanel('align')}>对齐</button>
            </>)}
          {panel === 'style' && <>
            <button className="mobile-table-tool" type="button" aria-pressed={effectiveStyle.header} onClick={() => run('header', true)}>表头</button>
            <button className="mobile-table-tool" type="button" aria-pressed={effectiveStyle.bandedRows} onClick={() => run('bandedRows', true)}>斑马纹</button>
            <button className="mobile-table-tool" type="button" aria-pressed={effectiveStyle.firstCol} onClick={() => run('firstCol', true)}>首列</button>
            {TABLE_STYLE_PRESETS.map((preset) => {
              const palette = isDark ? preset.dark : preset.light;
              const selected = effectiveStyle.preset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className="mobile-table-tool mobile-table-style-chip"
                  aria-pressed={selected}
                  onClick={() => run(`tableStyle:${preset.id}`, true)}
                >
                  <span
                    className={`mobile-table-style-dot is-${preset.borderKind}`}
                    aria-hidden="true"
                    style={{
                      backgroundColor: preset.borderKind === 'three-line' ? 'transparent' : palette.headerBg,
                      borderColor: palette.accentBorder,
                    }}
                  />
                  {preset.name}
                </button>
              );
            })}
          </>}
          {panel === 'fill' && <CellFillPalette color={fill} onPick={(color) => run(`fill:${color}`)} onCustomColor={(color) => run(`fill:${color}`)} />}
          {panel === 'align' && <>
            {button('左齐', 'alignLeft')}{button('居中', 'alignCenter')}{button('右齐', 'alignRight')}
            {button('顶端', 'alignTop')}{button('垂直居中', 'alignMiddle')}{button('底端', 'alignBottom')}
          </>}
          {panel === 'border' && <>
            {TABLE_BORDER_SIZES.map((size) => <button key={size} type="button" className="mobile-table-tool" aria-pressed={(border?.size ?? 1) === size}
              onClick={() => run(`border${size}`)}>{size ? `${size}px` : '无边框'}</button>)}
            <button type="button" className="mobile-table-tool" aria-pressed={border?.dashed ?? false} onClick={() => run('borderDashed')}>虚线</button>
            {TABLE_BORDER_COLORS.map((color) => <button key={color} type="button" className="mobile-table-tool mobile-table-swatch"
              aria-label={`边框颜色 ${color}`} aria-pressed={border?.color === color} onClick={() => run(`borderColor:${color}`)}><span style={{ background: color }} /></button>)}
          </>}
        </div>
        {!panel && <button className="mobile-table-tool mobile-table-icon" type="button" aria-label="更多表格操作" onClick={() => setPanel('more')}><FluentIcon icon={MoreHorizontal24Regular} size={17} /></button>}
        {!panel && <button className="mobile-table-tool mobile-table-icon" type="button" aria-label="关闭表格操作" data-mobile-menu-close="" onClick={close}><FluentIcon icon={Dismiss24Regular} size={15} /></button>}
      </div>}
    </div>
  );
}
