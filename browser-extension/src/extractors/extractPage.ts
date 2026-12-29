import type { ExtractedClipDraft, WebClipMode } from '../shared';
import { cleanExtractedNode } from './domCleaner';
import { matchSiteAdapter } from './siteAdapters';

function readMetaContent(doc: Document, selectors: string[]): string {
  for (const sel of selectors) {
    const el = doc.querySelector(sel);
    const val = el?.getAttribute('content') ?? el?.textContent;
    if (val?.trim()) return val.trim();
  }
  return '';
}

function linkTextRatio(el: Element): number {
  const totalLen = (el.textContent ?? '').trim().length;
  if (totalLen === 0) return 1;
  let linkLen = 0;
  el.querySelectorAll('a').forEach((a) => {
    linkLen += (a.textContent ?? '').trim().length;
  });
  return linkLen / totalLen;
}

function paragraphCharCount(el: Element): number {
  let sum = 0;
  el.querySelectorAll('p, pre, blockquote, li').forEach((p) => {
    const len = (p.textContent ?? '').trim().length;
    if (len >= 15) sum += len;
  });
  return sum;
}

function scoreCandidate(el: Element): number {
  const tag = el.tagName;
  if (tag === 'NAV' || tag === 'ASIDE' || tag === 'FOOTER' || tag === 'HEADER') return -1000;
  const idClass = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`.toLowerCase();
  if (/\b(nav|navbar|topbar|top-bar|sidebar|footer|header|search|login|comment|comments|recommend|related|menu|toolbar|modal|popup|ads?)\b/.test(idClass)) {
    return -200;
  }

  let score = 0;
  if (tag === 'ARTICLE') score += 80;
  else if (tag === 'MAIN' || el.getAttribute('role') === 'main') score += 55;

  if (/\b(article|content|post|entry|markdown|prose|doc|story|body|detail)\b/.test(idClass)) {
    score += 40;
  }

  const paragraphs = el.querySelectorAll('p, pre, blockquote, li');
  let charScore = 0;
  paragraphs.forEach((p) => {
    const len = (p.textContent ?? '').trim().length;
    if (len >= 20) charScore += Math.min(len, 600);
  });
  const totalLen = (el.textContent ?? '').trim().length;
  score += Math.min(totalLen / 12, 260) + charScore / 8;

  // Penalize broad outer shells that wrap navigation/header/search bars along with the article.
  if (el.querySelector('nav, header, [role="navigation"], [role="search"], input')) {
    score -= 90;
  }

  const ratio = linkTextRatio(el);
  if (ratio > 0.55) score *= 0.25;
  else if (ratio > 0.35) score *= 0.65;

  return score;
}

function tightenReadableRoot(root: Element): Element {
  let current = root;
  for (let depth = 0; depth < 6; depth += 1) {
    const curPara = paragraphCharCount(current);
    if (curPara < 60) break;
    let bestChild: Element | null = null;
    let bestChildScore = -Infinity;
    for (const child of Array.from(current.children)) {
      const childPara = paragraphCharCount(child);
      if (childPara < curPara * 0.75) continue;
      const s = scoreCandidate(child);
      if (s > bestChildScore) {
        bestChildScore = s;
        bestChild = child;
      }
    }
    if (!bestChild) break;
    current = bestChild;
  }
  return current;
}

export function findReadableRoot(doc: Document): Element | null {
  const candidates = Array.from(
    doc.querySelectorAll('article, main, [role="main"], section, div'),
  ).slice(0, 600);
  let best: Element | null = null;
  let bestScore = 25;
  for (const el of candidates) {
    const textLen = (el.textContent ?? '').trim().length;
    if (textLen < 80) continue;
    const score = scoreCandidate(el);
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best ? tightenReadableRoot(best) : (doc.body ?? null);
}

export function extractMetadata(doc: Document, pageUrl: string): {
  title: string;
  description: string;
  siteName: string;
  author: string;
  ogImage: string;
} {
  const adapter = matchSiteAdapter(pageUrl);
  const adapterTitle = adapter?.titleSelectors ? readMetaContent(doc, adapter.titleSelectors) : '';
  const ogTitle = readMetaContent(doc, ['meta[property="og:title"]', 'meta[name="twitter:title"]']);
  const title = adapterTitle || ogTitle || doc.title?.trim() || new URL(pageUrl).hostname;

  const adapterAuthor = adapter?.authorSelectors ? readMetaContent(doc, adapter.authorSelectors) : '';
  const author = adapterAuthor || readMetaContent(doc, ['meta[name="author"]', 'meta[property="article:author"]']);

  const siteName = readMetaContent(doc, ['meta[property="og:site_name"]']) || adapter?.label || new URL(pageUrl).hostname;
  const description = readMetaContent(doc, [
    'meta[property="og:description"]',
    'meta[name="description"]',
    'meta[name="twitter:description"]',
  ]);
  const ogImage = readMetaContent(doc, ['meta[property="og:image"]', 'meta[name="twitter:image"]']);

  return { title, description, siteName, author, ogImage };
}

function extractionBoundaryWarnings(root: Element): string[] {
  const warnings: string[] = [];
  if (root.querySelector('iframe')) {
    warnings.push('页面中的内嵌 iframe 内容不会自动纳入正文，可用区域截图补充。');
  }
  const all = root.querySelectorAll('*');
  for (let i = 0; i < Math.min(all.length, 800); i += 1) {
    if ((all[i] as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot) {
      warnings.push('页面包含 Shadow DOM 组件，自动提取可能只取得宿主可见内容，建议用区域截图补充。');
      break;
    }
  }
  return warnings;
}

export function extractPageDraft(
  doc: Document,
  pageUrl: string,
  mode: WebClipMode,
  win?: Window,
): ExtractedClipDraft {
  const meta = extractMetadata(doc, pageUrl);
  const adapter = matchSiteAdapter(pageUrl);

  if (mode === 'bookmark') {
    const imageUrls: string[] = [];
    let resolvedOgImg = '';
    if (meta.ogImage) {
      try {
        const u = new URL(meta.ogImage, pageUrl);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          resolvedOgImg = u.href;
          imageUrls.push(u.href);
        }
      } catch { /* ignore */ }
    }
    const htmlParts = [
      meta.description ? `<p>${meta.description.replace(/</g, '&lt;')}</p>` : '',
      resolvedOgImg ? `<p><img src="${resolvedOgImg.replace(/"/g, '&quot;')}" alt="${meta.title.replace(/"/g, '&quot;')}"></p>` : '',
    ].filter(Boolean);
    return {
      mode: 'bookmark',
      url: pageUrl,
      title: meta.title,
      html: htmlParts.join(''),
      excerpt: meta.description,
      siteName: meta.siteName,
      author: meta.author || undefined,
      imageUrls,
      adapterName: adapter?.label,
    };
  }

  if (mode === 'selection') {
    const sel = (win ?? doc.defaultView)?.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !sel.toString().trim()) {
      return {
        mode: 'selection',
        url: pageUrl,
        title: meta.title,
        html: '',
        excerpt: '',
        siteName: meta.siteName,
        author: meta.author || undefined,
        imageUrls: [],
        hasSelection: false,
        warning: '当前网页没有划选文本。请先在网页上选中一段内容，或切换「点选模块 / 区域截图」。',
      };
    }
    const frag = doc.createDocumentFragment();
    for (let i = 0; i < sel.rangeCount; i += 1) {
      frag.appendChild(sel.getRangeAt(i).cloneContents());
    }
    const cleaned = cleanExtractedNode(frag, doc, pageUrl, adapter?.noiseSelectors ?? []);
    return {
      mode: 'selection',
      url: pageUrl,
      title: meta.title,
      html: cleaned.html,
      excerpt: cleaned.textExcerpt,
      siteName: meta.siteName,
      author: meta.author || undefined,
      imageUrls: cleaned.imageUrls,
      adapterName: adapter?.label,
      hasSelection: true,
    };
  }

  // Article / full-page extraction
  let root: Element | null = null;
  let matchedAdapter = false;
  if (adapter) {
    for (const sel of adapter.contentSelectors) {
      const candidate = doc.querySelector(sel);
      if (candidate && ((candidate.textContent ?? '').trim().length >= 30 || candidate.querySelector('img, table, pre'))) {
        root = candidate;
        matchedAdapter = true;
        break;
      }
    }
  }
  if (!root) {
    root = findReadableRoot(doc);
  }
  if (!root) {
    return {
      mode,
      url: pageUrl,
      title: meta.title,
      html: '',
      excerpt: meta.description,
      siteName: meta.siteName,
      author: meta.author || undefined,
      imageUrls: [],
      warning: '未能自动识别网页正文，建议使用「点选模块」或「区域截图」进行剪辑。',
    };
  }

  const cleaned = cleanExtractedNode(root, doc, pageUrl, adapter?.noiseSelectors ?? []);
  const tooSparse = cleaned.textExcerpt.length < 40 && cleaned.imageUrls.length === 0;
  const warnings = extractionBoundaryWarnings(root);
  if (tooSparse) warnings.unshift('该网页为动态或富交互页面，自动提取内容较少，建议改用「点选模块」或「区域截图」。');

  return {
    mode,
    url: pageUrl,
    title: meta.title,
    html: cleaned.html,
    excerpt: meta.description || cleaned.textExcerpt,
    siteName: meta.siteName,
    author: meta.author || undefined,
    imageUrls: cleaned.imageUrls,
    adapterName: matchedAdapter ? adapter?.label : '通用智能正文',
    ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}),
  };
}

export function extractElementDraft(
  element: Element,
  doc: Document,
  pageUrl: string,
): ExtractedClipDraft {
  const meta = extractMetadata(doc, pageUrl);
  const adapter = matchSiteAdapter(pageUrl);
  const cleaned = cleanExtractedNode(element, doc, pageUrl, adapter?.noiseSelectors ?? []);
  return {
    mode: 'selection',
    url: pageUrl,
    title: meta.title,
    html: cleaned.html,
    excerpt: cleaned.textExcerpt,
    siteName: meta.siteName,
    author: meta.author || undefined,
    imageUrls: cleaned.imageUrls,
    adapterName: '网页区块点选',
    hasSelection: true,
  };
}
