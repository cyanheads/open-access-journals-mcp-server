/**
 * @fileoverview Finds the journals behind a topic's newest articles: samples the
 * articles, groups them by journal, and keeps the journals that meet the
 * filters. Reading is apart from the grouping, joining, and ordering, which are
 * pure.
 * @module services/journals/venues
 */

import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { callDeadline } from '@/services/http/deadline.js';
import type { TtlCache } from '@/services/http/ttl-cache.js';
import { packKeys } from '@/services/index-api/batches.js';
import type { IndexCall, IndexService, KeyLookup } from '@/services/index-api/index-service.js';
import {
  type ArticleRow,
  type JournalRow,
  toArticleRow,
  toJournalRow,
} from '@/services/index-api/mappers.js';
import { longestInput, planSearch, type SearchQuery } from '@/services/index-api/paging.js';
import type { QueryClause } from '@/services/index-api/query-text.js';
import type { JournalRecord } from '@/services/index-api/records.js';
import type { PolicyFilters } from './filters.js';
import { normalizeIssn } from './identifiers.js';
import type { SampledJournal, VenueExample, VenueSample } from './venue-sample.js';
import { countryName, languageName } from './vocabulary.js';

/** Sampling ends this long into the call, so that the journal lookup keeps the rest. */
const SAMPLING_BUDGET_MS = 30_000;

/**
 * ISSNs that must fit into a URL beside the filters. 1,000 articles name about
 * 430 ISSNs, and the lookup has time for some 30 requests. With much less room
 * it could never finish, and the caller would be told to repeat the call instead
 * of to shorten a filter.
 */
const ISSNS_BESIDE_FILTERS = 20;

const EXAMPLES_KEPT = 2;

export interface VenueRequest {
  filters: Pick<PolicyFilters, 'clauses' | 'liveRowFits'>;
  /** The most articles to read. */
  sample: number;
  /** What the articles must match. */
  topic: SearchQuery;
}

export interface VenueServices {
  index: IndexService;
  now: () => number;
  samples: TtlCache<VenueSample>;
}

/** A journal that meets the filters, with its share of the sample. */
export interface Venue {
  articles: number;
  /** Its two newest articles in the sample, or the only one. */
  examples: VenueExample[];
  journal: JournalRow;
  /** As in `SampledJournal`. */
  newest?: string;
}

interface SampleRead extends VenueSample {
  /** The sample was kept from an earlier call. */
  cached: boolean;
  /** Time ran out before `sample` articles were read. */
  cutShort: boolean;
}

export interface VenueSearch extends Omit<SampleRead, 'journals'> {
  /** Journals in the sample, before the filters. */
  journalsSeen: number;
  /** Every journal that fits, in order. */
  venues: Venue[];
}

/**
 * Finds every venue in the sample. A sample is kept for later calls only when it
 * was read in full.
 * @throws `query_too_long` before any request when the filters leave no room for
 * the ISSNs, and the lookup's own error when any part of it failed
 */
export async function findVenues(
  { filters, sample, topic }: VenueRequest,
  services: VenueServices,
  call: IndexCall,
): Promise<VenueSearch> {
  const clauses = [...filters.clauses, stillPublishing(services.now())];
  assertRoomForIssns(clauses);
  const { journals, ...read } = await readSample(topic, sample, services, call);
  const { failure, found } = await services.index.findJournalsByIssn(
    journals.flatMap(({ issns }) => issns),
    call,
    { clauses },
  );
  // A journal that went unread would look like one that fails the filters.
  if (failure) throw failure;
  return {
    ...read,
    journalsSeen: journals.length,
    venues: joinVenues(journals, found, filters.liveRowFits),
  };
}

async function readSample(
  topic: SearchQuery,
  sample: number,
  { index, now, samples }: VenueServices,
  { ctx }: IndexCall,
): Promise<SampleRead> {
  const key = `${sample} ${planSearch('articles', topic, 'newest').indexQuery}`;
  const kept = samples.get(key);
  if (kept) return { ...kept, cached: true, cutShort: false };
  const deadline = callDeadline(ctx, now, SAMPLING_BUDGET_MS);
  const { cutShort, records, total } = await index.sampleArticles(topic, sample, { ctx, deadline });
  const read: VenueSample = {
    journals: groupByJournal(records.map((record) => toArticleRow(record))),
    matchingTotal: total,
    sampled: records.length,
  };
  if (!cutShort) samples.set(key, read);
  return { ...read, cached: false, cutShort };
}

/** Leaves out journals that have stopped. One with a later end date still takes papers. */
function stillPublishing(now: number): QueryClause {
  const today = new Date(now).toISOString().slice(0, 10);
  return {
    clause: `NOT bibjson.discontinued_date:[1900-01-01 TO ${today}]`,
    // No caller sees this name: the clause is too short to be a query's longest part.
    input: 'discontinued_on',
  };
}

function assertRoomForIssns(clauses: readonly QueryClause[]): void {
  const batches = packKeys(
    {
      always: [],
      clauses: clauses.map(({ clause }) => clause),
      field: 'index.issn.exact',
      target: 'journals',
    },
    Array.from({ length: ISSNS_BESIDE_FILTERS }, () => '0000-0000'),
  );
  if (batches?.length === 1) return;
  const input = longestInput({ clauses });
  throw validationError(
    `The filters are longer than DOAJ accepts. Their longest part comes from ${input}.`,
    { input, reason: 'query_too_long' },
  );
}

/**
 * Groups a sample by journal, the journal of the newest article first. An
 * article with no valid ISSN is in no group, because nothing ties it to a
 * journal record.
 * @param articles newest first
 */
export function groupByJournal(articles: readonly ArticleRow[]): SampledJournal[] {
  const placed = articles.map((article, position) => ({
    article,
    issns: article.journal.issns.flatMap((issn) => normalizeIssn(issn) ?? []),
    position,
  }));
  return linkedByIssn(placed).map((members) => ({
    articles: members.length,
    examples: members.slice(0, EXAMPLES_KEPT).map(({ article, position }) => ({
      article: toExample(article),
      position,
    })),
    issns: [...new Set(members.flatMap(({ issns }) => issns))],
    ...latest(members.map(({ article }) => publishedIn(article))),
  }));
}

/**
 * Joins journal records to the groups they share an ISSN with, and orders the
 * result: most sampled articles first, then the newest article, then title.
 *
 * A record can hold two ISSNs that no article gave together, so it can also show
 * that two groups are one journal. Groups without a record are left out. The
 * index lists a few journals twice, under the same ISSNs, and one of the two
 * records then stands for both.
 * @param found records by each ISSN they were asked for and hold
 * @param fits a condition the index can't test
 */
export function joinVenues(
  journals: readonly SampledJournal[],
  found: KeyLookup<JournalRecord>['found'],
  fits: PolicyFilters['liveRowFits'],
): Venue[] {
  const records = new Map<string, { issns: string[]; record: JournalRecord }>();
  for (const [issn, holders] of found) {
    for (const record of holders) {
      const held = records.get(record.id);
      if (held) held.issns.push(issn);
      else records.set(record.id, { issns: [issn], record });
    }
  }
  const listed = [...records.values()]
    .map(({ issns, record }) => ({
      issns,
      row: toJournalRow(record, { countryName, languageName }),
    }))
    .filter(({ row }) => fits?.(row) ?? true);

  return linkedByIssn<{ issns: readonly string[]; row?: JournalRow; share?: SampledJournal }>([
    ...journals.map((share) => ({ issns: share.issns, share })),
    ...listed,
  ])
    .flatMap((members) => {
      const row = members.find((member) => member.row)?.row;
      return row
        ? toVenue(
            row,
            members.flatMap(({ share }) => share ?? []),
          )
        : [];
    })
    .sort(byStanding);
}

function toVenue(journal: JournalRow, shares: readonly SampledJournal[]): Venue {
  return {
    articles: shares.reduce((sum, { articles }) => sum + articles, 0),
    examples: shares
      .flatMap(({ examples }) => examples)
      .sort((a, b) => a.position - b.position)
      .slice(0, EXAMPLES_KEPT)
      .map(({ article }) => article),
    journal,
    ...latest(shares.map(({ newest }) => newest)),
  };
}

function byStanding(a: Venue, b: Venue): number {
  return (
    b.articles - a.articles ||
    compareText(b.newest ?? '', a.newest ?? '') ||
    a.journal.title.localeCompare(b.journal.title, 'en')
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Splits items into those linked by shared ISSNs, directly or through other
 * items. Groups and their members keep the order of `items`. An item without an
 * ISSN is left out.
 */
function linkedByIssn<T extends { issns: readonly string[] }>(items: readonly T[]): T[][] {
  const parents = new Map<string, string>();
  const rootOf = (issn: string) => {
    let at = issn;
    for (let up = parents.get(at); up !== undefined && up !== at; up = parents.get(at)) at = up;
    return at;
  };
  for (const { issns } of items) {
    const [first, ...others] = issns;
    if (first === undefined) continue;
    for (const issn of others) parents.set(rootOf(issn), rootOf(first));
  }
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const [first] = item.issns;
    if (first === undefined) continue;
    const root = rootOf(first);
    const group = groups.get(root);
    if (group) group.push(item);
    else groups.set(root, [item]);
  }
  return [...groups.values()];
}

function toExample({ doi, record_url, title, year }: ArticleRow): VenueExample {
  return {
    record_url,
    ...(title !== undefined && { title }),
    ...(year !== undefined && { year }),
    ...(doi !== undefined && { doi }),
  };
}

/** `YYYY-MM`, or `YYYY` without a month. Such text sorts by date. */
function publishedIn({ month, year }: ArticleRow): string | undefined {
  if (year === undefined) return;
  return month === undefined ? String(year) : `${year}-${String(month).padStart(2, '0')}`;
}

function latest(dates: readonly (string | undefined)[]): { newest?: string } {
  const newest = dates
    .filter((date) => date !== undefined)
    .sort()
    .at(-1);
  return newest === undefined ? {} : { newest };
}
