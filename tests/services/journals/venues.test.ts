/**
 * @fileoverview Grouping sampled articles by journal and joining journal records
 * to the groups: the links, spellings, and gaps that are hard to set up through
 * the tool, which tests the rest.
 * @module tests/services/journals/venues.test
 */

import { afterEach, describe, expect, it } from 'vitest';
import { TtlCache } from '@/services/http/ttl-cache.js';
import {
  createIndexService,
  type Fetch,
  type IndexService,
} from '@/services/index-api/index-service.js';
import type { ArticleRow } from '@/services/index-api/mappers.js';
import { parseQueryText, textCondition } from '@/services/index-api/query-text.js';
import { type JournalRecord, JournalRecordSchema } from '@/services/index-api/records.js';
import { type PolicyFilterInput, resolvePolicyFilters } from '@/services/journals/filters.js';
import type { SampledJournal, VenueSample } from '@/services/journals/venue-sample.js';
import { findVenues, groupByJournal, joinVenues } from '@/services/journals/venues.js';
import { issnOf } from '../../fixtures/check/sources.js';
import { FIFTY_INSTITUTIONS } from '../../fixtures/search/institution-names.js';
import { startCall } from '../../helpers/call-context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { capturedError } from '../../helpers/fixtures.js';
import { oversizedResponse } from '../../helpers/oversized.js';
import {
  type SimulatedDirectory,
  simulateDirectory,
  sparseRecord,
} from '../../helpers/simulated-index.js';
import { hang } from '../../helpers/upstream.js';

const [ONE, TWO, THREE, FOUR] = ['0000-0019', '0000-0027', '0000-0035', '0000-0043'];
const ENDS_IN_X = '0000-006X';

const article = (title: string, issns: string[], date: { month?: number; year?: number } = {}) => ({
  added_on: '2026-01-01',
  author_count: 0,
  authors: [],
  full_text: [],
  journal: { issns },
  record_url: `https://doaj.org/article/${title}`,
  title,
  ...date,
});

/** Titles of each group's examples, with its size. */
const outline = (articles: ArticleRow[]) =>
  groupByJournal(articles).map(({ articles: count, examples, issns }) => ({
    count,
    examples: examples.map(({ article: { title } }) => title),
    issns: issns.toSorted(),
  }));

describe('grouping articles', () => {
  it('follows a chain of shared ISSNs to its end, whatever order it is met in', () => {
    const chain = [
      article('a', [ONE]),
      article('b', [FOUR]),
      article('c', [THREE, FOUR]),
      article('d', [TWO, ONE]),
      article('e', [THREE, TWO]),
    ];
    const whole = { count: 5, issns: [ONE, TWO, THREE, FOUR] };
    expect(outline(chain)).toEqual([{ ...whole, examples: ['a', 'b'] }]);
    expect(outline(chain.toReversed())).toEqual([{ ...whole, examples: ['e', 'd'] }]);
  });

  it('reads one ISSN out of its spellings', () => {
    expect(outline([article('a', ['0000006x']), article('b', [' 0000-006X'])])).toEqual([
      { count: 2, examples: ['a', 'b'], issns: [ENDS_IN_X] },
    ]);
  });

  it('ties an article without a valid ISSN to no journal', () => {
    expect(outline([article('a', []), article('b', ['0000-0018']), article('c', [ONE])])).toEqual([
      { count: 1, examples: ['c'], issns: [ONE] },
    ]);
  });

  it('puts the journal of the newest article first', () => {
    const groups = outline([article('a', [TWO]), article('b', [ONE]), article('c', [TWO])]);
    expect(groups.map(({ issns }) => issns)).toEqual([[TWO], [ONE]]);
  });

  it('dates a journal by its newest dated article, or not at all', () => {
    const [dated, undated] = groupByJournal([
      article('a', [ONE]),
      article('b', [ONE], { month: 9, year: 2025 }),
      article('c', [ONE], { month: 10, year: 2025 }),
      article('d', [TWO]),
    ]);
    expect(dated).toMatchObject({ articles: 3, newest: '2025-10' });
    expect(undated).not.toHaveProperty('newest');
  });
});

describe('joining journal records', () => {
  const record = (title: string, bibjson: Record<string, unknown>) =>
    JournalRecordSchema.parse(sparseRecord(title, { title, ...bibjson }));
  /** As a lookup answers: each record under every ISSN that was asked for and that it holds. */
  const underEach = (...held: [issn: string, ...records: JournalRecord[]][]) =>
    new Map(held.map(([issn, ...records]) => [issn, records]));
  const share = (issn: string, articles: number, more: Partial<SampledJournal> = {}) => ({
    articles,
    examples: [],
    issns: [issn],
    ...more,
  });
  const summary = (venues: ReturnType<typeof joinVenues>) =>
    venues.map(({ articles, journal: { title } }) => [title, articles]);

  it('counts a journal once when both of its ISSNs were asked for', () => {
    const coral = record('Coral Quarterly', { eissn: TWO, pissn: ONE });
    const groups = [share(ONE, 2, { issns: [ONE, TWO] })];
    const venues = joinVenues(groups, underEach([ONE, coral], [TWO, coral]), undefined);
    expect(summary(venues)).toEqual([['Coral Quarterly', 2]]);
  });

  it('shows a journal that is listed twice once, with all of its articles', () => {
    const twice = [record('Coral Quarterly', { eissn: ONE }), record('Coral Q.', { eissn: ONE })];
    expect(summary(joinVenues([share(ONE, 4)], underEach([ONE, ...twice]), undefined))).toEqual([
      [expect.stringMatching(/^Coral Q/), 4],
    ]);
  });

  it('leaves out a group without a record, and one whose record does not fit', () => {
    const found = underEach(
      [ONE, record('charges', { apc: { has_apc: true }, eissn: ONE })],
      [TWO, record('charges nothing', { apc: { has_apc: false }, eissn: TWO })],
    );
    const groups = [share(ONE, 9), share(TWO, 1), share(THREE, 5)];
    expect(summary(joinVenues(groups, found, ({ fees }) => fees.apc === false))).toEqual([
      ['charges nothing', 1],
    ]);
  });

  it('puts a journal without a date after the dated ones with as many articles', () => {
    const issns = [ONE, TWO, THREE] as string[];
    const found = underEach(
      ...issns.map((issn, index): [string, JournalRecord] => [
        issn,
        record(`${'abc'[index]}`, { eissn: issn }),
      ]),
    );
    const groups = [
      share(ONE as string, 1),
      share(TWO as string, 1, { newest: '2019-12' }),
      share(THREE as string, 1, { newest: '2020-01' }),
    ];
    expect(summary(joinVenues(groups, found, undefined))).toEqual([
      ['c', 1],
      ['b', 1],
      ['a', 1],
    ]);
  });

  it('never emits a pre-fetched journal record that has zero sampled articles', () => {
    const found = underEach(
      [ONE, record('With Articles', { eissn: ONE })],
      [TWO, record('Phantom Single', { eissn: TWO })],
      [THREE, record('Phantom Dual', { eissn: FOUR, pissn: THREE })],
      [FOUR, record('Phantom Dual', { eissn: FOUR, pissn: THREE })],
    );
    expect(summary(joinVenues([share(ONE, 2)], found, undefined))).toEqual([['With Articles', 2]]);
  });
});

type VenueSource = Fetch | IndexService | SimulatedDirectory;

function useVenueRunner() {
  const clock = useFakeClock();
  const disposers: (() => void)[] = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
  });

  const createIndex = (fetch: Fetch): IndexService => {
    const index = createIndexService({ fetch, now: clock.now });
    disposers.push(() => index.dispose());
    return index;
  };

  const runner = (source: VenueSource) => {
    const index =
      typeof source === 'function'
        ? createIndex(source)
        : 'respond' in source
          ? createIndex(async (url) => source.respond(new Request(url)))
          : source;
    const samples = new TtlCache<VenueSample>({ maxEntries: 10, now: clock.now, ttlMs: 60_000 });
    return async (
      topicText: string,
      filterInput: Partial<PolicyFilterInput> = {},
      {
        publishedSince,
        sample = 50,
        signal,
      }: { publishedSince?: string; sample?: number; signal?: AbortSignal } = {},
    ) => {
      const parsed = parseQueryText(topicText);
      if (!parsed) throw new Error('topic failed to parse');
      const filters = resolvePolicyFilters({ apc_currency: 'USD', ...filterInput }, undefined);
      return clock.settle(
        findVenues(
          {
            filters,
            sample,
            topic: {
              clauses: [
                ...filters.articleClauses,
                ...(publishedSince
                  ? [
                      {
                        clause: `index.date:[${publishedSince.slice(0, 7)}-01 TO 2100-01-01]`,
                        input: 'published_since',
                      },
                    ]
                  : []),
              ],
              text: textCondition(parsed, 'articles', 'topic'),
            },
          },
          { index, now: clock.now, samples },
          startCall(signal ? { signal } : {}),
        ),
      );
    };
  };

  return { createIndex, runner };
}

describe('findVenues URL-length spelling fallback (fitNames)', () => {
  const venues = useVenueRunner();

  const runFind = async (
    topicText: string,
    filterInput: { institution?: string[]; publisher?: string[] } = {},
  ) => {
    const dir = simulateDirectory({
      articles: [
        sparseRecord('a1', {
          journal: { issns: [ONE], publisher: 'Science and Technology' },
          keywords: ['reef', "women's", 'research and development', 'topic0 & reef'],
          title: 'Reef women’s research & development',
          year: '2026',
        }),
      ],
      journals: [
        sparseRecord('j1', {
          eissn: ONE,
          institution: { name: 'Arts and Sciences' },
          publisher: { name: 'Science and Technology' },
          title: 'Reef Journal',
        }),
      ],
    });
    const result = await venues.runner(dir)(topicText, filterInput, { sample: 10 });
    return { dir, result };
  };

  it('drops topic spellings independently when topic alone overflows the article URL', async () => {
    // 14 phrases with "&" expand 3x across 3 fields, overflowing 4,097 chars unless asGiven is used.
    const topic = Array.from({ length: 14 }, (_, i) => `"topic${i} & reef"`).join(' OR ');
    const { dir, result } = await runFind(topic);
    expect(result.asGivenInputs).toEqual(['topic']);
    const articleQuery = dir.seen.find(({ target }) => target === 'articles')?.query ?? '';
    expect(articleQuery).not.toContain('&amp;');
    expect(articleQuery).toContain('"topic0 & reef"');
  });

  it('drops institution spellings alone when institution overflows journal lookup, keeping topic spellings', async () => {
    const longInstitutions = [...FIFTY_INSTITUTIONS.slice(0, 45), 'Arts and Sciences'];
    const { dir, result } = await runFind("women's", { institution: longInstitutions });
    expect(result.asGivenInputs).toEqual(['institution']);
    const articleQuery = dir.seen.find(({ target }) => target === 'articles')?.query ?? '';
    const journalQuery = dir.seen.find(({ target }) => target === 'journals')?.query ?? '';
    expect(articleQuery).toContain('women’s');
    expect(journalQuery).not.toContain('Arts & Sciences');
    expect(journalQuery).toContain('"Arts and Sciences"');
  });

  it('drops both publisher and institution when journal lookup overflows with both expanded', async () => {
    const longNames = Array.from(
      { length: 18 },
      (_, i) => `Science and Society ${i} ${'x'.repeat(25)}`,
    );
    const { dir, result } = await runFind("women's", {
      institution: [...longNames, 'Arts and Sciences'],
      publisher: [...longNames, 'Science and Technology'],
    });
    expect(result.asGivenInputs).toEqual(['publisher', 'institution']);
    const articleQuery = dir.seen.find(({ target }) => target === 'articles')?.query ?? '';
    const journalQuery = dir.seen.find(({ target }) => target === 'journals')?.query ?? '';
    // Topic stays expanded because article query fits once publisher drops.
    expect(articleQuery).toContain('women’s');
    expect(articleQuery).not.toContain('Science & Technology');
    expect(journalQuery).not.toContain('Science & Technology');
    expect(journalQuery).not.toContain('Arts & Sciences');
  });

  it('drops topic only when journal lookup fits and dropping topic alone makes articles fit', async () => {
    const topic = Array.from({ length: 14 }, (_, i) => `"topic${i} & reef"`).join(' OR ');
    const { dir, result } = await runFind(topic, { publisher: ['Science and Technology'] });
    expect(result.asGivenInputs).toEqual(['topic']);
    const articleQuery = dir.seen.find(({ target }) => target === 'articles')?.query ?? '';
    const journalQuery = dir.seen.find(({ target }) => target === 'journals')?.query ?? '';
    expect(articleQuery).not.toContain('"topic0 &amp; reef"');
    // Publisher stays expanded in both article and journal queries.
    expect(articleQuery).toContain('"Science & Technology"');
    expect(journalQuery).toContain('"Science & Technology"');
  });

  it('drops publisher in both queries while keeping institution expanded when only articles overflow', async () => {
    const longPlainTopic = `reef ${'OR lagoon '.repeat(13)}`;
    const names = Array.from(
      { length: 3 },
      (_, i) => `Science and Technology ${i} ${'x'.repeat(230)}`,
    );
    const { dir, result } = await runFind(longPlainTopic, {
      institution: ['Arts and Sciences'],
      publisher: [...names, 'Science and Technology'],
    });
    expect(result.asGivenInputs).toEqual(['publisher']);
    const articleQuery = dir.seen.find(({ target }) => target === 'articles')?.query ?? '';
    const journalQuery = dir.seen.find(({ target }) => target === 'journals')?.query ?? '';
    expect(articleQuery).not.toContain('"Science & Technology"');
    expect(journalQuery).not.toContain('"Science & Technology"');
    expect(journalQuery).toContain('"Arts & Sciences"');
  });

  it('drops both topic and publisher when both overflow', async () => {
    const topic = Array.from({ length: 12 }, (_, i) => `"topic${i} & reef"`).join(' OR ');
    const longPublishers = Array.from(
      { length: 20 },
      (_, i) => `Science and Society ${i} ${'x'.repeat(28)}`,
    );
    const { dir, result } = await runFind(topic, {
      publisher: [...longPublishers, 'Science and Technology'],
    });
    expect(result.asGivenInputs).toEqual(['topic', 'publisher']);
    const articleQuery = dir.seen.find(({ target }) => target === 'articles')?.query ?? '';
    const journalQuery = dir.seen.find(({ target }) => target === 'journals')?.query ?? '';
    expect(articleQuery).not.toContain('"topic0 &amp; reef"');
    expect(articleQuery).not.toContain('"Science & Technology"');
    expect(journalQuery).not.toContain('"Science & Technology"');
  });
});

describe('findVenues baseline without institution (characterization)', () => {
  const venues = useVenueRunner();

  it('samples articles first, then looks up sampled ISSNs once, and reuses cached sample across post-sample filters', async () => {
    const dir = simulateDirectory({
      articles: [
        sparseRecord('a1', { journal: { issns: [ONE] }, keywords: ['reef'], year: '2026' }),
        sparseRecord('a2', { journal: { issns: [TWO] }, keywords: ['reef'], year: '2026' }),
      ],
      journals: [
        sparseRecord('j1', {
          apc: { has_apc: false },
          eissn: ONE,
          other_charges: { has_other_charges: false },
          title: 'Free Reef',
        }),
        sparseRecord('j2', { apc: { has_apc: true }, eissn: TWO, title: 'Paid Reef' }),
      ],
    });
    const run = venues.runner(dir);

    const first = await run('reef', {}, { sample: 10 });
    expect(first.venues.map(({ journal: { title } }) => title)).toEqual(['Free Reef', 'Paid Reef']);
    expect(first.journalsSeen).toBe(2);
    expect(first.cached).toBe(false);
    expect(dir.seen.map(({ target }) => target)).toEqual(['articles', 'journals']);
    expect(dir.seen[1]?.query).toContain(`index.issn.exact:(${ONE} OR ${TWO})`);

    const second = await run('reef', { fees: 'none' }, { sample: 10 });
    expect(second.venues.map(({ journal: { title } }) => title)).toEqual(['Free Reef']);
    expect(second.journalsSeen).toBe(2);
    expect(second.cached).toBe(true);
    // Reused the cached article sample: only one additional journal lookup was sent.
    expect(dir.seen.map(({ target }) => target)).toEqual(['articles', 'journals', 'journals']);
  });
});

describe('findVenues institution pre-lookup (#40)', () => {
  const venues = useVenueRunner();
  const makeRunner = (dir: SimulatedDirectory) => venues.runner(dir);

  it('pre-fetches 38 USP-like journals in 1 request, narrows articles by sorted ISSNs, and skips post-sample lookup', async () => {
    // Captured USP records plus 35 additional USP journals (38 total, matching live USP count).
    const uspJournals = [
      sparseRecord('usp-tulha', {
        apc: { has_apc: false },
        eissn: '2447-7117',
        institution: { name: 'Universidade de São Paulo' },
        other_charges: { has_other_charges: false },
        publisher: { country: 'BR', name: 'Universidade de São Paulo' },
        title: 'Revista da Tulha',
      }),
      sparseRecord('usp-rege', {
        apc: { has_apc: false },
        eissn: '2177-8736',
        institution: { name: 'Universidade de São Paulo' },
        other_charges: { has_other_charges: false },
        pissn: '1809-2276',
        publisher: { country: 'GB', name: 'Emerald Publishing' },
        title: 'REGE Revista de Gestão',
      }),
      sparseRecord('usp-significacao', {
        apc: { has_apc: false },
        eissn: '2316-7114',
        institution: { name: 'Universidade de São Paulo' },
        other_charges: { has_other_charges: false },
        pissn: '1516-4330',
        publisher: { country: 'BR', name: 'Universidade de São Paulo' },
        title: 'Significação: Revista de Cultura Audiovisual',
      }),
      ...Array.from({ length: 35 }, (_, i) =>
        sparseRecord(`usp-extra-${i}`, {
          apc: { has_apc: false },
          eissn: issnOf(100 + i),
          institution: { name: 'Universidade de São Paulo' },
          other_charges: { has_other_charges: false },
          publisher: { country: 'BR', name: 'Universidade de São Paulo' },
          title: `USP Journal ${i}`,
        }),
      ),
    ];
    // 60 newer worldwide articles push older USP articles completely out of sample: 50 without pre-filtering.
    const worldwideArticles = Array.from({ length: 60 }, (_, i) =>
      sparseRecord(`world-${i}`, {
        journal: { issns: [issnOf(500 + i)] },
        keywords: ['education'],
        month: '12',
        title: `Worldwide education ${i}`,
        year: '2026',
      }),
    );
    const uspArticles = [
      sparseRecord('usp-art-1', {
        journal: { issns: ['2447-7117'], title: 'Revista da Tulha' },
        keywords: ['music education'],
        month: '11',
        title: 'Piano teaching in non-formal contexts',
        year: '2026',
      }),
      sparseRecord('usp-art-2', {
        journal: { issns: ['2447-7117'], title: 'Revista da Tulha' },
        keywords: ['music education'],
        month: '07',
        title: 'Music education for older adults',
        year: '2026',
      }),
      sparseRecord('usp-art-3', {
        journal: { issns: ['1809-2276', '2177-8736'], title: 'REGE Revista de Gestão' },
        keywords: ['Online higher education'],
        month: '10',
        title: 'Artificial intelligence in higher education',
        year: '2026',
      }),
    ];
    const dir = simulateDirectory({
      articles: [...worldwideArticles, ...uspArticles],
      journals: uspJournals,
    });
    const run = makeRunner(dir);

    const result = await run(
      'education',
      { institution: ['Universidade de São Paulo'] },
      { sample: 50 },
    );

    expect(result.venues.map(({ articles, journal: { title } }) => [title, articles])).toEqual([
      ['Revista da Tulha', 2],
      ['REGE Revista de Gestão', 1],
    ]);
    expect(result.matchingTotal).toBe(3);
    expect(result.sampled).toBe(3);
    expect(result.journalsSeen).toBe(2);
    // 1 journal pre-lookup + 1 narrowed article search + 0 post-sample lookups.
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);
    expect(dir.seen[1]?.query).toContain('index.issn.exact:(');
  });

  it('pre-fetches 63 CAS-like journals across 2 pages with 0 post-sample lookups', async () => {
    const casJournals = Array.from({ length: 63 }, (_, i) =>
      sparseRecord(`cas-${i}`, {
        eissn: issnOf(200 + i),
        institution: { name: 'Chinese Academy of Sciences' },
        title: `CAS Journal ${i}`,
      }),
    );
    const casArticles = [
      sparseRecord('cas-art-1', {
        journal: { issns: [issnOf(200)] },
        keywords: ['climate change'],
        month: '01',
        title: 'Climate study 1',
        year: '2025',
      }),
      sparseRecord('cas-art-2', {
        journal: { issns: [issnOf(262)] },
        keywords: ['climate change'],
        month: '02',
        title: 'Climate study 2',
        year: '2025',
      }),
    ];
    const noiseArticles = Array.from({ length: 60 }, (_, i) =>
      sparseRecord(`noise-${i}`, {
        journal: { issns: [issnOf(700 + i)] },
        keywords: ['climate change'],
        month: '12',
        title: `Global climate ${i}`,
        year: '2026',
      }),
    );
    const dir = simulateDirectory({
      articles: [...noiseArticles, ...casArticles],
      journals: casJournals,
    });
    const run = makeRunner(dir);

    const result = await run(
      'climate change',
      { institution: ['Chinese Academy of Sciences'] },
      { sample: 50 },
    );

    expect(result.venues.map(({ journal: { title } }) => title)).toEqual([
      'CAS Journal 62',
      'CAS Journal 0',
    ]);
    // 2 journal pre-lookup pages + 1 narrowed article search + 0 post-sample lookups.
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals', 'journals', 'articles']);
  });

  it('short-circuits on 0 matching journals with 1 journal request and 0 article requests', async () => {
    const dir = simulateDirectory({
      articles: [
        sparseRecord('a1', {
          journal: { issns: [ONE] },
          keywords: ['education'],
          year: '2026',
        }),
      ],
      journals: [
        sparseRecord('j1', {
          eissn: ONE,
          institution: { name: 'Universidade de São Paulo' },
          title: 'USP Journal',
        }),
      ],
    });
    const run = makeRunner(dir);

    const result = await run('education', { institution: ['Nonexistent Fictional Society 99999'] });

    expect(result.venues).toEqual([]);
    expect(result.matchingTotal).toBe(0);
    expect(result.sampled).toBe(0);
    expect(result.journalsSeen).toBe(0);
    expect(result.institutionPreFilter).toEqual({ kind: 'no_journals' });
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals']);
  });

  it('pre-fetches exactly 150 journals across 3 pages and narrows without overflow', async () => {
    const journals = Array.from({ length: 150 }, (_, i) =>
      sparseRecord(`cap-${i}`, {
        eissn: issnOf(1_000 + i),
        institution: { name: 'Exact Cap Society' },
        title: `Cap Journal ${i}`,
      }),
    );
    const articles = [
      sparseRecord('cap-a1', {
        journal: { issns: [issnOf(1_149)] },
        keywords: ['reef'],
        month: '01',
        title: 'Last cap journal article',
        year: '2025',
      }),
    ];
    const dir = simulateDirectory({ articles, journals });
    const run = makeRunner(dir);

    const result = await run('reef', { institution: ['Exact Cap Society'] });

    expect(result.institutionPreFilter).toEqual({ kind: 'applied' });
    expect(result.venues.map(({ journal: { title } }) => title)).toEqual(['Cap Journal 149']);
    // 3 journal pages (50 + 50 + 50) + 1 article request + 0 post-sample lookups.
    expect(dir.seen.map(({ target }) => target)).toEqual([
      'journals',
      'journals',
      'journals',
      'articles',
    ]);
  });

  it('stops after 1 journal request on >150 overflow and falls back to post-sample filtering', async () => {
    const journals = Array.from({ length: 151 }, (_, i) =>
      sparseRecord(`over-${i}`, {
        eissn: issnOf(2_000 + i),
        institution: { name: 'University' },
        title: `University Journal ${i}`,
      }),
    );
    const articles = [
      sparseRecord('over-a1', {
        journal: { issns: [issnOf(2_000)] },
        keywords: ['education'],
        month: '05',
        title: 'University study',
        year: '2026',
      }),
    ];
    const dir = simulateDirectory({ articles, journals });
    const run = makeRunner(dir);

    const result = await run('education', { institution: ['University'] });

    expect(result.institutionPreFilter).toEqual({
      kind: 'overflow',
      matchedJournals: 151,
      reason: 'journal_cap',
    });
    expect(result.venues.map(({ journal: { title } }) => title)).toEqual(['University Journal 0']);
    // 1 journal page (detects total 151 > 150) + 1 un-narrowed article search + 1 post-sample ISSN lookup.
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals', 'articles', 'journals']);
    expect(dir.seen[1]?.query).not.toContain('index.issn.exact:');
    expect(dir.seen[2]?.query).toContain(`index.issn.exact:(${issnOf(2_000)})`);
  });

  it('applies max_apc liveRowFits locally before narrowing and short-circuits when none survive', async () => {
    const dir = simulateDirectory({
      articles: [
        sparseRecord('a-usd-over', { journal: { issns: [ONE] }, keywords: ['reef'], year: '2026' }),
        sparseRecord('a-usd-ok', { journal: { issns: [TWO] }, keywords: ['reef'], year: '2026' }),
      ],
      journals: [
        // Quotes 900 USD and 400 EUR: passes DOAJ's separate max.price/max.currency query, fails liveRowFits in USD.
        sparseRecord('j-eur-trick', {
          apc: {
            has_apc: true,
            max: [
              { currency: 'USD', price: 900 },
              { currency: 'EUR', price: 400 },
            ],
          },
          eissn: ONE,
          institution: { name: 'APC Test Institute' },
          title: 'Too Expensive In USD',
        }),
        sparseRecord('j-affordable', {
          apc: { has_apc: true, max: [{ currency: 'USD', price: 450 }] },
          eissn: TWO,
          institution: { name: 'APC Test Institute' },
          title: 'Affordable In USD',
        }),
      ],
    });
    const run = makeRunner(dir);

    // One survives: only TWO enters index.issn.exact, ONE is never sampled.
    const partial = await run('reef', {
      apc_currency: 'USD',
      institution: ['APC Test Institute'],
      max_apc: 500,
    });
    expect(partial.institutionPreFilter).toEqual({ kind: 'applied' });
    expect(partial.venues.map(({ journal: { title } }) => title)).toEqual(['Affordable In USD']);
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);
    expect(dir.seen[1]?.query).toContain(`index.issn.exact:(${TWO})`);
    expect(dir.seen[1]?.query).not.toContain(ONE);

    // None survive at max_apc: 400 USD: short-circuits with 0 article requests.
    dir.seen.length = 0;
    const none = await run('reef', {
      apc_currency: 'USD',
      institution: ['APC Test Institute'],
      max_apc: 400,
    });
    expect(none.institutionPreFilter).toEqual({ kind: 'no_journals' });
    expect(none.venues).toEqual([]);
    expect(none.matchingTotal).toBe(0);
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals']);
  });

  it('short-circuits with no_journals when pre-fetched journals carry no valid normalized ISSN', async () => {
    const dir = simulateDirectory({
      articles: [
        sparseRecord('a1', { journal: { issns: [ONE] }, keywords: ['reef'], year: '2026' }),
      ],
      journals: [
        sparseRecord('j-bad-issn', {
          eissn: '0000-0018', // bad check digit
          institution: { name: 'Malformed ISSN Society' },
          title: 'Bad ISSN Journal',
        }),
      ],
    });
    const run = makeRunner(dir);

    const result = await run('reef', { institution: ['Malformed ISSN Society'] });

    expect(result.institutionPreFilter).toEqual({ kind: 'no_journals' });
    expect(result.venues).toEqual([]);
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals']);
  });

  it('omits redundant articleClauses from narrowed query while keeping published_since and applying all filters in pre-lookup', async () => {
    const dir = simulateDirectory({
      articles: [
        sparseRecord('old-a', {
          journal: { country: 'US', issns: [ONE], language: ['EN'], publisher: 'Stale Copy' },
          keywords: ['reef'],
          month: '01',
          title: 'Before window',
          year: '2024',
        }),
        sparseRecord('new-a', {
          // Stale article copy disagrees with live journal on country/language/publisher, yet still matches via ISSN!
          journal: { country: 'US', issns: [ONE], language: ['EN'], publisher: 'Stale Copy' },
          keywords: ['reef'],
          month: '07',
          title: 'Inside window',
          year: '2025',
        }),
      ],
      journals: [
        sparseRecord('j-br', {
          apc: { has_apc: false },
          eissn: ONE,
          institution: { name: 'Universidade de São Paulo' },
          language: ['PT'],
          other_charges: { has_other_charges: false },
          publisher: { country: 'BR', name: 'Emerald Publishing' },
          title: 'Fresh BR Journal',
        }),
      ],
    });
    const run = makeRunner(dir);

    const result = await run(
      'reef',
      {
        country: ['BR'],
        fees: 'none',
        institution: ['Universidade de São Paulo'],
        language: ['PT'],
        publisher: ['Emerald Publishing'],
      },
      { publishedSince: '2025-06-15' },
    );

    expect(result.institutionPreFilter).toEqual({ kind: 'applied' });
    expect(result.venues.map(({ journal: { title } }) => title)).toEqual(['Fresh BR Journal']);
    expect(result.venues[0]?.examples.map(({ title }) => title)).toEqual(['Inside window']);
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals', 'articles']);
    const journalQuery = dir.seen[0]?.query ?? '';
    const articleQuery = dir.seen[1]?.query ?? '';
    expect(journalQuery).toContain('bibjson.institution.name:("Universidade de São Paulo")');
    expect(journalQuery).toContain('bibjson.publisher.country.exact:("BR")');
    expect(journalQuery).toContain('bibjson.language.exact:("PT")');
    expect(journalQuery).toContain('bibjson.publisher.name:("Emerald Publishing")');
    expect(articleQuery).toContain(`index.issn.exact:(${ONE})`);
    expect(articleQuery).toContain('index.date:[2025-06-01 TO 2100-01-01]');
    expect(articleQuery).not.toContain('bibjson.journal.country');
    expect(articleQuery).not.toContain('bibjson.journal.language');
    expect(articleQuery).not.toContain('bibjson.journal.publisher');
  });

  it('drops topic spellings to fit narrowed ISSNs inside MAX_URL_CHARS and keeps canonical asGivenInputs order', async () => {
    // 75 dual-ISSN journals = 150 ISSNs (~2,550 chars encoded).
    // 5 "&" topic phrases expand 3x across 3 fields (~2,400 chars -> ~5,000 > 4,097), while as-given (~825 chars -> ~3,500 <= 4,097) fits.
    const journals = Array.from({ length: 75 }, (_, i) =>
      sparseRecord(`spell-${i}`, {
        eissn: issnOf(3_000 + i * 2),
        institution: { name: 'Arts and Sciences' },
        pissn: issnOf(3_000 + i * 2 + 1),
        title: `Spell Journal ${i}`,
      }),
    );
    const articles = [
      sparseRecord('spell-a1', {
        journal: { issns: [issnOf(3_000)] },
        keywords: ['topic0 & reef'],
        month: '05',
        title: 'Study on topic0 & reef',
        year: '2026',
      }),
    ];
    const dir = simulateDirectory({ articles, journals });
    const run = makeRunner(dir);

    const topic = Array.from({ length: 5 }, (_, i) => `"topic${i} & reef"`).join(' OR ');
    // Also force institution asGiven via fitNames to verify canonical ordering ['topic', 'institution'].
    const longInstitutions = [...FIFTY_INSTITUTIONS.slice(0, 45), 'Arts and Sciences'];
    const result = await run(topic, { institution: longInstitutions });

    expect(result.institutionPreFilter).toEqual({ kind: 'applied' });
    expect(result.asGivenInputs).toEqual(['topic', 'institution']);
    expect(result.venues.map(({ journal: { title } }) => title)).toEqual(['Spell Journal 0']);
    // 2 journal pages + 1 narrowed article search + 0 post-sample lookups.
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals', 'journals', 'articles']);
    const articleQuery = dir.seen[2]?.query ?? '';
    expect(articleQuery).toContain('index.issn.exact:(');
    expect(articleQuery).not.toContain('&amp;');
    expect(articleQuery).toContain('"topic0 & reef"');
  });

  it('falls back on url_limit when ISSNs exceed MAX_URL_CHARS even without topic spellings, while reusing pre-fetched records', async () => {
    // 140 dual-ISSN journals = 280 distinct ISSNs (~4,760 chars encoded > 4,097 even with 1-word topic).
    const journals = Array.from({ length: 140 }, (_, i) =>
      sparseRecord(`url-${i}`, {
        eissn: issnOf(4_000 + i * 2),
        institution: { name: 'Dense Dual-ISSN Consortium' },
        pissn: issnOf(4_000 + i * 2 + 1),
        title: `Dual Journal ${i}`,
      }),
    );
    const articles = [
      sparseRecord('url-a1', {
        journal: { issns: [issnOf(4_000)] },
        keywords: ["women's"],
        month: '05',
        title: "Women's health study",
        year: '2026',
      }),
      sparseRecord('url-a2', {
        journal: { issns: [issnOf(9_999)] },
        keywords: ["women's"],
        month: '06',
        title: 'Outside consortium',
        year: '2026',
      }),
    ];
    const dir = simulateDirectory({ articles, journals });
    const run = makeRunner(dir);

    const result = await run("women's", { institution: ['Dense Dual-ISSN Consortium'] });

    expect(result.institutionPreFilter).toEqual({
      kind: 'overflow',
      matchedJournals: 140,
      reason: 'url_limit',
    });
    // Topic spellings were NOT dropped because fallback uses the original sendable article query!
    expect(result.asGivenInputs).toBeUndefined();
    expect(result.venues.map(({ journal: { title } }) => title)).toEqual(['Dual Journal 0']);
    expect(result.journalsSeen).toBe(2);
    // 3 journal pages + 1 un-narrowed article search + 0 post-sample lookups (reused all 140 records!).
    expect(dir.seen.map(({ target }) => target)).toEqual([
      'journals',
      'journals',
      'journals',
      'articles',
    ]);
    expect(dir.seen[3]?.query).not.toContain('index.issn.exact:');
    expect(dir.seen[3]?.query).toContain('women’s');
  });

  it('falls back to post-sample filtering when pre-lookup stops incomplete (deadline)', async () => {
    const dir = simulateDirectory({
      articles: [
        sparseRecord('inc-a1', {
          journal: { issns: [ONE] },
          keywords: ['reef'],
          month: '05',
          title: 'Reef article',
          year: '2026',
        }),
      ],
      journals: [
        sparseRecord('inc-j1', {
          eissn: ONE,
          institution: { name: 'Slow Society' },
          title: 'Slow Journal',
        }),
      ],
    });
    const realIndex = venues.createIndex(async (url) => dir.respond(new Request(url)));
    const wrappedIndex: IndexService = {
      dispose: () => realIndex.dispose(),
      findArticlesByDoi: (dois, call) => realIndex.findArticlesByDoi(dois, call),
      findJournalsByIssn: (issns, call, opts) => realIndex.findJournalsByIssn(issns, call, opts),
      findSuccessors: (issns, call) => realIndex.findSuccessors(issns, call),
      sampleArticles: (query, sample, call) => realIndex.sampleArticles(query, sample, call),
      async search(plan, options, call) {
        const page = await realIndex.search(plan, options, call);
        return { ...page, stopped: 'deadline' };
      },
    };

    const result = await venues.runner(wrappedIndex)('reef', { institution: ['Slow Society'] });

    expect(result.institutionPreFilter).toEqual({ kind: 'incomplete' });
    expect(result.venues.map(({ journal: { title } }) => title)).toEqual(['Slow Journal']);
    // 1 incomplete pre-lookup + 1 un-narrowed article search + 1 post-sample ISSN lookup.
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals', 'articles', 'journals']);
  });

  it.each<[label: string, respond: (req: Request) => Response | Promise<Response>, reason: string]>(
    [
      [
        'rate_limited',
        () => new Response('', { headers: { 'retry-after': '30' }, status: 429 }),
        'rate_limited',
      ],
      ['upstream_unavailable', () => new Response('', { status: 502 }), 'upstream_unavailable'],
      ['upstream_rejected', () => capturedError('refused_query'), 'upstream_rejected'],
      ['record_too_large', () => oversizedResponse(), 'record_too_large'],
    ],
  )(
    'propagates %s from pre-lookup instead of treating it as zero journals',
    async (_, respond, reason) => {
      const run = venues.runner(async (url) => respond(new Request(url)));

      await expect(
        run('reef', { institution: ['Universidade de São Paulo'] }),
      ).rejects.toMatchObject({ data: { reason } });
    },
  );

  it('propagates caller abort during pre-lookup and rejects unsendable topic before any request', async () => {
    const caller = new AbortController();
    let calls = 0;
    const run = venues.runner(async (url, init) => {
      calls++;
      const response = hang(new Request(url, init));
      caller.abort(new Error('Caller gone'));
      return response;
    });

    // Unsendable topic fails with query_too_long and 0 requests.
    await expect(
      run('珊'.repeat(500), { institution: ['Universidade de São Paulo'] }),
    ).rejects.toMatchObject({ data: { input: 'topic', reason: 'query_too_long' } });
    expect(calls).toBe(0);

    // Caller abort propagates untouched.
    await expect(
      run('reef', { institution: ['Universidade de São Paulo'] }, { signal: caller.signal }),
    ).rejects.toThrow('Caller gone');
    expect(calls).toBe(1);
  });

  it('omits topic from asGivenInputs when institution pre-lookup short-circuits with zero journals', async () => {
    const dir = simulateDirectory({ articles: [], journals: [] });
    const run = makeRunner(dir);
    // Topic with conjunction expansion that forces fitNames() to drop topic spellings against a long publisher,
    // while institution matches zero journals so no article search ever runs.
    const longTopic = Array.from({ length: 18 }, (_, i) => `"coral & reef${i}"`).join(' ');
    const longPublishers = Array.from({ length: 12 }, (_, i) => `Publisher Number ${i}`);
    const result = await run(longTopic, {
      institution: ['Nonexistent Society'],
      publisher: longPublishers,
    });

    expect(result.institutionPreFilter).toEqual({ kind: 'no_journals' });
    expect(dir.seen.map(({ target }) => target)).toEqual(['journals']);
    expect(result.asGivenInputs ?? []).not.toContain('topic');
  });

  it('falls back to sendable articleBase without throwing query_too_long after pre-lookup when articles exceeds URL limit', async () => {
    const longPublishers = Array.from(
      { length: 35 },
      (_, i) => `International Academic Press of Region ${String(i).padStart(2, '0')}`,
    );
    const topicText = Array.from({ length: 18 }, (_, i) => `photovoltaic${i}`).join(' ');
    const makeJournals = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        sparseRecord(`j-${String(i + 1).padStart(4, '0')}`, {
          eissn: issnOf(9_000 + i * 2 + 1),
          institution: { name: 'Universidade de São Paulo' },
          pissn: issnOf(9_000 + i * 2),
          publisher: { name: longPublishers[0] },
          title: `Journal ${i + 1}`,
        }),
      );

    // 1. url_limit fallback (145 dual-ISSN journals): 3 journal pages + 1 articleBase request + 0 post-sample lookups
    const urlJournals = makeJournals(145);
    const urlDir = simulateDirectory({
      articles: [
        sparseRecord('a-url', {
          journal: { issns: [issnOf(9_000)] },
          keywords: topicText.split(' '),
          month: '05',
          title: topicText,
          year: '2026',
        }),
      ],
      journals: urlJournals,
    });
    const urlResult = await makeRunner(urlDir)(topicText, {
      institution: ['Universidade de São Paulo'],
      publisher: longPublishers,
    });
    expect(urlResult.institutionPreFilter).toEqual({
      kind: 'overflow',
      matchedJournals: 145,
      reason: 'url_limit',
    });
    expect(urlResult.articleFiltersDropped).toBe(true);
    expect(urlResult.venues.map(({ journal: { title } }) => title)).toEqual(['Journal 1']);
    expect(urlDir.seen.map(({ target }) => target)).toEqual([
      'journals',
      'journals',
      'journals',
      'articles',
    ]);

    // 2. journal_cap fallback (155 journals): 1 journal page + 1 articleBase request + 1 post-sample ISSN lookup
    const capJournals = makeJournals(155);
    const capDir = simulateDirectory({
      articles: [
        sparseRecord('a-cap', {
          journal: { issns: [issnOf(9_000)] },
          keywords: topicText.split(' '),
          month: '05',
          title: topicText,
          year: '2026',
        }),
      ],
      journals: capJournals,
    });
    const capResult = await makeRunner(capDir)(topicText, {
      institution: ['Universidade de São Paulo'],
      publisher: longPublishers,
    });
    expect(capResult.institutionPreFilter).toEqual({
      kind: 'overflow',
      matchedJournals: 155,
      reason: 'journal_cap',
    });
    expect(capResult.articleFiltersDropped).toBe(true);
    expect(capResult.venues.map(({ journal: { title } }) => title)).toEqual(['Journal 1']);
    expect(capDir.seen.map(({ target }) => target)).toEqual(['journals', 'articles', 'journals']);

    // 3. Negative side: when articles itself fits (short publisher), articleFiltersDropped is absent
    const shortDir = simulateDirectory({
      articles: [
        sparseRecord('a-short', {
          journal: { issns: [issnOf(9_000)], publisher: 'Short Press' },
          keywords: ['reef'],
          month: '05',
          title: 'reef',
          year: '2026',
        }),
      ],
      journals: Array.from({ length: 155 }, (_, i) =>
        sparseRecord(`s-${String(i + 1).padStart(4, '0')}`, {
          eissn: issnOf(9_000 + i * 2),
          institution: { name: 'Universidade de São Paulo' },
          publisher: { name: 'Short Press' },
          title: `Short ${i + 1}`,
        }),
      ),
    });
    const shortResult = await makeRunner(shortDir)('reef', {
      institution: ['Universidade de São Paulo'],
      publisher: ['Short Press'],
    });
    expect(shortResult.articleFiltersDropped).toBeUndefined();
  });
});
