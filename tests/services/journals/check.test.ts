/**
 * @fileoverview Gathering the evidence for a batch: which rows and records count
 * for an entry, what the live index is asked, and what becomes of an entry when
 * a source it needs can't be read.
 * @module tests/services/journals/check.test
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileStore, type FileStore } from '@/services/files/file-store.js';
import { createIndexService, type IndexService } from '@/services/index-api/index-service.js';
import {
  type CheckEntry,
  type CheckReport,
  type CheckResult,
  checkJournals,
} from '@/services/journals/check.js';
import { HISTORY_SOURCES, type HistorySource } from '@/services/journals/check-decision.js';
import type { JournalDetail } from '@/services/journals/describe-journal.js';
import {
  FIRST,
  FOURTH,
  issnOf,
  listedJournal,
  type OwnRows,
  readLookup,
  refused,
  SECOND,
  type ServedSources,
  serveSources,
  THIRD,
  UNKNOWN,
} from '../../fixtures/check/sources.js';
import { CALL_BUDGET_MS, startCall } from '../../helpers/call-context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { recordId } from '../../helpers/simulated-index.js';
import { hang, useUpstream } from '../../helpers/upstream.js';
import { htmlAnswer } from '../files/support.js';

const clock = useFakeClock();
const upstream = useUpstream();

let files: FileStore;
let index: IndexService;
beforeEach(() => {
  files = createFileStore({ fetch: globalThis.fetch, leastJournals: 1, now: clock.now });
  index = createIndexService({ fetch: globalThis.fetch, now: clock.now });
});
afterEach(() => {
  files.dispose();
  index.dispose();
});

const serve = (rows?: OwnRows): ServedSources => serveSources(upstream, rows);

const check = (
  entries: readonly CheckEntry[],
  detail: JournalDetail = 'summary',
): Promise<CheckReport> =>
  clock.settle(checkJournals(entries, detail, { files, index }, startCall()));

async function checkOne(entry: CheckEntry, detail?: JournalDetail): Promise<CheckResult> {
  const { results } = await check([entry], detail);
  const [result] = results;
  if (!result) throw new Error('The entry was deferred.');
  return result;
}

describe('the titles an entry goes by', () => {
  it.each<readonly [string, OwnRows]>([
    [
      'the journal file',
      {
        journalFile: [
          { 'Journal ISSN (print version)': FIRST, 'Journal title': 'Placeholder Annals' },
        ],
      },
    ],
    [
      'the journal file, as an alternative title',
      {
        journalFile: [
          {
            'Alternative title': 'Placeholder Annals',
            'Journal EISSN (online version)': FIRST,
            'Journal title': 'Annali di Prova',
          },
        ],
      },
    ],
    ['the added log', { added: [['Placeholder Annals', FIRST, '3-May-2025']] }],
    [
      'the withdrawal log',
      { withdrawn: [['Placeholder Annals', FIRST, '3-May-2025', 'Ceased publishing']] },
    ],
  ])('lead to a listed journal through %s', async (_source, rows) => {
    serve({ ...rows, listed: [listedJournal('Placeholder Annals', { pissn: FIRST })] });
    expect(await checkOne({ title: 'The PLACEHOLDER: Ánnals' })).toMatchObject({
      journal: { title: 'Placeholder Annals' },
      matched_by: 'title',
      status: 'listed',
      title_matches: true,
    });
  });

  it.each<readonly [string, OwnRows]>([
    ['the added log', { added: [['Placeholder Annals', SECOND, '3-May-2015']] }],
    [
      'the journal file, as an alternative title',
      {
        journalFile: [
          {
            'Added on Date': '2015-05-03T00:00:00Z',
            'Alternative title': 'Placeholder Annals',
            'Journal ISSN (print version)': SECOND,
          },
        ],
      },
    ],
  ])('include one recorded for its ISSN in %s', async (_source, rows) => {
    serve({
      ...rows,
      listed: [listedJournal('Placeholder Annals', { eissn: FIRST })],
      withdrawn: [['Placeholder Annals', FIRST, '3-May-2024', 'Ceased publishing']],
    });
    expect(await checkOne({ issns: [SECOND] })).toMatchObject({
      added_on: '2015-05-03',
      candidates: [{ issns: [FIRST], listed_now: true, title: 'Placeholder Annals' }],
      status: 'ambiguous',
    });
  });

  it('match the titles in a record that another entry led to', async () => {
    serve({ listed: [listedJournal('Placeholder Annals', { pissn: FIRST })] });
    const { results } = await check([{ title: 'Placeholder Annals' }, { issns: [FIRST] }]);
    expect(results).toMatchObject([
      { matched_by: 'title', status: 'listed' },
      { matched_by: 'issn', status: 'listed' },
    ]);
  });

  it('show a listed journal beside the withdrawal of another ISSN', async () => {
    serve({
      journalFile: [
        { 'Journal ISSN (print version)': FIRST, 'Journal title': 'Placeholder Annals' },
      ],
      listed: [
        listedJournal(
          'Placeholder Annals',
          { eissn: SECOND, pissn: FIRST, publisher: { name: 'Placeholder Press' } },
          '2019-02-03T04:05:06Z',
        ),
      ],
      withdrawn: [['Placeholder annals', THIRD, '3-May-2025', 'Ceased publishing']],
    });
    expect(await checkOne({ issns: [THIRD] })).toMatchObject({
      candidates: [
        {
          added_on: '2019-02-03',
          issns: [FIRST, SECOND],
          listed_now: true,
          publisher: 'Placeholder Press',
          title: 'Placeholder Annals',
        },
      ],
      matched_by: 'issn',
      status: 'withdrawn',
    });
  });

  it('connect an addition under one ISSN with the withdrawal under the other', async () => {
    serve({
      added: [['Placeholder & Annals', FIRST, '3-May-2015']],
      withdrawn: [['Placeholder and Annals', SECOND, '4-May-2025', 'Ceased publishing']],
    });
    expect(await checkOne({ issns: [FIRST] })).toMatchObject({
      added_on: '2015-05-03',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2025-05-04', issns: [SECOND], reason: 'Ceased publishing' }],
    });
  });

  it('connect a withdrawal under one ISSN with the addition under the other', async () => {
    serve({
      added: [['Placeholder & Annals', FIRST, '3-May-2015']],
      withdrawn: [['Placeholder and Annals', SECOND, '4-May-2025', 'Ceased publishing']],
    });
    const title = 'Placeholder and Annals';
    const expected = { added_on: '2015-05-03', status: 'withdrawn' };
    expect(await checkOne({ issns: [SECOND] })).toMatchObject(expected);
    expect(await checkOne({ issns: [SECOND], title })).toMatchObject(expected);
    expect(await checkOne({ title })).toMatchObject(expected);
  });

  it('never date a withdrawn journal by the addition of a listed one', async () => {
    serve({
      added: [['Placeholder Annals', FIRST, '3-May-2015']],
      listed: [listedJournal('Placeholder Annals', { eissn: FIRST })],
      withdrawn: [['Placeholder Annals', SECOND, '4-May-2025', 'Ceased publishing']],
    });
    const result = await checkOne({ issns: [SECOND] });
    expect(result.status).toBe('withdrawn');
    expect(result).not.toHaveProperty('added_on');
  });

  it('lead to a successor through the ISSNs recorded under them', async () => {
    serve({
      added: [['Placeholder Annals', THIRD, '3-May-2015']],
      listed: [listedJournal('New Placeholder Annals', { eissn: FIRST, replaces: [THIRD] })],
    });
    expect(await checkOne({ title: 'Placeholder Annals' })).toMatchObject({
      added_on: '2015-05-03',
      journal: { title: 'New Placeholder Annals' },
      matched_by: 'predecessor_issn',
      status: 'continued',
    });
  });

  it('count a journal held as two records once', async () => {
    const issns = { eissn: SECOND, pissn: FIRST };
    serve({
      listed: [
        listedJournal('Placeholder Annals', issns),
        { ...listedJournal('Placeholder Annals', issns), id: recordId('the same again') },
      ],
    });
    expect((await checkOne({ issns: [FIRST, SECOND] })).status).toBe('listed');
  });

  it('count for nothing without a letter or digit', async () => {
    serve();
    const { results } = await check([{ title: '???' }, { issns: [UNKNOWN], title: '—' }]);
    expect(results.map(({ status }) => status)).toEqual(['invalid_input', 'not_listed']);
    expect(results[1]?.guidance).toContain(
      'To rule out the other, call oajournals_check_journals with the title.',
    );
  });
});

describe('what the live index is asked', () => {
  it('asks once for each ISSN, and for predecessors only of what no listed journal answers', async () => {
    const { asked } = serve({
      added: [['Placeholder Annals', THIRD, '3-May-2015']],
      listed: [listedJournal('Placeholder Letters', { pissn: FIRST })],
    });
    const { results } = await check([
      { issns: [FIRST] },
      { issns: ['issn 00000019'], title: 'Placeholder Letters' },
      { issns: [FIRST, SECOND] },
      { issns: [UNKNOWN] },
      { issns: [UNKNOWN] },
      { title: 'Placeholder Annals' },
    ]);
    expect(asked('issns')).toEqual([[FIRST, SECOND, UNKNOWN, THIRD]]);
    expect(asked('predecessors')).toEqual([[UNKNOWN, THIRD]]);
    expect(results.map(({ input, input_index, status }) => [input_index, input, status])).toEqual([
      [0, { issns: [FIRST] }, 'listed'],
      [1, { issns: ['issn 00000019'], title: 'Placeholder Letters' }, 'listed'],
      [2, { issns: [FIRST, SECOND] }, 'listed'],
      [3, { issns: [UNKNOWN] }, 'not_listed'],
      [4, { issns: [UNKNOWN] }, 'not_listed'],
      [5, { title: 'Placeholder Annals' }, 'removed_no_reason'],
    ]);
  });

  it('asks nothing when no entry leads to an ISSN', async () => {
    const { asked } = serve();
    const { results, sources } = await check([
      { issns: ['0000-0018'] },
      { title: 'Placeholder Annals' },
    ]);
    expect(results.map(({ status }) => status)).toEqual(['invalid_input', 'title_unmatched']);
    expect([...asked('issns'), ...asked('predecessors')]).toEqual([]);
    expect(sources.slice(0, 2)).toMatchObject([
      { checked: true, name: 'live_index' },
      { checked: true, name: 'predecessors' },
    ]);
    for (const source of sources.slice(0, 2)) expect(source).not.toHaveProperty('as_of');
  });

  it('leaves out an ISSN the log misspells, and shows it as the log has it', async () => {
    const { asked } = serve({
      withdrawn: [['Placeholder Annals', '0000-0018', '3-May-2025', 'Ceased publishing']],
    });
    expect(await checkOne({ title: 'Placeholder Annals' })).toMatchObject({
      status: 'withdrawn',
      withdrawals: [{ issns: ['0000-0018'] }],
    });
    expect(asked('issns')).toEqual([]);
  });
});

describe('a journal added again after a withdrawal', () => {
  const withdrawnOnce: OwnRows['withdrawn'] = [
    ['Placeholder Annals', FIRST, '3-May-2025', 'Ceased publishing'],
  ];

  it('is seen through either ISSN of the entry', async () => {
    serve({ added: [['Annali di Prova', SECOND, '4-May-2025']], withdrawn: withdrawnOnce });
    const { results } = await check([{ issns: [FIRST] }, { issns: [FIRST, SECOND] }]);
    expect(results).toMatchObject([
      { status: 'withdrawn' },
      { added_on: '2025-05-04', status: 'removed_no_reason', withdrawals: [{ issns: [FIRST] }] },
    ]);
  });

  it.each([
    ['the day before', '2-May-2025', 'withdrawn'],
    ['the day after', '4-May-2025', 'removed_no_reason'],
  ])(
    'is ordered by the row above when the withdrawal has no readable date: added %s',
    async (_when, date, status) => {
      serve({
        added: [['Placeholder Annals', SECOND, date]],
        withdrawn: [
          ...withdrawnOnce,
          ['Placeholder Annals', SECOND, 'spring 2025', 'Ceased publishing'],
          ['Placeholder Letters', THIRD, '1-January-2025', 'Ceased publishing'],
        ],
      });
      const result = await checkOne({ issns: [SECOND] });
      expect(result).toMatchObject({ status, withdrawals: [{ date_text: 'spring 2025' }] });
      expect(result.withdrawals?.[0]).not.toHaveProperty('date');
    },
  );

  it.each([
    ['the day before the journal file', '20-November-2026', 'removed_no_reason'],
    ['the day of the journal file', '21-November-2026', 'withdrawn'],
    ['the day after the journal file', '22-November-2026', 'withdrawn'],
  ])('is seen in the journal file: withdrawn %s', async (_when, date, status) => {
    serve({
      journalFile: [
        { 'Journal ISSN (print version)': FIRST, 'Journal title': 'Placeholder Annals' },
      ],
      withdrawn: [['Placeholder Annals', FIRST, date, 'Ceased publishing']],
    });
    const { results } = await check([{ issns: [FIRST] }, { title: 'Placeholder Annals' }]);
    expect(results.map((result) => result.status)).toEqual([status, status]);
  });
});

describe('withdrawals', () => {
  it('credit the sheet that holds each, with its reason as written', async () => {
    serve();
    const { results } = await check([
      { issns: ['0719-2177'] },
      { issns: ['2220-9085'] },
      { issns: ['1603-5194'] },
    ]);
    const sheet = 'https://docs.google.com/spreadsheets/d/';
    expect(results.map(({ withdrawals }) => withdrawals)).toEqual([
      [
        {
          date: '2026-08-10',
          issns: ['0719-2177'],
          reason: 'Website URL no longer works;',
          source_name: expect.stringContaining('DOAJ'),
          source_url: expect.stringMatching(
            `^${sheet}1Kv3MbgFSgtSDnEGkA2JacrSjunRu0umHeZCtcMeqO5E/.*gid=2104690845$`,
          ),
          title: 'Revista CIS',
        },
      ],
      [
        {
          date: '2016-08-15',
          issns: ['2220-9085'],
          reason: 'journal not open access ',
          source_name: expect.stringContaining('DOAJ'),
          source_url: expect.stringMatching(
            `^${sheet}183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/.*gid=1650882189$`,
          ),
          title: 'International Journal of New Computer Architectures and their Applications',
        },
      ],
      [
        {
          date: '2016-05-09',
          issns: ['1603-5194'],
          reason: expect.stringContaining('failed to submit a valid reapplication'),
          source_name: expect.stringContaining('DOAJ'),
          source_url: expect.stringMatching(
            `^${sheet}183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/.*gid=1678073646$`,
          ),
          title: '16:9 : a Danish Journal of Film Studies',
        },
      ],
    ]);
  });

  it('come newest first, each once, whichever of the ISSNs they are under', async () => {
    serve({
      listed: [listedJournal('Placeholder Annals', { eissn: SECOND, pissn: FIRST })],
      withdrawn: [
        ['Placeholder Annals', SECOND, '3-May-2020', 'the second'],
        ['Placeholder Annals', `${FIRST}, ${SECOND}`, '3-May-2024', 'the third'],
        ['Placeholder Annals', THIRD, '3-May-2018', 'the first'],
      ],
    });
    const { unmatched_issns, withdrawals } = await checkOne({ issns: [FIRST, THIRD] });
    expect(withdrawals?.map(({ reason }) => reason)).toEqual([
      'the third',
      'the second',
      'the first',
    ]);
    expect(unmatched_issns).toEqual([THIRD]);
  });
});

describe('false claims', () => {
  const CLAIM = 'Placeholder Annals';

  it.each<readonly [string, OwnRows, CheckEntry, 'issn' | 'title' | undefined]>([
    ['under an ISSN given', { claims: [[CLAIM, FIRST]] }, { issns: [FIRST] }, 'issn'],
    [
      'under the other ISSN of the listed journal',
      {
        claims: [[CLAIM, SECOND]],
        listed: [listedJournal('Placeholder Letters', { eissn: SECOND, pissn: FIRST })],
      },
      { issns: [FIRST] },
      'issn',
    ],
    [
      'under the title given, when the list has no ISSN',
      { claims: [[CLAIM, 'NO ISSN']] },
      { issns: [FIRST], title: CLAIM },
      'title',
    ],
    [
      'under the title given, when the entry has no ISSN',
      { claims: [[CLAIM, FIRST]] },
      { title: CLAIM },
      'title',
    ],
    [
      'under a title the log records for the ISSN',
      { added: [[CLAIM, FIRST, '3-May-2015']], claims: [[CLAIM, 'NO ISSN']] },
      { issns: [FIRST] },
      'title',
    ],
    [
      'under the title given, when both have an ISSN',
      { claims: [[CLAIM, SECOND]] },
      { issns: [FIRST], title: CLAIM },
      undefined,
    ],
    [
      'under the ISSN of a successor',
      {
        claims: [[CLAIM, SECOND]],
        listed: [listedJournal('Placeholder Letters', { eissn: SECOND, replaces: [FIRST] })],
      },
      { issns: [FIRST] },
      undefined,
    ],
    [
      'under the ISSN of the journal withdrawn under the title given',
      { claims: [[CLAIM, FIRST]], withdrawn: [[CLAIM, FIRST, '4-May-2025', 'Ceased']] },
      { title: CLAIM },
      'issn',
    ],
    [
      'under the title of a listed journal with another ISSN',
      {
        added: [[CLAIM, FIRST, '3-May-2015']],
        claims: [[CLAIM, THIRD]],
        listed: [listedJournal(CLAIM, { eissn: SECOND, pissn: FIRST })],
      },
      { title: CLAIM },
      undefined,
    ],
    [
      'under the title of a listed journal, when the list has no ISSN',
      {
        added: [[CLAIM, FIRST, '3-May-2015']],
        claims: [[CLAIM, 'NO ISSN']],
        listed: [listedJournal(CLAIM, { eissn: FIRST })],
      },
      { title: CLAIM },
      'title',
    ],
    [
      'under the title of a withdrawn journal with another ISSN',
      { claims: [[CLAIM, THIRD]], withdrawn: [[CLAIM, FIRST, '4-May-2025', 'Ceased']] },
      { title: CLAIM },
      undefined,
    ],
    [
      'under a title two listed journals share',
      {
        added: [
          [CLAIM, FIRST, '3-May-2015'],
          [CLAIM, SECOND, '4-May-2015'],
        ],
        claims: [[CLAIM, THIRD]],
        listed: [
          listedJournal(CLAIM, { eissn: FIRST }),
          listedJournal('Placeholder annals', { eissn: SECOND }),
        ],
      },
      { title: CLAIM },
      'title',
    ],
  ])('%s', async (_where, rows, entry, matchedBy) => {
    serve(rows);
    const { false_claim } = await checkOne(entry);
    expect(false_claim?.matched_by).toBe(matchedBy);
  });

  it.each<[string, OwnRows, CheckEntry, boolean]>([
    [
      'a listed journal found by title',
      {
        added: [[CLAIM, FIRST, '3-May-2015']],
        listed: [listedJournal(CLAIM, { eissn: FIRST })],
      },
      { title: CLAIM },
      true,
    ],
    ['an ISSN nothing records', {}, { issns: [FIRST], title: CLAIM }, true],
    [
      'a listed journal found by ISSN',
      { listed: [listedJournal(CLAIM, { eissn: FIRST })] },
      { issns: [FIRST], title: CLAIM },
      false,
    ],
  ])('by a namesake are told of beside %s: %#', async (_beside, rows, entry, told) => {
    serve({ claims: [[CLAIM, THIRD]], ...rows });
    const result = await checkOne(entry);
    expect(result).not.toHaveProperty('false_claim');
    expect(result.guidance?.includes(`has this title under another ISSN: ${THIRD}.`) ?? false).toBe(
      told,
    );
  });

  it('credit the list and say how current it is', async () => {
    serve({ claims: [[CLAIM, FIRST]] });
    expect((await checkOne({ issns: [FIRST] })).false_claim).toEqual({
      issns: [FIRST],
      list_updated: '2026-12-18',
      matched_by: 'issn',
      source_name: expect.stringContaining('DOAJ'),
      source_url: expect.stringContaining('1Y_Sza4rPDkf-NNX9kwiErGrKeNTM75md9B63A_gVpaQ'),
      title: CLAIM,
    });
  });

  it('have no title where the list leaves it blank', async () => {
    serve();
    const { false_claim } = await checkOne({ issns: ['3165-4827'] });
    expect(false_claim?.matched_by).toBe('issn');
    expect(false_claim).not.toHaveProperty('title');
  });
});

describe('a title nothing has exactly', () => {
  it('comes with the five closest that hold every word of it, and how many there are', async () => {
    serve({
      added: [
        ['Placeholder Annals of Botany', FIRST, '3-May-2015'],
        ['Annals of Placeholder Zoology and Comparative Anatomy', SECOND, '3-May-2015'],
        ['Annals of Geology', FOURTH, '3-May-2015'],
      ],
      journalFile: [
        {
          'Added on Date': '2017-05-03T00:00:00Z',
          'Alternative title': 'Placeholder Annals A',
          'Journal ISSN (print version)': THIRD,
          'Journal title': 'Prova',
          Publisher: 'Placeholder Press',
        },
      ],
      withdrawn: [
        ['Placeholder Annals of Botany', FIRST, '3-May-2025', 'Ceased publishing'],
        ['The Placeholder Annals B', FOURTH, '3-May-2025', 'Ceased publishing'],
        ['Placeholder Annals C', FOURTH, '3-May-2025', 'Ceased publishing'],
        ['Placeholder Annals D', FOURTH, '3-May-2025', 'Ceased publishing'],
      ],
    });
    const {
      candidates = [],
      candidates_total,
      status,
    } = await checkOne({
      title: 'annals, placeholder',
    });
    expect({ candidates_total, status }).toEqual({
      candidates_total: 6,
      status: 'title_unmatched',
    });
    expect(candidates.map(({ title }) => title).toSorted()).toEqual([
      'Placeholder Annals C',
      'Placeholder Annals D',
      'Placeholder Annals of Botany',
      'Prova',
      'The Placeholder Annals B',
    ]);
    expect(candidates).toContainEqual({
      added_on: '2015-05-03',
      issns: [FIRST],
      listed_now: false,
      title: 'Placeholder Annals of Botany',
      withdrawn_on: '2025-05-03',
    });
    expect(candidates).toContainEqual({
      added_on: '2017-05-03',
      alternative_title: 'Placeholder Annals A',
      issns: [THIRD],
      listed_now: false,
      publisher: 'Placeholder Press',
      title: 'Prova',
    });
  });

  it('comes with a count of none when no title holds its words', async () => {
    serve();
    const result = await checkOne({ title: 'Placeholder Annals' });
    expect(result).toMatchObject({ candidates_total: 0, status: 'title_unmatched' });
    expect(result).not.toHaveProperty('candidates');
  });

  /** One title of three journals: one in the file, one withdrawn, and one only added. */
  const SHARED: OwnRows = {
    added: [
      ['Placeholder Annals', THIRD, '3-May-2015'],
      ['Placeholder Annals', FOURTH, '4-May-2016'],
    ],
    journalFile: [
      {
        'Added on Date': '2017-05-03T00:00:00Z',
        'Journal EISSN (online version)': SECOND,
        'Journal ISSN (print version)': FIRST,
        'Journal title': 'Placeholder Annals',
        Publisher: 'Placeholder Press',
      },
    ],
    withdrawn: [
      ['Placeholder Annals', THIRD, '3-May-2025', 'Ceased publishing'],
      ['Placeholder Annals', '', '4-May-2024', 'Ceased publishing'],
    ],
  };
  const JOURNALS = [
    {
      added_on: '2017-05-03',
      issns: [FIRST, SECOND],
      listed_now: false,
      publisher: 'Placeholder Press',
      title: 'Placeholder Annals',
    },
    {
      added_on: '2015-05-03',
      issns: [THIRD],
      listed_now: false,
      title: 'Placeholder Annals',
      withdrawn_on: '2025-05-03',
    },
    { issns: [], title: 'Placeholder Annals', withdrawn_on: '2024-05-04' },
    { added_on: '2016-05-04', issns: [FOURTH], listed_now: false, title: 'Placeholder Annals' },
  ];

  it.each([
    ['that holds every word', 'annals placeholder'],
    ['that is shorter', 'Placeholder Annals (Online)'],
    ['with other small words', 'Placeholder of the Annals'],
  ])('comes with each journal of a title %s, under its own dates', async (_, title) => {
    serve(SHARED);
    const result = await checkOne({ title });
    expect(result).toMatchObject({ candidates_total: 1, status: 'title_unmatched' });
    expect(result.candidates).toEqual(JOURNALS);
  });

  it('comes with all journals of the five closest titles, and counts titles', async () => {
    serve({
      ...SHARED,
      added: ['A', 'B', 'C', 'D', 'and Letters'].map(
        (end, i) => [`Placeholder Annals ${end}`, issnOf(100 + i), '3-May-2015'] as const,
      ),
    });
    const { candidates = [], candidates_total } = await checkOne({ title: 'annals placeholder' });
    expect(candidates_total).toBe(6);
    expect(candidates.map(({ title }) => title)).toEqual([
      ...Array<string>(3).fill('Placeholder Annals'),
      'Placeholder Annals A',
      'Placeholder Annals B',
      'Placeholder Annals C',
      'Placeholder Annals D',
    ]);
  });

  const LOOSER =
    'No title on record holds every word given, so candidates come from a shorter form of the title, or one that differs only in small words such as "of" and "in".';

  it('says when no title holds every word, and only then', async () => {
    serve(SHARED);
    const { results } = await check(
      ['Placeholder Annals (Online)', 'annals placeholder', 'Placeholder Letters (Online)'].map(
        (title) => ({ title }),
      ),
    );
    expect(results.map(({ candidates }) => candidates?.length)).toEqual([4, 4, undefined]);
    expect(results.map(({ guidance }) => guidance?.includes(LOOSER))).toEqual([true, false, false]);
  });

  it('is shortened by its own punctuation, whatever else is asked with the same words', async () => {
    serve(SHARED);
    const titles = [
      'Placeholder Annals Prova',
      'Placeholder Annals: Prova',
      'placeholder annals, PROVA',
      'Placeholder Annals Prova',
    ];
    const { results } = await check(titles.map((title) => ({ title })));
    expect(results.map(({ input }) => input.title)).toEqual(titles);
    expect(results.map(({ candidates_total }) => candidates_total)).toEqual([0, 1, 1, 0]);
  });

  it('is not shortened to find a false claim', async () => {
    serve({ ...SHARED, claims: [['Placeholder Annals', UNKNOWN]] });
    const result = await checkOne({ title: 'Placeholder Annals (Online)' });
    expect(result.candidates).toHaveLength(4);
    expect(result).not.toHaveProperty('false_claim');
    expect(result.guidance).not.toContain(UNKNOWN);
    expect(result.guidance).not.toContain('false-claims');
  });

  it('keeps a false claim under the title given beside the shorter one', async () => {
    serve({ ...SHARED, claims: [['Placeholder Annals (Online)', UNKNOWN]] });
    const result = await checkOne({ title: 'Placeholder Annals (Online)' });
    expect(result).toMatchObject({
      candidates_total: 1,
      false_claim: { issns: [UNKNOWN], matched_by: 'title' },
    });
    // The list's own title holds every word, so the guidance must not say that none on record does.
    expect(result.guidance).toContain("No title in DOAJ's journal file or logs holds every word");
    expect(result.guidance).not.toContain(LOOSER);
    expect(result.guidance).toContain("DOAJ's false-claims list names this journal");
  });

  it('suggests narrow similar titles on not_listed and skips word containment', async () => {
    serve(SHARED);
    const title = 'Placeholder Annals (Online)';
    const unlisted = await checkOne({ issns: [UNKNOWN], title });
    expect(unlisted).toMatchObject({
      candidates: JOURNALS,
      candidates_total: 1,
      status: 'not_listed',
    });
    // Word containment alone is left out of not_listed.
    const broad = await checkOne({ issns: [UNKNOWN], title: 'Placeholder' });
    expect(broad.status).toBe('not_listed');
    expect(broad).not.toHaveProperty('candidates');
    expect(broad).not.toHaveProperty('candidates_total');
    // With no valid ISSN the title is all there is to go by.
    expect(await checkOne({ issns: ['0000-0018'], title })).toMatchObject({
      candidates: JOURNALS,
      invalid_issns: ['0000-0018'],
      status: 'title_unmatched',
    });
  });

  it.each<HistorySource>(['added_log', 'withdrawal_log'])(
    'is undetermined while %s is unread, without candidates',
    async (source) => {
      const { files } = serve(SHARED);
      files[source === 'added_log' ? 'added-archived' : 'withdrawn-archived'] = refused;
      const result = await checkOne({ title: 'Placeholder Annals (Online)' });
      expect(result).toMatchObject({ status: 'undetermined', unchecked: [source] });
      expect(result).not.toHaveProperty('candidates');
      expect(result).not.toHaveProperty('candidates_total');
      expect(result.guidance).not.toContain(LOOSER);
    },
  );
});

describe('a history source that cannot be read', () => {
  const MAKE_UNREADABLE: Record<HistorySource, (served: ServedSources) => void> = {
    added_log: ({ files }) => {
      files['added-current'] = refused;
    },
    journal_snapshot: ({ files }) => {
      files['csv-link'] = refused;
    },
    predecessors: ({ live }) => {
      live.predecessors = refused;
    },
    withdrawal_log: ({ files }) => {
      files['withdrawn-archived'] = htmlAnswer;
    },
  };
  const rows: OwnRows = {
    added: [
      ['Placeholder Annals', FIRST, '3-May-2015'],
      ['Placeholder Letters', SECOND, '3-May-2015'],
    ],
  };
  const byIssn: CheckEntry[] = [
    { issns: [UNKNOWN] },
    { issns: [FIRST] },
    { issns: [UNKNOWN], title: 'Placeholder Letters' },
  ];
  const byTitle: CheckEntry[] = [{ title: 'Placeholder Annals' }, { title: 'Placeholder Reviews' }];
  const everySubset = Array.from({ length: 2 ** HISTORY_SOURCES.length - 1 }, (_, bits) =>
    HISTORY_SOURCES.filter((_source, i) => (bits + 1) & (1 << i)),
  );

  it('leaves nothing undetermined while all of them are read', async () => {
    serve(rows);
    const { deferred, results, unread } = await check([...byIssn, ...byTitle]);
    expect({ deferred, unread }).toEqual({ deferred: [], unread: [] });
    expect(results.map(({ status }) => status)).toEqual([
      'not_listed',
      'removed_no_reason',
      'ambiguous',
      'removed_no_reason',
      'title_unmatched',
    ]);
  });

  it.each(everySubset.map((unread) => [unread.join(', '), unread] as const))(
    'leaves an entry that needed it undetermined: %s',
    async (_names, unread) => {
      const served = serve(rows);
      for (const source of unread) MAKE_UNREADABLE[source](served);
      const report = await check([...byIssn, ...byTitle]);

      expect(report.unread.toSorted()).toEqual(unread.toSorted());
      expect(
        report.sources
          .filter(({ checked }) => !checked)
          .map(({ name }) => name)
          .toSorted(),
      ).toEqual(unread.toSorted());

      const issnResults = report.results.slice(0, byIssn.length);
      for (const { status, unchecked } of issnResults) {
        expect(status).toBe('undetermined');
        expect(unchecked?.toSorted()).toEqual(unread.toSorted());
      }

      if (unread.includes('journal_snapshot')) {
        expect(report.deferred).toEqual(
          byTitle.map((input, i) => ({
            input,
            input_index: byIssn.length + i,
            reason: 'title_index_unavailable',
          })),
        );
        return;
      }
      expect(report.deferred).toEqual([]);
      const titleResults = report.results.slice(byIssn.length);
      // Nothing records an ISSN under the last title, so there was no predecessor to ask about.
      const needsNoSuccessor = unread.every((source) => source === 'predecessors');
      expect(titleResults.map(({ status }) => status)).toEqual([
        'undetermined',
        needsNoSuccessor ? 'title_unmatched' : 'undetermined',
      ]);
    },
  );

  it('is taken for unread when it knows none of the predecessors always asked for', async () => {
    const { live } = serve();
    live.predecessors = () => Response.json({ results: [], total: 0 });
    const { results, unread } = await check([{ issns: [UNKNOWN] }]);
    expect(unread).toEqual(['predecessors']);
    expect(results).toMatchObject([{ status: 'undetermined', unchecked: ['predecessors'] }]);
  });

  it('is named beside an answer it could have added to', async () => {
    const served = serve({
      listed: [listedJournal('New Placeholder Proceedings', { eissn: FOURTH, replaces: [SECOND] })],
      withdrawn: [['Placeholder Annals', FIRST, '3-May-2025', 'Ceased publishing']],
    });
    MAKE_UNREADABLE.added_log(served);
    const { results } = await check([
      { issns: [FIRST] },
      { title: 'Placeholder Annals' },
      { issns: [SECOND] },
    ]);
    expect(results).toMatchObject([
      { status: 'withdrawn', unchecked: ['added_log'] },
      { status: 'withdrawn', unchecked: ['added_log'] },
      { status: 'continued', unchecked: ['added_log'] },
    ]);
  });

  it('is named beside a listed journal whose past withdrawals it would hold', async () => {
    const served = serve({ listed: [listedJournal('Placeholder Annals', { pissn: FIRST })] });
    MAKE_UNREADABLE.withdrawal_log(served);
    expect(await checkOne({ issns: [FIRST] })).toMatchObject({
      status: 'listed',
      unchecked: ['withdrawal_log'],
    });
  });
});

describe('a live lookup answered in part', () => {
  /** Four ISSNs each, so that they need two requests. None is on record. */
  const strangers: CheckEntry[] = Array.from({ length: 70 }, (_, entry) => ({
    issns: [0, 1, 2, 3].map((i) => issnOf(1_000 + entry * 4 + i)),
  }));
  const inFirstRequest = issnOf(1_000);
  const inLastRequest = issnOf(1_000 + 70 * 4 - 1);

  it('defers the entries it leaves open, those it reaches through a title included', async () => {
    const {
      asked,
      index: simulated,
      live,
    } = serve({
      added: [['Placeholder Annals', SECOND, '3-May-2015']],
      listed: [listedJournal('Placeholder Letters', { pissn: FIRST })],
    });
    live.issns = (request) =>
      readLookup(request).issns.includes(SECOND) ? refused(request) : simulated.respond(request);
    const entries = [
      { issns: [FIRST] },
      ...strangers,
      { issns: [FIRST], title: 'Placeholder Annals' },
      { title: 'Placeholder Annals' },
    ];
    const { deferred, results, sources } = await check(entries);

    const [answered = [], refusedOnes = [], ...more] = asked('issns');
    expect(more).toEqual([]);
    expect(answered).toContain(FIRST);
    expect(refusedOnes).toContain(SECOND);
    const isOpen = ({ issns = [], title }: CheckEntry) =>
      title !== undefined || issns.some((issn) => refusedOnes.includes(issn));
    const open = entries.flatMap((input, input_index) =>
      isOpen(input) ? { input, input_index, reason: 'deadline' } : [],
    );
    expect(open.length).toBeGreaterThan(2);
    expect(open.length).toBeLessThan(entries.length / 2);
    expect(deferred).toEqual(open);
    expect(results).toHaveLength(entries.length - open.length);
    expect(results[0]?.status).toBe('listed');
    expect(new Set(results.slice(1).map(({ status }) => status))).toEqual(new Set(['not_listed']));
    expect(sources[0]).toMatchObject({ checked: false, name: 'live_index' });
  });

  it('keeps to the time a call has when part of it is never answered', async () => {
    const { index: simulated, live } = serve({
      listed: [listedJournal('Placeholder Letters', { pissn: FIRST })],
    });
    live.issns = (request) =>
      readLookup(request).issns.includes(inLastRequest)
        ? hang(request)
        : simulated.respond(request);
    const { deferred, results } = await check([{ issns: [FIRST] }, ...strangers]);
    expect(clock.elapsedMs()).toBeLessThanOrEqual(CALL_BUDGET_MS);
    expect(results[0]?.status).toBe('listed');
    expect(deferred.at(-1)).toMatchObject({ input_index: strangers.length, reason: 'deadline' });
    // No time was left to ask for successors.
    expect(results[1]).toMatchObject({ status: 'undetermined', unchecked: ['predecessors'] });
  });

  it('leaves alone the entries whose predecessors were asked for and answered', async () => {
    const { index: simulated, live } = serve();
    live.predecessors = (request) =>
      readLookup(request).issns.includes(inLastRequest)
        ? refused(request)
        : simulated.respond(request);
    const { deferred, results } = await check(strangers);
    expect(deferred).toEqual([]);
    expect(results[0]).toMatchObject({ input: { issns: strangers[0]?.issns } });
    expect(strangers[0]?.issns).toContain(inFirstRequest);
    expect(results[0]?.status).toBe('not_listed');
    expect(results.at(-1)?.status).toBe('undetermined');
  });
});

describe('article counts and the last edit, with the full detail', () => {
  const journal = listedJournal('Placeholder Annals', { eissn: SECOND, pissn: FIRST });
  const inFile = (id: string) => ({
    'Journal ISSN (print version)': FIRST,
    'Journal title': 'Placeholder Annals',
    'Last updated Date': '2025-09-08T07:06:05Z',
    'Most Recent Article Added': '2026-10-11T12:13:14Z',
    'Number of Article Records': '321',
    'URL in DOAJ': `https://doaj.org/toc/${id}`,
  });

  it('come from the row of the journal file for the same record', async () => {
    serve({ journalFile: [inFile(journal.id)], listed: [journal] });
    const { journal: shown } = await checkOne({ issns: [SECOND] }, 'full');
    expect(shown?.policy?.article_records).toEqual({
      count: 321,
      latest_added: '2026-10-11',
      snapshot_date: '2026-11-21',
    });
    expect(shown?.policy?.record_updated).toEqual({
      date: '2025-09-08',
      snapshot_date: '2026-11-21',
    });
  });

  it('are left out when the file has the ISSN for another record only', async () => {
    serve({ journalFile: [inFile(recordId('another'))], listed: [journal] });
    const { journal: shown } = await checkOne({ issns: [SECOND] }, 'full');
    expect(shown?.policy).toBeDefined();
    expect(shown?.policy).not.toHaveProperty('article_records');
    expect(shown?.policy).not.toHaveProperty('record_updated');
  });

  it('are not asked for in a summary', async () => {
    serve({ journalFile: [inFile(journal.id)], listed: [journal] });
    expect((await checkOne({ issns: [SECOND] })).journal).not.toHaveProperty('policy');
  });

  it('name the journal file as unchecked when it could not be read', async () => {
    const { files: served } = serve({ listed: [journal] });
    served['csv-link'] = refused;
    const result = await checkOne({ issns: [FIRST] }, 'full');
    expect(result.status).toBe('listed');
    expect(result.journal?.policy).not.toHaveProperty('article_records');
    expect(result.journal?.policy).not.toHaveProperty('record_updated');
    expect(result.unchecked).toEqual(['journal_snapshot']);
  });
});

describe('the sources of a report', () => {
  it('say how current each one is', async () => {
    serve();
    const { sources } = await check([{ issns: [UNKNOWN] }]);
    expect(sources.map(({ as_of, checked, name }) => [name, checked, as_of])).toEqual([
      ['live_index', true, '2026-12-22'],
      ['predecessors', true, '2026-12-22'],
      ['withdrawal_log', true, '2026-12-21'],
      ['added_log', true, '2026-12-21'],
      ['false_claims_list', true, '2026-12-18'],
      ['journal_snapshot', true, '2026-11-21'],
    ]);
  });

  it('omits as_of on predecessors when every predecessor lookup fails', async () => {
    const { live } = serve({
      added: [['Shared Predecessor', FIRST, '1-January-2016']],
    });
    live.predecessors = refused;
    // Duplicate predecessor ISSNs across two entries must still count 0 read when the lookup fails.
    const { sources } = await check([{ issns: [FIRST] }, { title: 'Shared Predecessor' }]);
    expect(sources[1]).toMatchObject({ checked: false, name: 'predecessors' });
    expect(sources[1]).not.toHaveProperty('as_of');
  });

  it('keeps as_of on predecessors when some predecessor lookups succeed and another fails', async () => {
    const { index: simulated, live } = serve();
    const many = Array.from({ length: 70 }, (_, entry) => ({
      issns: [0, 1, 2, 3].map((i) => issnOf(1_000 + entry * 4 + i)),
    }));
    const lastIssn = issnOf(1_000 + 70 * 4 - 1);
    live.predecessors = (request) =>
      readLookup(request).issns.includes(lastIssn) ? refused(request) : simulated.respond(request);
    const { sources } = await check(many);
    expect(sources[1]).toMatchObject({
      as_of: '2026-12-22',
      checked: false,
      name: 'predecessors',
    });
  });
});

describe('a long list of titles', () => {
  it.each<[what: string, titleOf: (i: number) => string]>([
    ['is compared with every title on record', (i) => `placeholder ${i}`],
    ['is cut at every one of its commas', (i) => `a${i},`.repeat(500).slice(0, 500)],
  ])('lets other calls run while it %s', async (_, titleOf) => {
    serve({ added: [['Placeholder Annals', FIRST, '3-May-2015']] });
    let turns = 0;
    let watching = true;
    const count = () => {
      turns++;
      if (watching) setImmediate(count);
    };
    count();
    const turnsFor = async (titles: number) => {
      const before = turns;
      await check(Array.from({ length: titles }, (_, i) => ({ title: titleOf(i) })));
      return turns - before;
    };
    await turnsFor(1);
    const few = await turnsFor(1);
    const many = await turnsFor(1_000);
    watching = false;
    expect(many - few).toBeGreaterThanOrEqual(40);
  });
});

describe('narrow similar titles on not_listed (#20), cross-title history (#24), abbreviations (#32), and candidate live listing (#33)', () => {
  it('#20: suggests narrow similar titles on not_listed and skips word containment', async () => {
    serve({
      journalFile: [
        {
          'Added on Date': '2016-05-01T00:00:00Z',
          'Journal EISSN (online version)': SECOND,
          'Journal title': 'Frontiers in Psychology',
          'Journal URL': 'https://www.frontiersin.org/journals/psychology',
          Publisher: 'Frontiers Media S.A.',
        },
        {
          'Added on Date': '2018-01-01T00:00:00Z',
          'Journal EISSN (online version)': THIRD,
          'Journal title': 'Nature Communications',
          'Journal URL': 'https://www.nature.com/ncomms',
          Publisher: 'Nature Portfolio',
        },
      ],
      listed: [
        listedJournal(
          'Frontiers in Psychology',
          {
            eissn: SECOND,
            publisher: { name: 'Frontiers Media S.A.' },
            ref: { journal: 'https://www.frontiersin.org/journals/psychology' },
          },
          '2016-05-01T00:00:00Z',
        ),
      ],
      withdrawn: [
        ['Sustainability', FIRST, '26-March-2024', 'Journal not adhering to Best practice'],
      ],
    });

    const { results } = await check([
      { issns: [UNKNOWN], title: 'Sustainability (Switzerland)' },
      { issns: [UNKNOWN], title: 'Frontiers of Psychology' },
      { issns: [UNKNOWN], title: 'Nature' },
    ]);

    expect(results[0]).toMatchObject({
      candidates: [
        { issns: [FIRST], listed_now: false, title: 'Sustainability', withdrawn_on: '2024-03-26' },
      ],
      candidates_total: 1,
      status: 'not_listed',
    });
    expect(results[0]?.guidance).toContain('similar title');
    expect(results[0]?.guidance).toContain('homepage');

    expect(results[1]).toMatchObject({
      candidates: [
        {
          added_on: '2016-05-01',
          homepage: 'https://www.frontiersin.org/journals/psychology',
          issns: [SECOND],
          listed_now: true,
          publisher: 'Frontiers Media S.A.',
          title: 'Frontiers in Psychology',
        },
      ],
      candidates_total: 1,
      status: 'not_listed',
    });

    expect(results[2]?.status).toBe('not_listed');
    expect(results[2]).not.toHaveProperty('candidates');
    expect(results[2]).not.toHaveProperty('candidates_total');
  });

  it('#20: attaches no false claim through a shorter title on not_listed', async () => {
    serve({
      added: [['Frasa', FIRST, '3-May-2015']],
      claims: [['Frasa', SECOND]],
    });
    const result = await checkOne({ issns: [UNKNOWN], title: 'Frasa (Online)' });
    expect(result).toMatchObject({
      candidates_total: 1,
      status: 'not_listed',
    });
    expect(result).not.toHaveProperty('false_claim');
    expect(result.guidance).not.toContain(SECOND);
    expect(result.guidance).not.toContain('false-claims');
  });

  it('#24: merges withdrawals logged under another title into similar-title, row 10, and row 12 candidates', async () => {
    serve({
      added: [
        ['Security issues', FIRST, '14-May-2019'],
        ['Shared Name', SECOND, '1-January-2017'],
        ['Shared Name Alt', `${THIRD}, ${FOURTH}`, '10-January-2018'],
      ],
      journalFile: [
        {
          'Added on Date': '2018-01-10T00:00:00Z',
          'Journal EISSN (online version)': FOURTH,
          'Journal ISSN (print version)': THIRD,
          'Journal title': 'Shared Name Alt',
          'Journal URL': 'https://shared-alt.example/',
          Publisher: 'Alt Press',
        },
      ],
      listed: [listedJournal('Shared Name', { pissn: SECOND })],
      withdrawn: [
        ['Security issue', FIRST, '17-September-2019', 'Journal not adhering to Best practice'],
        ['Shared Name', THIRD, '1-June-2020', 'Ceased publishing'],
        ['Shared Name Alt', FOURTH, '2-July-2022', 'Website URL no longer works'],
        ['Shared Name', '', '5-March-2019', 'Ceased publishing'],
      ],
    });

    const { results } = await check([
      { title: 'Security issues (Online)' },
      { issns: [UNKNOWN], title: 'Security issues' },
      { title: 'Shared Name' },
    ]);

    expect(results[0]).toMatchObject({
      candidates: [
        {
          added_on: '2019-05-14',
          issns: [FIRST],
          listed_now: false,
          title: 'Security issues',
          withdrawn_on: '2019-09-17',
        },
      ],
      status: 'title_unmatched',
    });

    expect(results[1]).toMatchObject({
      candidates: [
        {
          added_on: '2019-05-14',
          issns: [FIRST],
          listed_now: false,
          title: 'Security issues',
          withdrawn_on: '2019-09-17',
        },
      ],
      status: 'ambiguous',
    });

    expect(results[2]).toMatchObject({
      candidates: [
        { issns: [SECOND], listed_now: true, title: 'Shared Name' },
        {
          added_on: '2018-01-10',
          homepage: 'https://shared-alt.example/',
          issns: [THIRD, FOURTH],
          listed_now: false,
          publisher: 'Alt Press',
          title: 'Shared Name Alt',
          withdrawn_on: '2022-07-02',
        },
        { issns: [], title: 'Shared Name', withdrawn_on: '2019-03-05' },
      ],
      status: 'ambiguous',
    });
    expect(results[2]?.candidates?.[2]).not.toHaveProperty('listed_now');
  });

  it('#32: matches abbreviated titles, handles small words, strips trailing brackets without dedup collisions, and honors guards', async () => {
    serve({
      added: [
        ['Journal of Korean Medical Science', FIRST, '9-September-2019'],
        ['Anais da Academia Brasileira de Ciências', SECOND, '1-January-2016'],
        ['International Journal of Molecular Sciences', THIRD, '1-March-2015'],
        ['Japanese Clinical Medicine', FOURTH, '1-February-2017'],
        ['Journal of Clinical Medicine', issnOf(101), '1-April-2017'],
        ['BMC Urology', issnOf(102), '1-May-2014'],
        ['J', issnOf(103), '1-June-2018'],
      ],
      listed: [
        listedJournal(
          'BMC Urology',
          {
            eissn: issnOf(102),
            publisher: { name: 'BMC' },
            ref: { journal: 'https://bmcurol.example/' },
          },
          '2014-05-01T00:00:00Z',
        ),
      ],
      withdrawn: [
        [
          'Journal of Korean Medical Science',
          FIRST,
          '7-December-2026',
          'Journal not adhering to Best practice',
        ],
      ],
    });

    const { results } = await check([
      { title: 'BMC Urol' },
      { title: 'J. Korean Med. Sci.' },
      { title: 'J of Korean Med Sci' },
      { title: 'An Acad Bras Cienc' },
      { title: 'Int J Mol Sci (Basel)' },
      { title: 'Int J Mol Sci: Basel' },
      { title: 'J Clin Med' },
      { title: 'A M' },
      { title: 'Cell' },
      { title: 'J (Basel)' },
      { issns: [UNKNOWN], title: 'J Korean Med Sci' },
    ]);

    expect(results[0]).toMatchObject({
      candidates: [
        {
          added_on: '2014-05-01',
          homepage: 'https://bmcurol.example/',
          issns: [issnOf(102)],
          listed_now: true,
          publisher: 'BMC',
          title: 'BMC Urology',
        },
      ],
      candidates_total: 1,
      status: 'title_unmatched',
    });
    expect(results[0]?.guidance).toContain('abbreviation');

    expect(results[1]).toMatchObject({
      candidates: [
        {
          added_on: '2019-09-09',
          issns: [FIRST],
          listed_now: false,
          title: 'Journal of Korean Medical Science',
          withdrawn_on: '2026-12-07',
        },
      ],
      candidates_total: 1,
      status: 'title_unmatched',
    });

    expect(results[2]?.candidates?.[0]?.title).toBe('Journal of Korean Medical Science');
    expect(results[3]?.candidates?.[0]?.title).toBe('Anais da Academia Brasileira de Ciências');
    expect(results[4]?.candidates?.[0]?.title).toBe('International Journal of Molecular Sciences');
    expect(results[5]).toMatchObject({ candidates_total: 0, status: 'title_unmatched' });
    expect(results[5]).not.toHaveProperty('candidates');

    expect(results[6]?.candidates_total).toBe(2);
    expect(results[6]?.candidates?.map(({ title }) => title)).toEqual([
      'Japanese Clinical Medicine',
      'Journal of Clinical Medicine',
    ]);

    expect(results[7]).toMatchObject({ candidates_total: 0, status: 'title_unmatched' });
    expect(results[8]).toMatchObject({ candidates_total: 0, status: 'title_unmatched' });
    // J (Basel) resolves via shorter-form reduction, not abbreviation.
    expect(results[9]).toMatchObject({ candidates_total: 1, status: 'title_unmatched' });
    expect(results[9]?.candidates?.[0]?.title).toBe('J');
    expect(results[9]?.guidance).not.toContain('reading the title as an abbreviation');

    // #20 + #32 combined
    expect(results[10]).toMatchObject({
      candidates: [
        {
          added_on: '2019-09-09',
          issns: [FIRST],
          listed_now: false,
          title: 'Journal of Korean Medical Science',
          withdrawn_on: '2026-12-07',
        },
      ],
      candidates_total: 1,
      status: 'not_listed',
    });
    expect(results[10]?.guidance).toContain('abbreviation');
  });

  it('#33: enriches candidates with live listing and homepage, reuses Stage 3 ISSNs, deduplicates live records, and drops withdrawn_on when listed', async () => {
    const { asked } = serve({
      added: [
        ['Medicina', SECOND, '1-January-2016'],
        ['Medicina', THIRD, '1-June-2014'],
      ],
      journalFile: [
        {
          'Added on Date': '2016-10-25T00:00:00Z',
          'Journal EISSN (online version)': SECOND,
          'Journal title': 'Medicina',
          'Journal URL': 'https://www.mdpi.com/journal/medicina',
          Publisher: 'MDPI AG',
        },
      ],
      listed: [
        listedJournal(
          'Medicina',
          {
            eissn: SECOND,
            pissn: FIRST,
            publisher: { name: 'MDPI AG' },
            ref: { journal: 'https://www.mdpi.com/journal/medicina' },
          },
          '2016-10-25T00:00:00Z',
        ),
      ],
      withdrawn: [
        ['Medicina', SECOND, '1-June-2018', 'Ceased publishing'],
        ['Medicina', THIRD, '30-August-2021', 'Ceased publishing'],
      ],
    });

    const { results, sources } = await check([
      { issns: [FIRST] },
      { title: 'Medicina (Kaunas, Lithuania)' },
    ]);

    expect(results[0]?.status).toBe('listed');
    expect(results[1]).toMatchObject({
      candidates: [
        {
          added_on: '2016-10-25',
          homepage: 'https://www.mdpi.com/journal/medicina',
          issns: [FIRST, SECOND],
          listed_now: true,
          publisher: 'MDPI AG',
          title: 'Medicina',
        },
        {
          added_on: '2014-06-01',
          issns: [THIRD],
          listed_now: false,
          title: 'Medicina',
          withdrawn_on: '2021-08-30',
        },
      ],
      candidates_total: 1,
      status: 'title_unmatched',
    });
    expect(results[1]?.candidates?.[0]).not.toHaveProperty('withdrawn_on');
    expect(results[1]?.candidates?.[1]).not.toHaveProperty('homepage');
    // FIRST and SECOND were already resolved via Stage 3 record, so Stage 5 asks only for THIRD.
    expect(asked('issns')).toEqual([[FIRST], [THIRD]]);
    expect(sources[0]).toMatchObject({ as_of: '2026-12-22', checked: true, name: 'live_index' });
  });

  it('#33: caps Stage 5 at 500 distinct ISSNs, keeps candidate ISSNs whole, and handles side-read failure without deferring', async () => {
    // 499 single-ISSN candidates + 1 two-ISSN candidate (would exceed 500 if added)
    const added: [string, string, string][] = Array.from({ length: 499 }, (_, i) => [
      `Cap Journal ${i}`,
      issnOf(2_000 + i),
      '1-January-2020',
    ]);
    const twoA = issnOf(3_000);
    const twoB = issnOf(3_001);
    added.push(['Cap Journal Overflow', `${twoA}, ${twoB}`, '1-January-2020']);

    const { asked } = serve({ added });
    const entries: CheckEntry[] = [
      ...Array.from({ length: 499 }, (_, i) => ({ title: `Cap Journal ${i} (Online)` })),
      { title: 'Cap Journal Overflow (Online)' },
    ];
    const report = await check(entries);

    const queried = asked('issns').flat();
    expect(queried).toHaveLength(499);
    expect(queried).not.toContain(twoA);
    expect(queried).not.toContain(twoB);
    expect(report.deferred).toEqual([]);
    expect(report.results[0]?.candidates?.[0]?.listed_now).toBe(false);
    expect(report.results[499]?.candidates?.[0]).not.toHaveProperty('listed_now');
    expect(report.results[499]?.guidance).toContain('oajournals_check_journals');
    expect(report.sources[0]).toMatchObject({
      as_of: '2026-12-22',
      checked: false,
      name: 'live_index',
    });
  });

  it('#33: side-read failure leaves live_index checked: false, omits as_of when 0 ISSNs were read, omits listed_now, keeps snapshot homepage, and never defers', async () => {
    const { live } = serve({
      journalFile: [
        {
          'Added on Date': '2020-05-01T00:00:00Z',
          'Journal ISSN (print version)': FIRST,
          'Journal title': 'Offline Candidate',
          'Journal URL': 'https://offline.example/',
          Publisher: 'Offline Press',
        },
      ],
    });
    live.issns = refused;

    const { deferred, results, sources } = await check([{ title: 'Offline Candidate (Online)' }]);
    expect(deferred).toEqual([]);
    expect(results[0]).toMatchObject({
      candidates: [
        {
          added_on: '2020-05-01',
          homepage: 'https://offline.example/',
          issns: [FIRST],
          publisher: 'Offline Press',
          title: 'Offline Candidate',
        },
      ],
      candidates_total: 1,
      status: 'title_unmatched',
    });
    expect(results[0]?.candidates?.[0]).not.toHaveProperty('listed_now');
    expect(results[0]?.guidance).toContain('oajournals_check_journals');
    expect(sources[0]).toMatchObject({ checked: false, name: 'live_index' });
    expect(sources[0]).not.toHaveProperty('as_of');
  });

  it('#33 / #24: does not duplicate a pre-existing listed_now candidate when a bridged history candidate resolves to the same live record', async () => {
    const fifth = issnOf(505);
    serve({
      added: [
        ['Shared Title', `${FIRST}, ${SECOND}`, '1-January-2016'],
        ['Shared Title Other', `${THIRD}, ${FIRST}, ${FOURTH}`, '1-January-2017'],
        ['Shared Title', fifth, '1-January-2018'],
      ],
      listed: [
        {
          ...listedJournal(
            'Shared Title',
            { eissn: SECOND, pissn: FIRST, ref: { journal: 'https://shared-one.example/' } },
            '2016-01-01T00:00:00Z',
          ),
          id: recordId('shared-one'),
        },
        {
          ...listedJournal(
            'Shared Title',
            { pissn: fifth, ref: { journal: 'https://shared-two.example/' } },
            '2018-01-01T00:00:00Z',
          ),
          id: recordId('shared-two'),
        },
      ],
      withdrawn: [['Shared Title', THIRD, '1-June-2020', 'Ceased publishing']],
    });

    const { results } = await check([{ title: 'Shared Title' }]);
    expect(results[0]?.status).toBe('ambiguous');
    expect(results[0]?.candidates).toHaveLength(2);
    expect(results[0]?.candidates).toEqual(
      expect.arrayContaining([
        {
          added_on: '2016-01-01',
          homepage: 'https://shared-one.example/',
          issns: [FIRST, SECOND],
          listed_now: true,
          title: 'Shared Title',
        },
        {
          added_on: '2018-01-01',
          homepage: 'https://shared-two.example/',
          issns: [fifth],
          listed_now: true,
          title: 'Shared Title',
        },
      ]),
    );
  });

  it('#33: deduplicates two history groups that resolve to the same live record, and enriches PLoS ONE from the sample CSV', async () => {
    serve({
      added: [
        ['Twin Journal', FIRST, '1-January-2015'],
        ['Twin Journal', SECOND, '1-January-2016'],
      ],
      listed: [
        listedJournal(
          'Twin Journal',
          { eissn: SECOND, pissn: FIRST, ref: { journal: 'https://twin.example/' } },
          '2016-05-01T00:00:00Z',
        ),
      ],
    });
    const { results, sources } = await check([
      { title: 'Twin Journal (Online)' },
      { title: 'PLoS ONE (Online)' },
    ]);
    expect(results[0]?.candidates).toEqual([
      {
        added_on: '2016-05-01',
        homepage: 'https://twin.example/',
        issns: [FIRST, SECOND],
        listed_now: true,
        title: 'Twin Journal',
      },
    ]);
    expect(results[1]?.candidates).toEqual([
      {
        added_on: '2007-03-30',
        alternative_title: 'PLOS ONE',
        homepage: 'https://journals.plos.org/plosone/',
        issns: ['1932-6203'],
        listed_now: true,
        publisher: 'Public Library of Science (PLoS)',
        title: 'PLoS ONE',
      },
    ]);
    expect(sources[0]).toMatchObject({ as_of: '2026-12-22', checked: true, name: 'live_index' });
  });

  it('#20 + #24 + #32 + #33 combined: unlisted ISSN + abbreviated bracketed title + cross-title withdrawal + live listing', async () => {
    serve({
      added: [
        ['Journal of Korean Medical Science', FIRST, '9-September-2019'],
        ['BMC Urology', SECOND, '1-May-2014'],
      ],
      listed: [
        listedJournal(
          'BMC Urology',
          {
            eissn: SECOND,
            publisher: { name: 'BMC' },
            ref: { journal: 'https://bmcurol.example/' },
          },
          '2014-05-01T00:00:00Z',
        ),
      ],
      withdrawn: [
        [
          'Korean Medical Science Journal',
          FIRST,
          '7-December-2026',
          'Journal not adhering to Best practice',
        ],
        ['BMC Urology', SECOND, '1-May-2016', 'Ceased publishing'],
      ],
    });
    const { results } = await check([
      { issns: [UNKNOWN], title: 'J Korean Med Sci (Seoul)' },
      { issns: [UNKNOWN], title: 'BMC Urol (London)' },
    ]);
    expect(results[0]).toMatchObject({
      candidates: [
        {
          added_on: '2019-09-09',
          issns: [FIRST],
          listed_now: false,
          title: 'Journal of Korean Medical Science',
          withdrawn_on: '2026-12-07',
        },
      ],
      candidates_total: 1,
      status: 'not_listed',
    });
    expect(results[1]).toMatchObject({
      candidates: [
        {
          added_on: '2014-05-01',
          homepage: 'https://bmcurol.example/',
          issns: [SECOND],
          listed_now: true,
          publisher: 'BMC',
          title: 'BMC Urology',
        },
      ],
      candidates_total: 1,
      status: 'not_listed',
    });
    expect(results[1]?.candidates?.[0]).not.toHaveProperty('withdrawn_on');
  });

  it('#20 + #32: unread HistorySource leaves status undetermined with no candidates or candidates_total', async () => {
    const { files: served } = serve({
      added: [['Journal of Korean Medical Science', FIRST, '9-September-2019']],
    });
    served['withdrawn-archived'] = refused;
    const { results } = await check([
      { issns: [UNKNOWN], title: 'J Korean Med Sci' },
      { title: 'J Korean Med Sci' },
    ]);
    for (const result of results) {
      expect(result.status).toBe('undetermined');
      expect(result).not.toHaveProperty('candidates');
      expect(result).not.toHaveProperty('candidates_total');
    }
  });
});
