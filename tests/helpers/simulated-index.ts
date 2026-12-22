/**
 * @fileoverview An index in memory that answers searches as the upstream does:
 * it reads the query it is sent, sorts by one key without a tiebreaker, and
 * keeps the documented limits on pages and URLs.
 * @module tests/helpers/simulated-index
 */

import { createHash } from 'node:crypto';
import { fixtureJson, type RawRecord } from './fixtures.js';
import { meets, readLucene } from './lucene.js';
import { htmlPage } from './upstream.js';

const URL_LIMIT = 4_097;
const PAGE_LIMIT = 50;
const REACHABLE_ROWS = 1_000;

interface CapturedError {
  body: unknown;
  status: number;
}

/** One request as the index read it. */
export interface SeenRequest {
  page: number;
  pageSize: number;
  query: string;
  sort: string;
  /** Milliseconds since the epoch. */
  startedAt: number;
  target: string;
  url: string;
}

interface SimulatedSearches {
  /** Answers a request. Pass it as a route's `respond`. */
  respond: (request: Request) => Response;
  readonly seen: SeenRequest[];
}

export interface SimulatedIndex extends SimulatedSearches {
  /** What is indexed. Records with one sort value keep this order. A test can add to it. */
  readonly records: RawRecord[];
}

/** Both kinds of record, each seen only by a search for its own kind. */
export interface SimulatedDirectory extends SimulatedSearches {
  /** As `SimulatedIndex.records`. */
  readonly articles: RawRecord[];
  /** As `SimulatedIndex.records`. */
  readonly journals: RawRecord[];
}

/** An index of one kind of record, whichever kind a search asks for. */
export function simulateIndex(records: readonly RawRecord[]): SimulatedIndex {
  const own = [...records];
  return { records: own, ...simulateSearches(() => own) };
}

/** An index of journals and articles, for code that searches both. */
export function simulateDirectory({
  articles = [],
  journals = [],
}: {
  articles?: readonly RawRecord[];
  journals?: readonly RawRecord[];
}): SimulatedDirectory {
  const own = { articles: [...articles], journals: [...journals] };
  return {
    ...own,
    ...simulateSearches((target) => (target === 'articles' ? own.articles : own.journals)),
  };
}

function simulateSearches(recordsFor: (target: string) => readonly RawRecord[]): SimulatedSearches {
  const errors =
    fixtureJson<Record<'past_the_window' | 'refused_query', CapturedError>>(
      'index-api/errors.json',
    );
  const refuse = ({ body, status }: CapturedError) => Response.json(body, { status });
  const seen: SeenRequest[] = [];
  return {
    respond: ({ url }) => {
      const { pathname, searchParams } = new URL(url);
      const [, target = '', path = ''] =
        /^\/api\/v4\/search\/(journals|articles)\/([^/]+)$/.exec(pathname) ?? [];
      const request: SeenRequest = {
        page: Number(searchParams.get('page')),
        pageSize: Math.min(PAGE_LIMIT, Number(searchParams.get('pageSize'))),
        query: decodeURIComponent(path),
        sort: searchParams.get('sort') ?? '',
        startedAt: Date.now(),
        target,
        url,
      };
      seen.push(request);
      if (url.length > URL_LIMIT) return htmlPage(400);
      const first = (request.page - 1) * request.pageSize;
      if (first >= REACHABLE_ROWS) return refuse(errors.past_the_window);
      const order = SORTS[request.sort];
      if (!order) return refuse(errors.refused_query);
      let query: ReturnType<typeof readLucene>;
      try {
        query = readLucene(request.query);
      } catch {
        return refuse(errors.refused_query);
      }
      const matches = recordsFor(target)
        .filter((record) => meets(query, (field) => valuesOf(record, field)))
        .sort(order);
      return Response.json({
        page: request.page,
        pageSize: request.pageSize,
        query: request.query,
        results: matches.slice(first, first + request.pageSize),
        total: matches.length,
      });
    },
    seen,
  };
}

type Order = (a: RawRecord, b: RawRecord) => number;

const by =
  (key: (record: RawRecord) => number | string, direction: 1 | -1): Order =>
  (a, b) => {
    const [left, right] = [key(a), key(b)];
    return left === right ? 0 : left < right ? -direction : direction;
  };

const SORTS: Record<string, Order> = {
  'bibjson.publication_time_weeks:asc': by(
    ({ bibjson }) => Number(bibjson.publication_time_weeks ?? Number.POSITIVE_INFINITY),
    1,
  ),
  'created_date:desc': by((record) => record.created_date, -1),
  'id.exact:asc': by((record) => record.id, 1),
  // A record without a date comes last.
  'index.date:desc': by((record) => publicationDate(record) ?? '', -1),
};

/** Fields the index derives, and any other as a path into the record. An unknown one has no value. */
function valuesOf(record: RawRecord, field: string): string[] {
  const at = (path: string) => leaves(record, path.split('.')).map(String);
  switch (field) {
    case 'id.exact':
      return [record.id];
    case 'index.classification':
      return at('bibjson.subject.term');
    case 'index.date': {
      const date = publicationDate(record);
      return date === undefined ? [] : [date];
    }
    case 'index.doi.exact':
      return leaves(record, ['bibjson', 'identifier'])
        .filter((identifier) => (identifier as { type?: string }).type === 'doi')
        .map((identifier) => String((identifier as { id?: string }).id).toLowerCase());
    case 'index.issn.exact':
      return [...at('bibjson.pissn'), ...at('bibjson.eissn'), ...at('bibjson.journal.issns')];
    case 'index.license.exact':
      return [...at('index.license'), ...at('bibjson.license.type')];
    case 'index.title':
      return [...at('bibjson.title'), ...at('bibjson.alternative_title')];
    default:
      return at(field.replace(/\.exact$/, ''));
  }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The first of an article's month, or of January when its month can't be read. */
function publicationDate({ bibjson }: RawRecord): string | undefined {
  const year = String(bibjson.year ?? '');
  if (!/^\d{4}$/.test(year)) return;
  const text = String(bibjson.month ?? '');
  const month = Number(text) || MONTHS.indexOf(text.slice(0, 3).toLowerCase()) + 1;
  return `${year}-${String(month >= 1 && month <= 12 ? month : 1).padStart(2, '0')}-01`;
}

function leaves(value: unknown, path: readonly string[]): unknown[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => leaves(item, path));
  const [key, ...rest] = path;
  if (key === undefined) return [value];
  return typeof value === 'object' && Object.hasOwn(value, key)
    ? leaves((value as Record<string, unknown>)[key], rest)
    : [];
}

/** An ID in the upstream's form. The IDs of 1, 2, 3 are in no particular order. */
export function recordId(seed: number | string): string {
  return createHash('md5').update(String(seed)).digest('hex');
}

/** The least the upstream can send for a record, plus `bibjson` fields. */
export function sparseRecord(
  seed: number | string,
  bibjson: Record<string, unknown> = {},
  createdDate = '2020-01-01T00:00:00Z',
): RawRecord {
  return {
    bibjson: { title: `Record ${seed}`, ...bibjson },
    created_date: createdDate,
    id: recordId(seed),
  };
}
