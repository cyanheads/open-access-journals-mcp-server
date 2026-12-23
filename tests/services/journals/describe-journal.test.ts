/**
 * @fileoverview The block every tool with a `detail` input returns for a
 * journal: what a summary holds, which row of the journal file counts, and what
 * is left out when the file can't say.
 * @module tests/services/journals/describe-journal.test
 */

import { describe, expect, it } from 'vitest';
import { JournalRecordSchema } from '@/services/index-api/records.js';
import { describeJournal } from '@/services/journals/describe-journal.js';
import { recordId, sparseRecord } from '../../helpers/simulated-index.js';
import { type JournalCells, parseJournals } from '../files/support.js';

const PRINT = '0000-0019';
const ELECTRONIC = '0000-0027';

const ANNALS = JournalRecordSchema.parse(
  sparseRecord('annals', { eissn: ELECTRONIC, oa_start: 2009, pissn: PRINT, title: 'Annals' }),
);

const ROW = {
  added_on: '2020-01-01',
  fees: { apc_prices: [] },
  issns: { electronic: ELECTRONIC, print: PRINT },
  languages: [],
  licenses: [],
  record_url: `https://doaj.org/toc/${ANNALS.id}`,
  review_process: [],
  subjects: [],
  title: 'Annals',
};
/** What the live record alone gives. */
const LIVE_POLICY = { keywords: [], open_access_since: 2009, urls: {} };

const COUNTED = {
  'Most Recent Article Added': '2026-10-11T12:13:14Z',
  'Number of Article Records': '321',
};
const EDITED = { 'Last updated Date': '2025-09-08T23:59:59Z' };

/** A row of the journal file, which is dated 2026-11-21. */
const inFile = (id: string, issn: string, cells: JournalCells): JournalCells => ({
  'Journal ISSN (print version)': issn,
  'URL in DOAJ': `https://doaj.org/toc/${id}`,
  ...cells,
});

describe('a journal in full', () => {
  it('has the article counts and the last edit of its own row', () => {
    const snapshot = parseJournals([inFile(ANNALS.id, PRINT, { ...COUNTED, ...EDITED })]);
    expect(describeJournal(ANNALS, snapshot, 'full')).toEqual({
      ...ROW,
      policy: {
        ...LIVE_POLICY,
        article_records: { count: 321, latest_added: '2026-10-11', snapshot_date: '2026-11-21' },
        record_updated: { date: '2025-09-08', snapshot_date: '2026-11-21' },
      },
    });
  });

  it.each([
    ['its other ISSN', PRINT, ELECTRONIC],
    ['the same ISSN, further up in the file', PRINT, PRINT],
    ['the same ISSN, after a row under its other one', ELECTRONIC, ELECTRONIC],
  ])('takes nothing from another journal with %s', (_, issn, sharedIssn) => {
    const snapshot = parseJournals([
      inFile(recordId('another'), sharedIssn, {
        'Last updated Date': '2026-07-07T07:07:07Z',
        'Number of Article Records': '9',
      }),
      inFile(ANNALS.id, issn, { ...COUNTED, ...EDITED }),
    ]);
    expect(describeJournal(ANNALS, snapshot, 'full').policy).toMatchObject({
      article_records: { count: 321 },
      record_updated: { date: '2025-09-08' },
    });
  });

  it.each([
    ['there is no file', undefined],
    ['the file has another journal under its ISSNs', [recordId('another'), PRINT]],
    ['the file has neither of its ISSNs', [recordId('another'), '0000-0035']],
    ['its row is blank there', [ANNALS.id, PRINT, {}]],
  ] as const)('has only what its live record gives when %s', (_, row) => {
    const snapshot =
      row && parseJournals([inFile(row[0], row[1], row[2] ?? { ...COUNTED, ...EDITED })]);
    expect(describeJournal(ANNALS, snapshot, 'full')).toEqual({ ...ROW, policy: LIVE_POLICY });
  });

  it('has the count without the last edit, and the last edit without the count', () => {
    const counted = parseJournals([inFile(ANNALS.id, PRINT, { 'Number of Article Records': '0' })]);
    expect(describeJournal(ANNALS, counted, 'full').policy).toEqual({
      ...LIVE_POLICY,
      article_records: { count: 0, snapshot_date: '2026-11-21' },
    });
    const edited = parseJournals([inFile(ANNALS.id, PRINT, EDITED)]);
    expect(describeJournal(ANNALS, edited, 'full').policy).toEqual({
      ...LIVE_POLICY,
      record_updated: { date: '2025-09-08', snapshot_date: '2026-11-21' },
    });
  });
});

describe('a journal in summary', () => {
  it('is its row alone, whatever the file holds', () => {
    const snapshot = parseJournals([inFile(ANNALS.id, PRINT, { ...COUNTED, ...EDITED })]);
    expect(describeJournal(ANNALS, snapshot, 'summary')).toEqual(ROW);
    expect(describeJournal(ANNALS, undefined, 'summary')).toEqual(ROW);
  });
});
