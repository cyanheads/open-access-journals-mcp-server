/**
 * @fileoverview `oajournals_search_journals` as a client meets it: which
 * journals come back and in what order, what `max_apc` keeps, what each empty or
 * partial answer says, and the same data on both surfaces. Only the network and
 * the clock are faked.
 * @module tests/mcp-server/tools/search-journals.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { findVenuesTool } from '@/mcp-server/tools/definitions/find-venues.tool.js';
import { searchJournalsTool } from '@/mcp-server/tools/definitions/search-journals.tool.js';
import { describeLiveTool } from '../../fixtures/search/live-tool-suite.js';
import {
  charging,
  onDay,
  RICH_JOURNAL,
  RICH_JOURNAL_ROW,
  SPARSE_JOURNAL,
  SPARSE_JOURNAL_ROW,
  SPARSE_JOURNAL_TEXT,
} from '../../fixtures/search/records.js';
import { fieldsOf, type ToolInput, useSearchTools } from '../../fixtures/search/tool-calls.js';
import { NO_APC_KEPT } from '../../fixtures/texts.js';
import type { RawRecord, SearchAnswer } from '../../helpers/fixtures.js';
import { type SimulatedDirectory, sparseRecord } from '../../helpers/simulated-index.js';
import { movedTo, readCursor } from '../../helpers/tool-call.js';

const tools = useSearchTools();
const search = (input: ToolInput) => tools.ask(searchJournalsTool, input);
const serve = (journals: readonly RawRecord[]) => tools.serve({ journals });
const titlesOf = ({ data }: Awaited<ReturnType<typeof search>>) =>
  data.journals.map(({ title }) => title);

const list = (count: number, one: (index: number) => RawRecord) =>
  Array.from({ length: count }, (_, index) => one(index));

const BEST_MATCH =
  'Journals with every term in the title first, then other matches; most recently added first in each group.';
const BROAD_RECORDS =
  'Journal records hold only a title, a few keywords, and broad subjects. For a specific topic call oajournals_find_venues.';

describe('what every live search promises', () => {
  describeLiveTool(tools, {
    listInput: 'publisher',
    optionalInputs: [
      'fees',
      'max_apc',
      'apc_currency',
      'subject',
      'country',
      'language',
      'license',
      'review_process',
      'max_weeks',
      'author_keeps_copyright',
      'preserved',
      'waiver',
      'publisher',
      'added_since',
      'sort',
      'limit',
    ],
    other: { input: { topic: 'reef' }, tool: findVenuesTool },
    textInput: 'query',
    tool: searchJournalsTool,
  });
});

describe('a journal', () => {
  it('has every field its record fills, on both surfaces', async () => {
    serve([RICH_JOURNAL]);
    const { data } = await search({ query: 'tidal' });
    expect(data).toEqual({
      filters_applied: {},
      index_query:
        '(index.title:"tidal" OR bibjson.keywords:"tidal" OR index.classification:"tidal")',
      journals: [RICH_JOURNAL_ROW],
      order_applied: BEST_MATCH,
      query_read_as: 'tidal',
      searched_at: '2026-12-22T12:00:00.000Z',
      total: 1,
      total_is_upper_bound: false,
    });
  });

  it('leaves out what its record lacks, and says so in the text', async () => {
    serve([SPARSE_JOURNAL]);
    const { data, rows } = await search({});
    expect(data.journals).toEqual([SPARSE_JOURNAL_ROW]);
    expect(data).not.toHaveProperty('query_read_as');
    expect(data).not.toHaveProperty('upstream_rows_read');
    expect(data).not.toHaveProperty('next_cursor');
    expect(fieldsOf(rows[0])).toMatchObject(SPARSE_JOURNAL_TEXT);
  });

  it('stays in the list once it is discontinued', async () => {
    serve([sparseRecord(1, { discontinued_date: '2024-06-30' })]);
    const { data } = await search({});
    expect(data.journals).toMatchObject([{ discontinued_on: '2024-06-30' }]);
  });
});

describe('order', () => {
  /** Every fourth has the word in its title. Three are added a day. */
  const REEFS = list(23, (index) =>
    sparseRecord(
      index,
      {
        keywords: ['reef'],
        publication_time_weeks: index % 4,
        title: index % 4 === 0 ? `Reef ${index}` : `Coast ${index}`,
      },
      onDay(1 + Math.floor(index / 3)),
    ),
  );
  type Row = Awaited<ReturnType<typeof search>>['data']['journals'][number];
  const newest = (a: Row, b: Row) => b.added_on.localeCompare(a.added_on);
  const inTitle = ({ title }: Row) => Number(title.startsWith('Reef'));

  it.each<[sort: string, text: string, compare: (a: Row, b: Row) => number]>([
    ['best_match', BEST_MATCH, (a, b) => inTitle(b) - inTitle(a) || newest(a, b)],
    ['added_newest', 'Most recently added to DOAJ first.', newest],
    [
      'fastest',
      'Fewest weeks to publication first. Journals with equal weeks come in no fixed order, so pages can overlap or miss a few, and only the first 1,000 are reachable. Use sort id for a complete list.',
      (a, b) => (a.weeks_to_publication ?? 0) - (b.weeks_to_publication ?? 0),
    ],
    [
      'id',
      'Record ID order, which carries no meaning but reaches every match.',
      (a, b) => a.record_url.localeCompare(b.record_url),
    ],
  ])('%s reaches every match once, page by page', async (sort, text, compare) => {
    serve(REEFS);
    const pages = await tools.readAll(searchJournalsTool, { limit: 5, query: 'reef', sort });
    expect(pages.map(({ data }) => data.journals.length)).toEqual([5, 5, 5, 5, 3]);
    for (const { data } of pages) {
      expect(data).toMatchObject({ order_applied: text, total: 23, total_is_upper_bound: false });
    }
    const rows = pages.flatMap(({ data }) => data.journals);
    expect(rows.map(({ record_url }) => record_url).sort()).toEqual(
      REEFS.map(({ id }) => `https://doaj.org/toc/${id}`).sort(),
    );
    // Stable, so it moves nothing in a list that is in order.
    expect(rows.toSorted(compare)).toEqual(rows);
  });

  it('puts both halves of best_match on one page, and goes on inside the second', async () => {
    serve([
      sparseRecord('other old', { keywords: ['reef'] }, onDay(1)),
      sparseRecord('title old', { title: 'Reef Letters' }, onDay(2)),
      sparseRecord('other new', { keywords: ['reef'] }, onDay(3)),
      sparseRecord('title new', { title: 'The Reef' }, onDay(4)),
      sparseRecord('other newest', { keywords: ['reef'] }, onDay(5)),
    ]);
    const pages = await tools.readAll(searchJournalsTool, { limit: 3, query: 'reef' });
    expect(pages.map(titlesOf)).toEqual([
      ['The Reef', 'Reef Letters', 'Record other newest'],
      ['Record other new', 'Record other old'],
    ]);
    expect(pages.map(({ data }) => data.total)).toEqual([5, 5]);
  });

  it('is best_match with a query and added_newest without', async () => {
    serve(REEFS);
    expect((await search({ query: 'reef' })).data.order_applied).toBe(BEST_MATCH);
    expect((await search({})).data.order_applied).toBe('Most recently added to DOAJ first.');
  });

  it('gives up title matches first for a query only that makes too long', async () => {
    const query = Array.from({ length: 28 }, (_, at) => `lagoon${at}`).join(' ');
    tools.serve({ journals: [sparseRecord('a', { title: query })] });
    const { data } = await tools.ask(searchJournalsTool, { query });
    expect(data).toMatchObject({
      notice: 'The query is too long for sort best_match, so added_newest was applied.',
      order_applied: 'Most recently added to DOAJ first.',
      total: 1,
    });
  });

  it('has nothing past the last match, once the matches left were removed', async () => {
    const index = serve(REEFS);
    const { data: first } = await search({ limit: 5 });
    index.journals.splice(0);
    const { data } = await search({ cursor: first.next_cursor, limit: 5 });
    expect(data).toMatchObject({ journals: [], total: 23 });
    expect(data).not.toHaveProperty('next_cursor');
  });
});

describe('page size', () => {
  const SIXTY = list(60, (index) => sparseRecord(index));

  it.each([
    { input: {}, rows: 25 },
    { input: { limit: 50 }, rows: 50 },
    { input: { limit: '7' }, rows: 7 },
  ])('is what $input asks for', async ({ input, rows }) => {
    serve(SIXTY);
    const { data } = await search(input);
    expect(data.journals).toHaveLength(rows);
    expect(data).not.toHaveProperty('notice');
  });

  it('is lowered to 50, and says so', async () => {
    serve(SIXTY);
    const { data } = await search({ limit: 80 });
    expect(data.journals).toHaveLength(50);
    expect(data.next_cursor).toBeDefined();
    expect(data.notice).toBe('Requested limit 80; applied 50, the most one call takes.');
  });

  it.each([0, -1, 2.5, 'many'])('can not be %j', async (limit) => {
    const { code } = await tools.askFailing(searchJournalsTool, { limit });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

describe('the query that is reported', () => {
  const rerun = async (index: SimulatedDirectory, query: string) => {
    const url = `https://doaj.org/api/v4/search/journals/${encodeURIComponent(query)}?page=1&pageSize=50&sort=id.exact:asc`;
    return (await index.respond(new Request(url)).json()) as SearchAnswer;
  };

  it.each(['best_match', 'added_newest', 'fastest', 'id'])(
    'finds the same journals when it is run again, from any page of %s',
    async (sort) => {
      const index = serve([
        ...list(7, (seed) =>
          sparseRecord(seed, {
            keywords: seed % 2 ? ['reef'] : [],
            publisher: { country: 'BR' },
            title: seed % 2 ? 'Coast' : 'Reef',
          }),
        ),
        sparseRecord('kelp', { keywords: ['kelp'], publisher: { country: 'BR' }, title: 'Reef' }),
        sparseRecord('abroad', { publisher: { country: 'PE' }, title: 'Reef' }),
      ]);
      const pages = await tools.readAll(searchJournalsTool, {
        country: 'BR',
        limit: 3,
        query: 'reef NOT kelp',
        sort,
      });
      expect(pages).toHaveLength(3);
      for (const { data } of pages) {
        expect(data.index_query).toBe(
          '(index.title:"reef" OR bibjson.keywords:"reef" OR index.classification:"reef") AND NOT (index.title:"kelp" OR bibjson.keywords:"kelp" OR index.classification:"kelp") AND bibjson.publisher.country.exact:("BR")',
        );
        expect(data.query_read_as).toBe('reef AND NOT kelp');
      }
      const again = await rerun(index, pages[0]?.data.index_query ?? '');
      expect(again.results.map(({ id }) => `https://doaj.org/toc/${id}`)).toEqual(
        pages.flatMap(({ data }) => data.journals.map(({ record_url }) => record_url)).sort(),
      );
    },
  );

  it('states when each call ran', async () => {
    serve([]);
    await tools.clock.advance(90_000);
    expect((await search({})).data.searched_at).toBe('2026-12-22T12:01:30.000Z');
  });
});

describe('filters', () => {
  const FITTING = {
    apc: { has_apc: false },
    copyright: { author_retains: false },
    editorial: { review_process: ['Double anonymous peer review'] },
    keywords: ['reef'],
    language: ['PT', 'EN'],
    license: [{ type: 'CC BY' }],
    other_charges: { has_other_charges: false },
    preservation: { has_preservation: true },
    publication_time_weeks: 10,
    publisher: { country: 'BR', name: 'Editora Example University Press' },
    waiver: { has_waiver: true },
  };
  /** Each misses one of the conditions. */
  const NEAR_MISSES: Record<string, unknown>[] = [
    { apc: { has_apc: true } },
    { copyright: { author_retains: true } },
    { editorial: { review_process: ['Editorial review'] } },
    { keywords: [] },
    { language: ['ES'] },
    { license: [{ type: 'CC BY-NC' }] },
    { other_charges: { has_other_charges: true } },
    { preservation: { has_preservation: false } },
    { publication_time_weeks: 11 },
    { publisher: { country: 'BR', name: 'Press of the University' } },
    { publisher: { country: 'PT', name: 'Editora Example University Press' } },
    { waiver: {} },
  ];

  it('all hold at once, and are reported as they were understood', async () => {
    serve([
      sparseRecord('fits', FITTING, onDay(40)),
      sparseRecord('too early', FITTING, onDay(20)),
      ...NEAR_MISSES.map((miss, index) =>
        sparseRecord(`miss ${index}`, { ...FITTING, ...miss }, onDay(40)),
      ),
    ]);
    const answer = await search({
      added_since: '2025-02-01',
      author_keeps_copyright: false,
      country: 'br',
      fees: 'none',
      language: ['Portuguese'],
      license: 'cc-by',
      max_weeks: 10,
      preserved: true,
      publisher: 'university press',
      query: 'reef',
      review_process: 'double blind',
      waiver: true,
    });
    expect(titlesOf(answer)).toEqual(['Record fits']);
    expect(answer.data).toMatchObject({ total: 1, total_is_upper_bound: false });
    expect(answer.data.filters_applied).toEqual({
      added_since: '2025-02-01',
      author_keeps_copyright: false,
      country: ['Brazil'],
      fees: 'none',
      language: ['Portuguese'],
      license: ['CC BY'],
      max_weeks: 10,
      preserved: true,
      publisher: ['university press'],
      review_process: ['Double anonymous peer review'],
      waiver: true,
    });
  });
});

describe('max_apc', () => {
  const free = (seed: string) => sparseRecord(seed, { apc: { has_apc: false } });
  /** Meets 100 in euros alone, which the index can't tell from 100 in dollars. */
  const inEurosOnly = (seed: number) =>
    sparseRecord(seed, charging([5_000, 'USD'], [80, 'EUR']), onDay(seed));

  const MIXED = [
    free('no APC'),
    sparseRecord('at the price', charging([100, 'USD'])),
    sparseRecord('above it', charging([101, 'USD'])),
    sparseRecord('in euros only', charging([900, 'USD'], [80, 'EUR'])),
    sparseRecord('without a price', { apc: { has_apc: true } }),
    sparseRecord('without a word on fees'),
  ];

  it('keeps journals with no APC, and drops one that fits only in another currency', async () => {
    serve(MIXED);
    const answer = await search({ max_apc: 100 });
    expect(titlesOf(answer)).toEqual(['Record no APC', 'Record at the price']);
    expect(answer.data).toMatchObject({
      filters_applied: { apc_currency: 'USD', max_apc: 100 },
      notice: NO_APC_KEPT,
      total: 2,
      total_is_upper_bound: false,
      upstream_rows_read: 3,
    });
  });

  it('checks the currency it is given', async () => {
    serve(MIXED);
    const answer = await search({ apc_currency: 'eur', max_apc: 80 });
    expect(titlesOf(answer)).toEqual(['Record no APC', 'Record in euros only']);
    expect(answer.data.notice).toBe(
      'Journals with no APC are included. Those that charge one but quote no price in EUR are left out.',
    );
  });

  it('keeps charging journals alone beside fees apc', async () => {
    serve(MIXED);
    const answer = await search({ fees: 'apc', max_apc: 100 });
    expect(titlesOf(answer)).toEqual(['Record at the price']);
    expect(answer.data).not.toHaveProperty('notice');
  });

  it('reads on past the journals it drops until the page is full', async () => {
    const index = serve(
      list(130, (seed) =>
        seed % 10 === 0
          ? sparseRecord(seed, charging([100, 'USD']), onDay(seed))
          : inEurosOnly(seed),
      ),
    );
    const first = await search({ limit: 10, max_apc: 100 });
    // The eleventh that fits, which shows there is a next page, is the 110th candidate.
    expect(index.seen.map(({ page }) => page)).toHaveLength(3);
    expect(titlesOf(first)).toEqual(
      [120, 110, 100, 90, 80, 70, 60, 50, 40, 30].map((seed) => `Record ${seed}`),
    );
    expect(first.data).toMatchObject({ total: 130, total_is_upper_bound: true });

    const last = await search({ cursor: first.data.next_cursor, limit: 10, max_apc: 100 });
    expect(titlesOf(last)).toEqual(['Record 20', 'Record 10', 'Record 0']);
    expect(last.data).toMatchObject({ total: 130, total_is_upper_bound: true });
    expect(last.data).not.toHaveProperty('next_cursor');
  });

  it('stops after eight upstream pages, and can end on an empty page', async () => {
    const index = serve([
      ...list(457, (seed) => inEurosOnly(seed + 1)),
      ...list(3, (seed) => sparseRecord(`cheap ${seed}`, charging([9, 'USD']), onDay(900 + seed))),
    ]);
    const first = await search({ limit: 10, max_apc: 100 });
    expect(index.seen).toHaveLength(8);
    expect(titlesOf(first)).toEqual(['Record cheap 2', 'Record cheap 1', 'Record cheap 0']);
    expect(first.data).toMatchObject({
      notice: `${NO_APC_KEPT} Read 400 candidates and kept 3. Continue with next_cursor.`,
      total: 460,
      total_is_upper_bound: true,
      upstream_rows_read: 400,
    });

    const last = await search({ cursor: first.data.next_cursor, limit: 10, max_apc: 100 });
    expect(last.data).toMatchObject({
      journals: [],
      notice: `${NO_APC_KEPT} No further journal matches.`,
      total: 460,
      total_is_upper_bound: true,
      upstream_rows_read: 60,
    });
    expect(last.data).not.toHaveProperty('next_cursor');
  });

  it('counts nothing when it read every candidate and none fits', async () => {
    serve(list(3, (seed) => inEurosOnly(seed + 1)));
    const { data } = await search({ fees: 'apc', max_apc: 100 });
    expect(data).toMatchObject({
      journals: [],
      notice:
        'No listed journal meets every filter. Drop one of: fees, max_apc. No journal that fits the other filters quotes an APC in USD at or below 100. Most journals quote USD, EUR, or GBP: try another apc_currency.',
      total: 0,
      total_is_upper_bound: false,
      upstream_rows_read: 3,
    });
  });
});

describe('notices', () => {
  it.each<[when: string, input: ToolInput, notice: string]>([
    ['two words match nothing', { query: 'deep reef' }, BROAD_RECORDS],
    ['a phrase of two words matches nothing', { query: '"deep reef"' }, BROAD_RECORDS],
    ['one word without a filter matches nothing', { query: 'kelp' }, BROAD_RECORDS],
    [
      'one word beside a filter matches nothing',
      { country: 'BR', query: 'kelp' },
      'No listed journal meets every filter. Drop one of: query, country.',
    ],
    [
      'two words beside filters match nothing',
      { country: 'BR', query: 'deep reef', waiver: true },
      `${BROAD_RECORDS} No listed journal meets every filter. Drop one of: query, country, waiver.`,
    ],
    [
      'filters alone match nothing',
      { license: 'CC0', max_weeks: 3 },
      'No listed journal meets every filter. Drop one of: license, max_weeks.',
    ],
    [
      'words are joined in a way that is not read',
      { limit: 90, query: '(kelp) or moss' },
      `Requested limit 90; applied 50, the most one call takes. Parentheses are ignored. See query_read_as for how the words were combined. Lowercase or and not are searched as ordinary words. Write OR or NOT in capitals to combine terms. ${BROAD_RECORDS}`,
    ],
  ])('say what to do when %s', async (_, input, notice) => {
    serve([sparseRecord(1)]);
    const { data, text } = await search(input);
    expect(data).toMatchObject({ journals: [], notice, total: 0, total_is_upper_bound: false });
    expect(data).not.toHaveProperty('next_cursor');
    expect(text).toContain(notice);
  });

  it('say that best_match became added_newest without a query', async () => {
    serve([sparseRecord(1, {}, onDay(1)), sparseRecord(2, {}, onDay(2))]);
    const answer = await search({ sort: 'best_match' });
    expect(titlesOf(answer)).toEqual(['Record 2', 'Record 1']);
    expect(answer.data).toMatchObject({
      notice: 'Sort best_match needs a query, so added_newest was applied.',
      order_applied: 'Most recently added to DOAJ first.',
    });
  });

  it('say that later journals can not be reached at the end of the window', async () => {
    serve(list(1_010, (index) => sparseRecord(index, { publication_time_weeks: index % 9 })));
    const { data: first } = await search({ limit: 1, sort: 'fastest' });
    const cursor = movedTo(first.next_cursor, { k: 985 });
    const { data } = await search({ cursor, limit: 40, sort: 'fastest' });
    expect(data.journals).toHaveLength(15);
    expect(data).toMatchObject({
      notice:
        'Only the first 1,000 records are reachable in this order. Narrow the filters, or use sort id.',
      total: 1_010,
    });
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('come in the order they are documented in', async () => {
    serve([]);
    const { data } = await search({ max_apc: 100, sort: 'best_match' });
    expect(data.notice).toBe(
      `${NO_APC_KEPT} Sort best_match needs a query, so added_newest was applied. No listed journal meets every filter. Drop one of: max_apc.`,
    );
  });

  it('are left out when there is nothing to say', async () => {
    serve([sparseRecord(1)]);
    expect((await search({ query: 'record' })).data).not.toHaveProperty('notice');
  });
});

describe('a forged cursor', () => {
  it('can not put a time of any length into the query', async () => {
    serve(list(3, (index) => sparseRecord(index)));
    const { data } = await search({ limit: 1, sort: 'added_newest' });
    const { p } = readCursor(data.next_cursor);
    const sent = tools.upstream.calls.length;
    const cursor = movedTo(data.next_cursor, {
      ...p,
      b: `2026-01-01T00:00:00.${'0'.repeat(5_000)}Z`,
    });
    const failure = await tools.askFailing(searchJournalsTool, {
      cursor,
      limit: 1,
      sort: 'added_newest',
    });
    expect(failure.data.reason).toBe('invalid_cursor');
    expect(tools.upstream.calls).toHaveLength(sent);
  });
});
