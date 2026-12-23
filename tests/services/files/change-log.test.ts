/**
 * @fileoverview The change log: dates and ISSN cells in every form the sheets
 * use, what each sheet's rows become, and the order and positions of the joined log.
 * @module tests/services/files/change-log.test
 */

import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import {
  type ChangeEntry,
  ChangeLog,
  type DaySpan,
  endsBefore,
  issnsInText,
  LOG_SHEETS,
  type LogSheet,
  parseLogDate,
  parseLogSheet,
  parseSheetDate,
} from '@/services/files/change-log.js';
import { SourceFileError } from '@/services/files/csv-bytes.js';
import { expectLinear } from '../../helpers/cpu-time.js';
import { csv, type Sample, sample, TODAY, thrownBy, WITHDRAWN_HEADER } from './support.js';

const [ADDED, ADDED_ARCHIVE] = LOG_SHEETS.added as [LogSheet, LogSheet];
const [WITHDRAWN, WITHDRAWN_ARCHIVE, REMOVED_2016] = LOG_SHEETS.withdrawn as [
  LogSheet,
  LogSheet,
  LogSheet,
];

/** Entries of a withdrawn sheet holding these rows under its header. */
function withdrawn(...rows: string[][]): ChangeEntry[] {
  return parseLogSheet(csv([WITHDRAWN_HEADER, ...rows]), WITHDRAWN, TODAY);
}

function realEntries(name: Sample, source: LogSheet): ChangeEntry[] {
  return parseLogSheet(sample(name), source, TODAY);
}

function entryWith(entries: readonly ChangeEntry[], issn: string): ChangeEntry {
  const found = entries.filter((entry) => entry.issns.includes(issn));
  if (found.length !== 1)
    throw new Error(`Expected one entry with ${issn}, found ${found.length}.`);
  return found[0] as ChangeEntry;
}

describe('sheet addresses', () => {
  it('are the published ones, most recent sheet first', () => {
    const current = '1Kv3MbgFSgtSDnEGkA2JacrSjunRu0umHeZCtcMeqO5E';
    const archive = '183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM';
    const page = (id: string, gid: number) =>
      `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${gid}`;
    expect(LOG_SHEETS.added.map(({ url, frozen }) => [url, frozen])).toEqual([
      [page(current, 0), false],
      [page(archive, 0), true],
    ]);
    expect(LOG_SHEETS.withdrawn.map(({ url, frozen }) => [url, frozen])).toEqual([
      [page(current, 2104690845), false],
      [page(archive, 1650882189), true],
      [page(archive, 1678073646), true],
    ]);
  });
});

describe('parseSheetDate', () => {
  it.each([
    ['21-December-2026', '2026-12-21'],
    ['9-Aug-2016', '2016-08-09'],
    ['9 August 2026', '2026-08-09'],
    ['01-February-2024', '2024-02-01'],
    ['2-Sep-2016', '2016-09-02'],
    ['12-may-2015', '2015-05-12'],
    ['  1-June-2026 ', '2026-06-01'],
    ['29-February-2024', '2024-02-29'],
    ['28/10/2016', '2016-10-28'],
    ['8/15/2016', '2016-08-15'],
    ['13/1/2016', '2016-01-13'],
    ['12-Aug-0202', '0202-08-12'],
  ])('reads %j', (text, date) => {
    expect(parseSheetDate(text)).toBe(date);
  });

  it.each([
    ['a quarter', 'Q1, 2014'],
    ['two numbers that could each be the day', '5/6/2016'],
    ['two numbers of 12', '12/12/2016'],
    ['two numbers above 12', '13/14/2016'],
    ['a day the month lacks', '31-February-2020'],
    ['29 February outside a leap year', '29-February-2023'],
    ['day 0', '0-May-2016'],
    ['a month that is no month', '9-Foo-2016'],
    ['a two-digit year', '9-Aug-16'],
    ['a year alone', '2016'],
    ['a blank', ''],
  ])('leaves %s unread', (_, text) => {
    expect(parseSheetDate(text)).toBeUndefined();
  });
});

describe('parseLogDate', () => {
  it.each([
    ['the day the logs start', '19-March-2014', '2014-03-19'],
    ['the day before', '18-March-2014', undefined],
    ['today', '22-December-2026', '2026-12-22'],
    ['tomorrow', '23-December-2026', undefined],
    ['a year mistyped as 2003', '28-September-2003', undefined],
    ['a year mistyped as 0202', '12-Aug-0202', undefined],
  ])('takes %s as a date only inside the log', (_, text, date) => {
    expect(parseLogDate(text, TODAY)).toBe(date);
  });
});

describe('issnsInText', () => {
  it.each<[what: string, cell: string, issns: string[]]>([
    ['a plain ISSN', '2656-8454', ['2656-8454']],
    ['a lowercase check digit', '0392-100x', ['0392-100X']],
    ['no dash', '16544951', ['1654-4951']],
    ['spaces around it', ' 2282-4197  ', ['2282-4197']],
    ['a no-break space', '\u00a02079-6374', ['2079-6374']],
    ['a byte-order mark', '1309-6265\ufeff', ['1309-6265']],
    ['line breaks', '\r\n2579-3403\n\n', ['2579-3403']],
    ['a spaced en dash', '1234 \u2013 5679', ['1234-5679']],
    ['a non-breaking hyphen', '1234\u20115679', ['1234-5679']],
    ['a minus sign', '1234\u22125679', ['1234-5679']],
    ['two in parentheses', '2658-8218 (old ISSN: 2336-0313)', ['2658-8218', '2336-0313']],
    ['two with a comma', '2194-8771, 2194-878X', ['2194-8771', '2194-878X']],
    ['one written twice', '1234-5679 / 12345679', ['1234-5679']],
    ['a wrong check digit, kept as written', '1234-5678', ['1234-5678']],
    ['no ISSN', 'NO ISSN', []],
    ['another word', 'SEAL', []],
    ['too few digits', '398-385X', []],
    ['a digit missing at the end', '1925-542', []],
    ['a digit too many in front', '12345-6789', []],
    ['a digit too many behind', '1234-56789', []],
    ['a blank', '', []],
  ])('reads a cell with %s', (_, cell, issns) => {
    expect(issnsInText(cell)).toEqual(issns);
  });
});

describe('the withdrawn sheets', () => {
  it('give each row its title, ISSNs, date, reason, and sheet', () => {
    const [first] = realEntries('withdrawn-current', WITHDRAWN);
    expect(first).toEqual({
      change: 'withdrawn',
      date: '2026-12-21',
      issns: ['2656-8454'],
      orderDate: '2026-12-21',
      reason: 'Website URL no longer works',
      sheet: WITHDRAWN,
      title: 'Psychocentrum Review',
    });
  });

  it('skip the banner, the header, and blank rows', () => {
    expect(realEntries('withdrawn-current', WITHDRAWN)).toHaveLength(11);
    expect(realEntries('withdrawn-archived', WITHDRAWN_ARCHIVE)).toHaveLength(18);
  });

  it('keep a reason verbatim, trailing space and punctuation included', () => {
    const entries = realEntries('withdrawn-current', WITHDRAWN);
    expect(entryWith(entries, '0719-2177').reason).toBe('Website URL no longer works;');
    expect(entryWith(entries, '2282-4197').reason).toBe(
      'Journal not adhering to Best Practice                ',
    );
  });

  it('keep the ISSN of a row without a title', () => {
    const entry = entryWith(realEntries('withdrawn-current', WITHDRAWN), '1444-3775');
    expect(entry).not.toHaveProperty('title');
    expect(entry.date).toBe('2026-05-16');
  });

  it('keep a row without an ISSN', () => {
    const entry = realEntries('withdrawn-current', WITHDRAWN).find(
      ({ title }) => title === 'Revista Cubana de Educación Superior',
    );
    expect(entry).toMatchObject({ date: '2026-06-01', issns: [] });
  });

  it('read both ISSNs of a cell that holds an old one', () => {
    const entries = realEntries('withdrawn-archived', WITHDRAWN_ARCHIVE);
    expect(entryWith(entries, '2336-0313')).toBe(entryWith(entries, '2658-8218'));
  });

  it('read a date with either part first when one is above 12', () => {
    const entries = realEntries('withdrawn-archived', WITHDRAWN_ARCHIVE);
    expect(entryWith(entries, '1982-8942').date).toBe('2016-10-28');
    expect(entryWith(entries, '2220-9085').date).toBe('2016-08-15');
  });

  it('keep the text of an unread date and sort it by the dated row above', () => {
    const entries = realEntries('withdrawn-archived', WITHDRAWN_ARCHIVE);
    const mistyped = entryWith(entries, '2158-9674');
    expect(mistyped).toMatchObject({ dateText: '12-Aug-0202', orderDate: '2020-08-12' });
    expect(mistyped).not.toHaveProperty('date');
    // The row above both quarters is dated 11 May 2014.
    expect(entryWith(entries, '1736-3918')).toMatchObject({
      dateText: 'Q1, 2014',
      orderDate: '2014-05-11',
    });
    expect(entryWith(entries, '0975-3265').orderDate).toBe('2014-05-11');
  });

  it('sort unread dates above the first dated row by that row', () => {
    const entries = withdrawn(
      ['Top', '1111-1111', 'soon', 'Other'],
      ['Second', '2222-2222', '', 'Other'],
      ['Third', '3333-3333', '9-Aug-2026', 'Other'],
      ['Fourth', '4444-4444', '5/6/2026', 'Other'],
    );
    expect(entries.map(({ date, dateText, orderDate }) => [date, dateText, orderDate])).toEqual([
      [undefined, 'soon', '2026-08-09'],
      [undefined, undefined, '2026-08-09'],
      ['2026-08-09', undefined, '2026-08-09'],
      [undefined, '5/6/2026', '2026-08-09'],
    ]);
  });

  it('leave a blank reason absent', () => {
    expect(withdrawn(['A', '1234-5679', '9-Aug-2026', '  '])[0]).not.toHaveProperty('reason');
  });

  it('give the 2016 removals the date and the reason of their heading', () => {
    const entries = realEntries('removed-2016', REMOVED_2016);
    expect(entries).toHaveLength(6);
    expect(entries[1]).toEqual({
      change: 'withdrawn',
      date: '2016-05-09',
      issns: ['1550-9850', '1931-6569'],
      orderDate: '2016-05-09',
      reason: 'the publisher failed to submit a valid reapplication within the given time frame',
      sheet: REMOVED_2016,
      title: 'AASA Journal of Scholarship and Practice',
    });
    expect(entries.at(-1)).toMatchObject({ issns: ['0798-7269'], title: 'Zootecnia Tropical' });
  });
});

describe('the added sheets', () => {
  it('keep the continuation column under its own name', () => {
    const entries = realEntries('added-current', ADDED);
    expect(entryWith(entries, '2602-2974').continuation).toBe('Yes');
    expect(entryWith(entries, '1390-6542')).not.toHaveProperty('continuation');
    expect(entryWith(entries, '1390-6542')).not.toHaveProperty('reason');
  });

  it('take a blank date as no date, sorted by the row above', () => {
    const entry = entryWith(realEntries('added-current', ADDED), '2444-8656');
    expect(entry.orderDate).toBe('2025-02-19');
    expect(entry).not.toHaveProperty('date');
    expect(entry).not.toHaveProperty('dateText');
  });

  it('sort a run of mistyped years by the dated row above the run', () => {
    const entries = realEntries('added-archived', ADDED_ARCHIVE);
    // Three rows read 28-September-2003 between 28 and 27 September 2023.
    for (const issn of ['2980-9037', '2618-0324', '2583-4932']) {
      expect(entryWith(entries, issn)).toMatchObject({
        dateText: '28-September-2003',
        orderDate: '2023-09-28',
      });
    }
    expect(entryWith(entries, '0005-2310').date).toBe('2023-09-27');
  });

  it('read a month-first date', () => {
    expect(entryWith(realEntries('added-archived', ADDED_ARCHIVE), '1233-6173').date).toBe(
      '2015-03-31',
    );
  });

  it('find no ISSN in a cell that holds a word', () => {
    const entry = realEntries('added-archived', ADDED_ARCHIVE).find(
      ({ title }) => title === 'Plant Sociology',
    );
    expect(entry).toMatchObject({ date: '2020-06-23', issns: [] });
  });
});

describe('the days an entry without a readable date could have', () => {
  /** What the entries hold, by title. */
  const possible = (entries: readonly ChangeEntry[]) =>
    Object.fromEntries(entries.map(({ possibleDates, title }) => [title, possibleDates]));

  it.each<[what: string, name: Sample, source: LogSheet, issn: string, days: object]>([
    [
      'the quarter its text names, wherever it stands',
      'withdrawn-archived',
      WITHDRAWN_ARCHIVE,
      '1736-3918',
      { from: '2014-01-01', to: '2014-03-31' },
    ],
    [
      'the one day of the rows around a mistyped year',
      'withdrawn-archived',
      WITHDRAWN_ARCHIVE,
      '2158-9674',
      { from: '2020-08-12', to: '2020-08-12' },
    ],
    [
      'the days between the rows around a blank',
      'added-current',
      ADDED,
      '2444-8656',
      { from: '2025-02-18', to: '2025-02-19' },
    ],
    [
      'the same days for the first of a run',
      'added-archived',
      ADDED_ARCHIVE,
      '2980-9037',
      { from: '2023-09-27', to: '2023-09-28' },
    ],
    [
      'the same days for the last of a run',
      'added-archived',
      ADDED_ARCHIVE,
      '2583-4932',
      { from: '2023-09-27', to: '2023-09-28' },
    ],
    [
      'any up to the row above, in the last row',
      'added-archived',
      ADDED_ARCHIVE,
      '2283-5687',
      { to: '2015-03-31' },
    ],
  ])('are %s', (_, name, source, issn, days) => {
    expect(entryWith(realEntries(name, source), issn).possibleDates).toEqual(days);
  });

  it('have no later limit above the first dated row', () => {
    const entries = withdrawn(
      ['Top', '', 'soon', 'Other'],
      ['Second', '', '', 'Other'],
      ['Dated', '', '9-Aug-2026', 'Other'],
    );
    expect(possible(entries)).toEqual({
      Dated: undefined,
      Second: { from: '2026-08-09' },
      Top: { from: '2026-08-09' },
    });
  });

  it('have no limit between rows in the wrong order', () => {
    const entries = withdrawn(
      ['Earlier', '', '1-May-2020', 'Other'],
      ['Between', '', '5/6/2020', 'Other'],
      ['Later', '', '2-May-2020', 'Other'],
      ['Below', '', '5/6/2020', 'Other'],
      ['Last', '', '1-April-2020', 'Other'],
    );
    expect(possible(entries)).toEqual({
      Below: { from: '2020-04-01', to: '2020-05-02' },
      Between: {},
      Earlier: undefined,
      Last: undefined,
      Later: undefined,
    });
  });

  it.each<[text: string, days: object]>([
    ['Q1, 2014', { from: '2014-01-01', to: '2014-03-31' }],
    ['q2 2016', { from: '2016-04-01', to: '2016-06-30' }],
    ['Q3,2017', { from: '2017-07-01', to: '2017-09-30' }],
    // The current quarter, which has days to come.
    ['Q4, 2026', { from: '2026-10-01', to: '2026-12-31' }],
    // Before the logs began, or after today, a quarter is a slip like any other date.
    ['Q4, 2013', { from: '2020-05-01', to: '2020-05-03' }],
    ['Q1, 2027', { from: '2020-05-01', to: '2020-05-03' }],
    ['Q5, 2016', { from: '2020-05-01', to: '2020-05-03' }],
    ['before Q1, 2014', { from: '2020-05-01', to: '2020-05-03' }],
    ['2016', { from: '2020-05-01', to: '2020-05-03' }],
  ])('for %j are %j', (text, days) => {
    const entries = withdrawn(
      ['Above', '', '3-May-2020', 'Other'],
      ['Undated', '', text, 'Other'],
      ['Below', '', '1-May-2020', 'Other'],
    );
    expect(possible(entries)).toMatchObject({ Undated: days });
    expect(entries[1]).toMatchObject({ dateText: text, orderDate: '2020-05-03' });
    expect(entries[1]).not.toHaveProperty('date');
  });

  it.each<[what: string, cell: (chars: number) => string]>([
    ['spaces where the year should be', (chars) => `Q1,${' '.repeat(chars)}x`],
    ['quarter after quarter', (chars) => 'Q1, '.repeat(chars / 4)],
  ])(
    'are read in time that grows with the cell: %s',
    (_, cell) => {
      expectLinear((chars) => {
        const bytes = csv([
          WITHDRAWN_HEADER,
          ['Dated', '', '2-May-2020', 'Other'],
          ['Undated', '', cell(chars), 'Other'],
        ]);
        return () => parseLogSheet(bytes, WITHDRAWN, TODAY);
      });
    },
    0,
  );

  it('do not come from another sheet', () => {
    const [bulk] = realEntries('removed-2016', REMOVED_2016);
    expect(bulk).not.toHaveProperty('possibleDates');
    const current = withdrawn(['Dated', '', '2-May-2020', 'Other'], ['Last', '', '', 'Other']);
    const archived = withdrawn(['Old', '', '1-May-2019', 'Other']);
    const log = new ChangeLog([WITHDRAWN, WITHDRAWN_ARCHIVE], [current, archived]);
    expect(possible(log.entries)).toMatchObject({ Last: { to: '2020-05-02' } });
  });
});

describe('spans of days', () => {
  const MAY = { from: '2020-05-01', to: '2020-05-31' };

  it.each<[other: DaySpan, before: boolean, after: boolean]>([
    [{ from: '2020-06-01', to: '2020-06-30' }, true, false],
    [{ from: '2020-06-01' }, true, false],
    [{ from: '2020-05-31' }, false, false],
    [{ from: '2020-05-10', to: '2020-05-10' }, false, false],
    [{ to: '2020-05-01' }, false, false],
    [{ to: '2020-04-30' }, false, true],
    [{}, false, false],
  ])('May ends before %j: %s, and the other way round: %s', (other, before, after) => {
    expect(endsBefore(MAY, other)).toBe(before);
    expect(endsBefore(other, MAY)).toBe(after);
  });
});

describe('a log sheet that is turned down', () => {
  const noHeader = csv([
    ['Title', 'ISSN', 'Date'],
    ['A', '1234-5679', '9-Aug-2026'],
  ]);

  it.each<[what: string, bytes: Uint8Array, source: LogSheet, reason: string, message: RegExp]>([
    ['has no header row', noHeader, WITHDRAWN, 'columns_missing', /no "Journal Title" header/],
    ['is empty', Buffer.alloc(0), WITHDRAWN, 'columns_missing', /no "Journal Title" header/],
    [
      'lacks its ISSN and date columns',
      csv([['Journal Title', 'Reason']]),
      WITHDRAWN,
      'columns_missing',
      /lacks its ISSN column and date column/,
    ],
    [
      'is a withdrawn sheet without reasons',
      csv([['Journal Title', 'ISSN', 'Date Removed']]),
      WITHDRAWN,
      'columns_missing',
      /lacks its Reason column/,
    ],
    [
      'is the 2016 list without its electronic ISSNs',
      csv([['Journal Name', 'P-ISSN']]),
      REMOVED_2016,
      'columns_missing',
      /lacks its E-ISSN column/,
    ],
    [
      'has no date that can be read',
      csv([WITHDRAWN_HEADER, ['A', '1234-5679', 'Q1, 2014', 'Other']]),
      WITHDRAWN,
      'malformed',
      /No row of the sheet has a date/,
    ],
    [
      'has a header and no rows',
      csv([WITHDRAWN_HEADER]),
      WITHDRAWN,
      'malformed',
      /No row of the sheet/,
    ],
    [
      'stops inside a quoted cell',
      Buffer.from('Journal Title,ISSN,Date Removed,Reason\r\n"A, B'),
      WITHDRAWN,
      'malformed',
      /never closes/,
    ],
  ])('%s', (_, bytes, source, reason, message) => {
    const error = thrownBy(() => parseLogSheet(bytes, source, TODAY));
    expect(error).toBeInstanceOf(SourceFileError);
    expect(error).toMatchObject({ message: expect.stringMatching(message), reason });
  });

  it('is not an added sheet without reasons', () => {
    const bytes = csv([
      ['Journal Title', 'ISSN', 'Date Added'],
      ['A', '1234-5679', '9-Aug-2026'],
    ]);
    expect(parseLogSheet(bytes, ADDED, TODAY)).toHaveLength(1);
  });
});

describe('ChangeLog', () => {
  const joined = () =>
    new ChangeLog(LOG_SHEETS.withdrawn, [
      realEntries('withdrawn-current', WITHDRAWN),
      realEntries('withdrawn-archived', WITHDRAWN_ARCHIVE),
      realEntries('removed-2016', REMOVED_2016),
    ]);

  it('joins its sheets newest first and reaches to the newest entry', () => {
    const log = joined();
    const dates = log.entries.map((entry) => entry.orderDate);
    expect(log.entries).toHaveLength(11 + 18 + 6);
    expect(dates).toEqual(dates.toSorted().reverse());
    expect(log.through).toBe('2026-12-21');
    expect(log.since).toBe('2014-05-11');
    expect(log.entries.at(-1)?.orderDate).toBe('2014-05-11');
  });

  it('keeps the order of the sheets within a day', () => {
    const entries = withdrawn(
      ['Upper', '1111-1111', '9-Aug-2026', 'Other'],
      ['Middle', '2222-2222', 'unknown', 'Other'],
      ['Lower', '3333-3333', '9-Aug-2026', 'Other'],
    );
    expect(new ChangeLog([WITHDRAWN], [entries]).entries.map(({ title }) => title)).toEqual([
      'Upper',
      'Middle',
      'Lower',
    ]);
  });

  it('finds the entries of an ISSN or a title newest first, across sheets', () => {
    const current = withdrawn(['Medicina', '1111-1111', '9-Aug-2026', 'Second time']);
    const archived = withdrawn(
      ['The MEDICINA', '1111-1111', '1-June-2018', 'First time'],
      ['Médicina!', '2222-2222', '1-June-2019', 'Another journal'],
      ['', '3333-3333', '1-May-2018', 'No title'],
    );
    const log = new ChangeLog([WITHDRAWN, WITHDRAWN_ARCHIVE], [current, archived]);
    const reasons = (entries: readonly ChangeEntry[]) => entries.map((entry) => entry.reason);
    expect(reasons(log.issns.get('1111-1111'))).toEqual(['Second time', 'First time']);
    expect(reasons(log.titles.get('medicina'))).toEqual([
      'Second time',
      'Another journal',
      'First time',
    ]);
    expect(reasons(log.issns.get('3333-3333'))).toEqual(['No title']);
    expect(log.titles.has('')).toBe(false);
  });
});
