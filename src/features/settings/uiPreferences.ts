import { useSyncExternalStore } from 'react';
import { ensureWebFontsForValue } from '../../harmonyFont';

export type NavigationLayout = 'topbar' | 'sidebar';

export interface UiPreferences {
  focusWritingMode: boolean;
  /** Desktop navigation layout: 'topbar' (2-column: top notebook/section tabs + pages + canvas) or 'sidebar' (3-column: left notebook/section tree + pages + canvas). */
  navigationLayout: NavigationLayout;
  autoConvertPastedMarkdown: boolean;
  /** Whether desktop app launches in read-only mode to prevent accidental edits/drags. */
  defaultReadModeOnLaunch: boolean;
  /** Default font-family CSS value for note content ('' = system default). */
  defaultFontFamily: string;
  /** Default font size in px for note content (clamped 10..32, default 15). */
  defaultFontSize: number;
  /** Whether unlocked encrypted notes auto-lock after idle timeout (desktop, default true). */
  autoLockIdleEnabled: boolean;
  /** Idle timeout in minutes before locking unlocked encrypted notes (default 5). */
  autoLockIdleMinutes: number;
  /** Whether leaving an unlocked encrypted page/section locks it immediately on desktop (default false). */
  autoLockOnLeaveProtected: boolean;
}

const STORAGE_KEY = 'xingyuenote.ui.preferences.v1';

export const DEFAULT_EDITOR_FONT_SIZE = 15;
export const DEFAULT_EDITOR_FONT_SIZE_OPTIONS = [12, 13, 14, 15, 16, 17, 18, 20, 22, 24] as const;
export const DEFAULT_AUTO_LOCK_IDLE_MINUTES = 5;
export const AUTO_LOCK_IDLE_MINUTES_OPTIONS = [1, 3, 5, 10, 15, 30, 60] as const;

const DEFAULT_PREFS: UiPreferences = {
  focusWritingMode: false,
  navigationLayout: 'topbar',
  autoConvertPastedMarkdown: true,
  defaultReadModeOnLaunch: false,
  defaultFontFamily: '',
  defaultFontSize: DEFAULT_EDITOR_FONT_SIZE,
  autoLockIdleEnabled: true,
  autoLockIdleMinutes: DEFAULT_AUTO_LOCK_IDLE_MINUTES,
  autoLockOnLeaveProtected: false,
};

function sanitizeNavigationLayout(value: unknown): NavigationLayout {
  return value === 'sidebar' ? 'sidebar' : 'topbar';
}

function sanitizeAutoLockMinutes(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_AUTO_LOCK_IDLE_MINUTES;
  const rounded = Math.round(num);
  return Math.max(1, Math.min(240, rounded));
}

function sanitizeFontSize(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_EDITOR_FONT_SIZE;
  return Math.max(10, Math.min(32, Math.round(num)));
}

function sanitizeFontFamily(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, 120);
}

export function applyEditorTypographyPrefs(prefs: Pick<UiPreferences, 'defaultFontFamily' | 'defaultFontSize'>): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (prefs.defaultFontFamily) {
    root.style.setProperty('--editor-font-family', `${prefs.defaultFontFamily}, var(--font)`);
    ensureWebFontsForValue(prefs.defaultFontFamily);
  } else {
    root.style.removeProperty('--editor-font-family');
  }
  root.style.setProperty('--editor-font-size', `${sanitizeFontSize(prefs.defaultFontSize)}px`);
}

function loadPrefs(): UiPreferences {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_PREFS };
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    return {
      focusWritingMode: false, // Never trap user in focus writing mode across restarts.
      navigationLayout: sanitizeNavigationLayout(parsed.navigationLayout),
      autoConvertPastedMarkdown: typeof parsed.autoConvertPastedMarkdown === 'boolean' ? parsed.autoConvertPastedMarkdown : true,
      defaultReadModeOnLaunch: typeof parsed.defaultReadModeOnLaunch === 'boolean' ? parsed.defaultReadModeOnLaunch : false,
      defaultFontFamily: sanitizeFontFamily(parsed.defaultFontFamily),
      defaultFontSize: sanitizeFontSize(parsed.defaultFontSize),
      autoLockIdleEnabled: typeof parsed.autoLockIdleEnabled === 'boolean' ? parsed.autoLockIdleEnabled : true,
      autoLockIdleMinutes: sanitizeAutoLockMinutes(parsed.autoLockIdleMinutes),
      autoLockOnLeaveProtected: typeof parsed.autoLockOnLeaveProtected === 'boolean' ? parsed.autoLockOnLeaveProtected : false,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

let currentPrefs: UiPreferences = loadPrefs();
applyEditorTypographyPrefs(currentPrefs);
const listeners = new Set<() => void>();

function persistPrefs(prefs: UiPreferences): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const toSave: Partial<UiPreferences> = {
      navigationLayout: prefs.navigationLayout,
      autoConvertPastedMarkdown: prefs.autoConvertPastedMarkdown,
      defaultReadModeOnLaunch: prefs.defaultReadModeOnLaunch,
      defaultFontFamily: prefs.defaultFontFamily,
      defaultFontSize: prefs.defaultFontSize,
      autoLockIdleEnabled: prefs.autoLockIdleEnabled,
      autoLockIdleMinutes: prefs.autoLockIdleMinutes,
      autoLockOnLeaveProtected: prefs.autoLockOnLeaveProtected,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
  } catch {
    /* ignore */
  }
}

export function getUiPreferences(): UiPreferences {
  return currentPrefs;
}

export function updateUiPreferences(patch: Partial<UiPreferences>): UiPreferences {
  const next: UiPreferences = {
    ...currentPrefs,
    ...patch,
    navigationLayout: patch.navigationLayout !== undefined
      ? sanitizeNavigationLayout(patch.navigationLayout)
      : currentPrefs.navigationLayout,
    defaultFontFamily: patch.defaultFontFamily !== undefined
      ? sanitizeFontFamily(patch.defaultFontFamily)
      : currentPrefs.defaultFontFamily,
    defaultFontSize: patch.defaultFontSize !== undefined
      ? sanitizeFontSize(patch.defaultFontSize)
      : currentPrefs.defaultFontSize,
    autoLockIdleMinutes: patch.autoLockIdleMinutes !== undefined
      ? sanitizeAutoLockMinutes(patch.autoLockIdleMinutes)
      : currentPrefs.autoLockIdleMinutes,
  };
  currentPrefs = next;
  applyEditorTypographyPrefs(currentPrefs);
  persistPrefs(currentPrefs);
  listeners.forEach((fn) => fn());
  return currentPrefs;
}

export function toggleFocusWritingMode(force?: boolean): boolean {
  const next = typeof force === 'boolean' ? force : !currentPrefs.focusWritingMode;
  updateUiPreferences({ focusWritingMode: next });
  return next;
}

export function toggleNavigationLayout(force?: NavigationLayout): NavigationLayout {
  const next: NavigationLayout = force ?? (currentPrefs.navigationLayout === 'sidebar' ? 'topbar' : 'sidebar');
  updateUiPreferences({ navigationLayout: next });
  return next;
}

export function subscribeUiPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUiPreferences(): UiPreferences {
  return useSyncExternalStore(subscribeUiPreferences, getUiPreferences, () => DEFAULT_PREFS);
}
