import { colorToHex } from '../../textFormatting';
import '../../tableToolbar.css';

export interface TableFillState {
  targetId: string;
  // Undefined is mixed, transparent is no fill, and null clears the selection state.
  color: string | undefined | null;
}

const CELL_FILL_OPTIONS = [
  { color: 'transparent', name: '无底色' },
  { color: '#dbeafe', name: '浅蓝' },
  { color: '#fef3c7', name: '浅黄' },
  { color: '#dcfce7', name: '浅绿' },
  { color: '#fce7f3', name: '浅粉' },
  { color: '#ede9fe', name: '浅紫' },
  { color: '#e2e8f0', name: '浅灰' },
] as const;

export function CellFillPalette({ color, onPick, onCustomColor }: {
  color: string | undefined;
  onPick: (color: string) => void;
  onCustomColor: (color: string) => void;
}) {
  const current = color && color !== 'transparent' ? colorToHex(color).toLowerCase() : color;
  return (
    <div className="swatch-popover table-fill-swatches" role="group" aria-label="单元格底色">
      {CELL_FILL_OPTIONS.map(({ name, color }) => (
        <button
          key={color}
          type="button"
          className={`swatch${current === color ? ' is-current' : ''}`}
          style={color === 'transparent' ? undefined : { backgroundColor: color }}
          data-transparent={color === 'transparent'}
          title={name}
          aria-label={name}
          aria-pressed={current === color}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(color)}
        />
      ))}
      <label className="custom-color-option">
        <span>自定义颜色</span>
        <input
          aria-label="自定义单元格底色"
          type="color"
          value={current && current !== 'transparent' ? current : '#2563eb'}
          onChange={(event) => onCustomColor(event.target.value)}
        />
      </label>
    </div>
  );
}
