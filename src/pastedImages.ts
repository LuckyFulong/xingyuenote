import { createAsset } from './assets';
import { fetchNativeRemoteImage, isTauriRuntime, readNativeLocalClipboardImage } from './platform';

const LOCAL_FILE_SRC_RE = /^(?:file:|\/|[a-zA-Z]:[\\/])/i;

/**
 * Fetch a remote or data-URI image blob during paste. Falls back to the Tauri
 * native HTTP client when WebView CORS blocks direct browser `fetch()`.
 */
export async function fetchImageBlobForPaste(url: string): Promise<Blob | null> {
  const trimmed = url.trim();
  if (!trimmed) return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 10_000) : null;
  try {
    const res = await fetch(trimmed, controller ? { signal: controller.signal } : undefined);
    if (res.ok) {
      const blob = await res.blob();
      if (blob.type.startsWith('image/')) return blob;
    }
  } catch {
    /* CORS, timeout, or network error in WebView: fall through to native desktop fetch */
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  if (/^https?:\/\//i.test(trimmed) && isTauriRuntime()) {
    return fetchNativeRemoteImage(trimmed);
  }
  return null;
}

/**
 * Convert a pasted clipboard File into a persisted Asset and return clean
 * inline `<img>` markup (without volatile `blob:` src so `TextBlock` hydrates it).
 */
export async function buildInlineImageHtmlFromFile(
  file: File,
  maxWidth = 480,
): Promise<{ assetId: string; html: string; width: number; height: number } | null> {
  try {
    const asset = await createAsset(file, file.name || 'pasted-image.png');
    const nw = asset.naturalWidth || 420;
    const nh = asset.naturalHeight || 280;
    const width = Math.min(maxWidth, Math.max(80, nw));
    const height = Math.max(40, Math.round((width * nh) / Math.max(1, nw)));
    const html = `<p><img data-asset-id="${asset.id}" width="${width}" style="width:${width}px;height:${height}px" alt=""></p>`;
    return { assetId: asset.id, html, width, height };
  } catch {
    return null;
  }
}

/**
 * Resolve local `file:///` image references inside pasted HTML (e.g. from Word,
 * OneNote, WPS, WeChat, QQ on Windows) into persisted `data-asset-id` images
 * on Tauri desktop before `sanitizePastedHtml` strips `file:` URLs.
 */
export async function resolveLocalImagesInPastedHtml(
  rawHtml: string,
  maxWidth = 480,
): Promise<{ html: string; resolvedCount: number; unresolvedCount: number }> {
  if (!rawHtml || !isTauriRuntime() || typeof DOMParser === 'undefined') {
    return { html: rawHtml, resolvedCount: 0, unresolvedCount: 0 };
  }
  if (!/<(?:img|v:imagedata)\b/i.test(rawHtml)) {
    return { html: rawHtml, resolvedCount: 0, unresolvedCount: 0 };
  }
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  const candidates = Array.from(doc.body.querySelectorAll('img, v\\:imagedata, imagedata'));
  let resolvedCount = 0;
  let unresolvedCount = 0;
  const cache = new Map<string, { assetId: string; width: number; height: number } | null>();

  for (const node of candidates) {
    const rawSrc = (node.getAttribute('src') ?? '').trim();
    if (!rawSrc || /^(?:https?:|blob:|data:image\/)/i.test(rawSrc)) continue;
    if (!LOCAL_FILE_SRC_RE.test(rawSrc)) {
      if (/^(?:cid:|webkit-fake-url:)/i.test(rawSrc)) unresolvedCount += 1;
      continue;
    }
    let resolved = cache.get(rawSrc);
    if (resolved === undefined) {
      resolved = null;
      const blob = await readNativeLocalClipboardImage(rawSrc);
      if (blob) {
        try {
          const asset = await createAsset(blob, 'clipboard-image');
          const nw = asset.naturalWidth || 420;
          const nh = asset.naturalHeight || 280;
          const width = Math.min(maxWidth, Math.max(80, nw));
          const height = Math.max(40, Math.round((width * nh) / Math.max(1, nw)));
          resolved = { assetId: asset.id, width, height };
        } catch {
          resolved = null;
        }
      }
      cache.set(rawSrc, resolved);
    }
    if (!resolved) {
      unresolvedCount += 1;
      continue;
    }
    const img = node.tagName === 'IMG' ? node : doc.createElement('img');
    img.setAttribute('data-asset-id', resolved.assetId);
    img.removeAttribute('src');
    img.setAttribute('width', String(resolved.width));
    img.setAttribute('style', `width:${resolved.width}px;height:${resolved.height}px`);
    if (!img.getAttribute('alt')) img.setAttribute('alt', '');
    if (node.tagName !== 'IMG') node.replaceWith(img);
    resolvedCount += 1;
  }

  return {
    html: resolvedCount > 0 ? doc.body.innerHTML : rawHtml,
    resolvedCount,
    unresolvedCount,
  };
}
