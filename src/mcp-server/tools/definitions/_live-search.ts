/**
 * @fileoverview What the tools that search the live index share: the subject
 * list they wait for only when they need it, and, for the journal and article
 * searches, the default sort, the wording of orders and limits, and the step
 * between a result page and its cursor.
 * @module mcp-server/tools/definitions/_live-search
 */

import type { SubjectIndex } from '@/services/files/snapshot-types.js';
import type { IndexCall, ResultPage } from '@/services/index-api/index-service.js';
import {
  longestUrlChars,
  MAX_URL_CHARS,
  planSearch,
  positionSchema,
  type SearchPlan,
  type SearchQuery,
  type SortName,
} from '@/services/index-api/paging.js';
import type { SearchTarget } from '@/services/index-api/query-text.js';
import { getFileStore } from '@/services/init-services.js';
import { decodeCursor, encodeCursor } from './_cursor.js';

/** `order_applied` for the sorts that read the same in both searches. */
export const SHARED_ORDERS = {
  added_newest: 'Most recently added to DOAJ first.',
  id: 'Record ID order, which carries no meaning but reaches every match.',
} as const satisfies Partial<Record<SortName, string>>;

/** For a page that ends where the index refuses to read on. */
export const WINDOW_NOTICE =
  'Only the first 1,000 records are reachable in this order. Narrow the filters, or use sort id.';

/** The sort to run. `best_match` is the default with a query, and means nothing without one. */
export function chooseSort<Sort extends SortName>(
  asked: Sort | undefined,
  { fallback, hasQuery }: { fallback: Sort; hasQuery: boolean },
): { notice?: string; sort: Sort | 'best_match' } {
  if (hasQuery) return { sort: asked ?? 'best_match' };
  if (asked !== 'best_match') return { sort: asked ?? fallback };
  return {
    notice: `Sort best_match needs a query, so ${fallback} was applied.`,
    sort: fallback,
  };
}

/**
 * Plans the search. `best_match` states every term once more than the other
 * sorts, so a long query that only it can't send runs as `added_newest`, the
 * order it has within its two groups.
 */
export function planInSort<T extends SearchTarget, Sort extends SortName>(
  target: T,
  query: SearchQuery,
  sort: Sort,
): { notice?: string; plan: SearchPlan<T>; sort: Sort | 'added_newest' } {
  const plan = planSearch(target, query, sort);
  if (sort !== 'best_match' || longestUrlChars(plan) <= MAX_URL_CHARS) return { plan, sort };
  return {
    notice: 'The query is too long for sort best_match, so added_newest was applied.',
    plan: planSearch(target, query, 'added_newest'),
    sort: 'added_newest',
  };
}

/**
 * The list a subject filter is resolved against. It comes from a large file, so
 * nothing is loaded without a subject. `undefined` also when the file could not
 * be read in time; the filters then send subject codes unchecked.
 */
export async function subjectsFor(
  subject: readonly string[] | undefined,
  { ctx, deadline }: IndexCall,
): Promise<SubjectIndex | undefined> {
  if (!subject) return;
  const file = await getFileStore().journals(ctx.signal, deadline.remainingMs());
  return file.loaded ? file.data.subjects : undefined;
}

/** Where a search starts. Throws `invalid_cursor` for a cursor `plan` can't continue from. */
export function startFrom(cursor: string | undefined, hash: string, plan: SearchPlan) {
  return cursor === undefined
    ? undefined
    : decodeCursor(cursor, { hash, position: positionSchema(plan) });
}

/** `next_cursor`, when there is a next page. */
export function nextCursor(
  hash: string,
  { next, total }: Pick<ResultPage<unknown>, 'next' | 'total'>,
): { next_cursor?: string } {
  return next ? { next_cursor: encodeCursor({ hash, position: next, total }) } : {};
}
