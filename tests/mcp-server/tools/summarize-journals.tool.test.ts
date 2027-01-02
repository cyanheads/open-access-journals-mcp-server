/**
 * @fileoverview `oajournals_summarize_journals` through its contract: every
 * grouping, how groups add up, filters, paging, failures, and both surfaces.
 * @module tests/mcp-server/tools/summarize-journals.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { summarizeJournalsTool } from '@/mcp-server/tools/definitions/summarize-journals.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { DIMENSIONS, type Dimension } from '@/services/journals/summary.js';
import type { ReferenceEntry } from '@/services/reference/topics.js';
import {
  FILES_RECOVERY,
  FILES_UNAVAILABLE,
  invalidCursor,
  NO_APC_KEPT,
  UNKNOWN_VALUE_RECOVERY,
} from '../../fixtures/texts.js';
import { HOUR_MS, useFakeClock } from '../../helpers/fake-clock.js';
import {
  answerOf,
  failureOf,
  movedTo,
  readCursor,
  textOf,
  walkPages,
} from '../../helpers/tool-call.js';
import {
  csvFileAnswer,
  fakeUpstream,
  heldAnswer,
  htmlAnswer,
  type JournalCells,
  journalCsv,
  redirectAnswer,
  storageUrl,
  type Upstream,
} from '../../services/files/support.js';

const clock = useFakeClock();

const COUNTED_ONCE = 'Each journal is counted once.';
const NO_PRICE_NO_GROUP = 'Journals that quote no APC are in no group.';
const countedInEach = (names: string) =>
  `A journal with several ${names} is counted once in each, so groups do not add up to overall.`;

type Input = z.input<typeof summarizeJournalsTool.input>;
type Output = z.infer<typeof summarizeJournalsTool.output>;
type Page = Output & {
  apc_currency: string;
  counting_rule: string;
  filters_applied: Record<string, unknown>;
  notice?: string;
  order_applied: string;
  snapshot_date: string;
  total: number;
};

let upstream: Upstream;

beforeEach(() => {
  upstream = fakeUpstream();
  initServices({ fetch: upstream.fetch, leastJournals: 1, now: clock.now });
});
afterEach(() => {
  disposeServices();
  expect(new Set(upstream.requested()).isSubsetOf(new Set(['csv-link', 'csv-file']))).toBe(true);
});

const call = (input: Input, context: { signal?: AbortSignal } = {}) =>
  clock.settle(runToolContract(summarizeJournalsTool, input, { context }));

const summarize = async (input: Input) => answerOf<Page>(await call(input));
const failure = async (input: Input) => failureOf(await call(input));

const serve = (rows: readonly JournalCells[]) => {
  upstream.answers['csv-file'] = csvFileAnswer(journalCsv(rows));
};

/** Each group as its values and its number of journals, in order. */
const sizes = ({ groups }: Output) =>
  groups.map(({ journals, values }) => [...Object.values(values), journals]);

/** Follows the cursors to the end, with the next of `limits` on each page. */
const walk = (input: Input, limits: readonly number[]) =>
  walkPages(
    (paging) => summarize({ ...input, ...paging }),
    ({ next_cursor }) => next_cursor,
    limits,
  );

const COUNTRY = 'Country of publisher';
const WEEKS = 'Average number of weeks between article submission and publication';
const WAIVER = 'Journal waiver policy (for developing country authors etc)';
const FREE = { APC: 'No', 'Has other fees': 'No' };

/** Two journals in USD, one of them in BRL too; one in BRL and EUR; one without a price; one free. */
const PRICED: readonly JournalCells[] = [
  { APC: 'Yes', 'APC amount': '100 USD; 500 BRL', [COUNTRY]: 'Brazil' },
  { APC: 'Yes', 'APC amount': '300 USD', [COUNTRY]: 'Brazil' },
  { APC: 'Yes', 'APC amount': '900 BRL; 700 BRL; 80 EUR', [COUNTRY]: 'Peru' },
  { APC: 'Yes', [COUNTRY]: 'Peru' },
  { ...FREE, [COUNTRY]: 'Peru' },
];

describe('each grouping of the sampled journals', () => {
  type Row = [
    value: string,
    journals: number,
    noFees: number,
    apc: number,
    otherFeesOnly: number,
    medianWeeks: number,
    medianApc: number | undefined,
    apcJournals: number,
  ];

  // Counted from the sample file by a script of its own.
  const GROUPS: Partial<Record<Dimension, Row[]>> = {
    country: [
      ['United States', 3, 2, 1, 0, 25, 2477, 1],
      ['Brazil', 2, 1, 1, 0, 10, undefined, 0],
      ['Iran, Islamic Republic of', 2, 2, 0, 0, 21, undefined, 0],
      ['Australia', 1, 1, 0, 0, 21, undefined, 0],
      ['Belgium', 1, 1, 0, 0, 11, undefined, 0],
      ['Egypt', 1, 1, 0, 0, 10, undefined, 0],
      ['Germany', 1, 1, 0, 0, 12, undefined, 0],
      ['Hong Kong', 1, 0, 0, 1, 10, undefined, 0],
      ['Malaysia', 1, 1, 0, 0, 18, undefined, 0],
      ['Mexico', 1, 1, 0, 0, 36, undefined, 0],
      ['South Africa', 1, 1, 0, 0, 52, undefined, 0],
      ['Sweden', 1, 0, 1, 0, 30, 65, 1],
      ['Switzerland', 1, 0, 1, 0, 14, 1300, 1],
      ['Ukraine', 1, 1, 0, 0, 10, undefined, 0],
    ],
    subject: [
      ['Science', 7, 6, 1, 0, 25, 2477, 1],
      ['Medicine', 6, 2, 3, 1, 14, 1271, 2],
      ['Social Sciences', 6, 5, 1, 0, 16, 1300, 1],
      ['Bibliography. Library science. Information resources', 2, 2, 0, 0, 22, undefined, 0],
      ['Fine Arts', 1, 1, 0, 0, 25, undefined, 0],
      ['General Works', 1, 1, 0, 0, 12, undefined, 0],
      ['Technology', 1, 1, 0, 0, 10, undefined, 0],
    ],
    license: [
      ['CC BY', 13, 9, 4, 0, 14, 1300, 3],
      ['CC BY-NC-ND', 4, 3, 0, 1, 16.5, undefined, 0],
      ['CC BY-NC', 1, 1, 0, 0, 8, undefined, 0],
      ['CC BY-NC-SA', 1, 1, 0, 0, 25, undefined, 0],
    ],
    review_process: [
      ['Double anonymous peer review', 11, 8, 2, 1, 12, 1300, 1],
      ['Single anonymous peer review', 5, 2, 3, 0, 10, 1271, 2],
      ['Unspecified peer review', 3, 3, 0, 0, 21, undefined, 0],
      ['Open peer review', 1, 0, 1, 0, 4, undefined, 0],
    ],
    language: [
      ['English', 18, 13, 4, 1, 15, 1300, 3],
      ['Portuguese', 3, 2, 1, 0, 16, undefined, 0],
      ['Spanish', 3, 2, 1, 0, 16, undefined, 0],
      ['Russian', 1, 1, 0, 0, 10, undefined, 0],
      ['Ukrainian', 1, 1, 0, 0, 10, undefined, 0],
    ],
    fees: [
      ['none', 13, 13, 0, 0, 16, undefined, 0],
      ['apc', 4, 0, 4, 0, 21.5, 1300, 3],
      ['other_fees_only', 1, 0, 0, 1, 10, undefined, 0],
    ],
    currency: [
      ['USD', 3, 0, 3, 0, 29, 1300, 3],
      ['EUR', 2, 0, 2, 0, 22, 527.5, 2],
      ['BRL', 1, 0, 1, 0, 4, 1600, 1],
      ['GBP', 1, 0, 1, 0, 14, 800, 1],
      ['SEK', 1, 0, 1, 0, 30, 580, 1],
    ],
    year_added: [
      ['2010', 2, 2, 0, 0, 36.5, undefined, 0],
      ['2013', 2, 2, 0, 0, 10, undefined, 0],
      ['2017', 2, 1, 1, 0, 20, 65, 1],
      ['2020', 2, 2, 0, 0, 17, undefined, 0],
      ['2021', 2, 2, 0, 0, 18.5, undefined, 0],
      ['2003', 1, 0, 1, 0, 14, 1300, 1],
      ['2004', 1, 0, 0, 1, 10, undefined, 0],
      ['2007', 1, 0, 1, 0, 29, 2477, 1],
      ['2012', 1, 1, 0, 0, 30, undefined, 0],
      ['2019', 1, 1, 0, 0, 36, undefined, 0],
      ['2022', 1, 0, 1, 0, 4, undefined, 0],
      ['2024', 1, 1, 0, 0, 10, undefined, 0],
      ['2025', 1, 1, 0, 0, 11, undefined, 0],
    ],
  };

  it.each(Object.entries(GROUPS))('by %s gives these groups and figures', async (name, rows) => {
    const result = await call({ group_by: [name as Dimension] });
    const { groups, overall, total } = result.structuredContent as unknown as Page;
    const lines = textOf(result).split('\n');
    rows.forEach(([value, journals, noFees, apc, otherFees, weeks, median, priced], i) => {
      const [counts, medians] = (lines[i] ?? '').split(/; no-fee share [\d.]+; /);
      expect(counts).toBe(
        `- **${name} ${value}:** journals ${journals}; no fees ${noFees}; APC ${apc}; other fees only ${otherFees}`,
      );
      expect(medians).toBe(
        `median weeks ${weeks}; median APC ${median ?? 'not recorded'}, quoted by ${priced}`,
      );
    });
    expect(groups).toEqual(
      rows.map(([value, journals, no_fees, apc, other_fees_only, weeks, median, apc_journals]) => ({
        apc,
        apc_journals,
        journals,
        median_weeks: weeks,
        no_fee_share: expect.closeTo(no_fees / journals, 2),
        no_fees,
        other_fees_only,
        values: { [name]: value },
        ...(median !== undefined && { median_apc: median }),
      })),
    );
    expect(total).toBe(rows.length);
    expect(overall).toEqual({
      apc: 4,
      apc_journals: 3,
      journals: 18,
      median_apc: 1300,
      median_weeks: 15,
      no_fee_share: expect.closeTo(13 / 18, 2),
      no_fees: 13,
      other_fees_only: 1,
    });
  });

  it('by publisher gives every publisher a group of its own', async () => {
    const page = await summarize({ group_by: ['publisher'] });
    expect(page.total).toBe(18);
    expect(sizes(page).slice(0, 2)).toEqual([
      ['Academy of Science of South Africa', 1],
      ['Centro Universitário ICESP de Brasília', 1],
    ]);
    expect(sizes(page).at(-1)).toEqual(['Upsala Medical Society', 1]);
  });

  it.each<[name: Dimension, rule: string]>([
    ['country', COUNTED_ONCE],
    ['publisher', COUNTED_ONCE],
    ['fees', COUNTED_ONCE],
    ['year_added', COUNTED_ONCE],
    ['subject', countedInEach('subjects')],
    ['license', countedInEach('licenses')],
    ['review_process', countedInEach('peer-review types')],
    ['language', countedInEach('languages')],
    ['currency', `${countedInEach('currencies')} ${NO_PRICE_NO_GROUP}`],
  ])('by %s says how its groups add up, and they do', async (name, rule) => {
    const { counting_rule, groups, overall } = await summarize({ group_by: [name] });
    expect(counting_rule).toBe(rule);
    const sum = groups.reduce((journals, group) => journals + group.journals, 0);
    if (rule === COUNTED_ONCE) expect(sum).toBe(overall.journals);
    for (const { apc, fees_not_recorded = 0, journals, no_fees, other_fees_only } of [
      ...groups,
      overall,
    ]) {
      expect(no_fees + apc + other_fees_only + fees_not_recorded).toBe(journals);
    }
  });

  it('is there for every field', () => {
    expect([...Object.keys(GROUPS), 'publisher'].toSorted()).toEqual([...DIMENSIONS].toSorted());
  });
});

describe('two groupings at once', () => {
  it('give one group for each pair of values', async () => {
    const page = await summarize({ country: ['BR', 'US'], group_by: ['country', 'fees'] });
    expect(page.groups.map(({ journals, values }) => ({ ...values, journals }))).toEqual([
      { country: 'United States', fees: 'none', journals: 2 },
      { country: 'Brazil', fees: 'apc', journals: 1 },
      { country: 'Brazil', fees: 'none', journals: 1 },
      { country: 'United States', fees: 'apc', journals: 1 },
    ]);
    expect(page.counting_rule).toBe(COUNTED_ONCE);
    const [first] = textOf(
      await call({ country: ['BR', 'US'], group_by: ['country', 'fees'] }),
    ).split('\n');
    expect(first).toMatch(/^- \*\*country United States, fees none:\*\* journals 2; /);
  });

  it('count a journal once in each pair, and name both fields in the rule', async () => {
    serve([
      {
        'Journal license': 'CC BY, CC0',
        'Languages in which the journal accepts manuscripts': 'Spanish, English',
      },
      { 'Languages in which the journal accepts manuscripts': 'English' },
    ]);
    const page = await summarize({ group_by: ['language', 'license'] });
    expect(page.groups.map(({ journals, values }) => ({ ...values, journals }))).toEqual([
      { journals: 1, language: 'English', license: 'CC BY' },
      { journals: 1, language: 'English', license: 'CC0' },
      { journals: 1, language: 'English', license: 'not recorded' },
      { journals: 1, language: 'Spanish', license: 'CC BY' },
      { journals: 1, language: 'Spanish', license: 'CC0' },
    ]);
    expect(page.overall.journals).toBe(2);
    expect(page.counting_rule).toBe(countedInEach('languages or licenses'));
  });

  it('put a median in the currency of its group', async () => {
    serve(PRICED);
    const page = await summarize({ group_by: ['country', 'currency'] });
    expect(page.groups.map(({ median_apc, values }) => ({ ...values, median_apc }))).toEqual([
      { country: 'Brazil', currency: 'USD', median_apc: 200 },
      { country: 'Brazil', currency: 'BRL', median_apc: 500 },
      { country: 'Peru', currency: 'BRL', median_apc: 900 },
      { country: 'Peru', currency: 'EUR', median_apc: 80 },
    ]);
    expect(page.counting_rule).toBe(`${countedInEach('currencies')} ${NO_PRICE_NO_GROUP}`);
  });
});

describe('grouping by currency', () => {
  it('leaves apc_currency to the overall median, and has no notice on other currencies', async () => {
    serve(PRICED);
    const page = await summarize({ apc_currency: 'eur', group_by: ['currency'] });
    expect(
      page.groups.map(({ apc_journals, median_apc, values }) => [
        values.currency,
        median_apc,
        apc_journals,
      ]),
    ).toEqual([
      ['BRL', 700, 2],
      ['USD', 200, 2],
      ['EUR', 80, 1],
    ]);
    expect(page.apc_currency).toBe('EUR');
    expect(page.overall).toMatchObject({ apc: 4, apc_journals: 1, journals: 5, median_apc: 80 });
    expect(page).not.toHaveProperty('notice');
  });

  it('has no groups when no journal quotes a price', async () => {
    const page = await summarize({ fees: 'none', group_by: ['currency'] });
    expect(page).toMatchObject({ groups: [], overall: { journals: 13 }, total: 0 });
    expect(page).not.toHaveProperty('notice');
  });
});

describe('journals that name no price in apc_currency', () => {
  const left = (count: number, apc: number, currency: string) =>
    `Journals that charge an APC but quote no price in ${currency}: ${count} of ${apc}. The median leaves them out. Group by currency to see the others.`;

  it.each([
    ['USD', 2, 200],
    ['BRL', 2, 700],
    ['EUR', 3, 80],
    ['GBP', 4, undefined],
  ])('are counted in a notice for %s', async (currency, count, median) => {
    serve(PRICED);
    const { notice, overall } = await summarize({ apc_currency: currency, group_by: ['country'] });
    expect(notice).toBe(left(count, 4, currency));
    expect(overall.median_apc).toBe(median);
    expect(overall.apc_journals).toBe(4 - count);
  });

  it('need no notice when there are none', async () => {
    serve(PRICED.slice(0, 2));
    expect(await summarize({ group_by: ['country'] })).not.toHaveProperty('notice');
  });
});

describe('grouping by subject', () => {
  const holdsDirect = (names: string) =>
    `The group named ${names} holds only journals filed on that subject itself.`;

  it('goes one level below a subject given as a filter', async () => {
    const page = await summarize({ group_by: ['subject'], subject: ['Medicine'] });
    expect(sizes(page)).toEqual([
      ['Medicine', 3],
      ['Medicine: Medicine (General)', 2],
      ['Medicine: Nursing', 1],
    ]);
    expect(page.overall.journals).toBe(6);
    expect(page.counting_rule).toBe(`${countedInEach('subjects')} ${holdsDirect('Medicine')}`);
    expect(page.filters_applied).toEqual({ subject: ['Medicine'] });
  });

  it('names only the group that holds direct filings, given a subject and its parent', async () => {
    const page = await summarize({
      group_by: ['subject'],
      subject: ['Medicine (General)', 'R'],
    });
    expect(sizes(page)).toEqual([
      ['Medicine', 3],
      // Everything filed there or below, as a child of Medicine.
      ['Medicine: Medicine (General)', 2],
      ['Medicine: Medicine (General): General works', 2],
      ['Medicine: Nursing', 1],
    ]);
    expect(page.counting_rule).toBe(`${countedInEach('subjects')} ${holdsDirect('Medicine')}`);
  });

  it('names each of two subjects that lie apart', async () => {
    const page = await summarize({ group_by: ['subject'], subject: ['Medicine', 'Mathematics'] });
    expect(sizes(page)).toEqual([
      ['Medicine', 3],
      ['Medicine: Medicine (General)', 2],
      ['Medicine: Nursing', 1],
      ['Science: Mathematics', 1],
      ['Science: Mathematics: Instruments and machines', 1],
    ]);
    expect(page.counting_rule).toContain(holdsDirect('Medicine or Science: Mathematics'));
  });

  it('is not mentioned when a subject only filters', async () => {
    const page = await summarize({ group_by: ['fees'], subject: ['Medicine'] });
    expect(sizes(page)).toEqual([
      ['apc', 3],
      ['none', 2],
      ['other_fees_only', 1],
    ]);
    expect(page.counting_rule).toBe(COUNTED_ONCE);
  });
});

describe('the order', () => {
  it('is by share without fees when asked for, then by journals, then by value', async () => {
    const page = await summarize({ group_by: ['country'], sort: 'no_fee_share' });
    expect(sizes(page)).toEqual([
      ['Iran, Islamic Republic of', 2],
      ['Australia', 1],
      ['Belgium', 1],
      ['Egypt', 1],
      ['Germany', 1],
      ['Malaysia', 1],
      ['Mexico', 1],
      ['South Africa', 1],
      ['Ukraine', 1],
      ['United States', 3],
      ['Brazil', 2],
      ['Hong Kong', 1],
      ['Sweden', 1],
      ['Switzerland', 1],
    ]);
    expect(page.order_applied).toMatch(/^Highest share .* nothing first; /);
  });

  it('is by journals unless asked otherwise, and says so', async () => {
    const { order_applied } = await summarize({ group_by: ['country'] });
    expect(order_applied).toBe('Most journals first; equal groups by value.');
    const { order_applied: blank } = await summarize({
      group_by: ['country'],
      sort: '' as 'journals',
    });
    expect(blank).toBe(order_applied);
  });
});

describe('filters', () => {
  it.each<[filters: Omit<Input, 'group_by'>, journals: number, applied: object]>([
    [
      { fees: 'none', license: ['cc-by'], max_weeks: 12 },
      5,
      { fees: 'none', license: ['CC BY'], max_weeks: 12 },
    ],
    [
      { country: ['IR', 'Belgium'], fees: 'none', license: ['CC BY'], max_weeks: 12 },
      2,
      {
        country: ['Iran, Islamic Republic of', 'Belgium'],
        fees: 'none',
        license: ['CC BY'],
        max_weeks: 12,
      },
    ],
    [
      { added_since: '2020-01-01', country: ['IR', 'BE'], max_weeks: 12 },
      1,
      {
        added_since: '2020-01-01',
        country: ['Iran, Islamic Republic of', 'Belgium'],
        max_weeks: 12,
      },
    ],
    [
      { language: ['es'], publisher: ['universidad'], review_process: ['double-blind'] },
      1,
      {
        language: ['Spanish'],
        publisher: ['universidad'],
        review_process: ['Double anonymous peer review'],
      },
    ],
    [
      { apc_currency: 'BRL', fees: 'apc', max_apc: 1600 },
      1,
      { apc_currency: 'BRL', fees: 'apc', max_apc: 1600 },
    ],
    [{ fees: 'apc', max_apc: 1300 }, 2, { apc_currency: 'USD', fees: 'apc', max_apc: 1300 }],
  ])('%j leave %d journals', async (filters, journals, applied) => {
    const {
      filters_applied,
      notice = '',
      overall,
    } = await summarize({
      group_by: ['country'],
      ...filters,
    });
    expect(overall.journals).toBe(journals);
    expect(filters_applied).toEqual(applied);
    expect(notice).not.toContain('No listed journal');
  });

  it('say that max_apc alone keeps journals without an APC', async () => {
    const page = await summarize({ group_by: ['fees'], max_apc: 1300 });
    expect(sizes(page)).toEqual([
      ['none', 13],
      ['apc', 2],
      ['other_fees_only', 1],
    ]);
    expect(page.notice).toBe(NO_APC_KEPT);
  });

  it('choose journals, not groups', async () => {
    const page = await summarize({ group_by: ['language'], language: ['pt'] });
    expect(sizes(page)).toEqual([
      ['English', 3],
      ['Portuguese', 3],
      ['Spanish', 3],
    ]);
  });

  it('that no journal meets give zero counts and name what to drop', async () => {
    const result = await call({
      country: ['FR'],
      fees: 'apc',
      group_by: ['country'],
      max_weeks: 3,
    });
    expect(result.structuredContent).toEqual({
      apc_currency: 'USD',
      counting_rule: COUNTED_ONCE,
      filters_applied: { country: ['France'], fees: 'apc', max_weeks: 3 },
      groups: [],
      notice: 'No listed journal meets every filter. Drop one of: fees, country, max_weeks.',
      order_applied: 'Most journals first; equal groups by value.',
      overall: { apc: 0, apc_journals: 0, journals: 0, no_fees: 0, other_fees_only: 0 },
      snapshot_date: '2026-11-21',
      total: 0,
    });
    const text = textOf(result);
    expect(text).toContain('No groups.');
    expect(text).toContain('Drop one of: fees, country, max_weeks.');
    expect(text).toContain(
      '**Overall:** journals 0; no fees 0; APC 0; other fees only 0; no-fee share not recorded; median weeks not recorded; median APC not recorded, quoted by 0',
    );
  });

  it('count what list_reference counts for the same value', async () => {
    const entries = async (topic: 'countries' | 'languages' | 'licenses' | 'subjects') => {
      const listed = await clock.settle(
        runToolContract(listReferenceTool, { limit: 1_000, topic }),
      );
      return (listed.structuredContent as unknown as { entries: ReferenceEntry[] }).entries.filter(
        ({ journals }) => journals !== 0,
      );
    };
    const total = async (filters: Omit<Input, 'group_by'>) =>
      (await summarize({ ...filters, group_by: ['fees'] })).overall.journals;

    const subjects = await entries('subjects');
    expect(subjects).toHaveLength(20);
    for (const { code, journals, parent, value } of subjects) {
      expect([value, await total({ subject: [parent ? `${parent}: ${value}` : value] })]).toEqual([
        value,
        journals,
      ]);
      if (code) expect([code, await total({ subject: [code] })]).toEqual([code, journals]);
    }
    for (const { code, journals, value } of await entries('countries')) {
      expect([value, await total({ country: [value] })]).toEqual([value, journals]);
      expect([code, await total({ country: [code as string] })]).toEqual([code, journals]);
    }
    for (const { journals, value } of await entries('languages')) {
      expect([value, await total({ language: [value] })]).toEqual([value, journals]);
    }
    for (const { journals, value } of await entries('licenses')) {
      expect([value, await total({ license: [value as 'CC BY'] })]).toEqual([value, journals]);
    }
  });
});

describe('both surfaces', () => {
  it('carry every field, set or missing', async () => {
    const waived = { [WAIVER]: 'Yes' };
    serve([
      { ...waived, APC: 'Yes', 'APC amount': '100 USD', [COUNTRY]: 'Brazil', [WEEKS]: '4' },
      { ...waived, ...FREE, [COUNTRY]: 'Brazil', [WEEKS]: '7' },
      { ...waived, APC: 'No', [COUNTRY]: 'Peru', 'Has other fees': 'Yes' },
      { ...waived, APC: 'Yes', [COUNTRY]: 'Peru' },
      waived,
      { ...FREE, [COUNTRY]: 'Chile' },
    ]);
    const input = { group_by: ['country'], waiver: true } satisfies Input;
    const first = await call({ ...input, limit: 2 });
    const { next_cursor } = first.structuredContent as unknown as Page;
    const last = await call({ ...input, cursor: next_cursor });
    const overall = {
      apc: 2,
      apc_journals: 1,
      fees_not_recorded: 1,
      journals: 5,
      median_apc: 100,
      median_weeks: 5.5,
      no_fee_share: 0.25,
      no_fees: 1,
      other_fees_only: 1,
    };
    const enrichment = {
      apc_currency: 'USD',
      counting_rule: COUNTED_ONCE,
      filters_applied: { waiver: true },
      notice:
        'Journals that charge an APC but quote no price in USD: 1 of 2. The median leaves them out. Group by currency to see the others.',
      order_applied: 'Most journals first; equal groups by value.',
      snapshot_date: '2026-11-21',
      total: 3,
    };
    expect(first.structuredContent).toEqual({
      ...enrichment,
      groups: [
        {
          apc: 1,
          apc_journals: 1,
          journals: 2,
          median_apc: 100,
          median_weeks: 5.5,
          no_fee_share: 0.5,
          no_fees: 1,
          other_fees_only: 0,
          values: { country: 'Brazil' },
        },
        {
          apc: 1,
          apc_journals: 0,
          journals: 2,
          no_fee_share: 0,
          no_fees: 0,
          other_fees_only: 1,
          values: { country: 'Peru' },
        },
      ],
      next_cursor: expect.any(String),
      overall,
    });
    expect(last.structuredContent).toEqual({
      ...enrichment,
      groups: [
        {
          apc: 0,
          apc_journals: 0,
          fees_not_recorded: 1,
          journals: 1,
          no_fees: 0,
          other_fees_only: 0,
          values: { country: 'not recorded' },
        },
      ],
      overall,
    });

    const overallLine =
      '**Overall:** journals 5; no fees 1; APC 2; other fees only 1; fees not recorded 1; no-fee share 0.25; median weeks 5.5; median APC 100, quoted by 1';
    const firstText = textOf(first);
    expect(firstText.split('\n').slice(0, 6)).toEqual([
      '- **country Brazil:** journals 2; no fees 1; APC 1; other fees only 0; no-fee share 0.5; median weeks 5.5; median APC 100, quoted by 1',
      '- **country Peru:** journals 2; no fees 0; APC 1; other fees only 1; no-fee share 0; median weeks not recorded; median APC not recorded, quoted by 0',
      '',
      overallLine,
      '',
      `**Next page:** cursor \`${next_cursor}\``,
    ]);
    const lastText = textOf(last);
    expect(lastText.split('\n').slice(0, 3)).toEqual([
      '- **country not recorded:** journals 1; no fees 0; APC 0; other fees only 0; fees not recorded 1; no-fee share not recorded; median weeks not recorded; median APC not recorded, quoted by 0',
      '',
      overallLine,
    ]);
    expect(lastText).not.toContain('Next page');
    for (const text of [firstText, lastText]) {
      expect(text).toContain('**Groups in total:** 3');
      expect(text).toMatch(/\*\*Journal file dated:\*\* `?2026-11-21/);
      expect(text).toMatch(/\*\*APC currency:\*\* `?USD/);
      expect(text).toContain('**Filters:** waiver = yes');
      expect(text).toContain(`**Order:** ${enrichment.order_applied}`);
      expect(text).toContain(`**Counting:** ${COUNTED_ONCE}`);
      expect(text).toContain(enrichment.notice);
    }
  });

  it('keep Markdown in a name as text', async () => {
    const name = '*Star* | [Press](https://example.org) <i>Ltd</i>';
    serve([{ Publisher: name }]);
    const result = await call({ group_by: ['publisher'], publisher: ['star | [press]'] });
    expect(result.structuredContent).toMatchObject({
      filters_applied: { publisher: ['star | [press]'] },
      groups: [{ values: { publisher: name } }],
    });
    const text = textOf(result);
    expect(text).toContain(
      String.raw`- **publisher \*Star\* \| \[Press\](https://example.org) \<i>Ltd\</i>:** journals 1`,
    );
    expect(text).toContain(String.raw`publisher = star \| \[press\]`);
  });

  it('count a publisher under each spelling, and say that a wildcard was ignored', async () => {
    serve(
      ['Taylor & Francis', 'Taylor &amp; Francis Group', 'Taylor and Francis', 'Taylor'].map(
        (Publisher) => ({ Publisher }),
      ),
    );
    for (const publisher of ['taylor and francis', 'Taylor & Francis']) {
      const { filters_applied, overall } = await summarize({ group_by: ['fees'], publisher });
      expect(overall.journals).toBe(3);
      expect(filters_applied).toEqual({ publisher: [publisher] });
    }
    const { notice, overall } = await summarize({ group_by: ['fees'], publisher: 'Tayl* ' });
    expect(overall.journals).toBe(0);
    expect(notice).toContain(
      'Wildcards (* and ?) in publisher were ignored. Only whole words match there.',
    );
    expect(notice).toContain('institution');
  });

  it('filter by institution with accent folding, non-NFD Latin, interior apostrophes, conjunctions, and combined wildcards', async () => {
    serve([
      { ...FREE, 'Other organisation': 'Universidade de São Paulo', Publisher: 'Commercial A' },
      { ...FREE, 'Other organisation': 'Universidade de Sao Paulo', Publisher: 'Commercial B' },
      { ...FREE, 'Other organisation': "Allameh Tabataba'i University", Publisher: 'Commercial C' },
      { ...FREE, 'Other organisation': 'Allameh Tabataba’i University', Publisher: 'Commercial D' },
      { ...FREE, 'Other organisation': 'Science & Technology Society', Publisher: 'Commercial E' },
      {
        ...FREE,
        'Other organisation': 'Science and Technology Society',
        Publisher: 'Commercial F',
      },
      { ...FREE, 'Other organisation': 'Borsa İstanbul Anonim Sirketi', Publisher: 'Commercial G' },
      { ...FREE, 'Other organisation': 'TÜBİTAK ULAKBİM', Publisher: 'Commercial H' },
      {
        ...FREE,
        'Other organisation': 'Uniwersytet Mikołaja Kopernika w Toruniu',
        Publisher: 'Commercial I',
      },
      { ...FREE, 'Other organisation': 'Høgskolen i Innlandet', Publisher: 'Commercial J' },
      {
        ...FREE,
        'Other organisation': 'Stiftung Preußischer Kulturbesitz',
        Publisher: 'Commercial K',
      },
      { ...FREE, 'Other organisation': 'Trường Đại học Vinh', Publisher: 'Commercial L' },
      {
        ...FREE,
        'Other organisation': "Faculté de Droit de l'Université Laval",
        Publisher: 'Commercial M',
      },
      {
        ...FREE,
        'Other organisation': 'Presses de l’Université de Kinshasa',
        Publisher: 'Commercial N',
      },
      { ...FREE, 'Other organisation': 'Université Paris Cité', Publisher: 'Commercial O' },
      { ...FREE, Publisher: 'No Institution Press' },
    ]);
    const accented = await summarize({
      group_by: ['fees'],
      institution: 'Universidade de São Paulo',
    });
    expect(accented.overall.journals).toBe(2);
    expect(accented.filters_applied).toEqual({ institution: ['Universidade de São Paulo'] });

    const unaccented = await summarize({
      group_by: ['fees'],
      institution: 'Universidade de Sao Paulo',
    });
    expect(unaccented.overall.journals).toBe(2);
    expect(unaccented.filters_applied).toEqual({ institution: ['Universidade de Sao Paulo'] });
    expect(unaccented).not.toHaveProperty('notice');

    for (const name of [
      'Borsa Istanbul',
      'TUBITAK',
      'Mikolaja Kopernika',
      'Hogskolen i Innlandet',
      'Preussischer Kulturbesitz',
      'Dai hoc Vinh',
    ]) {
      expect((await summarize({ group_by: ['fees'], institution: name })).overall.journals).toBe(1);
    }

    // Interior apostrophes stay intact: Universite matches Université, not l'Université; Tabataba does not match Tabataba'i.
    expect(
      (await summarize({ group_by: ['fees'], institution: 'Universite' })).overall.journals,
    ).toBe(1);
    expect(
      (await summarize({ group_by: ['fees'], institution: "l'Universite" })).overall.journals,
    ).toBe(2);
    expect(
      (await summarize({ group_by: ['fees'], institution: 'Tabataba' })).overall.journals,
    ).toBe(0);

    for (const name of ["Allameh Tabataba'i University", 'Allameh Tabataba’i University']) {
      expect((await summarize({ group_by: ['fees'], institution: name })).overall.journals).toBe(2);
    }
    for (const name of ['Science & Technology', 'Science and Technology']) {
      expect((await summarize({ group_by: ['fees'], institution: name })).overall.journals).toBe(2);
    }

    const wildcards = await summarize({
      group_by: ['fees'],
      institution: 'Science*',
      publisher: 'Commercial*',
    });
    expect(wildcards.notice).toContain(
      'Wildcards (* and ?) in publisher and institution were ignored. Only whole words match there.',
    );
  });

  it('suggest institution on zero hits when publisher is set and institution is unset', async () => {
    serve([
      { ...FREE, 'Other organisation': 'Chinese Academy of Sciences', Publisher: 'Elsevier' },
    ]);
    const zeroPub = await call({ group_by: ['fees'], publisher: 'Chinese Academy of Sciences' });
    const zeroPubData = answerOf<Page>(zeroPub);
    expect(zeroPubData.overall.journals).toBe(0);
    expect(zeroPubData.notice).toContain('institution');
    expect(textOf(zeroPub)).toContain('institution');

    const zeroBoth = await summarize({
      group_by: ['fees'],
      institution: 'Other Society',
      publisher: 'Chinese Academy of Sciences',
    });
    expect(zeroBoth.overall.journals).toBe(0);
    expect(zeroBoth.notice).not.toMatch(/try institution/i);

    const found = await summarize({ group_by: ['fees'], publisher: 'Elsevier' });
    expect(found.overall.journals).toBe(1);
    expect(found).not.toHaveProperty('notice');
  });
});

describe('paging', () => {
  it('goes through all groups once, whatever the limits', async () => {
    const input = { group_by: ['publisher'] } satisfies Input;
    const whole = await summarize({ ...input, limit: 100 });
    const pages = await walk(input, [5, 1, 7]);
    expect(pages.map(({ groups }) => groups.length)).toEqual([5, 1, 7, 5]);
    expect(pages.flatMap(({ groups }) => groups)).toEqual(whole.groups);
    for (const { overall, total } of pages) {
      expect(total).toBe(18);
      expect(overall).toEqual(whole.overall);
    }
  });

  it('ends without a cursor when the last page is full', async () => {
    const pages = await walk({ group_by: ['publisher'] }, [9]);
    expect(pages.map(({ groups }) => groups.length)).toEqual([9, 9]);
  });

  it('gives 25 groups when no limit is set', async () => {
    const pages = await summarize({ group_by: ['publisher', 'language'] });
    expect(pages.total).toBe(26);
    expect(pages.groups).toHaveLength(25);
    expect(pages.next_cursor).toBeDefined();
  });

  it('is empty past the end', async () => {
    const { next_cursor = '' } = await summarize({ group_by: ['fees'], limit: 1 });
    const past = movedTo(next_cursor, { ...readCursor(next_cursor).p, k: 3 });
    const page = await summarize({ cursor: past, group_by: ['fees'] });
    expect(page).toMatchObject({ groups: [], overall: { journals: 18 }, total: 3 });
    expect(page).not.toHaveProperty('next_cursor');
  });

  it('stops at 5,000 groups, says so, and leaves the rest to the next page', async () => {
    const names = (kind: string) => Array.from({ length: 71 }, (_, i) => `${kind} ${100 + i}`);
    serve([
      {
        ...FREE,
        'Journal license': names('License').join(', '),
        'Languages in which the journal accepts manuscripts': names('Language').join(', '),
      },
    ]);
    const input = { group_by: ['language', 'license'], limit: 6_000 } satisfies Input;
    const page = await summarize(input);
    expect(page.notice).toBe('Requested limit 6000; applied 5000, the most one call takes.');
    expect(page.total).toBe(71 * 71);
    expect(page.groups).toHaveLength(5_000);
    const rest = await summarize({ ...input, cursor: page.next_cursor });
    expect(rest.groups).toHaveLength(41);
    expect(rest.groups.at(-1)?.values).toEqual({
      language: 'Language 170',
      license: 'License 170',
    });
    expect(rest).not.toHaveProperty('next_cursor');
  });
});

describe('a cursor', () => {
  it('ends when the journal file is replaced', async () => {
    const { next_cursor: cursor } = await summarize({ group_by: ['country'], limit: 5 });
    upstream.answers['csv-link'] = redirectAnswer(
      storageUrl('doaj_journalcsv_20261221_2320_utf8.csv'),
    );
    await clock.advance(24 * HOUR_MS);
    const message = 'The journal file has been replaced since this cursor was returned.';
    const error = await failure({ cursor, group_by: ['country'] });
    expect(error).toMatchObject(invalidCursor(message));
    expect(error.text).toContain(message);
    expect(error.text).toContain('drop cursor to start from the first page');
  });

  it('lasts while the file stays the same', async () => {
    const { next_cursor: cursor } = await summarize({ group_by: ['country'], limit: 5 });
    await clock.advance(72 * HOUR_MS);
    expect((await summarize({ cursor, group_by: ['country'] })).groups).toHaveLength(9);
  });

  it.each<[what: string, change: Partial<Input>]>([
    ['another grouping', { group_by: ['publisher'] }],
    ['another sort', { sort: 'no_fee_share' }],
    ['one more filter', { fees: 'none' }],
    ['another currency', { apc_currency: 'EUR' }],
  ])('is turned down with %s', async (_, change) => {
    const { next_cursor: cursor } = await summarize({ group_by: ['country'], limit: 5 });
    expect(await failure({ cursor, group_by: ['country'], ...change })).toMatchObject(
      invalidCursor('This cursor belongs to another tool or to different inputs.'),
    );
  });

  it('is turned down when it is not one, before the file is asked for', async () => {
    expect(await failure({ cursor: 'page-2', group_by: ['country'] })).toMatchObject(
      invalidCursor('This is not a cursor this server returned.'),
    );
    expect(upstream.requested()).toEqual([]);
  });
});

describe('failures', () => {
  it('say when the journal file is still loading, and the next call has it', async () => {
    const held = heldAnswer(upstream.answers['csv-file']);
    upstream.answers['csv-file'] = held.respond;
    const error = await failure({ group_by: ['country'] });
    expect(error).toMatchObject({
      ...FILES_UNAVAILABLE,
      message: 'The journal file is still loading.',
    });
    expect(error.text).toContain('The journal file is still loading.');
    expect(error.text).toContain(FILES_RECOVERY);
    held.release();
    expect((await summarize({ group_by: ['country'] })).overall.journals).toBe(18);
  });

  it('say why the journal file could not be loaded', async () => {
    upstream.answers['csv-file'] = htmlAnswer;
    expect(await failure({ group_by: ['country'] })).toMatchObject({
      ...FILES_UNAVAILABLE,
      message:
        'The journal file has not loaded. The answer is not the journal CSV: none of its columns are there.',
    });
  });

  it('name every filter value that is not recognized', async () => {
    const error = await failure({
      country: ['BR', 'Atlantis'],
      group_by: ['country'],
      language: ['Klingonese'],
      subject: ['Mathematic', 'Medicine'],
    });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'unknown_filter_value',
        recovery: { hint: UNKNOWN_VALUE_RECOVERY },
      },
    });
    for (const text of [error.message, error.text]) {
      expect(text).toContain('"Atlantis"');
      expect(text).toContain('"Klingonese"');
      expect(text).toContain('"Mathematic"');
      expect(text).toContain('Mathematics');
      expect(text).not.toContain('"BR"');
    }
  });

  it('turn down a publisher or institution with nothing to search for', async () => {
    const hint = 'Give each publisher or institution as at least one word of its name.';
    for (const input of [
      { group_by: ['country'], publisher: ['***'] },
      { group_by: ['country'], institution: ['---'] },
    ] satisfies Input[]) {
      expect(await failure(input)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_query', recovery: { hint } },
      });
    }
  });

  it.each<[what: string, input: Record<string, unknown>]>([
    ['no group_by', {}],
    ['an empty group_by', { group_by: ['', ' '] }],
    ['the same field twice', { group_by: ['country', 'country'] }],
    ['three fields', { group_by: ['country', 'fees', 'license'] }],
    ['a field there is none of', { group_by: ['title'] }],
    ['institution as a group_by dimension', { group_by: ['institution'] }],
    ['a sort there is none of', { group_by: ['country'], sort: 'apc' }],
    ['a limit of 0', { group_by: ['country'], limit: 0 }],
    ['a currency of four letters', { apc_currency: 'EURO', group_by: ['country'] }],
  ])('turn down %s before any request', async (_, input) => {
    expect((await failure(input as Input)).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream.requested()).toEqual([]);
  });

  it('take a lone field and numbers as text', async () => {
    const input = { group_by: 'country', limit: '3', max_weeks: '10' };
    const page = await summarize(input as unknown as Input);
    expect(sizes(page)).toEqual([
      ['Brazil', 1],
      ['Egypt', 1],
      ['Hong Kong', 1],
    ]);
  });

  it('end with the call when the caller cancels', async () => {
    upstream.answers['csv-link'] = heldAnswer(upstream.answers['csv-link']).respond;
    const caller = new AbortController();
    const running = call({ group_by: ['country'] }, { signal: caller.signal });
    caller.abort(new Error('stopped by the user'));
    expect((await running).structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});
