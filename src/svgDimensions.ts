function parseSvgLengthAttr(openTag: string, name: string): number | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(openTag);
  const raw = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
  if (!raw || raw.endsWith('%')) return null;
  const num = /^(\d+(?:\.\d+)?)(?:px)?$/i.exec(raw);
  if (!num) return null;
  const val = Number.parseFloat(num[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/** Pure helper that picks safe, aspect-preserving PNG raster dimensions for any SVG header. */
export function computeSvgRasterDimensions(
  svgHeaderText: string,
  naturalWidth: number,
  naturalHeight: number,
  maxDim = 4096,
): { width: number; height: number } {
  const openTag = /<svg\b[^>]*>/i.exec(svgHeaderText)?.[0] ?? '';
  const explicitW = parseSvgLengthAttr(openTag, 'width');
  const explicitH = parseSvgLengthAttr(openTag, 'height');
  const vbMatch = /viewBox\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(openTag);
  const vbParts = (vbMatch?.[1] ?? vbMatch?.[2] ?? vbMatch?.[3] ?? '')
    .trim()
    .split(/[\s,]+/)
    .map((p) => Number.parseFloat(p));
  const vbW = vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0 ? vbParts[2] : null;
  const vbH = vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0 ? vbParts[3] : null;

  let w = explicitW ?? vbW ?? (naturalWidth > 0 ? naturalWidth : 300);
  let h = explicitH ?? vbH ?? (naturalHeight > 0 ? naturalHeight : 150);
  const longest = Math.max(w, h, 1);
  const cap = Math.max(1, maxDim);
  if (longest > cap) {
    const scale = cap / longest;
    w *= scale;
    h *= scale;
  }
  return {
    width: Math.max(1, Math.round(w)),
    height: Math.max(1, Math.round(h)),
  };
}
