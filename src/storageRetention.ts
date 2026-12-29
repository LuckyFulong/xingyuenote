export type RetentionDays = 7 | 30 | 90 | 0;

export const HISTORY_RETENTION_DAYS_KEY = 'mynote.historyRetentionDays';
export const TRASH_RETENTION_DAYS_KEY = 'mynote.trashRetentionDays';

/** Minimum interval between automatic page history snapshots (3 minutes). */
export const HISTORY_MIN_INTERVAL_MS = 3 * 60_000;

export const DEFAULT_HISTORY_RETENTION_DAYS: RetentionDays = 30;
export const DEFAULT_TRASH_RETENTION_DAYS: RetentionDays = 30;

export const RETENTION_OPTIONS: readonly { value: RetentionDays; label: string }[] = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天（推荐）' },
  { value: 90, label: '90 天' },
  { value: 0, label: '永不自动清理' },
];

function parseRetentionDays(raw: string | null, fallback: RetentionDays): RetentionDays {
  if (raw === null) return fallback;
  const num = Number(raw);
  if (num === 7 || num === 30 || num === 90 || num === 0) return num;
  return fallback;
}

export function readHistoryRetentionDays(): RetentionDays {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_HISTORY_RETENTION_DAYS;
    return parseRetentionDays(localStorage.getItem(HISTORY_RETENTION_DAYS_KEY), DEFAULT_HISTORY_RETENTION_DAYS);
  } catch {
    return DEFAULT_HISTORY_RETENTION_DAYS;
  }
}

export function saveHistoryRetentionDays(days: RetentionDays): RetentionDays {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(HISTORY_RETENTION_DAYS_KEY, String(days));
    }
  } catch { /* ignore storage quota errors */ }
  return days;
}

export function readTrashRetentionDays(): RetentionDays {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_TRASH_RETENTION_DAYS;
    return parseRetentionDays(localStorage.getItem(TRASH_RETENTION_DAYS_KEY), DEFAULT_TRASH_RETENTION_DAYS);
  } catch {
    return DEFAULT_TRASH_RETENTION_DAYS;
  }
}

export function saveTrashRetentionDays(days: RetentionDays): RetentionDays {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TRASH_RETENTION_DAYS_KEY, String(days));
    }
  } catch { /* ignore storage quota errors */ }
  return days;
}
