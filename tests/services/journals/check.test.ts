/**
 * @fileoverview Gathering the evidence for a batch: which rows and records count
 * for an entry, what the live index is asked, and what becomes of an entry when
 * a source it needs can't be read.
 * @module tests/services/journals/check.test
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileStore, type FileStore } from '@/services/files/file-store.js';
import { createHistoricalJournalsArchive } from '@/services/files/historical-journals.js';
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

  it('#38 characterization: keeps superseded cross-title withdrawals and live journals stable on title-only lookups', async () => {
    serve({
      added: [
        ['Ciencia Médica', '1817-7433', '9-February-2021'],
        ['Recherches en didactique des langues et des cultures', '1958-5772', '3-April-2017'],
        [
          'Eskişehir Teknik Üniversitesi Bilim ve Teknoloji Dergisi C - Yaşam Bilimleri ve Biyoteknoloji',
          '2667-4203',
          '14-December-2026',
        ],
        ['Edukasi: Jurnal Pendidikan Islam', '2407-3717', '5-December-2023'],
        ['Security issues', '2409-7543', '14-May-2019'],
      ],
      journalFile: [
        {
          'Added on Date': '2017-04-03T15:36:43Z',
          'Alternative title':
            "Recherches en didactique des langues et des cultures. Les cahiers de l'Acedle",
          'Journal EISSN (online version)': '2606-2534',
          'Journal title': 'Recherches en didactique des langues et des cultures',
          'Journal URL': 'https://journals.openedition.org/rdlc/',
          Publisher: 'ACEDLE',
        },
      ],
      listed: [
        listedJournal(
          'Recherches en didactique des langues et des cultures',
          {
            alternative_title:
              "Recherches en didactique des langues et des cultures. Les cahiers de l'Acedle",
            eissn: '2606-2534',
            publisher: { name: 'ACEDLE' },
            replaces: ['1958-5772'],
          },
          '2017-04-03T15:36:43Z',
        ),
        listedJournal(
          'Eskişehir Teknik Üniversitesi Bilim ve Teknoloji Dergisi C - Yaşam Bilimleri ve Biyoteknoloji',
          { eissn: '2667-4203' },
          '2026-12-14T13:20:59Z',
        ),
      ],
      withdrawn: [
        [
          'Ciencia Médica',
          '2220-2234',
          '19-November-2023',
          'Journal not adhering to Best practice',
        ],
        [
          'Revista Científica Ciencia Médica',
          '1817-7433',
          '22-May-2017',
          'Journal not adhering to Best Practice',
        ],
        [
          "Recherches en Didactique des Langues et Cultures : les Cahiers de l'acedle",
          '1958-5772',
          '9-May-2016',
          'the publisher failed to submit a valid reapplication within the given time frame',
        ],
        [
          'Anadolu University Journal of Science and Technology - C Life Sciences and Biotechnology',
          '2667-4203',
          '18-February-2024',
          'Website URL no longer works',
        ],
        ['Edukasi', '2407-3717', '22-July-2021', 'Journal not adhering to Best practice'],
        [
          'Security issue',
          '2409-7543',
          '17-September-2019',
          'Journal not adhering to Best practice',
        ],
      ],
    });

    const { results } = await check([
      { title: 'Ciencia Médica' },
      { title: 'Recherches en didactique des langues et des cultures' },
      {
        title:
          'Eskişehir Teknik Üniversitesi Bilim ve Teknoloji Dergisi C - Yaşam Bilimleri ve Biyoteknoloji',
      },
      { title: 'Edukasi: Jurnal Pendidikan Islam' },
      { issns: ['2409-7543'] },
    ]);

    expect(results[0]).toMatchObject({
      added_on: '2021-02-09',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2023-11-19', issns: ['2220-2234'], title: 'Ciencia Médica' }],
    });
    expect(results[1]).toMatchObject({
      journal: { title: 'Recherches en didactique des langues et des cultures' },
      matched_by: 'title',
      status: 'listed',
      title_matches: true,
    });
    expect(results[2]).toMatchObject({
      journal: {
        title:
          'Eskişehir Teknik Üniversitesi Bilim ve Teknoloji Dergisi C - Yaşam Bilimleri ve Biyoteknoloji',
      },
      matched_by: 'title',
      status: 'listed',
      title_matches: true,
      withdrawals: [
        {
          date: '2024-02-18',
          issns: ['2667-4203'],
          title:
            'Anadolu University Journal of Science and Technology - C Life Sciences and Biotechnology',
        },
      ],
    });
    expect(results[3]).toMatchObject({
      added_on: '2023-12-05',
      matched_by: 'title',
      status: 'removed_no_reason',
    });
    expect(results[3]).not.toHaveProperty('withdrawals');
    expect(results[4]).toMatchObject({
      added_on: '2019-05-14',
      matched_by: 'issn',
      status: 'withdrawn',
      withdrawals: [{ date: '2019-09-17', issns: ['2409-7543'], title: 'Security issue' }],
    });
  });

  it('#38: title-only lookup catches unsuperseded cross-title withdrawal and ignores cross-title re-added superseded ones', async () => {
    serve({
      added: [
        ['Security issues', '2409-7543', '14-May-2019'],
        ['Readded Elsewhere', FIRST, '14-May-2019'],
        ['Readded Elsewhere Alt', FIRST, '10-January-2020'],
        ['Same Day Case', SECOND, '1-January-2019'],
        ['Same Day Case Alt', SECOND, '1-June-2020'],
      ],
      withdrawn: [
        [
          'Security issue',
          '2409-7543',
          '17-September-2019',
          'Journal not adhering to Best practice',
        ],
        ['Readded Elsewhere Alt', FIRST, '17-September-2019', 'Ceased publishing'],
        ['Same Day Case Alt', SECOND, '1-June-2020', 'Ceased publishing'],
      ],
    });

    const { results } = await check([
      { title: 'Security issues' },
      { title: 'Readded Elsewhere' },
      { title: 'Same Day Case' },
    ]);

    expect(results[0]).toMatchObject({
      added_on: '2019-05-14',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        {
          date: '2019-09-17',
          issns: ['2409-7543'],
          reason: 'Journal not adhering to Best practice',
          title: 'Security issue',
        },
      ],
    });
    expect(results[0]?.guidance).toContain('logged under another title for a shared ISSN');
    // Superseded by a later cross-title addition: not pulled into withdrawals, added_on reflects latest addition.
    expect(results[1]).toMatchObject({
      added_on: '2020-01-10',
      matched_by: 'title',
      status: 'removed_no_reason',
    });
    expect(results[1]).not.toHaveProperty('withdrawals');
    // Same-day cross-title addition does not supersede the cross-title withdrawal.
    expect(results[2]).toMatchObject({
      added_on: '2020-06-01',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2020-06-01', issns: [SECOND], title: 'Same Day Case Alt' }],
    });
  });

  it('#38: resolves genuine row-12 multi-journal collisions with matched-title precedence and handles blank-title withdrawals', async () => {
    serve({
      added: [
        ['Revista de Humanidades', '2452-445X', '20-April-2026'],
        ['Revista de Humanidades', '1130-5029', '11-September-2014'],
        ['Ankara Üniversitesi Tıp Fakültesi Mecmuas', '1307-5608', '28-February-2025'],
        ['Ankara Üniversitesi Tıp Fakültesi Mecmuas', '0365-8104', '19-July-2019'],
        ['Blank Title Single', '1444-3775', '10-January-2020'],
        ['Blank Title Collision', THIRD, '10-January-2020'],
        ['Blank Title Collision', FOURTH, '1-January-2021'],
      ],
      journalFile: [
        {
          'Added on Date': '2026-04-20T06:44:20Z',
          'Journal EISSN (online version)': '2452-445X',
          'Journal ISSN (print version)': '0717-0491',
          'Journal title': 'Revista de Humanidades',
          'Journal URL': 'https://revistahumanidades.unab.cl/',
          Publisher: 'Universidad Andrés Bello',
        },
      ],
      listed: [
        listedJournal(
          'Revista de Humanidades',
          {
            eissn: '2452-445X',
            pissn: '0717-0491',
            publisher: { name: 'Universidad Andrés Bello' },
            ref: { journal: 'https://revistahumanidades.unab.cl/' },
          },
          '2026-04-20T06:44:20Z',
        ),
        listedJournal('Blank Title Collision', { eissn: FOURTH }, '2021-01-01T00:00:00Z'),
      ],
      withdrawn: [
        [
          'Revista de Humanidade',
          '1130-5029',
          '25-May-2025',
          'Journal not adhering to Best Practice',
        ],
        [
          'Ankara Üniversitesi Tıp Fakültesi Mecmuası',
          '1307-5608',
          '15-June-2026',
          'Journal not adhering to Best practice',
        ],
        [
          'Ankara Üniversitesi Tıp Fakültesi Mecmuas',
          '0365-8104',
          '7-June-2021',
          'Journal not adhering to Best practice',
        ],
        // 1444-3775 already has a verbatim blank-title withdrawal row in the sample withdrawn-current sheet.
        ['', THIRD, '16-May-2026', 'Ceased publishing'],
      ],
    });

    const { results } = await check([
      { title: 'Revista de Humanidades' },
      { title: 'Ankara Üniversitesi Tıp Fakültesi Mecmuas' },
      { title: 'Blank Title Single' },
      { title: 'Blank Title Collision' },
    ]);

    expect(results[0]).toMatchObject({
      candidates: [
        {
          added_on: '2026-04-20',
          homepage: 'https://revistahumanidades.unab.cl/',
          issns: ['0717-0491', '2452-445X'],
          listed_now: true,
          publisher: 'Universidad Andrés Bello',
          title: 'Revista de Humanidades',
        },
        {
          added_on: '2014-09-11',
          issns: ['1130-5029'],
          listed_now: false,
          title: 'Revista de Humanidade',
          withdrawn_on: '2025-05-25',
        },
      ],
      status: 'ambiguous',
    });

    expect(results[1]).toMatchObject({
      candidates: [
        {
          added_on: '2025-02-28',
          issns: ['1307-5608'],
          listed_now: false,
          title: 'Ankara Üniversitesi Tıp Fakültesi Mecmuası',
          withdrawn_on: '2026-06-15',
        },
        {
          added_on: '2019-07-19',
          issns: ['0365-8104'],
          listed_now: false,
          title: 'Ankara Üniversitesi Tıp Fakültesi Mecmuas',
          withdrawn_on: '2021-06-07',
        },
      ],
      status: 'ambiguous',
    });

    expect(results[2]).toMatchObject({
      added_on: '2020-01-10',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        {
          date: '2026-05-16',
          issns: ['1444-3775'],
          reason:
            'Journal has transferred to a new publisher that has not registered with us earlier and/or does not have journals indexed in DOAJ',
        },
      ],
    });
    expect(results[2]?.withdrawals?.[0]).not.toHaveProperty('title');
    expect(results[2]?.guidance).not.toContain('another title');

    expect(results[3]).toMatchObject({
      candidates: [
        { issns: [FOURTH], listed_now: true, title: 'Blank Title Collision' },
        {
          added_on: '2020-01-10',
          issns: [THIRD],
          listed_now: false,
          title: 'Blank Title Collision',
          withdrawn_on: '2026-05-16',
        },
      ],
      status: 'ambiguous',
    });
  });

  it('#38: reaches predecessors, false claims, and live records through a second ISSN introduced by a cross-title withdrawal', async () => {
    const fifth = issnOf(510);
    const sixth = issnOf(511);
    const { asked } = serve({
      added: [
        ['Integrative Journal of Medical Sciences', FIRST, '27-March-2020'],
        ['Claimed Cross Title', THIRD, '1-January-2019'],
        ['Live Second Issn', fifth, '1-January-2018'],
      ],
      claims: [['Claimed Cross Title', FOURTH]],
      listed: [
        listedJournal(
          'Successor Medical Journal',
          { eissn: issnOf(520), replaces: [SECOND] },
          '2022-01-01T00:00:00Z',
        ),
        listedJournal('Renamed Live Journal', { eissn: sixth }, '2022-05-01T00:00:00Z'),
      ],
      withdrawn: [
        [
          'Integrative Journal of Medical Sciences (old title: International Journal of Medicine and Surgery)',
          `${FIRST}, ${SECOND}`,
          '23-December-2020',
          'Journal not adhering to Best practice',
        ],
        ['Claimed Cross Title Old', `${THIRD}, ${FOURTH}`, '1-June-2020', 'Ceased publishing'],
        ['Live Second Issn Old', `${fifth}, ${sixth}`, '1-June-2019', 'Ceased publishing'],
      ],
    });

    const { results } = await check([
      { title: 'Integrative Journal of Medical Sciences' },
      { title: 'Claimed Cross Title' },
      { title: 'Live Second Issn' },
    ]);

    expect(asked('predecessors').flat()).toContain(SECOND);
    expect(results[0]).toMatchObject({
      added_on: '2020-03-27',
      journal: { title: 'Successor Medical Journal' },
      matched_by: 'predecessor_issn',
      status: 'continued',
      withdrawals: [{ date: '2020-12-23', issns: [FIRST, SECOND] }],
    });
    expect(results[1]).toMatchObject({
      added_on: '2019-01-01',
      false_claim: { issns: [FOURTH], matched_by: 'issn' },
      matched_by: 'title',
      status: 'withdrawn',
    });
    expect(results[2]).toMatchObject({
      journal: { title: 'Renamed Live Journal' },
      matched_by: 'title',
      status: 'listed',
      title_matches: false,
      withdrawals: [{ date: '2019-06-01', issns: [fifth, sixth] }],
    });
  });

  it('#38: handles unread added_log with snapshot-derived cross-title withdrawal and respects snapshot superseding date', async () => {
    const served = serve({
      journalFile: [
        {
          'Added on Date': '2020-01-01T00:00:00Z',
          'Journal EISSN (online version)': FIRST,
          'Journal title': 'Post Snapshot Withdrawn',
        },
        {
          'Added on Date': '2015-01-01T00:00:00Z',
          'Journal EISSN (online version)': SECOND,
          'Journal title': 'Pre Snapshot Withdrawn',
        },
      ],
      withdrawn: [
        ['Post Snapshot Withdrawn Alt', FIRST, '1-December-2026', 'Ceased publishing'],
        ['Pre Snapshot Withdrawn Alt', SECOND, '1-May-2016', 'Ceased publishing'],
      ],
    });
    served.files['added-current'] = refused;

    const { results } = await check([
      { title: 'Post Snapshot Withdrawn' },
      { title: 'Pre Snapshot Withdrawn' },
    ]);

    // Snapshot is 2026-11-21 < 2026-12-01, so cross-title withdrawal is unsuperseded even while added_log is unread.
    expect(results[0]).toMatchObject({
      added_on: '2020-01-01',
      matched_by: 'title',
      status: 'withdrawn',
      unchecked: ['added_log'],
      withdrawals: [{ date: '2026-12-01', issns: [FIRST], title: 'Post Snapshot Withdrawn Alt' }],
    });
    // Snapshot is 2026-11-21 > 2016-05-01, so cross-title withdrawal is superseded; unread added_log leaves undetermined.
    expect(results[1]).toMatchObject({
      added_on: '2015-01-01',
      status: 'undetermined',
      unchecked: ['added_log'],
    });
    expect(results[1]).not.toHaveProperty('withdrawals');
  });

  it('#38 fold-ins 38-S1 and 38-S2: surfaces cross-title added_on, supersedes same-title withdrawals on cross-title re-addition, and isolates unrelated ISSNs', async () => {
    const fifth = issnOf(530);
    const sixth = issnOf(531);
    serve({
      added: [
        ['DiLEF', '2785-7980', '8-May-2023'],
        ['Ankara Üniversitesi Tıp Fakültesi Mecmuas', '1307-5608', '28-February-2025'],
        ['Research in Arabic Language', '2322-4649', '25-November-2016'],
        ['Edukasi: Jurnal Pendidikan Islam', '2407-3717', '5-December-2023'],
        ['Old Readded Title', '2340-9711', '7-November-2014'],
        ['New Readded Title', '2340-9711', '22-April-2020'],
        ['Teme', '0353-7919', '27-August-2017'],
        ['Isolated Title', FIRST, '1-January-2018'],
        ['Unrelated Other Spelling', FIRST, '1-January-2025'],
        ['Isolated Withdrawn Old', SECOND, '1-January-2019'],
        ['Same Day Readded Alt', fifth, '1-June-2020'],
        ['Recherches en didactique des langues et des cultures', sixth, '3-April-2017'],
      ],
      listed: [
        listedJournal(
          'Recherches en didactique des langues et des cultures',
          { eissn: '2606-2534', replaces: [sixth] },
          '2017-04-03T15:36:43Z',
        ),
      ],
      withdrawn: [
        [
          'DiLEF: Rivista digitale del Dipartimento di Lettere e Filosofia',
          '2785-7980',
          '30-October-2026',
          'Journal not adhering to Best practice',
        ],
        [
          'Ankara Üniversitesi Tıp Fakültesi Mecmuası',
          '1307-5608',
          '15-June-2026',
          'Journal not adhering to Best practice',
        ],
        [
          'Research in Arabic Language and Literature',
          '2322-4649, 2008-6466',
          '9-May-2016',
          'the publisher failed to submit a valid reapplication within the given time frame',
        ],
        ['Edukasi', '2407-3717', '22-July-2021', 'Journal not adhering to Best practice'],
        ['Old Readded Title', '2340-9711', '5-December-2019', 'Website URL no longer works'],
        [
          'TEME : Časopis za Društvene Nauke',
          '0353-7919, 1820-7804',
          '9-May-2016',
          'the publisher failed to submit a valid reapplication within the given time frame',
        ],
        ['Teme', '0353-7919', '10-April-2025', 'Journal not adhering to Best Practice'],
        ['Isolated Title', SECOND, '1-June-2024', 'Ceased publishing'],
        ['Same Day Readded', fifth, '1-June-2020', 'Ceased publishing'],
        [
          "Recherches en Didactique des Langues et Cultures : les Cahiers de l'acedle",
          sixth,
          '9-May-2016',
          'the publisher failed to submit a valid reapplication within the given time frame',
        ],
      ],
    });

    const { results } = await check([
      { title: 'DiLEF: Rivista digitale del Dipartimento di Lettere e Filosofia' },
      { title: 'Ankara Üniversitesi Tıp Fakültesi Mecmuası' },
      { title: 'Research in Arabic Language and Literature' },
      { issns: ['2322-4649'] },
      { title: 'Edukasi' },
      { title: 'Old Readded Title' },
      { title: 'TEME : Časopis za Društvene Nauke' },
      { title: 'Isolated Title' },
      { title: 'Same Day Readded' },
      { title: "Recherches en Didactique des Langues et Cultures : les Cahiers de l'acedle" },
    ]);

    // 38-S1: withdrawn title gets cross-title added_on
    expect(results[0]).toMatchObject({
      added_on: '2023-05-08',
      matched_by: 'title',
      status: 'withdrawn',
    });
    expect(results[1]).toMatchObject({
      added_on: '2025-02-28',
      matched_by: 'title',
      status: 'withdrawn',
    });

    // 38-S2: same-title withdrawal superseded by cross-title re-addition matches ISSN lookup
    expect(results[2]).toMatchObject({
      added_on: '2016-11-25',
      matched_by: 'title',
      status: 'removed_no_reason',
      withdrawals: [{ date: '2016-05-09', issns: ['2322-4649', '2008-6466'] }],
    });
    expect(results[3]).toMatchObject({
      added_on: '2016-11-25',
      matched_by: 'issn',
      status: 'removed_no_reason',
    });
    expect(results[4]).toMatchObject({
      added_on: '2023-12-05',
      matched_by: 'title',
      status: 'removed_no_reason',
      withdrawals: [{ date: '2021-07-22', issns: ['2407-3717'] }],
    });
    // 38-S2 with older same-title added_on: must show the superseding 2020-04-22 date, not stale 2014-11-07
    expect(results[5]).toMatchObject({
      added_on: '2020-04-22',
      matched_by: 'title',
      status: 'removed_no_reason',
      withdrawals: [{ date: '2019-12-05', issns: ['2340-9711'] }],
    });
    // #38 + 38-S2 combined: re-added cross-title then withdrawn again cross-title stays withdrawn with newest withdrawal
    expect(results[6]).toMatchObject({
      added_on: '2017-08-27',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        { date: '2025-04-10', issns: ['0353-7919'], title: 'Teme' },
        {
          date: '2016-05-09',
          issns: ['0353-7919', '1820-7804'],
          title: 'TEME : Časopis za Društvene Nauke',
        },
      ],
    });
    // Isolation: unrelated FIRST's cross-title 2025-01-01 addition must not bleed onto SECOND's 2024-06-01 withdrawal,
    // and forTitle's own 2018-01-01 added_on stays ahead of cross-title additions on an unsuperseded same-title withdrawal
    expect(results[7]).toMatchObject({
      added_on: '2018-01-01',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2024-06-01', issns: [SECOND] }],
    });
    // Boundary: same-day cross-title addition does not supersede same-title withdrawal
    expect(results[8]).toMatchObject({
      added_on: '2020-06-01',
      matched_by: 'title',
      status: 'withdrawn',
    });
    // 38-S1 on row 14 continued: gets cross-title added_on
    expect(results[9]).toMatchObject({
      added_on: '2017-04-03',
      journal: { title: 'Recherches en didactique des langues et des cultures' },
      matched_by: 'predecessor_issn',
      status: 'continued',
    });
  });

  it('excludes cross-title withdrawal superseded via a second ISSN bridged through an earlier addition', async () => {
    const print = issnOf(540);
    const elec = issnOf(541);
    serve({
      added: [
        // Bridges print and elec under the queried title
        ['Bridged Review', `${print} ${elec}`, '1-March-2016'],
        // Later re-addition names only elec under a new title
        ['Bridged Review International', elec, '10-June-2021'],
      ],
      withdrawn: [
        // Earlier cross-title withdrawal names only print
        ['Bridged Rev', print, '9-May-2019', 'Journal not adhering to Best practice'],
      ],
    });

    const { results } = await check([{ title: 'Bridged Review' }]);
    expect(results[0]).toMatchObject({
      added_on: '2021-06-10',
      matched_by: 'title',
      status: 'removed_no_reason',
    });
    expect(results[0]).not.toHaveProperty('withdrawals');
  });

  it('surfaces post-readdition withdrawals under a re-added title and other ISSN while ignoring older, live, superseded, or ambiguous ones', async () => {
    const ritaPrint = '2340-9711';
    const ritaElec = '2386-7027';
    const qadPrint = '2313-3635';
    const qadElec = '1991-7791';
    const argPrint = '2176-9575';
    const argOther = '1787-3606';
    const liveReaddedP = issnOf(550);
    const liveReaddedE = issnOf(551);
    const supReaddedP = issnOf(552);
    const supReaddedE = issnOf(553);
    const ambP = issnOf(554);
    const ambE1 = issnOf(555);
    const ambE2 = issnOf(556);
    serve({
      added: [
        // Real DOAJ rita_ shape: withdrawn under rita_ (print), re-added under full title (print), withdrawn under full title (elec)
        ['rita_', ritaPrint, '7-November-2014'],
        ['Revista Indexada de Textos Académicos', ritaPrint, '22-April-2020'],
        // Real DOAJ AlQadissiya shape: added-only under T1 (print), re-added under T2 (print), withdrawn under T2 (elec)
        [
          'AlQadissiya Magazine for the Sciences of Physical Education',
          qadPrint,
          '11-February-2016',
        ],
        ['Al-Qadisiya Journal Science of Physical Education', qadPrint, '25-August-2017'],
        // Real DOAJ Argumentum shape: withdrawn under T1 (print), re-added under T2 (print), unrelated T2 withdrawal is OLDER than re-addition
        ['Argumentum', argPrint, '21-April-2018'],
        // Re-added title's other ISSN is currently listed LIVE in DOAJ (not withdrawn)
        ['Live Readded New', liveReaddedP, '1-June-2020'],
        // Re-added title's other ISSN withdrawal was itself superseded by a later addition
        ['Superseded Readded New', supReaddedP, '1-June-2020'],
        ['Superseded Readded New', supReaddedE, '1-January-2024'],
        // Ambiguous: two distinct journals share the re-added title and were both withdrawn after re-addition
        ['Shared Readded Title', ambP, '1-June-2020'],
      ],
      listed: [listedJournal('Live Readded New', { eissn: liveReaddedE }, '2025-01-10T00:00:00Z')],
      withdrawn: [
        ['rita_', ritaPrint, '5-December-2019', 'Website URL no longer works'],
        [
          'Revista Indexada de Textos Académicos',
          ritaElec,
          '20-January-2025',
          'Website URL no longer works',
        ],
        [
          'Al-Qadisiya Journal Science of Physical Education',
          qadElec,
          '12-May-2020',
          'Ceased publishing',
        ],
        [
          'Argumentum (Vitória)',
          argPrint,
          '9-May-2016',
          'the publisher failed to submit a valid reapplication within the given time frame',
        ],
        [
          'Argumentum',
          argOther,
          '9-May-2016',
          'the publisher failed to submit a valid reapplication within the given time frame',
        ],
        ['Live Readded Old', liveReaddedP, '1-May-2019', 'Ceased publishing'],
        ['Live Readded New', liveReaddedE, '1-May-2022', 'Ceased publishing'],
        ['Superseded Readded Old', supReaddedP, '1-May-2019', 'Ceased publishing'],
        ['Superseded Readded New', supReaddedE, '1-May-2022', 'Ceased publishing'],
        ['Ambiguous Readded Old', ambP, '1-May-2019', 'Ceased publishing'],
        ['Shared Readded Title', ambE1, '1-May-2022', 'Ceased publishing'],
        ['Shared Readded Title', ambE2, '1-June-2023', 'Journal not adhering to Best practice'],
      ],
    });

    const { results } = await check([
      { title: 'rita_' },
      { issns: [ritaPrint] },
      { title: 'AlQadissiya Magazine for the Sciences of Physical Education' },
      { issns: [qadPrint] },
      { title: 'Argumentum (Vitória)' },
      { title: 'Live Readded Old' },
      { title: 'Superseded Readded Old' },
      { title: 'Ambiguous Readded Old' },
    ]);

    // rita_ title-only matches ISSN lookup: withdrawn with 2025-01-20 newest withdrawal and 2020-04-22 added_on
    expect(results[0]).toMatchObject({
      added_on: '2020-04-22',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        {
          date: '2025-01-20',
          issns: [ritaElec],
          reason: 'Website URL no longer works',
          title: 'Revista Indexada de Textos Académicos',
        },
        {
          date: '2019-12-05',
          issns: [ritaPrint],
          reason: 'Website URL no longer works',
          title: 'rita_',
        },
      ],
    });
    expect(results[1]).toMatchObject({
      added_on: '2020-04-22',
      status: 'withdrawn',
      withdrawals: [
        { date: '2025-01-20', issns: [ritaElec] },
        { date: '2019-12-05', issns: [ritaPrint] },
      ],
    });

    // AlQadissiya added-only + cross-title re-addition -> withdrawal under other ISSN matches ISSN lookup
    expect(results[2]).toMatchObject({
      added_on: '2017-08-25',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        {
          date: '2020-05-12',
          issns: [qadElec],
          reason: 'Ceased publishing',
          title: 'Al-Qadisiya Journal Science of Physical Education',
        },
      ],
    });
    expect(results[3]).toMatchObject({
      added_on: '2017-08-25',
      status: 'withdrawn',
      withdrawals: [{ date: '2020-05-12', issns: [qadElec] }],
    });

    // Negative sides: older withdrawal, live other ISSN, superseded other ISSN, and ambiguous multi-journal re-added title
    expect(results[4]).toMatchObject({ added_on: '2018-04-21', status: 'removed_no_reason' });
    expect(results[5]).toMatchObject({ added_on: '2020-06-01', status: 'removed_no_reason' });
    expect(results[6]).toMatchObject({ added_on: '2020-06-01', status: 'removed_no_reason' });
    expect(results[7]).toMatchObject({ added_on: '2020-06-01', status: 'removed_no_reason' });
  });
});

describe('#43: title-only own withdrawal precedence, added_on protection, and cross-title guidance', () => {
  it('keeps unsuperseded own withdrawals ahead of mistyped-ISSN cross-title rows and preserves forTitle added_on', async () => {
    serve({
      added: [
        ['Canadian Journal of Biotechnology', '2560-8304', '20-December-2017'],
        ['Journal of Project Management', '2371-8374', '20-December-2017'],
        ['Journal of large-scale research facilities JLSRF', '2412-8260', '3-April-2017'],
        ['Aturá', '2447-4266', '20-December-2017'],
        ['Revista Observatório', '2447-4266', '26-February-2016'],
        ['Journal of Computational Physics: X', '2590-0552', '30-May-2019'],
        ['Results in Geophysical Sciences', '2666-8289', '12-April-2021'],
        [
          'Revista de Direitos Sociais, Seguridade e Previdência Social',
          '2525-9857',
          '10-October-2017',
        ],
        [
          'Revista do Direito do Trabalho e Meio Ambiente do Trabalho',
          '2525-9857',
          '11-October-2017',
        ],
        [
          'Grenze International Journal of Engineering and Technology',
          '2502-7131',
          '15-December-2016',
        ],
      ],
      withdrawn: [
        [
          'Journal of Project Management',
          '2371-8374',
          '26-November-2026',
          'Journal not adhering to Best practice',
        ],
        ['Canadian Journal of Biotechnology', '2371-8374', '13-March-2025', 'Ceased publishing'],
        [
          'Journal of large-scale research facilities JLSRF',
          '2364-091X',
          '17-April-2025',
          'Journal not adhering to Best Practice',
        ],
        [
          'Journal für Mineralstoffwechsel & Muskuloskelettale Erkrankungen',
          '2412-8260',
          '20-April-2021',
          'Journal is no longer Open Access',
        ],
        ['Aturá', '2526-8031', '9-January-2026', 'Ceased publishing'],
        [
          'Revista Observatório',
          '2447-4266',
          '5-May-2024',
          'Journal not adhering to Best practice',
        ],
        ['Journal of Computational Physics: X', '2666-8289', '10-April-2024', 'Ceased publishing'],
        ['Results in Geophysical Sciences', '2666-8289', '10-April-2024', 'Ceased publishing'],
        [
          'Revista de Direitos Sociais, Seguridade e Previdência Social',
          '2525-9857',
          '18-November-2025',
          'Journal not adhering to Best practice',
        ],
        [
          'CESS (Journal of Computer Engineering, System and Science)',
          '2502-7131',
          '17-February-2022',
          'Journal not adhering to Best practice',
        ],
      ],
    });

    const { results } = await check([
      { title: 'Canadian Journal of Biotechnology' },
      { title: 'Journal of Project Management' },
      { title: 'Journal of large-scale research facilities JLSRF' },
      { title: 'Aturá' },
      { title: 'Journal of Computational Physics: X' },
      { title: 'Revista Observatório' },
      { title: 'Revista de Direitos Sociais, Seguridade e Previdência Social' },
      { title: 'Grenze International Journal of Engineering and Technology' },
    ]);

    expect(results[0]).toMatchObject({
      added_on: '2017-12-20',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        {
          date: '2025-03-13',
          issns: ['2371-8374'],
          reason: 'Ceased publishing',
          title: 'Canadian Journal of Biotechnology',
        },
      ],
    });
    expect(results[0]?.withdrawals).toHaveLength(1);
    expect(results[0]?.guidance).not.toContain('another title');

    expect(results[1]).toMatchObject({
      added_on: '2017-12-20',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        {
          date: '2026-11-26',
          issns: ['2371-8374'],
          reason: 'Journal not adhering to Best practice',
          title: 'Journal of Project Management',
        },
      ],
    });
    expect(results[1]?.withdrawals).toHaveLength(1);

    expect(results[2]).toMatchObject({
      added_on: '2017-04-03',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2025-04-17', issns: ['2364-091X'] }],
    });
    expect(results[2]).not.toHaveProperty('candidates');

    expect(results[3]).toMatchObject({
      added_on: '2017-12-20',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2026-01-09', issns: ['2526-8031'] }],
    });
    expect(results[3]).not.toHaveProperty('candidates');

    expect(results[4]).toMatchObject({
      added_on: '2019-05-30',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        { date: '2024-04-10', issns: ['2666-8289'], title: 'Journal of Computational Physics: X' },
      ],
    });
    expect(results[4]?.withdrawals).toHaveLength(1);

    expect(results[5]).toMatchObject({
      added_on: '2016-02-26',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2024-05-05', issns: ['2447-4266'], title: 'Revista Observatório' }],
    });
    expect(results[5]?.withdrawals).toHaveLength(1);

    expect(results[6]).toMatchObject({
      added_on: '2017-10-10',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [{ date: '2025-11-18', issns: ['2525-9857'] }],
    });

    expect(results[7]).toMatchObject({
      added_on: '2016-12-15',
      matched_by: 'title',
      status: 'withdrawn',
      withdrawals: [
        {
          date: '2022-02-17',
          issns: ['2502-7131'],
          title: 'CESS (Journal of Computer Engineering, System and Science)',
        },
      ],
    });
    expect(results[7]?.guidance).toContain('logged under another title for a shared ISSN');
    expect(results[7]?.guidance).toContain('Compare');
  });
});

describe('#49: reading ISSNs written inside a title', () => {
  it('resolves all five table inputs, echoes input verbatim, deduplicates live lookups without leaking guidance, and adds zero extra requests', async () => {
    const { asked } = serve({
      added: [['Journal of Project Management', '2371-8374', '20-December-2017']],
      journalFile: [
        {
          'Added on Date': '2012-11-01T00:00:00Z',
          'Journal EISSN (online version)': '2050-084X',
          'Journal title': 'eLife',
          Publisher: 'eLife Sciences Publications, Ltd',
        },
      ],
      listed: [
        listedJournal(
          'eLife',
          { eissn: '2050-084X', publisher: { name: 'eLife Sciences Publications, Ltd' } },
          '2012-11-01T00:00:00Z',
        ),
      ],
      withdrawn: [
        [
          'Journal of Project Management',
          '2371-8374',
          '26-November-2026',
          'Journal not adhering to Best practice',
        ],
      ],
    });

    const { results } = await check([
      { title: 'Journal of Project Management, ISSN 2371-8374' },
      { title: 'eLife 2050-084X' },
      { title: 'eLife (ISSN: 2050-084X)' },
      { title: 'Journal of Project Management, ISSN 2371-8366 (print), 2371-8374 (online)' },
      { title: 'eLife, ISSN 2050084X' },
      { issns: ['2050-084X'], title: 'eLife' },
    ]);

    expect(results[0]).toMatchObject({
      added_on: '2017-12-20',
      input: { title: 'Journal of Project Management, ISSN 2371-8374' },
      matched_by: 'issn',
      status: 'withdrawn',
      withdrawals: [{ date: '2026-11-26', issns: ['2371-8374'] }],
    });
    expect(results[0]?.guidance).toMatch(/^Read ISSN 2371-8374 from the title\. Read the reason/);

    for (const [idx, rawTitle] of [
      [1, 'eLife 2050-084X'],
      [2, 'eLife (ISSN: 2050-084X)'],
      [4, 'eLife, ISSN 2050084X'],
    ] as const) {
      expect(results[idx]).toMatchObject({
        guidance: 'Read ISSN 2050-084X from the title.',
        input: { title: rawTitle },
        journal: { title: 'eLife' },
        matched_by: 'issn',
        status: 'listed',
        title_matches: true,
      });
    }

    expect(results[3]).toMatchObject({
      added_on: '2017-12-20',
      input: {
        title: 'Journal of Project Management, ISSN 2371-8366 (print), 2371-8374 (online)',
      },
      matched_by: 'issn',
      status: 'withdrawn',
    });
    expect(results[3]?.guidance).toMatch(
      /^Read ISSNs 2371-8366 and 2371-8374 from the title\. Read the reason/,
    );

    // Deduplicated explicit-issns entry shares the live lookup without getting the extracted-ISSN guidance
    expect(results[5]).toMatchObject({
      input: { issns: ['2050-084X'], title: 'eLife' },
      journal: { title: 'eLife' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: true,
    });
    expect(results[5]).not.toHaveProperty('guidance');

    // All extracted + explicit ISSNs batch into ONE single live lookup request (zero extra requests)
    expect(asked('issns')).toHaveLength(1);
    expect(asked('issns')[0]).toEqual(['2371-8374', '2050-084X', '2371-8366']);
  });

  it('honors exact-match-first across all history sources, explicit issns, rising years, bad check digits, caps, empty titles, unlisted ISSNs, and unread snapshot', async () => {
    const capIssns = [0, 1, 2, 3, 4].map((offset) => issnOf(600 + offset));
    const { asked } = serve({
      added: [
        ['Signo', '1982-2014', '1-January-2016'],
        ['Exact Added 2025-2021', THIRD, '1-January-2017'],
      ],
      claims: [['Exact Claim 2025-2021', FOURTH]],
      journalFile: [
        {
          'Alternative title': 'Ebre 38: Revista Internacional de la Guerra Civil (1936-1939)',
          'Journal EISSN (online version)': '1885-2580',
          'Journal ISSN (print version)': '1696-2672',
          'Journal title': 'Ebre 38',
        },
        {
          'Journal EISSN (online version)': '2157-7129',
          'Journal title': 'ABO : Interactive Journal for Women in the Arts 1640-1830',
        },
        {
          'Alternative title': '1412-1247',
          'Journal EISSN (online version)': '2503-1759',
          'Journal title': 'Jurnal Pendidikan Teknik Mesin',
        },
        {
          'Journal EISSN (online version)': '2050-084X',
          'Journal title': 'eLife',
        },
      ],
      listed: [
        listedJournal('Ebre 38', {
          alternative_title: 'Ebre 38: Revista Internacional de la Guerra Civil (1936-1939)',
          eissn: '1885-2580',
          pissn: '1696-2672',
        }),
        listedJournal('ABO : Interactive Journal for Women in the Arts 1640-1830', {
          eissn: '2157-7129',
        }),
        listedJournal('Jurnal Pendidikan Teknik Mesin', {
          alternative_title: '1412-1247',
          eissn: '2503-1759',
        }),
        listedJournal('eLife', { eissn: '2050-084X' }),
        listedJournal('Signo', { eissn: '1982-2014' }),
      ],
      withdrawn: [['Exact Withdrawn 2025-2021', SECOND, '1-March-2024', 'Ceased publishing']],
    });

    const { results } = await check([
      { issns: ['1932-6203'], title: 'eLife, ISSN 2050-084X' },
      { title: 'Ebre 38: Revista Internacional de la Guerra Civil (1936-1939)' },
      { title: 'ABO : Interactive Journal for Women in the Arts 1640-1830' },
      { title: '1412-1247' },
      { title: 'Exact Added 2025-2021' },
      { title: 'Exact Withdrawn 2025-2021' },
      { title: 'Exact Claim 2025-2021' },
      { title: 'Fake Journal (1936-1939)' },
      { title: 'Fake Journal, ISSN 1932-6204' },
      { title: 'eLife 2050084X' },
      { title: 'Signo, ISSN 1982-2014' },
      { title: 'Signo, ISSN 0101-8604 (print), 1982-2014 (online)' },
      { title: 'PLoS ONE, ISSN 1932-6203, 1932-6204' },
      { title: 'PLoS ONE, e-ISSN 1932-6203 / p-ISSN 1932-6203' },
      { title: `Fake Journal, ISSN ${capIssns.join(', ')}` },
      {
        title: `Fake Dup Journal, ISSN ${capIssns[0]}, ${capIssns[0]}, ${capIssns[1]}, ${capIssns[2]}, ${capIssns[3]}`,
      },
      { title: '(ISSN 2050-084X)' },
      { title: 'ISSN 2050-084X.' },
      { title: '(ISSN 0028-0836)' },
      { title: 'Nature, ISSN 0028-0836' },
      { title: 'Fake Journal 2025-2021' },
      { title: 'PLoS ONE 2025-2021' },
    ]);

    // Explicit issns leaves title untouched
    expect(results[0]).toMatchObject({
      journal: { title: 'PLoS ONE' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: false,
    });
    expect(results[0]?.guidance).not.toContain('Read ISSN');

    // Exact titles on record stay matched by title (including snapshot, added, withdrawn, claims)
    expect(results[1]).toMatchObject({
      journal: { title: 'Ebre 38' },
      matched_by: 'title',
      status: 'listed',
    });
    expect(results[1]?.guidance).not.toContain('Read ISSN');
    expect(results[2]).toMatchObject({ matched_by: 'title', status: 'listed' });
    expect(results[3]).toMatchObject({
      journal: { title: 'Jurnal Pendidikan Teknik Mesin' },
      matched_by: 'title',
      status: 'listed',
    });
    expect(results[4]).toMatchObject({ matched_by: 'title', status: 'removed_no_reason' });
    expect(results[5]).toMatchObject({ matched_by: 'title', status: 'withdrawn' });
    expect(results[6]).toMatchObject({
      false_claim: { issns: [FOURTH], matched_by: 'title' },
      status: 'title_unmatched',
    });
    expect(results[6]?.guidance).not.toContain('Read ISSN');

    // Bare rising years, bad check digit, bare 8-digit stay titles with no invalid_issns
    for (const idx of [7, 8, 9] as const) {
      expect(results[idx]?.status).toBe('title_unmatched');
      expect(results[idx]).not.toHaveProperty('invalid_issns');
      expect(results[idx]?.guidance).not.toContain('Read ISSN');
    }

    // Labeled rising pair and labeled-list continuation extract
    expect(results[10]).toMatchObject({
      guidance: 'Read ISSN 1982-2014 from the title.',
      journal: { title: 'Signo' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: true,
    });
    expect(results[11]).toMatchObject({
      guidance: 'Read ISSNs 0101-8604 and 1982-2014 from the title.',
      journal: { title: 'Signo' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: true,
      unmatched_issns: ['0101-8604'],
    });

    // Mixed valid + invalid extracts only valid without invalid_issns
    expect(results[12]).toMatchObject({
      journal: { title: 'PLoS ONE' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: false,
    });
    expect(results[12]).not.toHaveProperty('invalid_issns');
    expect(results[12]?.guidance).toMatch(/^Read ISSN 1932-6203 from the title\./);

    // Duplicate ISSNs deduped and both stripped
    expect(results[13]).toMatchObject({
      guidance: 'Read ISSN 1932-6203 from the title.',
      journal: { title: 'PLoS ONE' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: true,
    });

    // 5+ distinct valid ISSNs capped at 4; duplicates deduped before capping
    expect(results[14]?.status).toBe('not_listed');
    expect(results[14]?.guidance).toMatch(
      new RegExp(
        `^Read ISSNs ${capIssns[0]}, ${capIssns[1]}, ${capIssns[2]}, and ${capIssns[3]} from the title\\.`,
      ),
    );
    expect(asked('issns').flat()).not.toContain(capIssns[4]);
    expect(results[15]?.status).toBe('not_listed');
    expect(results[15]?.guidance).toMatch(
      new RegExp(
        `^Read ISSNs ${capIssns[0]}, ${capIssns[1]}, ${capIssns[2]}, and ${capIssns[3]} from the title\\.`,
      ),
    );

    // Empty remaining title checks by ISSN alone (title_matches absent; unlisted gives no-title guidance)
    for (const idx of [16, 17] as const) {
      expect(results[idx]).toMatchObject({
        guidance: 'Read ISSN 2050-084X from the title.',
        journal: { title: 'eLife' },
        matched_by: 'issn',
        status: 'listed',
      });
      expect(results[idx]).not.toHaveProperty('title_matches');
    }
    expect(results[18]?.status).toBe('not_listed');
    expect(results[18]?.guidance).toContain('Read ISSN 0028-0836 from the title.');
    expect(results[18]?.guidance).toContain(
      'To rule out the other, call oajournals_check_journals with the title.',
    );

    // Unlisted extracted ISSNs follow decideByIssn
    expect(results[19]?.status).toBe('not_listed');
    expect(results[19]?.guidance).toMatch(/^Read ISSN 0028-0836 from the title\./);
    expect(results[20]?.status).toBe('not_listed');
    expect(results[20]?.guidance).toMatch(/^Read ISSN 2025-2021 from the title\./);
    expect(results[21]).toMatchObject({
      candidates: [{ issns: ['1932-6203'], listed_now: true, title: 'PLoS ONE' }],
      status: 'ambiguous',
    });
    expect(results[21]?.guidance).toMatch(/^Read ISSN 2025-2021 from the title\./);
  });

  it('defers title-only entries with embedded ISSNs as title_index_unavailable when journal_snapshot is unread', async () => {
    const { files: served } = serve({ listed: [listedJournal('eLife', { eissn: '2050-084X' })] });
    served['csv-link'] = refused;

    const report = await check([{ title: 'eLife, ISSN 2050-084X' }]);
    expect(report.results).toEqual([]);
    expect(report.deferred).toEqual([
      {
        input: { title: 'eLife, ISSN 2050-084X' },
        input_index: 0,
        reason: 'title_index_unavailable',
      },
    ]);
  });
});

describe('#44: historical sibling-ISSN withdrawal pairing and live-listing precedence', () => {
  it('resolves unlisted print ISSN 2371-8366 (alone and with title) to withdrawn via archived sibling 2371-8374 without attaching mistyped titles', async () => {
    serve({
      added: [['Journal of Project Management', '2371-8374', '20-December-2017']],
      withdrawn: [
        [
          'Journal of Project Management',
          '2371-8374',
          '26-November-2026',
          'Journal not adhering to Best practice',
        ],
        ['Canadian Journal of Biotechnology', '2371-8374', '13-March-2025', 'Ceased publishing'],
      ],
    });

    const { results } = await check([
      { issns: ['2371-8366'] },
      { issns: ['2371-8366'], title: 'Journal of Project Management' },
    ]);

    for (const result of results) {
      expect(result).toMatchObject({
        added_on: '2017-12-20',
        matched_by: 'issn',
        status: 'withdrawn',
        withdrawals: [
          {
            date: '2026-11-26',
            issns: ['2371-8374'],
            reason: 'Journal not adhering to Best practice',
            title: 'Journal of Project Management',
          },
        ],
      });
      expect(result.withdrawals).toHaveLength(1);
      expect(result.guidance).toContain('2371-8374');
      expect(result.guidance).toContain('2371-8366');
      expect(result.guidance).toContain('historical journal file');
    }
  });

  it('prefers a live listing on an archived sibling ISSN over a historical withdrawal', async () => {
    serve({
      added: [['Journal of Project Management', '2371-8374', '20-December-2017']],
      listed: [listedJournal('Journal of Project Management', { eissn: '2371-8374' })],
      withdrawn: [
        [
          'Journal of Project Management',
          '2371-8374',
          '26-November-2026',
          'Journal not adhering to Best practice',
        ],
      ],
    });

    const { results } = await check([
      { issns: ['2371-8366'] },
      { issns: ['2371-8366'], title: 'Journal of Project Management' },
    ]);

    for (const result of results) {
      expect(result).toMatchObject({
        candidates: [
          { issns: ['2371-8374'], listed_now: true, title: 'Journal of Project Management' },
        ],
        status: 'ambiguous',
      });
    }
    expect(results[0]?.guidance).toContain('2371-8366');
    expect(results[0]?.guidance).toContain('2371-8374');
  });

  it('never attaches a mistyped-ISSN withdrawal on a sibling ISSN when the archived title does not match', async () => {
    serve({
      withdrawn: [
        ['Canadian Journal of Biotechnology', '2371-8374', '13-March-2025', 'Ceased publishing'],
      ],
    });

    const result = await checkOne({ issns: ['2371-8366'] });
    expect(result.status).toBe('not_listed');
    expect(result).not.toHaveProperty('withdrawals');
  });

  it('adds zero historical sibling ISSNs to Stage 3 for journals already present in the live journal snapshot', async () => {
    const { asked } = serve({
      journalFile: [
        {
          // Snapshot holds only print ISSN 2371-8366 while the historical archive pairs it with 2371-8374.
          'Journal ISSN (print version)': '2371-8366',
          'Journal title': 'Journal of Project Management',
        },
      ],
      listed: [listedJournal('Journal of Project Management', { pissn: '2371-8366' })],
    });

    const result = await checkOne({ issns: ['2371-8366'] });
    expect(result.status).toBe('listed');
    expect(asked('issns')).toEqual([['2371-8366']]);
  });

  it('composes #49 embedded-ISSN extraction with #44 historical sibling-ISSN withdrawal pairing', async () => {
    serve({
      added: [['Journal of Project Management', '2371-8374', '20-December-2017']],
      withdrawn: [
        [
          'Journal of Project Management',
          '2371-8374',
          '26-November-2026',
          'Journal not adhering to Best practice',
        ],
        ['Canadian Journal of Biotechnology', '2371-8374', '13-March-2025', 'Ceased publishing'],
      ],
    });

    const result = await checkOne({ title: 'Journal of Project Management, ISSN 2371-8366' });
    expect(result).toMatchObject({
      added_on: '2017-12-20',
      matched_by: 'issn',
      status: 'withdrawn',
      withdrawals: [
        { date: '2026-11-26', issns: ['2371-8374'], title: 'Journal of Project Management' },
      ],
    });
    expect(result.withdrawals).toHaveLength(1);
    expect(result.guidance).toMatch(/^Read ISSN 2371-8366 from the title\./);
    expect(result.guidance).toContain('2371-8374');
    expect(result.guidance).toContain('historical journal file');
  });

  it('supports injecting a fixture archive via FileStoreOptions, skips superseded sibling withdrawals, and defers when sibling live lookup fails', async () => {
    const fixtureArchive = createHistoricalJournalsArchive(
      [
        {
          asOf: '2026-01-01',
          country: 'Canada',
          issns: [FIRST, SECOND],
          publisher: 'Fixture Press',
          subjects: ['Social Sciences: Commerce: Business'],
          title: 'Fixture Paired Journal',
        },
        {
          asOf: '2026-01-01',
          issns: [THIRD, FOURTH],
          title: 'Superseded Paired Journal',
        },
      ],
      { asOf: '2026-01-01' },
    );
    files.dispose();
    files = createFileStore({
      fetch: globalThis.fetch,
      historicalJournals: fixtureArchive,
      leastJournals: 1,
      now: clock.now,
    });

    const { live } = serve({
      added: [
        ['Fixture Paired Journal', SECOND, '1-January-2018'],
        ['Superseded Paired Journal', FOURTH, '1-June-2022'],
      ],
      withdrawn: [
        ['Fixture Paired Journal', SECOND, '5-March-2026', 'Ceased publishing'],
        ['Unrelated Mistyped Title', SECOND, '1-April-2025', 'Website URL no longer works'],
        ['Superseded Paired Journal', FOURTH, '1-March-2020', 'Ceased publishing'],
      ],
    });

    const { results } = await check([{ issns: [FIRST] }, { issns: [THIRD] }]);
    expect(results[0]).toMatchObject({
      added_on: '2018-01-01',
      matched_by: 'issn',
      status: 'withdrawn',
      withdrawals: [{ date: '2026-03-05', issns: [SECOND], title: 'Fixture Paired Journal' }],
    });
    expect(results[0]?.withdrawals).toHaveLength(1);
    expect(results[0]?.guidance).toContain(SECOND);
    expect(results[0]?.guidance).toContain(FIRST);
    // Re-added in 2022 after 2020 withdrawal -> not falsely withdrawn
    expect(results[1]?.status).toBe('not_listed');
    expect(results[1]).not.toHaveProperty('withdrawals');

    // If Stage 3 cannot read the sibling ISSN (in a later chunk), defer instead of returning a false withdrawal.
    const filler: CheckEntry[] = Array.from({ length: 70 }, (_, entry) => ({
      issns: [0, 1, 2, 3].map((i) => issnOf(2_000 + entry * 4 + i)),
    }));
    const baseIssns = live.issns;
    live.issns = (request) => {
      const { issns } = readLookup(request);
      return issns.includes(SECOND) ? refused(request) : baseIssns(request);
    };
    const report = await check([{ issns: [FIRST] }, ...filler]);
    expect(report.deferred).toContainEqual({
      input: { issns: [FIRST] },
      input_index: 0,
      reason: 'deadline',
    });
    expect(report.results.some(({ input_index }) => input_index === 0)).toBe(false);
  });

  it('distinguishes extraPaired-only, sameTitle-only, and mixed multi-input live pairings on rows 5 and 6', async () => {
    const fixtureArchive = createHistoricalJournalsArchive(
      [
        {
          asOf: '2026-10-27',
          issns: [FIRST, THIRD],
          title: 'Same Title Historical',
        },
        {
          asOf: '2026-10-27',
          issns: [SECOND, FOURTH],
          title: 'Old Historical Name',
        },
      ],
      { asOf: '2026-10-27' },
    );
    files.dispose();
    files = createFileStore({
      fetch: globalThis.fetch,
      historicalJournals: fixtureArchive,
      leastJournals: 1,
      now: clock.now,
    });

    serve({
      journalFile: [
        { 'Journal EISSN (online version)': THIRD, 'Journal title': 'Same Title Historical' },
        { 'Journal EISSN (online version)': FOURTH, 'Journal title': 'Renamed Live Journal' },
      ],
      listed: [
        listedJournal('Same Title Historical', { eissn: THIRD }),
        listedJournal('Renamed Live Journal', { eissn: FOURTH }),
      ],
      withdrawn: [
        ['Same Title Historical', FIRST, '1-March-2025', 'Ceased publishing'],
        ['Old Historical Name', SECOND, '1-March-2025', 'Ceased publishing'],
      ],
    });

    const { results } = await check([
      // Row 5 sameTitle-only (paired.live repeats sameTitle): keeps exact v0.2.1 wording
      { issns: [FIRST] },
      // Row 5 extraPaired-only (different title, sameTitle empty): historical-pairing guidance only
      { issns: [SECOND] },
      // Row 5 mixed multi-input: FIRST->THIRD is in sameTitle, only SECOND->FOURTH is extraPaired
      { issns: [FIRST, SECOND] },
      // Row 6 mixed multi-input: title matches Same Title Historical (THIRD), SECOND->FOURTH is extraPaired
      { issns: [SECOND], title: 'Same Title Historical' },
    ]);

    expect(results[0]).toMatchObject({
      candidates: [{ issns: [THIRD], listed_now: true, title: 'Same Title Historical' }],
      status: 'withdrawn',
    });
    expect(results[0]?.guidance).toContain(
      'A journal with the same title is listed now under other ISSNs. Compare publisher and ISSNs in candidates before reporting this one as withdrawn.',
    );
    expect(results[0]?.guidance).not.toContain('historical journal file');

    expect(results[1]).toMatchObject({
      candidates: [{ issns: [FOURTH], listed_now: true, title: 'Renamed Live Journal' }],
      status: 'withdrawn',
    });
    expect(results[1]?.guidance).not.toContain('A journal with the same title');
    expect(results[1]?.guidance).toContain(
      `DOAJ's historical journal file pairs ${SECOND} with ${FOURTH}, which is listed now in candidates. Compare title, publisher, and ISSNs before reporting this one as withdrawn.`,
    );

    expect(results[2]).toMatchObject({
      candidates: [
        { issns: [THIRD], listed_now: true, title: 'Same Title Historical' },
        { issns: [FOURTH], listed_now: true, title: 'Renamed Live Journal' },
      ],
      status: 'withdrawn',
    });
    expect(results[2]?.guidance).toContain(
      `A journal with the same title is listed now under other ISSNs, and DOAJ's historical journal file also pairs ${SECOND} with ${FOURTH}, which is listed now in candidates. Compare title, publisher, and ISSNs before reporting this one as withdrawn.`,
    );
    expect(results[2]?.guidance).not.toContain(FIRST);
    expect(results[2]?.guidance).not.toContain(THIRD);

    expect(results[3]).toMatchObject({
      candidates: [
        { issns: [THIRD], listed_now: true, title: 'Same Title Historical' },
        { issns: [FOURTH], listed_now: true, title: 'Renamed Live Journal' },
      ],
      status: 'withdrawn',
    });
  });

  it('surfaces extraPaired historical pairing on row 6 (title_listed_elsewhere) for multi-input queries', async () => {
    const fixtureArchive = createHistoricalJournalsArchive(
      [
        { asOf: '2026-10-27', issns: [FIRST, THIRD], title: 'Same Title Historical' },
        { asOf: '2026-10-27', issns: [SECOND, FOURTH], title: 'Old Historical Name' },
      ],
      { asOf: '2026-10-27' },
    );
    files.dispose();
    files = createFileStore({
      fetch: globalThis.fetch,
      historicalJournals: fixtureArchive,
      leastJournals: 1,
      now: clock.now,
    });
    serve({
      journalFile: [
        { 'Journal EISSN (online version)': THIRD, 'Journal title': 'Same Title Historical' },
        { 'Journal EISSN (online version)': FOURTH, 'Journal title': 'Renamed Live Journal' },
      ],
      listed: [
        listedJournal('Same Title Historical', { eissn: THIRD }),
        listedJournal('Renamed Live Journal', { eissn: FOURTH }),
      ],
    });
    const row6 = await checkOne({ issns: [FIRST, SECOND], title: 'Same Title Historical' });
    expect(row6).toMatchObject({
      candidates: [
        { issns: [THIRD], listed_now: true, title: 'Same Title Historical' },
        { issns: [FOURTH], listed_now: true, title: 'Renamed Live Journal' },
      ],
      status: 'ambiguous',
    });
    expect(row6.guidance).toBe(
      `No ISSN given is listed, but candidates holds listed journals with the same title, and DOAJ's historical journal file also pairs ${SECOND} with ${FOURTH}, which is listed now in candidates. Compare title, publisher, and ISSNs: it may be the same journal under a new ISSN or title, or another journal.`,
    );
  });

  it('handles single-letter/hyphenated medium qualifiers, same-year pairs, and non-ISSN prefixes through checkJournals (#49)', async () => {
    serve({
      journalFile: [{ 'Journal EISSN (online version)': '2050-084X', 'Journal title': 'eLife' }],
      listed: [listedJournal('eLife', { eissn: '2050-084X' })],
    });

    const { results } = await check([
      { title: 'eLife, ISSN (E): 2050-084X' },
      { title: 'eLife, ISSN-E: 2050-084X' },
      { title: 'eLife 2050-084X (E)' },
      { title: 'Annual Report 2012-2012' },
      { title: 'eLife, Tel: (02) 2050-084X' },
      { title: 'Journal of Phone Studies 2050-084X' },
    ]);

    for (const idx of [0, 1, 2] as const) {
      expect(results[idx]).toMatchObject({
        guidance: 'Read ISSN 2050-084X from the title.',
        journal: { title: 'eLife' },
        matched_by: 'issn',
        status: 'listed',
        title_matches: true,
      });
    }
    expect(results[3]?.status).toBe('title_unmatched');
    expect(results[3]?.guidance).not.toContain('Read ISSN');
    expect(results[4]?.status).toBe('title_unmatched');
    expect(results[4]?.guidance).not.toContain('Read ISSN');
    expect(results[5]).toMatchObject({
      journal: { title: 'eLife' },
      matched_by: 'issn',
      status: 'listed',
      title_matches: false,
    });
    expect(results[5]?.guidance).toMatch(/^Read ISSN 2050-084X from the title\./);
  });
});
