/**
 * @fileoverview `oajournals_find_venues` as a client meets it: how the newest
 * articles on a topic become a list of journals, which journals are left out,
 * how long a sample is kept, what each empty or partial answer says, and the
 * same data on both surfaces. Only the network and the clock are faked.
 * @module tests/mcp-server/tools/find-venues.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { findVenuesTool } from '@/mcp-server/tools/definitions/find-venues.tool.js';
import { searchJournalsTool } from '@/mcp-server/tools/definitions/search-journals.tool.js';
import { getVenueSamples } from '@/services/init-services.js';
import { issnOf } from '../../fixtures/check/sources.js';
import { FIFTY_INSTITUTIONS } from '../../fixtures/search/institution-names.js';
import { describeLiveTool, expectSharedFailure } from '../../fixtures/search/live-tool-suite.js';
import {
  charging,
  filedUnder,
  RICH_ARTICLE,
  RICH_ARTICLE_ROW,
  RICH_JOURNAL,
  RICH_JOURNAL_ROW,
  SPARSE_JOURNAL,
  SPARSE_JOURNAL_ROW,
  SPARSE_JOURNAL_TEXT,
} from '../../fixtures/search/records.js';
import {
  fieldsOf,
  isArticleSearch,
  type ToolInput,
  useSearchTools,
} from '../../fixtures/search/tool-calls.js';
import { NO_APC_KEPT } from '../../fixtures/texts.js';
import { CALL_BUDGET_MS } from '../../helpers/call-context.js';
import type { RawRecord } from '../../helpers/fixtures.js';
import { oversizedResponse } from '../../helpers/oversized.js';
import { recordId, type SimulatedDirectory, sparseRecord } from '../../helpers/simulated-index.js';
import { hang } from '../../helpers/upstream.js';
import { csvFileAnswer, journalCsv } from '../../services/files/support.js';

const tools = useSearchTools();
const { serve } = tools;
const find = (input: ToolInput = {}) => tools.ask(findVenuesTool, { topic: 'reef', ...input });
type Answer = Awaited<ReturnType<typeof find>>;

const titlesOf = ({ data }: Answer) => data.venues.map(({ title }) => title);
const countsOf = ({ data }: Answer) =>
  Object.fromEntries(data.venues.map(({ matching_articles, title }) => [title, matching_articles]));
const examplesOf = ({ data }: Answer, at = 0) =>
  data.venues[at]?.example_articles.map(({ title }) => title);

/** Requests for articles so far. */
const articleRequests = ({ seen }: SimulatedDirectory) =>
  seen.filter(({ target }) => target === 'articles').length;

const [ONE, TWO, THREE, FOUR, FIVE] = [1, 2, 3, 4, 5].map(issnOf) as [
  string,
  string,
  string,
  string,
  string,
];

/** An article on reefs, out in a month such as `2026-05`. */
function paper(title: string, date: string, ...issns: string[]): RawRecord {
  return paperIn({ issns }, title, date);
}

/** The same, with what the record says of its journal. */
function paperIn(journal: Record<string, unknown>, title: string, date: string): RawRecord {
  const [year, month] = date.split('-');
  return sparseRecord(title, { journal, keywords: ['reef'], month, title, year });
}

const papers = (count: number, date: string, ...issns: string[]) =>
  Array.from({ length: count }, (_, index) => paper(`${issns} ${date} ${index}`, date, ...issns));

const journal = (title: string, eissn: string, bibjson: Record<string, unknown> = {}) =>
  sparseRecord(title, { eissn, title, ...bibjson });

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
      'published_since',
      'sample',
      'limit',
    ],
    other: { input: { query: 'reef' }, tool: searchJournalsTool },
    textInput: 'topic',
    tool: findVenuesTool,
  });

  it('needs a topic, and says what to give for a blank one', async () => {
    expectSharedFailure(await tools.askFailing(findVenuesTool, { topic: ' ' }), 'invalid_query');
    const { code } = await tools.askFailing(findVenuesTool, {});
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  it('describes topic keyword accent sensitivity', () => {
    const topicDesc = findVenuesTool.input.shape.topic.description ?? '';
    expect(topicDesc).toMatch(/accents count in keywords/i);
    expect(topicDesc).toContain('saude OR saúde');
  });

  it('describes institution pre-filtering and overflow fallback on sample and matching_total', () => {
    const sampleDesc = findVenuesTool.input.shape.sample.description ?? '';
    const matchingDesc = findVenuesTool.enrichment?.matching_total.description ?? '';
    expect(sampleDesc).toContain('country, language, publisher, and subject');
    expect(sampleDesc).toContain('institution');
    expect(sampleDesc).toContain('150');
    expect(sampleDesc).toContain('The other filters drop journals afterward');
    expect(matchingDesc).toContain('country, language, publisher, or subject');
    expect(matchingDesc).toContain('institution');
    expect(matchingDesc).toContain('150');
  });

  it('reports non-retryable record_too_large when a single article exceeds 16 MB', async () => {
    serve({}, oversizedResponse);
    const failure = await tools.askFailing(findVenuesTool, { sample: 1, topic: 'reef' });
    expect(failure.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(failure.data.reason).toBe('record_too_large');
    expect(failure.data.retryable).toBe(false);
    expect(failure.data.recovery?.hint).toMatch(/narrow/i);
    expect(failure.data.recovery?.hint).not.toMatch(
      /lower\w* limit|reduce\w* limit|smaller limit/i,
    );
    expect(failure.text).toContain('record_too_large');
  });
});

describe('a venue', () => {
  it('has every field of its journal and its articles, on both surfaces', async () => {
    serve({ articles: [RICH_ARTICLE], journals: [RICH_JOURNAL] });
    const { data, rows } = await find({ topic: 'the corals' });
    const { doi, record_url, title, year } = RICH_ARTICLE_ROW;
    expect(data).toEqual({
      counting_rule:
        'Counts cover only the articles sampled, 1 of 1 that match, newest first. About one listed journal in six has no article records and cannot appear here.',
      filters_applied: {},
      journals_seen: 1,
      matching_total: 1,
      order_applied: 'Most matching articles in the sample first, then the newest match.',
      query_read_as: 'corals',
      sampled: 1,
      total: 1,
      venues: [
        {
          ...RICH_JOURNAL_ROW,
          example_articles: [{ doi, record_url, title, year }],
          matching_articles: 1,
        },
      ],
    });
    expect(fieldsOf(rows[0])['Matching articles in the sample']).toBe('1');
  });

  it('leaves out what its records lack, and says so in the text', async () => {
    const bare: RawRecord = {
      bibjson: { journal: { issns: ['0000-0043'] }, keywords: ['reef'] },
      created_date: '2020-01-01T00:00:00Z',
      id: recordId('bare'),
    };
    serve({ articles: [bare], journals: [SPARSE_JOURNAL] });
    const { data, rows } = await find();
    expect(data.venues).toEqual([
      {
        ...SPARSE_JOURNAL_ROW,
        example_articles: [{ record_url: `https://doaj.org/article/${recordId('bare')}` }],
        matching_articles: 1,
      },
    ]);
    expect(fieldsOf(rows[0])).toMatchObject(SPARSE_JOURNAL_TEXT);
    expect(rows[0]).toContain('year not recorded: not recorded · DOI not recorded');
  });
});

describe('the articles shown for a venue', () => {
  it('have their titles as plain text, on both surfaces', async () => {
    const title = 'Reef Prawn <i>Penaeus</i> at 10<sup>5</sup> &amp;#956;m';
    serve({ articles: [paper(title, '2026-02', ONE)], journals: [journal('Reef Notes', ONE)] });
    const answer = await find();
    expect(examplesOf(answer)).toEqual(['Reef Prawn Penaeus at 10^5 μm']);
    expect(answer.rows[0]).toContain('year 2026: Reef Prawn Penaeus at 10^5 μm · DOI');
  });
});

describe('grouping', () => {
  it('counts the articles of each journal, and shows its two newest', async () => {
    serve({
      articles: [
        paper('June', '2026-06', ONE),
        paper('August', '2026-08', ONE),
        paper('July', '2026-07', ONE),
        paper('elsewhere', '2026-09', TWO),
      ],
      journals: [journal('Coral Quarterly', ONE), journal('Reef Reports', TWO)],
    });
    const answer = await find();
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 3, 'Reef Reports': 1 });
    expect(examplesOf(answer, 0)).toEqual(['August', 'July']);
    expect(examplesOf(answer, 1)).toEqual(['elsewhere']);
    expect(answer.data).toMatchObject({ journals_seen: 2, sampled: 4, total: 2 });
  });

  it('joins articles under a print and an electronic ISSN when a third gives both', async () => {
    serve({
      articles: [
        paper('print', '2026-03', ONE),
        paper('electronic', '2026-02', TWO),
        paper('both', '2026-01', TWO, ONE),
      ],
      journals: [journal('Coral Quarterly', TWO, { pissn: ONE })],
    });
    const answer = await find();
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 3 });
    expect(examplesOf(answer)).toEqual(['print', 'electronic']);
    expect(answer.data).toMatchObject({ journals_seen: 1, total: 1 });
  });

  it('joins them when only the journal record gives both', async () => {
    serve({
      articles: [
        paper('older', '2026-01', TWO),
        paper('newer', '2026-03', ONE),
        paper('newest', '2026-04', TWO),
      ],
      journals: [journal('Coral Quarterly', TWO, { pissn: ONE })],
    });
    const answer = await find();
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 3 });
    expect(examplesOf(answer)).toEqual(['newest', 'newer']);
    expect(answer.data.total).toBe(1);
  });

  it('finds a journal by either of its ISSNs', async () => {
    serve({
      articles: [paper('print', '2026-03', ONE), paper('electronic', '2026-02', THREE)],
      journals: [
        journal('Coral Quarterly', TWO, { pissn: ONE }),
        journal('Reef Reports', THREE, { pissn: FOUR }),
      ],
    });
    expect(countsOf(await find())).toEqual({ 'Coral Quarterly': 1, 'Reef Reports': 1 });
  });

  it('counts an article once when articles of one month change places between pages', async () => {
    serve(
      { articles: papers(60, '2026-05', ONE), journals: [journal('Coral Quarterly', ONE)] },
      (request, index) => {
        // Five articles move to the end, so the second page repeats five of the first.
        if (new URL(request.url).searchParams.get('page') === '2') {
          index.articles.push(...index.articles.splice(0, 5));
        }
        return index.respond(request);
      },
    );
    const answer = await find();
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 55 });
    expect(answer.data).toMatchObject({ matching_total: 60, sampled: 55 });
  });

  it('puts most articles first, then the newest article, then the title', async () => {
    serve({
      articles: [
        paper('a', '2026-09', ONE),
        paper('b', '2026-05', TWO),
        paper('c', '2026-05', THREE),
        paper('d', '2026-10', FOUR),
        ...papers(2, '2026-01', FIVE),
      ],
      journals: [
        journal('Second by date', ONE),
        journal('Zonation', TWO),
        journal('Atoll Annals', THREE),
        journal('First by date', FOUR),
        journal('Most articles', FIVE),
      ],
    });
    expect(titlesOf(await find())).toEqual([
      'Most articles',
      'First by date',
      'Second by date',
      'Atoll Annals',
      'Zonation',
    ]);
  });
});

describe('journals that are left out', () => {
  const articles = [ONE, TWO, THREE, FOUR].map((issn) => paper(`in ${issn}`, '2026-05', issn));

  it('have stopped by today, or have no record', async () => {
    const index = serve({
      articles,
      journals: [
        journal('Stopped long ago', ONE, { discontinued_date: '2019-01-31' }),
        journal('Stopped today', TWO, { discontinued_date: '2026-12-22' }),
        journal('Stops tomorrow', THREE, { discontinued_date: '2026-12-23' }),
      ],
    });
    const answer = await find();
    expect(titlesOf(answer)).toEqual(['Stops tomorrow']);
    expect(answer.data).toMatchObject({ journals_seen: 4, total: 1 });
    expect(index.seen.at(-1)?.query).toMatch(
      / AND NOT bibjson\.discontinued_date:\[1900-01-01 TO 2026-12-22\]$/,
    );
  });

  it('fail a filter', async () => {
    serve({
      articles,
      journals: [
        journal('fits', ONE, { publication_time_weeks: 8, waiver: { has_waiver: true } }),
        journal('no waiver', TWO, { publication_time_weeks: 8, waiver: { has_waiver: false } }),
        journal('slow', THREE, { publication_time_weeks: 9, waiver: { has_waiver: true } }),
        journal('unstated', FOUR),
      ],
    });
    const answer = await find({ max_weeks: 8, waiver: true });
    expect(titlesOf(answer)).toEqual(['fits']);
    expect(answer.data).toMatchObject({
      filters_applied: { max_weeks: 8, waiver: true },
      journals_seen: 4,
      total: 1,
    });
    expect(answer.data).not.toHaveProperty('notice');
  });

  it('fail one by the journal record, whatever the article still says', async () => {
    const stale = { country: 'BR', language: ['PT'] };
    serve({
      articles: [ONE, TWO].map((issn) => paperIn({ ...stale, issns: [issn] }, issn, '2026-05')),
      journals: [
        journal('fits', ONE, { language: ['PT'], publisher: { country: 'BR' } }),
        journal('now in English', TWO, { language: ['EN'], publisher: { country: 'BR' } }),
      ],
    });
    const answer = await find({ country: 'br', language: 'Portuguese' });
    expect(titlesOf(answer)).toEqual(['fits']);
    expect(answer.data).toMatchObject({ journals_seen: 2, total: 1 });
  });

  it('cost more than max_apc in its own currency', async () => {
    serve({
      articles,
      journals: [
        journal('no APC', ONE, { apc: { has_apc: false } }),
        journal('at the price', TWO, charging([500, 'USD'])),
        journal('in euros only', THREE, charging([900, 'USD'], [450, 'EUR'])),
        journal('no price', FOUR, { apc: { has_apc: true } }),
      ],
    });
    const answer = await find({ max_apc: 500 });
    expect(titlesOf(answer)).toEqual(['at the price', 'no APC']);
    expect(answer.data).toMatchObject({
      filters_applied: { apc_currency: 'USD', max_apc: 500 },
      notice: NO_APC_KEPT,
      total: 2,
    });
    const charge = await find({ fees: 'apc', max_apc: 500 });
    expect(titlesOf(charge)).toEqual(['at the price']);
    expect(charge.data).not.toHaveProperty('notice');
  });

  it('pre-filters institution via journals before sampling and rejects punctuation-only institution', async () => {
    const failed = await tools.askFailing(findVenuesTool, { institution: '---', topic: 'reef' });
    expectSharedFailure(failed, 'invalid_query');
    expect(tools.upstream.calls).toHaveLength(0);

    tools.serveFiles();
    const index = serve({
      articles,
      journals: [
        journal('CAS Journal', ONE, { institution: { name: 'Chinese Academy of Sciences' } }),
        journal('Other Journal', TWO, { institution: { name: 'Other Society' } }),
      ],
    });
    const answer = await find({ institution: 'Chinese Academy of Sciences' });
    expect(titlesOf(answer)).toEqual(['CAS Journal']);
    expect(answer.data).toMatchObject({
      filters_applied: { institution: ['Chinese Academy of Sciences'] },
      journals_seen: 1,
      matching_total: 1,
      sampled: 1,
      total: 1,
    });
    expect(index.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);
    const journalQuery = index.seen[0]?.query ?? '';
    const articleQuery = index.seen[1]?.query ?? '';
    expect(journalQuery).toContain('bibjson.institution.name:("Chinese Academy of Sciences")');
    expect(articleQuery).toContain(`index.issn.exact:(${ONE})`);
    expect(articleQuery).not.toContain('institution');
  });
});

describe('the sample', () => {
  const journals = [journal('Coral Quarterly', ONE), journal('Reef Reports', TWO)];

  it('reads whole months from published_since on', async () => {
    const index = serve({
      articles: ['2025-05', '2025-06', '2025-07'].map((date) => paper(date, date, ONE)),
      journals,
    });
    const answer = await find({ published_since: '2025-06-17' });
    expect(examplesOf(answer)).toEqual(['2025-07', '2025-06']);
    expect(answer.data).toMatchObject({
      filters_applied: { published_since: '2025-06-01' },
      matching_total: 2,
    });
    expect(index.seen[0]?.query).toContain('index.date:[2025-06-01 TO 2100-01-01]');
  });

  it('is the newest articles, as many as asked for', async () => {
    serve({ articles: [...papers(4, '2026-01', ONE), ...papers(3, '2026-02', TWO)], journals });
    const answer = await find({ sample: 5 });
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 2, 'Reef Reports': 3 });
    expect(answer.data).toMatchObject({
      counting_rule:
        'Counts cover only the articles sampled, 5 of 7 that match, newest first. About one listed journal in six has no article records and cannot appear here.',
      matching_total: 7,
      sampled: 5,
    });
  });

  it.each<[name: string, input: unknown, article: object, record: object]>([
    ['country', 'Brazil', { country: 'BR' }, { publisher: { country: 'BR' } }],
    ['language', 'pt', { language: ['EN', 'PT'] }, { language: ['EN', 'PT'] }],
    [
      'publisher',
      'universidade federal',
      { publisher: 'Universidade Federal do Mar' },
      { publisher: { name: 'Universidade Federal do Mar' } },
    ],
  ])('is spent on articles whose journal meets %s', async (name, input, inArticle, inRecord) => {
    serve({
      articles: [
        ...papers(6, '2026-05', TWO),
        ...[1, 2].map((n) => paperIn({ ...inArticle, issns: [ONE] }, `old ${n}`, '2020-01')),
      ],
      journals: [journal('Coral Quarterly', ONE, { ...inRecord }), journal('Reef Reports', TWO)],
    });
    const answer = await find({ [name]: input, sample: 5 });
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 2 });
    expect(answer.data).toMatchObject({ journals_seen: 1, matching_total: 2, sampled: 2 });
  });

  it('is spent on articles whose journal is filed under subject', async () => {
    const filed = (record: RawRecord) => filedUnder(record, 'Q', 'QH1-278.5');
    tools.serveFiles();
    serve({
      articles: [...papers(6, '2026-05', TWO), filed(paperIn({ issns: [ONE] }, 'old', '2020-01'))],
      journals: [filed(journal('Coral Quarterly', ONE)), journal('Reef Reports', TWO)],
    });
    const answer = await find({ sample: 5, subject: 'Science' });
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 1 });
    expect(answer.data).toMatchObject({ matching_total: 1, sampled: 1 });
  });

  it('is every match when there are fewer than asked for', async () => {
    serve({ articles: papers(3, '2026-01', ONE), journals });
    const { data } = await find({ sample: 1_000 });
    expect(data).toMatchObject({ matching_total: 3, sampled: 3, total: 1 });
    expect(data).not.toHaveProperty('notice');
  });

  it('is at most 1,000 articles, and a page at most 650 journals', async () => {
    serve({ articles: papers(3, '2026-01', ONE), journals });
    const { data } = await find({ limit: 700, sample: 5_000 });
    expect(data.notice).toBe(
      'Requested limit 700; applied 650, the most one call takes. Requested sample 5000; applied 1000, the most one call takes.',
    );
  });

  it('is cut when time runs out, and the journals of what was read are still looked up', async () => {
    serve(
      { articles: [...papers(60, '2026-02', ONE), ...papers(240, '2026-01', TWO)], journals },
      (request, index) =>
        isArticleSearch(request) && Number(new URL(request.url).searchParams.get('page')) > 2
          ? hang(request)
          : index.respond(request),
    );
    const answer = await find({ sample: 250 });
    expect(countsOf(answer)).toEqual({ 'Coral Quarterly': 60, 'Reef Reports': 40 });
    expect(answer.data).toMatchObject({
      matching_total: 300,
      notice: 'Read 100 of the 250 articles requested before time ran out.',
      sampled: 100,
    });
    // Sampling ends 30 s into the call, and the lookup has the other 15.
    expect(tools.clock.elapsedMs()).toBeGreaterThanOrEqual(30_000);
    expect(tools.clock.elapsedMs()).toBeLessThan(CALL_BUDGET_MS);
  });

  it('is worth nothing when a part of the journal lookup fails', async () => {
    // Their ISSNs take two requests.
    const articles = Array.from({ length: 300 }, (_, index) =>
      paper(`paper ${index}`, '2026-01', issnOf(index)),
    );
    let lookups = 0;
    serve({ articles, journals }, (request, index) =>
      !isArticleSearch(request) && lookups++ > 0
        ? new Response('', { status: 403 })
        : index.respond(request),
    );
    const failure = await tools.askFailing(findVenuesTool, { sample: 300, topic: 'reef' });
    expectSharedFailure(failure, 'upstream_unavailable');
    expect(lookups).toBe(2);
  });

  it.each(['2025-13-01', '2025', 'last year'])('can not start at %j', async (published_since) => {
    const { code } = await tools.askFailing(findVenuesTool, { published_since, topic: 'reef' });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
  });
});

describe('the spellings of a publisher', () => {
  const NOTICE =
    'Each publisher was searched only as written: its other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.';
  const published = (issn: string, name: string) => ({
    article: paperIn({ issns: [issn], publisher: name }, `in ${name}`, '2026-01'),
    journal: journal(`of ${name}`, issn, { publisher: { name } }),
  });
  const PAIR = [published(ONE, 'Science & Technology'), published(TWO, 'Science and Technology')];
  const RECORDS = {
    articles: PAIR.map(({ article }) => article),
    journals: PAIR.map(({ journal: record }) => record),
  };
  /** Whether each request asked for `&` where "and" was given, by what it searched. */
  const askedForBoth = ({ seen }: SimulatedDirectory) =>
    Object.fromEntries(
      seen.map(({ query, target }) => [target, query.includes('"Science & Technology')]),
    );

  it('are asked for in the articles and in the journals', async () => {
    const index = serve(RECORDS);
    const answer = await find({ publisher: 'Science and Technology' });
    expect(titlesOf(answer)).toHaveLength(2);
    expect(answer.data.filters_applied).toEqual({ publisher: ['Science and Technology'] });
    expect(answer.data).not.toHaveProperty('notice');
    expect(askedForBoth(index)).toEqual({ articles: true, journals: true });
  });

  it('give way in both when fifty real names leave no room, with a sample of its own', async () => {
    const index = serve(RECORDS);
    const long = [...FIFTY_INSTITUTIONS.slice(0, 45), 'Science and Technology'];
    const answer = await find({ publisher: long });
    expect(titlesOf(answer)).toEqual(['of Science and Technology']);
    expect(answer.data).toMatchObject({ journals_seen: 1, matching_total: 1, notice: NOTICE });
    expect(askedForBoth(index)).toEqual({ articles: false, journals: false });
    // The kept sample of the narrower query is not handed to the wider one.
    const { data } = await find({ publisher: 'Science and Technology' });
    expect(data).toMatchObject({ matching_total: 2, total: 2 });
  });

  it.each([
    ['the journals beside 20 ISSNs', 'reef', 300, 399],
    ['the articles beside a long topic', `reef ${'OR lagoon '.repeat(13)}`, 200, 214],
  ])('give way in both at the length that only %s can not hold', async (_, topic, filler, turn) => {
    const outcomes: boolean[] = [];
    const index = serve(RECORDS);
    for (let more = turn - 20; more <= turn + 20; more += 4) {
      index.seen.length = 0;
      const names = Array.from(
        { length: 3 },
        (_name, at) => `Science and Technology ${at} ${'x'.repeat(at === 0 ? more : filler)}`,
      );
      const answer = await find({ publisher: [...names, 'Science and Technology'], topic });
      const { articles, journals } = askedForBoth(index);
      expect(journals).toBe(articles);
      expect(answer.data.notice === NOTICE).toBe(!articles);
      expect(titlesOf(answer)).toHaveLength(articles ? 2 : 1);
      outcomes.push(articles === true);
    }
    expect(outcomes[0]).toBe(true);
    expect(outcomes.at(-1)).toBe(false);
    expect(outcomes.toSorted((a, b) => Number(b) - Number(a))).toEqual(outcomes);
  });

  it('name topic or publisher and institution in the asGiven notice when those drop spellings', async () => {
    tools.serveFiles();
    serve({
      articles: [
        paperIn({ issns: [ONE], publisher: 'Science and Technology' }, 'topic0 & reef', '2026-01'),
      ],
      journals: [
        journal('of Science and Technology', ONE, {
          institution: { name: 'Arts and Sciences' },
          publisher: { name: 'Science and Technology' },
        }),
      ],
    });
    const longTopic = Array.from({ length: 14 }, (_, i) => `"topic${i} & reef"`).join(' OR ');
    const topicOnly = await find({ topic: longTopic });
    expect(topicOnly.data.notice).toBe(
      'topic was searched only as written: its other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.',
    );

    const longNames = Array.from(
      { length: 18 },
      (_, i) => `Science and Society ${i} ${'x'.repeat(25)}`,
    );
    const bothNames = await find({
      institution: [...longNames, 'Arts and Sciences'],
      publisher: [...longNames, 'Science and Technology'],
    });
    expect(bothNames.data.notice).toBe(
      'publisher and institution were searched only as written: their other spellings (accents, apostrophes, & for and, or symbol and script forms) make the query too long. To include them, send fewer values or a shorter text per call.',
    );
  });
});

describe('pages', () => {
  const TWELVE = Array.from({ length: 12 }, (_, index) => issnOf(index + 1));
  /** The first journal has twelve articles, the last has one. */
  const RECORDS = {
    articles: TWELVE.flatMap((issn, index) => papers(12 - index, '2026-01', issn)),
    journals: TWELVE.map((issn, index) => journal(`Journal ${index + 1}`, issn)),
  };
  const REREAD = 'The sample was read again, so counts can differ from the earlier page.';
  const MINUTE_MS = 60_000;

  it('hold ten venues each unless asked otherwise, and reach the last one', async () => {
    serve(RECORDS);
    const pages = await tools.readAll(findVenuesTool, { topic: 'reef' });
    expect(pages.map(({ data }) => data.venues.length)).toEqual([10, 2]);
    expect(pages.flatMap(titlesOf)).toEqual(RECORDS.journals.map(({ bibjson }) => bibjson.title));
    expect(pages.map(({ data }) => data.total)).toEqual([12, 12]);
    for (const { data } of pages) expect(data).not.toHaveProperty('notice');
  });

  it('come from one sample for 15 minutes', async () => {
    const index = serve(RECORDS);
    const { data: first } = await find({ limit: 5 });
    const read = articleRequests(index);
    await tools.clock.advance(14 * MINUTE_MS);
    const second = await find({ cursor: first.next_cursor, limit: 5 });
    expect(titlesOf(second)[0]).toBe('Journal 6');
    expect(second.data).toMatchObject({ matching_total: 78, sampled: 78 });
    expect(second.data).not.toHaveProperty('notice');
    expect(articleRequests(index)).toBe(read);
  });

  it('come from a new sample after that, and say so', async () => {
    const index = serve(RECORDS);
    const { data: first } = await find({ limit: 5 });
    const read = articleRequests(index);
    index.articles.push(paper('news', '2026-11', TWELVE[11] ?? ''));
    await tools.clock.advance(15 * MINUTE_MS);
    const second = await find({ cursor: first.next_cursor, limit: 5 });
    expect(second.data).toMatchObject({ notice: REREAD, sampled: 79 });
    expect(articleRequests(index)).toBe(2 * read);
    // It is kept in its turn.
    const { data: third } = await find({ cursor: second.data.next_cursor, limit: 5 });
    expect(third).not.toHaveProperty('notice');
    expect(articleRequests(index)).toBe(2 * read);
  });

  it('are empty past the last venue, when the new sample has fewer', async () => {
    const index = serve(RECORDS);
    const { data: first } = await find();
    index.articles.splice(12);
    await tools.clock.advance(15 * MINUTE_MS);
    const { data } = await find({ cursor: first.next_cursor });
    expect(data).toMatchObject({ notice: REREAD, total: 1, venues: [] });
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('come from a sample of their own for another topic, start, or size', async () => {
    const index = serve(RECORDS);
    await find({ sample: 50 });
    expect(articleRequests(index)).toBe(1);
    await find({ topic: 'reef NOT kelp', sample: 50 });
    await find({ published_since: '2020-01-01', sample: 50 });
    await find({ sample: 40 });
    expect(articleRequests(index)).toBe(4);
    // Any day of a month is that month.
    await find({ published_since: '2020-01-31', sample: 50 });
    await find({ sample: 50 });
    expect(articleRequests(index)).toBe(4);
  });

  it('lose their sample to 50 newer ones, the least recently used first', async () => {
    const index = serve(RECORDS);
    const { data: first } = await find({ limit: 5 });
    const { data: other } = await find({ limit: 5, topic: 'reef OR kelp' });
    // Fillers go straight into the cache, since 48 more searches would take seconds.
    const filler = { journals: [], matchingTotal: 0, sampled: 0 };
    for (let entry = 0; entry < 48; entry++) getVenueSamples().set(`filler ${entry}`, filler);
    // Used again, so that the other one is now the oldest of the 50.
    await find({ limit: 5 });
    await find({ topic: 'moss' });

    const read = articleRequests(index);
    const kept = await find({ cursor: first.next_cursor, limit: 5 });
    expect(kept.data).not.toHaveProperty('notice');
    expect(articleRequests(index)).toBe(read);
    const lost = await find({ cursor: other.next_cursor, limit: 5, topic: 'reef OR kelp' });
    expect(lost.data.notice).toBe(REREAD);
  });

  it('come from a sample of their own for another country', async () => {
    const index = serve(RECORDS);
    await find({ sample: 50 });
    await find({ country: 'BR', sample: 50 });
    expect(articleRequests(index)).toBe(2);
  });

  it('share a sample with a caller who sets other filters', async () => {
    const index = serve(RECORDS);
    await find();
    const read = articleRequests(index);
    const { data } = await find({ fees: 'none' });
    expect(data).toMatchObject({ journals_seen: 12, total: 0 });
    expect(articleRequests(index)).toBe(read);
  });
});

describe('notices', () => {
  const FEWER = 'Drop a word, or join alternatives and plurals with OR.';
  const NO_ARTICLE = `No article matches every word. ${FEWER}`;
  const FOUND = [paper('one', '2026-02', ONE), paper('two', '2026-01', TWO)];
  const STOPPED = [ONE, TWO].map((issn) =>
    journal(`stopped ${issn}`, issn, { discontinued_date: '2019-01-31' }),
  );

  it.each<[input: ToolInput, notice: string]>([
    [{ topic: 'kelp' }, NO_ARTICLE],
    [{ published_since: '2026-06-01' }, `${FEWER} An earlier published_since can help too.`],
    [{ topic: 'kelp', waiver: true }, NO_ARTICLE],
    [
      { country: 'BR', language: 'pt', waiver: true },
      `${FEWER} Only articles whose journal meets country and language were counted, so relaxing one can help too.`,
    ],
    [
      { country: 'BR', published_since: '2026-06-01' },
      `${FEWER} An earlier published_since can help too. Only articles whose journal meets country were counted, so relaxing it can help too.`,
    ],
    [
      { fees: 'none', waiver: true },
      'No journal of the 2 found on this topic passes the filters. Relax one of: fees, waiver.',
    ],
    [
      { sample: 1, waiver: true },
      'No journal of the 1 found on this topic passes the filters. Relax one of: waiver, or raise sample.',
    ],
    [{}, 'DOAJ lists none of the journals in the sample as still publishing.'],
    [
      { sample: 1 },
      'DOAJ lists none of the journals in the sample as still publishing. Raise sample to read older articles too.',
    ],
    [{ sample: 1_000 }, 'DOAJ lists none of the journals in the sample as still publishing.'],
    [
      { limit: 651, topic: '(kelp) or moss' },
      `Requested limit 651; applied 650, the most one call takes. Parentheses are ignored. See query_read_as for how the words were combined. Lowercase or and not are searched as ordinary words. Write OR or NOT in capitals to combine terms. ${NO_ARTICLE}`,
    ],
  ])('for %j, which finds no venue, say what to do', async (input, notice) => {
    serve({ articles: FOUND, journals: STOPPED });
    const { data, text } = await find(input);
    expect(data).toMatchObject({ notice, total: 0, venues: [] });
    expect(data).not.toHaveProperty('next_cursor');
    expect(text).toContain(notice);
  });

  it('never tell a caller at the most articles one call reads to raise sample', async () => {
    serve({ articles: papers(1_010, '2026-01', ONE), journals: STOPPED });
    expect((await find({ sample: 1_000 })).data.notice).toBe(
      'DOAJ lists none of the journals in the sample as still publishing. Narrow the topic: only its newest 1,000 articles can be read.',
    );
    expect((await find({ sample: 2_000, waiver: true })).data.notice).toBe(
      'Requested sample 2000; applied 1000, the most one call takes. No journal of the 1 found on this topic passes the filters. Relax one of: waiver, or narrow the topic.',
    );
  });

  it('say why articles without a usable ISSN lead to no venue', async () => {
    serve({ articles: [paper('one', '2026-02'), paper('two', '2026-01', '1234')] });
    const { data } = await find();
    expect(data).toMatchObject({ journals_seen: 0, matching_total: 2, sampled: 2, venues: [] });
    expect(data.notice).toBe(
      'None of the articles sampled records a journal ISSN, so no venue can be named.',
    );
  });

  it('come in the order they are documented in', async () => {
    serve({ articles: FOUND, journals: STOPPED });
    const { data } = await find({ max_apc: 500, topic: 'kelp' });
    expect(data.notice).toBe(`${NO_APC_KEPT} ${NO_ARTICLE}`);
  });

  it('suggest institution when publisher finds no matching articles, and omit when institution is set or venues exist', async () => {
    tools.serveFiles();
    serve({
      articles: [paperIn({ issns: [ONE], publisher: 'Commercial Press' }, 'one', '2026-02')],
      journals: [
        journal('CAS Journal', ONE, {
          institution: { name: 'Chinese Academy of Sciences' },
          publisher: { name: 'Commercial Press' },
        }),
      ],
    });
    const noArticles = await find({ publisher: 'Chinese Academy of Sciences' });
    expect(noArticles.data).toMatchObject({ matching_total: 0, total: 0 });
    expect(noArticles.data.notice).toContain('institution');
    expect(noArticles.text).toContain('institution');

    const withBoth = await find({
      institution: 'Other Society',
      publisher: 'Chinese Academy of Sciences',
    });
    expect(withBoth.data.total).toBe(0);
    expect(withBoth.data.notice).not.toMatch(/try institution/i);

    const found = await find({ publisher: 'Commercial Press' });
    expect(found.data.total).toBe(1);
    expect(found.data).not.toHaveProperty('notice');
  });

  it('suggest institution when sampled journals fail the publisher filter', async () => {
    serve({
      articles: [
        paperIn({ issns: [ONE], publisher: 'Chinese Academy of Sciences' }, 'one', '2026-02'),
      ],
      journals: [
        journal('CAS Journal', ONE, {
          institution: { name: 'Chinese Academy of Sciences' },
          publisher: { name: 'Commercial Press' },
        }),
      ],
    });
    const noneFit = await find({ publisher: 'Chinese Academy of Sciences' });
    expect(noneFit.data).toMatchObject({ journals_seen: 1, total: 0 });
    expect(noneFit.data.notice).toContain('institution');
    expect(noneFit.text).toContain('institution');
  });

  it('combine wildcard notices for publisher and institution', async () => {
    tools.serveFiles();
    serve({
      articles: [paperIn({ issns: [ONE], publisher: 'Univ Press' }, 'one', '2026-02')],
      journals: [
        journal('Society Journal', ONE, {
          institution: { name: 'Acad Sciences' },
          publisher: { name: 'Univ Press' },
        }),
      ],
    });
    const { data } = await find({ institution: 'Acad* Sciences', publisher: 'Univ* Press' });
    expect(data.notice).toBe(
      'Wildcards (* and ?) in publisher and institution were ignored. Only whole words match there.',
    );
  });
});

describe('institution pre-filtering (#40)', () => {
  it('finds institution venues pushed out of the worldwide sample, with zero post-sample lookups', async () => {
    tools.serveFiles();
    const index = serve({
      articles: [
        ...papers(20, '2026-12', TWO),
        paperIn(
          { country: 'BR', issns: ['2447-7117'], publisher: 'Universidade de São Paulo' },
          'Piano teaching in non-formal contexts',
          '2025-03',
        ),
        paperIn(
          { country: 'GB', issns: ['1809-2276', '2177-8736'], publisher: 'Emerald Publishing' },
          'AI in higher education',
          '2025-02',
        ),
      ],
      journals: [
        journal('Revista da Tulha', '2447-7117', {
          institution: { name: 'Universidade de São Paulo' },
          publisher: { country: 'BR', name: 'Universidade de São Paulo' },
        }),
        journal('REGE Revista de Gestão', '2177-8736', {
          institution: { name: 'Universidade de São Paulo' },
          pissn: '1809-2276',
          publisher: { country: 'GB', name: 'Emerald Publishing' },
        }),
        journal('Significação', '2316-7114', {
          institution: { name: 'Universidade de São Paulo' },
          pissn: '1516-4330',
          publisher: { country: 'BR', name: 'Universidade de São Paulo' },
        }),
        journal('Worldwide Journal', TWO),
      ],
    });
    const answer = await find({ institution: 'Universidade de São Paulo', sample: 10 });
    expect(titlesOf(answer)).toEqual(['Revista da Tulha', 'REGE Revista de Gestão']);
    expect(answer.data).toMatchObject({
      filters_applied: { institution: ['Universidade de São Paulo'] },
      journals_seen: 2,
      matching_total: 2,
      sampled: 2,
      total: 2,
    });
    expect(answer.data).not.toHaveProperty('notice');
    expect(index.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);
    expect(index.seen[1]?.query).toContain(
      'index.issn.exact:(1516-4330 OR 1809-2276 OR 2177-8736 OR 2316-7114 OR 2447-7117)',
    );
  });

  it('short-circuits with 1 journal request and a zero-matching-journals notice when no journal matches', async () => {
    tools.serveFiles();
    const index = serve({
      articles: [paper('one', '2026-05', ONE)],
      journals: [
        journal('USP Journal', ONE, { institution: { name: 'Universidade de São Paulo' } }),
      ],
    });
    const { data, text } = await find({ institution: 'Nonexistent Fictional Society 99999' });
    expect(data).toMatchObject({
      journals_seen: 0,
      matching_total: 0,
      sampled: 0,
      total: 0,
      venues: [],
    });
    expect(index.seen.map(({ target }) => target)).toEqual(['journals']);
    expect(data.notice).toBe(
      'No still-publishing journal in DOAJ meets institution. Check the spelling or relax it.',
    );
    expect(text).toContain(data.notice ?? '');
  });

  it('names all active filters on zero-matching-journals, including after max_apc local filtering', async () => {
    tools.serveFiles();
    const index = serve({
      articles: [paper('one', '2026-05', ONE)],
      journals: [
        journal('Expensive USP', ONE, {
          ...charging([900, 'USD'], [400, 'EUR']),
          institution: { name: 'Universidade de São Paulo' },
        }),
      ],
    });

    const multi = await find({ fees: 'none', institution: 'Universidade de São Paulo' });
    expect(multi.data).toMatchObject({
      journals_seen: 0,
      matching_total: 0,
      notice:
        'No still-publishing journal in DOAJ meets every filter. Relax one of: fees, institution.',
      sampled: 0,
      total: 0,
      venues: [],
    });
    expect(index.seen.map(({ target }) => target)).toEqual(['journals']);
    expect(multi.text).toContain('Relax one of: fees, institution.');

    index.seen.length = 0;
    const apcFiltered = await find({ max_apc: 500, institution: 'Universidade de São Paulo' });
    expect(apcFiltered.data).toMatchObject({
      journals_seen: 0,
      matching_total: 0,
      notice: `${NO_APC_KEPT} No still-publishing journal in DOAJ meets every filter. Relax one of: max_apc, institution.`,
      sampled: 0,
      total: 0,
      venues: [],
    });
    expect(index.seen.map(({ target }) => target)).toEqual(['journals']);
  });

  it('lists all narrowing journal filters when pre-fetched journals have zero matching articles', async () => {
    tools.serveFiles();
    const index = serve({
      articles: [paper('reef article', '2026-05', ONE)],
      journals: [
        journal('USP Journal', ONE, {
          apc: { has_apc: false },
          institution: { name: 'Universidade de São Paulo' },
          other_charges: { has_other_charges: false },
        }),
      ],
    });

    const single = await find({
      institution: 'Universidade de São Paulo',
      topic: 'quantum',
    });
    expect(single.data).toMatchObject({
      journals_seen: 0,
      matching_total: 0,
      notice:
        'Drop a word, or join alternatives and plurals with OR. Only articles whose journal meets institution were counted, so relaxing it can help too.',
      sampled: 0,
      total: 0,
      venues: [],
    });
    expect(single.data.notice).not.toContain('No article matches every word');
    expect(single.text).toContain(single.data.notice ?? '');
    expect(index.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);

    const combined = await find({
      fees: 'none',
      institution: 'Universidade de São Paulo',
      published_since: '2026-06-01',
      topic: 'quantum',
    });
    expect(combined.data.notice).toBe(
      'Drop a word, or join alternatives and plurals with OR. An earlier published_since can help too. Only articles whose journal meets fees and institution were counted, so relaxing one can help too.',
    );
  });

  it('emits an overflow notice naming the matched count and falls back when >150 journals match', async () => {
    tools.serveFiles();
    const journals = Array.from({ length: 152 }, (_, i) =>
      journal(`University Journal ${i}`, issnOf(5_000 + i), {
        institution: { name: 'University' },
      }),
    );
    const index = serve({
      articles: [
        paper('uni paper', '2026-05', issnOf(5_000)),
        paper('other paper', '2026-06', TWO),
      ],
      journals,
    });

    const answer = await find({ institution: 'University', sample: 50 });
    expect(titlesOf(answer)).toEqual(['University Journal 0']);
    expect(answer.data).toMatchObject({
      journals_seen: 2,
      matching_total: 2,
      notice:
        '152 still-publishing journals match the filters (above the 150-journal limit for pre-filtering), so institution was applied after sampling. Use a more specific institution name or add another filter to narrow the sample.',
      sampled: 2,
      total: 1,
    });
    expect(answer.text).toContain('152 still-publishing journals match the filters');
    // 1 journal request stops immediately on total 152 > 150, then post-sample flow.
    expect(index.seen.map(({ target }) => target)).toEqual(['journals', 'articles', 'journals']);
  });

  it('emits a url_limit overflow notice and skips post-sample lookup when <=150 journals exceed URL length', async () => {
    tools.serveFiles();
    // 140 dual-ISSN journals = 280 ISSNs > 4,097 chars.
    const journals = Array.from({ length: 140 }, (_, i) =>
      journal(`Consortium Journal ${i}`, issnOf(6_000 + i * 2), {
        institution: { name: 'Dense Consortium' },
        pissn: issnOf(6_000 + i * 2 + 1),
      }),
    );
    const index = serve({
      articles: [paper('hit', '2026-05', issnOf(6_000)), paper('miss', '2026-06', TWO)],
      journals,
    });

    const answer = await find({ institution: 'Dense Consortium', sample: 50 });
    expect(titlesOf(answer)).toEqual(['Consortium Journal 0']);
    expect(answer.data).toMatchObject({
      journals_seen: 2,
      notice:
        '140 still-publishing journals match the filters, whose ISSNs do not fit beside topic in one search, so institution was applied after sampling. Use a shorter topic, a more specific institution name, or another filter to narrow the sample.',
      total: 1,
    });
    expect(answer.text).toContain('140 still-publishing journals match the filters');
    // 3 journal pre-lookup pages + 1 fallback article search + 0 post-sample lookups.
    expect(index.seen.map(({ target }) => target)).toEqual([
      'journals',
      'journals',
      'journals',
      'articles',
    ]);
  });

  it('applies combined institution + subject + country + language + publisher + fees + published_since filters', async () => {
    tools.serveFiles();
    const index = serve({
      articles: [
        filedUnder(
          paperIn(
            { country: 'BR', issns: [ONE], language: ['PT'], publisher: 'USP Press' },
            'in range',
            '2026-05',
          ),
          'Q',
          'QH1-278.5',
        ),
        filedUnder(
          paperIn(
            { country: 'BR', issns: [ONE], language: ['PT'], publisher: 'USP Press' },
            'too old',
            '2024-01',
          ),
          'Q',
          'QH1-278.5',
        ),
      ],
      journals: [
        filedUnder(
          journal('USP Science', ONE, {
            apc: { has_apc: false },
            institution: { name: 'Universidade de São Paulo' },
            language: ['PT'],
            other_charges: { has_other_charges: false },
            publisher: { country: 'BR', name: 'USP Press' },
          }),
          'Q',
          'QH1-278.5',
        ),
      ],
    });

    const answer = await find({
      country: 'BR',
      fees: 'none',
      institution: 'Universidade de São Paulo',
      language: 'Portuguese',
      published_since: '2025-01-01',
      publisher: 'USP Press',
      subject: 'Science',
    });
    expect(titlesOf(answer)).toEqual(['USP Science']);
    expect(examplesOf(answer)).toEqual(['in range']);
    expect(answer.data).toMatchObject({
      journals_seen: 1,
      matching_total: 1,
      sampled: 1,
      total: 1,
    });
    expect(index.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);
    expect(index.seen[1]?.query).toContain(`index.issn.exact:(${ONE})`);
    expect(index.seen[1]?.query).toContain('index.date:[2025-01-01 TO 2100-01-01]');
    expect(index.seen[1]?.query).not.toContain('index.schema_codes_tree.exact');
    expect(index.seen[1]?.query).not.toContain('bibjson.journal.country');
  });

  it('reuses the 15-minute VenueSample cache on cursor page 2 with zero article requests', async () => {
    tools.serveFiles();
    const issns = Array.from({ length: 6 }, (_, i) => issnOf(7_000 + i));
    const index = serve({
      articles: issns.flatMap((issn, i) => papers(6 - i, '2026-01', issn)),
      journals: issns.map((issn, i) =>
        journal(`Inst Journal ${i + 1}`, issn, {
          institution: { name: 'Cached Society' },
        }),
      ),
    });

    const page1 = await find({ institution: 'Cached Society', limit: 2 });
    expect(titlesOf(page1)).toEqual(['Inst Journal 1', 'Inst Journal 2']);
    expect(page1.data.next_cursor).toBeDefined();
    expect(articleRequests(index)).toBe(1);
    expect(index.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);

    await tools.clock.advance(14 * 60_000);
    const page2 = await find({
      cursor: page1.data.next_cursor,
      institution: 'Cached Society',
      limit: 2,
    });
    expect(titlesOf(page2)).toEqual(['Inst Journal 3', 'Inst Journal 4']);
    expect(page2.data).not.toHaveProperty('notice');
    // 1 journal pre-lookup + 0 article requests (cache hit) + 0 post-sample lookups.
    expect(articleRequests(index)).toBe(1);
    expect(index.seen.map(({ target }) => target)).toEqual(['journals', 'articles', 'journals']);

    // Past 15 min: cache expired -> re-reads articles and emits reread notice.
    await tools.clock.advance(15 * 60_000);
    const page3 = await find({
      cursor: page2.data.next_cursor,
      institution: 'Cached Society',
      limit: 2,
    });
    expect(titlesOf(page3)).toEqual(['Inst Journal 5', 'Inst Journal 6']);
    expect(page3.data.notice).toBe(
      'The sample was read again, so counts can differ from the earlier page.',
    );
    expect(articleRequests(index)).toBe(2);

    // Offset past the end when refreshed sample has fewer venues.
    index.articles.splice(6); // keep only Inst Journal 1's articles
    await tools.clock.advance(15 * 60_000);
    const pastEnd = await find({
      cursor: page2.data.next_cursor,
      institution: 'Cached Society',
      limit: 2,
    });
    expect(pastEnd.data).toMatchObject({
      notice: 'The sample was read again, so counts can differ from the earlier page.',
      total: 1,
      venues: [],
    });
    expect(pastEnd.data).not.toHaveProperty('next_cursor');
  });

  it('emits an incomplete notice and falls back when pre-lookup does not finish within 3 pages', async () => {
    tools.serveFiles();
    const journals = Array.from({ length: 150 }, (_, i) =>
      journal(`Growing Journal ${i}`, issnOf(8_000 + i), {
        institution: { name: 'Growing Society' },
      }),
    );
    let journalPages = 0;
    const index = serve(
      {
        articles: [paper('growing hit', '2026-05', issnOf(8_000))],
        journals,
      },
      (request, dir) => {
        if (!isArticleSearch(request) && ++journalPages === 3) {
          // A new journal appears past the 3rd-page ID boundary while paging, leaving page 3 with stopped: 'full'.
          dir.journals.push({
            bibjson: {
              eissn: issnOf(8_200),
              institution: { name: 'Growing Society' },
              title: 'Late Arrival Journal',
            },
            created_date: '2020-01-01T00:00:00Z',
            id: 'f'.repeat(32),
          });
        }
        return dir.respond(request);
      },
    );

    const answer = await find({ institution: 'Growing Society', sample: 50 });
    expect(titlesOf(answer)).toEqual(['Growing Journal 0']);
    expect(answer.data).toMatchObject({
      notice:
        'Could not finish listing the matching journals before sampling, so institution was applied after sampling.',
      total: 1,
    });
    expect(answer.text).toContain(
      'Could not finish listing the matching journals before sampling, so institution was applied after sampling.',
    );
    // 3 incomplete pre-lookup pages + 1 fallback article search + 1 post-sample ISSN lookup.
    expect(index.seen.map(({ target }) => target)).toEqual([
      'journals',
      'journals',
      'journals',
      'articles',
      'journals',
    ]);
  });

  it('propagates pre-lookup rate_limited errors through the tool contract', async () => {
    tools.serveFiles();
    serve({}, () => new Response('', { headers: { 'retry-after': '45' }, status: 429 }));
    const limited = await tools.askFailing(findVenuesTool, {
      institution: 'Universidade de São Paulo',
      topic: 'education',
    });
    expectSharedFailure(limited, 'rate_limited');
    expect(limited.data.retryAfter).toBe(45);
  });

  it('propagates pre-lookup upstream_unavailable errors through the tool contract', async () => {
    tools.serveFiles();
    serve({}, () => new Response('', { status: 503 }));
    const unavailable = await tools.askFailing(findVenuesTool, {
      institution: 'Universidade de São Paulo',
      topic: 'education',
    });
    expectSharedFailure(unavailable, 'upstream_unavailable');
  });

  it('says the filters were applied after sampling and omits article-filter count claims when overflow drops long articleClauses', async () => {
    tools.serveFiles();
    const longPublishers = Array.from(
      { length: 35 },
      (_, i) => `International Academic Press of Region ${String(i).padStart(2, '0')}`,
    );
    const topicText = Array.from({ length: 18 }, (_, i) => `photovoltaic${i}`).join(' ');
    const journals = Array.from({ length: 155 }, (_, i) =>
      journal(`Overflow Press Journal ${i}`, issnOf(9_500 + i), {
        institution: { name: 'Universidade de São Paulo' },
        publisher: { name: longPublishers[0] },
      }),
    );
    serve({ articles: [], journals });

    const answer = await find({
      institution: 'Universidade de São Paulo',
      publisher: longPublishers,
      sample: 50,
      topic: topicText,
    });
    expect(answer.data).toMatchObject({ matching_total: 0, total: 0, venues: [] });
    expect(answer.data.notice).toContain('so the filters were applied after sampling.');
    expect(answer.data.notice).not.toContain('Only articles whose journal meets');
    expect(answer.text).toContain('so the filters were applied after sampling.');
  });

  it('uses accent-expanded institution clauses in pre-lookup (#51)', async () => {
    const files = tools.serveFiles();
    files.answers['csv-file'] = csvFileAnswer(
      journalCsv([
        { 'Other organisation': 'Faculdade de Medicina da Universidade de São Paulo' },
        { 'Other organisation': 'Universidade de Sao Paulo' },
      ]),
    );
    const index = serve({
      articles: [paper('USP reef study', '2026-05', ONE)],
      journals: [
        journal('USP Journal', ONE, { institution: { name: 'Universidade de São Paulo' } }),
      ],
    });

    const pre = await find({ institution: 'Universidade de Sao Paulo', sample: 10 });
    expect(titlesOf(pre)).toEqual(['USP Journal']);
    expect(pre.data.filters_applied).toEqual({ institution: ['Universidade de Sao Paulo'] });
    expect(pre.data).not.toHaveProperty('notice');
    expect(index.seen[0]?.query).toContain(
      'bibjson.institution.name:("Universidade de Sao Paulo" OR "Universidade de São Paulo")',
    );
  });

  it('uses accent-expanded institution clauses in post-sample overflow fallback (#51)', async () => {
    const files = tools.serveFiles();
    files.answers['csv-file'] = csvFileAnswer(
      journalCsv([{ 'Other organisation': 'Université Paris Cité' }]),
    );
    const manyJournals = Array.from({ length: 152 }, (_, i) =>
      journal(`Université Journal ${i}`, issnOf(9_000 + i), {
        institution: { name: 'Université Paris Cité' },
      }),
    );
    const overflowIndex = serve({
      articles: [paper('uni reef paper', '2026-05', issnOf(9_000))],
      journals: manyJournals,
    });
    const overflow = await find({ institution: 'Universite', sample: 50 });
    expect(titlesOf(overflow)).toEqual(['Université Journal 0']);
    expect(overflowIndex.seen[0]?.query).toContain(
      'bibjson.institution.name:("Universite" OR "Université")',
    );
    expect(overflowIndex.seen[2]?.query).toContain(
      'bibjson.institution.name:("Universite" OR "Université")',
    );
  });

  it('sends institution as given with an accents-count notice when the journal file fails to load (#51)', async () => {
    tools.serveFiles(() => new Response('', { status: 403 }));
    const index = serve({
      articles: [paper('reef paper', '2026-05', ONE)],
      journals: [
        journal('USP Journal', ONE, { institution: { name: 'Universidade de Sao Paulo' } }),
      ],
    });
    const { data, text } = await find({ institution: 'Universidade de Sao Paulo' });
    expect(index.seen[0]?.query).toContain(
      'bibjson.institution.name:("Universidade de Sao Paulo")',
    );
    expect(data.notice).toBe(
      'The journal file could not be read in time, so accents count in institution.',
    );
    expect(text).toContain(data.notice ?? '');
  });
});

describe('deposited image formulas and query text expansions (#45, #46, #47)', () => {
  it('renders [image] in example_articles titles and suppresses images inside text-bearing containers (#47)', async () => {
    serve({
      articles: [
        paper(
          'Eigenvalues of the <inline-formula><graphic file="i1.gif"/></inline-formula>-Laplacian',
          '2026-06',
          ONE,
        ),
        paper(
          'Wave equation with <alternatives><tex-math>$\\phi$</tex-math><graphic file="i2.gif"/></alternatives>',
          '2026-05',
          ONE,
        ),
      ],
      journals: [journal('Analysis Letters', ONE)],
    });
    const { data, text } = await find({ topic: 'Eigenvalues OR Wave' });
    expect(data.venues[0]?.example_articles.map(({ title }) => title)).toEqual([
      'Eigenvalues of the [image]-Laplacian',
      'Wave equation with $\\phi$',
    ]);
    expect(text).toContain('Eigenvalues of the [image]-Laplacian');
    expect(text).toContain('Wave equation with $\\phi$');
  });

  it('expands subscript/superscript digits, look-alikes, and emits dropped-symbol notices in topic (#45, #46)', async () => {
    const index = serve({
      articles: [paper('Atmospheric CO2 and μg/m2', '2026-05', ONE)],
      journals: [journal('Climate Letters', ONE)],
    });
    const script = await find({ topic: 'CO₂' });
    expect(script.data.query_read_as).toBe('(CO2 OR "CO sub 2")');
    expect(script.data.notice).toContain('CO₂ searches for CO');
    expect(index.seen[0]?.query).toContain('bibjson.title:"CO2"');
    expect(index.seen[0]?.query).toContain('bibjson.title:"CO sub 2"');

    index.seen.length = 0;
    const combined = await find({ topic: 'µCT AND ∆F508 AND μg/m²' });
    expect(combined.data.query_read_as).toBe('µCT AND ΔF508 AND (μg/m2 OR "μg/m sup 2")');
    expect(index.seen[0]?.query).toContain('bibjson.title:"µCT"');
    expect(index.seen[0]?.query).toContain('bibjson.title:"μCT"');
    expect(index.seen[0]?.query).not.toContain('∆F508');
    expect(index.seen[0]?.query).toContain('bibjson.title:"ΔF508"');
    expect(index.seen[0]?.query).toContain('bibjson.title:"µg/m2"');
    expect(index.seen[0]?.query).toContain('bibjson.title:"μg/m sup 2"');
    expect(combined.data.notice).toContain('CO₂ searches for CO');

    const cpp = await find({ topic: 'C++' });
    expect(cpp.data.notice).toContain('DOAJ drops trailing symbols such as ++ and #');
  });

  it('reports typed query_read_as and drops SCRIPT_NOTICE when topic falls back to asGiven (#45)', async () => {
    const topicTerms = Array.from({ length: 20 }, (_, i) => `compound${i}CO₂`);
    const topicText = `${topicTerms.join(' ')} "PM₂.₅"`;
    const index = serve({
      articles: [paper(topicText, '2026-05', ONE)],
      journals: [journal('Climate Letters', ONE)],
    });

    const overflow = await find({ topic: topicText });
    expect(index.seen[0]?.query).toContain('"compound0CO₂"');
    expect(index.seen[0]?.query).not.toContain('sub 2');
    const expectedReadAs = `${topicTerms.join(' AND ')} AND "PM₂.₅"`;
    expect(overflow.data.query_read_as).toBe(expectedReadAs);
    expect(overflow.data.notice).toContain('topic was searched only as written');
    expect(overflow.data.notice).not.toContain('CO₂ searches for CO');
    expect(overflow.text).toContain(`**Topic read as:** ${expectedReadAs}`);
    expect(overflow.text).not.toContain('CO₂ searches for CO');
  });

  it('reports typed query_read_as and drops SCRIPT_NOTICE when institution pre-filter drops topic spellings (#45)', async () => {
    tools.serveFiles();
    const preJournals = Array.from({ length: 120 }, (_, i) =>
      journal(`Society Journal ${i}`, issnOf(4_000 + i), {
        institution: { name: 'Narrow Society' },
      }),
    );
    const shortTopicTerms = Array.from({ length: 10 }, (_, i) => `compound${i}CO₂`);
    const shortTopic = shortTopicTerms.join(' ');
    const preIndex = serve({
      articles: [paper(shortTopic, '2026-05', issnOf(4_000))],
      journals: preJournals,
    });
    const preOverflow = await find({ institution: 'Narrow Society', topic: shortTopic });
    expect(preIndex.seen.map(({ target }) => target)).toEqual([
      'journals',
      'journals',
      'journals',
      'articles',
    ]);
    expect(preIndex.seen[3]?.query).toContain('"compound0CO₂"');
    expect(preIndex.seen[3]?.query).not.toContain('sub 2');
    expect(preOverflow.data.query_read_as).toBe(shortTopicTerms.join(' AND '));
    expect(preOverflow.data.notice).toContain('topic was searched only as written');
    expect(preOverflow.data.notice).not.toContain('CO₂ searches for CO');
    expect(preOverflow.text).toContain(`**Topic read as:** ${shortTopicTerms.join(' AND ')}`);
    expect(preOverflow.text).not.toContain('CO₂ searches for CO');
  });
});
