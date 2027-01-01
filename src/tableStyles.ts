export type TableStylePresetId =
  | 'default'
  | 'blue'
  | 'green'
  | 'purple'
  | 'amber'
  | 'slate'
  | 'minimal'
  | 'three-line';

export type TableStyleBorderKind = 'grid' | 'horizontal' | 'three-line';

export interface TableStylePalette {
  headerBg: string;
  headerText: string;
  stripeBg: string;
  firstColBg: string;
  border: string;
  accentBorder: string;
}

export interface TableStylePreset {
  id: TableStylePresetId;
  name: string;
  borderKind: TableStyleBorderKind;
  light: TableStylePalette;
  dark: TableStylePalette;
}

export interface TableStyleState {
  preset: TableStylePresetId;
  header: boolean;
  bandedRows: boolean;
  firstCol: boolean;
}

export interface TableDataStyleLike {
  header: boolean;
  stylePreset?: TableStylePresetId;
  bandedRows?: boolean;
  firstCol?: boolean;
}

export const DEFAULT_TABLE_STYLE_STATE: TableStyleState = {
  preset: 'default',
  header: false,
  bandedRows: false,
  firstCol: false,
};

export const TABLE_STYLE_PRESETS: readonly TableStylePreset[] = [
  {
    id: 'default',
    name: '经典网格',
    borderKind: 'grid',
    light: {
      headerBg: '#f3f4f6',
      headerText: '#1f2937',
      stripeBg: '#f8fafc',
      firstColBg: '#f3f4f6',
      border: '#d0d0d0',
      accentBorder: '#9ca3af',
    },
    dark: {
      headerBg: '#2b3038',
      headerText: '#f3f4f6',
      stripeBg: 'rgba(255,255,255,0.04)',
      firstColBg: 'rgba(255,255,255,0.05)',
      border: '#404754',
      accentBorder: '#64748b',
    },
  },
  {
    id: 'blue',
    name: '海洋蓝',
    borderKind: 'grid',
    light: {
      headerBg: '#dbeafe',
      headerText: '#1e3a8a',
      stripeBg: '#f0f7ff',
      firstColBg: '#eff6ff',
      border: '#bfdbfe',
      accentBorder: '#60a5fa',
    },
    dark: {
      headerBg: '#1e3a5f',
      headerText: '#dbeafe',
      stripeBg: 'rgba(59,130,246,0.11)',
      firstColBg: 'rgba(59,130,246,0.15)',
      border: '#2d4a6e',
      accentBorder: '#3b82f6',
    },
  },
  {
    id: 'green',
    name: '森氧绿',
    borderKind: 'grid',
    light: {
      headerBg: '#dcfce7',
      headerText: '#14532d',
      stripeBg: '#f2fdf6',
      firstColBg: '#ecfdf5',
      border: '#bbf7d0',
      accentBorder: '#4ade80',
    },
    dark: {
      headerBg: '#163d2d',
      headerText: '#dcfce7',
      stripeBg: 'rgba(34,197,94,0.10)',
      firstColBg: 'rgba(34,197,94,0.14)',
      border: '#24523d',
      accentBorder: '#22c55e',
    },
  },
  {
    id: 'purple',
    name: '星云紫',
    borderKind: 'grid',
    light: {
      headerBg: '#ede9fe',
      headerText: '#4c1d95',
      stripeBg: '#f7f5ff',
      firstColBg: '#f5f3ff',
      border: '#ddd6fe',
      accentBorder: '#a78bfa',
    },
    dark: {
      headerBg: '#312352',
      headerText: '#ede9fe',
      stripeBg: 'rgba(139,92,246,0.12)',
      firstColBg: 'rgba(139,92,246,0.16)',
      border: '#493773',
      accentBorder: '#8b5cf6',
    },
  },
  {
    id: 'amber',
    name: '暖阳橙',
    borderKind: 'grid',
    light: {
      headerBg: '#fef3c7',
      headerText: '#78350f',
      stripeBg: '#fffbeb',
      firstColBg: '#fff7ed',
      border: '#fde68a',
      accentBorder: '#f59e0b',
    },
    dark: {
      headerBg: '#4a3518',
      headerText: '#fef3c7',
      stripeBg: 'rgba(245,158,11,0.11)',
      firstColBg: 'rgba(245,158,11,0.15)',
      border: '#694c24',
      accentBorder: '#f59e0b',
    },
  },
  {
    id: 'slate',
    name: '商务深灰',
    borderKind: 'grid',
    light: {
      headerBg: '#334155',
      headerText: '#ffffff',
      stripeBg: '#f8fafc',
      firstColBg: '#f1f5f9',
      border: '#cbd5e1',
      accentBorder: '#334155',
    },
    dark: {
      headerBg: '#3b4656',
      headerText: '#f8fafc',
      stripeBg: 'rgba(148,163,184,0.10)',
      firstColBg: 'rgba(148,163,184,0.15)',
      border: '#4b5563',
      accentBorder: '#94a3b8',
    },
  },
  {
    id: 'minimal',
    name: '简约横线',
    borderKind: 'horizontal',
    light: {
      headerBg: '#f8fafc',
      headerText: '#0f172a',
      stripeBg: '#f9fafb',
      firstColBg: '#f8fafc',
      border: '#e2e8f0',
      accentBorder: '#94a3b8',
    },
    dark: {
      headerBg: '#232933',
      headerText: '#f1f5f9',
      stripeBg: 'rgba(255,255,255,0.035)',
      firstColBg: 'rgba(255,255,255,0.04)',
      border: '#374151',
      accentBorder: '#64748b',
    },
  },
  {
    id: 'three-line',
    name: '学术三线表',
    borderKind: 'three-line',
    light: {
      headerBg: 'transparent',
      headerText: '#111827',
      stripeBg: '#f9fafb',
      firstColBg: 'transparent',
      border: '#1f2937',
      accentBorder: '#1f2937',
    },
    dark: {
      headerBg: 'transparent',
      headerText: '#f3f4f6',
      stripeBg: 'rgba(255,255,255,0.04)',
      firstColBg: 'transparent',
      border: '#cbd5e1',
      accentBorder: '#cbd5e1',
    },
  },
] as const;

const PRESET_IDS = new Set<string>(TABLE_STYLE_PRESETS.map((p) => p.id));

export function isValidTableStylePreset(raw: unknown): raw is TableStylePresetId {
  return typeof raw === 'string' && PRESET_IDS.has(raw);
}

export function getTableStylePreset(id?: string | null): TableStylePreset {
  if (id && PRESET_IDS.has(id)) {
    return TABLE_STYLE_PRESETS.find((p) => p.id === id) ?? TABLE_STYLE_PRESETS[0];
  }
  return TABLE_STYLE_PRESETS[0];
}

export function applyTableStylePreset(
  current: TableStyleState,
  preset: TableStylePresetId,
): TableStyleState {
  if (preset === 'default') {
    return { preset: 'default', header: current.header, bandedRows: false, firstCol: false };
  }
  if (preset === 'minimal') {
    return { preset: 'minimal', header: true, bandedRows: false, firstCol: current.firstCol };
  }
  if (preset === 'three-line') {
    return { preset: 'three-line', header: true, bandedRows: false, firstCol: false };
  }
  return { preset, header: true, bandedRows: true, firstCol: current.firstCol };
}

export function readInlineTableStyle(table: HTMLTableElement): TableStyleState {
  const rawPreset = table.getAttribute('data-table-style');
  return {
    preset: isValidTableStylePreset(rawPreset) ? rawPreset : 'default',
    header: table.classList.contains('has-header'),
    bandedRows: table.getAttribute('data-banded-rows') === 'true',
    firstCol: table.getAttribute('data-first-col') === 'true',
  };
}

export function writeInlineTableStyle(table: HTMLTableElement, state: TableStyleState): void {
  if (state.preset && state.preset !== 'default') {
    table.setAttribute('data-table-style', state.preset);
  } else {
    table.removeAttribute('data-table-style');
  }
  table.classList.toggle('has-header', Boolean(state.header));
  if (state.bandedRows) {
    table.setAttribute('data-banded-rows', 'true');
  } else {
    table.removeAttribute('data-banded-rows');
  }
  if (state.firstCol) {
    table.setAttribute('data-first-col', 'true');
  } else {
    table.removeAttribute('data-first-col');
  }
}

export function readTableDataStyle(table: TableDataStyleLike): TableStyleState {
  return {
    preset: isValidTableStylePreset(table.stylePreset) ? table.stylePreset : 'default',
    header: Boolean(table.header),
    bandedRows: Boolean(table.bandedRows),
    firstCol: Boolean(table.firstCol),
  };
}

export function buildExportTableStyleCss(): string {
  const defaultPreset = TABLE_STYLE_PRESETS[0].light;
  const vars = (p: TableStylePalette) =>
    `--ts-header-bg:${p.headerBg};--ts-header-text:${p.headerText};--ts-stripe-bg:${p.stripeBg};--ts-first-col-bg:${p.firstColBg};--ts-border:${p.border};--ts-accent-border:${p.accentBorder};`;

  const presetRules = TABLE_STYLE_PRESETS
    .filter((p) => p.id !== 'default')
    .map((p) => `:is(table.inline-table, table.export-table)[data-table-style="${p.id}"] { ${vars(p.light)} }`)
    .join('\n  ');

  return `
  :is(table.inline-table, table.export-table) { ${vars(defaultPreset)} }
  ${presetRules}
  :is(table.inline-table, table.export-table)[data-first-col="true"] > tbody > tr > :is(td, th):first-child { background-color: var(--ts-first-col-bg); font-weight: 600; }
  :is(table.inline-table, table.export-table)[data-banded-rows="true"]:not(.has-header) > tbody > tr:nth-child(even) > :is(td, th) { background-color: var(--ts-stripe-bg); }
  :is(table.inline-table, table.export-table)[data-banded-rows="true"].has-header > tbody > tr:nth-child(odd):not(:first-child) > :is(td, th) { background-color: var(--ts-stripe-bg); }
  :is(table.inline-table, table.export-table).has-header > tbody > tr:first-child > :is(td, th) { background-color: var(--ts-header-bg); color: var(--ts-header-text); font-weight: 600; }
  :is(table.inline-table, table.export-table):is([data-table-style="blue"], [data-table-style="green"], [data-table-style="purple"], [data-table-style="amber"], [data-table-style="slate"]) > tbody > tr > :is(td, th) { border-color: var(--ts-border); }
  :is(table.inline-table, table.export-table):is([data-table-style="blue"], [data-table-style="green"], [data-table-style="purple"], [data-table-style="amber"], [data-table-style="slate"]).has-header > tbody > tr:first-child > :is(td, th) { border-bottom-color: var(--ts-accent-border); }
  :is(table.inline-table, table.export-table)[data-table-style="minimal"] > tbody > tr > :is(td, th) { border-left: 0; border-right: 0; border-color: var(--ts-border); }
  :is(table.inline-table, table.export-table)[data-table-style="minimal"].has-header > tbody > tr:first-child > :is(td, th) { border-bottom: 2px solid var(--ts-accent-border); }
  :is(table.inline-table, table.export-table)[data-table-style="three-line"] > tbody > tr > :is(td, th) { border: 0; }
  :is(table.inline-table, table.export-table)[data-table-style="three-line"] > tbody > tr:first-child > :is(td, th) { border-top: 2px solid var(--ts-border); }
  :is(table.inline-table, table.export-table)[data-table-style="three-line"].has-header > tbody > tr:first-child > :is(td, th) { border-bottom: 1px solid var(--ts-border); }
  :is(table.inline-table, table.export-table)[data-table-style="three-line"] > tbody > tr:last-child > :is(td, th) { border-bottom: 2px solid var(--ts-border); }
  @media print {
    :is(table.inline-table, table.export-table):is([data-table-style], [data-banded-rows="true"], [data-first-col="true"], .has-header) {
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
  }`;
}
