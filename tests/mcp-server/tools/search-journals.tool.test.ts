/**
 * @fileoverview `oajournals_search_journals` as a client meets it: which
 * journals come back and in what order, what `max_apc` keeps, what the full
 * detail adds and waits for, what each empty or partial answer says, and the
 * same data on both surfaces. Only the network and the clock are faked.
 * @module tests/mcp-server/tools/search-journals.tool.test
 */

import type { AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { checkJournalsTool } from '@/mcp-server/tools/definitions/check-journals.tool.js';
import { findVenuesTool } from '@/mcp-server/tools/definitions/find-venues.tool.js';
import { searchJournalsTool } from '@/mcp-server/tools/definitions/search-journals.tool.js';
import { CONTROL_SUCCESSOR, PLOS_ONE } from '../../fixtures/index-controls.js';
import { FIFTY_INSTITUTIONS } from '../../fixtures/search/institution-names.js';
import { describeLiveTool } from '../../fixtures/search/live-tool-suite.js';
import {
  charging,
  filedUnder,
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
import { oversizedResponse } from '../../helpers/oversized.js';
import { type SimulatedDirectory, sparseRecord } from '../../helpers/simulated-index.js';
import { answerOf, movedTo, readCursor, textOf } from '../../helpers/tool-call.js';
import { hang, hostRoute } from '../../helpers/upstream.js';
import {
  csvFileAnswer,
  type Answer as FileAnswer,
  htmlAnswer,
  journalCsv,
  redirectAnswer,
  storageUrl,
} from '../../services/files/support.js';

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
      'institution',
      'added_since',
      'sort',
      'limit',
      'detail',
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
    institution: { name: 'Chinese Academy of Sciences' },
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
    { institution: { name: 'Another Academy' } },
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
    tools.serveFiles();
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
      institution: 'chinese academy of sciences',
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
      institution: ['chinese academy of sciences'],
      language: ['Portuguese'],
      license: ['CC BY'],
      max_weeks: 10,
      preserved: true,
      publisher: ['university press'],
      review_process: ['Double anonymous peer review'],
      waiver: true,
    });
  });

  it('sends institution with spellings and rejects punctuation-only institution before any request', async () => {
    const failed = await tools.askFailing(searchJournalsTool, { institution: '---' });
    expect(failed.data.reason).toBe('invalid_query');
    expect(tools.upstream.calls).toHaveLength(0);

    tools.serveFiles();
    serve([
      sparseRecord('usp', { institution: { name: 'Universidade de São Paulo' } }),
      sparseRecord('tabatabai', { institution: { name: "Allameh Tabataba'i University" } }),
    ]);
    const exact = await search({ institution: ['Universidade de São Paulo'] });
    expect(exact.data.index_query).toBe('bibjson.institution.name:("Universidade de São Paulo")');
    expect(exact.data.filters_applied).toEqual({ institution: ['Universidade de São Paulo'] });

    const ap = await search({ institution: "Allameh Tabataba'i University" });
    expect(ap.data.index_query).toBe(
      'bibjson.institution.name:("Allameh Tabataba\'i University" OR "Allameh Tabataba’i University" OR "Allameh Tabataba i University")',
    );
  });

  it('expands institution accents from the journal file and handles file unavailability (#51)', async () => {
    const files = tools.serveFiles();
    files.answers['csv-file'] = csvFileAnswer(
      journalCsv([
        { 'Other organisation': 'Faculdade de Medicina da Universidade de São Paulo' },
        { 'Other organisation': 'Escola Politécnica da Universidade de São Paulo' },
        { 'Other organisation': 'Universidade de Sao Paulo' },
        { 'Other organisation': 'Universidad de Buenos Aires' },
        { 'Other organisation': 'Borsa İstanbul Anonim Sirketi' },
        { 'Other organisation': 'TÜBİTAK ULAKBİM' },
        { 'Other organisation': 'Uniwersytet Mikołaja Kopernika w Toruniu' },
        { 'Other organisation': 'Høgskolen i Innlandet' },
        { 'Other organisation': 'Stiftung Preußischer Kulturbesitz' },
        { 'Other organisation': 'Trường Đại học Vinh' },
        { 'Other organisation': "Faculté de Droit de l'Université Laval" },
        { 'Other organisation': 'Université Paris Cité' },
      ]),
    );
    serve([
      sparseRecord('usp1', { institution: { name: 'Universidade de São Paulo' } }),
      sparseRecord('usp2', { institution: { name: 'Universidade de Sao Paulo' } }),
      sparseRecord('ist', { institution: { name: 'Borsa İstanbul Anonim Sirketi' } }),
      sparseRecord('tubitak', { institution: { name: 'TÜBİTAK ULAKBİM' } }),
      sparseRecord('kopernik', {
        institution: { name: 'Uniwersytet Mikołaja Kopernika w Toruniu' },
      }),
      sparseRecord('hog', { institution: { name: 'Høgskolen i Innlandet' } }),
      sparseRecord('preuss', { institution: { name: 'Stiftung Preußischer Kulturbesitz' } }),
      sparseRecord('vinh', { institution: { name: 'Trường Đại học Vinh' } }),
    ]);

    const plain = await search({ institution: 'Universidade de Sao Paulo' });
    expect(plain.data.index_query).toBe(
      'bibjson.institution.name:("Universidade de Sao Paulo" OR "Universidade de São Paulo")',
    );
    expect(plain.data.filters_applied).toEqual({ institution: ['Universidade de Sao Paulo'] });
    expect(plain.data.total).toBe(2);
    expect(plain.data).not.toHaveProperty('notice');

    const accented = await search({ institution: 'Universidade de São Paulo' });
    expect(accented.data.index_query).toBe(
      'bibjson.institution.name:("Universidade de São Paulo" OR "Universidade de Sao Paulo")',
    );
    expect(accented.data.filters_applied).toEqual({ institution: ['Universidade de São Paulo'] });

    const broad = await search({ institution: 'Universidad' });
    expect(broad.data.index_query).toBe('bibjson.institution.name:("Universidad")');

    for (const [given, expected] of [
      ['Borsa Istanbul', 'Borsa İstanbul'],
      ['TUBITAK', 'TÜBİTAK'],
      ['Mikolaja Kopernika', 'Mikołaja Kopernika'],
      ['Hogskolen i Innlandet', 'Høgskolen i Innlandet'],
      ['Preussischer Kulturbesitz', 'Preußischer Kulturbesitz'],
      ['Dai hoc Vinh', 'Đại học Vinh'],
    ] as const) {
      const answer = await search({ institution: given });
      expect(answer.data.index_query).toBe(
        `bibjson.institution.name:("${given}" OR "${expected}")`,
      );
      expect(answer.data.index_query).not.toContain('i\u0307');
    }

    const univ = await search({ institution: 'Universite' });
    expect(univ.data.index_query).toBe('bibjson.institution.name:("Universite" OR "Université")');
    expect(univ.data.index_query).not.toContain("l'Université");

    const lUniv = await search({ institution: "l'Universite" });
    expect(lUniv.data.index_query).toContain('"l\'Université"');
    expect(lUniv.data.index_query).toContain('"l’Université"');

    // Past 4,097 chars, pure CSV accent expansion triggers asGiven and names accents in notice.
    const longInst = Array.from(
      { length: 37 },
      (_, i) => `Instituto ${String(i).padStart(2, '0')} ${'x'.repeat(65)}`,
    );
    const overflow = await search({
      institution: [
        ...longInst,
        'Universidade de Sao Paulo',
        'Mikolaja Kopernika',
        'Hogskolen i Innlandet',
        'Preussischer Kulturbesitz',
        'Dai hoc Vinh',
      ],
    });
    expect(overflow.data.index_query).not.toContain('"Universidade de São Paulo"');
    expect(overflow.data.index_query).not.toContain('"Preußischer Kulturbesitz"');
    expect(overflow.data.notice).toBe(
      'Each institution was searched only as written: its other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.',
    );
  });

  it('sends institution as given with an accents-count notice when the journal file is unavailable (#51)', async () => {
    tools.serveFiles(() => new Response('', { status: 403 }));
    serve([sparseRecord('usp', { institution: { name: 'Universidade de Sao Paulo' } })]);
    const { data, text } = await search({ institution: "Allameh Tabataba'i University" });
    expect(data.index_query).toBe(
      'bibjson.institution.name:("Allameh Tabataba\'i University" OR "Allameh Tabataba’i University" OR "Allameh Tabataba i University")',
    );
    expect(data.notice).toContain(
      'The journal file could not be read in time, so accents count in institution.',
    );
    expect(text).toContain(
      'The journal file could not be read in time, so accents count in institution.',
    );
  });

  it('expands subscript/superscript digits, look-alikes, and emits dropped-symbol notices in query (#45, #46)', async () => {
    serve([sparseRecord('co2', { title: 'CO2 and μCT Research' })]);
    const script = await search({ query: 'CO₂' });
    expect(script.data.query_read_as).toBe('(CO2 OR "CO sub 2")');
    expect(script.data.index_query).toContain('index.title:"CO2"');
    expect(script.data.index_query).toContain('index.title:"CO sub 2"');
    expect(script.data.notice).toContain('CO₂ searches for CO');

    const lookalike = await search({ query: 'µCT AND ∆F508 AND ß-catenin AND μg/m²' });
    expect(lookalike.data.query_read_as).toBe(
      'µCT AND ΔF508 AND ß-catenin AND (μg/m2 OR "μg/m sup 2")',
    );
    expect(lookalike.data.index_query).toContain('index.title:"µCT"');
    expect(lookalike.data.index_query).toContain('index.title:"μCT"');
    expect(lookalike.data.index_query).not.toContain('∆F508');
    expect(lookalike.data.index_query).toContain('index.title:"ΔF508"');
    expect(lookalike.data.index_query).toContain('index.title:"ß-catenin"');
    expect(lookalike.data.index_query).toContain('index.title:"β-catenin"');
    expect(lookalike.data.index_query).toContain('index.title:"µg/m2"');
    expect(lookalike.data.index_query).toContain('index.title:"μg/m sup 2"');

    const delta = await search({ query: '∆' });
    expect(delta.data.query_read_as).toBe('Δ');
    expect(delta.data.index_query).not.toContain('∆');
    expect(delta.data.index_query).toContain('index.title:"Δ"');

    const cpp = await search({ query: 'C++' });
    expect(cpp.data.notice).toContain('DOAJ drops trailing symbols such as ++ and #');
  });

  it('reports typed query_read_as and drops SCRIPT_NOTICE when query falls back to asGiven (#45)', async () => {
    const queryTerms = Array.from({ length: 16 }, (_, i) => `compound${i}CO₂`);
    const queryText = queryTerms.join(' ');
    serve([sparseRecord('overflow', { title: queryText })]);

    const overflow = await search({ query: queryText });
    expect(overflow.data.index_query).toContain('"compound0CO₂"');
    expect(overflow.data.index_query).not.toContain('sub 2');
    expect(overflow.data.query_read_as).toBe(queryTerms.join(' AND '));
    expect(overflow.data.notice).toContain('query was searched only as written');
    expect(overflow.data.notice).not.toContain('CO₂ searches for CO');
    expect(overflow.text).toContain(`**Query read as:** ${queryTerms.join(' AND ')}`);
    expect(overflow.text).not.toContain('CO₂ searches for CO');

    const quotedOverflow = await search({
      publisher: FIFTY_INSTITUTIONS,
      query: 'CO₂ "PM₂.₅" "CO₂ capture"',
    });
    expect(quotedOverflow.data.query_read_as).toBe('CO₂ AND "PM₂.₅" AND "CO₂ capture"');
    expect(quotedOverflow.data.notice).toContain(
      'query and publisher were searched only as written',
    );
    expect(quotedOverflow.data.notice).not.toContain('CO₂ searches for CO');
    expect(quotedOverflow.text).toContain('**Query read as:** CO₂ AND "PM₂.₅" AND "CO₂ capture"');
    expect(quotedOverflow.text).not.toContain('CO₂ searches for CO');
  });

  it('describes query keyword accent sensitivity', () => {
    const queryDesc = searchJournalsTool.input.shape.query.description ?? '';
    expect(queryDesc).toMatch(/accents count in keywords/i);
    expect(queryDesc).toContain('saude OR saúde');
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

  it('say what was ignored in the query, publisher, and institution', async () => {
    tools.serveFiles();
    serve([
      sparseRecord(1, {
        institution: { name: 'Acad Sciences' },
        publisher: { name: 'Univ Press' },
        title: 'Nurs',
      }),
    ]);
    const { data } = await search({
      institution: 'Acad* Sciences',
      publisher: 'Univ*',
      query: 'nurs* -vivax OR nurs',
    });
    expect(data.query_read_as).toBe('nurs AND (-vivax OR nurs)');
    expect(data.notice).toBe(
      'Wildcards (* and ?) are not supported and were ignored. Join the variants with OR, as in antibiotic OR antibiotics. A hyphen before a word does not exclude it. Write NOT in capitals instead, as in malaria NOT vivax. Wildcards (* and ?) in publisher and institution were ignored. Only whole words match there.',
    );
  });

  it('suggest institution on zero hits when publisher is set and institution is unset', async () => {
    tools.serveFiles();
    serve([
      sparseRecord(1, { institution: { name: 'Chinese Academy of Sciences' } }),
      sparseRecord(2, { publisher: { name: 'University Press' } }),
    ]);
    const zeroPub = await search({ publisher: 'Chinese Academy of Sciences' });
    expect(zeroPub.data.total).toBe(0);
    expect(zeroPub.data.notice).toContain('institution');
    expect(zeroPub.text).toContain('institution');

    const zeroBoth = await search({
      institution: 'Nonexistent Society',
      publisher: 'Chinese Academy of Sciences',
    });
    expect(zeroBoth.data.total).toBe(0);
    expect(zeroBoth.data.notice).not.toMatch(/try institution/i);

    const found = await search({ publisher: 'University Press' });
    expect(found.data.total).toBe(1);
    expect(found.data).not.toHaveProperty('notice');
  });

  it('say when query or multiple inputs dropped alternate spellings', async () => {
    tools.serveFiles();
    serve([
      sparseRecord(1, {
        institution: { name: 'Arts and Sciences' },
        publisher: { name: 'Science and Art' },
        title: 'topic0 & reef',
      }),
    ]);
    const longNames = Array.from(
      { length: 20 },
      (_, i) => `Science and Art ${i} ${'x'.repeat(28)}`,
    );
    const bothNames = await search({
      institution: [...longNames, 'Arts and Sciences'],
      publisher: [...longNames, 'Science and Art'],
    });
    expect(bothNames.data.notice).toBe(
      'publisher and institution were searched only as written: their other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.',
    );

    const longQuery = Array.from({ length: 14 }, (_, i) => `"topic${i} & reef"`).join(' OR ');
    const queryOnly = await search({ query: longQuery, sort: 'id' });
    expect(queryOnly.data.notice).toBe(
      'query was searched only as written: its other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.',
    );

    const queryAndPub = await search({
      publisher: ['Science and Art'],
      query: longQuery,
      sort: 'id',
    });
    expect(queryAndPub.data.notice).toBe(
      'query and publisher were searched only as written: their other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.',
    );
  });

  it('report a non-retryable record_too_large error when a single record exceeds 16 MB', async () => {
    tools.serve({}, oversizedResponse);
    const failure = await tools.askFailing(searchJournalsTool, { limit: 1, query: 'reef' });
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.data.reason).toBe('record_too_large');
    expect(failure.data.retryable).toBe(false);
    expect(failure.data.recovery?.hint).toMatch(/narrow.*sort/i);
    expect(failure.data.recovery?.hint).not.toMatch(
      /lower\w* limit|reduce\w* limit|smaller limit/i,
    );
    expect(failure.text).toContain('record_too_large');
  });

  it('report a partial-page deadline notice when halved pages run out of time after reading rows', async () => {
    const rows = list(10, (i) => sparseRecord(i, { title: `Reef ${i}` }, onDay(i + 1)));
    let smallCalls = 0;
    tools.serve({ journals: rows }, (request, index) => {
      const size = Number(new URL(request.url).searchParams.get('pageSize'));
      if (size > 2) return oversizedResponse();
      if (++smallCalls >= 2) return hang(request);
      return index.respond(request);
    });
    const { data, text } = await search({ limit: 5, sort: 'added_newest' });
    expect(data.journals).toHaveLength(2);
    expect(data.next_cursor).toBeDefined();
    expect(data.notice).toBe(
      'Returned 2 of 5 journals requested before time ran out. Continue with next_cursor.',
    );
    expect(text).toContain(data.notice);
  });

  it('say that the other spellings of publishers did not fit', async () => {
    serve([
      sparseRecord(1, { publisher: { name: 'Science & Art' } }),
      sparseRecord(2, { publisher: { name: 'Science and Art' } }),
    ]);
    const few = await search({ publisher: 'Science and Art' });
    expect(few.data.total).toBe(2);
    expect(few.data).not.toHaveProperty('notice');
    const { data } = await search({
      publisher: [...FIFTY_INSTITUTIONS.slice(0, 49), 'Science and Art'],
    });
    expect(data).toMatchObject({
      notice:
        'Each publisher was searched only as written: its other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.',
      total: 1,
    });
  });

  it('are left out when there is nothing to say', async () => {
    serve([sparseRecord(1)]);
    expect((await search({ query: 'record' })).data).not.toHaveProperty('notice');
  });
});

describe('the full detail', () => {
  const TIDAL: RawRecord = {
    ...RICH_JOURNAL,
    bibjson: {
      ...RICH_JOURNAL.bibjson,
      deposit_policy: { service: ['Open Policy Finder'], url: 'https://tidal.example.org/deposit' },
      oa_start: 2009,
      plagiarism: { detection: true },
      preservation: { has_preservation: false, national_library: ['National Library of Nowhere'] },
      ref: {
        author_instructions: 'https://tidal.example.org/authors',
        journal: 'https://tidal.example.org/',
      },
    },
  };
  const TIDAL_POLICY = {
    deposit_policy_directories: ['Open Policy Finder'],
    keywords: ['reef'],
    national_libraries: ['National Library of Nowhere'],
    open_access_since: 2009,
    plagiarism_screening: true,
    urls: {
      author_instructions: 'https://tidal.example.org/authors',
      deposit_policy: 'https://tidal.example.org/deposit',
    },
  };
  const FROM_FILE = {
    article_records: { count: 321, latest_added: '2026-10-11', snapshot_date: '2026-11-21' },
    record_updated: { date: '2025-09-08', snapshot_date: '2026-11-21' },
  };
  const NO_FILE =
    'The journal file could not be read, so policy lacks article_records and record_updated. Repeat the call in a minute to get them.';
  /** Refuses in the way that is not worth another attempt. */
  const refused = () => new Response('', { status: 403 });

  /** Serves a journal file that holds these journals and no other. */
  const serveFile = (...journals: readonly RawRecord[]) => {
    const files = tools.serveFiles();
    files.answers['csv-file'] = csvFileAnswer(
      journalCsv(
        journals.map(({ bibjson, id }) => ({
          'Journal EISSN (online version)': String(bibjson.eissn),
          'Last updated Date': '2025-09-08T07:06:05Z',
          'Most Recent Article Added': '2026-10-11T12:13:14Z',
          'Number of Article Records': '321',
          'URL in DOAJ': `https://doaj.org/toc/${id}`,
        })),
      ),
    );
    return files;
  };
  const delayed =
    (ms: number, answer: FileAnswer): FileAnswer =>
    async (request) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return answer(request);
    };
  const policiesOf = ({ data }: Awaited<ReturnType<typeof search>>) =>
    data.journals.map(({ policy }) => policy);

  it('adds the policies to each row, with what the journal file holds about it', async () => {
    serve([TIDAL, SPARSE_JOURNAL]);
    serveFile(TIDAL);
    const { data, rows } = await search({ detail: 'full', sort: 'id' });
    // The file doesn't hold the sparse one, which is no reason for a notice.
    expect(data).not.toHaveProperty('notice');
    expect(data.journals).toHaveLength(2);
    expect(data.journals).toEqual(
      expect.arrayContaining([
        { ...RICH_JOURNAL_ROW, policy: { ...TIDAL_POLICY, ...FROM_FILE } },
        { ...SPARSE_JOURNAL_ROW, policy: { keywords: [], urls: {} } },
      ]),
    );
    const texts = Object.fromEntries(
      rows.map((row, index) => [data.journals[index]?.title, fieldsOf(row)]),
    );
    expect(texts['Tidal Letters']).toMatchObject({
      'Article records': '321, latest added 2026-10-11, in the journal file of 2026-11-21',
      'Deposit policy': 'not recorded',
      'Deposit policy directories': 'Open Policy Finder',
      'License in articles': 'not recorded',
      'National libraries': 'National Library of Nowhere',
      'Persistent identifiers': 'not recorded',
      'Preservation services': 'none',
      'Record last edited': '2025-09-08, in the journal file of 2026-11-21',
      'Uses persistent identifiers': 'not recorded',
    });
    expect(texts['Reef Notes']).toMatchObject({
      ...SPARSE_JOURNAL_TEXT,
      'Article records': 'not recorded',
      'Deposit policy': 'not recorded',
      'Deposit policy directories': 'not recorded',
      'License in articles': 'not recorded',
      'National libraries': 'not recorded',
      'Persistent identifiers': 'not recorded',
      'Preservation services': 'not recorded',
      'Record last edited': 'not recorded',
      'Uses persistent identifiers': 'not recorded',
    });
  });

  it('distinguishes recorded false policy booleans and none lists from not recorded (1699-7778 shape, #50)', async () => {
    const ALL_NO: RawRecord = sparseRecord('all-no-1699-7778', {
      article: { license_display: ['No'], license_display_example_url: 'https://example.org/ex' },
      deposit_policy: { has_policy: false },
      eissn: '1699-7778',
      pid_scheme: { has_pid_scheme: false },
      preservation: { has_preservation: false },
      title: 'Recorded No Journal',
    });
    serve([PLOS_ONE, CONTROL_SUCCESSOR, ALL_NO]);
    const files = tools.serveFiles();
    tools.upstream.route(hostRoute('docs.google.com', (request) => files.fetch(request)));

    const found = await search({ detail: 'full', query: '"Recorded No Journal"' });
    expect(found.data.journals).toHaveLength(1);
    expect(found.data.journals[0]).toMatchObject({
      preserved: false,
      policy: {
        has_deposit_policy: false,
        license_in_articles: false,
        uses_persistent_identifiers: false,
      },
    });
    expect(found.data.journals[0]?.policy).not.toHaveProperty('preservation_services');
    expect(found.data.journals[0]?.policy).not.toHaveProperty('national_libraries');
    expect(found.data.journals[0]?.policy).not.toHaveProperty('deposit_policy_directories');
    expect(found.data.journals[0]?.policy).not.toHaveProperty('persistent_identifiers');
    expect(fieldsOf(found.rows[0])).toMatchObject({
      'Deposit policy': 'no',
      'Deposit policy directories': 'none',
      'License in articles': 'no',
      'National libraries': 'none',
      'Persistent identifiers': 'none',
      'Preservation services': 'none',
      Preserved: 'no',
      'Uses persistent identifiers': 'no',
    });

    const checked = await tools.clock.settle(
      runToolContract(checkJournalsTool, { detail: 'full', journals: ['1699-7778'] }),
    );
    const { results } = answerOf<z.infer<typeof checkJournalsTool.output>>(checked);
    expect(found.data.journals[0]).toEqual(results[0]?.journal);
  });

  it('says the same of a journal as a check does, on both surfaces', async () => {
    serve([PLOS_ONE, CONTROL_SUCCESSOR, TIDAL]);
    const files = tools.serveFiles();
    tools.upstream.route(hostRoute('docs.google.com', (request) => files.fetch(request)));
    const call = async (tool: AnyToolDefinition, input: ToolInput) => {
      const sent = input as z.input<AnyToolDefinition['input']>;
      return tools.clock.settle(runToolContract(tool, sent));
    };
    const found = await call(searchJournalsTool, { detail: 'full', max_apc: 9_000 });
    const checked = await call(checkJournalsTool, {
      detail: 'full',
      journals: ['0000-0027', '1932-6203'],
    });

    const { journals } = answerOf<z.infer<typeof searchJournalsTool.output>>(found);
    const { results } = answerOf<z.infer<typeof checkJournalsTool.output>>(checked);
    expect(journals.map(({ title }) => title)).toEqual(['Tidal Letters', 'PLoS ONE']);
    expect(journals).toEqual(results.map(({ journal }) => journal));
    expect(journals[1]?.policy).toMatchObject({
      article_records: { count: 376_587, latest_added: '2026-11-21', snapshot_date: '2026-11-21' },
      record_updated: { date: '2026-02-24', snapshot_date: '2026-11-21' },
    });

    const [rows] = found.content;
    const blocks = rows?.type === 'text' ? rows.text.split(/\n(?=- \*\*)/) : [];
    expect(blocks).toHaveLength(2);
    for (const block of blocks) expect(textOf(checked)).toContain(block);
  });

  it.each([{}, { detail: 'summary' }, { detail: '' }, { detail: '  ' }])(
    'is left out by %j, and so is the journal file',
    async (input) => {
      serve([TIDAL]);
      // No file is served, so a request for one would fail this test.
      const { data } = await search(input);
      expect(data.journals).toEqual([RICH_JOURNAL_ROW]);
      expect(tools.upstream.calls).toHaveLength(1);
    },
  );

  it.each(['everything', 'FULL', true, 1])('can not be %j', async (detail) => {
    const { code } = await tools.askFailing(searchJournalsTool, { detail });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(tools.upstream.calls).toHaveLength(0);
  });

  it.each([
    [{}, 25, undefined],
    [{ limit: 50 }, 50, undefined],
    [{ limit: 80 }, 50, 'Requested limit 80; applied 50, the most one call takes.'],
  ])('keeps the page size: %j gives %i', async (input, count, notice) => {
    const journals = list(60, (seed) => sparseRecord(seed, { eissn: '0000-0027' }));
    serve(journals);
    serveFile(...journals);
    const answer = await search({ ...input, detail: 'full' });
    expect(answer.data.notice).toBe(notice);
    expect(policiesOf(answer)).toEqual(
      Array.from({ length: count }, () => ({ ...FROM_FILE, keywords: [], urls: {} })),
    );
  });

  describe('and the journal file', () => {
    it('is read beside the live search, which waits for nothing', async () => {
      const [liveAsked, fileAsked] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const files = serveFile(TIDAL);
      const { 'csv-file': file, 'csv-link': link } = files.answers;
      // Each side answers only once the other has been asked, so neither can go first.
      files.answers['csv-link'] = (request) => {
        fileAsked.resolve();
        return link(request);
      };
      files.answers['csv-file'] = async (request) => {
        await liveAsked.promise;
        return file(request);
      };
      tools.serve({ journals: [TIDAL] }, async (request, index) => {
        liveAsked.resolve();
        await fileAsked.promise;
        return index.respond(request);
      });
      expect(policiesOf(await search({ detail: 'full' }))).toEqual([
        { ...TIDAL_POLICY, ...FROM_FILE },
      ]);
      expect(tools.clock.elapsedMs()).toBeLessThan(1_000);
    });

    it('is waited for on a first load of 19 seconds', async () => {
      serve([TIDAL]);
      const files = serveFile(TIDAL);
      files.answers['csv-file'] = delayed(19_000, files.answers['csv-file']);
      const answer = await search({ detail: 'full' });
      expect(policiesOf(answer)).toEqual([{ ...TIDAL_POLICY, ...FROM_FILE }]);
      expect(answer.data).not.toHaveProperty('notice');
    });

    it('is given up after 20 seconds, and is there for the next call', async () => {
      serve([TIDAL]);
      const files = serveFile(TIDAL);
      files.answers['csv-file'] = delayed(21_000, files.answers['csv-file']);
      const early = await search({ detail: 'full' });
      expect(tools.clock.elapsedMs()).toBe(20_000);
      expect(early.data.journals).toEqual([{ ...RICH_JOURNAL_ROW, policy: TIDAL_POLICY }]);
      expect(early.data.notice).toBe(NO_FILE);
      expect(early.text).toContain(NO_FILE);

      const late = await search({ detail: 'full' });
      expect(policiesOf(late)).toEqual([{ ...TIDAL_POLICY, ...FROM_FILE }]);
      expect(late.data).not.toHaveProperty('notice');
      expect(files.requested()).toEqual(['csv-link', 'csv-file']);
    });

    it.each([
      { arrivesMs: 4_000, date: '2026-12-21', what: 'the new copy when it comes in time' },
      { arrivesMs: 6_000, date: '2026-11-21', what: 'the copy held when it does not' },
    ])('is due for a re-check after a day, and gives $what', async ({ arrivesMs, date }) => {
      serve([TIDAL]);
      const files = serveFile(TIDAL);
      await search({ detail: 'full' });
      await tools.clock.advance(25 * 3_600_000);
      const next = redirectAnswer(storageUrl('doaj_journalcsv_20261221_2320_utf8.csv'));
      files.answers['csv-link'] = delayed(arrivesMs, next);
      const askedAt = tools.clock.elapsedMs();
      const answer = await search({ detail: 'full' });
      expect(policiesOf(answer)).toMatchObject([
        { article_records: { snapshot_date: date }, record_updated: { snapshot_date: date } },
      ]);
      expect(answer.data).not.toHaveProperty('notice');
      expect(tools.clock.elapsedMs() - askedAt).toBe(Math.min(arrivesMs, 5_000));
    });

    it.each<[what: string, answer: FileAnswer]>([
      ['is refused', refused],
      ['is a web page', htmlAnswer],
    ])('costs no row when it %s, and says what is missing', async (_, answer) => {
      serve([TIDAL, SPARSE_JOURNAL]);
      const summary = await search({});
      const files = serveFile(TIDAL);
      files.answers['csv-link'] = answer;
      for (const call of [1, 2]) {
        const { data } = await search({ detail: 'full' });
        expect(data.journals.map(({ policy: _policy, ...row }) => row)).toEqual(
          summary.data.journals,
        );
        expect(data.journals.map(({ policy }) => policy)).toEqual(
          expect.arrayContaining([TIDAL_POLICY, { keywords: [], urls: {} }]),
        );
        expect(data).toMatchObject({ notice: NO_FILE, total: 2 });
        // The second call comes before the next attempt is due, and starts none.
        expect(files.requested(), `after call ${call}`).toEqual(['csv-link']);
      }
      expect(tools.clock.elapsedMs()).toBeLessThan(2_000);
    });

    it('is not mentioned beside a page without journals', async () => {
      const index = serve(list(3, (seed) => sparseRecord(seed)));
      serveFile(TIDAL).answers['csv-link'] = refused;
      const none = await search({ detail: 'full', query: 'kelp' });
      expect(none.data).toMatchObject({ journals: [], notice: BROAD_RECORDS });

      const { data: first } = await search({ detail: 'full', limit: 2 });
      expect(first.notice).toBe(NO_FILE);
      index.journals.splice(0);
      const { data: last } = await search({ cursor: first.next_cursor, detail: 'full', limit: 2 });
      expect(last).toMatchObject({
        journals: [],
        notice: 'No further journal matches.',
        total: 3,
      });
    });

    it('is mentioned after what was changed in the inputs', async () => {
      serve([TIDAL]);
      serveFile(TIDAL).answers['csv-link'] = refused;
      const { data } = await search({ detail: 'full', limit: 90, max_apc: 5_000 });
      expect(data.journals).toHaveLength(1);
      expect(data.notice).toBe(
        `Requested limit 90; applied 50, the most one call takes. ${NO_APC_KEPT} ${NO_FILE}`,
      );
    });

    it('is waited for once, however many inputs need it', async () => {
      const journal = filedUnder(TIDAL, 'Q', 'QH1-278.5');
      serve([journal]);
      const files = serveFile(TIDAL);
      files.answers['csv-file'] = delayed(300_000, files.answers['csv-file']);
      const { data } = await search({ detail: 'full', subject: 'QH1-278.5' });
      expect(tools.clock.elapsedMs()).toBeLessThan(21_000);
      expect(data.journals).toEqual([{ ...RICH_JOURNAL_ROW, policy: TIDAL_POLICY }]);
      expect(data.notice).toBe(
        `Subject QH1-278.5 was sent unchecked, because the subject list has not loaded. A mistyped code finds nothing. ${NO_FILE}`,
      );
    });

    it('gives a named subject and the full detail from one read', async () => {
      serve([filedUnder(PLOS_ONE, 'Q')]);
      const files = tools.serveFiles();
      const answer = await search({ detail: 'full', subject: 'science' });
      expect(policiesOf(answer)).toMatchObject([{ record_updated: { date: '2026-02-24' } }]);
      expect(answer.data.filters_applied).toEqual({ subject: ['Science'] });
      expect(files.requested()).toEqual(['csv-link', 'csv-file']);
    });

    it('reuses a single journal file read across institution and detail full, including on timeout (#51)', async () => {
      const uspJournal: RawRecord = {
        ...TIDAL,
        bibjson: { ...TIDAL.bibjson, institution: { name: 'Universidade de São Paulo' } },
      };
      serve([uspJournal]);
      const files = serveFile(uspJournal);
      files.answers['csv-file'] = csvFileAnswer(
        journalCsv([
          {
            'Journal EISSN (online version)': String(uspJournal.bibjson.eissn),
            'Last updated Date': '2025-09-08T07:06:05Z',
            'Most Recent Article Added': '2026-10-11T12:13:14Z',
            'Number of Article Records': '321',
            'Other organisation': 'Universidade de São Paulo',
            'URL in DOAJ': `https://doaj.org/toc/${uspJournal.id}`,
          },
        ]),
      );
      const answer = await search({ detail: 'full', institution: 'Universidade de Sao Paulo' });
      expect(answer.data.index_query).toBe(
        'bibjson.institution.name:("Universidade de Sao Paulo" OR "Universidade de São Paulo")',
      );
      expect(policiesOf(answer)).toMatchObject([
        {
          article_records: { count: 321, latest_added: '2026-10-11', snapshot_date: '2026-11-21' },
          record_updated: { date: '2025-09-08', snapshot_date: '2026-11-21' },
        },
      ]);
      expect(files.requested()).toEqual(['csv-link', 'csv-file']);
    });

    it('waits once when institution and detail full both meet a slow journal file (#51)', async () => {
      const uspJournal: RawRecord = {
        ...TIDAL,
        bibjson: { ...TIDAL.bibjson, institution: { name: 'Universidade de Sao Paulo' } },
      };
      serve([uspJournal]);
      const files = serveFile(uspJournal);
      files.answers['csv-file'] = delayed(300_000, files.answers['csv-file']);
      const { data } = await search({ detail: 'full', institution: 'Universidade de Sao Paulo' });
      expect(tools.clock.elapsedMs()).toBeLessThan(21_000);
      expect(data.notice).toBe(
        `The journal file could not be read in time, so accents count in institution. ${NO_FILE}`,
      );
    });
  });

  it('fails with the live search, without waiting for the file', async () => {
    tools.serve({}, refused);
    const files = serveFile(TIDAL);
    files.answers['csv-file'] = delayed(19_000, files.answers['csv-file']);
    const { data } = await tools.askFailing(searchJournalsTool, { detail: 'full' });
    expect(data.reason).toBe('upstream_unavailable');
    expect(tools.clock.elapsedMs()).toBeLessThan(1_000);
  });

  it('starts no search and no file for a cursor it can not use', async () => {
    const { data } = await tools.askFailing(searchJournalsTool, { cursor: '7', detail: 'full' });
    expect(data.reason).toBe('invalid_cursor');
    expect(tools.upstream.calls).toHaveLength(0);
  });

  describe('when the caller leaves', () => {
    const GONE = { code: JsonRpcErrorCode.RequestCancelled, message: 'The client went away.' };
    /** Leaves two seconds after the first live request. */
    const leaving = (
      answer: (request: Request, index: SimulatedDirectory) => Response | Promise<Response>,
    ) => {
      const caller = new AbortController();
      tools.serve({ journals: [TIDAL] }, (request, index) => {
        setTimeout(() => caller.abort(new Error(GONE.message)), 2_000);
        return answer(request, index);
      });
      return caller.signal;
    };

    it('ends the wait for the file, whose load goes on for others', async () => {
      const files = serveFile(TIDAL);
      files.answers['csv-file'] = delayed(9_000, files.answers['csv-file']);
      const signal = leaving((request, index) => index.respond(request));
      const failure = await tools.askFailing(searchJournalsTool, { detail: 'full' }, signal);
      expect(failure).toMatchObject(GONE);
      expect(tools.clock.elapsedMs()).toBe(2_000);

      expect(policiesOf(await search({ detail: 'full' }))).toEqual([
        { ...TIDAL_POLICY, ...FROM_FILE },
      ]);
      expect(files.requested()).toEqual(['csv-link', 'csv-file']);
    });

    it('ends the live search, with the file there', async () => {
      serveFile(TIDAL);
      let sent: Request | undefined;
      const signal = leaving((request) => {
        sent = request;
        return hang(request);
      });
      const failure = await tools.askFailing(searchJournalsTool, { detail: 'full' }, signal);
      expect(failure).toMatchObject(GONE);
      expect(tools.clock.elapsedMs()).toBe(2_000);
      expect(sent?.signal.aborted).toBe(true);
    });
  });

  describe('and a cursor', () => {
    const THREE = [1, 2, 3].map((day) =>
      sparseRecord(day, { publisher: { country: 'BR' } }, onDay(day)),
    );
    /** The second page of `country: 'BR', limit: 1`, from before the tool had this input. */
    const ISSUED_BEFORE =
      'eyJ2IjoxLCJxIjoiZm5aTkdvTjdrRWFDeDBMRyIsInAiOnsiYiI6IjIwMjUtMDEtMDNUMDA6MDA6MDBaIiwiayI6MSwicyI6MH0sIm4iOjN9';

    it.each([
      ['summary', 'full'],
      ['full', 'summary'],
      [undefined, 'full'],
      ['full', undefined],
    ])('go on from %s to %s', async (before, then) => {
      serve(THREE);
      serveFile(TIDAL);
      const input = { country: 'BR', limit: 1 };
      const { data: first } = await search({ ...input, detail: before });
      const next = await search({ ...input, cursor: first.next_cursor, detail: then });
      expect(titlesOf(next)).toEqual(['Record 2']);
      expect(next.data.journals[0] && 'policy' in next.data.journals[0]).toBe(then === 'full');
    });

    it.each([undefined, 'summary', 'full'])('issued earlier goes on with %s', async (detail) => {
      serve(THREE);
      serveFile(TIDAL);
      const next = await search({ country: 'BR', cursor: ISSUED_BEFORE, detail, limit: 1 });
      expect(titlesOf(next)).toEqual(['Record 2']);
      expect(next.data.total).toBe(3);
    });

    it('is still refused beside another changed input', async () => {
      serve(THREE);
      const { data } = await search({ country: 'BR', limit: 1 });
      const failure = await tools.askFailing(searchJournalsTool, {
        country: 'AR',
        cursor: data.next_cursor,
        detail: 'full',
      });
      expect(failure.data.reason).toBe('invalid_cursor');
    });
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
