import { useStore } from '../../store';
import {
  TABLE_STYLE_PRESETS,
  type TableStylePresetId,
  type TableStyleState,
} from '../../tableStyles';

export interface TableStyleGalleryProps {
  state: TableStyleState;
  onSelectPreset: (preset: TableStylePresetId) => void;
  onToggleHeader: () => void;
  onToggleBandedRows: () => void;
  onToggleFirstCol: () => void;
  compact?: boolean;
}

export function TableStyleGallery({
  state,
  onSelectPreset,
  onToggleHeader,
  onToggleBandedRows,
  onToggleFirstCol,
  compact = false,
}: TableStyleGalleryProps) {
  const isDark = useStore((s) => s.resolvedTheme === 'dark');

  return (
    <div
      className={`table-style-gallery${compact ? ' is-compact' : ''}`}
      role="group"
      aria-label="表格样式"
    >
      {!compact && <div className="table-style-gallery-title">表格样式</div>}
      <div className="table-style-grid" role="group" aria-label="预设样式">
        {TABLE_STYLE_PRESETS.map((preset) => {
          const palette = isDark ? preset.dark : preset.light;
          const selected = state.preset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={`table-style-card${selected ? ' is-selected' : ''}`}
              title={preset.name}
              aria-label={preset.name}
              aria-pressed={selected}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelectPreset(preset.id)}
            >
              <span
                className={`table-style-thumb is-${preset.borderKind}`}
                aria-hidden="true"
                style={{
                  '--thumb-border': palette.border,
                  '--thumb-accent': palette.accentBorder,
                } as React.CSSProperties}
              >
                {[0, 1, 2].map((r) =>
                  [0, 1, 2].map((c) => {
                    const isHeaderRow = r === 0;
                    const isLastRow = r === 2;
                    const bg = isHeaderRow
                      ? palette.headerBg
                      : (r === 2 && preset.borderKind === 'grid' && preset.id !== 'default')
                        ? palette.stripeBg
                        : 'transparent';
                    return (
                      <span
                        key={`${r}-${c}`}
                        className={`table-style-thumb-cell${isHeaderRow ? ' is-header-row' : ''}${isLastRow ? ' is-last-row' : ''}`}
                        style={{ backgroundColor: bg }}
                      />
                    );
                  }),
                )}
              </span>
              <span className="table-style-card-name">{preset.name}</span>
            </button>
          );
        })}
      </div>

      <div className="table-more-sep" />

      <div className="table-style-toggles">
        <button
          type="button"
          className="table-more-static-row is-clickable"
          role="menuitemcheckbox"
          aria-checked={state.header}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleHeader}
        >
          <span>表头行</span>
          <span className={`table-more-switch${state.header ? ' is-on' : ''}`} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="table-more-static-row is-clickable"
          role="menuitemcheckbox"
          aria-checked={state.bandedRows}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleBandedRows}
        >
          <span>隔行变色（斑马纹）</span>
          <span className={`table-more-switch${state.bandedRows ? ' is-on' : ''}`} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="table-more-static-row is-clickable"
          role="menuitemcheckbox"
          aria-checked={state.firstCol}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleFirstCol}
        >
          <span>首列强调</span>
          <span className={`table-more-switch${state.firstCol ? ' is-on' : ''}`} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
