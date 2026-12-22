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
import { recordId, sparseRecord } from '../../helpers/simulated-index.js';
import { movedTo } from '../../helpers/tool-call.js';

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
    { added: ['author_details'], include: ['authors'] },
    { added: ['keywords'], include: ['keywords'] },
    { added: [], include: [] },
  ])('gains $added with include $include', async ({ added, include }) => {
    serve([RICH_ARTICLE]);
    const { data } = await search({ include, query: 'corals' });
    const extras = Object.entries(RICH_ARTICLE_EXTRAS).filter(([name]) => added.includes(name));
    expect(data.articles).toEqual([{ ...RICH_ARTICLE_ROW, ...Object.fromEntries(extras) }]);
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

  it('reads an ampersand as the index does, never as the word "and"', async () => {
    const authors = [
      { affiliations: ['Institute of Science and Technology'], name: 'Teodor Maskelund' },
      { affiliations: ['Institute of Science & Technology'], name: 'Ilse Varnholt' },
    ];
    const { names } = await matched(authors, { affiliation: 'science & technology' });
    expect(names).toEqual(['Ilse Varnholt']);
  });

  it('is absent when no author was asked for', async () => {
    const { names } = await matched([ilse], { query: 'record' });
    expect(names).toBeUndefined();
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
  const WORDS = 'No article matches every word. Drop a word, or join variants with OR.';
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
    [{ country: 'BR', query: 'kelp' }, `${WORDS} ${dropOneOf('query, country')}`],
    [{ query: 'kelp', year_from: 2020 }, `${WORDS} ${dropOneOf('query, year_from')}`],
    [
      {
        affiliation: 'atlantis',
        author: 'nemo',
        issns: '0000-0043',
        orcid: ORCID.nobody,
        query: 'kelp',
      },
      `${WORDS} ${NAME} ${PLACE} ${ISSNS} ${IDS}`,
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
      /^year_from 2022 is after year_to 2018, so the two were swapped\. No article matches every word\. .+ No article meets every condition\. Drop one of: query, year_from, year_to\.$/,
    );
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
