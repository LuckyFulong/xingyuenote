const GENERAL_NOISE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'form',
  'button',
  'input',
  'textarea',
  'select',
  'nav',
  'aside',
  'footer',
  'header',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="search"]',
  '[role="complementary"]',
  '[aria-hidden="true"]:not(.katex):not(.katex-mathml)',
  '.advertisement',
  '.ads',
  '.ad-banner',
  '.sidebar',
  '.navbar',
  '.topbar',
  '.top-bar',
  '.search-box',
  '.search-bar',
  '.comment-list',
  '#comments',
  '.comments',
  '.breadcrumb',
  '.share-bar',
  '.copy-btn',
  '.copy-button',
];

const LINE_NUMBER_SELECTORS = [
  '.hljs-ln-numbers',
  '.line-numbers-rows',
  '.gutter',
  '.pre-numbering',
  '[data-line-number]',
];

const ALLOWED_TAGS = new Set([
  'P', 'BR', 'HR',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'MARK', 'SUB', 'SUP', 'SMALL',
  'BLOCKQUOTE', 'PRE', 'CODE',
  'UL', 'OL', 'LI',
  'A', 'IMG', 'FIGURE', 'FIGCAPTION',
  'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TH', 'TD', 'COLGROUP', 'COL',
  'DIV', 'SPAN', 'SECTION', 'ARTICLE',
]);

function resolveAbsoluteUrl(raw: string | null | undefined, baseUrl: string): string | null {
  const val = raw?.trim();
  if (!val || val.startsWith('javascript:') || val.startsWith('about:')) return null;
  if (val.startsWith('data:image/')) return val;
  try {
    const resolved = new URL(val, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:' || resolved.protocol === 'mailto:') {
      return resolved.href;
    }
    return null;
  } catch {
    return null;
  }
}

function pickFromSrcset(srcset: string | null | undefined): string | null {
  if (!srcset) return null;
  const candidates: Array<{ url: string; weight: number }> = [];
  const input = srcset.trim();
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /[\s,]/.test(input[i])) i += 1;
    if (i >= input.length) break;
    const start = i;
    while (i < input.length && !/\s/.test(input[i])) i += 1;
    let url = input.slice(start, i);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      while (i < input.length && /\s/.test(input[i])) i += 1;
      const descStart = i;
      while (i < input.length && input[i] !== ',') i += 1;
      descriptor = input.slice(descStart, i).trim();
      if (input[i] === ',') i += 1;
    }
    if (!url) continue;
    const parsedWeight = descriptor.endsWith('w')
      ? Number.parseFloat(descriptor)
      : descriptor.endsWith('x')
        ? Number.parseFloat(descriptor) * 1000
        : 1;
    candidates.push({ url, weight: Number.isFinite(parsedWeight) ? parsedWeight : 1 });
  }
  candidates.sort((a, b) => b.weight - a.weight);
  return candidates[0]?.url ?? null;
}

const MAX_EXTRACTED_IMAGES = 200;

function extractLazyImageUrl(img: HTMLImageElement, pageUrl: string): string | null {
  const pictureSource = img.closest('picture')?.querySelector('source');
  // Prioritize explicit lazy-load / high-res attributes before currentSrc/src so unloaded
  // WeChat/article placeholder SVGs (e.g. `data:image/svg+xml,...`) never shadow real `data-src` URLs.
  const candidates = [
    img.getAttribute('data-original-src'),
    img.getAttribute('data-src'),
    img.getAttribute('data-actualsrc'),
    img.getAttribute('data-original'),
    img.getAttribute('data-lazy-src'),
    img.getAttribute('data-lazy'),
    img.getAttribute('data-echo'),
    img.getAttribute('data-lazyload'),
    img.getAttribute('data-image'),
    img.getAttribute('data-url'),
    img.getAttribute('data-raw-src'),
    pickFromSrcset(img.getAttribute('data-srcset')),
    pickFromSrcset(img.getAttribute('srcset')),
    pickFromSrcset(pictureSource?.getAttribute('srcset')),
    img.currentSrc,
    img.getAttribute('src'),
  ];
  let fallbackDataUrl: string | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('data:image/')) {
      if (trimmed.startsWith('data:image/svg+xml') || trimmed.length < 512) continue;
      if (!fallbackDataUrl) fallbackDataUrl = trimmed;
      continue;
    }
    const resolved = resolveAbsoluteUrl(trimmed, pageUrl);
    if (resolved && !resolved.startsWith('mailto:')) return resolved;
  }
  return fallbackDataUrl;
}

function isTrackingPixel(img: HTMLImageElement, src: string): boolean {
  const w = Number.parseFloat(img.getAttribute('width') ?? '');
  const h = Number.parseFloat(img.getAttribute('height') ?? '');
  if ((w === 1 && h === 1) || w === 0 || h === 0) return true;
  if (Number.isFinite(w) && Number.isFinite(h) && w <= 24 && h <= 24) return true;
  if (/\/(pixel|beacon|spacer|1x1)\.(gif|png)/i.test(src)) return true;
  return false;
}

function createEquationSpan(doc: Document, latex: string): HTMLSpanElement {
  const span = doc.createElement('span');
  span.className = 'inline-equation';
  span.setAttribute('data-latex', latex.trim());
  span.textContent = latex.trim();
  return span;
}

function convertMathElements(root: Element, doc: Document): void {
  // 1) Zhihu math <img class="ztext-math" data-formula="..."> or <span class="ztext-math" data-tex="...">
  root.querySelectorAll('.ztext-math').forEach((el) => {
    const latex = el.getAttribute('data-formula') || el.getAttribute('data-tex') || el.textContent || '';
    if (latex.trim()) el.replaceWith(createEquationSpan(doc, latex));
  });

  // 2) KaTeX
  root.querySelectorAll('.katex').forEach((el) => {
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (tex?.trim()) el.replaceWith(createEquationSpan(doc, tex));
  });

  // 3) MathJax v2/v3
  root.querySelectorAll('mjx-container').forEach((el) => {
    const aria = el.getAttribute('aria-label');
    const tex = el.querySelector('script[type^="math/tex"]')?.textContent || aria;
    if (tex?.trim()) el.replaceWith(createEquationSpan(doc, tex));
  });
  root.querySelectorAll('script[type^="math/tex"]').forEach((el) => {
    const tex = el.textContent;
    if (tex?.trim()) el.replaceWith(createEquationSpan(doc, tex));
  });
}

function detectCodeLanguage(pre: Element, code: Element | null): string {
  const sources = [
    pre.getAttribute('data-lang'),
    code?.getAttribute('data-lang'),
    pre.className,
    code?.className ?? '',
  ];
  for (const src of sources) {
    if (!src) continue;
    const match = /(?:language-|lang-)([a-z0-9_+#-]{1,24})/i.exec(src);
    if (match) return match[1].toLowerCase();
    if (/^[a-z0-9_+#-]{1,24}$/i.test(src.trim()) && src.trim() !== 'hljs') {
      return src.trim().toLowerCase();
    }
  }
  return 'plaintext';
}

function normalizeCodeBlocks(root: Element, doc: Document): void {
  const textWithLineBreaks = (source: Element): string => {
    const clone = source.cloneNode(true) as Element;
    clone.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
    return clone.textContent ?? '';
  };
  root.querySelectorAll('pre').forEach((pre) => {
    LINE_NUMBER_SELECTORS.forEach((sel) => {
      pre.querySelectorAll(sel).forEach((n) => n.remove());
    });
    const code = pre.querySelector('code');
    const lang = detectCodeLanguage(pre, code);
    // Handle table-based line-number code blocks (e.g. highlightjs-line-numbers)
    const tableCodeLines = pre.querySelectorAll('td.hljs-ln-code, td.code .line');
    let text = '';
    if (tableCodeLines.length > 0) {
      text = Array.from(tableCodeLines).map((line) => textWithLineBreaks(line)).join('\n');
    } else {
      text = textWithLineBreaks(code ?? pre);
    }
    const cleanPre = doc.createElement('pre');
    cleanPre.className = 'code-block';
    cleanPre.setAttribute('data-lang', lang);
    const cleanCode = doc.createElement('code');
    cleanCode.textContent = text.replace(/^\n+|\n+$/g, '');
    cleanPre.appendChild(cleanCode);
    pre.replaceWith(cleanPre);
  });
}

export interface CleanDomResult {
  html: string;
  textExcerpt: string;
  imageUrls: string[];
}

export function cleanExtractedNode(
  sourceNode: Element | DocumentFragment,
  doc: Document,
  pageUrl: string,
  extraNoiseSelectors: string[] = [],
): CleanDomResult {
  const wrapper = doc.createElement('div');
  wrapper.appendChild(sourceNode.cloneNode(true));

  for (const selector of [...GENERAL_NOISE_SELECTORS, ...extraNoiseSelectors]) {
    try {
      wrapper.querySelectorAll(selector).forEach((el) => el.remove());
    } catch {
      /* Ignore unsupported selector in edge DOMs */
    }
  }

  convertMathElements(wrapper, doc);
  normalizeCodeBlocks(wrapper, doc);

  const imageSet = new Set<string>();
  const imageUrls: string[] = [];

  const sanitizeTree = (node: Element) => {
    for (const child of Array.from(node.children)) {
      if (child.classList.contains('inline-equation') && child.hasAttribute('data-latex')) {
        continue;
      }
      if (child.tagName === 'PRE' && child.classList.contains('code-block')) {
        continue;
      }
      if (child.tagName === 'SVG' || child.tagName === 'CANVAS' || child.tagName === 'VIDEO' || child.tagName === 'AUDIO') {
        child.remove();
        continue;
      }
      if (!ALLOWED_TAGS.has(child.tagName)) {
        child.replaceWith(...Array.from(child.childNodes));
        sanitizeTree(node);
        return;
      }

      if (child.tagName === 'IMG') {
        const img = child as HTMLImageElement;
        const resolved = extractLazyImageUrl(img, pageUrl);
        if (!resolved || isTrackingPixel(img, resolved)) {
          img.remove();
          continue;
        }
        const alt = img.getAttribute('alt')?.trim() ?? '';
        for (const attr of Array.from(img.attributes)) img.removeAttribute(attr.name);
        img.setAttribute('src', resolved);
        if (alt) img.setAttribute('alt', alt.slice(0, 120));
        if (!resolved.startsWith('data:') && !imageSet.has(resolved) && imageUrls.length < MAX_EXTRACTED_IMAGES) {
          imageSet.add(resolved);
          imageUrls.push(resolved);
        }
        continue;
      }

      if (child.tagName === 'A') {
        const href = resolveAbsoluteUrl(child.getAttribute('href'), pageUrl);
        for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
        if (href) {
          child.setAttribute('href', href);
          child.setAttribute('target', '_blank');
          child.setAttribute('rel', 'noopener noreferrer');
        }
        sanitizeTree(child);
        continue;
      }

      const keepColspan = child.getAttribute('colspan');
      const keepRowspan = child.getAttribute('rowspan');
      const keepStyle = child.tagName === 'TH' || child.tagName === 'TD' || child.tagName === 'COL'
        ? child.getAttribute('style')
        : null;
      for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
      if ((child.tagName === 'TD' || child.tagName === 'TH') && keepColspan) child.setAttribute('colspan', keepColspan);
      if ((child.tagName === 'TD' || child.tagName === 'TH') && keepRowspan) child.setAttribute('rowspan', keepRowspan);
      if (keepStyle && /width\s*:/i.test(keepStyle)) child.setAttribute('style', keepStyle);

      sanitizeTree(child);

      // Unwrap purely layout <div> / <section> / <span> when empty or pure wrapper
      if ((child.tagName === 'DIV' || child.tagName === 'SECTION' || child.tagName === 'ARTICLE') && !child.textContent?.trim() && !child.querySelector('img, table, pre, hr, .inline-equation')) {
        child.remove();
      }
    }
  };

  sanitizeTree(wrapper);

  const rawText = (wrapper.textContent ?? '').replace(/\s+/g, ' ').trim();
  const textExcerpt = rawText.length > 180 ? `${rawText.slice(0, 180)}…` : rawText;

  return {
    html: wrapper.innerHTML.trim(),
    textExcerpt,
    imageUrls,
  };
}
