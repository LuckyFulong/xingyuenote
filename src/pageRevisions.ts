import type { Block, Page } from './types';

export interface PageSnapshot {
  page: Page;
  blocks: Block[];
}

export interface PageRevision {
  id: string;
  pageId: string;
  createdAt: number;
  snapshot: PageSnapshot;
}

export interface RevisionOptions {
  id: string;
  createdAt: number;
}

export const PAGE_REVISION_LIMIT = 50;

/** Snapshots own their nested data; binary assets remain referenced by ID. */
export function clonePageSnapshot(snapshot: PageSnapshot): PageSnapshot {
  return structuredClone(snapshot);
}

export function createPageSnapshot(page: Page, blocks: readonly Block[]): PageSnapshot {
  if (blocks.some((block) => block.pageId !== page.id)) {
    throw new Error('All blocks must belong to the snapshot page');
  }
  return clonePageSnapshot({ page, blocks: [...blocks] });
}

/** Asset IDs must be retained by the persistence layer while revisions refer to them. */
export function revisionAssetIds(snapshot: PageSnapshot): string[] {
  const ids = new Set<string>();
  const collectHtml = (html: string) => {
    // Mynote's editor serializes inline asset IDs as double-quoted attributes.
    for (const match of html.matchAll(/data-asset-id="([^"]+)"/g)) ids.add(match[1]);
  };
  for (const block of snapshot.blocks) {
    if (block.image?.assetId) ids.add(block.image.assetId);
    if (block.attachment?.assetId) ids.add(block.attachment.assetId);
    collectHtml(block.html);
    block.table?.rows.forEach((row) => row.forEach(collectHtml));
    for (const id of block.encrypted?.assetIds ?? []) {
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

// Sort object keys for stable comparison, while preserving array order and undefined values.
function equalValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((value, index) => equalValue(value, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return equalValue(leftKeys, rightKeys) && leftKeys.every((key) => equalValue(left[key], right[key]));
}

/** Update timestamps alone do not constitute a new version. */
export function samePageSnapshot(a: PageSnapshot, b: PageSnapshot): boolean {
  const { updatedAt: _a, ...pageA } = a.page;
  const { updatedAt: _b, ...pageB } = b.page;
  const withoutTimes = (blocks: Block[]) => blocks.map(({ updatedAt: _time, ...block }) => block);
  return equalValue(pageA, pageB) && equalValue(withoutTimes(a.blocks), withoutTimes(b.blocks));
}

/** Fast planner for DB persistence: inspects only newest revision without cloning old snapshots. */
export function planPageRevisionAppend(
  existingForPageNewestFirst: readonly PageRevision[],
  snapshot: PageSnapshot,
  options: RevisionOptions,
  limit = PAGE_REVISION_LIMIT,
): { add: PageRevision | null; deleteIds: string[] } {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError('Revision limit must be a non-negative integer');
  const latest = existingForPageNewestFirst[0];
  if (latest && samePageSnapshot(latest.snapshot, snapshot)) {
    return {
      add: null,
      deleteIds: existingForPageNewestFirst.slice(limit).map((r) => r.id),
    };
  }
  if (existingForPageNewestFirst.some((r) => r.id === options.id)) {
    throw new Error('Revision ID already exists');
  }
  const ownedSnapshot = createPageSnapshot(snapshot.page, snapshot.blocks);
  const revision: PageRevision = { ...options, pageId: snapshot.page.id, snapshot: ownedSnapshot };
  const keepCount = Math.max(0, limit - 1);
  return {
    add: limit > 0 ? revision : null,
    deleteIds: limit > 0 ? existingForPageNewestFirst.slice(keepCount).map((r) => r.id) : existingForPageNewestFirst.map((r) => r.id),
  };
}

/** Input and output are newest first; only the first revision of this page is compared. */
export function appendPageRevision(
  revisions: readonly PageRevision[], snapshot: PageSnapshot, options: RevisionOptions,
  limit = PAGE_REVISION_LIMIT,
): PageRevision[] {
  if (!Number.isInteger(limit) || limit < 0) throw new RangeError('Revision limit must be a non-negative integer');
  const ownedSnapshot = createPageSnapshot(snapshot.page, snapshot.blocks);
  const copy = structuredClone(revisions) as PageRevision[];
  const latest = copy.find((revision) => revision.pageId === snapshot.page.id);
  const trim = (entries: PageRevision[]) => {
    let retained = 0;
    return entries.filter((entry) => entry.pageId !== snapshot.page.id || ++retained <= limit);
  };
  if (latest && samePageSnapshot(latest.snapshot, ownedSnapshot)) return trim(copy);
  if (copy.some((revision) => revision.id === options.id)) throw new Error('Revision ID already exists');
  const revision: PageRevision = {
    ...options, pageId: snapshot.page.id, snapshot: ownedSnapshot,
  };
  return trim([revision, ...copy]);
}

/** Capture the current page before returning an independent snapshot to restore. */
export function preparePageRevisionRestore(
  revisions: readonly PageRevision[], current: PageSnapshot, target: PageRevision,
  options: RevisionOptions, limit = PAGE_REVISION_LIMIT,
): { revisions: PageRevision[]; snapshot: PageSnapshot } {
  if (target.pageId !== current.page.id || target.snapshot.page.id !== current.page.id) {
    throw new Error('Cannot restore a revision from another page');
  }
  const snapshot = createPageSnapshot(target.snapshot.page, target.snapshot.blocks);
  return { revisions: appendPageRevision(revisions, current, options, limit), snapshot };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export interface TieredRetentionOptions {
  /** Reference timestamp in ms (defaults to Date.now()). */
  now?: number;
  /** Maximum age in days; 0 disables age-based expiration. Default 30. */
  retentionDays?: number;
  /** Maximum snapshots kept within the last 24 hours. Default 10. */
  recent24hLimit?: number;
}

/**
 * Time-tiered revision retention (Time Machine style):
 * - Last 24h: up to 10 newest snapshots
 * - 1d .. 7d: 1 latest snapshot per calendar day (up to 6)
 * - 7d .. retentionDays: 1 latest snapshot per 7-day bucket
 * - Older than retentionDays (when > 0): expired and deleted
 *
 * Input does not need to be pre-sorted; output `kept` is newest-first.
 */
export function prunePageRevisionsTiered<T extends { id: string; createdAt: number }>(
  revisions: readonly T[],
  options: TieredRetentionOptions = {},
): { kept: T[]; deleteIds: string[] } {
  const now = options.now ?? Date.now();
  const retentionDays = options.retentionDays ?? 30;
  const recent24hLimit = Math.max(1, options.recent24hLimit ?? 10);
  const maxAgeMs = retentionDays > 0 ? retentionDays * DAY_MS : Infinity;

  const sorted = [...revisions].sort((a, b) => b.createdAt - a.createdAt);
  const kept: T[] = [];
  const deleteIds: string[] = [];

  let recentCount = 0;
  const keptDayBuckets = new Set<string>();
  const keptWeekBuckets = new Set<number>();

  for (const rev of sorted) {
    const age = Math.max(0, now - rev.createdAt);
    if (age > maxAgeMs) {
      deleteIds.push(rev.id);
      continue;
    }

    if (age < DAY_MS) {
      if (recentCount < recent24hLimit) {
        kept.push(rev);
        recentCount += 1;
      } else {
        deleteIds.push(rev.id);
      }
      continue;
    }

    if (age < WEEK_MS) {
      const d = new Date(rev.createdAt);
      const dayKey = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      if (!keptDayBuckets.has(dayKey)) {
        keptDayBuckets.add(dayKey);
        kept.push(rev);
      } else {
        deleteIds.push(rev.id);
      }
      continue;
    }

    const weekBucket = Math.floor(rev.createdAt / WEEK_MS);
    if (!keptWeekBuckets.has(weekBucket)) {
      keptWeekBuckets.add(weekBucket);
      kept.push(rev);
    } else {
      deleteIds.push(rev.id);
    }
  }

  return { kept, deleteIds };
}
