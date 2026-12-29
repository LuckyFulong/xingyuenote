/**
 * Pure, side-effect-free helpers shared by all import pipelines (Obsidian, OneNote Offline, OneNote Cloud).
 * Safe to import directly in Node unit tests without pulling in Zustand or IndexedDB.
 */

/**
 * Estimate rendered height (in canvas px) of an HTML text block so trailing
 * attachment cards placed below it never overlap long paragraphs or images.
 */
export function estimateHtmlBlockHeight(html: string): number {
  let height = 64;
  const pMatches = html.match(/<(?:p|li|h[1-6]|tr)\b/gi)?.length ?? 0;
  const brMatches = html.match(/<br\b/gi)?.length ?? 0;
  const imgMatches = html.match(/<img\b/gi)?.length ?? 0;
  const boxMatches = html.match(/class="(?:callout-box|toggle-box)"/gi)?.length ?? 0;
  height += pMatches * 28 + brMatches * 18 + imgMatches * 260 + boxMatches * 44;
  for (const m of html.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi)) {
    const lineCount = m[1].split('\n').length;
    height += Math.max(48, lineCount * 20 + 24);
  }
  return Math.max(160, Math.min(4800, height));
}

/** Run async tasks with a bounded concurrency limit while preserving input order. */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const concurrency = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runner = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runner()));
  return results;
}
