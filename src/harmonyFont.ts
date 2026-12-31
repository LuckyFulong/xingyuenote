/**
 * On-demand unicode-range split webfont loader for curated open-source Chinese reading fonts:
 * - 鸿蒙黑体 (HarmonyOS Sans SC)
 * - 霞鹜文楷 (LXGW WenKai Screen)
 * - 思源黑体 (Noto Sans SC)
 * - 思源宋体 (Noto Serif SC)
 *
 * Design guarantees:
 * 1. Zero installer size overhead: fonts are never bundled into the binary.
 * 2. Strict on-demand loading: zero network requests unless a font is selected, previewed, or used in a note.
 * 3. Local-first: every @font-face checks locally installed system fonts first before fetching WOFF2 chunks.
 * 4. Offline-safe: cached in browser Cache Storage + HTTP cache, silently falling back to system fonts offline.
 */

export type WebFontId = 'harmonyos' | 'lxgw-wenkai' | 'noto-sans-sc' | 'noto-serif-sc';

export const HARMONY_FONT_VALUE = '"HarmonyOS Sans SC", "HarmonyOS Sans"';
export const LXGW_WENKAI_FONT_VALUE = '"LXGW WenKai Screen", "LXGW WenKai"';
export const NOTO_SANS_SC_FONT_VALUE = '"Noto Sans SC", "Source Han Sans SC"';
export const NOTO_SERIF_SC_FONT_VALUE = '"Noto Serif SC", "Source Han Serif SC"';

const FONT_CSS_CACHE_NAME = 'xingyuenote-webfont-css-v1';
const STYLE_PREFIX = 'xingyuenote-webfont-';

const HARMONY_PRIMARY_REGULAR = 'https://s1.hdslb.com/bfs/static/jinkela/long/font/regular.css';
const HARMONY_PRIMARY_MEDIUM = 'https://s1.hdslb.com/bfs/static/jinkela/long/font/medium.css';
const HARMONY_FALLBACK_CSS = 'https://cdn.jsdelivr.net/npm/@lobehub/webfont-harmony-sans-sc@1.0.0/css/index.css';
const HARMONY_FALLBACK_BASE = 'https://cdn.jsdelivr.net/npm/@lobehub/webfont-harmony-sans-sc@1.0.0/fonts/';

const LXGW_PRIMARY_CSS = 'https://cdn.jsdelivr.net/npm/lxgw-wenkai-screen-webfont@1.7.0/lxgwwenkaiscreen.css';
const LXGW_PRIMARY_BASE = 'https://cdn.jsdelivr.net/npm/lxgw-wenkai-screen-webfont@1.7.0/files/';
const LXGW_FALLBACK_CSS = 'https://fontsapi.zeoseven.com/292/main/result.css';
const LXGW_FALLBACK_BASE = 'https://fontsapi.zeoseven.com/292/main/';

const NOTO_SANS_BASE = 'https://cdn.jsdelivr.net/npm/@fontsource/noto-sans-sc@5.1.1/';
const NOTO_SANS_FALLBACK_CSS = 'https://fonts.loli.net/css2?family=Noto+Sans+SC:wght@400;500;700&display=swap';

const NOTO_SERIF_BASE = 'https://cdn.jsdelivr.net/npm/@fontsource/noto-serif-sc@5.1.1/';
const NOTO_SERIF_FALLBACK_CSS = 'https://fonts.loli.net/css2?family=Noto+Serif+SC:wght@400;600;700&display=swap';

const injectedIds = new Set<WebFontId>();
const inflightMap = new Map<WebFontId, Promise<boolean>>();

/** Detects which curated open-source webfont IDs appear in a font-family string or HTML markup. */
export function detectWebFontIds(value: string | null | undefined): WebFontId[] {
  if (!value) return [];
  const hits: WebFontId[] = [];
  if (/harmonyos/i.test(value)) hits.push('harmonyos');
  if (/lxgw\s*wenkai/i.test(value)) hits.push('lxgw-wenkai');
  if (/noto\s*sans\s*sc|source\s*han\s*sans/i.test(value)) hits.push('noto-sans-sc');
  if (/noto\s*serif\s*sc|source\s*han\s*serif/i.test(value)) hits.push('noto-serif-sc');
  return hits;
}

export function usesHarmonyFont(value: string | null | undefined): boolean {
  return detectWebFontIds(value).includes('harmonyos');
}

/** Rewrites Bilibili split HarmonyOS CSS into unified `'HarmonyOS Sans SC'` local-first HTTPS rules. */
export function rewritePrimaryHarmonyCss(rawCss: string, weight: 'regular' | 'medium'): string {
  const localSrc = weight === 'medium'
    ? `local('HarmonyOS Sans SC Medium'), local('HarmonyOS Sans SC Bold'), local('HarmonyOS_Sans_SC_Medium'), local('HarmonyOS_Sans_SC_Bold'), `
    : `local('HarmonyOS Sans SC'), local('HarmonyOS Sans SC Regular'), local('HarmonyOS_Sans_SC_Regular'), local('HarmonyOS_Sans_SC'), `;
  const weightDecl = weight === 'medium' ? 'font-weight: 500 700;' : 'font-weight: 400;';

  return rawCss
    .replace(/font-family:\s*['"]?HarmonyOS_(?:Regular|Medium)['"]?\s*;/gi, "font-family: 'HarmonyOS Sans SC';")
    .replace(/font-weight:\s*\d+\s*;/gi, weightDecl)
    .replace(
      /src:\s*url\(\s*['"]?\/\/s1\.hdslb\.com\/([^"')]+)['"]?\s*\)/gi,
      `src: ${localSrc}url('https://s1.hdslb.com/$1')`,
    );
}

/** Rewrites jsDelivr fallback HarmonyOS CSS relative paths into absolute HTTPS URLs. */
export function rewriteFallbackHarmonyCss(rawCss: string): string {
  return rawCss.replace(
    /url\(\s*['"]?\.\.\/fonts\/([^"')]+)['"]?\s*\)/gi,
    `url('${HARMONY_FALLBACK_BASE}$1')`,
  );
}

/** Rewrites LXGW WenKai Screen webfont CSS into local-first absolute HTTPS WOFF2 rules. */
export function rewriteLxgwPrimaryCss(rawCss: string): string {
  return rawCss
    .replace(/font-weight:\s*400\s*;/gi, 'font-weight: 400 700;')
    .replace(
      /src:\s*url\(\s*['"]?\.\/files\/([^"')]+)['"]?\s*\)/gi,
      `src: local('LXGW WenKai Screen'), local('LXGW WenKai'), url('${LXGW_PRIMARY_BASE}$1')`,
    );
}

/** Rewrites ZeoSeven fallback LXGW WenKai CSS into unified `'LXGW WenKai Screen'` absolute HTTPS URLs. */
export function rewriteLxgwFallbackCss(rawCss: string): string {
  return rawCss
    .replace(/font-family:\s*["']LXGW WenKai["']/gi, `font-family: 'LXGW WenKai Screen'`)
    .replace(/url\(\s*["']?\.\/([^"')]+)["']?\s*\)/gi, `url('${LXGW_FALLBACK_BASE}$1')`);
}

/** Rewrites @fontsource Noto Sans/Serif SC CSS to local-first WOFF2-only absolute HTTPS URLs. */
export function rewriteFontsourceNotoCss(
  rawCss: string,
  familyName: 'Noto Sans SC' | 'Noto Serif SC',
  sourceHanAlias: 'Source Han Sans SC' | 'Source Han Serif SC',
  baseUrl: string,
): string {
  const localPrefix = `local('${familyName}'), local('${sourceHanAlias}'), `;
  return rawCss
    // Drop legacy .woff fallback so modern WebViews stay lean and only keep .woff2
    .replace(/,\s*url\(\s*['"]?\.\/files\/[^)]+\.woff['"]?\s*\)\s*format\(['"]woff['"]\)/gi, '')
    .replace(
      /src:\s*url\(\s*['"]?\.\/files\/([^"')]+)['"]?\s*\)/gi,
      `src: ${localPrefix}url('${baseUrl}files/$1')`,
    );
}

function injectStyleTag(id: WebFontId, cssText: string): void {
  if (typeof document === 'undefined' || !cssText.trim()) return;
  const domId = `${STYLE_PREFIX}${id}`;
  let el = document.getElementById(domId) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = domId;
    document.head.appendChild(el);
  }
  el.textContent = cssText;
  injectedIds.add(id);
}

async function readCachedCss(id: WebFontId): Promise<string | null> {
  if (typeof caches === 'undefined' || !caches?.open) return null;
  try {
    const cache = await caches.open(FONT_CSS_CACHE_NAME);
    const res = await cache.match(`https://xingyuenote.local/webfont-css/${id}`);
    if (!res || !res.ok) return null;
    const text = await res.text();
    return text.includes('@font-face') ? text : null;
  } catch {
    return null;
  }
}

async function writeCachedCss(id: WebFontId, cssText: string): Promise<void> {
  if (typeof caches === 'undefined' || !caches?.open || !cssText.trim()) return;
  try {
    const cache = await caches.open(FONT_CSS_CACHE_NAME);
    await cache.put(
      `https://xingyuenote.local/webfont-css/${id}`,
      new Response(cssText, { headers: { 'Content-Type': 'text/css; charset=utf-8' } }),
    );
  } catch {
    /* ignore cache quota failures */
  }
}

async function fetchTextWithTimeout(url: string, timeoutMs = 8000): Promise<string> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (!text.includes('@font-face')) throw new Error('Invalid font CSS');
    return text;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function fetchWebFontCss(id: WebFontId): Promise<string | null> {
  if (id === 'harmonyos') {
    try {
      const [regRaw, medRaw] = await Promise.all([
        fetchTextWithTimeout(HARMONY_PRIMARY_REGULAR),
        fetchTextWithTimeout(HARMONY_PRIMARY_MEDIUM).catch(() => ''),
      ]);
      const parts = [rewritePrimaryHarmonyCss(regRaw, 'regular')];
      if (medRaw) parts.push(rewritePrimaryHarmonyCss(medRaw, 'medium'));
      return parts.join('\n');
    } catch {
      try {
        return rewriteFallbackHarmonyCss(await fetchTextWithTimeout(HARMONY_FALLBACK_CSS));
      } catch {
        return null;
      }
    }
  }

  if (id === 'lxgw-wenkai') {
    try {
      return rewriteLxgwPrimaryCss(await fetchTextWithTimeout(LXGW_PRIMARY_CSS));
    } catch {
      try {
        return rewriteLxgwFallbackCss(await fetchTextWithTimeout(LXGW_FALLBACK_CSS));
      } catch {
        return null;
      }
    }
  }

  if (id === 'noto-sans-sc') {
    try {
      const [r400, r700] = await Promise.all([
        fetchTextWithTimeout(`${NOTO_SANS_BASE}400.css`),
        fetchTextWithTimeout(`${NOTO_SANS_BASE}700.css`).catch(() => ''),
      ]);
      const parts = [rewriteFontsourceNotoCss(r400, 'Noto Sans SC', 'Source Han Sans SC', NOTO_SANS_BASE)];
      if (r700) parts.push(rewriteFontsourceNotoCss(r700, 'Noto Sans SC', 'Source Han Sans SC', NOTO_SANS_BASE));
      return parts.join('\n');
    } catch {
      try {
        return await fetchTextWithTimeout(NOTO_SANS_FALLBACK_CSS);
      } catch {
        return null;
      }
    }
  }

  if (id === 'noto-serif-sc') {
    try {
      const [r400, r700] = await Promise.all([
        fetchTextWithTimeout(`${NOTO_SERIF_BASE}400.css`),
        fetchTextWithTimeout(`${NOTO_SERIF_BASE}700.css`).catch(() => ''),
      ]);
      const parts = [rewriteFontsourceNotoCss(r400, 'Noto Serif SC', 'Source Han Serif SC', NOTO_SERIF_BASE)];
      if (r700) parts.push(rewriteFontsourceNotoCss(r700, 'Noto Serif SC', 'Source Han Serif SC', NOTO_SERIF_BASE));
      return parts.join('\n');
    } catch {
      try {
        return await fetchTextWithTimeout(NOTO_SERIF_FALLBACK_CSS);
      } catch {
        return null;
      }
    }
  }

  return null;
}

/** Ensures a specific open-source webfont's `@font-face` CSS is injected (cached + offline-safe). */
export function ensureWebFontLoaded(id: WebFontId): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (injectedIds.has(id) && document.getElementById(`${STYLE_PREFIX}${id}`)) {
    return Promise.resolve(true);
  }
  const existing = inflightMap.get(id);
  if (existing) return existing;

  const task = (async () => {
    const cached = await readCachedCss(id);
    if (cached) {
      injectStyleTag(id, cached);
      return true;
    }
    const fetched = await fetchWebFontCss(id);
    if (!fetched) return false;
    injectStyleTag(id, fetched);
    await writeCachedCss(id, fetched);
    return true;
  })()
    .catch(() => false)
    .finally(() => {
      inflightMap.delete(id);
    });

  inflightMap.set(id, task);
  return task;
}

/** Scans a font-family string or HTML fragment and loads only the open-source webfonts it references. */
export function ensureWebFontsForValue(value: string | null | undefined): void {
  for (const id of detectWebFontIds(value)) {
    void ensureWebFontLoaded(id);
  }
}

/** Preloads all 4 curated open-source webfonts when the user opens a font picker for live preview. */
export function ensureAllPresetWebFontsLoaded(): void {
  const all: WebFontId[] = ['harmonyos', 'lxgw-wenkai', 'noto-sans-sc', 'noto-serif-sc'];
  for (const id of all) {
    void ensureWebFontLoaded(id);
  }
}

export function ensureHarmonyOsFontLoaded(): Promise<boolean> {
  return ensureWebFontLoaded('harmonyos');
}
