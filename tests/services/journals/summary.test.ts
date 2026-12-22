/**
 * @fileoverview Counting and comparing journals: fee classes, medians, journals
 * in several groups or in none, subject levels, and the order of the groups.
 * @module tests/services/journals/summary.test
 */

import { describe, expect, it } from 'vitest';
import {
  DIMENSIONS,
  type Dimension,
  type GroupFigures,
  type SummaryOptions,
  summarizeJournals,
} from '@/services/journals/summary.js';
import { type JournalCells, parseJournals } from '../files/support.js';

/** The columns the summary reads, by a short name. */
const COLUMNS = {
  added: 'Added on Date',
  amount: 'APC amount',
  apc: 'APC',
  country: 'Country of publisher',
  languages: 'Languages in which the journal accepts manuscripts',
  licenses: 'Journal license',
  other: 'Has other fees',
  publisher: 'Publisher',
  review: 'Review process',
  subjects: 'Subjects',
  weeks: 'Average number of weeks between article submission and publication',
} as const;

type Journal = Partial<Record<keyof typeof COLUMNS, string>>;

function cells(journal: Journal): JournalCells {
  return Object.fromEntries(
    Object.entries(journal).map(([name, text]) => [COLUMNS[name as keyof typeof COLUMNS], text]),
  );
}

/** Sums up journals read from a CSV, as the server reads them. */
function summarize(journals: readonly Journal[], options: Partial<SummaryOptions> = {}) {
  return summarizeJournals(parseJournals(journals.map(cells)).rows, {
    currency: 'USD',
    groupBy: ['country'],
    order: 'journals',
    ...options,
  });
}

/** Each group as its values and its number of journals, in order. */
const sizes = (journals: readonly Journal[], options: Partial<SummaryOptions>) =>
  summarize(journals, options).groups.map(({ journals: count, values }) => [
    ...Object.values(values),
    count,
  ]);

const FREE = { apc: 'No', other: 'No' };

/**
 * Seven journals: two charge an APC in USD, one of them in BRL too; one in BRL
 * and EUR; one names no price; one charges only something else; one charges
 * nothing; and one has no answer about its APC.
 */
const FEES: readonly Journal[] = [
  { amount: '100 USD; 500 BRL', apc: 'Yes', country: 'Brazil', other: 'No', weeks: '4' },
  { amount: '300 USD', apc: 'Yes', country: 'Brazil', other: 'No', weeks: '10' },
  { ...FREE, country: 'Brazil', weeks: '6' },
  { apc: 'No', country: 'Peru', other: 'Yes' },
  { apc: 'Yes', country: 'Peru', other: 'Yes', weeks: '8' },
  { other: 'No' },
  { amount: '900 BRL; 700 BRL; 80 EUR', apc: 'Yes', country: 'Peru', other: 'No', weeks: '20' },
];

describe('the figures of a group', () => {
  const { groups, overall } = summarize(FEES);

  it('count fees by kind and take medians over the journals that state a value', () => {
    expect(groups).toEqual([
      {
        apc: 2,
        apc_journals: 2,
        journals: 3,
        median_apc: 200,
        median_weeks: 6,
        no_fee_share: expect.closeTo(1 / 3, 2),
        no_fees: 1,
        other_fees_only: 0,
        values: { country: 'Brazil' },
      },
      {
        apc: 2,
        apc_journals: 0,
        journals: 3,
        median_weeks: 14,
        no_fee_share: 0,
        no_fees: 0,
        other_fees_only: 1,
        values: { country: 'Peru' },
      },
      {
        apc: 0,
        apc_journals: 0,
        fees_not_recorded: 1,
        journals: 1,
        no_fees: 0,
        other_fees_only: 0,
        values: { country: 'not recorded' },
      },
    ]);
  });

  it('cover every journal once in the overall figures', () => {
    expect(overall).toEqual({
      apc: 4,
      apc_journals: 2,
      fees_not_recorded: 1,
      journals: 7,
      median_apc: 200,
      median_weeks: 8,
      // One of the six journals whose fees are on record.
      no_fee_share: expect.closeTo(1 / 6, 2),
      no_fees: 1,
      other_fees_only: 1,
    });
  });

  it.each<[apc: string, other: string, kind: keyof GroupFigures]>([
    ['Yes', '', 'apc'],
    ['Yes', 'Yes', 'apc'],
    ['No', 'No', 'no_fees'],
    ['No', 'Yes', 'other_fees_only'],
    ['No', '', 'fees_not_recorded'],
    ['', 'No', 'fees_not_recorded'],
    ['', 'Yes', 'fees_not_recorded'],
    ['', '', 'fees_not_recorded'],
  ])('with APC "%s" and other fees "%s" count under %s alone', (apc, other, kind) => {
    const figures = summarize([{ apc, other }]).overall;
    const kinds = ['apc', 'fees_not_recorded', 'no_fees', 'other_fees_only'] as const;
    expect(kinds.filter((name) => figures[name])).toEqual([kind]);
    expect(figures[kind]).toBe(1);
  });

  it('are 0 without medians or a share when there is no journal', () => {
    expect(summarize([])).toEqual({
      groups: [],
      overall: { apc: 0, apc_journals: 0, journals: 0, no_fees: 0, other_fees_only: 0 },
    });
  });
});

describe('a median', () => {
  it.each<[weeks: string[], median: number | undefined]>([
    [[], undefined],
    [['', ''], undefined],
    [['7'], 7],
    [['0', '0', '9'], 0],
    [['9', '1', '5'], 5],
    [['1', '2'], 1.5],
    [['4', '10', '6', '8'], 7],
    // As text, 100 would come first and 9 last.
    [['100', '9', '10'], 10],
    [['3', '', '5', ''], 4],
  ])('of weeks %j is %j', (weeks, median) => {
    const { overall } = summarize(weeks.map((text) => ({ weeks: text })));
    expect(overall.median_weeks).toBe(median);
    expect(Object.hasOwn(overall, 'median_weeks')).toBe(median !== undefined);
  });

  it.each<[amounts: string[], median: number | undefined, journals: number]>([
    [[''], undefined, 0],
    [['50 EUR'], undefined, 0],
    [['1200 USD', '50 EUR'], 1200, 1],
    [['1200 USD', '200 USD', '900 USD'], 900, 3],
    [['10.25 USD', '10.75 USD'], 10.5, 2],
    // The highest price of a journal counts, and only that one.
    [['100 USD; 900 USD; 300 USD', '1100 USD'], 1000, 2],
    [['0 USD', '10 USD'], 5, 2],
  ])('of prices %j is %j over %d journals', (amounts, median, journals) => {
    const { overall } = summarize(amounts.map((amount) => ({ amount, apc: 'Yes' })));
    expect(overall.median_apc).toBe(median);
    expect(Object.hasOwn(overall, 'median_apc')).toBe(median !== undefined);
    expect(overall.apc_journals).toBe(journals);
  });
});

describe('grouping by currency', () => {
  it('gives each currency a group with its median in that currency', () => {
    const { groups } = summarize(FEES, { groupBy: ['currency'] });
    expect(
      groups.map(({ apc_journals, journals, median_apc, median_weeks, values }) => ({
        ...values,
        apc_journals,
        journals,
        median_apc,
        median_weeks,
      })),
    ).toEqual([
      { apc_journals: 2, currency: 'BRL', journals: 2, median_apc: 700, median_weeks: 12 },
      { apc_journals: 2, currency: 'USD', journals: 2, median_apc: 200, median_weeks: 7 },
      { apc_journals: 1, currency: 'EUR', journals: 1, median_apc: 80, median_weeks: 20 },
    ]);
  });

  it('leaves the overall median in the currency asked for', () => {
    const { overall } = summarize(FEES, { currency: 'EUR', groupBy: ['currency'] });
    expect(overall).toMatchObject({ apc_journals: 1, journals: 7, median_apc: 80 });
  });

  it.each<[groupBy: Dimension[], groups: unknown[]]>([
    [
      ['currency', 'country'],
      [
        ['USD', 'Brazil', 200],
        ['BRL', 'Brazil', 500],
        ['BRL', 'Peru', 900],
        ['EUR', 'Peru', 80],
      ],
    ],
    [
      ['country', 'currency'],
      [
        ['Brazil', 'USD', 200],
        ['Brazil', 'BRL', 500],
        ['Peru', 'BRL', 900],
        ['Peru', 'EUR', 80],
      ],
    ],
  ])('works in either place of %j', (groupBy, expected) => {
    const { groups } = summarize(FEES, { groupBy });
    expect(
      groups.map(({ median_apc, values }) => [...groupBy.map((name) => values[name]), median_apc]),
    ).toEqual(expected);
  });

  it('has no group for journals that quote no price', () => {
    const { groups, overall } = summarize([FREE, { apc: 'Yes' }], { groupBy: ['currency'] });
    expect(groups).toEqual([]);
    expect(overall.journals).toBe(2);
  });
});

describe('a journal', () => {
  it.each<[groupBy: Dimension, journal: Journal, values: string[]]>([
    ['language', { languages: 'Spanish, English, Spanish' }, ['English', 'Spanish']],
    ['license', { licenses: 'CC BY, CC0' }, ['CC BY', 'CC0']],
    [
      'review_process',
      { review: 'Open peer review, Editorial review' },
      ['Editorial review', 'Open peer review'],
    ],
    [
      'subject',
      { subjects: 'Medicine: Nursing | Medicine: Surgery | Science' },
      ['Medicine', 'Science'],
    ],
    ['currency', { amount: '1 USD; 2 EUR; 3 USD', apc: 'Yes' }, ['EUR', 'USD']],
  ])('with several values of %s is in each group once', (groupBy, journal, values) => {
    expect(sizes([journal], { groupBy: [groupBy] })).toEqual(values.map((value) => [value, 1]));
  });

  it.each<Dimension>([
    'country',
    'fees',
    'language',
    'license',
    'publisher',
    'review_process',
    'subject',
  ])('without a %s is in the one group "not recorded"', (groupBy) => {
    const known: Journal = {
      ...FREE,
      country: 'Chile',
      languages: 'Spanish',
      licenses: 'CC BY',
      publisher: 'Universidad de Chile',
      review: 'Open peer review',
      subjects: 'Science',
    };
    const { groups, overall } = summarize([{}, known, {}], { groupBy: [groupBy] });
    expect(groups.map(({ journals }) => journals)).toEqual([2, 1]);
    expect(groups[0]?.values).toEqual({ [groupBy]: 'not recorded' });
    expect(overall.journals).toBe(3);
  });

  it('is counted in every pair of its values when two fields are grouped by', () => {
    const journals: Journal[] = [
      { languages: 'Spanish, English', licenses: 'CC BY, CC0' },
      { languages: 'English' },
    ];
    expect(sizes(journals, { groupBy: ['language', 'license'] })).toEqual([
      ['English', 'CC BY', 1],
      ['English', 'CC0', 1],
      ['English', 'not recorded', 1],
      ['Spanish', 'CC BY', 1],
      ['Spanish', 'CC0', 1],
    ]);
  });

  it('belongs to the year of its date added', () => {
    const journals = ['2019-12-31T23:59:59Z', '2020-01-01T00:00:00Z', '2020-06-01T09:00:00Z'];
    expect(
      sizes(
        journals.map((added) => ({ added })),
        { groupBy: ['year_added'] },
      ),
    ).toEqual([
      ['2020', 2],
      ['2019', 1],
    ]);
  });
});

describe('every grouping', () => {
  const journals = FEES.map((journal, i) => ({
    ...journal,
    languages: i % 2 ? 'Spanish, English' : 'Spanish',
    subjects: i % 3 ? 'Science: Physics | Medicine' : '',
  }));

  it.each(DIMENSIONS)('by %s has fee counts that add up to the journals of each group', (name) => {
    const { groups, overall } = summarize(journals, { groupBy: [name] });
    expect(groups.length).toBeGreaterThan(0);
    for (const figures of [...groups, overall]) {
      const { apc, fees_not_recorded = 0, no_fees, other_fees_only } = figures;
      expect(no_fees + apc + other_fees_only + fees_not_recorded).toBe(figures.journals);
      expect(figures.fees_not_recorded).not.toBe(0);
    }
  });
});

describe('grouping by subject', () => {
  const FILED: readonly Journal[] = [
    { subjects: 'Medicine' },
    { subjects: 'Medicine: Nursing' },
    { subjects: 'Medicine: Nursing: Midwifery' },
    { subjects: 'Medicine: Surgery: Anesthesiology: Pain | Science: Physics' },
    { subjects: 'Medicine | Medicine: Surgery' },
    { subjects: 'Medicine history: Hospitals' },
  ];

  it.each<[what: string, subjectPaths: string[] | undefined, groups: [string, number][]]>([
    [
      'no subject given',
      undefined,
      [
        ['Medicine', 5],
        ['Medicine history', 1],
        ['Science', 1],
      ],
    ],
    [
      'one subject given',
      ['Medicine'],
      [
        ['Medicine', 2],
        ['Medicine: Nursing', 2],
        ['Medicine: Surgery', 2],
        ['not recorded', 1],
      ],
    ],
    [
      'a subject below the top given',
      ['Medicine: Nursing'],
      [
        ['not recorded', 4],
        ['Medicine: Nursing', 1],
        ['Medicine: Nursing: Midwifery', 1],
      ],
    ],
    [
      'two subjects apart',
      ['Science', 'Medicine: Surgery'],
      [
        ['not recorded', 4],
        ['Medicine: Surgery', 1],
        ['Medicine: Surgery: Anesthesiology', 1],
        ['Science: Physics', 1],
      ],
    ],
    [
      'a subject and the one above it',
      ['Medicine: Nursing', 'Medicine'],
      [
        ['Medicine', 2],
        // Everything filed there or below, because it is also a child of Medicine.
        ['Medicine: Nursing', 2],
        ['Medicine: Surgery', 2],
        ['Medicine: Nursing: Midwifery', 1],
        ['not recorded', 1],
      ],
    ],
  ])('takes the level under what was asked for, with %s', (_, subjectPaths, groups) => {
    expect(sizes(FILED, { groupBy: ['subject'], subjectPaths })).toEqual(groups);
  });
});

describe('the order', () => {
  /** Shares of 1, 1, 1/2, 1/2, 0, and one unknown. */
  const RANKED: readonly Journal[] = [
    { ...FREE, country: 'Chile' },
    { ...FREE, country: 'Austria' },
    { ...FREE, country: 'Peru' },
    { apc: 'Yes', country: 'Peru' },
    { ...FREE, country: 'Brazil' },
    { ...FREE, country: 'Brazil' },
    { apc: 'Yes', country: 'Brazil' },
    { apc: 'Yes', country: 'Brazil' },
    { apc: 'Yes', country: 'Cuba' },
    { country: 'Aruba' },
    { country: 'Aruba' },
    { country: 'Aruba' },
  ];

  it('is most journals first, then by value', () => {
    expect(sizes(RANKED, { order: 'journals' })).toEqual([
      ['Brazil', 4],
      ['Aruba', 3],
      ['Peru', 2],
      ['Austria', 1],
      ['Chile', 1],
      ['Cuba', 1],
    ]);
  });

  it('is the highest share without fees first, then most journals, then by value', () => {
    expect(sizes(RANKED, { order: 'no_fee_share' })).toEqual([
      ['Austria', 1],
      ['Chile', 1],
      ['Brazil', 4],
      ['Peru', 2],
      ['Cuba', 1],
      // Unknown, which is not a share of 0.
      ['Aruba', 3],
    ]);
  });

  it('compares the second value when the first is the same', () => {
    const journals: Journal[] = [
      { country: 'Peru', languages: 'Spanish' },
      { country: 'Peru', languages: 'Quechua' },
      { country: 'Chile', languages: 'Spanish' },
    ];
    expect(sizes(journals, { groupBy: ['country', 'language'] })).toEqual([
      ['Chile', 'Spanish', 1],
      ['Peru', 'Quechua', 1],
      ['Peru', 'Spanish', 1],
    ]);
    expect(sizes(journals, { groupBy: ['language', 'country'] })).toEqual([
      ['Quechua', 'Peru', 1],
      ['Spanish', 'Chile', 1],
      ['Spanish', 'Peru', 1],
    ]);
  });
});
