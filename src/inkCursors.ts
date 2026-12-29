export interface InkColorPreset {
  name: string;
  hex: string;
}

export const INK_COLOR_PALETTE: readonly InkColorPreset[] = [
  { name: '曜石黑', hex: '#1E293B' },
  { name: '晴空蓝', hex: '#2563EB' },
  { name: '珊瑚红', hex: '#F43F5E' },
  { name: '翡翠绿', hex: '#10B981' },
  { name: '琥珀金', hex: '#F59E0B' },
  { name: '鸢尾紫', hex: '#8B5CF6' },
  { name: '霓虹青', hex: '#06B6D4' },
  { name: '蜜桃粉', hex: '#EC4899' },
];

export const INK_COLORS: readonly string[] = INK_COLOR_PALETTE.map((c) => c.hex);

export const INK_RECENT_COLORS_KEY = 'mynote.ink.recentColors';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const MAX_RECENT_COLORS = 6;
const CURSOR_CACHE_LIMIT = 64;
const cursorCache = new Map<string, string>();

export function normalizeHexColor(value: string): string | null {
  const trimmed = value.trim();
  const candidate = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  return HEX_COLOR_RE.test(candidate) ? candidate.toUpperCase() : null;
}

export function isPresetInkColor(hex: string): boolean {
  const norm = normalizeHexColor(hex);
  if (!norm) return false;
  return INK_COLOR_PALETTE.some((c) => c.hex.toUpperCase() === norm);
}

export function loadRecentInkColors(): string[] {
  try {
    const raw = localStorage.getItem(INK_RECENT_COLORS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const norm = normalizeHexColor(item);
      if (norm && !isPresetInkColor(norm) && !out.includes(norm)) {
        out.push(norm);
        if (out.length >= MAX_RECENT_COLORS) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function saveRecentInkColor(hex: string): string[] {
  const norm = normalizeHexColor(hex);
  const existing = loadRecentInkColors();
  if (!norm || isPresetInkColor(norm)) return existing;
  const next = [norm, ...existing.filter((c) => c !== norm)].slice(0, MAX_RECENT_COLORS);
  try {
    localStorage.setItem(INK_RECENT_COLORS_KEY, JSON.stringify(next));
  } catch { /* localStorage may be unavailable */ }
  return next;
}

function cacheCursor(key: string, value: string): string {
  if (cursorCache.size >= CURSOR_CACHE_LIMIT) {
    const firstKey = cursorCache.keys().next().value;
    if (firstKey !== undefined) cursorCache.delete(firstKey);
  }
  cursorCache.set(key, value);
  return value;
}

/**
 * Generates a dynamic SVG cursor string for drawing tools so the cursor shape,
 * tip color, and eraser contact ring match the active tool state.
 */
export function getDrawToolCursor(tool: string, color: string, widthPx: number): string {
  const safeColor = normalizeHexColor(color) ?? '#2563EB';
  const safeWidth = Math.max(1, Math.min(20, Math.round(Number.isFinite(widthPx) ? widthPx : 3)));
  const cacheKey = `${tool}:${safeColor}:${safeWidth}`;
  const cached = cursorCache.get(cacheKey);
  if (cached) return cached;

  if (tool === 'pen') {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="M3 25l2.2-7.8L18.4 4a2.4 2.4 0 0 1 3.4 0l2.2 2.2a2.4 2.4 0 0 1 0 3.4L10.8 22.8z" fill="#ffffff" stroke="#1e293b" stroke-width="1.6" stroke-linejoin="round"/><path d="M16.2 6.2l5.6 5.6" stroke="#1e293b" stroke-width="1.4"/><path d="M3 25l2.2-7.8 5.6 5.6z" fill="${safeColor}" stroke="#1e293b" stroke-width="1.2" stroke-linejoin="round"/><circle cx="3" cy="25" r="1.4" fill="${safeColor}"/></svg>`;
    return cacheCursor(cacheKey, `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 3 25, crosshair`);
  }

  if (tool === 'highlighter') {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="M3 22l5-5 10.5-10.5a2 2 0 0 1 2.8 0l2.7 2.7a2 2 0 0 1 0 2.8L13.5 22.5l-5 2.5z" fill="#ffffff" stroke="#1e293b" stroke-width="1.6" stroke-linejoin="round"/><path d="M2 23.5l4-4 4.5 4.5-6.5 1.5z" fill="${safeColor}" fill-opacity="0.72" stroke="#1e293b" stroke-width="1.3" stroke-linejoin="round"/><path d="M13 8.5l6.5 6.5" stroke="${safeColor}" stroke-width="2.4" stroke-linecap="round"/></svg>`;
    return cacheCursor(cacheKey, `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 3 24, crosshair`);
  }

  if (tool === 'eraser') {
    const r = Math.min(12, Math.max(6, Math.round(safeWidth * 0.65 + 4)));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="${r}" fill="rgba(255,255,255,0.65)" stroke="#1e293b" stroke-width="1.5" stroke-dasharray="2.5 2"/><g transform="translate(8,2) scale(0.72)"><path d="M19 19H6L2 15a1.5 1.5 0 0 1 0-2.1l9-9a1.5 1.5 0 0 1 2.1 0l5.9 5.9a1.5 1.5 0 0 1 0 2.1L12 19" fill="#fda4af" stroke="#1e293b" stroke-width="2"/><path d="M6 19l-4-4 5-5 6 6z" fill="#e2e8f0" stroke="#1e293b" stroke-width="1.6"/></g></svg>`;
    return cacheCursor(cacheKey, `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 15 15, cell`);
  }

  if (tool === 'line' || tool === 'arrow' || tool === 'rect' || tool === 'ellipse') {
    const crosshair = `<path d="M9 2v14M2 9h14" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round"/><path d="M9 2v14M2 9h14" stroke="#1e293b" stroke-width="1.4" stroke-linecap="round"/><circle cx="9" cy="9" r="1.3" fill="${safeColor}"/>`;
    let glyph = '';
    if (tool === 'line') {
      glyph = `<path d="M15 25l10-10" stroke="#ffffff" stroke-width="3.8" stroke-linecap="round"/><path d="M15 25l10-10" stroke="${safeColor}" stroke-width="2" stroke-linecap="round"/>`;
    } else if (tool === 'arrow') {
      glyph = `<path d="M15 25l10-10M19.5 15H25v5.5" stroke="#ffffff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M15 25l10-10M19.5 15H25v5.5" stroke="${safeColor}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
    } else if (tool === 'rect') {
      glyph = `<rect x="14.5" y="15.5" width="11" height="9" rx="1.5" fill="rgba(255,255,255,0.75)" stroke="#1e293b" stroke-width="1.2"/><rect x="14.5" y="15.5" width="11" height="9" rx="1.5" fill="none" stroke="${safeColor}" stroke-width="1.8"/>`;
    } else {
      glyph = `<ellipse cx="20" cy="20" rx="5.8" ry="4.4" fill="rgba(255,255,255,0.75)" stroke="#1e293b" stroke-width="1.2"/><ellipse cx="20" cy="20" rx="5.8" ry="4.4" fill="none" stroke="${safeColor}" stroke-width="1.8"/>`;
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">${crosshair}${glyph}</svg>`;
    return cacheCursor(cacheKey, `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 9 9, crosshair`);
  }

  if (tool === 'lasso') {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><ellipse cx="14.5" cy="11.5" rx="9.5" ry="7" fill="rgba(37,99,235,0.12)" stroke="#ffffff" stroke-width="3.2"/><ellipse cx="14.5" cy="11.5" rx="9.5" ry="7" fill="none" stroke="#1e293b" stroke-width="1.5" stroke-dasharray="3 2.2"/><path d="M9.5 17.8L6 22l3.8 2.2" fill="none" stroke="#ffffff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M9.5 17.8L6 22l3.8 2.2" fill="none" stroke="${safeColor}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="22" r="1.6" fill="${safeColor}"/></svg>`;
    return cacheCursor(cacheKey, `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 6 22, crosshair`);
  }

  return 'default';
}
