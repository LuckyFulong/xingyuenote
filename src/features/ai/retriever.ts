import type { Block, Notebook, Page, Section } from '../../types.ts';

export type AiSearchScope = 'page' | 'section' | 'notebook' | 'all';

export interface AiSearchHit {
  pageId: string;
  pageTitle: string;
  sectionId: string;
  sectionName: string;
  notebookId: string;
  notebookName: string;
  blockId: string | null;
  tags: string[];
  snippet: string;
  score: number;
}

export interface SearchNotesForAiInput {
  query: string;
  scope: AiSearchScope;
  notebooks: readonly Notebook[];
  sections: readonly Section[];
  pages: readonly Page[];
  blocks: readonly Block[];
  currentPageId?: string | null;
  currentSectionId?: string | null;
  currentNotebookId?: string | null;
  unlockedIds?: readonly string[];
  topK?: number;
  maxSnippetChars?: number;
  blockToPlainText?: (block: Block) => string;
}

const DEFAULT_MAX_SNIPPET = 420;
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;

const defaultBlockTextCache = new WeakMap<Block, string>();

interface CachedPageIndex {
  signature: string;
  blockId: string | null;
  text: string;
  termFreqs: Map<string, number>;
  length: number;
}

const extractorIndexCache = new WeakMap<(block: Block) => string, Map<string, CachedPageIndex>>();

function getPageCacheForExtractor(extractor: (block: Block) => string): Map<string, CachedPageIndex> {
  let cache = extractorIndexCache.get(extractor);
  if (!cache) {
    cache = new Map<string, CachedPageIndex>();
    extractorIndexCache.set(extractor, cache);
  }
  return cache;
}

function defaultPlainText(block: Block): string {
  const cached = defaultBlockTextCache.get(block);
  if (cached !== undefined) return cached;
  let text: string;
  if (block.type === 'image') text = (block.image?.caption ?? '').trim();
  else if (block.type === 'attachment') text = (block.attachment?.name ?? '').trim();
  else if (block.type === 'ink') text = '';
  else {
    const rawHtml = block.type === 'table' && block.table
      ? block.table.rows.map((row) => row.join(' | ')).join('\n')
      : (block.html ?? '');
    text = rawHtml
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  defaultBlockTextCache.set(block, text);
  return text;
}

/**
 * Tokenizes mixed CJK + Latin text for local BM25 scoring.
 * - Latin/number runs become lowercase tokens.
 * - CJK runs emit single characters plus overlapping bigrams for Chinese phrase matching.
 */
export function tokenizeForBm25(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  const wordMatches = lower.match(/[a-z0-9_+#.-]+/g);
  if (wordMatches) {
    for (const w of wordMatches) {
      if (w.length > 0) tokens.push(w);
    }
  }
  let cjkRun = '';
  const flushCjk = () => {
    if (!cjkRun) return;
    if (cjkRun.length === 1) {
      tokens.push(cjkRun);
    } else {
      for (let i = 0; i < cjkRun.length; i++) {
        tokens.push(cjkRun[i]);
        if (i + 1 < cjkRun.length) {
          tokens.push(cjkRun.slice(i, i + 2));
        }
      }
    }
    cjkRun = '';
  };
  for (const ch of lower) {
    if (CJK_RE.test(ch)) {
      cjkRun += ch;
    } else {
      flushCjk();
    }
  }
  flushCjk();
  return tokens;
}

function isLocked(page: Page, section: Section | undefined, unlocked: Set<string>): boolean {
  const secLocked = Boolean(section?.lockHash && !unlocked.has(section.id));
  const pgLocked = Boolean(page.lockHash && !unlocked.has(page.id));
  return secLocked || pgLocked;
}

function buildSnippet(text: string, query: string, maxChars: number): string {
  const clean = text.trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  const lower = clean.toLowerCase();
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  let pos = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx >= 0 && (pos < 0 || idx < pos)) pos = idx;
  }
  if (pos < 0) return clean.slice(0, maxChars) + '…';
  const start = Math.max(0, pos - Math.floor(maxChars * 0.3));
  const end = Math.min(clean.length, start + maxChars);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

interface IndexedDoc {
  page: Page;
  section: Section | undefined;
  notebook: Notebook | undefined;
  blockId: string | null;
  text: string;
  termFreqs: Map<string, number>;
  length: number;
}

function buildPageSignature(page: Page, pageBlocks: readonly Block[]): string {
  let maxBlockUpdated = 0;
  let blockIdHash = 0;
  for (let i = 0; i < pageBlocks.length; i++) {
    const b = pageBlocks[i];
    if (b.updatedAt > maxBlockUpdated) maxBlockUpdated = b.updatedAt;
    blockIdHash = ((blockIdHash * 31) + b.id.length + (b.html?.length ?? 0)) | 0;
  }
  return `${page.updatedAt}|${page.title}|${(page.tags ?? []).join(',')}|${pageBlocks.length}|${maxBlockUpdated}|${blockIdHash}`;
}

/**
 * Local BM25 keyword retriever with scope filtering and fail-closed lock protection.
 * Locked pages and sections are never indexed or returned.
 */
export function searchNotesForAi({
  query,
  scope,
  notebooks,
  sections,
  pages,
  blocks,
  currentPageId,
  currentSectionId,
  currentNotebookId,
  unlockedIds = [],
  topK = 8,
  maxSnippetChars = DEFAULT_MAX_SNIPPET,
  blockToPlainText = defaultPlainText,
}: SearchNotesForAiInput): AiSearchHit[] {
  const unlocked = new Set(unlockedIds);
  const notebookMap = new Map(notebooks.map((n) => [n.id, n]));
  const sectionMap = new Map(sections.map((s) => [s.id, s]));

  const scopedPages = pages.filter((page) => {
    const section = sectionMap.get(page.sectionId);
    if (isLocked(page, section, unlocked)) return false;
    if (scope === 'page') return page.id === currentPageId;
    if (scope === 'section') return page.sectionId === currentSectionId;
    if (scope === 'notebook') return section?.notebookId === currentNotebookId;
    return true;
  });

  if (!scopedPages.length) return [];

  const blocksByPage = new Map<string, Block[]>();
  for (const block of blocks) {
    const list = blocksByPage.get(block.pageId);
    if (list) list.push(block);
    else blocksByPage.set(block.pageId, [block]);
  }

  const docs: IndexedDoc[] = [];
  const pageIndexCache = getPageCacheForExtractor(blockToPlainText);
  for (const page of scopedPages) {
    const section = sectionMap.get(page.sectionId);
    const notebook = section ? notebookMap.get(section.notebookId) : undefined;
    const rawPageBlocks = blocksByPage.get(page.id) ?? [];
    const signature = buildPageSignature(page, rawPageBlocks);
    const cached = pageIndexCache.get(page.id);

    if (cached && cached.signature === signature) {
      docs.push({
        page,
        section,
        notebook,
        blockId: cached.blockId,
        text: cached.text,
        termFreqs: cached.termFreqs,
        length: cached.length,
      });
      continue;
    }

    const pageBlocks = rawPageBlocks.length > 1
      ? rawPageBlocks.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x))
      : rawPageBlocks;
    const tags = page.tags ?? [];
    const headerText = `${page.title} ${tags.join(' ')}`.trim();

    let blockId: string | null = null;
    let text = headerText;
    let tf: Map<string, number>;
    let length: number;

    if (!pageBlocks.length) {
      const tokens = tokenizeForBm25(headerText);
      tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      length = Math.max(1, tokens.length);
    } else {
      const joined = pageBlocks
        .map((b) => blockToPlainText(b).trim())
        .filter(Boolean)
        .join('\n');
      const titleTokens = tokenizeForBm25(page.title);
      const tagTokens = tokenizeForBm25(tags.join(' '));
      const bodyTokens = tokenizeForBm25(joined);
      // Boost title (3x) and page-level tags (2x) in BM25 term frequencies.
      tf = new Map<string, number>();
      for (const t of bodyTokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tagTokens) tf.set(t, (tf.get(t) ?? 0) + 2);
      for (const t of titleTokens) tf.set(t, (tf.get(t) ?? 0) + 3);
      blockId = pageBlocks[0]?.id ?? null;
      text = joined || headerText;
      length = Math.max(1, titleTokens.length + tagTokens.length + bodyTokens.length);
    }

    pageIndexCache.set(page.id, { signature, blockId, text, termFreqs: tf, length });
    docs.push({ page, section, notebook, blockId, text, termFreqs: tf, length });
  }

  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    return docs
      .slice()
      .sort((a, b) => b.page.updatedAt - a.page.updatedAt)
      .slice(0, topK)
      .map((doc) => ({
        pageId: doc.page.id,
        pageTitle: doc.page.title,
        sectionId: doc.page.sectionId,
        sectionName: doc.section?.name ?? '',
        notebookId: doc.section?.notebookId ?? '',
        notebookName: doc.notebook?.name ?? '',
        blockId: doc.blockId,
        tags: doc.page.tags ?? [],
        snippet: buildSnippet(doc.text, '', maxSnippetChars),
        score: 0,
      }));
  }

  // For single-page scope, always include the current page even if keyword overlap is sparse.
  if (scope === 'page') {
    const doc = docs[0];
    return [
      {
        pageId: doc.page.id,
        pageTitle: doc.page.title,
        sectionId: doc.page.sectionId,
        sectionName: doc.section?.name ?? '',
        notebookId: doc.section?.notebookId ?? '',
        notebookName: doc.notebook?.name ?? '',
        blockId: doc.blockId,
        tags: doc.page.tags ?? [],
        snippet: buildSnippet(doc.text, trimmedQuery, Math.max(maxSnippetChars, 2400)),
        score: 1,
      },
    ];
  }

  const queryTokens = Array.from(new Set(tokenizeForBm25(trimmedQuery)));
  if (!queryTokens.length) return [];

  const nDocs = docs.length;
  const avgLen = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, nDocs);
  const k1 = 1.2;
  const b = 0.75;

  const docFreq = new Map<string, number>();
  for (const qt of queryTokens) {
    let df = 0;
    for (const d of docs) {
      if (d.termFreqs.has(qt)) df += 1;
    }
    docFreq.set(qt, df);
  }

  const scored: AiSearchHit[] = [];
  for (const doc of docs) {
    let score = 0;
    for (const qt of queryTokens) {
      const tf = doc.termFreqs.get(qt) ?? 0;
      if (tf <= 0) continue;
      const df = docFreq.get(qt) ?? 0;
      const idf = Math.log(1 + (nDocs - df + 0.5) / (df + 0.5));
      const denom = tf + k1 * (1 - b + (b * doc.length) / Math.max(1, avgLen));
      score += idf * ((tf * (k1 + 1)) / denom);
    }
    if (score > 0) {
      scored.push({
        pageId: doc.page.id,
        pageTitle: doc.page.title,
        sectionId: doc.page.sectionId,
        sectionName: doc.section?.name ?? '',
        notebookId: doc.section?.notebookId ?? '',
        notebookName: doc.notebook?.name ?? '',
        blockId: doc.blockId,
        tags: doc.page.tags ?? [],
        snippet: buildSnippet(doc.text, trimmedQuery, maxSnippetChars),
        score,
      });
    }
  }

  return scored
    .sort((a, b) => (b.score - a.score) || (a.pageTitle.localeCompare(b.pageTitle)))
    .slice(0, topK);
}
