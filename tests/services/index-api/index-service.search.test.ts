/**
 * @fileoverview Paging through a search. A simulated index reads the queries it
 * is sent, so a page is right only when the query, the bounds, and the rows
 * skipped are all right.
 * @module tests/services/index-api/index-service.search.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createIndexService,
  type IndexService,
  type PageOptions,
  type ResultPage,
} from '@/services/index-api/index-service.js';
import {
  type Position,
  planSearch,
  positionSchema,
  type SearchPlan,
  type SortName,
} from '@/services/index-api/paging.js';
import {
  parseQueryText,
  type SearchTarget,
  textCondition,
} from '@/services/index-api/query-text.js';
import type { JournalRecord } from '@/services/index-api/records.js';
import { resolveArticleFilters } from '@/services/journals/filters.js';
import { startCall } from '../../helpers/call-context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import {
  fixtureJson,
  fixtureRecord,
  type RawRecord,
  type SearchAnswer,
} from '../../helpers/fixtures.js';
import { serveWeighted } from '../../helpers/oversized.js';
import { type SimulatedIndex, simulateIndex, sparseRecord } from '../../helpers/simulated-index.js';
import { hostRoute, inTurn, useUpstream } from '../../helpers/upstream.js';

const clock = useFakeClock();
const upstream = useUpstream();

let service: IndexService;
beforeEach(() => {
  service = createIndexService({ fetch: globalThis.fetch, now: clock.now });
});
afterEach(() => service.dispose());

function serve(records: readonly RawRecord[]): SimulatedIndex {
  const index = simulateIndex(records);
  upstream.route(hostRoute('doaj.org', index.respond));
  return index;
}

function planFor<T extends SearchTarget>(target: T, sort: SortName, text?: string): SearchPlan<T> {
  const parsed = text === undefined ? undefined : parseQueryText(text);
  return planSearch(
    target,
    { clauses: [], text: parsed && textCondition(parsed, target, 'query') },
    sort,
  );
}

type JournalPage = ResultPage<JournalRecord>;

const readPage = (
  plan: SearchPlan<'journals'>,
  options: PageOptions<JournalRecord>,
): Promise<JournalPage> => clock.settle(service.search(plan, options, startCall()));

/** Reads page after page, passing each position through JSON as a cursor does. */
async function walk(
  plan: SearchPlan<'journals'>,
  { check, from: start, limit }: PageOptions<JournalRecord>,
  betweenPages?: (page: number) => void,
): Promise<JournalPage[]> {
  const pages: JournalPage[] = [];
  let from = start;
  do {
    const page = await readPage(plan, { check, from, limit });
    pages.push(page);
    from = page.next && {
      position: positionSchema(plan).parse(JSON.parse(JSON.stringify(page.next))),
      total: from?.total ?? page.total,
    };
    betweenPages?.(pages.length);
    if (pages.length > 100) throw new Error('The walk does not end.');
  } while (from);
  return pages;
}

const idsOf = (records: readonly { id: string }[]) => records.map(({ id }) => id);
const idsIn = (pages: readonly JournalPage[]) => pages.flatMap(({ records }) => idsOf(records));

const second = (index: number) =>
  new Date(Date.parse('2020-01-01T00:00:00Z') + index * 1_000).toISOString().replace('.000', '');

/**
 * Journals that all match `rice`: every third one in its title, the others in a
 * keyword. They come in runs of 1, 4, and 9 added at the same instant.
 */
function riceJournals(count: number): RawRecord[] {
  const runs = [1, 4, 9];
  const instants: string[] = [];
  for (let run = 0; instants.length < count; run++) {
    for (let left = runs[run % runs.length] ?? 1; left > 0; left--) instants.push(second(run));
  }
  return Array.from({ length: count }, (_, index) =>
    sparseRecord(
      index,
      {
        keywords: ['rice'],
        publication_time_weeks: index % 7,
        title: index % 3 === 0 ? `Rice ${index}` : `Journal ${index}`,
      },
      instants[index],
    ),
  );
}

/** Newest first, records of one instant in the order the index holds them. */
const newestFirst = (records: readonly RawRecord[]) =>
  [...records].sort((a, b) => Date.parse(b.created_date) - Date.parse(a.created_date));
const titleHas = (word: string) => (record: RawRecord) =>
  String(record.bibjson.title).toLowerCase().includes(word);

/** The whole list in each order, worked out from the records alone. */
const inOrder: Record<
  Exclude<SortName, 'newest'>,
  (records: readonly RawRecord[]) => RawRecord[]
> = {
  added_newest: newestFirst,
  best_match: (records) => {
    const isFirst = titleHas('rice');
    return [
      ...newestFirst(records.filter(isFirst)),
      ...newestFirst(records.filter((record) => !isFirst(record))),
    ];
  },
  fastest: (records) =>
    [...records].sort(
      (a, b) => Number(a.bibjson.publication_time_weeks) - Number(b.bibjson.publication_time_weeks),
    ),
  id: (records) => [...records].sort((a, b) => (a.id < b.id ? -1 : 1)),
};

/** The position the cursor holds once these rows, the first of the list, were consumed. */
function positionAfter(
  sort: 'added_newest' | 'best_match' | 'id',
  consumed: readonly RawRecord[],
): Position {
  const last = consumed.at(-1);
  if (!last) throw new Error('No row was consumed.');
  if (sort === 'id') return { b: last.id };
  const half = (record: RawRecord) => (sort === 'best_match' && !titleHas('rice')(record) ? 1 : 0);
  const atThatInstant = consumed.filter(
    (record) => record.created_date === last.created_date && half(record) === half(last),
  );
  return { b: last.created_date, k: atThatInstant.length, s: half(last) };
}

describe('walking a whole list', () => {
  describe.each(['best_match', 'added_newest', 'id', 'fastest'] as const)('in %s order', (sort) => {
    it.each([
      { count: 28, limit: 1 },
      { count: 150, limit: 7 },
      { count: 260, limit: 50 },
    ])('returns each of $count records once, $limit at a time', async ({ count, limit }) => {
      const records = riceJournals(count);
      serve(records);
      const pages = await walk(planFor('journals', sort, 'rice'), { limit });
      expect(idsIn(pages)).toEqual(idsOf(inOrder[sort](records)));
      expect(pages).toHaveLength(Math.ceil(count / limit));
      for (const page of pages.slice(0, -1)) {
        expect(page).toMatchObject({ stopped: 'full', total: count, totalIsUpperBound: false });
        expect(page.records).toHaveLength(limit);
      }
      expect(pages.at(-1)).toMatchObject({ stopped: 'end', total: count });
      expect(pages.at(-1)).not.toHaveProperty('next');
    });
  });

  it.each(['best_match', 'added_newest', 'id'] as const)(
    'reaches past the first 1,000 records in %s order',
    async (sort) => {
      const records = riceJournals(1_060);
      serve(records);
      const ordered = inOrder[sort](records);
      const pages = await walk(planFor('journals', sort, 'rice'), {
        from: { position: positionAfter(sort, ordered.slice(0, 950)), total: 1_060 },
        limit: 50,
      });
      expect(idsIn(pages)).toEqual(idsOf(ordered.slice(950)));
      expect(pages.at(-1)?.stopped).toBe('end');
    },
  );

  it('goes on in the same order when the page size changes between pages', async () => {
    const records = riceJournals(90);
    serve(records);
    const plan = planFor('journals', 'best_match', 'rice');
    const read: string[] = [];
    let from: { position: Position; total: number } | undefined;
    for (const limit of [3, 50, 1, 20, 50]) {
      const page = await readPage(plan, { from, limit });
      read.push(...idsOf(page.records));
      from = page.next && { position: page.next, total: 90 };
    }
    expect(read).toEqual(idsOf(inOrder.best_match(records)));
    expect(from).toBeUndefined();
  });

  it('neither repeats nor skips a record when new ones are added between pages', async () => {
    const records = riceJournals(60);
    const index = serve(records);
    const pages = await walk(planFor('journals', 'best_match', 'rice'), { limit: 7 }, (page) => {
      const later = `2026-12-22T12:00:${String(page).padStart(2, '0')}Z`;
      index.records.push(sparseRecord(`new-${page}`, { title: 'Rice news' }, later));
      index.records.push(sparseRecord(`also-${page}`, { keywords: ['rice'] }, later));
    });
    const read = idsIn(pages);
    expect(new Set(read).size).toBe(read.length);
    expect(read.filter((id) => records.some((record) => record.id === id))).toEqual(
      idsOf(inOrder.best_match(records)),
    );
  });
});

describe('best_match', () => {
  /** `inTitle` title matches, newest first, then `elsewhere` others. */
  const halves = (inTitle: number, elsewhere: number) => [
    ...Array.from({ length: inTitle }, (_, index) =>
      sparseRecord(`title-${index}`, { title: 'Rice' }, second(100 - index)),
    ),
    ...Array.from({ length: elsewhere }, (_, index) =>
      sparseRecord(`other-${index}`, { keywords: ['rice'] }, second(900 - index)),
    ),
  ];
  const plan = planFor('journals', 'best_match', 'rice');

  it('spans both halves in one page, and continues inside the second', async () => {
    const records = halves(3, 9);
    serve(records);
    const page = await readPage(plan, { limit: 7 });
    expect(idsOf(page.records)).toEqual(idsOf(records.slice(0, 7)));
    expect(page).toMatchObject({
      next: { b: second(897), k: 1, s: 1 },
      stopped: 'full',
      total: 12,
    });
  });

  it('continues at the start of the second half when a page ends with the first', async () => {
    serve(halves(7, 2));
    const page = await readPage(plan, { limit: 7 });
    expect(page).toMatchObject({
      next: { b: '2100-01-01T00:00:00Z', k: 0, s: 1 },
      stopped: 'full',
      total: 9,
    });
  });

  it('has no next page when the first half fills one and the second is empty', async () => {
    serve(halves(7, 0));
    const page = await readPage(plan, { limit: 7 });
    expect(page).toMatchObject({ stopped: 'end', total: 7 });
    expect(page.records).toHaveLength(7);
    expect(page).not.toHaveProperty('next');
  });

  it('knows a later page that ends with the first half has no next page either', async () => {
    serve(halves(9, 0));
    const pages = await walk(plan, { limit: 3 });
    expect(pages.map(({ stopped }) => stopped)).toEqual(['full', 'full', 'end']);
  });

  it('reads both halves for the first page, so the total is exact', async () => {
    const index = serve(halves(40, 60));
    expect((await readPage(plan, { limit: 5 })).total).toBe(100);
    expect(index.seen).toHaveLength(2);
  });

  it('keeps out of both halves a record with an excluded term in any field', async () => {
    const records = [
      sparseRecord('a', { title: 'Rice' }, second(5)),
      sparseRecord('b', { keywords: ['corn'], title: 'Rice' }, second(4)),
      sparseRecord('c', { keywords: ['rice', 'corn'] }, second(3)),
      sparseRecord('d', { keywords: ['rice'] }, second(2)),
      sparseRecord('e', { keywords: ['rice'], subject: [{ term: 'Corn crops' }] }, second(1)),
    ];
    serve(records);
    const page = await readPage(planFor('journals', 'best_match', 'rice NOT corn'), { limit: 10 });
    expect(idsOf(page.records)).toEqual(idsOf([records[0], records[3]] as RawRecord[]));
    expect(page.total).toBe(2);
  });

  it('counts a title match only when every term is in the title', async () => {
    const records = [
      sparseRecord('split', { keywords: ['blast'], title: 'Rice' }, second(9)),
      sparseRecord('whole', { title: 'Blast of rice' }, second(1)),
      sparseRecord('either', { title: 'Blight in rice' }, second(5)),
    ];
    serve(records);
    const page = await readPage(planFor('journals', 'best_match', 'rice blast OR blight'), {
      limit: 10,
    });
    expect(idsOf(page.records)).toEqual(idsOf([records[2], records[1], records[0]] as RawRecord[]));
  });

  it('cancels the other half when one fails', async () => {
    upstream.route(hostRoute('doaj.org', () => new Response('', { status: 403 })));
    await expect(readPage(plan, { limit: 5 })).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
    await clock.advance(5_000);
    expect(upstream.calls).toHaveLength(1);
  });
});

describe('where a page stops', () => {
  it('stops at the end of an empty list', async () => {
    serve([]);
    const page = await readPage(planFor('journals', 'added_newest'), { limit: 10 });
    expect(page).toStrictEqual({
      records: [],
      rowsRead: 0,
      stopped: 'end',
      total: 0,
      totalIsUpperBound: false,
    });
  });

  it('offers no next page when the limit is exactly the size of the list', async () => {
    serve(riceJournals(10));
    const page = await readPage(planFor('journals', 'id'), { limit: 10 });
    expect(page).toMatchObject({ rowsRead: 10, stopped: 'end', total: 10 });
    expect(page).not.toHaveProperty('next');
  });

  it('offers a next page when one more row is known', async () => {
    serve(riceJournals(11));
    const page = await readPage(planFor('journals', 'fastest'), { limit: 10 });
    expect(page).toMatchObject({ next: { k: 10 }, rowsRead: 10, stopped: 'full', total: 11 });
  });

  it('stops at the window under an offset order, and says so', async () => {
    const records = riceJournals(1_020);
    serve(records);
    const pages = await walk(planFor('journals', 'fastest', 'rice'), {
      from: { position: { k: 900 }, total: 1_020 },
      limit: 50,
    });
    expect(idsIn(pages)).toEqual(idsOf(inOrder.fastest(records).slice(900, 1_000)));
    expect(pages.map(({ stopped }) => stopped)).toEqual(['full', 'window']);
    expect(pages.at(-1)?.total).toBe(1_020);
    expect(pages.at(-1)).not.toHaveProperty('next');
  });

  it('reads the last rows inside the window when a page would cross it', async () => {
    const records = riceJournals(1_020);
    serve(records);
    const page = await readPage(planFor('journals', 'fastest', 'rice'), {
      from: { position: { k: 990 }, total: 1_020 },
      limit: 50,
    });
    expect(idsOf(page.records)).toEqual(idsOf(inOrder.fastest(records).slice(990, 1_000)));
    expect(page.stopped).toBe('window');
    expect(page).not.toHaveProperty('next');
  });

  it('ends, not at the window, when the list has exactly 1,000 records', async () => {
    serve(riceJournals(1_000));
    const page = await readPage(planFor('journals', 'fastest', 'rice'), {
      from: { position: { k: 950 }, total: 1_000 },
      limit: 50,
    });
    expect(page).toMatchObject({ rowsRead: 50, stopped: 'end' });
  });

  it('stops at the window when more than 1,000 records share one creation time', async () => {
    const records = Array.from({ length: 1_010 }, (_, index) => sparseRecord(index));
    serve(records);
    const pages = await walk(planFor('journals', 'added_newest'), {
      from: { position: { b: '2020-01-01T00:00:00Z', k: 940, s: 0 }, total: 1_010 },
      limit: 50,
    });
    expect(idsIn(pages)).toEqual(idsOf(records.slice(940, 1_000)));
    expect(pages.at(-1)?.stopped).toBe('window');
  });

  it('fails when the index sends an empty page in the middle of a list', async () => {
    upstream.route(hostRoute('doaj.org', () => Response.json({ results: [], total: 9 })));
    await expect(readPage(planFor('journals', 'id'), { limit: 5 })).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('ends when records were removed since the cursor was made', async () => {
    serve(riceJournals(3));
    const page = await readPage(planFor('journals', 'fastest'), {
      from: { position: { k: 5 }, total: 8 },
      limit: 5,
    });
    expect(page).toMatchObject({ records: [], stopped: 'end', total: 8 });
  });

  it('keeps the total of the first page on later ones', async () => {
    const index = serve(riceJournals(20));
    const pages = await walk(planFor('journals', 'id'), { limit: 8 }, () => {
      index.records.push(sparseRecord(`late-${index.records.length}`));
    });
    expect(new Set(pages.map(({ total }) => total))).toEqual(new Set([20]));
  });
});

describe('rows the caller also checks', () => {
  /** True of one record in five. */
  const check = ({ bibjson }: JournalRecord) => (bibjson.publication_time_weeks ?? 9) < 1;
  const withWeeks = (count: number, weeks: (index: number) => number) =>
    Array.from({ length: count }, (_, index) =>
      sparseRecord(index, { publication_time_weeks: weeks(index) }, second(count - index)),
    );
  const plan = planFor('journals', 'added_newest');

  it.each([1, 7, 50])('returns each row that passes once, %i at a time', async (limit) => {
    const records = withWeeks(230, (index) => index % 5);
    serve(records);
    const pages = await walk(plan, { check, limit });
    expect(idsIn(pages)).toEqual(idsOf(records.filter((_, index) => index % 5 === 0)));
    for (const page of pages.slice(0, -1)) expect(page.records).toHaveLength(limit);
  });

  it('resumes after the last upstream row consumed, not the last row shown', async () => {
    serve(withWeeks(30, (index) => (index === 0 || index >= 20 ? 0 : 5)));
    const page = await readPage(plan, { check, limit: 1 });
    // Rows 1 to 19 were read and turned down; row 20 is the next one to pass.
    expect(page).toMatchObject({ next: { b: second(11), k: 1, s: 0 }, rowsRead: 20 });
  });

  it('reads eight upstream pages at most, then offers to continue', async () => {
    const index = serve(withWeeks(500, () => 5));
    const page = await readPage(plan, { check, limit: 10 });
    expect(page).toMatchObject({
      next: { b: second(101), k: 1, s: 0 },
      records: [],
      rowsRead: 400,
      stopped: 'read_limit',
      total: 500,
      totalIsUpperBound: true,
    });
    expect(index.seen).toHaveLength(8);
  });

  it('counts both halves of best_match toward the eight pages', async () => {
    const index = serve(riceJournals(900));
    const page = await readPage(planFor('journals', 'best_match', 'rice'), {
      check: () => false,
      limit: 10,
    });
    expect(page.stopped).toBe('read_limit');
    expect(index.seen).toHaveLength(8);
  });

  it('finds what lies past the read limit on a later page', async () => {
    const records = withWeeks(900, (index) => (index >= 890 ? 0 : 5));
    serve(records);
    const pages = await walk(plan, { check, limit: 10 });
    expect(pages.map(({ stopped }) => stopped)).toEqual(['read_limit', 'read_limit', 'end']);
    expect(idsIn(pages)).toEqual(idsOf(records.slice(890)));
  });

  it('gives an exact total when one call read the whole list', async () => {
    serve(withWeeks(60, (index) => index % 5));
    expect(await readPage(plan, { check, limit: 50 })).toMatchObject({
      rowsRead: 60,
      stopped: 'end',
      total: 12,
      totalIsUpperBound: false,
    });
  });

  it('gives an upper bound when more rows pass than the page holds', async () => {
    serve(withWeeks(60, (index) => index % 5));
    expect(await readPage(plan, { check, limit: 5 })).toMatchObject({
      stopped: 'full',
      total: 60,
      totalIsUpperBound: true,
    });
  });

  it('gives an upper bound on the last page of several', async () => {
    serve(withWeeks(60, (index) => index % 5));
    const pages = await walk(plan, { check, limit: 7 });
    expect(pages.at(-1)).toMatchObject({ stopped: 'end', total: 60, totalIsUpperBound: true });
  });

  it('offers no next page when the rows left all fail', async () => {
    serve(withWeeks(40, (index) => (index < 5 ? 0 : 5)));
    const page = await readPage(plan, { check, limit: 5 });
    expect(page).toMatchObject({ rowsRead: 40, stopped: 'end', total: 5 });
    expect(page).not.toHaveProperty('next');
  });

  it('calls a page full, not cut, when the read limit ends the look for one more row', async () => {
    const index = serve(withWeeks(500, (row) => (row < 5 ? 0 : 5)));
    const page = await readPage(plan, { check, limit: 5 });
    expect(page).toMatchObject({ next: { b: second(101), k: 1, s: 0 }, stopped: 'full' });
    expect(page.records).toHaveLength(5);
    expect(index.seen).toHaveLength(8);
  });
});

describe('searching by ORCID iD', () => {
  it('finds articles whether the iD is stored as an https or an http URL', async () => {
    const { results } = fixtureJson<SearchAnswer>('index-api/article-search-orcid-two-forms.json');
    const other = fixtureRecord('index-api/article-search-topic-page.json');
    const index = serve([...results, other]);
    const { clauses } = resolveArticleFilters({ orcid: '0000-0002-1825-0097' }, undefined);
    const page = await clock.settle(
      service.search(planSearch('articles', { clauses }, 'newest'), { limit: 10 }, startCall()),
    );
    expect(idsOf(page.records)).toEqual(idsOf(results));
    expect(index.seen[0]?.query).toBe(
      'bibjson.author.orcid_id.exact:("https\\://orcid.org/0000-0002-1825-0097" OR "http\\://orcid.org/0000-0002-1825-0097")',
    );
  });
});

describe('the pages asked of the index', () => {
  it('asks for no more rows than it needs, and never for more than 50', async () => {
    const index = serve(riceJournals(130));
    await readPage(planFor('journals', 'id'), { limit: 120 });
    expect(index.seen.map(({ page, pageSize }) => [page, pageSize])).toEqual([
      [1, 50],
      [2, 50],
      [6, 20],
    ]);
    expect(new Set(index.seen.map(({ url }) => new URL(url).searchParams.get('pageSize')))).toEqual(
      new Set(['50', '20']),
    );
  });

  it('fetches aligned offset pages directly without re-fetching earlier rows', async () => {
    const index = serve(riceJournals(30));
    const plan = planFor('journals', 'fastest', 'rice');
    const first = await readPage(plan, { limit: 10 });
    expect(first.next).toEqual({ k: 10 });
    await readPage(plan, { from: { position: first.next!, total: first.total }, limit: 10 });
    expect(index.seen.map(({ page, pageSize }) => [page, pageSize])).toEqual([
      [1, 10],
      [2, 10],
    ]);
  });

  it('retries one page of a list without reading the others again', async () => {
    const index = simulateIndex(riceJournals(80));
    upstream.route(
      hostRoute(
        'doaj.org',
        inTurn(index.respond, () => new Response('', { status: 503 }), index.respond),
      ),
    );
    const page = await readPage(planFor('journals', 'id'), { limit: 80 });
    expect(new Set(idsOf(page.records)).size).toBe(80);
    expect(index.seen.map((request) => request.page)).toEqual([1, 2]);
  });
});

describe('adaptive page halving past the 16 MB body cap', () => {
  it('halves pageSize on overflow and keeps the reduced cap for the rest of the call', async () => {
    const records = riceJournals(15);
    // First 5 records are ~7.5 MB each (like García Márquez): size 10 and 5 overflow, size 2 fits.
    const heavy = new Set(idsOf(inOrder.added_newest(records).slice(0, 5)));
    const index = serveWeighted(upstream, records, (record) =>
      heavy.has(record.id) ? 7_500_000 : 2_000,
    );
    const page = await readPage(planFor('journals', 'added_newest', 'rice'), { limit: 10 });
    expect(idsOf(page.records)).toEqual(idsOf(inOrder.added_newest(records).slice(0, 10)));
    expect(page).toMatchObject({ stopped: 'full', total: 15 });
    expect(page.next).toBeDefined();
    // 10 (overflow) -> 5 (overflow) -> 2 (ok) -> 4 more pages of 2 = 7 requests total.
    expect(index.seen.map(({ page: p, pageSize }) => [p, pageSize])).toEqual([
      [1, 10],
      [1, 5],
      [1, 2],
      [2, 2],
      [3, 2],
      [4, 2],
      [5, 2],
    ]);
  });

  it.each(['added_newest', 'best_match', 'id', 'newest'] as const)(
    'walks across halved pages in %s order with no skips or duplicates',
    async (sort) => {
      const records = Array.from({ length: 24 }, (_, index) =>
        sparseRecord(
          index,
          {
            keywords: ['rice'],
            month: String(12 - (index % 12)),
            title: index % 3 === 0 ? `Rice ${index}` : `Journal ${index}`,
            year: String(2026 - Math.floor(index / 12)),
          },
          second(Math.floor(index / 3)),
        ),
      );
      // Every record weighs 6 MB: max 2 records fit under 16 MB.
      serveWeighted(upstream, records, () => 6_000_000);
      const plan = planFor('journals', sort, 'rice');
      const pages = await walk(plan, { limit: 7 });
      const read = idsIn(pages);
      expect(read).toHaveLength(24);
      expect(new Set(read).size).toBe(24);
      if (sort !== 'newest') {
        expect(read).toEqual(idsOf(inOrder[sort](records)));
      }
      expect(pages.at(-1)?.stopped).toBe('end');
      expect(pages.at(-1)).not.toHaveProperty('next');
    },
  );

  it('scopes CHECKED_PAGES to check !== undefined so halved unchecked pages fill limit', async () => {
    const records = riceJournals(25);
    // Every record weighs 7 MB -> halves to pageSize 2, requiring 10 successful pages to fill limit 20.
    const index = serveWeighted(upstream, records, () => 7_000_000);
    const page = await readPage(planFor('journals', 'id', 'rice'), { limit: 20 });
    expect(idsOf(page.records)).toEqual(idsOf(inOrder.id(records).slice(0, 20)));
    expect(page.stopped).toBe('full');
    expect(page.next).toBeDefined();
    expect(index.seen.length).toBeGreaterThan(8);
  });

  it('returns a partial page with stopped: deadline and a resumable cursor when time runs out after reading rows', async () => {
    const records = riceJournals(25);
    serveWeighted(upstream, records, () => 7_000_000);
    const plan = planFor('journals', 'id', 'rice');
    // Limit 20 halves 20 -> 10 -> 5 -> 2 (3 overflows + pages at 500 ms gap): budget 3,200 ms finishes a few pages then runs out.
    const first = await clock.settle(
      service.search(plan, { limit: 20 }, startCall({ budgetMs: 3_200 })),
    );
    expect(first.stopped).toBe('deadline');
    expect(first.records.length).toBeGreaterThan(0);
    expect(first.records.length).toBeLessThan(20);
    expect(first.next).toBeDefined();

    // Resuming from the partial page's cursor completes the list with zero skips or duplicates.
    if (!first.next) throw new Error('Expected next position.');
    const rest = await walk(plan, {
      from: { position: first.next, total: first.total },
      limit: 20,
    });
    expect([...idsOf(first.records), ...idsIn(rest)]).toEqual(idsOf(inOrder.id(records)));
  });

  it('fails with non-retryable record_too_large when a single record exceeds 16 MB', async () => {
    const records = riceJournals(5);
    const index = serveWeighted(upstream, records, () => 17_000_000);
    await expect(readPage(planFor('journals', 'id', 'rice'), { limit: 4 })).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'record_too_large', retryable: false },
    });
    // Halves 4 -> 2 -> 1 and fails once at pageSize 1 with no withRetry loop.
    expect(index.seen.map(({ pageSize }) => pageSize)).toEqual([4, 2, 1]);
  });
});
