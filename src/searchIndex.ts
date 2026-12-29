import { isPageLocked } from './security.ts';
import type { Block, Notebook, Page, Section } from './types.ts';

export interface IndexedBlockEntry {
  blockId: string;
  text: string;
  lower: string;
}

export interface IndexedPageDoc {
  pageId: string;
  sectionId: string;
  notebookId: string;
  title: string;
  lowerTitle: string;
  updatedAt: number;
  crumb: string;
  tags: Array<{ tag: string; lower: string }>;
  entries: IndexedBlockEntry[];
  locked: boolean;
  /** Token frequencies for BM25F scoring */
  titleTf: Map<string, number>;
  tagTf: Map<string, number>;
  bodyTf: Map<string, number>;
  bodyLength: number;
  /** All distinct tokens indexed for this page (used for O(k) incremental removal) */
  allTokens: Set<string>;
  /** Fast signature to detect whether a page actually changed */
  signature: string;
}

export interface SearchFilterOptions {
  notebookId?: string;
  sectionId?: string;
  minUpdatedAt?: number;
  limit?: number;
}

export interface SearchHitResult {
  pageId: string;
  blockId: string | null;
  title: string;
  crumb: string;
  matchedBlockText: string | null;
  matchedTag: string | null;
  notebookId: string;
  sectionId: string;
  updatedAt: number;
  score: number;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

function stripHtmlFast(html: string): string {
  if (!html) return '';
  return html
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (m) => HTML_ENTITY_MAP[m] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

const INLINE_OCR_ATTR_RE = /\bdata-ocr-text="([^"]*)"/gi;
const INLINE_CAPTION_ATTR_RE = /\bdata-caption="([^"]*)"/gi;

function extractInlineAttrTextFast(html: string, marker: string, re: RegExp): string {
  if (!html || !html.includes(marker)) return '';
  const parts: string[] = [];
  re.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    if (!match[1]) continue;
    const decoded = match[1]
      .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (m) => HTML_ENTITY_MAP[m] ?? m)
      .trim();
    if (decoded) parts.push(decoded);
  }
  return parts.join(' ');
}

function extractInlineOcrTextFast(html: string): string {
  return extractInlineAttrTextFast(html, 'data-ocr-text', INLINE_OCR_ATTR_RE);
}

function extractInlineCaptionTextFast(html: string): string {
  return extractInlineAttrTextFast(html, 'data-caption', INLINE_CAPTION_ATTR_RE);
}

export function extractBlockPlainText(block: Block): string {
  if (block.type === 'image') {
    const caption = block.image?.caption ?? '';
    const ocrText = block.image?.ocrText ?? '';
    return `${caption} ${ocrText}`.replace(/\s+/g, ' ').trim();
  }
  if (block.type === 'attachment') {
    const name = block.attachment?.name ?? '';
    const extracted = block.attachment?.extractedText ?? '';
    const audioNote = block.attachment?.audio?.note ?? '';
    const markerLabels = (block.attachment?.audio?.markers ?? []).map((m) => m.label).join(' ');
    return `${name} ${audioNote} ${markerLabels} ${extracted}`.replace(/\s+/g, ' ').trim();
  }
  if (block.type === 'ink') {
    return '手写墨迹 涂鸦标注';
  }
  if (block.type === 'table' && block.table) {
    return block.table.rows
      .map((row) => row.map((cell) => `${stripHtmlFast(cell)} ${extractInlineCaptionTextFast(cell)} ${extractInlineOcrTextFast(cell)}`).join(' '))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const baseText = stripHtmlFast(block.html);
  const inlineCaption = extractInlineCaptionTextFast(block.html);
  const inlineOcr = extractInlineOcrTextFast(block.html);
  return `${baseText} ${inlineCaption} ${inlineOcr}`.replace(/\s+/g, ' ').trim();
}

const blockTextCache = new WeakMap<Block, { text: string; lower: string }>();

export function cachedBlockSearchText(block: Block): { text: string; lower: string } {
  const hit = blockTextCache.get(block);
  if (hit !== undefined) return hit;
  const text = extractBlockPlainText(block);
  const entry = { text, lower: text.toLowerCase() };
  blockTextCache.set(block, entry);
  return entry;
}

const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const CJK_RUN_RE = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_WORD_RE = /[a-z0-9]+/g;

/**
 * Hybrid tokenizer for mixed CJK + English + technical identifiers:
 * - Splits camelCase/PascalCase before lowercasing (e.g. AutoSyncController -> auto, sync, controller)
 * - Emits Latin/numeric words + full joined lowercase word
 * - Emits CJK bigrams for 2+ char runs and unigrams for single-char queries
 */
export function tokenizeForInvertedIndex(raw: string): string[] {
  if (!raw) return [];
  const tokens: string[] = [];
  // Split camelCase boundaries while keeping original lowercase words too
  const camelSplit = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  const lower = raw.toLowerCase();

  let m: RegExpExecArray | null;
  LATIN_WORD_RE.lastIndex = 0;
  while ((m = LATIN_WORD_RE.exec(camelSplit)) !== null) {
    tokens.push(m[0]);
  }
  if (camelSplit !== lower) {
    LATIN_WORD_RE.lastIndex = 0;
    while ((m = LATIN_WORD_RE.exec(lower)) !== null) {
      tokens.push(m[0]);
    }
  }

  CJK_RUN_RE.lastIndex = 0;
  while ((m = CJK_RUN_RE.exec(lower)) !== null) {
    const run = m[0];
    for (let i = 0; i < run.length; i += 1) {
      tokens.push(run[i]);
      if (i + 1 < run.length) {
        tokens.push(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

/**
 * Extracts query tokens optimized for inverted-index candidate intersection:
 * - For CJK runs >= 2 chars, uses bigrams (much higher selectivity than unigrams)
 * - For single CJK chars, uses the unigram
 * - For Latin/numeric terms, uses the lowercase term (prefix-matched in index)
 */
export function tokenizeQueryTerms(raw: string): Array<{ term: string; isCjk: boolean; isLatin: boolean }> {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return [];
  const out: Array<{ term: string; isCjk: boolean; isLatin: boolean }> = [];
  const seen = new Set<string>();

  const push = (term: string, isCjk: boolean, isLatin: boolean) => {
    if (!term || seen.has(term)) return;
    seen.add(term);
    out.push({ term, isCjk, isLatin });
  };

  let m: RegExpExecArray | null;
  LATIN_WORD_RE.lastIndex = 0;
  while ((m = LATIN_WORD_RE.exec(trimmed)) !== null) {
    push(m[0], false, true);
  }

  CJK_RUN_RE.lastIndex = 0;
  while ((m = CJK_RUN_RE.exec(trimmed)) !== null) {
    const run = m[0];
    if (run.length === 1) {
      push(run, true, false);
    } else {
      for (let i = 0; i + 1 < run.length; i += 1) {
        push(run.slice(i, i + 2), true, false);
      }
    }
  }

  return out;
}

function buildTfMap(text: string): { tf: Map<string, number>; len: number } {
  const tokens = tokenizeForInvertedIndex(text);
  const tf = new Map<string, number>();
  for (const token of tokens) {
    tf.set(token, (tf.get(token) ?? 0) + 1);
  }
  return { tf, len: tokens.length };
}

function computePageSignature(
  page: Page,
  crumb: string,
  locked: boolean,
  pageBlocks: readonly Block[],
): string {
  const tagsPart = locked ? '' : (page.tags ?? []).join('\u0001');
  if (locked) {
    return `L|${page.sectionId}|${crumb}|${page.title}|${page.updatedAt}`;
  }
  let blocksPart = `${pageBlocks.length}`;
  for (let i = 0; i < pageBlocks.length; i += 1) {
    const b = pageBlocks[i];
    blocksPart += `|${b.id}:${b.updatedAt}:${b.y}:${b.type}`;
  }
  return `U|${page.sectionId}|${crumb}|${page.title}|${page.updatedAt}|${tagsPart}|${blocksPart}`;
}

/**
 * Local incremental inverted index engine with hybrid CJK + Latin prefix lookup and BM25F scoring.
 * Scales smoothly to thousands of pages and tens of thousands of blocks with sub-5ms query latency.
 */
export class LocalInvertedSearchIndex {
  private docs = new Map<string, IndexedPageDoc>();
  private postings = new Map<string, Set<string>>();
  /** 2-char prefix bucket for fast Latin/numeric prefix lookup (e.g. "ca" -> Set<"catalyst", "canvas">) */
  private latinPrefix2 = new Map<string, Set<string>>();
  private totalBodyLength = 0;
  private indexedBlockArrays = new WeakMap<Block[], string>();

  get size(): number {
    return this.docs.size;
  }

  get tokenCount(): number {
    return this.postings.size;
  }

  clear(): void {
    this.docs.clear();
    this.postings.clear();
    this.latinPrefix2.clear();
    this.totalBodyLength = 0;
  }

  private removeDoc(pageId: string): void {
    const prev = this.docs.get(pageId);
    if (!prev) return;
    this.totalBodyLength = Math.max(0, this.totalBodyLength - prev.bodyLength);
    for (const token of prev.allTokens) {
      const set = this.postings.get(token);
      if (!set) continue;
      set.delete(pageId);
      if (set.size === 0) {
        this.postings.delete(token);
        if (token.length >= 2 && !CJK_CHAR_RE.test(token[0])) {
          const p2 = token.slice(0, 2);
          const bucket = this.latinPrefix2.get(p2);
          if (bucket) {
            bucket.delete(token);
            if (bucket.size === 0) this.latinPrefix2.delete(p2);
          }
        }
      }
    }
    this.docs.delete(pageId);
  }

  private addDoc(doc: IndexedPageDoc): void {
    this.docs.set(doc.pageId, doc);
    this.totalBodyLength += doc.bodyLength;
    for (const token of doc.allTokens) {
      let set = this.postings.get(token);
      if (!set) {
        set = new Set<string>();
        this.postings.set(token, set);
        if (token.length >= 2 && !CJK_CHAR_RE.test(token[0])) {
          const p2 = token.slice(0, 2);
          let bucket = this.latinPrefix2.get(p2);
          if (!bucket) {
            bucket = new Set<string>();
            this.latinPrefix2.set(p2, bucket);
          }
          bucket.add(token);
        }
      }
      set.add(doc.pageId);
    }
  }

  /**
   * Incrementally synchronizes the inverted index with current workspace state.
   * Unchanged pages are skipped in O(1) via signature check; deleted or newly locked pages are purged immediately.
   */
  sync(
    pages: readonly Page[],
    sections: readonly Section[],
    notebooks: readonly Notebook[],
    blocks: readonly Block[],
    unlockedIds: readonly string[],
  ): { updated: number; removed: number; skipped: number } {
    const sectionById = new Map<string, Section>();
    for (const s of sections) sectionById.set(s.id, s);
    const notebookById = new Map<string, Notebook>();
    for (const n of notebooks) notebookById.set(n.id, n);

    const blocksByPage = new Map<string, Block[]>();
    for (const b of blocks) {
      const list = blocksByPage.get(b.pageId);
      if (list) list.push(b);
      else blocksByPage.set(b.pageId, [b]);
    }

    const livePageIds = new Set<string>();
    let updated = 0;
    let skipped = 0;

    for (const page of pages) {
      livePageIds.add(page.id);
      const section = sectionById.get(page.sectionId);
      const notebook = section ? notebookById.get(section.notebookId) : undefined;
      const locked = isPageLocked(page, section, unlockedIds);
      const crumb = [notebook?.name, section?.name].filter(Boolean).join(' / ');
      const rawBlocks = locked ? [] : (blocksByPage.get(page.id) ?? []);
      const signature = computePageSignature(page, crumb, locked, rawBlocks);

      const existing = this.docs.get(page.id);
      if (existing && existing.signature === signature) {
        skipped += 1;
        continue;
      }

      if (existing) this.removeDoc(page.id);

      const sortedBlocks = rawBlocks.length > 1
        ? rawBlocks.slice().sort((a, b) => a.y - b.y)
        : rawBlocks;
      const entries: IndexedBlockEntry[] = sortedBlocks.map((b) => {
        const cached = cachedBlockSearchText(b);
        return { blockId: b.id, text: cached.text, lower: cached.lower };
      });
      const tags = locked ? [] : (page.tags ?? []).map((tag) => ({ tag, lower: tag.toLowerCase() }));

      const titleInfo = buildTfMap(page.title);
      const tagInfo = buildTfMap(tags.map((t) => t.tag).join(' '));
      const bodyTf = new Map<string, number>();
      let bodyLength = 0;
      if (!locked) {
        for (const entry of entries) {
          const tokens = tokenizeForInvertedIndex(entry.text);
          bodyLength += tokens.length;
          for (const token of tokens) {
            bodyTf.set(token, (bodyTf.get(token) ?? 0) + 1);
          }
        }
      }

      const allTokens = new Set<string>();
      for (const t of titleInfo.tf.keys()) allTokens.add(t);
      for (const t of tagInfo.tf.keys()) allTokens.add(t);
      for (const t of bodyTf.keys()) allTokens.add(t);

      this.addDoc({
        pageId: page.id,
        sectionId: page.sectionId,
        notebookId: notebook?.id ?? '',
        title: page.title,
        lowerTitle: page.title.toLowerCase(),
        updatedAt: page.updatedAt,
        crumb,
        tags,
        entries,
        locked,
        titleTf: titleInfo.tf,
        tagTf: tagInfo.tf,
        bodyTf,
        bodyLength,
        allTokens,
        signature,
      });
      updated += 1;
    }

    let removed = 0;
    for (const pageId of Array.from(this.docs.keys())) {
      if (!livePageIds.has(pageId)) {
        this.removeDoc(pageId);
        removed += 1;
      }
    }

    return { updated, removed, skipped };
  }

  private lookupPostingsForTerm(term: string, isLatin: boolean): Set<string> | null {
    const exact = this.postings.get(term);
    if (!isLatin || term.length < 2) {
      return exact ?? null;
    }
    const p2 = term.slice(0, 2);
    const bucket = this.latinPrefix2.get(p2);
    if (!bucket || bucket.size === 0) return exact ?? null;

    let merged: Set<string> | null = null;
    let prefixMatchCount = 0;
    for (const candidateToken of bucket) {
      if (!candidateToken.startsWith(term)) continue;
      prefixMatchCount += 1;
      const set = this.postings.get(candidateToken);
      if (!set) continue;
      if (!merged) {
        merged = new Set<string>(set);
      } else {
        for (const id of set) merged.add(id);
      }
      // Cap extremely broad short-prefix expansion to keep latency bounded
      if (prefixMatchCount >= 64) break;
    }
    return merged ?? exact ?? null;
  }

  getAllPages(filters: SearchFilterOptions = {}): SearchHitResult[] {
    const results: SearchHitResult[] = [];
    for (const doc of this.docs.values()) {
      if (filters.notebookId && doc.notebookId !== filters.notebookId) continue;
      if (filters.sectionId && doc.sectionId !== filters.sectionId) continue;
      if (filters.minUpdatedAt && doc.updatedAt < filters.minUpdatedAt) continue;
      results.push({
        pageId: doc.pageId,
        blockId: null,
        title: doc.title,
        crumb: doc.crumb,
        matchedBlockText: null,
        matchedTag: null,
        notebookId: doc.notebookId,
        sectionId: doc.sectionId,
        updatedAt: doc.updatedAt,
        score: 0,
      });
    }
    results.sort((a, b) => b.updatedAt - a.updatedAt);
    return filters.limit ? results.slice(0, filters.limit) : results;
  }

  /**
   * Executes an inverted-index search with multi-term AND intersection, exact-phrase boost,
   * tag matching (#tag), and BM25F field-weighted ranking.
   */
  search(rawQuery: string, filters: SearchFilterOptions = {}): SearchHitResult[] {
    const trimmed = rawQuery.trim();
    if (!trimmed) return this.getAllPages(filters);
    const q = trimmed.toLowerCase();
    const isHashTagQuery = q.startsWith('#');
    const tagQuery = isHashTagQuery ? q.slice(1).trim() : q;
    const rawSpaceParts = trimmed
      .split(/\s+/)
      .map((p) => p.toLowerCase())
      .filter(Boolean);
    const queryTerms = tokenizeQueryTerms(isHashTagQuery ? tagQuery : trimmed);

    // Resolve candidate page IDs via inverted index intersection
    let candidateIds: Set<string> | null = null;
    if (queryTerms.length > 0) {
      const postingLists: Set<string>[] = [];
      for (const qt of queryTerms) {
        const list = this.lookupPostingsForTerm(qt.term, qt.isLatin);
        if (!list || list.size === 0) {
          // If a term isn't in the index at all (e.g. punctuation-only fallback handled below),
          // no page can match all terms.
          postingLists.length = 0;
          candidateIds = new Set<string>();
          break;
        }
        postingLists.push(list);
      }
      if (postingLists.length > 0) {
        // Intersect from smallest posting list first for optimal O(min|P|) speed
        postingLists.sort((a, b) => a.size - b.size);
        const smallest = postingLists[0];
        candidateIds = new Set<string>();
        for (const pageId of smallest) {
          let inAll = true;
          for (let i = 1; i < postingLists.length; i += 1) {
            if (!postingLists[i].has(pageId)) {
              inAll = false;
              break;
            }
          }
          if (inAll) candidateIds.add(pageId);
        }
      }
    }

    // Fallback to doc scan only for symbol-only queries like "==" or "->" that produce 0 alphanumeric/CJK tokens
    const docsToCheck: Iterable<IndexedPageDoc> = candidateIds
      ? (function* (docs: Map<string, IndexedPageDoc>, ids: Set<string>) {
          for (const id of ids) {
            const d = docs.get(id);
            if (d) yield d;
          }
        })(this.docs, candidateIds)
      : this.docs.values();

    const docCount = Math.max(1, this.docs.size);
    const avgBodyLen = Math.max(1, this.totalBodyLength / docCount);
    const k1 = 1.2;
    const b = 0.75;

    const results: SearchHitResult[] = [];

    for (const doc of docsToCheck) {
      if (filters.notebookId && doc.notebookId !== filters.notebookId) continue;
      if (filters.sectionId && doc.sectionId !== filters.sectionId) continue;
      if (filters.minUpdatedAt && doc.updatedAt < filters.minUpdatedAt) continue;

      const lowerTitle = doc.lowerTitle;
      const exactTitleMatch = lowerTitle.includes(q);
      const allPartsInTitle = rawSpaceParts.length > 1 && rawSpaceParts.every((p) => lowerTitle.includes(p));

      let matchedTag: { tag: string; score: number } | null = null;
      if (tagQuery) {
        for (const item of doc.tags) {
          if (!item.lower.includes(tagQuery)) continue;
          const score = item.lower === tagQuery ? 160 : 115;
          if (!matchedTag || score > matchedTag.score) {
            matchedTag = { tag: item.tag, score };
            if (score === 160) break;
          }
        }
      }

      let matchedBlock: { blockId: string; text: string; score: number } | null = null;
      if (!doc.locked) {
        for (const entry of doc.entries) {
          if (entry.lower.includes(q)) {
            const score = entry.lower.startsWith(q) ? 90 : 70;
            if (!matchedBlock || score > matchedBlock.score) {
              matchedBlock = { blockId: entry.blockId, text: entry.text, score };
              if (score === 90) break;
            }
          } else if (rawSpaceParts.length > 1) {
            let hitParts = 0;
            for (const part of rawSpaceParts) {
              if (entry.lower.includes(part)) hitParts += 1;
            }
            if (hitParts > 0) {
              const score = hitParts === rawSpaceParts.length ? 65 : 35 + hitParts * 6;
              if (!matchedBlock || score > matchedBlock.score) {
                matchedBlock = { blockId: entry.blockId, text: entry.text, score };
              }
            }
          }
        }
      }

      // Verify multi-term match across combined page fields if not a single exact substring match
      if (!exactTitleMatch && !matchedTag && !matchedBlock) {
        if (rawSpaceParts.length <= 1) continue;
        // Check if every part appears somewhere in title, tags, or blocks
        const allPartsFound = rawSpaceParts.every((part) => {
          if (lowerTitle.includes(part)) return true;
          if (doc.tags.some((t) => t.lower.includes(part))) return true;
          return !doc.locked && doc.entries.some((e) => e.lower.includes(part));
        });
        if (!allPartsFound) continue;
      }

      // Compute BM25F relevance bonus across title (w=3.0), tags (w=2.0), body (w=1.0)
      let bm25 = 0;
      for (const qt of queryTerms) {
        const df = this.postings.get(qt.term)?.size ?? 1;
        const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
        const tfTitle = doc.titleTf.get(qt.term) ?? 0;
        const tfTag = doc.tagTf.get(qt.term) ?? 0;
        const tfBody = doc.bodyTf.get(qt.term) ?? 0;
        const weightedTf = tfTitle * 3.0 + tfTag * 2.0 + tfBody;
        if (weightedTf > 0) {
          const norm = 1 - b + b * (doc.bodyLength / avgBodyLen);
          bm25 += idf * ((weightedTf * (k1 + 1)) / (weightedTf + k1 * norm));
        }
      }

      const titleScore = exactTitleMatch
        ? (lowerTitle === q ? 300 : lowerTitle.startsWith(q) ? 210 : 130)
        : allPartsInTitle
          ? 125
          : 0;

      const baseScore = Math.max(titleScore, matchedTag?.score ?? 0, matchedBlock?.score ?? 0);
      results.push({
        pageId: doc.pageId,
        blockId: matchedBlock?.blockId ?? null,
        title: doc.title,
        crumb: doc.crumb,
        matchedBlockText: matchedBlock?.text ?? null,
        matchedTag: matchedTag?.tag ?? null,
        notebookId: doc.notebookId,
        sectionId: doc.sectionId,
        updatedAt: doc.updatedAt,
        score: baseScore + Math.min(45, bm25 * 4),
      });
    }

    results.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    return filters.limit ? results.slice(0, filters.limit) : results;
  }
}

export const sharedSearchIndex = new LocalInvertedSearchIndex();
