/**
 * @fileoverview Grouping sampled articles by journal and joining journal records
 * to the groups: the links, spellings, and gaps that are hard to set up through
 * the tool, which tests the rest.
 * @module tests/services/journals/venues.test
 */

import { describe, expect, it } from 'vitest';
import type { ArticleRow } from '@/services/index-api/mappers.js';
import { type JournalRecord, JournalRecordSchema } from '@/services/index-api/records.js';
import type { SampledJournal } from '@/services/journals/venue-sample.js';
import { groupByJournal, joinVenues } from '@/services/journals/venues.js';
import { sparseRecord } from '../../helpers/simulated-index.js';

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
