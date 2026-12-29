import { isTauriRuntime, readNativeClipboardPayload } from '../../platform';

export async function readSystemClipboardPayload(): Promise<{ html: string; text: string } | null> {
  if (isTauriRuntime()) {
    try {
      const native = await readNativeClipboardPayload();
      if (native && (native.html || native.text)) {
        return { html: native.html ?? '', text: native.text ?? '' };
      }
    } catch {
      /* fall back to the WebView clipboard API */
    }
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      let html = '';
      let text = '';
      for (const item of items) {
        if (item.types.includes('text/html')) {
          try { html = await (await item.getType('text/html')).text(); } catch { /* ignore item */ }
        }
        if (!text && item.types.includes('text/plain')) {
          try { text = await (await item.getType('text/plain')).text(); } catch { /* ignore item */ }
        }
      }
      if (html || text) return { html, text };
    }
  } catch {
    /* fall back to plain-text clipboard read */
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      if (text) return { html: '', text };
    }
  } catch {
    /* clipboard permission denied or unavailable */
  }
  return null;
}
