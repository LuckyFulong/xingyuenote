import { useSyncExternalStore } from 'react';

export interface UiPreferences {
  focusWritingMode: boolean;
  autoConvertPastedMarkdown: boolean;
  /** Whether desktop app launches in read-only mode to prevent accidental edits/drags. */
  defaultReadModeOnLaunch: boolean;
  /** Default font-family CSS value for note content ('' = system default). */
  defaultFontFamily: string;
  /** Default font size in px for note content (clamped 10..32, default 15). */
  defaultFontSize: number;
}

const STORAGE_KEY = 'xingyuenote.ui.preferences.v1';

export const DEFAULT_EDITOR_FONT_SIZE = 15;
export const DEFAULT_EDITOR_FONT_SIZE_OPTIONS = [12, 13, 14, 15, 16, 17, 18, 20, 22, 24] as const;

const DEFAULT_PREFS: UiPreferences = {
  focusWritingMode: false,
  autoConvertPastedMarkdown: true,
  defaultReadModeOnLaunch: false,
  defaultFontFamily: '',
  defaultFontSize: DEFAULT_EDITOR_FONT_SIZE,
};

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
      autoConvertPastedMarkdown: typeof parsed.autoConvertPastedMarkdown === 'boolean' ? parsed.autoConvertPastedMarkdown : true,
      defaultReadModeOnLaunch: typeof parsed.defaultReadModeOnLaunch === 'boolean' ? parsed.defaultReadModeOnLaunch : false,
      defaultFontFamily: sanitizeFontFamily(parsed.defaultFontFamily),
      defaultFontSize: sanitizeFontSize(parsed.defaultFontSize),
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
      autoConvertPastedMarkdown: prefs.autoConvertPastedMarkdown,
      defaultReadModeOnLaunch: prefs.defaultReadModeOnLaunch,
      defaultFontFamily: prefs.defaultFontFamily,
      defaultFontSize: prefs.defaultFontSize,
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
    defaultFontFamily: patch.defaultFontFamily !== undefined
      ? sanitizeFontFamily(patch.defaultFontFamily)
      : currentPrefs.defaultFontFamily,
    defaultFontSize: patch.defaultFontSize !== undefined
      ? sanitizeFontSize(patch.defaultFontSize)
      : currentPrefs.defaultFontSize,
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

export function subscribeUiPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUiPreferences(): UiPreferences {
  return useSyncExternalStore(subscribeUiPreferences, getUiPreferences, () => DEFAULT_PREFS);
}
