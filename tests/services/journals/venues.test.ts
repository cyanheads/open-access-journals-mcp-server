/**
 * @fileoverview Grouping sampled articles by journal and joining journal records
 * to the groups: the links, spellings, and gaps that are hard to set up through
 * the tool, which tests the rest.
 * @module tests/services/journals/venues.test
 */

import { afterEach, describe, expect, it } from 'vitest';
import { TtlCache } from '@/services/http/ttl-cache.js';
import { createIndexService } from '@/services/index-api/index-service.js';
import type { ArticleRow } from '@/services/index-api/mappers.js';
import { parseQueryText, textCondition } from '@/services/index-api/query-text.js';
import { type JournalRecord, JournalRecordSchema } from '@/services/index-api/records.js';
import { resolvePolicyFilters } from '@/services/journals/filters.js';
import type { SampledJournal, VenueSample } from '@/services/journals/venue-sample.js';
import { findVenues, groupByJournal, joinVenues } from '@/services/journals/venues.js';
import { FIFTY_INSTITUTIONS } from '../../fixtures/search/institution-names.js';
import { startCall } from '../../helpers/call-context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { simulateDirectory, sparseRecord } from '../../helpers/simulated-index.js';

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
});

describe('findVenues URL-length spelling fallback (fitNames)', () => {
  const clock = useFakeClock();
  const disposers: (() => void)[] = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
  });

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
    const index = createIndexService({
      fetch: async (url) => dir.respond(new Request(url)),
      now: clock.now,
    });
    disposers.push(() => index.dispose());
    const samples = new TtlCache<VenueSample>({ maxEntries: 10, now: clock.now, ttlMs: 60_000 });
    const parsed = parseQueryText(topicText);
    if (!parsed) throw new Error('topic failed to parse');
    const filters = resolvePolicyFilters({ apc_currency: 'USD', ...filterInput }, undefined);
    const call = startCall();
    const result = await clock.settle(
      findVenues(
        {
          filters,
          sample: 10,
          topic: {
            clauses: filters.articleClauses,
            text: textCondition(parsed, 'articles', 'topic'),
          },
        },
        { index, now: clock.now, samples },
        call,
      ),
    );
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
