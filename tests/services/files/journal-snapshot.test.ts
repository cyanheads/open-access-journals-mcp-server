/**
 * @fileoverview The journal CSV: what a row keeps, what it leaves absent, when
 * the file is turned down, and the subject tree its rows spell out.
 * @module tests/services/files/journal-snapshot.test
 */

import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { SourceFileError } from '@/services/files/csv-bytes.js';
import { type JournalSnapshot, parseJournalCsv } from '@/services/files/journal-snapshot.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import {
  CSV_NAME,
  csv,
  JOURNAL_COLUMNS,
  type JournalCells,
  journalCsv,
  parseJournals,
  sample,
  thrownBy,
} from './support.js';

const realSample = () => parseJournalCsv(sample('journals'), CSV_NAME);

/** The one journal holding `issn`. */
function journalWith(snapshot: JournalSnapshot, issn: string): SnapshotRow {
  const [row, ...others] = snapshot.issns.get(issn);
  if (!row || others.length > 0) throw new Error(`Expected one journal with ${issn}.`);
  return row;
}

describe('the real file, sampled', () => {
  it('takes its date from the file name and keeps every row', () => {
    const snapshot = realSample();
    expect(snapshot.date).toBe('2026-11-21');
    expect(snapshot.fileName).toBe(CSV_NAME);
    expect(snapshot.rows).toHaveLength(18);
  });

  it('reads a full row', () => {
    expect(journalWith(realSample(), '1932-6203')).toEqual({
      addedAt: '2007-03-30T10:53:19Z',
      alternativeTitle: 'PLOS ONE',
      articleRecords: { count: 376587, latestAdded: '2026-11-21T05:35:11Z' },
      authorKeepsCopyright: true,
      country: 'United States',
      hasApc: true,
      hasOtherCharges: false,
      hasWaiver: true,
      homepage: 'https://journals.plos.org/plosone/',
      issns: ['1932-6203'],
      languages: ['English'],
      licenses: ['CC BY'],
      preserved: true,
      prices: [{ amount: 2477, currency: 'USD' }],
      publisher: 'Public Library of Science (PLoS)',
      recordId: '2fdf1470373343b7bd4f825179c685f5',
      reviewProcess: ['Single anonymous peer review'],
      subjectPaths: ['Medicine', 'Science'],
      title: 'PLoS ONE',
      updatedOn: '2026-02-24',
      weeksToPublication: 29,
    });
  });

  it('keeps every value of a list cell, in the order given', () => {
    const row = journalWith(realSample(), '1982-0194');
    expect(row.languages).toEqual(['Spanish', 'English', 'Portuguese']);
    expect(row.reviewProcess).toEqual([
      'Double anonymous peer review',
      'Open peer review',
      'Single anonymous peer review',
    ]);
  });

  it('keeps the price in each currency', () => {
    expect(journalWith(realSample(), '2000-1967').prices).toEqual([
      { amount: 580, currency: 'SEK' },
      { amount: 65, currency: 'USD' },
      { amount: 55, currency: 'EUR' },
    ]);
  });

  it('keeps the highest of several prices in one currency', () => {
    // The cell reads `1600 BRL; 350 BRL`.
    expect(journalWith(realSample(), '1982-0194').prices).toEqual([
      { amount: 1600, currency: 'BRL' },
    ]);
  });

  it('tells no APC from no charge at all', () => {
    const row = journalWith(realSample(), '1024-2708');
    expect(row).toMatchObject({ hasApc: false, hasOtherCharges: true, prices: [] });
  });

  it('counts no article records as 0, without a latest one', () => {
    expect(journalWith(realSample(), '1024-2708').articleRecords).toEqual({ count: 0 });
  });

  it('reads a title with quotes in another script', () => {
    expect(journalWith(realSample(), '1810-0546').title).toBe(
      'Наукові вісті Національного технічного університету України "Київський політехнічний інститут"',
    );
  });

  it('finds a journal by its print or its electronic ISSN', () => {
    const snapshot = realSample();
    expect(journalWith(snapshot, '0300-9734')).toBe(journalWith(snapshot, '2000-1967'));
    expect(journalWith(snapshot, '0300-9734').issns).toEqual(['0300-9734', '2000-1967']);
    expect(snapshot.issns.get('0000-0000')).toEqual([]);
  });

  it('finds a journal by its title or its alternative title', () => {
    const { titles } = realSample();
    const [byTitle] = titles.get('owl');
    const [byAlternative] = titles.get('florida state university undergraduate research journal');
    expect(byTitle?.title).toBe('The Owl');
    expect(byAlternative).toBe(byTitle);
  });

  it('counts a national library as preservation, and a policy page alone as none', () => {
    const snapshot = realSample();
    expect(journalWith(snapshot, '2952-7597').preserved).toBe(true);
    expect(journalWith(snapshot, '2075-2180').preserved).toBe(false);
  });

  it('reads Journal URL and Other organisation when present, and omits both when blank', () => {
    const snapshot = realSample();
    const owl = snapshot.titles.get('owl')[0];
    expect(owl?.homepage).toBe('https://journals.flvc.org/owl/index');
    expect(owl?.institution).toBe('Florida State University');
    const plos = journalWith(snapshot, '1932-6203');
    expect(plos.homepage).toBe('https://journals.plos.org/plosone/');
    expect('institution' in plos).toBe(false);

    const { rows } = parseJournals([{ 'Journal URL': '', 'Other organisation': '' }]);
    expect(rows[0] && 'homepage' in rows[0]).toBe(false);
    expect(rows[0] && 'institution' in rows[0]).toBe(false);
  });

  it('collects distinct non-empty Other organisation values on institutions', () => {
    const snapshot = realSample();
    expect(snapshot.institutions).toEqual([
      ...new Set(snapshot.rows.flatMap((row) => (row.institution ? [row.institution] : []))),
    ]);
    expect(snapshot.institutions).toContain('Florida State University');

    const custom = parseJournals([
      { 'Other organisation': 'Universidade de São Paulo' },
      { 'Other organisation': 'Universidade de São Paulo' },
      { 'Other organisation': '' },
      { 'Other organisation': 'Borsa İstanbul Anonim Sirketi' },
      { 'Other organisation': '   ' },
    ]);
    expect(custom.institutions).toEqual([
      'Universidade de São Paulo',
      'Borsa İstanbul Anonim Sirketi',
    ]);
  });
});

describe('a sparse row', () => {
  it('keeps every value it lacks absent, never false or 0', () => {
    const { rows } = parseJournals([
      {
        'Journal title': 'Bare Journal',
        'URL in DOAJ': 'https://doaj.org/toc/abc123',
        'Added on Date': '2024-05-06T07:08:09Z',
        'Journal EISSN (online version)': '2045-2322',
      },
    ]);
    // `preserved` is a fact even here: no service and no library is named.
    expect(rows).toStrictEqual([
      {
        addedAt: '2024-05-06T07:08:09Z',
        issns: ['2045-2322'],
        languages: [],
        licenses: [],
        preserved: false,
        prices: [],
        recordId: 'abc123',
        reviewProcess: [],
        subjectPaths: [],
        title: 'Bare Journal',
      },
    ]);
  });

  it.each(['No', ''])('ignores a price when the APC column reads %j', (apc) => {
    const { rows } = parseJournals([{ APC: apc, 'APC amount': '1200 USD' }]);
    expect(rows[0]?.prices).toEqual([]);
  });

  it('keeps an APC without a price as an APC', () => {
    const { rows } = parseJournals([{ APC: 'Yes' }]);
    expect(rows[0]).toMatchObject({ hasApc: true, prices: [] });
  });

  it('reads a price with decimals', () => {
    const { rows } = parseJournals([{ APC: 'Yes', 'APC amount': '99.5 USD; 100 USD;90 EUR' }]);
    expect(rows[0]?.prices).toEqual([
      { amount: 100, currency: 'USD' },
      { amount: 90, currency: 'EUR' },
    ]);
  });

  it('ignores a blank line', () => {
    const { rows } = parseJournalCsv(
      Buffer.concat([journalCsv([{}, {}]), Buffer.from('\r\n')]),
      CSV_NAME,
    );
    expect(rows.map((row) => row.title)).toEqual(['Journal 1', 'Journal 2']);
  });
});

describe('unreadable values', () => {
  /** Readable in every column that promises a form. */
  const readable: JournalCells = {
    'Journal ISSN (print version)': '1932-6203',
    'Journal EISSN (online version)': '2045-2322',
    'Author holds copyright without restrictions': 'Yes',
    'Average number of weeks between article submission and publication': '12',
    APC: 'Yes',
    'APC amount': '1200 USD',
    'Journal waiver policy (for developing country authors etc)': 'Yes',
    'Has other fees': 'Yes',
    'Last updated Date': '2026-02-24T15:59:14Z',
    'Number of Article Records': '5',
    'Most Recent Article Added': '2026-11-21T05:35:11Z',
  };
  const columns: [column: string, unreadable: string, read: (row: SnapshotRow) => unknown][] = [
    ['Journal ISSN (print version)', 'pending', (row) => row.issns.includes('1932-6203')],
    ['Journal EISSN (online version)', 'pending', (row) => row.issns.includes('2045-2322')],
    [
      'Author holds copyright without restrictions',
      'Partly',
      (row) => row.authorKeepsCopyright !== undefined,
    ],
    [
      'Average number of weeks between article submission and publication',
      '3 months',
      (row) => row.weeksToPublication !== undefined,
    ],
    ['APC', 'TRUE', (row) => row.hasApc !== undefined],
    ['APC amount', 'USD 1200', (row) => row.prices.length > 0],
    [
      'Journal waiver policy (for developing country authors etc)',
      'Sometimes',
      (row) => row.hasWaiver !== undefined,
    ],
    ['Has other fees', 'Y', (row) => row.hasOtherCharges !== undefined],
    ['Last updated Date', '24/02/2026', (row) => row.updatedOn !== undefined],
    ['Number of Article Records', '1,200', (row) => row.articleRecords !== undefined],
    [
      'Most Recent Article Added',
      'last week',
      (row) => row.articleRecords?.latestAdded !== undefined,
    ],
  ];
  const rowsWith = (bad: number, cells: JournalCells) =>
    Array.from({ length: 200 }, (_, i) => ({ ...readable, ...(i < bad ? cells : {}) }));

  it.each(columns)('one in 200 rows under "%s" is absent from its row', (column, text, isRead) => {
    const { rows } = parseJournals(rowsWith(1, { [column]: text }));
    expect(rows).toHaveLength(200);
    expect(rows.slice(0, 2).map(isRead)).toEqual([false, true]);
  });

  it.each(columns)('one row in 100 under "%s" is let through', (column, text) => {
    expect(parseJournals(rowsWith(2, { [column]: text })).rows).toHaveLength(200);
  });

  it.each(columns)('more than one row in 100 under "%s" rejects the file', (column, text) => {
    const error = thrownBy(() => parseJournals(rowsWith(3, { [column]: text })));
    expect(error).toBeInstanceOf(SourceFileError);
    expect(error).toMatchObject({
      message: expect.stringContaining(`"${column}"`),
      reason: 'malformed',
    });
  });

  it('counts a row once, however many of its quotes cannot be read', () => {
    const { rows } = parseJournals(rowsWith(1, { 'APC amount': 'USD 9; EUR 8; GBP 7' }));
    expect(rows).toHaveLength(200);
  });

  it('keeps the quotes of a cell that can be read', () => {
    const { rows } = parseJournals(rowsWith(1, { 'APC amount': 'on request; 800 EUR' }));
    expect(rows[0]?.prices).toEqual([{ amount: 800, currency: 'EUR' }]);
  });
});

describe('a file that is turned down', () => {
  it.each([
    ['title', 'Journal title', ''],
    ['title of spaces', 'Journal title', '   '],
    ['page URL', 'URL in DOAJ', ''],
    ['page URL without a record ID', 'URL in DOAJ', 'https://doaj.org/toc/'],
    ['date added', 'Added on Date', ''],
    ['date added that is no instant', 'Added on Date', '21 November 2026'],
  ])('has a row with a blank or unusable %s', (_, column, text) => {
    const rows = [{}, { [column]: text }, {}];
    // The header is record 1, so the second journal is record 3.
    expect(thrownBy(() => parseJournals(rows))).toMatchObject({
      message: `Record 3 of the journal CSV holds an unexpected value under "${column}".`,
      reason: 'malformed',
    });
  });

  it('lacks a column, which the message names', () => {
    const text = sample('journals').toString('utf8');
    const bytes = Buffer.from(text.replace(',LCC Codes,', ',LCC,').replace(',APC,', ',Fees,'));
    expect(thrownBy(() => parseJournalCsv(bytes, CSV_NAME))).toMatchObject({
      message: expect.stringMatching(/: APC; LCC Codes\.$/),
      reason: 'columns_missing',
    });
  });

  it('lacks the column that dates the last edit', () => {
    const text = sample('journals').toString('utf8').replace(',Last updated Date,', ',Updated,');
    expect(thrownBy(() => parseJournalCsv(Buffer.from(text), CSV_NAME))).toMatchObject({
      message: 'The journal CSV lacks columns this server reads: Last updated Date.',
      reason: 'columns_missing',
    });
  });

  it('is an HTML page', () => {
    const page = Buffer.from('<!DOCTYPE html>\n<html><body>Busy</body></html>\n');
    expect(thrownBy(() => parseJournalCsv(page, CSV_NAME))).toMatchObject({
      message: 'The answer is not the journal CSV: none of its columns are there.',
      reason: 'columns_missing',
    });
  });

  it('stops in the middle of a record', () => {
    const bytes = sample('journals');
    expect(
      thrownBy(() => parseJournalCsv(bytes.subarray(0, bytes.length - 300), CSV_NAME)),
    ).toMatchObject({ reason: 'malformed' });
  });

  it.each(['journals.csv', 'doaj_journalcsv_20261341_2320_utf8.csv'])(
    'has a name without a date: %s',
    (fileName) => {
      expect(thrownBy(() => parseJournalCsv(sample('journals'), fileName))).toMatchObject({
        message: "The journal file's name holds no date.",
        reason: 'malformed',
      });
    },
  );

  it('is not turned down for the order of its columns', () => {
    const cells: JournalCells = {
      'Journal title': 'Backwards',
      'URL in DOAJ': 'https://doaj.org/toc/b1',
      'Added on Date': '2020-01-02T03:04:05Z',
      Publisher: 'Mirror Press',
    };
    const columns = JOURNAL_COLUMNS.toReversed();
    const bytes = csv([columns, columns.map((name) => cells[name] ?? '')]);
    expect(parseJournalCsv(bytes, CSV_NAME).rows[0]).toMatchObject({
      publisher: 'Mirror Press',
      recordId: 'b1',
      title: 'Backwards',
    });
  });
});

describe('subjects', () => {
  const filed = (codes: string, subjects: string): JournalCells => ({
    'LCC Codes': codes,
    Subjects: subjects,
  });

  it('build the tree of the sampled journals, with every level counted', () => {
    // Counted by hand from the 18 rows' two subject columns.
    const library = 'Bibliography. Library science. Information resources';
    const machines = 'Science: Mathematics: Instruments and machines';
    expect(
      realSample().subjects.entries.map(({ path, code, journals }) => [path, code, journals]),
    ).toEqual([
      [library, 'Z', 2],
      [`${library}: Bibliography`, undefined, 1],
      ['Fine Arts', undefined, 1],
      ['General Works', 'A', 1],
      ['Medicine', 'R', 6],
      ['Medicine: Medicine (General)', undefined, 2],
      ['Medicine: Medicine (General): General works', 'R5-130.5', 2],
      ['Medicine: Nursing', 'RT1-120', 1],
      ['Science', 'Q', 7],
      ['Science: Mathematics', 'QA1-939', 2],
      [machines, undefined, 1],
      [`${machines}: Electronic computers. Computer science`, undefined, 1],
      ['Science: Science (General)', undefined, 1],
      ['Social Sciences', 'H', 6],
      ['Social Sciences: Commerce', 'HF1-6182', 1],
      ['Social Sciences: Social sciences (General)', undefined, 1],
      ['Social Sciences: Societies', undefined, 1],
      ['Social Sciences: Societies: secret, benevolent, etc.', 'HS1-3371', 1],
      ['Technology', undefined, 1],
      ['Technology: Chemical technology', 'TP1-1185', 1],
    ]);
  });

  it('name the last level and the level above it', () => {
    const { byPath } = realSample().subjects;
    expect(byPath.get('Medicine: Medicine (General): General works')).toMatchObject({
      parentPath: 'Medicine: Medicine (General)',
      term: 'General works',
    });
    expect(byPath.get('Medicine')).toMatchObject({ term: 'Medicine' });
    expect(byPath.get('Medicine')).not.toHaveProperty('parentPath');
  });

  it('learn no code from a row whose two columns differ in length', () => {
    const { subjects } = parseJournals([filed('N|NX1-820', 'Fine Arts: Arts in general')]);
    expect(subjects.entries.map((entry) => entry.path)).toEqual([
      'Fine Arts',
      'Fine Arts: Arts in general',
    ]);
    expect(subjects.entries.every((entry) => !('code' in entry))).toBe(true);
    expect(subjects.byCode.size).toBe(0);
  });

  it('put back a subject the path column leaves out beside another', () => {
    // The Owl is filed under H, Q, and N, and its paths read `Social Sciences | Fine Arts`.
    const { subjectPaths } = journalWith(realSample(), '2693-5759');
    expect(subjectPaths.toSorted()).toEqual(['Fine Arts', 'Science', 'Social Sciences']);
  });

  it('put back a subject whose name only begins the name beside it', () => {
    const books = 'Music and books on Music';
    const { rows } = parseJournals([
      filed('M1-5000', `${books}: Music`),
      filed('M1-5000|MT1-960', `${books}: Musical instruction and study`),
    ]);
    expect(rows[1]?.subjectPaths.toSorted()).toEqual([
      `${books}: Music`,
      `${books}: Musical instruction and study`,
    ]);
  });

  it('do not repeat a parent whose child is on the row', () => {
    // The row reads `Q|Q1-390|H|H1-99` and names only the two children.
    expect(journalWith(realSample(), '0038-2353').subjectPaths).toEqual([
      'Science: Science (General)',
      'Social Sciences: Social sciences (General)',
    ]);
  });

  it('count a journal filed on a parent and on its child once in the parent', () => {
    const { rows, subjects } = parseJournals([
      filed('R|RT1-120', 'Medicine | Medicine: Nursing'),
      filed('RT1-120', 'Medicine: Nursing'),
      filed('RT1-120|RK1-715', 'Medicine: Nursing | Medicine: Dentistry'),
    ]);
    expect(rows[0]?.subjectPaths).toEqual(['Medicine', 'Medicine: Nursing']);
    expect(subjects.entries.map((entry) => [entry.path, entry.code, entry.journals])).toEqual([
      ['Medicine', 'R', 3],
      ['Medicine: Dentistry', 'RK1-715', 1],
      ['Medicine: Nursing', 'RT1-120', 3],
    ]);
  });

  it('are found by path, term, or code', () => {
    const { byCode, byKey, byPath } = parseJournals([
      filed('RT1-120', 'Medicine: Nursing'),
    ]).subjects;
    const nursing = byPath.get('Medicine: Nursing');
    expect(nursing).toMatchObject({ code: 'RT1-120', term: 'Nursing' });
    expect(byCode.get('RT1-120')).toBe(nursing);
    expect(byKey.get('nursing')).toBe(nursing);
    expect(byKey.get('medicine nursing')).toBe(nursing);
  });

  it('leave a term on two paths to its path or code', () => {
    const { byKey } = parseJournals([
      filed('K1-10', 'Law: History'),
      filed('Q1-10', 'Science: History'),
    ]).subjects;
    expect(byKey.has('history')).toBe(false);
    expect(byKey.get('law history')?.code).toBe('K1-10');
    expect(byKey.get('science history')?.code).toBe('Q1-10');
  });

  it('give a term that is also a whole top-level path to that path', () => {
    const { byKey } = realSample().subjects;
    expect(byKey.get('general works')).toMatchObject({ code: 'A', path: 'General Works' });
  });
});
