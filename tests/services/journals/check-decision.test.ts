/**
 * @fileoverview The status decision by itself: literal evidence in, and the
 * status, what is shown with it, and the advice out. The rows, their order, and
 * the texts are those of the decision table in `docs/design.md`.
 * @module tests/services/journals/check-decision.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ChangeEntry } from '@/services/files/change-log.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import { type JournalRecord, JournalRecordSchema } from '@/services/index-api/records.js';
import {
  type Candidate,
  decide,
  type Evidence,
  guidanceFor,
  HISTORY_SOURCES,
  listedCandidate,
  type MatchedBy,
  needsPredecessors,
  titleCandidates,
  type Verdict,
} from '@/services/journals/check-decision.js';
import { sparseRecord } from '../../helpers/simulated-index.js';
import { snapshotRow } from '../files/support.js';

const GIVEN = '0000-0019';
const ALSO_GIVEN = '0000-0027';
const OTHER = '0000-0035';
const ANOTHER = '0000-0043';
const FURTHER = '0000-0051';

const FILE_DATE = '2026-11-21';
const LISTED_ON = '2020-01-01';

const SHEET = { gid: 0, id: 'log', name: 'A log', url: 'https://example.org/log' };

function added(date: string, issns: readonly string[], title = 'Alpha'): ChangeEntry {
  return { change: 'added', date, issns, orderDate: date, sheet: SHEET, title };
}

function withdrawn(date: string, issns: readonly string[], title = 'Alpha'): ChangeEntry {
  return {
    change: 'withdrawn',
    date,
    issns,
    orderDate: date,
    reason: 'Ceased publishing',
    sheet: SHEET,
    title,
  };
}

/** The entry with a date that can't be read. It keeps its place, which is the date it had. */
function undated({ date: _, ...entry }: ChangeEntry): ChangeEntry {
  return { ...entry, dateText: '3/4/2021' };
}

function inFile(issns: readonly string[], fields: Partial<SnapshotRow> = {}): SnapshotRow {
  const addedAt = '2015-01-01T00:00:00Z';
  return snapshotRow({ addedAt, issns, recordId: 'record', title: 'Alpha', ...fields });
}

function listedJournal(title: string, pissn: string, eissn?: string): JournalRecord {
  return JournalRecordSchema.parse(sparseRecord(`${title} ${pissn}`, { eissn, pissn, title }));
}

/** How a listed journal is shown among candidates. */
function listedAs(title: string, ...issns: string[]): Candidate {
  return { added_on: LISTED_ON, issns, listed_now: true, title };
}

/** Evidence with its two groups of rows laid flat, everything left out being empty. */
interface Held extends Partial<Omit<Evidence, 'forIssns' | 'forTitle' | 'recordedTitles'>> {
  /** Rows holding one of the ISSNs. */
  added?: ChangeEntry[];
  inFile?: SnapshotRow[];
  recordedTitles?: string[];
  /** Rows under the title given. */
  titleAdded?: ChangeEntry[];
  titleInFile?: SnapshotRow[];
  titleWithdrawn?: ChangeEntry[];
  withdrawn?: ChangeEntry[];
}

function evidence({
  added = [],
  inFile = [],
  recordedTitles = [],
  titleAdded = [],
  titleInFile = [],
  titleWithdrawn = [],
  withdrawn = [],
  ...rest
}: Held): Evidence {
  return {
    forIssns: { added, snapshot: inFile, withdrawn },
    forTitle: { added: titleAdded, snapshot: titleInFile, withdrawn: titleWithdrawn },
    issns: [],
    journalWithdrawals: [],
    listed: [],
    recordedTitles: new Set(recordedTitles),
    sameTitle: [],
    snapshotDate: FILE_DATE,
    successors: [],
    titleAdditions: [],
    titleWithdrawals: [],
    unread: [],
    ...rest,
  };
}

/** An entry with one valid ISSN, for which the logs or the file record the title Alpha. */
const withIssn = (held: Held): Evidence =>
  evidence({ issns: [GIVEN], recordedTitles: ['alpha'], ...held });

/** An entry with the title Alpha and no valid ISSN. */
const withTitle = (held: Held): Evidence => evidence({ givenTitle: 'alpha', ...held });

type Told = Omit<Partial<Verdict>, 'finding' | 'journal'> & { journal?: string };

/** The verdict without its internal name, and with the journal by its title. */
function told({ finding: _, journal, ...verdict }: Verdict): Told {
  return { ...verdict, ...(journal && { journal: journal.bibjson.title }) };
}

const NOTHING_SHOWN: Told = { candidates: [], unchecked: [], unmatchedIssns: [], withdrawals: [] };

describe('each row of the decision table', () => {
  const past = withdrawn('2020-06-01', [GIVEN]);
  const earlier = withdrawn('2018-06-01', [GIVEN]);
  const elsewhere = withdrawn('2022-03-01', [ANOTHER]);

  const rows: readonly (readonly [row: string, evidence: Evidence, told: Told])[] = [
    ['1: no valid ISSN and no title', evidence({}), { status: 'invalid_input' }],
    [
      '2: the ISSNs are held by two listed journals',
      withIssn({
        issns: [GIVEN, OTHER],
        listed: [listedJournal('Alpha', GIVEN, ALSO_GIVEN), listedJournal('Beta', OTHER)],
      }),
      {
        candidates: [listedAs('Alpha', GIVEN, ALSO_GIVEN), listedAs('Beta', OTHER)],
        status: 'ambiguous',
      },
    ],
    [
      '3: one listed journal, under one of the ISSNs given',
      withIssn({
        givenTitle: 'alpha',
        issns: [GIVEN, OTHER],
        journalWithdrawals: [withdrawn('2021-02-03', [ALSO_GIVEN]), past],
        listed: [listedJournal('Alpha', GIVEN, ALSO_GIVEN)],
        withdrawn: [past],
      }),
      {
        journal: 'Alpha',
        matchedBy: 'issn',
        status: 'listed',
        titleMatches: true,
        unmatchedIssns: [OTHER],
        withdrawals: [withdrawn('2021-02-03', [ALSO_GIVEN]), past],
      },
    ],
    [
      '3: one listed journal, and another one under the title given',
      withIssn({
        givenTitle: 'beta',
        listed: [listedJournal('Alpha', GIVEN)],
        sameTitle: [listedJournal('Beta', OTHER)],
      }),
      {
        candidates: [listedAs('Beta', OTHER)],
        journal: 'Alpha',
        matchedBy: 'issn',
        status: 'listed',
        titleMatches: false,
      },
    ],
    [
      '4: a listed journal names one of the ISSNs as a predecessor',
      withIssn({
        added: [added('2016-01-01', [GIVEN])],
        successors: [listedJournal('Beta', OTHER)],
        withdrawn: [past],
      }),
      {
        addedOn: '2016-01-01',
        journal: 'Beta',
        matchedBy: 'predecessor_issn',
        status: 'continued',
        withdrawals: [past],
      },
    ],
    [
      '4: several do',
      withIssn({ successors: [listedJournal('Beta', OTHER), listedJournal('Gamma', ANOTHER)] }),
      {
        candidates: [listedAs('Beta', OTHER), listedAs('Gamma', ANOTHER)],
        matchedBy: 'predecessor_issn',
        status: 'continued',
      },
    ],
    [
      '5: withdrawn, and not listed again since',
      withIssn({
        added: [added('2019-04-05', [GIVEN])],
        sameTitle: [listedJournal('Alpha', OTHER)],
        withdrawn: [past, earlier],
      }),
      {
        addedOn: '2019-04-05',
        candidates: [listedAs('Alpha', OTHER)],
        matchedBy: 'issn',
        status: 'withdrawn',
        withdrawals: [past, earlier],
      },
    ],
    [
      '6: listed journals have the title, under other ISSNs',
      withIssn({
        added: [added('2021-01-01', [GIVEN])],
        sameTitle: [listedJournal('Alpha', OTHER), listedJournal('Alpha', ANOTHER)],
        withdrawn: [past],
      }),
      {
        addedOn: '2021-01-01',
        candidates: [listedAs('Alpha', OTHER), listedAs('Alpha', ANOTHER)],
        status: 'ambiguous',
        withdrawals: [past],
      },
    ],
    [
      '7: added under the ISSN given, withdrawn under another',
      withIssn({
        added: [added('2021-01-01', [GIVEN])],
        titleWithdrawals: [elsewhere],
        withdrawn: [past],
      }),
      {
        addedOn: '2021-01-01',
        matchedBy: 'title',
        status: 'withdrawn',
        withdrawals: [elsewhere, past],
      },
    ],
    [
      '8: nothing found, and a source unread',
      withIssn({
        added: [added('2021-01-01', [GIVEN])],
        unread: ['predecessors'],
        withdrawn: [past],
      }),
      {
        addedOn: '2021-01-01',
        status: 'undetermined',
        unchecked: ['predecessors'],
        withdrawals: [past],
      },
    ],
    [
      '9: added once, and no withdrawal explains why it is gone',
      withIssn({ added: [added('2021-01-01', [GIVEN])], withdrawn: [past] }),
      {
        addedOn: '2021-01-01',
        matchedBy: 'issn',
        status: 'removed_no_reason',
        withdrawals: [past],
      },
    ],
    [
      '9: in the journal file, and in no log',
      withIssn({ inFile: [inFile([GIVEN])] }),
      { addedOn: '2015-01-01', matchedBy: 'issn', status: 'removed_no_reason' },
    ],
    [
      '10: only the title is on record',
      withIssn({
        givenTitle: 'alpha',
        recordedTitles: [],
        titleAdded: [added('2016-01-01', [OTHER]), added('2014-05-01', [OTHER])],
        titleWithdrawals: [withdrawn('2020-06-01', [OTHER])],
        titleWithdrawn: [withdrawn('2020-06-01', [OTHER])],
      }),
      {
        candidates: [
          {
            added_on: '2016-01-01',
            issns: [OTHER],
            listed_now: false,
            title: 'Alpha',
            withdrawn_on: '2020-06-01',
          },
        ],
        status: 'ambiguous',
      },
    ],
    [
      '11: nothing on record',
      withIssn({ givenTitle: 'alpha', recordedTitles: [] }),
      { status: 'not_listed' },
    ],
    [
      '12: one journal listed and another withdrawn under the title',
      withTitle({
        sameTitle: [listedJournal('Alpha', OTHER)],
        titleAdded: [added('2016-01-01', [ANOTHER, FURTHER])],
        titleWithdrawals: [withdrawn('2020-06-01', [ANOTHER])],
      }),
      {
        candidates: [
          listedAs('Alpha', OTHER),
          {
            added_on: '2016-01-01',
            issns: [ANOTHER, FURTHER],
            listed_now: false,
            title: 'Alpha',
            withdrawn_on: '2020-06-01',
          },
        ],
        status: 'ambiguous',
      },
    ],
    [
      '12: two journals withdrawn under the title',
      withTitle({
        titleWithdrawals: [withdrawn('2021-01-01', [OTHER]), withdrawn('2020-01-01', [ANOTHER])],
      }),
      {
        candidates: [
          { issns: [OTHER], listed_now: false, title: 'Alpha', withdrawn_on: '2021-01-01' },
          { issns: [ANOTHER], listed_now: false, title: 'Alpha', withdrawn_on: '2020-01-01' },
        ],
        status: 'ambiguous',
      },
    ],
    [
      '13: one listed journal has the title',
      withTitle({
        journalWithdrawals: [withdrawn('2018-01-01', [OTHER])],
        sameTitle: [listedJournal('The Álpha', OTHER)],
      }),
      {
        journal: 'The Álpha',
        matchedBy: 'title',
        status: 'listed',
        titleMatches: true,
        withdrawals: [withdrawn('2018-01-01', [OTHER])],
      },
    ],
    [
      '14: a listed journal continues the one recorded under the title',
      withTitle({
        successors: [listedJournal('Beta', OTHER)],
        titleAdded: [added('2016-01-01', [ANOTHER])],
        titleWithdrawals: [withdrawn('2020-06-01', [ANOTHER])],
      }),
      {
        addedOn: '2016-01-01',
        journal: 'Beta',
        matchedBy: 'predecessor_issn',
        status: 'continued',
        withdrawals: [withdrawn('2020-06-01', [ANOTHER])],
      },
    ],
    [
      '14: several do',
      withTitle({ successors: [listedJournal('Beta', OTHER), listedJournal('Gamma', FURTHER)] }),
      {
        candidates: [listedAs('Beta', OTHER), listedAs('Gamma', FURTHER)],
        matchedBy: 'predecessor_issn',
        status: 'continued',
      },
    ],
    [
      '15: one journal withdrawn under the title, in two entries that share an ISSN',
      withTitle({
        titleAdded: [added('2016-01-01', [OTHER])],
        titleWithdrawals: [
          withdrawn('2020-06-01', [OTHER, ANOTHER]),
          withdrawn('2015-06-01', [ANOTHER]),
        ],
      }),
      {
        addedOn: '2016-01-01',
        matchedBy: 'title',
        status: 'withdrawn',
        withdrawals: [
          withdrawn('2020-06-01', [OTHER, ANOTHER]),
          withdrawn('2015-06-01', [ANOTHER]),
        ],
      },
    ],
    [
      '16: nothing found under the title, and a source unread',
      withTitle({ titleAdded: [added('2016-01-01', [OTHER])], unread: ['withdrawal_log'] }),
      { addedOn: '2016-01-01', status: 'undetermined', unchecked: ['withdrawal_log'] },
    ],
    [
      '17: added under the title, and gone',
      withTitle({ titleAdded: [added('2016-01-01', [OTHER])] }),
      { addedOn: '2016-01-01', matchedBy: 'title', status: 'removed_no_reason' },
    ],
    [
      '17: withdrawn under the title, added again, and gone',
      withTitle({
        titleAdded: [added('2021-01-01', [OTHER])],
        titleWithdrawals: [withdrawn('2020-06-01', [OTHER])],
      }),
      {
        addedOn: '2021-01-01',
        matchedBy: 'title',
        status: 'removed_no_reason',
        withdrawals: [withdrawn('2020-06-01', [OTHER])],
      },
    ],
    ['18: nothing under the title', withTitle({}), { status: 'title_unmatched' }],
  ];

  it.each(rows)('row %s', (_row, held, expected) => {
    expect(told(decide(held))).toEqual({ ...NOTHING_SHOWN, ...expected });
  });

  it('leaves the date added to the journal or the candidates where they hold it', () => {
    const own = { added: [added('2016-01-01', [GIVEN])] };
    const under = { titleAdded: [added('2016-01-01', [GIVEN])] };
    const [alpha, beta] = [listedJournal('Alpha', GIVEN), listedJournal('Beta', OTHER)];
    const verdicts = [
      decide(withIssn({ ...own, listed: [alpha, beta] })),
      decide(withIssn({ ...own, listed: [alpha] })),
      decide(withTitle({ ...under, sameTitle: [alpha, beta] })),
      decide(withTitle({ ...under, sameTitle: [alpha] })),
    ];
    expect(verdicts.map(({ addedOn, status }) => [status, addedOn])).toEqual([
      ['ambiguous', undefined],
      ['listed', undefined],
      ['ambiguous', undefined],
      ['listed', undefined],
    ]);
  });

  it('gives the latest addition any source dates', () => {
    const log = [added('2019-01-01', [GIVEN]), undated(added('2024-01-01', [GIVEN]))];
    const row = (addedAt: string) => inFile([GIVEN], { addedAt });
    expect(decide(withIssn({ added: log })).addedOn).toBe('2019-01-01');
    expect(decide(withIssn({ added: log, inFile: [row('2015-08-09T10:11:12Z')] })).addedOn).toBe(
      '2019-01-01',
    );
    expect(decide(withIssn({ added: log, inFile: [row('2022-08-09T10:11:12Z')] })).addedOn).toBe(
      '2022-08-09',
    );
  });
});

describe('an addition logged only under the title and another ISSN', () => {
  const own = withdrawn('2020-06-01', [GIVEN]);
  const under = (...titleAdditions: ChangeEntry[]) =>
    decide(withIssn({ titleAdditions, withdrawn: [own] }));

  it('dates a journal withdrawn under the ISSN given', () => {
    expect(under(added('2016-01-01', [OTHER]))).toMatchObject({
      addedBy: 'title',
      addedOn: '2016-01-01',
      status: 'withdrawn',
    });
  });

  it.each<[string, ChangeEntry[]]>([
    ['comes after the withdrawal', [added('2020-06-02', [OTHER])]],
    ['is under a title nothing records for the ISSN', [added('2016-01-01', [OTHER], 'Beta')]],
    ['has no readable date', [undated(added('2016-01-01', [OTHER]))]],
    ['is of two journals', [added('2016-01-01', [OTHER]), added('2017-01-01', [ANOTHER])]],
  ])('gives no date when it %s', (_when, additions) => {
    const verdict = under(...additions);
    expect(verdict.status).toBe('withdrawn');
    expect(verdict).not.toHaveProperty('addedOn');
    expect(verdict).not.toHaveProperty('addedBy');
  });

  it('counts for nothing beside one under the ISSN itself', () => {
    const verdict = decide(
      withIssn({
        added: [added('2015-01-01', [GIVEN])],
        titleAdditions: [added('2016-01-01', [OTHER])],
        withdrawn: [own],
      }),
    );
    expect(verdict.addedOn).toBe('2015-01-01');
    expect(verdict).not.toHaveProperty('addedBy');
  });
});

/**
 * Rows 1 and 2, 2 and 3, and 11 and 12 can't both hold, because one needs what
 * the other rules out. The last test stands at the border of the latter two.
 */
describe('the order of the rows', () => {
  const listed = { listed: [listedJournal('Alpha', GIVEN)] };
  const successor = { successors: [listedJournal('Beta', FURTHER)] };
  const ownWithdrawal = { withdrawn: [withdrawn('2020-06-01', [GIVEN])] };
  const sameTitle = { sameTitle: [listedJournal('Alpha', OTHER)] };
  const wasAdded = { added: [added('2016-01-01', [GIVEN])] };
  const titleWithdrawal = { titleWithdrawals: [withdrawn('2021-06-01', [ANOTHER])] };
  const titleOnRecord = {
    givenTitle: 'alpha',
    titleWithdrawn: [withdrawn('2015-06-01', [ANOTHER])],
  };
  const titleWasAdded = { titleAdded: [added('2016-01-01', [ANOTHER])] };
  const sourceUnread: Held = { unread: ['added_log'] };

  it.each<readonly [string, Evidence, Told]>([
    ['3 before 4', withIssn({ ...listed, ...successor }), { matchedBy: 'issn', status: 'listed' }],
    ['4 before 5', withIssn({ ...successor, ...ownWithdrawal }), { status: 'continued' }],
    ['5 before 6', withIssn({ ...ownWithdrawal, ...sameTitle }), { status: 'withdrawn' }],
    [
      '6 before 7',
      withIssn({ ...sameTitle, ...wasAdded, ...titleWithdrawal }),
      { status: 'ambiguous' },
    ],
    [
      '7 before 8',
      withIssn({ ...wasAdded, ...titleWithdrawal, ...sourceUnread }),
      { matchedBy: 'title', status: 'withdrawn', unchecked: ['added_log'] },
    ],
    ['8 before 9', withIssn({ ...sourceUnread, ...wasAdded }), { status: 'undetermined' }],
    ['8 before 10', withIssn({ ...sourceUnread, ...titleOnRecord }), { status: 'undetermined' }],
    ['9 before 10', withIssn({ ...wasAdded, ...titleOnRecord }), { status: 'removed_no_reason' }],
    ['10 before 11', withIssn(titleOnRecord), { status: 'ambiguous' }],
    ['12 before 13', withTitle({ ...sameTitle, ...titleWithdrawal }), { status: 'ambiguous' }],
    [
      '13 before 14',
      withTitle({ ...sameTitle, ...successor }),
      { matchedBy: 'title', status: 'listed' },
    ],
    ['14 before 15', withTitle({ ...successor, ...titleWithdrawal }), { status: 'continued' }],
    [
      '15 before 16',
      withTitle({ ...titleWithdrawal, ...sourceUnread }),
      { status: 'withdrawn', unchecked: ['added_log'] },
    ],
    ['16 before 17', withTitle({ ...sourceUnread, ...titleWasAdded }), { status: 'undetermined' }],
    ['17 before 18', withTitle(titleWasAdded), { status: 'removed_no_reason' }],
  ])('row %s', (_pair, held, expected) => {
    expect(told(decide(held))).toMatchObject(expected);
  });

  it('tells rows apart where no evidence fits both', () => {
    const two = [listedJournal('Alpha', GIVEN), listedJournal('Beta', OTHER)];
    const namingOne = withIssn({ givenTitle: 'alpha', issns: [GIVEN, OTHER], listed: two });
    expect(decide(namingOne).status, 'the title picks one of two journals').toBe('ambiguous');

    const underTitle = { givenTitle: 'alpha', ...sameTitle };
    expect(decide(withIssn(underTitle)).status, 'an ISSN beside a listed title').toBe('ambiguous');
    expect(decide(withTitle(underTitle)).status, 'the listed title alone').toBe('listed');
  });
});

describe('a withdrawal that later evidence overrules', () => {
  const gone = withdrawn('2020-06-01', [GIVEN]);

  it.each<readonly [string, Held, string]>([
    ['added the day after', { added: [added('2020-06-02', [GIVEN])] }, 'removed_no_reason'],
    [
      'added later under the other ISSN given',
      { added: [added('2021-01-01', [ALSO_GIVEN])], issns: [GIVEN, ALSO_GIVEN] },
      'removed_no_reason',
    ],
    ['added the same day', { added: [added('2020-06-01', [GIVEN])] }, 'withdrawn'],
    ['added before', { added: [added('2020-05-31', [GIVEN])] }, 'withdrawn'],
    [
      'added later, on a date that cannot be read',
      { added: [undated(added('2021-01-01', [GIVEN]))] },
      'withdrawn',
    ],
    ['in a journal file of a later day', { inFile: [inFile([GIVEN])] }, 'removed_no_reason'],
    [
      'in a journal file of the same day',
      { inFile: [inFile([GIVEN])], snapshotDate: '2020-06-01' },
      'withdrawn',
    ],
    [
      'in a journal file of an earlier day',
      { inFile: [inFile([GIVEN])], snapshotDate: '2020-05-31' },
      'withdrawn',
    ],
    ['not in the later journal file', {}, 'withdrawn'],
  ])('%s', (_when, held, status) => {
    expect(told(decide(withIssn({ ...held, withdrawn: [gone] })))).toMatchObject({
      status,
      withdrawals: [gone],
    });
  });

  it.each([
    ['added after its place in the log', '2020-06-02', 'removed_no_reason'],
    ['added before its place in the log', '2020-05-31', 'withdrawn'],
  ])('one whose own date cannot be read: %s', (_when, date, status) => {
    const held = { added: [added(date, [GIVEN])], withdrawn: [undated(gone)] };
    expect(decide(withIssn(held)).status).toBe(status);
  });

  it('asks only about the newest withdrawal', () => {
    const held = { added: [added('2019-01-01', [GIVEN])] };
    const before = withdrawn('2018-01-01', [GIVEN]);
    expect(decide(withIssn({ ...held, withdrawn: [gone, before] })).status).toBe('withdrawn');
    expect(decide(withIssn({ ...held, withdrawn: [before] })).status).toBe('removed_no_reason');
  });

  it.each<readonly [string, Held, string]>([
    ['added the day after', { titleAdded: [added('2020-06-02', [GIVEN])] }, 'removed_no_reason'],
    ['added the same day', { titleAdded: [added('2020-06-01', [GIVEN])] }, 'withdrawn'],
    [
      'added later, on a date that cannot be read',
      { titleAdded: [undated(added('2021-01-01', [GIVEN]))] },
      'withdrawn',
    ],
    ['in a journal file of a later day', { titleInFile: [inFile([GIVEN])] }, 'removed_no_reason'],
  ])('for an entry with a title alone: %s', (_when, held, status) => {
    const found = { ...held, titleWithdrawals: [gone], titleWithdrawn: [gone] };
    expect(decide(withTitle(found)).status).toBe(status);
  });

  describe('logged under the same title and another ISSN', () => {
    const elsewhere = withdrawn('2020-06-01', [OTHER]);

    it.each<readonly [string, Held, string]>([
      ['added the same day', { added: [added('2020-06-01', [GIVEN])] }, 'withdrawn'],
      ['added the day after', { added: [added('2020-06-02', [GIVEN])] }, 'removed_no_reason'],
      [
        'added later, on a date that cannot be read',
        { added: [undated(added('2021-01-01', [GIVEN]))] },
        'withdrawn',
      ],
      [
        'still in a journal file of a later day',
        { inFile: [inFile([GIVEN])] },
        'removed_no_reason',
      ],
      [
        'in a journal file of an earlier day',
        { inFile: [inFile([GIVEN])], snapshotDate: '2020-05-31' },
        'withdrawn',
      ],
      ['never added', {}, 'not_listed'],
    ])('%s', (_when, held, status) => {
      expect(decide(withIssn({ ...held, titleWithdrawals: [elsewhere] })).status).toBe(status);
    });

    it('counts only under a title recorded for the ISSN, not under the one given', () => {
      const held = {
        added: [added('2019-01-01', [GIVEN], 'Alpha')],
        givenTitle: 'beta',
        titleWithdrawals: [withdrawn('2020-06-01', [OTHER], 'Beta')],
      };
      expect(told(decide(withIssn(held)))).toMatchObject({
        status: 'removed_no_reason',
        withdrawals: [],
      });
    });
  });
});

describe('entries of one journal under a title', () => {
  it('are joined by a third entry that shares an ISSN with both', () => {
    const [first, second] = [withdrawn('2021-01-01', [OTHER]), withdrawn('2020-01-01', [ANOTHER])];
    const both = withdrawn('2019-01-01', [OTHER, ANOTHER]);
    expect(decide(withTitle({ titleWithdrawals: [first, second] })).status).toBe('ambiguous');
    expect(decide(withTitle({ titleWithdrawals: [first, second, both] })).status).toBe('withdrawn');
  });

  it('make one candidate, described by the journal file where it can be', () => {
    const { candidates } = decide(
      withIssn({
        givenTitle: 'alpha',
        titleAdded: [added('2016-01-01', [OTHER])],
        titleInFile: [
          inFile([OTHER, ANOTHER], {
            addedAt: '2024-02-03T04:05:06Z',
            alternativeTitle: 'Alpha Letters',
            homepage: 'https://alpha.example/',
            publisher: 'Placeholder Press',
            title: 'ALPHA',
          }),
        ],
        titleWithdrawn: [withdrawn('2023-01-01', [OTHER]), withdrawn('2022-01-01', [FURTHER])],
      }),
    );
    expect(candidates).toEqual([
      {
        added_on: '2024-02-03',
        alternative_title: 'Alpha Letters',
        homepage: 'https://alpha.example/',
        issns: [OTHER, ANOTHER],
        listed_now: false,
        publisher: 'Placeholder Press',
        title: 'ALPHA',
        withdrawn_on: '2023-01-01',
      },
      { issns: [FURTHER], listed_now: false, title: 'Alpha', withdrawn_on: '2022-01-01' },
    ]);
  });

  it('merges cross-title history rows via titleCandidateHistory on row 10 and row 12, keeps ISSN-less rows isolated, and omits conflicting homepages', () => {
    // Row 10: matched-title log row keeps its title ahead of cross-title withdrawal, picks up blank-title withdrawal too
    const row10 = decide(
      withIssn({
        givenTitle: 'security issues',
        recordedTitles: [],
        titleAdded: [added('2019-05-14', [OTHER], 'Security issues')],
        titleCandidateHistory: {
          added: [],
          snapshot: [],
          withdrawn: [
            withdrawn('2019-09-17', [OTHER], 'Security issue'),
            {
              change: 'withdrawn',
              date: '2020-01-10',
              issns: [OTHER],
              orderDate: '2020-01-10',
              reason: 'Ceased publishing',
              sheet: SHEET,
            },
          ],
        },
      }),
    );
    expect(row10.candidates).toEqual([
      {
        added_on: '2019-05-14',
        issns: [OTHER],
        listed_now: false,
        title: 'Security issues',
        withdrawn_on: '2020-01-10',
      },
    ]);

    // Conflicting homepages across merged snapshot rows omit homepage
    const conflicting = titleCandidates(
      {
        added: [],
        snapshot: [
          inFile([OTHER], { homepage: 'https://one.example/', title: 'Alpha' }),
          inFile([OTHER], { homepage: 'https://two.example/', title: 'Alpha' }),
        ],
        withdrawn: [],
      },
      undefined,
    );
    expect(conflicting).toEqual([{ added_on: '2015-01-01', issns: [OTHER], title: 'Alpha' }]);
    expect(conflicting[0]).not.toHaveProperty('homepage');

    // Identical homepages across merged snapshot rows keep homepage
    const agreeing = titleCandidates(
      {
        added: [],
        snapshot: [
          inFile([OTHER], { homepage: 'https://same.example/', title: 'Alpha' }),
          inFile([OTHER], { homepage: 'https://same.example/', title: 'Alpha' }),
        ],
        withdrawn: [],
      },
      undefined,
    );
    expect(agreeing[0]?.homepage).toBe('https://same.example/');

    // ISSN-less row stays isolated and misspelled-only ISSN omits listed_now
    const isolated = decide(
      withIssn({
        givenTitle: 'alpha',
        recordedTitles: [],
        titleWithdrawn: [
          withdrawn('2020-01-01', [], 'Alpha'),
          withdrawn('2020-02-01', ['0000-0018'], 'Alpha'),
        ],
        titleCandidateHistory: {
          added: [added('2016-01-01', [OTHER], 'Beta')],
          snapshot: [],
          withdrawn: [],
        },
      }),
    );
    expect(isolated.candidates).toEqual([
      { issns: [], title: 'Alpha', withdrawn_on: '2020-01-01' },
      { issns: ['0000-0018'], title: 'Alpha', withdrawn_on: '2020-02-01' },
    ]);

    // listedCandidate carries homepage from bibjson.ref.journal
    const withHomepage = JournalRecordSchema.parse(
      sparseRecord('Alpha hp', {
        pissn: OTHER,
        ref: { journal: 'https://alpha-live.example/' },
        title: 'Alpha',
      }),
    );
    expect(listedCandidate(withHomepage)).toEqual({
      added_on: LISTED_ON,
      homepage: 'https://alpha-live.example/',
      issns: [OTHER],
      listed_now: true,
      title: 'Alpha',
    });
  });

  it('keeps blank-title withdrawals consistent across needsPredecessors and row 12 without empty candidate titles, and prefers snapshot then matched-title rows', () => {
    const blankWithdrawal = (date: string, issns: readonly string[]): ChangeEntry => ({
      change: 'withdrawn',
      date,
      issns,
      orderDate: date,
      reason: 'Transferred',
      sheet: SHEET,
    });

    // Blank-title withdrawal beside a listed journal triggers row 12 and uses matched-title addition for title
    const besideListed = withTitle({
      sameTitle: [listedJournal('Alpha', GIVEN)],
      titleAdded: [added('2020-01-01', [OTHER], 'Alpha')],
      titleWithdrawals: [blankWithdrawal('2026-05-16', [OTHER])],
    });
    expect(needsPredecessors(besideListed)).toBe(false);
    expect(decide(besideListed)).toMatchObject({
      candidates: [
        listedAs('Alpha', GIVEN),
        {
          added_on: '2020-01-01',
          issns: [OTHER],
          listed_now: false,
          title: 'Alpha',
          withdrawn_on: '2026-05-16',
        },
      ],
      status: 'ambiguous',
    });

    // Blank-title withdrawal beside a second withdrawn journal: needsPredecessors and row 12 agree (2 groups)
    const twoWithdrawn = withTitle({
      titleCandidateHistory: {
        added: [added('2019-03-01', [OTHER], 'Cross Title Name')],
        snapshot: [],
        withdrawn: [],
      },
      titleWithdrawals: [
        blankWithdrawal('2026-05-16', [OTHER]),
        withdrawn('2024-01-01', [ANOTHER], 'Alpha'),
      ],
    });
    expect(needsPredecessors(twoWithdrawn)).toBe(false);
    expect(decide(twoWithdrawn)).toMatchObject({
      candidates: [
        {
          added_on: '2019-03-01',
          issns: [OTHER],
          listed_now: false,
          title: 'Cross Title Name',
          withdrawn_on: '2026-05-16',
        },
        { issns: [ANOTHER], listed_now: false, title: 'Alpha', withdrawn_on: '2024-01-01' },
      ],
      status: 'ambiguous',
    });

    // Title precedence in row 12: snapshot beats all; matched-title withdrawal beats cross-title withdrawal; cross-title-only withdrawal keeps its own non-empty title ahead of matched-title addition
    const typoVsMatchedAdd = withTitle({
      sameTitle: [listedJournal('Alpha', GIVEN)],
      titleAdded: [added('2014-09-11', [OTHER], 'Alpha')],
      titleWithdrawals: [withdrawn('2025-05-25', [OTHER], 'Alphas')],
    });
    expect(decide(typoVsMatchedAdd).candidates[1]).toMatchObject({
      added_on: '2014-09-11',
      issns: [OTHER],
      title: 'Alphas',
      withdrawn_on: '2025-05-25',
    });

    const crossNewestMatchedOlder = withTitle({
      sameTitle: [listedJournal('Alpha', GIVEN)],
      titleWithdrawals: [
        withdrawn('2025-05-25', [OTHER], 'Alphas'),
        withdrawn('2020-01-01', [OTHER], 'Alpha'),
      ],
    });
    expect(decide(crossNewestMatchedOlder).candidates[1]).toMatchObject({
      issns: [OTHER],
      title: 'Alpha',
      withdrawn_on: '2025-05-25',
    });

    const snapshotWins = withTitle({
      sameTitle: [listedJournal('Alpha', GIVEN)],
      titleAdded: [added('2014-09-11', [OTHER], 'Alpha')],
      titleCandidateHistory: {
        added: [],
        snapshot: [inFile([OTHER], { title: 'ALPHA Canonical' })],
        withdrawn: [],
      },
      titleWithdrawals: [withdrawn('2025-05-25', [OTHER], 'Alphas')],
    });
    expect(decide(snapshotWins).candidates[1]).toMatchObject({
      issns: [OTHER],
      title: 'ALPHA Canonical',
      withdrawn_on: '2025-05-25',
    });
  });

  it('scopes cross-title added_on and superseding on rows 14–17 to the matched journal ISSNs, following transitive ISSN links without bleeding unrelated journals', () => {
    // Transitive multi-hop: titleWithdrawal has [OTHER], extra.withdrawn bridges [OTHER, ANOTHER], extra.added has [ANOTHER]
    const transitive = decide(
      withTitle({
        titleCandidateHistory: {
          added: [
            added('2023-05-08', [ANOTHER], 'Beta'),
            added('2026-01-01', [FURTHER], 'Unrelated Journal'),
          ],
          snapshot: [],
          withdrawn: [withdrawn('2022-01-01', [OTHER, ANOTHER], 'Beta')],
        },
        titleWithdrawals: [withdrawn('2025-10-30', [OTHER], 'Alpha')],
      }),
    );
    expect(told(transitive)).toMatchObject({
      addedOn: '2023-05-08',
      matchedBy: 'title',
      status: 'withdrawn',
    });

    // Cross-title snapshot supersedes same-title withdrawal and supplies added_on; unread turns it undetermined
    const bySnapshot = withTitle({
      snapshotDate: '2026-11-27',
      titleCandidateHistory: {
        added: [],
        snapshot: [inFile([OTHER], { addedAt: '2021-05-01T00:00:00Z', title: 'Beta' })],
        withdrawn: [],
      },
      titleWithdrawals: [withdrawn('2020-01-01', [OTHER], 'Alpha')],
    });
    expect(told(decide(bySnapshot))).toMatchObject({
      addedOn: '2021-05-01',
      matchedBy: 'title',
      status: 'removed_no_reason',
    });
    expect(told(decide({ ...bySnapshot, unread: ['predecessors'] }))).toMatchObject({
      addedOn: '2021-05-01',
      status: 'undetermined',
      unchecked: ['predecessors'],
    });

    // Unrelated journal in titleCandidateHistory must not bleed added_on or supersede;
    // on an unsuperseded same-title row-15 withdrawal, forTitle's own dated addition stays ahead of cross-title additions
    const unrelatedInExtra = decide(
      withTitle({
        titleAdded: [added('2018-01-01', [FURTHER], 'Alpha')],
        titleCandidateHistory: {
          added: [
            added('2026-06-01', [FURTHER], 'Unrelated Readded'),
            added('2019-02-01', [OTHER], 'Matched Cross Added'),
          ],
          snapshot: [],
          withdrawn: [],
        },
        titleWithdrawals: [withdrawn('2024-06-01', [OTHER], 'Alpha')],
      }),
    );
    expect(told(unrelatedInExtra)).toMatchObject({
      addedOn: '2018-01-01',
      matchedBy: 'title',
      status: 'withdrawn',
    });

    // When forTitle has no dated addition, unsuperseded same-title row-15 withdrawal falls back to the matched journal's cross-title addition without bleeding FURTHER
    const undatedOwnAdded = decide(
      withTitle({
        titleAdded: [undated(added('2018-01-01', [FURTHER], 'Alpha'))],
        titleCandidateHistory: {
          added: [
            added('2026-06-01', [FURTHER], 'Unrelated Readded'),
            added('2019-02-01', [OTHER], 'Matched Cross Added'),
          ],
          snapshot: [],
          withdrawn: [],
        },
        titleWithdrawals: [withdrawn('2024-06-01', [OTHER], 'Alpha')],
      }),
    );
    expect(told(undatedOwnAdded)).toMatchObject({
      addedOn: '2019-02-01',
      matchedBy: 'title',
      status: 'withdrawn',
    });

    // Cross-title withdrawal on row 15 still uses history's latest addition even when forTitle has an earlier date
    const crossTitleWithdrawal = decide(
      withTitle({
        titleAdded: [added('2018-01-01', [OTHER], 'Alpha')],
        titleCandidateHistory: {
          added: [added('2020-06-01', [OTHER], 'Beta')],
          snapshot: [],
          withdrawn: [],
        },
        titleWithdrawals: [withdrawn('2020-06-01', [OTHER], 'Beta')],
      }),
    );
    expect(told(crossTitleWithdrawal)).toMatchObject({
      addedOn: '2020-06-01',
      matchedBy: 'title',
      status: 'withdrawn',
      withdrawnUnderOtherTitle: true,
    });

    // No withdrawals: single journal in forTitle.added with undated entry picks up dated cross-title addition;
    // two unrelated journals in forTitle.added do not pull cross-title additions.
    const singleUndated = decide(
      withTitle({
        titleAdded: [undated(added('2016-01-01', [OTHER], 'Alpha'))],
        titleCandidateHistory: {
          added: [added('2017-08-25', [OTHER], 'Alpha Alt')],
          snapshot: [],
          withdrawn: [],
        },
      }),
    );
    expect(told(singleUndated)).toMatchObject({
      addedOn: '2017-08-25',
      matchedBy: 'title',
      status: 'removed_no_reason',
    });

    const twoUnrelatedAdded = decide(
      withTitle({
        titleAdded: [
          added('2016-01-01', [OTHER], 'Alpha'),
          added('2015-01-01', [ANOTHER], 'Alpha'),
        ],
        titleCandidateHistory: {
          added: [added('2024-01-01', [OTHER], 'Alpha Alt')],
          snapshot: [],
          withdrawn: [],
        },
      }),
    );
    expect(told(twoUnrelatedAdded)).toMatchObject({
      addedOn: '2016-01-01',
      matchedBy: 'title',
      status: 'removed_no_reason',
    });

    // Bridging row in forTitle.added ([OTHER, ANOTHER]) links [OTHER] withdrawal to [ANOTHER] cross-title re-addition
    const bridgedByForTitle = decide(
      withTitle({
        titleAdded: [added('2017-01-01', [OTHER, ANOTHER], 'Alpha')],
        titleCandidateHistory: {
          added: [added('2023-05-08', [ANOTHER], 'Beta')],
          snapshot: [],
          withdrawn: [],
        },
        titleWithdrawals: [withdrawn('2020-01-01', [OTHER], 'Alpha')],
      }),
    );
    expect(told(bridgedByForTitle)).toMatchObject({
      addedOn: '2023-05-08',
      matchedBy: 'title',
      status: 'removed_no_reason',
    });
  });
});

describe('any evidence at all', () => {
  const ABSENT: readonly string[] = ['not_listed', 'title_unmatched', 'removed_no_reason'];

  const day = fc.constantFrom('2016-05-09', '2020-06-01', FILE_DATE, '2026-12-01');
  const issns = fc.subarray([GIVEN, ALSO_GIVEN, OTHER, ANOTHER]);
  const title = fc.constantFrom('Alpha', 'Beta');
  const entries = (make: typeof added) =>
    fc.array(
      fc
        .tuple(day, issns, title, fc.boolean())
        .map(([date, held, name, readable]) =>
          readable ? make(date, held, name) : undated(make(date, held, name)),
        ),
      { maxLength: 3, minLength: 1 },
    );
  const fileRows = fc.array(
    fc
      .tuple(day, issns, title)
      .map(([date, held, name]) => inFile(held, { addedAt: `${date}T01:02:03Z`, title: name })),
    { maxLength: 2, minLength: 1 },
  );
  const journals = fc.subarray(
    [listedJournal('Alpha', GIVEN), listedJournal('Beta', OTHER), listedJournal('Alpha', ANOTHER)],
    { maxLength: 2, minLength: 1 },
  );
  /** Mostly nothing, since only an entry with little on record can be called absent. */
  const mostlyNone = <T>(some: fc.Arbitrary<T[]>) =>
    fc.oneof({ arbitrary: fc.constant<T[]>([]), weight: 4 }, { arbitrary: some, weight: 1 });

  const anyEvidence = fc
    .record({
      added: mostlyNone(entries(added)),
      givenTitle: fc.constantFrom(undefined, 'alpha', 'beta'),
      inFile: mostlyNone(fileRows),
      issns: fc.constantFrom([], [GIVEN], [GIVEN, ALSO_GIVEN]),
      journalWithdrawals: mostlyNone(entries(withdrawn)),
      listed: mostlyNone(journals),
      recordedTitles: fc.subarray(['alpha', 'beta']),
      sameTitle: mostlyNone(journals),
      successors: mostlyNone(journals),
      titleAdded: mostlyNone(entries(added)),
      titleAdditions: mostlyNone(entries(added)),
      titleInFile: mostlyNone(fileRows),
      titleWithdrawals: mostlyNone(entries(withdrawn)),
      titleWithdrawn: mostlyNone(entries(withdrawn)),
      withdrawn: mostlyNone(entries(withdrawn)),
    })
    .map(({ givenTitle, ...held }) =>
      evidence({ ...held, ...(givenTitle !== undefined && { givenTitle }) }),
    );
  const someSources = fc.subarray([...HISTORY_SOURCES], { minLength: 1 });

  it('reaches every status that says a journal is absent, once all sources are read', async () => {
    const drawn = await fc.sample(anyEvidence, { numRuns: 1_000, seed: 20_261_222 });
    const statuses = new Set<string>(drawn.map((held) => decide(held).status));
    expect(ABSENT.filter((status) => !statuses.has(status))).toEqual([]);
    expect(statuses).not.toContain('undetermined');
  });

  it('never makes a journal absent while a source is unread', async () => {
    await fc.assert(
      fc.property(anyEvidence, someSources, (held, unread) => {
        const { status, unchecked } = decide({ ...held, unread });
        expect(ABSENT).not.toContain(status);
        if (status === 'undetermined') expect(unchecked).toEqual(unread);
      }),
      { numRuns: 500 },
    );
  });

  it('gives the answer it would have given with all sources read, or none', async () => {
    await fc.assert(
      fc.property(anyEvidence, someSources, (held, unread) => {
        expect([decide(held).status, 'undetermined']).toContain(decide({ ...held, unread }).status);
      }),
      { numRuns: 500 },
    );
  });
});

/** The advice, word for word, in the order it is given. */
const ADVICE = {
  byTitleOnly: 'Matched by title only. Pass an ISSN to confirm this is the journal you mean.',
  pastWithdrawal:
    "Listed now. DOAJ's log also records a past withdrawal, kept in withdrawals with its date and reason.",
  strangeWithdrawal:
    "The withdrawal is for an ISSN that is not on this journal's record. Compare its title before treating the two as one journal.",
  otherTitle:
    'DOAJ lists this journal under a different title from the one given. Check that it is the journal you mean.',
  continued:
    'The journal given is not listed itself. A listed journal records it as a predecessor: journal holds that successor, or candidates when there are several.',
  withdrawn:
    'Read the reason before drawing a conclusion: some concern publishing practice, others a closed journal, a dead website, or a missed reapplication deadline.',
  withdrawnUnderTitle:
    'The withdrawal is logged under the same title and another ISSN, shown in withdrawals.',
  withdrawnUnderOtherTitle:
    'The withdrawal is logged under another title for a shared ISSN, shown in withdrawals. Compare the two titles before treating them as one journal.',
  addedUnderTitle: 'The date in added_on is logged under the same title and another ISSN.',
  withdrawnBesideListed:
    'A journal with the same title is listed now under other ISSNs. Compare publisher and ISSNs in candidates before reporting this one as withdrawn.',
  removed:
    'DOAJ listed this journal once and does not now, and no logged withdrawal explains the removal. Report it as no longer listed, with no reason recorded.',
  undetermined:
    'Not found as listed, but withdrawal_log could not be read, so an earlier listing or a withdrawal is not ruled out. Call oajournals_check_journals again in a minute.',
  notListed:
    "DOAJ's index, and its logs since March 2014, hold no record of any ISSN given. DOAJ lists only fully open-access journals that applied and were accepted, so this is not evidence of a predatory or low-quality journal.",
  notListedNoTitle:
    "Most log entries hold only one of a journal's ISSNs. To rule out the other, call oajournals_check_journals with the title.",
  notListedSimilar:
    'DOAJ has no record of the ISSN given, but candidates holds journals with a similar title. Compare publisher, ISSNs, and homepage before treating one as the same journal.',
  notListedAbbreviated:
    'DOAJ has no record of the ISSN given, but candidates holds journals found by reading the title as an abbreviation. Compare publisher, ISSNs, and homepage before treating one as the same journal.',
  titleUnmatched:
    "No journal in DOAJ's records has exactly this title; abbreviated titles are only suggested as candidates, not treated as exact matches. Call oajournals_check_journals with the ISSN or the full title.",
  shorterTitle:
    'No title on record holds every word given, so candidates come from a shorter form of the title, or one that differs only in small words such as "of" and "in". Compare publisher, ISSNs, and homepage before taking one for the journal you mean: unrelated journals share short titles.',
  abbreviatedTitle:
    'No title on record matches the full wording, so candidates come from reading the title as an abbreviation. Compare publisher, ISSNs, and homepage before taking one for the journal you mean.',
  uncheckedCandidates:
    "Live listing could not be checked for every candidate with an ISSN; call oajournals_check_journals with a candidate's ISSNs to check whether it is listed now.",
  issnsOfSeveral:
    'The ISSNs given belong to different listed journals, shown in candidates. Call oajournals_check_journals with one journal per entry.',
  titleListedElsewhere:
    'No ISSN given is listed, but candidates holds listed journals with the same title. Compare publisher and ISSNs: it may be the same journal under a new ISSN, or another journal with that name.',
  titleRecordedElsewhere:
    'DOAJ has no record of any ISSN given, but holds the title under the ISSNs in candidates. If it is the same journal, call oajournals_check_journals with one of those.',
  titleOfSeveral:
    'More than one journal has this title. Compare publisher and ISSNs in candidates, then call oajournals_check_journals with one ISSN.',
  invalid: 'Give a title, or an ISSN of eight characters whose last is a valid check digit.',
  listedOnFalseList: "DOAJ's false-claims list includes past claims. This journal is listed now.",
  onFalseList:
    "DOAJ's false-claims list names this journal as claiming, now or in the past, to be listed when it was not. The list gives no date for the claim.",
  falseClaimByTitle:
    'The false-claims entry matches by title only, so confirm that it is the same journal.',
  otherClaim:
    "DOAJ's false-claims list has this title under another ISSN: 0000-0043 and 0000-0051. That may be a different journal, so compare ISSNs before connecting the two.",
} as const;

describe('guidance', () => {
  const alpha = listedJournal('Alpha', GIVEN, ALSO_GIVEN);
  const listed = { listed: [alpha] };
  const own = withdrawn('2020-06-01', [GIVEN]);
  const wasAdded = { added: [added('2016-01-01', [GIVEN])] };
  const elsewhere = { titleWithdrawals: [withdrawn('2021-06-01', [OTHER])] };

  const cases: readonly (readonly [
    when: string,
    evidence: Evidence,
    lines: readonly (keyof typeof ADVICE)[],
    falseClaimBy?: MatchedBy,
  ])[] = [
    ['nothing to add', withIssn({ ...listed, givenTitle: 'alpha' }), []],
    ['listed by title', withTitle({ sameTitle: [alpha] }), ['byTitleOnly']],
    [
      'listed after a withdrawal',
      withIssn({ ...listed, journalWithdrawals: [own], withdrawn: [own] }),
      ['pastWithdrawal'],
    ],
    [
      'listed after a withdrawal under its other ISSN',
      withIssn({ ...listed, journalWithdrawals: [withdrawn('2020-06-01', [ALSO_GIVEN])] }),
      ['pastWithdrawal'],
    ],
    [
      'listed beside a withdrawal under an ISSN it does not hold',
      withIssn({ ...listed, issns: [GIVEN, OTHER], withdrawn: [withdrawn('2020-06-01', [OTHER])] }),
      ['strangeWithdrawal'],
    ],
    [
      'listed, with withdrawals under both kinds of ISSN',
      withIssn({
        ...listed,
        issns: [GIVEN, OTHER],
        withdrawn: [withdrawn('2021-06-01', [OTHER]), own],
      }),
      ['pastWithdrawal'],
    ],
    ['listed under another title', withIssn({ ...listed, givenTitle: 'beta' }), ['otherTitle']],
    ['continued', withIssn({ successors: [alpha] }), ['continued']],
    ['continued, by title', withTitle({ successors: [alpha] }), ['continued']],
    ['withdrawn', withIssn({ withdrawn: [own] }), ['withdrawn']],
    ['withdrawn, by title', withTitle({ titleWithdrawals: [own] }), ['withdrawn']],
    [
      'withdrawn, by title under another title',
      withTitle({ titleWithdrawals: [withdrawn('2022-02-17', [OTHER], 'Beta')] }),
      ['withdrawn', 'withdrawnUnderOtherTitle'],
    ],
    [
      'withdrawn, by title via post-readdition cross-title withdrawal',
      withTitle({
        readdedTitleWithdrawals: [withdrawn('2025-01-20', [ANOTHER], 'Beta')],
        titleAdded: [added('2014-11-07', [OTHER], 'Alpha')],
        titleCandidateHistory: {
          added: [added('2020-04-22', [OTHER], 'Beta')],
          snapshot: [],
          withdrawn: [],
        },
        titleWithdrawals: [withdrawn('2019-12-05', [OTHER], 'Alpha')],
      }),
      ['withdrawn', 'withdrawnUnderOtherTitle'],
    ],
    [
      'withdrawn, by title with blank withdrawal title',
      withTitle({
        titleWithdrawals: [
          {
            change: 'withdrawn',
            date: '2026-05-16',
            issns: [OTHER],
            orderDate: '2026-05-16',
            reason: 'Transferred',
            sheet: SHEET,
          },
        ],
      }),
      ['withdrawn'],
    ],
    [
      'withdrawn under another ISSN',
      withIssn({ ...wasAdded, ...elsewhere }),
      ['withdrawn', 'withdrawnUnderTitle'],
    ],
    [
      'withdrawn, and added under another ISSN',
      withIssn({ titleAdditions: [added('2016-01-01', [OTHER])], withdrawn: [own] }),
      ['withdrawn', 'addedUnderTitle'],
    ],
    [
      'withdrawn beside a listed journal of that title',
      withIssn({ sameTitle: [listedJournal('Alpha', OTHER)], withdrawn: [own] }),
      ['withdrawn', 'withdrawnBesideListed'],
    ],
    ['removed', withIssn(wasAdded), ['removed']],
    ['removed, by title', withTitle({ titleAdded: wasAdded.added }), ['removed']],
    ['undetermined', withIssn({ unread: ['withdrawal_log'] }), ['undetermined']],
    ['undetermined, by title', withTitle({ unread: ['withdrawal_log'] }), ['undetermined']],
    ['not listed, with a title', withIssn({ givenTitle: 'alpha' }), ['notListed']],
    ['not listed, without one', withIssn({}), ['notListed', 'notListedNoTitle']],
    ['title unmatched', withTitle({}), ['titleUnmatched']],
    [
      'ISSNs of two listed journals',
      withIssn({ issns: [GIVEN, OTHER], listed: [alpha, listedJournal('Beta', OTHER)] }),
      ['issnsOfSeveral'],
    ],
    [
      'the title listed under other ISSNs',
      withIssn({ sameTitle: [listedJournal('Alpha', OTHER)] }),
      ['titleListedElsewhere'],
    ],
    [
      'the title on record under other ISSNs',
      withIssn({ givenTitle: 'alpha', titleAdded: [added('2016-01-01', [OTHER])] }),
      ['titleRecordedElsewhere'],
    ],
    [
      'several journals with the title',
      withTitle({ sameTitle: [alpha, listedJournal('Alpha', OTHER)] }),
      ['titleOfSeveral'],
    ],
    ['nothing usable', evidence({}), ['invalid']],
    ['listed, and on the false-claims list', withIssn(listed), ['listedOnFalseList'], 'issn'],
    [
      'listed by title, after a withdrawal and a false claim',
      withTitle({ journalWithdrawals: [own], sameTitle: [alpha] }),
      ['byTitleOnly', 'pastWithdrawal', 'listedOnFalseList', 'falseClaimByTitle'],
      'title',
    ],
    [
      'listed by title, under a title its record no longer gives',
      withTitle({ sameTitle: [listedJournal('Beta', OTHER)] }),
      ['byTitleOnly', 'otherTitle'],
    ],
    [
      'listed under another title, beside a strange withdrawal and a false claim',
      withIssn({
        ...listed,
        givenTitle: 'beta',
        issns: [GIVEN, OTHER],
        withdrawn: [withdrawn('2020-06-01', [OTHER])],
      }),
      ['strangeWithdrawal', 'otherTitle', 'listedOnFalseList'],
      'issn',
    ],
    [
      'continued, and on the false-claims list',
      withIssn({ successors: [alpha] }),
      ['continued', 'onFalseList'],
      'issn',
    ],
    [
      'withdrawn under another ISSN, and a false claim by title',
      withIssn({ ...wasAdded, ...elsewhere }),
      ['withdrawn', 'withdrawnUnderTitle', 'onFalseList', 'falseClaimByTitle'],
      'title',
    ],
    [
      'withdrawn beside a listed journal, and on the false-claims list',
      withIssn({ sameTitle: [listedJournal('Alpha', OTHER)], withdrawn: [own] }),
      ['withdrawn', 'withdrawnBesideListed', 'onFalseList'],
      'issn',
    ],
    [
      'not listed, without a title, and on the false-claims list',
      withIssn({}),
      ['notListed', 'notListedNoTitle', 'onFalseList'],
      'issn',
    ],
    [
      'title unmatched, and on the false-claims list',
      withTitle({}),
      ['titleUnmatched', 'onFalseList', 'falseClaimByTitle'],
      'title',
    ],
    [
      'undetermined, and on the false-claims list',
      withIssn({ unread: ['withdrawal_log'] }),
      ['undetermined', 'onFalseList'],
      'issn',
    ],
  ];

  for (const [when, held, lines, falseClaimBy] of cases) {
    it(when, () => {
      const titleGiven = held.givenTitle !== undefined;
      expect(guidanceFor(decide(held), { falseClaimBy, titleGiven })).toBe(
        lines.map((line) => ADVICE[line]).join(' '),
      );
    });
  }

  it('says that candidates come from a shorter or abbreviated title, before any false claim', () => {
    const verdict = decide(withTitle({}));
    expect(guidanceFor(verdict, { similarMatch: 'shorter', titleGiven: true })).toBe(
      `${ADVICE.titleUnmatched} ${ADVICE.shorterTitle}`,
    );
    expect(
      guidanceFor(verdict, { falseClaimBy: 'title', similarMatch: 'shorter', titleGiven: true }),
    ).toBe(
      // The false-claims list has a title that holds every word: the one given.
      `${ADVICE.titleUnmatched} ${ADVICE.shorterTitle.replace('on record', "in DOAJ's journal file or logs")} ${ADVICE.onFalseList} ${ADVICE.falseClaimByTitle}`,
    );
    expect(guidanceFor(verdict, { similarMatch: 'abbreviation', titleGiven: true })).toBe(
      `${ADVICE.titleUnmatched} ${ADVICE.abbreviatedTitle}`,
    );
    expect(
      guidanceFor(verdict, {
        similarMatch: 'abbreviation',
        titleGiven: true,
        uncheckedCandidateIssns: true,
      }),
    ).toBe(`${ADVICE.titleUnmatched} ${ADVICE.abbreviatedTitle} ${ADVICE.uncheckedCandidates}`);

    const notListed = decide(withIssn({ givenTitle: 'alpha', recordedTitles: [] }));
    expect(guidanceFor(notListed, { similarMatch: 'shorter', titleGiven: true })).toBe(
      `${ADVICE.notListed} ${ADVICE.notListedSimilar}`,
    );
    expect(guidanceFor(notListed, { similarMatch: 'abbreviation', titleGiven: true })).toBe(
      `${ADVICE.notListed} ${ADVICE.notListedAbbreviated}`,
    );
  });

  it('names the ISSNs of a false claim by another journal with the title', () => {
    const told = guidanceFor(decide(withTitle({ sameTitle: [alpha] })), {
      otherClaimIssns: [ANOTHER, FURTHER],
      titleGiven: true,
    });
    expect(told).toBe(`${ADVICE.byTitleOnly} ${ADVICE.otherClaim}`);
  });

  it('names every source that could not be read', () => {
    const held = withIssn({ unread: [...HISTORY_SOURCES] });
    const guidance = guidanceFor(decide(held), { titleGiven: false });
    for (const source of HISTORY_SOURCES) expect(guidance).toContain(source);
  });
});

describe('#44: paired historical ISSN evidence', () => {
  it('returns withdrawn_under_paired_issn with paired added_on and guidance naming both ISSNs', () => {
    const siblingWithdrawal = withdrawn('2026-11-26', [OTHER], 'Alpha');
    const siblingAddition = added('2017-12-20', [OTHER], 'Alpha');
    const verdict = decide(
      withIssn({
        paired: {
          added: [siblingAddition],
          live: [],
          liveInputIssns: [],
          liveSiblingIssns: [],
          snapshot: [],
          withdrawn: [{ entry: siblingWithdrawal, inputIssn: GIVEN }],
        },
        recordedTitles: [],
      }),
    );

    expect(verdict).toMatchObject({
      addedOn: '2017-12-20',
      finding: 'withdrawn_under_paired_issn',
      matchedBy: 'issn',
      pairedInputIssns: [GIVEN],
      pairedSiblingIssns: [OTHER],
      status: 'withdrawn',
      withdrawals: [siblingWithdrawal],
    });
    const guidance = guidanceFor(verdict, { titleGiven: false });
    expect(guidance).toContain(
      `DOAJ's withdrawal log records this journal under ISSN ${OTHER}, paired with ${GIVEN} in DOAJ's historical journal file.`,
    );
  });

  it('skips a paired withdrawal superseded by a later addition on either ISSN', () => {
    const oldWithdrawal = withdrawn('2018-05-01', [OTHER], 'Alpha');
    const laterAdd = added('2020-01-10', [OTHER], 'Alpha');
    const verdict = decide(
      withIssn({
        paired: {
          added: [laterAdd],
          live: [],
          liveInputIssns: [],
          liveSiblingIssns: [],
          snapshot: [],
          withdrawn: [{ entry: oldWithdrawal, inputIssn: GIVEN }],
        },
        recordedTitles: [],
      }),
    );
    expect(verdict.status).toBe('not_listed');
    expect(verdict.withdrawals).toEqual([]);
  });

  it('prefers a live listing on a paired sibling ISSN over a paired withdrawal and deduplicates with sameTitle', () => {
    const liveSibling = listedJournal('Alpha', OTHER);
    const siblingWithdrawal = withdrawn('2026-11-26', [OTHER], 'Alpha');

    const noTitle = decide(
      withIssn({
        paired: {
          added: [],
          live: [liveSibling],
          liveInputIssns: [GIVEN],
          liveSiblingIssns: [OTHER],
          snapshot: [],
          withdrawn: [{ entry: siblingWithdrawal, inputIssn: GIVEN }],
        },
        recordedTitles: [],
      }),
    );
    expect(noTitle).toMatchObject({
      candidates: [listedAs('Alpha', OTHER)],
      finding: 'paired_issn_listed',
      status: 'ambiguous',
    });
    expect(guidanceFor(noTitle, { titleGiven: false })).toContain(
      `DOAJ's historical journal file pairs ${GIVEN} with ${OTHER}, which is listed now in candidates.`,
    );

    const withSameTitle = decide(
      withIssn({
        givenTitle: 'alpha',
        paired: {
          added: [],
          live: [liveSibling],
          liveInputIssns: [GIVEN],
          liveSiblingIssns: [OTHER],
          snapshot: [],
          withdrawn: [{ entry: siblingWithdrawal, inputIssn: GIVEN }],
        },
        sameTitle: [liveSibling],
      }),
    );
    expect(withSameTitle).toMatchObject({
      candidates: [listedAs('Alpha', OTHER)],
      finding: 'title_listed_elsewhere',
      status: 'ambiguous',
    });
    expect(withSameTitle).not.toHaveProperty('pairedInputIssns');
    expect(withSameTitle).not.toHaveProperty('pairedSiblingIssns');
    expect(guidanceFor(withSameTitle, { titleGiven: true })).toBe(ADVICE.titleListedElsewhere);
  });

  it('preserves exact v0.2.1 guidance on row 5 when paired.live adds no record outside sameTitle', () => {
    const liveSibling = listedJournal('Turkish Journal of Physics', OTHER);
    const verdict = decide(
      withIssn({
        paired: {
          added: [],
          live: [liveSibling],
          liveInputIssns: [GIVEN],
          liveLinks: [{ inputIssn: GIVEN, siblingIssn: OTHER }],
          liveSiblingIssns: [OTHER],
          snapshot: [],
          withdrawn: [],
        },
        sameTitle: [liveSibling],
        withdrawn: [withdrawn('2020-06-01', [GIVEN], 'Turkish Journal of Physics')],
      }),
    );
    expect(verdict).toMatchObject({
      candidates: [listedAs('Turkish Journal of Physics', OTHER)],
      finding: 'issn_withdrawn',
      status: 'withdrawn',
    });
    expect(verdict).not.toHaveProperty('pairedInputIssns');
    expect(verdict).not.toHaveProperty('pairedSiblingIssns');
    expect(guidanceFor(verdict, { titleGiven: false })).toBe(
      `${ADVICE.withdrawn} ${ADVICE.withdrawnBesideListed}`,
    );
  });

  it('emits historical-pairing guidance (never false same-title text) on row 5 when only paired.live supplies candidates', () => {
    const diffTitleLive = listedJournal('Different Title Live', OTHER);
    const secondDiffLive = listedJournal('Second Paired Live', ANOTHER);
    const own = withdrawn('2020-06-01', [GIVEN], 'Alpha');

    const single = decide(
      withIssn({
        paired: {
          added: [],
          live: [diffTitleLive],
          liveInputIssns: [GIVEN],
          liveLinks: [{ inputIssn: GIVEN, siblingIssn: OTHER }],
          liveSiblingIssns: [OTHER],
          snapshot: [],
          withdrawn: [],
        },
        withdrawn: [own],
      }),
    );
    expect(single).toMatchObject({
      candidates: [listedAs('Different Title Live', OTHER)],
      finding: 'issn_withdrawn',
      pairedInputIssns: [GIVEN],
      pairedSiblingIssns: [OTHER],
      status: 'withdrawn',
    });
    const singleGuidance = guidanceFor(single, { titleGiven: false });
    expect(singleGuidance).not.toContain('A journal with the same title');
    expect(singleGuidance).toBe(
      `${ADVICE.withdrawn} DOAJ's historical journal file pairs ${GIVEN} with ${OTHER}, which is listed now in candidates. Compare title, publisher, and ISSNs before reporting this one as withdrawn.`,
    );

    const plural = decide(
      withIssn({
        issns: [GIVEN, ALSO_GIVEN],
        paired: {
          added: [],
          live: [diffTitleLive, secondDiffLive],
          liveInputIssns: [GIVEN, ALSO_GIVEN],
          liveLinks: [
            { inputIssn: GIVEN, siblingIssn: OTHER },
            { inputIssn: ALSO_GIVEN, siblingIssn: ANOTHER },
          ],
          liveSiblingIssns: [OTHER, ANOTHER],
          snapshot: [],
          withdrawn: [],
        },
        withdrawn: [own],
      }),
    );
    const pluralGuidance = guidanceFor(plural, { titleGiven: false });
    expect(pluralGuidance).not.toContain('A journal with the same title');
    expect(pluralGuidance).toBe(
      `${ADVICE.withdrawn} DOAJ's historical journal file pairs ${GIVEN} and ${ALSO_GIVEN} with ${OTHER} and ${ANOTHER}, which are listed now in candidates. Compare title, publisher, and ISSNs before reporting this one as withdrawn.`,
    );

    // Plural verb on paired_issn_listed too
    const pluralPairedOnly = decide(
      withIssn({
        issns: [GIVEN, ALSO_GIVEN],
        paired: {
          added: [],
          live: [diffTitleLive, secondDiffLive],
          liveInputIssns: [GIVEN, ALSO_GIVEN],
          liveLinks: [
            { inputIssn: GIVEN, siblingIssn: OTHER },
            { inputIssn: ALSO_GIVEN, siblingIssn: ANOTHER },
          ],
          liveSiblingIssns: [OTHER, ANOTHER],
          snapshot: [],
          withdrawn: [],
        },
        recordedTitles: [],
      }),
    );
    expect(guidanceFor(pluralPairedOnly, { titleGiven: false })).toBe(
      `No ISSN given is listed, but DOAJ's historical journal file pairs ${GIVEN} and ${ALSO_GIVEN} with ${OTHER} and ${ANOTHER}, which are listed now in candidates. Compare title, publisher, and ISSNs before treating them as one journal.`,
    );
  });

  it('filters multi-input paired ISSNs to extraPaired records and combines guidance cleanly when both sameTitle and extraPaired contribute on rows 5 and 6', () => {
    const sameTitleLive = listedJournal('Alpha', OTHER);
    const extraPairedLive = listedJournal('Renamed Beta', ANOTHER);
    const paired = {
      added: [],
      live: [sameTitleLive, extraPairedLive],
      liveInputIssns: [GIVEN, ALSO_GIVEN],
      liveLinks: [
        { inputIssn: GIVEN, siblingIssn: OTHER },
        { inputIssn: ALSO_GIVEN, siblingIssn: ANOTHER },
      ],
      liveSiblingIssns: [OTHER, ANOTHER],
      snapshot: [],
      withdrawn: [],
    };

    const row5 = decide(
      withIssn({
        issns: [GIVEN, ALSO_GIVEN],
        paired,
        sameTitle: [sameTitleLive],
        withdrawn: [withdrawn('2020-06-01', [GIVEN], 'Alpha')],
      }),
    );
    expect(row5).toMatchObject({
      candidates: [listedAs('Alpha', OTHER), listedAs('Renamed Beta', ANOTHER)],
      finding: 'issn_withdrawn',
      pairedInputIssns: [ALSO_GIVEN],
      pairedSiblingIssns: [ANOTHER],
      status: 'withdrawn',
    });
    expect(guidanceFor(row5, { titleGiven: false })).toBe(
      `${ADVICE.withdrawn} A journal with the same title is listed now under other ISSNs, and DOAJ's historical journal file also pairs ${ALSO_GIVEN} with ${ANOTHER}, which is listed now in candidates. Compare title, publisher, and ISSNs before reporting this one as withdrawn.`,
    );

    const row6 = decide(
      withIssn({
        issns: [GIVEN, ALSO_GIVEN],
        paired,
        sameTitle: [sameTitleLive],
      }),
    );
    expect(row6).toMatchObject({
      candidates: [listedAs('Alpha', OTHER), listedAs('Renamed Beta', ANOTHER)],
      finding: 'title_listed_elsewhere',
      pairedInputIssns: [ALSO_GIVEN],
      pairedSiblingIssns: [ANOTHER],
      status: 'ambiguous',
    });
    expect(guidanceFor(row6, { titleGiven: false })).toBe(
      `No ISSN given is listed, but candidates holds listed journals with the same title, and DOAJ's historical journal file also pairs ${ALSO_GIVEN} with ${ANOTHER}, which is listed now in candidates. Compare title, publisher, and ISSNs: it may be the same journal under a new ISSN or title, or another journal.`,
    );
  });
});
