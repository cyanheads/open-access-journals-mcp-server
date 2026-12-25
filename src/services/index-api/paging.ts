/**
 * @fileoverview How a search is ordered and continued: the queries each sort
 * runs, the positions a cursor can hold, and the URLs they produce.
 * @module services/index-api/paging
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { QueryClause, SearchTarget, TextCondition } from './query-text.js';

/** The most rows the upstream returns for one request. */
export const PAGE_SIZE = 50;
/** Rows one query can reach. A page starting at or past this one is refused. */
export const WINDOW_ROWS = 1_000;
/** The longest URL the upstream accepts. */
export const MAX_URL_CHARS = 4_097;

const API_ROOT = 'https://doaj.org/api/v4/search';

/** Matches every record, for a search with no condition. */
const ANY_RECORD = 'created_date:[1990-01-01 TO 2100-01-01]';
/** Later than any record, so a bound at this instant leaves nothing out. */
const AFTER_EVERY_RECORD = '2100-01-01T00:00:00Z';

export interface SearchQuery {
  /** Conditions other than the caller's text. All must hold. */
  clauses: readonly QueryClause[];
  text?: TextCondition | undefined;
}

export type SortName = 'added_newest' | 'best_match' | 'fastest' | 'id' | 'newest';

/**
 * What a position is measured in: the time a record was added, its ID, or an
 * offset. An offset reaches only the first {@link WINDOW_ROWS} rows.
 */
type PositionKind = 'added' | 'id' | 'offset';

const SORTS = {
  added_newest: { kind: 'added', upstreamSort: 'created_date:desc' },
  best_match: { kind: 'added', upstreamSort: 'created_date:desc' },
  fastest: { kind: 'offset', upstreamSort: 'bibjson.publication_time_weeks:asc' },
  id: { kind: 'id', upstreamSort: 'id.exact:asc' },
  newest: { kind: 'offset', upstreamSort: 'index.date:desc' },
} as const satisfies Record<SortName, { kind: PositionKind; upstreamSort: string }>;

export interface SearchPlan<T extends SearchTarget = SearchTarget> {
  /** The whole search as one query, without the clauses that page or order it. */
  indexQuery: string;
  kind: PositionKind;
  query: SearchQuery;
  /** Queries read one after another. Together they match what `indexQuery` does, each record once. */
  segments: readonly string[];
  target: T;
  upstreamSort: string;
}

/** `best_match` without text has nothing to put first, so it reads as `added_newest`. */
export function planSearch<T extends SearchTarget>(
  target: T,
  query: SearchQuery,
  sort: SortName,
): SearchPlan<T> {
  const { clauses, text } = query;
  const all = (...first: string[]) =>
    [...first, ...clauses.map(({ clause }) => clause)].join(' AND ') || ANY_RECORD;
  const indexQuery = text ? all(text.anywhere) : all();
  return {
    ...SORTS[sort],
    indexQuery,
    query,
    segments:
      sort === 'best_match' && text
        ? [all(text.inTitle), `${indexQuery} AND NOT (${text.titleTerms})`]
        : [indexQuery],
    target,
  };
}

/** Where a search continues, as a cursor holds it. It counts upstream rows, never rows shown. */
export type Position =
  /** Segment, creation time of the last row consumed, and rows consumed at that instant. */
  | { b: string; k: number; s: number }
  /** ID of the last row consumed. */
  | { b: string }
  /** Rows consumed. */
  | { k: number };

const rowCount = z
  .number()
  .int()
  .nonnegative()
  .max(WINDOW_ROWS - 1);

/** As long as a creation time gets, with nanoseconds. */
const MAX_INSTANT_CHARS = 30;

const POSITION_SCHEMAS = {
  added: z.strictObject({
    // The format alone would take a fraction of any length into the query.
    b: z.iso.datetime().max(MAX_INSTANT_CHARS),
    k: rowCount,
    s: z.number().int().nonnegative(),
  }),
  id: z.strictObject({ b: z.string().regex(/^[0-9a-f]{32}$/) }),
  offset: z.strictObject({ k: rowCount }),
} satisfies Record<PositionKind, z.ZodType<Position>>;

/**
 * The positions a cursor for this plan can hold. One that parses is safe to put
 * into a query.
 */
export function positionSchema(plan: SearchPlan): z.ZodType<Position> {
  const schema: z.ZodType<Position> = POSITION_SCHEMAS[plan.kind];
  return schema.refine((position) => !('s' in position) || position.s < plan.segments.length);
}

/** A position with its parts named, `bound` absent before the first row of a segment. */
export interface Place {
  /** Creation time or ID of the last row consumed. */
  bound?: string;
  segment: number;
  /** Rows to pass over under `bound`. */
  skip: number;
}

export function toPlace(position: Position | undefined): Place {
  if (!position) return { segment: 0, skip: 0 };
  if ('s' in position) return { bound: position.b, segment: position.s, skip: position.k };
  if ('b' in position) return { bound: position.b, segment: 0, skip: 0 };
  return { segment: 0, skip: position.k };
}

export function toPosition({ kind }: SearchPlan, place: Place): Position {
  if (kind === 'offset') return { k: place.skip };
  const b = place.bound ?? AFTER_EVERY_RECORD;
  return kind === 'id' ? { b } : { b, k: place.skip, s: place.segment };
}

/** The place after one more upstream row. */
export function advance(
  { kind }: SearchPlan,
  place: Place,
  row: { created_date: string; id: string },
): Place {
  switch (kind) {
    case 'added':
      return row.created_date === place.bound
        ? { ...place, skip: place.skip + 1 }
        : { ...place, bound: row.created_date, skip: 1 };
    case 'id':
      return { ...place, bound: row.id };
    case 'offset':
      return { ...place, skip: place.skip + 1 };
    default:
      return kind satisfies never;
  }
}

/** One segment from a place on. The rows to skip are not part of the query. */
export function continuedQuery({ kind }: SearchPlan, segment: string, bound?: string): string {
  if (bound === undefined) return segment;
  const rest =
    kind === 'id' ? `id.exact:{"${bound}" TO "g"}` : `created_date:[1990-01-01 TO "${bound}"]`;
  return `${segment} AND ${rest}`;
}

export interface PageRequest {
  page: number;
  pageSize: number;
}

/**
 * The request that reads up to `want` rows from `offset` on, and the rows to
 * drop from its front. `maxPageSize` bounds the page size after adaptive halving.
 */
export function pageAt(
  offset: number,
  want: number,
  maxPageSize = PAGE_SIZE,
): PageRequest & { drop: number } {
  const cap = Math.max(1, Math.min(PAGE_SIZE, maxPageSize));
  if (want <= cap && offset % want === 0) {
    return { drop: 0, page: offset / want + 1, pageSize: want };
  }
  if (offset + want <= cap) return { drop: offset, page: 1, pageSize: offset + want };
  return {
    drop: offset % cap,
    page: Math.floor(offset / cap) + 1,
    pageSize: cap,
  };
}

export function searchUrl(
  target: SearchTarget,
  query: string,
  sort: string,
  { page, pageSize }: PageRequest,
): string {
  // An unpaired surrogate would make encodeURIComponent throw.
  const path = encodeURIComponent(query.toWellFormed());
  return `${API_ROOT}/${target}/${path}?page=${page}&pageSize=${pageSize}&sort=${sort}`;
}

/**
 * The last page a query can reach, whose URL is the longest of them. Halved
 * pages (`?page=1000&pageSize=1` and `?page=100&pageSize=10`) take 21 chars vs
 * 20 for `?page=20&pageSize=50`.
 */
export const LAST_PAGE: PageRequest = { page: WINDOW_ROWS, pageSize: 1 };

/**
 * Characters in the longest URL the plan can need, continuations included, so
 * that a search which runs on its first page also runs on every later one.
 */
export function longestUrlChars(plan: SearchPlan): number {
  const widest = { added: AFTER_EVERY_RECORD, id: 'f'.repeat(32), offset: undefined }[plan.kind];
  return Math.max(
    ...plan.segments.map(
      (segment) =>
        searchUrl(plan.target, continuedQuery(plan, segment, widest), plan.upstreamSort, LAST_PAGE)
          .length,
    ),
  );
}

/** Whether the upstream accepts every URL the plan can need. */
export function isSendable(plan: SearchPlan): boolean {
  return longestUrlChars(plan) <= MAX_URL_CHARS;
}

/**
 * The query with each text term and name only as given, and the distinct tool
 * inputs whose alternate spellings were dropped (text input first, then clause
 * inputs in order). `undefined` when nothing holds another spelling.
 */
export function asGiven(
  query: SearchQuery,
): { inputs: readonly string[]; query: SearchQuery } | undefined {
  const inputs: string[] = [];
  const addInput = (input: string) => {
    if (!inputs.includes(input)) inputs.push(input);
  };
  let text = query.text;
  if (text?.asGiven !== undefined) {
    addInput(text.input);
    text = text.asGiven;
  }
  const clauses = query.clauses.map((part) => {
    if (part.asGiven === undefined) return { clause: part.clause, input: part.input };
    addInput(part.input);
    return { clause: part.asGiven, input: part.input };
  });
  if (inputs.length === 0) return;
  return {
    inputs,
    query: { clauses, ...(text !== undefined && { text }) },
  };
}

export interface FittedPlan<T extends SearchTarget, Sort extends SortName> {
  /** Inputs whose terms or names are searched only as given. Absent when no spelling was given up. */
  asGivenInputs?: readonly string[];
  plan: SearchPlan<T>;
  sort: Sort | 'added_newest';
}

/**
 * Plans a search that its URL can hold. `best_match` states every term once more
 * than the other sorts, so it gives way first, to `added_newest`, the order it
 * has within its two groups. Alternate spellings go next, because without them
 * the search finds less. When nothing fits, the plan is the shortest one, for
 * the service to turn down.
 */
export function planToFit<T extends SearchTarget, Sort extends SortName>(
  target: T,
  query: SearchQuery,
  sort: Sort,
): FittedPlan<T, Sort> {
  const sorts: (Sort | 'added_newest')[] = sort === 'best_match' ? [sort, 'added_newest'] : [sort];
  const given = asGiven(query);
  const wordings = [
    { query },
    ...(given ? [{ asGivenInputs: given.inputs, query: given.query }] : []),
  ];
  const plans = wordings.flatMap(({ query: wording, ...gaveUp }) =>
    sorts.map(
      (order): FittedPlan<T, Sort> => ({
        ...gaveUp,
        plan: planSearch(target, wording, order),
        sort: order,
      }),
    ),
  );
  return plans.find(({ plan }) => isSendable(plan)) ?? (plans.at(-1) as FittedPlan<T, Sort>);
}

/** The tool input that adds the most characters to the query. */
export function longestInput({ clauses, text }: SearchQuery): string | undefined {
  const parts = clauses.map(({ clause, input }) => ({
    chars: encodeURIComponent(clause.toWellFormed()).length,
    input,
  }));
  if (text) parts.push({ chars: encodeURIComponent(text.anywhere).length, input: text.input });
  return parts.sort((a, b) => b.chars - a.chars)[0]?.input;
}
