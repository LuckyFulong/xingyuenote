/**
 * Configurable keyboard shortcuts registry (OneNote-aligned defaults),
 * per-shortcut enable switches, conflict detection, and persistence.
 */

export type ShortcutActionId =
  | 'globalSearch'
  | 'findInPage'
  | 'newPage'
  | 'highlight'
  | 'insertLink'
  | 'insertEquation'
  | 'toggleTodos'
  | 'toggleTags'
  | 'toggleGraph'
  | 'toggleAi'
  | 'toggleReadMode'
  | 'toggleSidebar'
  | 'toggleFocusWriting'
  | 'syncNow'
  | 'openSettings'
  | 'toggleDock'
  | 'quickNote';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  category: '搜索与导航' | '编辑与插入' | '面板与窗口';
  label: string;
  description: string;
  defaultBinding: string;
  defaultEnabled: boolean;
  global?: boolean;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  { id: 'globalSearch', category: '搜索与导航', label: '全局搜索 / 快速跳转', description: '打开搜索面板', defaultBinding: 'Ctrl+E', defaultEnabled: true },
  { id: 'findInPage', category: '搜索与导航', label: '页内查找与替换', description: '在当前页面内查找文字', defaultBinding: 'Ctrl+F', defaultEnabled: true },
  { id: 'newPage', category: '编辑与插入', label: '新建页面', description: '在当前分区新建一页笔记', defaultBinding: 'Ctrl+N', defaultEnabled: true },
  { id: 'highlight', category: '编辑与插入', label: '荧光笔高亮', description: '为选中文字应用高亮底色', defaultBinding: 'Ctrl+Shift+H', defaultEnabled: true },
  { id: 'insertLink', category: '编辑与插入', label: '插入链接 / 双链', description: '打开链接选择器', defaultBinding: 'Ctrl+K', defaultEnabled: true },
  { id: 'insertEquation', category: '编辑与插入', label: '插入数学公式', description: '在光标处插入公式编辑器', defaultBinding: 'Alt+=', defaultEnabled: true },
  { id: 'quickNote', category: '面板与窗口', label: '新建快速笔记', description: '呼出速记浮窗随时记笔记（桌面端支持全局呼出）', defaultBinding: 'Ctrl+Alt+N', defaultEnabled: true, global: true },
  { id: 'toggleSidebar', category: '面板与窗口', label: '收起 / 展开侧边栏', description: '智能收起或恢复左侧导航面板', defaultBinding: 'Ctrl+\\', defaultEnabled: true },
  { id: 'toggleReadMode', category: '面板与窗口', label: '切换只读阅读模式', description: '进入或退出防误触只读阅读模式', defaultBinding: 'Ctrl+Shift+R', defaultEnabled: false },
  { id: 'toggleFocusWriting', category: '面板与窗口', label: '专注写作模式', description: '收起侧栏与顶栏专注写作', defaultBinding: 'Ctrl+Alt+F', defaultEnabled: false },
  { id: 'syncNow', category: '面板与窗口', label: '立即多端同步', description: '立即触发当前同步通道同步', defaultBinding: 'Ctrl+Shift+S', defaultEnabled: false },
  { id: 'toggleTodos', category: '面板与窗口', label: '待办汇总面板', description: '打开或收起跨页面待办汇总', defaultBinding: 'Ctrl+1', defaultEnabled: false },
  { id: 'toggleTags', category: '面板与窗口', label: '查找标记面板', description: '打开或收起语义标记汇总', defaultBinding: 'Ctrl+2', defaultEnabled: false },
  { id: 'toggleGraph', category: '面板与窗口', label: '关系图谱', description: '打开或关闭页面关系图谱', defaultBinding: 'Ctrl+Shift+O', defaultEnabled: false },
  { id: 'toggleAi', category: '面板与窗口', label: 'AI 助手面板', description: '打开或收起 AI 笔记助手', defaultBinding: 'Ctrl+Shift+A', defaultEnabled: false },
  { id: 'openSettings', category: '面板与窗口', label: '打开设置', description: '打开或关闭应用设置页', defaultBinding: 'Ctrl+,', defaultEnabled: false },
  { id: 'toggleDock', category: '面板与窗口', label: '靠边停靠模式', description: '切换 OneNote 式桌面停靠窗口', defaultBinding: 'Ctrl+Alt+D', defaultEnabled: false },
];

export type ShortcutMap = Record<ShortcutActionId, string>;
export type ShortcutEnabledMap = Record<ShortcutActionId, boolean>;

const STORAGE_KEY = 'xingyuenote_shortcuts_v1';
const ENABLED_STORAGE_KEY = 'xingyuenote_shortcuts_enabled_v1';

export function buildDefaultShortcutMap(): ShortcutMap {
  const out = {} as ShortcutMap;
  for (const def of SHORTCUT_DEFINITIONS) {
    out[def.id] = def.defaultBinding;
  }
  return out;
}

export function buildDefaultShortcutEnabledMap(): ShortcutEnabledMap {
  const out = {} as ShortcutEnabledMap;
  for (const def of SHORTCUT_DEFINITIONS) {
    out[def.id] = def.defaultEnabled;
  }
  return out;
}

export function loadShortcuts(): ShortcutMap {
  const base = buildDefaultShortcutMap();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<Record<ShortcutActionId, unknown>>;
    for (const def of SHORTCUT_DEFINITIONS) {
      const value = parsed[def.id];
      if (typeof value === 'string') {
        const trimmed = value.trim();
        base[def.id] = trimmed ? normalizeBinding(trimmed) : '';
      }
    }
  } catch {
    /* ignore corrupt storage */
  }
  return base;
}

export function loadShortcutEnabledMap(): ShortcutEnabledMap {
  const base = buildDefaultShortcutEnabledMap();
  try {
    const raw = localStorage.getItem(ENABLED_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<Record<ShortcutActionId, unknown>>;
    for (const def of SHORTCUT_DEFINITIONS) {
      const value = parsed[def.id];
      if (typeof value === 'boolean') {
        base[def.id] = value;
      }
    }
  } catch {
    /* ignore corrupt storage */
  }
  return base;
}

export function saveShortcuts(map: ShortcutMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent('xingyuenote:shortcuts-changed'));
  } catch {
    /* ignore storage errors */
  }
}

export function saveShortcutEnabledMap(enabled: ShortcutEnabledMap): void {
  try {
    localStorage.setItem(ENABLED_STORAGE_KEY, JSON.stringify(enabled));
    window.dispatchEvent(new CustomEvent('xingyuenote:shortcuts-changed'));
  } catch {
    /* ignore storage errors */
  }
}

export function resetShortcuts(): ShortcutMap {
  const map = buildDefaultShortcutMap();
  const enabled = buildDefaultShortcutEnabledMap();
  try {
    localStorage.setItem(ENABLED_STORAGE_KEY, JSON.stringify(enabled));
  } catch {
    /* ignore */
  }
  saveShortcuts(map);
  return map;
}

export function normalizeBinding(raw: string): string {
  const parts = raw
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  let ctrl = false;
  let alt = false;
  let shift = false;
  let key = '';
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'meta' || lower === 'mod') ctrl = true;
    else if (lower === 'alt' || lower === 'option') alt = true;
    else if (lower === 'shift') shift = true;
    else key = part.length === 1 ? part.toUpperCase() : part;
  }
  if (!key) return '';
  const out: string[] = [];
  if (ctrl) out.push('Ctrl');
  if (alt) out.push('Alt');
  if (shift) out.push('Shift');
  out.push(key);
  return out.join('+');
}

export function eventToBinding(event: KeyboardEvent): string | null {
  const k = event.key;
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(k)) return null;
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (parts.length === 0) return null; // Require at least one modifier for global shortcuts.
  let keyLabel = k;
  if (k === ' ') keyLabel = 'Space';
  else if (k === '+') keyLabel = '=';
  else if (k.length === 1) keyLabel = k.toUpperCase();
  parts.push(keyLabel);
  return normalizeBinding(parts.join('+'));
}

export function matchesShortcut(event: KeyboardEvent, binding: string): boolean {
  if (!binding) return false;
  const normalized = normalizeBinding(binding);
  const actual = eventToBinding(event);
  if (!actual) return false;
  return actual.toLowerCase() === normalized.toLowerCase();
}

export function isShortcutActive(
  event: KeyboardEvent,
  map: ShortcutMap,
  enabledMap: ShortcutEnabledMap,
  id: ShortcutActionId,
): boolean {
  if (!enabledMap[id]) return false;
  return matchesShortcut(event, map[id]);
}

export function findShortcutConflicts(
  map: ShortcutMap,
  enabledMap?: ShortcutEnabledMap,
): Partial<Record<ShortcutActionId, string>> {
  const byBinding = new Map<string, ShortcutActionId[]>();
  for (const def of SHORTCUT_DEFINITIONS) {
    if (enabledMap && !enabledMap[def.id]) continue;
    const b = normalizeBinding(map[def.id]).toLowerCase();
    if (!b) continue;
    const arr = byBinding.get(b) ?? [];
    arr.push(def.id);
    byBinding.set(b, arr);
  }
  const conflicts: Partial<Record<ShortcutActionId, string>> = {};
  for (const ids of byBinding.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) {
      const other = ids.find((x) => x !== id);
      const otherLabel = SHORTCUT_DEFINITIONS.find((d) => d.id === other)?.label ?? '其他操作';
      conflicts[id] = `已被「${otherLabel}」占用`;
    }
  }
  return conflicts;
}
