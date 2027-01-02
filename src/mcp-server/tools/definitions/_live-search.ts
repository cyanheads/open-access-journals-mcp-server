/**
 * @fileoverview What the tools that search the live index share: the journal
 * file they wait for only when they need it, and, for the journal and article
 * searches, the default sort, the wording of orders and limits, and the step
 * between a result page and its cursor.
 * @module mcp-server/tools/definitions/_live-search
 */

import type { JournalSnapshot } from '@/services/files/journal-snapshot.js';
import type { SubjectIndex } from '@/services/files/snapshot-types.js';
import type { IndexCall, ResultPage } from '@/services/index-api/index-service.js';
import {
  planToFit,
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

const LIST = new Intl.ListFormat('en', { type: 'conjunction' });
const TEXT_INPUTS: ReadonlySet<string> = new Set(['query', 'title', 'topic']);

const OTHER_SPELLINGS = 'accents, apostrophes, & for and, or symbol and script forms';

/** For text or names whose other spellings were given up so that the query fits. */
export function asGivenNotice(inputs: readonly string[]): string {
  if (inputs.length === 1) {
    const [input] = inputs as [string];
    const subject = TEXT_INPUTS.has(input) ? input : `Each ${input}`;
    return `${subject} was searched only as written: its other spellings (${OTHER_SPELLINGS}) make the query too long. To include them, send fewer values or a shorter text per call.`;
  }
  return `${LIST.format(inputs)} were searched only as written: their other spellings (${OTHER_SPELLINGS}) make the query too long. To include them, send fewer values or a shorter text per call.`;
}

/** Plans the search, with a notice for each thing {@link planToFit} gave up. */
export function planInSort<T extends SearchTarget, Sort extends SortName>(
  target: T,
  query: SearchQuery,
  sort: Sort,
): {
  asGivenInputs?: readonly string[];
  notices: string[];
  plan: SearchPlan<T>;
  sort: Sort | 'added_newest';
} {
  const { asGivenInputs, plan, sort: applied } = planToFit(target, query, sort);
  const notices: string[] = [];
  if (applied !== sort) {
    notices.push('The query is too long for sort best_match, so added_newest was applied.');
  }
  if (asGivenInputs && asGivenInputs.length > 0) notices.push(asGivenNotice(asGivenInputs));
  return {
    ...(asGivenInputs && asGivenInputs.length > 0 && { asGivenInputs }),
    notices,
    plan,
    sort: applied,
  };
}

/**
 * The journal file, or `undefined` when it could not be read in time. It is
 * large, and nothing loads it before the first read, so read it only for an
 * input that needs it. Rejects only when the caller leaves.
 */
export async function readJournalFile({
  ctx,
  deadline,
}: IndexCall): Promise<JournalSnapshot | undefined> {
  const file = await getFileStore().journals(ctx.signal, deadline.remainingMs());
  return file.loaded ? file.data : undefined;
}

/**
 * The list a subject filter is resolved against, from the journal file. Without
 * it, the filters send subject codes unchecked.
 */
export async function subjectsFor(
  subject: readonly string[] | undefined,
  call: IndexCall,
): Promise<SubjectIndex | undefined> {
  return subject && (await readJournalFile(call))?.subjects;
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
