/**
 * @fileoverview `oajournals_search_articles` as a client meets it: what each
 * filter finds, which authors a match is owed to, the lookup of a list of DOIs,
 * what each empty or partial answer says, and the same data on both surfaces.
 * Only the network and the clock are faked.
 * @module tests/mcp-server/tools/search-articles.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { searchArticlesTool } from '@/mcp-server/tools/definitions/search-articles.tool.js';
import { searchJournalsTool } from '@/mcp-server/tools/definitions/search-journals.tool.js';
import { FIFTY_INSTITUTIONS } from '../../fixtures/search/institution-names.js';
import {
  describeLiveTool,
  expectFailure,
  expectSharedFailure,
} from '../../fixtures/search/live-tool-suite.js';
import {
  filedUnder,
  ORCID,
  onDay,
  RICH_ARTICLE,
  RICH_ARTICLE_EXTRAS,
  RICH_ARTICLE_ROW,
  SPARSE_ARTICLE,
  SPARSE_ARTICLE_ROW,
  withDoi,
} from '../../fixtures/search/records.js';
import { fieldsOf, type ToolInput, useSearchTools } from '../../fixtures/search/tool-calls.js';
import type { RawRecord, SearchAnswer } from '../../helpers/fixtures.js';
import { oversizedResponse } from '../../helpers/oversized.js';
import { recordId, sparseRecord } from '../../helpers/simulated-index.js';
import { movedTo } from '../../helpers/tool-call.js';
import { hang } from '../../helpers/upstream.js';

const tools = useSearchTools();
const search = (input: ToolInput) => tools.ask(searchArticlesTool, input);
const failing = (input: ToolInput) => tools.askFailing(searchArticlesTool, input);
const serve = (articles: readonly RawRecord[]) => tools.serve({ articles });
const titlesOf = ({ data }: Awaited<ReturnType<typeof search>>) =>
  data.articles.map(({ title }) => title);

const EVERY_INCLUDE = ['abstract', 'authors', 'keywords'];
const NEWEST =
  'Latest publication month first, forthcoming issues included. Articles from the same month come in no fixed order, so pages can overlap or miss a few, and only the first 1,000 are reachable. Use sort id for a complete list.';
const BEST_MATCH =
  'Articles with every term in the title first, then other matches; most recently added first in each group.';

const VALIDATION = { code: JsonRpcErrorCode.ValidationError, retryable: false };
const CONFLICT = {
  ...VALIDATION,
  recovery:
    'Look up dois on their own, with include if needed, and run a separate search for the other filters.',
};
const MISSING = {
  ...VALIDATION,
  recovery:
    'Give at least one of query, title, author, orcid, affiliation, issns, subject, country, or dois.',
};
const BAD_IDENTIFIER = {
  ...VALIDATION,
  recovery:
    "Check the ISSN or ORCID iD for a typo. To find a journal's ISSN, call oajournals_check_journals with its title.",
};

describe('what every live search promises', () => {
  describeLiveTool(tools, {
    listInput: 'affiliation',
    optionalInputs: [
      'title',
      'author',
      'orcid',
      'affiliation',
      'issns',
      'subject',
      'country',
      'year_from',
      'year_to',
      'added_since',
      'dois',
      'include',
      'sort',
      'limit',
    ],
    other: { input: { query: 'reef' }, tool: searchJournalsTool },
    textInput: 'query',
    tool: searchArticlesTool,
    unknownValueRecovery:
      'Call oajournals_list_reference with topic subjects or countries and part of the name in contains, then pass a returned value.',
  });
});

describe('an article', () => {
  it('has every field its record fills, on both surfaces', async () => {
    serve([RICH_ARTICLE]);
    const { data } = await search({
      affiliation: 'university of example',
      author: 'varnholt',
      include: EVERY_INCLUDE,
      query: 'corals',
    });
    expect(data).toEqual({
      articles: [
        { ...RICH_ARTICLE_ROW, ...RICH_ARTICLE_EXTRAS, matched_authors: ['Ilse Varnholt'] },
      ],
      filters_applied: { affiliation: ['university of example'], author: 'varnholt' },
      index_query: expect.stringContaining('bibjson.title:"corals"'),
      order_applied: BEST_MATCH,
      query_read_as: 'corals',
      searched_at: '2026-12-22T12:00:00.000Z',
      total: 1,
    });
  });

  it('leaves out what its record lacks, and says so in the text', async () => {
    serve([SPARSE_ARTICLE]);
    const { data, rows } = await search({ query: 'reef' });
    expect(data.articles).toEqual([SPARSE_ARTICLE_ROW]);
    expect(rows[0]).toMatch(/^- \*\*not recorded\*\*\n/);
    expect(fieldsOf(rows[0])).toMatchObject({
      'Authors, 0 in all': 'not recorded',
      DOI: 'not recorded',
      'Full text': 'not recorded',
      Journal:
        'not recorded · ISSN not recorded · publisher not recorded · volume not recorded · issue not recorded · pages not recorded',
      Published: 'year not recorded, month not recorded',
    });
  });

  it('says that a record without authors has none, when they were asked for', async () => {
    serve([SPARSE_ARTICLE]);
    const { data, rows } = await search({ include: EVERY_INCLUDE, query: 'reef' });
    expect(data.articles).toEqual([
      { ...SPARSE_ARTICLE_ROW, author_details: [], keywords: ['reef'] },
    ]);
    expect(fieldsOf(rows[0])['Author details']).toBe('not recorded');
  });

  it.each([
    { added: ['abstract'], include: 'abstract' },
    { added: ['affiliations', 'author_details'], include: ['authors'] },
    { added: ['keywords'], include: ['keywords'] },
    { added: [], include: [] },
  ])('gains $added with include $include', async ({ added, include }) => {
    serve([RICH_ARTICLE]);
    const { data } = await search({ include, query: 'corals' });
    const extras = Object.entries(RICH_ARTICLE_EXTRAS).filter(([name]) => added.includes(name));
    expect(data.articles).toEqual([{ ...RICH_ARTICLE_ROW, ...Object.fromEntries(extras) }]);
  });

  it('comes as plain text on both surfaces, from a search and from a lookup', async () => {
    serve([
      sparseRecord('marked', {
        abstract: '<h4>Background</h4>Uptake at 10<sup>5</sup> &amp;#956;m',
        author: [{ affiliations: ['Texas A&amp;M University'], name: 'Zo&euml; Varga' }],
        identifier: [{ id: '10.5555/marked', type: 'doi' }],
        keywords: ['<i>Penaeus</i>'],
        title: 'Kuruma Prawn (&lt;i&gt;Penaeus japonicus&lt;/i&gt;)',
      }),
    ]);
    const plain = {
      abstract: 'Background\nUptake at 10^5 μm',
      affiliations: ['Texas A&M University'],
      author_details: [{ affiliation_numbers: [1], name: 'Zoë Varga' }],
      authors: ['Zoë Varga'],
      keywords: ['Penaeus'],
      title: 'Kuruma Prawn (Penaeus japonicus)',
    };
    const found = await search({ include: EVERY_INCLUDE, query: 'prawn' });
    const lookedUp = await search({ dois: ['10.5555/marked'], include: EVERY_INCLUDE });
    for (const { data, rows, text } of [found, lookedUp]) {
      expect(data.articles).toMatchObject([plain]);
      expect(rows[0]).toMatch(/^- \*\*Kuruma Prawn \(Penaeus japonicus\)\*\*\n/);
      expect(text).not.toMatch(/<\/?(?:h4|i|sup)>|&(?:amp|lt|euml|#956);/);
    }
  });

  it('never shows how to reach an author', async () => {
    const author = { email: 'ilse@example.org', name: 'Ilse Varnholt', phone: '555-0100' };
    serve([sparseRecord(1, { author: [author] })]);
    const { data, text } = await search({ author: 'varnholt', include: ['authors'] });
    expect(data.articles[0]?.author_details).toEqual([{ name: 'Ilse Varnholt' }]);
    expect(`${JSON.stringify(data)}${text}`).not.toMatch(/ilse@|555-0100/);
  });

  it.each([
    ['6', 6],
    ['06', 6],
    ['June', 6],
    ['Sept.', 9],
    ['0', undefined],
  ])('dated to the month %j reads as %s', async (month, expected) => {
    serve([sparseRecord(1, { month, year: '2025' })]);
    const { data, rows } = await search({ query: 'record' });
    expect(data.articles[0]?.month).toBe(expected);
    expect(fieldsOf(rows[0]).Published).toBe(`year 2025, month ${expected ?? 'not recorded'}`);
  });
});

describe('filters', () => {
  const LIBRARY = [
    filedUnder(
      sparseRecord('fish', {
        abstract: 'Counts from one lagoon.',
        author: [
          {
            affiliations: ['Skerry Marine Station, Sweden'],
            name: 'Ilse Varnholt',
            orcid_id: `https://orcid.org/${ORCID.ilse}`,
          },
        ],
        journal: { country: 'BR', issns: ['0000-0019'] },
        title: 'Reef Fish Counts',
        year: '2018',
      }),
      'Q',
      'QL1-991',
    ),
    filedUnder(
      sparseRecord('storms', {
        abstract: 'Storms over a reef.',
        author: [{ name: 'Varnholt, I.', orcid_id: `http://orcid.org/${ORCID.ilse}` }],
        journal: { country: 'SE', issns: ['0000-0027'] },
        title: 'Lagoon Storms',
        year: '2020',
      }),
      'R',
    ),
    filedUnder(
      sparseRecord('soils', {
        author: [{ affiliations: ['Instituto do Mar, Brazil'], name: 'Amara Pellicane' }],
        journal: { country: 'BR', issns: ['0000-0035'] },
        keywords: ['reef'],
        title: 'Kelp Soils',
        year: '2022',
      }),
      'TP1-1185',
    ),
    sparseRecord('numbers', { title: 'Quiet Numbers', year: '2024' }),
  ];
  const [FISH, STORMS, SOILS] = ['Reef Fish Counts', 'Lagoon Storms', 'Kelp Soils'];

  it.each<[input: ToolInput, found: (string | undefined)[]]>([
    [{ query: 'reef' }, [FISH, STORMS, SOILS]],
    [{ query: 'REEF not lagoon' }, []],
    [{ query: 'reef NOT lagoon' }, [SOILS]],
    [{ title: 'reef' }, [FISH]],
    [{ title: 'lagoon OR kelp' }, [STORMS, SOILS]],
    [{ author: 'varnholt' }, [FISH, STORMS]],
    [{ author: 'Varnholt Ilse' }, [FISH]],
    [{ orcid: ORCID.ilse }, [FISH, STORMS]],
    [{ orcid: `https://orcid.org/${ORCID.ilse}` }, [FISH, STORMS]],
    [{ affiliation: 'marine station' }, [FISH]],
    [{ affiliation: 'station marine' }, []],
    [{ affiliation: ['sweden', 'brazil'] }, [FISH, SOILS]],
    [{ issns: '0000-0019' }, [FISH]],
    [{ issns: '0000-0027, 00000035' }, [STORMS, SOILS]],
    [{ country: 'Brazil' }, [FISH, SOILS]],
    [{ country: ['BR', 'SE'], year_from: 2020 }, [STORMS, SOILS]],
    [{ country: ['BR', 'SE'], year_to: 2020 }, [FISH, STORMS]],
    [{ country: ['BR', 'SE'], year_from: 2020, year_to: '2020' }, [STORMS]],
    [{ author: 'varnholt', country: 'BR', query: 'reef' }, [FISH]],
    [{ affiliation: 'brazil', query: 'fish' }, []],
  ])('%j finds %j', async (input, found) => {
    serve(LIBRARY);
    const answer = await search(input);
    expect(titlesOf(answer).toSorted()).toEqual(found.toSorted());
    expect(answer.data.total).toBe(found.length);
  });

  it('subject finds what is filed under it, or under a narrower one', async () => {
    tools.serveFiles();
    serve(LIBRARY);
    expect(titlesOf(await search({ subject: 'science' }))).toEqual([FISH]);
    const several = await search({ subject: ['Medicine', 'TP1-1185'] });
    expect(titlesOf(several).toSorted()).toEqual([SOILS, STORMS]);
    expect(several.data.filters_applied).toEqual({ subject: ['Medicine', 'Chemical technology'] });
  });

  it('all hold at once, and are reported as they were understood', async () => {
    tools.serveFiles();
    serve(LIBRARY);
    const answer = await search({
      affiliation: ['Skerry marine station', 'nowhere'],
      author: 'ilse',
      country: 'br',
      issns: ['0000-0019', 'ISSN 0000-0043'],
      orcid: `http://orcid.org/${ORCID.ilse}`,
      query: 'lagoon',
      subject: 'Q',
      title: 'fish',
      year_from: 2018,
      year_to: 2018,
    });
    expect(titlesOf(answer)).toEqual([FISH]);
    expect(answer.data.filters_applied).toEqual({
      affiliation: ['Skerry marine station', 'nowhere'],
      author: 'ilse',
      country: ['Brazil'],
      issns: ['0000-0019', '0000-0043'],
      orcid: ORCID.ilse,
      subject: ['Science'],
      year_from: 2018,
      year_to: 2018,
    });
    expect(answer.data.query_read_as).toMatch(/^lagoon\b.*\bfish$/);
  });

  it('swap years given in reverse, and say so', async () => {
    serve(LIBRARY);
    const { data } = await search({ country: 'BR', year_from: 2022, year_to: 2018 });
    expect(data).toMatchObject({
      filters_applied: { country: ['Brazil'], year_from: 2018, year_to: 2022 },
      notice: 'year_from 2022 is after year_to 2018, so the two were swapped.',
      total: 2,
    });
  });

  it.each([{ year_from: 999 }, { year_to: 2101 }, { year_from: 2020.5 }, { year_to: 'soon' }])(
    'refuse the year in %j',
    async (years) => {
      const { code } = await failing({ query: 'reef', ...years });
      expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    },
  );
});

describe('matched_authors', () => {
  const STATION = { affiliations: ['Skerry Marine Station, Sweden'] };
  const ilse = { name: 'Ilse Varnholt', orcid_id: `http://orcid.org/${ORCID.ilse}` };
  const teodor = { name: 'Teodor Maskelund' };
  const matched = async (author: object[], input: ToolInput) => {
    serve([sparseRecord(1, { author })]);
    const { data, rows } = await search(input);
    expect(data.total).toBe(1);
    return { names: data.articles[0]?.matched_authors, text: fieldsOf(rows[0])['Matched authors'] };
  };

  it('names the one person who meets everything asked for', async () => {
    const { names } = await matched([teodor, { ...ilse, ...STATION }], {
      affiliation: 'sweden',
      author: 'varnholt',
      orcid: ORCID.ilse,
    });
    expect(names).toEqual(['Ilse Varnholt']);
  });

  it('names everyone who does', async () => {
    const authors = [
      { ...ilse, ...STATION },
      { name: 'Oskar Lindqvane' },
      { ...teodor, ...STATION },
    ];
    const { names, text } = await matched(authors, { affiliation: ['marine station', 'peru'] });
    expect(names).toEqual(['Ilse Varnholt', 'Teodor Maskelund']);
    expect(text).toBe('Ilse Varnholt | Teodor Maskelund');
  });

  it.each([
    ['name and affiliation', { affiliation: 'sweden', author: 'varnholt' }],
    ['name and iD', { author: 'maskelund', orcid: ORCID.ilse }],
    ['the words of the name', { author: 'ilse maskelund' }],
  ])('is empty when %s belong to two people, and the text says so', async (_, input) => {
    const { names, text } = await matched([ilse, { ...teodor, ...STATION }], input);
    expect(names).toEqual([]);
    expect(text).toBe('no single author');
  });

  it.each(['science & technology', 'Science and Technology', 'science &amp; technology'])(
    'names an author under every spelling that is searched for %s',
    async (affiliation) => {
      const authors = [
        { affiliations: ['Institute of Science and Technology'], name: 'Teodor Maskelund' },
        { affiliations: ['Institute of Science & Technology'], name: 'Ilse Varnholt' },
        { affiliations: ['Institute of Science &amp; Technology'], name: 'Petra Saltmarsh' },
        { affiliations: ['Institute of Science for Technology'], name: 'Oskar Lindqvane' },
      ];
      const { names } = await matched(authors, { affiliation });
      expect(names).toEqual(['Teodor Maskelund', 'Ilse Varnholt', 'Petra Saltmarsh']);
    },
  );

  it('compares text with accents and hidden characters as it was searched', async () => {
    const author = { affiliations: ['Universit\u00e9 du Port'], name: "Se\u0301an O'Brien" };
    const { names } = await matched([author], {
      affiliation: 'Universite\u0301 du\u00ad Port',
      author: 'O\u02bcBrien Se\u00adan',
    });
    expect(names).toEqual(["Se\u0301an O'Brien"]);
  });

  it('is absent when no author was asked for', async () => {
    const { names } = await matched([ilse], { query: 'record' });
    expect(names).toBeUndefined();
  });
});

describe('text as it is sent', () => {
  // The simulated index folds accents and apostrophes in every field, so the query is what shows.
  it('is the same query for composed and decomposed accents', async () => {
    serve([sparseRecord(1)]);
    const text = {
      affiliation: 'Universit\u00e9 de Montr\u00e9al',
      author: 'M\u00fcller',
      query: '\u00e9ducation',
      title: 'th\u00e9orie',
    };
    const loose = Object.fromEntries(
      Object.entries(text).map(([name, value]) => [name, value.normalize('NFD')]),
    );
    const [composed, decomposed] = [await search(text), await search(loose)];
    expect(composed.data).toMatchObject({
      filters_applied: { affiliation: [text.affiliation], author: text.author },
      index_query:
        '(bibjson.title:"\u00e9ducation" OR bibjson.abstract:"\u00e9ducation" OR bibjson.keywords:"\u00e9ducation") AND (bibjson.title:"th\u00e9orie") AND bibjson.author.name:("M\u00fcller") AND bibjson.author.affiliations:("Universit\u00e9 de Montr\u00e9al")',
      query_read_as: '\u00e9ducation; title: th\u00e9orie',
    });
    expect(decomposed.data).toEqual({ ...composed.data, searched_at: expect.any(String) });
  });

  it('holds every spelling of an affiliation, and shows the one given', async () => {
    serve([sparseRecord(1, { author: [{ affiliations: ['King’s College London'] }] })]);
    const { data } = await search({ affiliation: "King's College London" });
    expect(data).toMatchObject({
      filters_applied: { affiliation: ["King's College London"] },
      index_query:
        'bibjson.author.affiliations:("King\'s College London" OR "King’s College London" OR "King s College London")',
      total: 1,
    });
    expect(data).not.toHaveProperty('notice');
  });
});

describe('a list of affiliations too long for every spelling', () => {
  const NOTICE =
    'Each affiliation was searched only as written: its other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.';
  const AS_GIVEN = `bibjson.author.affiliations:(${FIFTY_INSTITUTIONS.map((name) => `"${name}"`).join(' OR ')})`;
  const at = (seed: number, affiliation: string) =>
    sparseRecord(seed, { author: [{ affiliations: [affiliation], name: `Author ${seed}` }] });
  const RECORDS = [
    at(1, 'University of Science and Technology of China'),
    at(2, 'College of Physicians & Surgeons of Alberta'),
    at(3, 'Imperial College London'),
  ];

  it('is searched as given, on every page, and says so', async () => {
    const index = serve([...RECORDS, at(4, 'University of Science & Technology of China')]);
    const input = { affiliation: FIFTY_INSTITUTIONS, limit: 1, sort: 'id' };
    const pages = await tools.readAll(searchArticlesTool, input);
    expect(pages.flatMap(titlesOf).toSorted()).toEqual(['Record 1', 'Record 2', 'Record 3']);
    for (const { data } of pages) {
      expect(data).toMatchObject({ index_query: AS_GIVEN, notice: NOTICE, total: 3 });
    }
    expect(index.seen.every(({ query }) => query.startsWith(AS_GIVEN))).toBe(true);
  });

  const SORT_NOTICE = 'The query is too long for sort best_match, so added_newest was applied.';
  it.each<[count: number, notice: string | undefined, order: string]>([
    [2, undefined, BEST_MATCH],
    [10, SORT_NOTICE, 'Most recently added to DOAJ first.'],
    [12, NOTICE, BEST_MATCH],
    [30, `${SORT_NOTICE} ${NOTICE}`, 'Most recently added to DOAJ first.'],
  ])('beside 14 words gives up what %i names need', async (count, notice, order) => {
    const query = Array.from({ length: 14 }, (_, n) => `lagoon${n}`).join(' ');
    const affiliation = FIFTY_INSTITUTIONS.slice(0, count);
    const index = serve([
      sparseRecord(1, { abstract: query, author: [{ affiliations: [...affiliation] }] }),
    ]);
    const { data } = await search({ affiliation, query });
    expect(data).toMatchObject({ order_applied: order, total: 1 });
    expect(data.notice).toBe(notice);
    expect(index.seen).toHaveLength(order === BEST_MATCH ? 2 : 1);
  });

  it('keeps the notice of a sort that needs a query', async () => {
    serve(RECORDS);
    const { data } = await search({ affiliation: FIFTY_INSTITUTIONS, sort: 'best_match' });
    expect(data.notice).toBe(`Sort best_match needs a query, so newest was applied. ${NOTICE}`);
  });
});

describe('order', () => {
  /** Every fourth has the word in its title. Three are added a day, and three are out a month. */
  const REEFS = Array.from({ length: 13 }, (_, index) =>
    sparseRecord(
      index,
      {
        keywords: ['reef'],
        month: String(1 + Math.floor(index / 3)),
        title: index % 4 === 0 ? `Reef ${index}` : `Coast ${index}`,
        year: '2027',
      },
      onDay(20 - Math.floor(index / 3)),
    ),
  );
  const placeOf = (title = '') => Number(title.split(' ')[1]);
  const month = (title?: string) => -Math.floor(placeOf(title) / 3);
  const day = (title?: string) => Math.floor(placeOf(title) / 3);
  const inTitle = (title?: string) => (title?.startsWith('Reef') ? 0 : 1);

  it.each<[sort: string, text: string, keys: (title?: string) => (number | string)[]]>([
    ['best_match', BEST_MATCH, (title) => [inTitle(title), day(title)]],
    ['newest', NEWEST, (title) => [month(title)]],
    ['added_newest', 'Most recently added to DOAJ first.', (title) => [day(title)]],
    [
      'id',
      'Record ID order, which carries no meaning but reaches every match.',
      (title) => [recordId(placeOf(title))],
    ],
  ])('%s reaches every match once, page by page', async (sort, text, keys) => {
    const index = serve(REEFS);
    const pages = await tools.readAll(searchArticlesTool, { limit: 5, query: 'reef', sort });
    const titles = pages.flatMap(titlesOf);
    expect(titles.toSorted()).toEqual(REEFS.map(({ bibjson }) => bibjson.title).toSorted());
    const compare = (a: string | undefined, b: string | undefined) => {
      const [left, right] = [keys(a), keys(b)];
      const at = left.findIndex((key, place) => key !== right[place]);
      return at < 0 ? 0 : (left[at] ?? 0) < (right[at] ?? 0) ? -1 : 1;
    };
    // Stable, so it moves nothing in a list that is in order.
    expect(titles.toSorted(compare)).toEqual(titles);

    const [first] = pages;
    for (const { data } of pages) {
      expect(data).toMatchObject({ order_applied: text, total: 13 });
      expect(data.index_query).toBe(
        '(bibjson.title:"reef" OR bibjson.abstract:"reef" OR bibjson.keywords:"reef")',
      );
    }
    const url = `https://doaj.org/api/v4/search/articles/${encodeURIComponent(first?.data.index_query ?? '')}?page=1&pageSize=50&sort=id.exact:asc`;
    const again = (await index.respond(new Request(url)).json()) as SearchAnswer;
    expect(again.total).toBe(13);
  });

  it('is best_match with a query and newest without', async () => {
    serve(REEFS);
    expect((await search({ query: 'reef' })).data.order_applied).toBe(BEST_MATCH);
    expect((await search({ title: 'reef' })).data.order_applied).toBe(NEWEST);
  });

  it.each([undefined, 'best_match'])(
    'gives up title matches first, by sort %s, for a query only that makes too long',
    async (sort) => {
      const words = Array.from({ length: 28 }, (_, at) => `lagoon${at}`);
      const query = words.join(' ');
      const filed = Array.from({ length: 7 }, (_, index) =>
        sparseRecord(
          index,
          index % 2 ? { title: query } : { abstract: query, title: 'Coast' },
          onDay(1 + index),
        ),
      );
      serve(filed);
      const input = { limit: 3, query, ...(sort && { sort }) };
      const pages = await tools.readAll(searchArticlesTool, input);
      // Newest first, title matches among the rest.
      expect(pages.flatMap(titlesOf)).toEqual(
        filed.toReversed().map(({ bibjson }) => bibjson.title),
      );
      for (const { data } of pages) {
        expect(data).toMatchObject({
          notice: 'The query is too long for sort best_match, so added_newest was applied.',
          order_applied: 'Most recently added to DOAJ first.',
          total: 7,
        });
      }
    },
  );

  it('has nothing past the last match, once the matches left were removed', async () => {
    const index = serve(REEFS);
    const { data: first } = await search({ limit: 5, query: 'reef' });
    index.articles.splice(0);
    const { data } = await search({ cursor: first.next_cursor, limit: 5, query: 'reef' });
    expect(data).toMatchObject({ articles: [], total: 13 });
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('goes on beside another include', async () => {
    serve(REEFS);
    const { data: first } = await search({ limit: 12, query: 'reef' });
    const { data } = await search({
      cursor: first.next_cursor,
      include: ['keywords'],
      query: 'reef',
    });
    expect(data.articles).toMatchObject([{ keywords: ['reef'] }]);
  });
});

describe('page size', () => {
  const SIXTY = Array.from({ length: 60 }, (_, index) => sparseRecord(index));

  it('is 10 unless asked otherwise', async () => {
    serve(SIXTY);
    const { data } = await search({ query: 'record' });
    expect(data.articles).toHaveLength(10);
    expect(data).not.toHaveProperty('notice');
  });

  it('is lowered to 50, and says so', async () => {
    serve(SIXTY);
    const { data } = await search({ limit: 80, query: 'record' });
    expect(data.articles).toHaveLength(50);
    expect(data.next_cursor).toBeDefined();
    expect(data.notice).toBe('Requested limit 80; applied 50, the most one call takes.');
  });
});

describe('criteria', () => {
  it.each<[input: ToolInput]>([
    [{}],
    [{ year_from: 2020, year_to: 2021 }],
    [{ added_since: '2026-06-01' }],
    [{ added_since: '2026-06-01', year_from: 2020 }],
    [{ include: EVERY_INCLUDE, limit: 5, sort: 'id' }],
    [{ dois: ['', ' '], query: '  ' }],
  ])('are missing from %j', async (input) => {
    expectFailure(await failing(input), 'missing_criteria', MISSING);
    expect(tools.upstream.calls).toHaveLength(0);
  });

  it.each([
    { query: 'reef', title: 'the of' },
    { title: 'NOT reef' },
    { author: '--' },
    { affiliation: ['Skerry', '…'] },
  ])('without a word to search for in %j are refused', async (input) => {
    expectSharedFailure(await failing(input), 'invalid_query');
    expect(tools.upstream.calls).toHaveLength(0);
  });

  it('with a mistyped identifier are refused, and every bad one is named', async () => {
    const failure = await failing({
      issns: ['0000-0019', '0000-0018', '1234'],
      orcid: '0000-0000-1000-0014',
    });
    expectFailure(failure, 'invalid_identifier', BAD_IDENTIFIER);
    for (const bad of ['0000-0018', '1234', '0000-0000-1000-0014']) {
      expect(failure.message).toContain(bad);
    }
    expect(failure.message).not.toContain('0000-0019');
    expect(tools.upstream.calls).toHaveLength(0);
  });
});

describe('notices', () => {
  const FEWER = 'Drop a word, or join variants with OR.';
  const WORDS = `No article matches every word. ${FEWER}`;
  const NAME =
    'Names are stored as deposited, often with initials. Try the family name alone, or orcid.';
  const PLACE =
    'Affiliations are stored as deposited, accents included, and about one article in seven has none. Try a shorter name, the spelling with or without accents, or put the place in query.';
  const ISSNS =
    'These journals may have no article records. Call oajournals_check_journals with the ISSNs and detail full, which counts them.';
  const IDS = 'Only about one article in eight records any ORCID iD. Try the name in author.';
  const dropOneOf = (conditions: string) =>
    `No article meets every condition. Drop one of: ${conditions}.`;

  it.each<[input: ToolInput, notice: string]>([
    [{ query: 'kelp' }, WORDS],
    [{ title: 'kelp' }, WORDS],
    [{ author: 'nemo' }, NAME],
    [{ affiliation: 'atlantis' }, PLACE],
    [{ issns: '0000-0043' }, ISSNS],
    [{ orcid: ORCID.nobody }, IDS],
    [
      { country: 'BR' },
      'Call oajournals_search_journals with the same country to see which journals are listed there.',
    ],
    [{ country: 'BR', year_to: 1999 }, dropOneOf('country, year_to')],
    [{ country: 'BR', query: 'kelp' }, `${FEWER} ${dropOneOf('query, country')}`],
    [{ query: 'kelp', title: 'moss' }, WORDS],
    // The word is there, so only the year is in the way.
    [{ query: 'record', year_from: 2099 }, `${FEWER} ${dropOneOf('query, year_from')}`],
    [
      {
        affiliation: 'atlantis',
        author: 'nemo',
        issns: '0000-0043',
        orcid: ORCID.nobody,
        query: 'kelp',
      },
      `${FEWER} ${NAME} ${PLACE} ${ISSNS} ${IDS}`,
    ],
    [
      { limit: 51, query: '(kelp) or moss', title: 'not (moss)' },
      `Requested limit 51; applied 50, the most one call takes. Parentheses are ignored. See query_read_as for how the words were combined. Lowercase or and not are searched as ordinary words. Write OR or NOT in capitals to combine terms. ${WORDS}`,
    ],
  ])('for %j, which finds nothing, say what to do', async (input, notice) => {
    serve([sparseRecord(1)]);
    const { data, text } = await search(input);
    expect(data).toMatchObject({ articles: [], notice, total: 0 });
    expect(data).not.toHaveProperty('next_cursor');
    expect(text).toContain(notice);
  });

  it('send a subject without articles to the journals filed there', async () => {
    tools.serveFiles();
    serve([]);
    const { data } = await search({ subject: 'Nursing' });
    expect(data.notice).toBe(
      'Call oajournals_search_journals with the same subject to see which journals are listed there.',
    );
    const both = await search({ country: 'BR', subject: 'Nursing' });
    expect(both.data.notice).toBe(dropOneOf('subject, country'));
  });

  it('say once that wildcards were ignored in the text, and once in the names', async () => {
    serve([sparseRecord(1)]);
    const { data } = await search({
      affiliation: 'Hospital*',
      author: 'garc*',
      query: 'antibiotic*',
      title: 'wom?n',
    });
    expect(data.query_read_as).toBe('antibiotic; title: "wom n"');
    expect(data.filters_applied).toEqual({ affiliation: ['Hospital'], author: 'garc' });
    expect(data.notice).toBe(
      `Wildcards (* and ?) are not supported and were ignored. Join the variants with OR, as in antibiotic OR antibiotics. Wildcards (* and ?) in author and affiliation were ignored. Only whole words match there. ${FEWER} ${NAME} ${PLACE}`,
    );
  });

  it('say that best_match became newest without a query', async () => {
    serve([sparseRecord(1, { journal: { country: 'BR' } })]);
    const { data } = await search({ country: 'BR', sort: 'best_match' });
    expect(data).toMatchObject({
      notice: 'Sort best_match needs a query, so newest was applied.',
      order_applied: NEWEST,
      total: 1,
    });
  });

  it('say that later articles can not be reached at the end of the window', async () => {
    serve(Array.from({ length: 1_010 }, (_, index) => sparseRecord(index, { year: '2025' })));
    const { data: first } = await search({ limit: 1, title: 'record' });
    const cursor = movedTo(first.next_cursor, { k: 985 });
    const { data } = await search({ cursor, limit: 40, title: 'record' });
    expect(data.articles).toHaveLength(15);
    expect(data).toMatchObject({
      notice:
        'Only the first 1,000 records are reachable in this order. Narrow the filters, or use sort id.',
      total: 1_010,
    });
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('come in the order they are documented in', async () => {
    serve([]);
    const { data } = await search({ query: 'kelp', year_from: 2022, year_to: 2018 });
    expect(data.notice).toMatch(
      /^year_from 2022 is after year_to 2018, so the two were swapped\. Drop a word, or join variants with OR\. No article meets every condition\. Drop one of: query, year_from, year_to\.$/,
    );
  });
});

describe('added_since', () => {
  const at = (title: string, createdDate: string, more: Record<string, unknown> = {}) =>
    sparseRecord(
      title,
      { journal: { country: 'BR' }, keywords: ['reef'], title, ...more },
      createdDate,
    );
  const BEFORE = at('before', '2026-05-31T23:19:42Z', { year: '2026' });
  const FIRST = at('first', '2026-06-01T00:01:31Z', { year: '2024' });
  const LATER = at('later', '2026-07-09T10:00:00Z', { year: '2026' });

  it('keeps what was first added on that day or after it, and is reported', async () => {
    serve([BEFORE, FIRST, LATER]);
    const answer = await search({ added_since: '2026-06-01', query: 'reef', sort: 'id' });
    expect(titlesOf(answer).toSorted()).toEqual(['first', 'later']);
    expect(answer.data).toMatchObject({
      filters_applied: { added_since: '2026-06-01' },
      index_query:
        '(bibjson.title:"reef" OR bibjson.abstract:"reef" OR bibjson.keywords:"reef") AND created_date:[2026-06-01 TO 2100-01-01]',
      total: 2,
    });
    expect(answer.data).not.toHaveProperty('notice');
  });

  it('shows the day on every row, in the text too, and from a lookup', async () => {
    serve([
      at('first', '2026-06-01T00:01:31Z', { identifier: [{ id: '10.5555/a', type: 'doi' }] }),
    ]);
    for (const input of [{ query: 'reef' }, { dois: ['10.5555/a'] }]) {
      const { data, rows } = await search(input);
      expect(data.articles).toMatchObject([{ added_on: '2026-06-01' }]);
      expect(fieldsOf(rows[0])['Added on']).toBe('2026-06-01');
    }
  });

  it('holds beside the other filters', async () => {
    serve([BEFORE, FIRST, LATER]);
    const input = {
      added_since: '2026-06-01',
      country: 'BR',
      title: 'first OR before',
      year_to: 2025,
    };
    const answer = await search(input);
    expect(titlesOf(answer)).toEqual(['first']);
    expect(answer.data.filters_applied).toEqual({
      added_since: '2026-06-01',
      country: ['Brazil'],
      year_to: 2025,
    });
  });

  it.each(['added_newest', 'best_match', 'id', 'newest'])(
    'reaches every match once by sort %s, several added in one instant',
    async (sort) => {
      const added = Array.from({ length: 13 }, (_, index) =>
        at(index % 3 ? `Coast ${index}` : `Reef ${index}`, `2026-06-0${1 + (index % 4)}T00:00:00Z`),
      );
      serve([BEFORE, ...added]);
      const input = { added_since: '2026-06-01', limit: 5, query: 'reef', sort };
      const pages = await tools.readAll(searchArticlesTool, input);
      expect(pages.flatMap(titlesOf).toSorted()).toEqual(
        added.map(({ bibjson }) => bibjson.title).toSorted(),
      );
      const { next_cursor: cursor } = pages[0]?.data ?? {};
      for (const other of [{ added_since: '2026-06-02' }, { added_since: '' }]) {
        expectSharedFailure(await failing({ ...input, ...other, cursor }), 'invalid_cursor');
      }
    },
  );

  it('is unset when blank, and has to be a day of the calendar', async () => {
    serve([BEFORE, FIRST]);
    expect((await search({ added_since: ' ', query: 'reef' })).data).toMatchObject({
      filters_applied: {},
      total: 2,
    });
    for (const added_since of ['2026-02-30', 'June 2026', '2026-6-1']) {
      const { code } = await failing({ added_since, query: 'reef' });
      expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    }
  });

  it.each<[input: ToolInput, before: string]>([
    [{ query: 'reef' }, ''],
    [{ affiliation: 'atlantis', author: 'nemo', issns: '0000-0043', orcid: ORCID.nobody }, ''],
    [{ country: 'BR', query: 'kelp', year_from: 2020 }, ''],
    [
      { country: 'BR', year_from: 2022, year_to: 2018 },
      'year_from 2022 is after year_to 2018, so the two were swapped. ',
    ],
  ])('that finds nothing beside %j asks for no other change', async (input, before) => {
    serve([BEFORE, FIRST, LATER]);
    const { data, text } = await search({ ...input, added_since: '2027-01-01' });
    const notice = `${before}No article that meets the other conditions was added to DOAJ on or after 2027-01-01. Leave out added_since to see earlier ones.`;
    expect(data).toMatchObject({ articles: [], notice, total: 0 });
    expect(text).toContain(notice);
  });
});

describe('looking up DOIs', () => {
  const lookUp = (dois: unknown, more: ToolInput = {}) => search({ dois, ...more });
  const NONE = { deferred_dois: [], invalid_dois: [], unmatched_dois: [] };
  const UNMATCHED = (count: number) =>
    `DOIs without an article record: ${count}. Depositing articles is optional, so this does not show closed access or an unlisted journal: pass the journal's ISSN to oajournals_check_journals.`;

  it('returns the articles in the order given, whatever way each DOI is written', async () => {
    serve([
      withDoi('a', '10.5555/Alpha'),
      withDoi('b', '10.5555/beta'),
      withDoi('c', '10.5555/gamma'),
    ]);
    const answer = await lookUp([
      'https://doi.org/10.5555/GAMMA',
      '10.5555/alpha',
      'doi:10.5555/Beta',
      'http://dx.doi.org/10.5555/gamma',
      '10.5555/ALPHA',
    ]);
    expect(answer.data).toEqual({
      ...NONE,
      articles: [
        expect.objectContaining({ doi: '10.5555/gamma', title: 'c' }),
        expect.objectContaining({ doi: '10.5555/alpha', title: 'a' }),
        expect.objectContaining({ doi: '10.5555/beta', title: 'b' }),
      ],
      filters_applied: {},
      order_applied: 'In the order the DOIs were given.',
      searched_at: '2026-12-22T12:00:00.000Z',
      total: 3,
    });
  });

  it('reads a DOI through the punctuation and link parts copied with it', async () => {
    serve([withDoi('a', '10.5555/alpha'), withDoi('b', '10.5555/beta.')]);
    for (const text of [
      '10.5555/alpha.',
      '(10.5555/Alpha)',
      'doi.org/10.5555/alpha/',
      'https://doi.org/10.5555/alpha?utm_source=x',
    ]) {
      expect((await lookUp([text])).data).toMatchObject({
        ...NONE,
        articles: [{ doi: '10.5555/alpha', title: 'a' }],
      });
    }
    // One that ends in a full stop is found as it stands.
    expect((await lookUp(['10.5555/beta.'])).data).toMatchObject({
      ...NONE,
      articles: [{ doi: '10.5555/beta.', title: 'b' }],
    });
  });

  it('counts two spellings of one DOI once, and names a miss as it was first written', async () => {
    serve([withDoi('a', '10.5555/alpha')]);
    const { data } = await lookUp([
      '10.5555/alpha,',
      '10.5555/alpha',
      '10.5555/gone.',
      '10.5555/gone',
    ]);
    expect(data).toMatchObject({
      ...NONE,
      articles: [{ doi: '10.5555/alpha' }],
      total: 1,
      unmatched_dois: ['10.5555/gone.'],
    });
  });

  it('fills a row as a search does, with what include adds', async () => {
    serve([RICH_ARTICLE]);
    const { data } = await lookUp('10.5555/tidal.2026.0042', { include: EVERY_INCLUDE });
    expect(data.articles).toEqual([{ ...RICH_ARTICLE_ROW, ...RICH_ARTICLE_EXTRAS }]);
  });

  it('names the DOI that was asked for, of a record that holds two', async () => {
    serve([withDoi('two', '10.5555/first', '10.5555/second')]);
    expect((await lookUp(['10.5555/second'])).data.articles).toMatchObject([
      { doi: '10.5555/second', title: 'two' },
    ]);
    // One row for each, so that every DOI given turns up in the answer.
    const { data } = await lookUp(['10.5555/second', '10.5555/first']);
    expect(data).toMatchObject({
      ...NONE,
      articles: [
        { doi: '10.5555/second', title: 'two' },
        { doi: '10.5555/first', title: 'two' },
      ],
      total: 2,
    });
  });

  it('returns both records of one DOI', async () => {
    serve([
      withDoi('b', '10.5555/other'),
      withDoi('one', '10.5555/twin'),
      withDoi('two', '10.5555/TWIN'),
    ]);
    const answer = await lookUp(['10.5555/twin', '10.5555/other']);
    expect(titlesOf(answer).slice(0, 2).toSorted()).toEqual(['one', 'two']);
    expect(titlesOf(answer)[2]).toBe('b');
    expect(answer.data).toMatchObject({ ...NONE, total: 3 });
  });

  it('gives back unmatched and invalid entries as they were written', async () => {
    serve([withDoi('a', '10.5555/alpha')]);
    const { data } = await lookUp([
      'https://doi.org/10.5555/Nowhere',
      'Reef Fish Counts',
      '10.5555/alpha',
      '11.5555/alpha',
    ]);
    expect(data).toMatchObject({
      articles: [{ title: 'a' }],
      deferred_dois: [],
      invalid_dois: ['Reef Fish Counts', '11.5555/alpha'],
      notice: `${UNMATCHED(1)} Entries that are not DOIs: 2, listed in invalid_dois. Search for those articles by title.`,
      total: 1,
      unmatched_dois: ['https://doi.org/10.5555/Nowhere'],
    });
  });

  it('asks for nothing when no entry is a DOI', async () => {
    const { data } = await lookUp(['Reef Fish Counts']);
    expect(data).toMatchObject({ ...NONE, articles: [], invalid_dois: ['Reef Fish Counts'] });
    expect(tools.upstream.calls).toHaveLength(0);
  });

  it('looks up 200 distinct DOIs, and hands back the rest', async () => {
    const given = Array.from({ length: 201 }, (_, index) => `10.5555/N${index}`);
    serve([withDoi('first', '10.5555/n0'), withDoi('last', '10.5555/n200')]);
    const whole = await lookUp([...given.slice(0, 200), '10.5555/n0', 'doi:10.5555/n199']);
    expect(whole.data).toMatchObject({ articles: [{ title: 'first' }], deferred_dois: [] });
    expect(whole.data.unmatched_dois).toEqual(given.slice(1, 200));

    const { data } = await lookUp(given);
    expect(titlesOf({ data } as typeof whole)).toEqual(['first']);
    expect(data.deferred_dois).toEqual(['10.5555/N200']);
    expect(data.unmatched_dois).toEqual(given.slice(1, 200));
    expect(data.notice).toBe(
      `${UNMATCHED(199)} DOIs not looked up: 1. Pass deferred_dois as dois in another call.`,
    );
  });

  /** So long that they take two requests. */
  const LONG = Array.from({ length: 70 }, (_, index) => `10.5555/${'Long-'.repeat(12)}${index}`);

  it('defers the DOIs of a batch that failed, and never calls them unmatched', async () => {
    const lost: string[] = [];
    tools.serve(
      { articles: LONG.slice(0, 69).map((doi) => withDoi(doi, doi)) },
      (request, index) => {
        const query = decodeURIComponent(new URL(request.url).pathname);
        if (!query.includes(`"${LONG[68]?.toLowerCase()}"`)) return index.respond(request);
        lost.push(...LONG.filter((doi) => query.includes(`"${doi.toLowerCase()}"`)));
        return new Response('', { status: 403 });
      },
    );
    const answer = await lookUp([LONG[69], '10.5555/absent', ...LONG.slice(0, 69)]);
    expect(lost.length).toBeGreaterThan(1);
    expect(lost.length).toBeLessThan(69);
    expect(answer.data.deferred_dois).toEqual(lost);
    expect(titlesOf(answer)).toEqual(LONG.slice(0, 69).filter((doi) => !lost.includes(doi)));
    expect(answer.data.unmatched_dois).toEqual([LONG[69], '10.5555/absent']);
    expect(answer.data.notice).toMatch(
      new RegExp(
        `DOIs not looked up: ${lost.length}\\. .*403.* Pass deferred_dois as dois in another call\\.$`,
      ),
    );
  });

  it('fails when no batch could be read', async () => {
    tools.serve({}, () => new Response('', { status: 403 }));
    expectSharedFailure(await failing({ dois: LONG }), 'upstream_unavailable');
  });

  it('returns every match, whatever limit and sort say', async () => {
    serve(['c', 'a', 'b'].map((name) => withDoi(name, `10.5555/${name}`)));
    const answer = await lookUp(['10.5555/b', '10.5555/c', '10.5555/a'], { limit: 1, sort: 'id' });
    expect(titlesOf(answer)).toEqual(['b', 'c', 'a']);
    expect(answer.data).not.toHaveProperty('next_cursor');
  });

  it.each<[name: string, value: unknown]>([
    ['query', 'reef'],
    ['title', 'reef'],
    ['author', 'varnholt'],
    ['orcid', ORCID.ilse],
    ['affiliation', 'Sweden'],
    ['issns', '0000-0019'],
    ['subject', 'Q'],
    ['country', 'BR'],
    ['year_from', 2020],
    ['year_to', 2020],
    ['added_since', '2026-06-01'],
    ['cursor', 'e30'],
  ])('can not be combined with %s', async (name, value) => {
    const failure = await failing({ dois: ['10.5555/alpha'], [name]: value });
    expectFailure(failure, 'conflicting_filters', CONFLICT);
    expect(failure.message).toContain(name);
    expect(tools.upstream.calls).toHaveLength(0);
  });

  it('takes at most 1,000 entries', async () => {
    const { code } = await failing({ dois: Array.from({ length: 1_001 }, () => '10.5555/a') });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

describe('cross-author mismatch notice (#28)', () => {
  const mixed = [
    sparseRecord('matched', {
      author: [{ affiliations: ['University of Bern'], name: 'Martin Müller' }],
      title: 'Nursing matched',
    }),
    sparseRecord('split', {
      author: [
        { affiliations: ['University of Bern'], name: 'Wolf Hautz' },
        { affiliations: ['University of Cologne'], name: 'Martin Müller' },
      ],
      title: 'Nursing split',
    }),
  ];

  it('notes partial cross-author mismatches on both structuredContent and content[]', async () => {
    serve(mixed);
    const { data, text } = await search({
      affiliation: ['University of Bern'],
      author: 'Müller',
      query: 'nursing',
    });
    expect(data.total).toBe(2);
    expect(data.articles.map((a) => a.matched_authors)).toEqual([['Martin Müller'], []]);
    expect(data.notice).toBe(
      '1 of 2 articles on this page has no single author matching every word or filter (matched_authors is empty); total counts such articles too.',
    );
    expect(text).toContain(data.notice);
  });

  it('notes all-unmatched pages on both structuredContent and content[]', async () => {
    serve([
      sparseRecord('k1', { author: [{ name: 'Klaus Wakonig' }, { name: 'Elisabeth Müller' }] }),
      sparseRecord('k2', { author: [{ name: 'Klaus Schaper' }, { name: 'Thomas Müller' }] }),
      sparseRecord('k3', { author: [{ name: 'Klaus Meier' }, { name: 'Anna Müller' }] }),
      sparseRecord('k4', { author: [{ name: 'Klaus Becker' }, { name: 'Peter Müller' }] }),
    ]);
    const { data, text } = await search({ author: 'Klaus Müller', limit: 4 });
    expect(data.total).toBe(4);
    expect(data.articles.every((a) => a.matched_authors?.length === 0)).toBe(true);
    expect(data.notice).toBe(
      '4 of 4 articles on this page have no single author matching every word or filter (matched_authors is empty); total counts such articles too.',
    );
    expect(text).toContain(data.notice);
  });

  it('uses singular article wording on a single-row unmatched page', async () => {
    serve([
      sparseRecord('solo', { author: [{ name: 'Klaus Wakonig' }, { name: 'Elisabeth Müller' }] }),
    ]);
    const { data, text } = await search({ author: 'Klaus Müller' });
    expect(data.notice).toBe(
      '1 of 1 article on this page has no single author matching every word or filter (matched_authors is empty); total counts such articles too.',
    );
    expect(text).toContain(data.notice);
  });

  it('omits the notice when every row matches (including orcid-only), on zero hits, and on DOI lookups', async () => {
    serve([
      sparseRecord('ok', {
        author: [{ name: 'Ilse Varnholt', orcid_id: `https://orcid.org/${ORCID.ilse}` }],
        identifier: [{ id: '10.5555/ok', type: 'doi' }],
      }),
    ]);
    expect((await search({ orcid: ORCID.ilse })).data).not.toHaveProperty('notice');
    expect((await search({ author: 'Ilse Varnholt' })).data).not.toHaveProperty('notice');
    expect((await search({ dois: ['10.5555/ok'] })).data).not.toHaveProperty('notice');
    expect((await search({ author: 'Nobody Matching' })).data.notice).not.toMatch(
      /on this page.*no single author/i,
    );
  });

  it('documents cross-author counting in enrichment.total', () => {
    expect(searchArticlesTool.enrichment?.total.description).toMatch(
      /author.*orcid.*affiliation.*no single author/i,
    );
  });
});

describe('query, title, and author tool wiring (#29, #30, #31, #23, #36, #37)', () => {
  it('keeps and/or literal in title while expanding it to OR in query (#31)', async () => {
    serve([
      sparseRecord('andor-title', { title: 'Depression and/or anxiety in clinics' }),
      sparseRecord('anxiety-only', { title: 'Anxiety in clinics' }),
    ]);
    const byQuery = await search({ query: 'depression and/or anxiety' });
    expect(byQuery.data.query_read_as).toBe('(depression OR anxiety)');
    expect(byQuery.data.total).toBe(2);
    expect(byQuery.data).not.toHaveProperty('notice');

    const byTitle = await search({ title: 'depression and/or anxiety' });
    expect(byTitle.data.query_read_as).toBe('title: depression AND and/or AND anxiety');
    expect(byTitle.data.total).toBe(1);
    expect(byTitle.data).not.toHaveProperty('notice');
  });

  it('expands conjunction spellings on title via composeQueryClause (#30)', async () => {
    serve([sparseRecord('rd', { title: 'Research and development trends' })]);
    const { data } = await search({ title: '"research & development"' });
    expect(data.index_query).toContain('bibjson.title:"research and development"');
    expect(data.index_query).toContain('bibjson.title:"research & development"');
    expect(data.index_query).toContain('bibjson.title:"research &amp; development"');
    expect(data.total).toBe(1);
  });

  it('matches initial variants in matched_authors without false unmatched notice (#29)', async () => {
    tools.serve({}, () =>
      Response.json({
        results: [
          sparseRecord('pa', { author: [{ name: 'John PA Ioannidis' }], title: 'Meta-research' }),
        ],
        total: 1,
      }),
    );
    const { data } = await search({ author: 'John P. A. Ioannidis' });
    expect(data.articles[0]?.matched_authors).toEqual(['John PA Ioannidis']);
    expect(data).not.toHaveProperty('notice');
  });

  it('fails with non-retryable record_too_large when a single record exceeds 16 MB (#23)', async () => {
    tools.serve({}, oversizedResponse);
    const failure = await failing({ query: 'boson', limit: 1 });
    expectFailure(failure, 'record_too_large', {
      code: JsonRpcErrorCode.ServiceUnavailable,
      recovery:
        'A single article record exceeded the 16 MB limit. Narrow the filters or choose another sort order to skip it; lowering limit will not help.',
      retryable: false,
    });
  });

  it('emits a partial-page notice with next_cursor when the call deadline runs out (#23)', async () => {
    let calls = 0;
    tools.serve({}, (request) => {
      calls++;
      const url = new URL(request.url);
      const pageSize = Number(url.searchParams.get('pageSize') ?? 50);
      if (calls === 1) return oversizedResponse();
      if (calls === 2) {
        return Response.json({
          results: Array.from({ length: pageSize }, (_, i) =>
            sparseRecord(`row-${i}`, { title: `Boson ${i}` }),
          ),
          total: 20,
        });
      }
      return hang(request);
    });
    const { data, text } = await search({ limit: 4, query: 'boson', sort: 'added_newest' });
    expect(data.articles).toHaveLength(2);
    expect(data.next_cursor).toBeDefined();
    expect(data.notice).toMatch(/2 of 4 articles.*time ran out.*next_cursor/i);
    expect(text).toContain(data.notice);
  });

  it('carries updated tool and input descriptions (#27, #29, #30, #36, #37)', () => {
    expect(searchArticlesTool.description).toContain(
      'Retractions are not marked, so check a DOI with Crossref before relying on the article.',
    );
    const shape = searchArticlesTool.input.shape;
    expect(shape.query.description).toContain('saude OR saúde');
    expect(shape.title.description).not.toMatch(/accent|keyword/i);
    expect(shape.affiliation.description).not.toContain('unlike in the other inputs');
    expect(shape.author.description).toMatch(/initials/i);
    expect(shape.country.description).toMatch(/three-letter/i);
    expect(shape.country.description).toMatch(/dotted/i);
    expect(shape.include.description).toContain('affiliation_numbers');
  });

  it('renders [image] for deposited image formulas in titles, abstracts, and keywords and drops img-only abstracts (#47)', async () => {
    serve([
      sparseRecord('image-formula', {
        abstract:
          '<p>Study of <img src="https://example.org/eq.gif"/> dynamics with <alternatives><tex-math>$\\phi$</tex-math><graphic file="alt.gif"/></alternatives>.</p>',
        keywords: ['<inline-graphic file="kw.gif"/>-Laplacian'],
        title:
          'Eigenvalues of the <inline-formula><graphic file="lap.gif"/></inline-formula>-Laplacian',
      }),
      sparseRecord('img-only-abstract', {
        abstract: '<p><img src="https://example.org/graphical-abstract.png"/></p>',
        title: 'Badge Only Abstract Study',
      }),
    ]);
    const { data, rows } = await search({
      include: ['abstract', 'keywords'],
      query: 'Eigenvalues OR Badge',
      sort: 'id',
    });
    const formula = data.articles.find((a) => a.title?.includes('Laplacian'));
    const badge = data.articles.find((a) => a.title === 'Badge Only Abstract Study');
    expect(formula).toMatchObject({
      abstract: 'Study of [image] dynamics with $\\phi$.',
      keywords: ['[image]-Laplacian'],
      title: 'Eigenvalues of the [image]-Laplacian',
    });
    expect(badge).toBeDefined();
    expect(badge).not.toHaveProperty('abstract');

    const formulaRow = rows.find((r) => r.includes('Laplacian'));
    const badgeRow = rows.find((r) => r.includes('Badge Only Abstract Study'));
    expect(formulaRow).toContain('Eigenvalues of the [image]-Laplacian');
    expect(formulaRow).toContain('> Study of [image] dynamics with $\\phi$.');
    expect(fieldsOf(formulaRow)).toMatchObject({
      Keywords: '[image]-Laplacian',
    });
    expect(fieldsOf(badgeRow)).not.toHaveProperty('Abstract');
    expect(badgeRow).not.toContain('[image]');
  });

  it('expands subscript/superscript digits, look-alike characters, and emits dropped-symbol notices in query and title (#45, #46)', async () => {
    serve([
      sparseRecord('co2', {
        abstract: 'Measurements of CO2 and μg/m2 emissions.',
        title: 'Atmospheric CO2 and μCT imaging',
      }),
      sparseRecord('cpp', {
        title: 'Compiler benchmarks in C++',
      }),
    ]);

    const script = await search({ query: 'CO₂' });
    expect(script.data.query_read_as).toBe('(CO2 OR "CO sub 2")');
    expect(script.data.index_query).toBe(
      '(bibjson.title:"CO2" OR bibjson.abstract:"CO2" OR bibjson.keywords:"CO2" OR bibjson.title:"CO sub 2" OR bibjson.abstract:"CO sub 2" OR bibjson.keywords:"CO sub 2")',
    );
    expect(script.data.notice).toContain('CO₂ searches for CO');

    const quoted = await search({ title: '"CO₂ capture"' });
    expect(quoted.data.query_read_as).toBe(
      'title: ("CO₂ capture" OR "CO2 capture" OR "CO sub 2 sub capture")',
    );
    expect(quoted.data.index_query).toBe(
      '(bibjson.title:"CO₂ capture" OR bibjson.title:"CO2 capture" OR bibjson.title:"CO sub 2 sub capture")',
    );
    expect(quoted.data.notice ?? '').not.toContain('CO₂ searches for CO');

    const quotedSingle = await search({ title: '"CO₂"' });
    expect(quotedSingle.data.query_read_as).toBe('title: ("CO2" OR "CO sub 2")');
    expect(quotedSingle.data.index_query).toBe('(bibjson.title:"CO2" OR bibjson.title:"CO sub 2")');
    expect(quotedSingle.data.notice).toContain('multi-word quoted phrase');

    const lookalike = await search({ query: 'µCT AND ß-catenin AND ∆F508', title: 'μg/m²' });
    expect(lookalike.data.query_read_as).toBe(
      'µCT AND ß-catenin AND ΔF508; title: (μg/m2 OR "μg/m sup 2")',
    );
    expect(lookalike.data.index_query).toContain('bibjson.title:"µCT"');
    expect(lookalike.data.index_query).toContain('bibjson.title:"μCT"');
    expect(lookalike.data.index_query).toContain('bibjson.title:"ß-catenin"');
    expect(lookalike.data.index_query).toContain('bibjson.title:"β-catenin"');
    expect(lookalike.data.index_query).not.toContain('∆F508');
    expect(lookalike.data.index_query).toContain('bibjson.title:"ΔF508"');
    expect(lookalike.data.index_query).toContain('bibjson.title:"μg/m2"');
    expect(lookalike.data.index_query).toContain('bibjson.title:"µg/m2"');
    expect(lookalike.data.index_query).toContain('bibjson.title:"μg/m sup 2"');
    expect(lookalike.data.index_query).toContain('bibjson.title:"µg/m sup 2"');

    const cpp = await search({ query: 'C++' });
    expect(cpp.data.notice).toContain('DOAJ drops trailing symbols such as ++ and #');
  });

  it('reports typed query_read_as and drops SCRIPT_NOTICE when query or title falls back to asGiven (#45)', async () => {
    const queryTerms = Array.from({ length: 16 }, (_, i) => `compound${i}CO₂`);
    const queryText = queryTerms.join(' ');
    serve([sparseRecord('overflow', { title: queryText })]);

    const queryOverflow = await search({ query: queryText });
    expect(queryOverflow.data.index_query).toContain('"compound0CO₂"');
    expect(queryOverflow.data.index_query).not.toContain('sub 2');
    expect(queryOverflow.data.query_read_as).toBe(queryTerms.join(' AND '));
    expect(queryOverflow.data.notice).toContain('query was searched only as written');
    expect(queryOverflow.data.notice).not.toContain('CO₂ searches for CO');
    expect(queryOverflow.text).toContain(`**Query read as:** ${queryTerms.join(' AND ')}`);
    expect(queryOverflow.text).not.toContain('CO₂ searches for CO');

    // Both query and title fall back to asGiven alongside a long affiliation list.
    const bothOverflow = await search({
      affiliation: FIFTY_INSTITUTIONS,
      query: 'CO₂ "PM₂.₅"',
      title: '"CO₂ capture" H₂O',
    });
    expect(bothOverflow.data.query_read_as).toBe('CO₂ AND "PM₂.₅"; title: "CO₂ capture" AND H₂O');
    expect(bothOverflow.data.index_query).not.toContain('sub 2');
    expect(bothOverflow.data.notice).toContain(
      'query, title, and affiliation were searched only as written',
    );
    expect(bothOverflow.data.notice).not.toContain('CO₂ searches for CO');
    expect(bothOverflow.text).toContain(
      '**Query read as:** CO₂ AND "PM₂.₅"; title: "CO₂ capture" AND H₂O',
    );
    expect(bothOverflow.text).not.toContain('CO₂ searches for CO');

    // Title-only overflow with a plain non-expanding query.
    const plainQuery = Array.from({ length: 20 }, (_, i) => `lagoon${i}`).join(' ');
    const titleTerms = Array.from({ length: 22 }, (_, i) => `species${i}CO₂`);
    const titleOverflow = await search({
      query: plainQuery,
      sort: 'id',
      title: titleTerms.join(' '),
    });
    expect(titleOverflow.data.index_query).toContain('"species0CO₂"');
    expect(titleOverflow.data.index_query).not.toContain('sub 2');
    expect(titleOverflow.data.query_read_as).toBe(
      `${plainQuery.replaceAll(' ', ' AND ')}; title: ${titleTerms.join(' AND ')}`,
    );
    expect(titleOverflow.data.notice).toContain('title was searched only as written');
    expect(titleOverflow.data.notice).not.toContain('CO₂ searches for CO');
    expect(titleOverflow.text).not.toContain('CO₂ searches for CO');
  });
});
