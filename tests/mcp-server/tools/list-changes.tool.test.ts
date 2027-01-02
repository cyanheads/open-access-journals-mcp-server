/**
 * @fileoverview `oajournals_list_changes` through its contract: each list, its
 * filters, the live check of its rows, paging, failures, and both surfaces.
 * @module tests/mcp-server/tools/list-changes.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listChangesTool } from '@/mcp-server/tools/definitions/list-changes.tool.js';
import { createHistoricalJournalsArchive } from '@/services/files/historical-journals.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { PLOS_ONE } from '../../fixtures/index-controls.js';
import { FILES_RECOVERY, FILES_UNAVAILABLE, invalidCursor } from '../../fixtures/texts.js';
import { CALL_BUDGET_MS } from '../../helpers/call-context.js';
import { HOUR_MS, useFakeClock } from '../../helpers/fake-clock.js';
import { readBack } from '../../helpers/markdown.js';
import { type SimulatedIndex, simulateIndex, sparseRecord } from '../../helpers/simulated-index.js';
import { answerOf, failureOf, movedTo, textOf, walkPages } from '../../helpers/tool-call.js';
import { hang, htmlPage, isIndexRequest, refuseConnection } from '../../helpers/upstream.js';
import {
  csv,
  csvFileAnswer,
  type Endpoint,
  fakeUpstream,
  heldAnswer,
  htmlAnswer,
  journalCsv,
  sheetAnswer,
  type Upstream,
  withdrawnSheet,
} from '../../services/files/support.js';

const clock = useFakeClock();

const CURRENT_LOG =
  'https://docs.google.com/spreadsheets/d/1Kv3MbgFSgtSDnEGkA2JacrSjunRu0umHeZCtcMeqO5E/edit';
const ARCHIVED_LOG =
  'https://docs.google.com/spreadsheets/d/183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/edit';
const CLAIMS =
  'https://docs.google.com/spreadsheets/d/1Y_Sza4rPDkf-NNX9kwiErGrKeNTM75md9B63A_gVpaQ/edit#gid=0';
const BULK_REASON =
  'the publisher failed to submit a valid reapplication within the given time frame';

type Input = z.input<typeof listChangesTool.input>;
type Change = z.infer<typeof listChangesTool.output>['changes'][number];
interface Page {
  changes: Change[];
  filters_applied: Record<string, boolean | number | string | string[]>;
  listed_now_checked: boolean;
  log_through: string;
  next_cursor?: string;
  notice?: string;
  order_applied: string;
  source_name: string;
  source_urls: string[];
  total: number;
}

let files: Upstream;
let index: SimulatedIndex;
/** Answers the live index. */
let answerSearch: (request: Request) => Promise<Response> | Response;

beforeEach(() => {
  files = fakeUpstream();
  index = simulateIndex([PLOS_ONE]);
  answerSearch = index.respond;
  initServices({
    fetch: async (input, init) => {
      const request = new Request(input, init);
      return isIndexRequest(request) ? answerSearch(request) : files.fetch(request);
    },
    leastJournals: 1,
    now: clock.now,
  });
});
afterEach(() => {
  disposeServices();
  expect(files.requested()).not.toContain('unexpected');
});

const call = (input: Input = {}, context: { signal?: AbortSignal } = {}) =>
  clock.settle(runToolContract(listChangesTool, input, { context }));

const list = async (input: Input = {}) => answerOf<Page>(await call(input));
const failure = async (input: Input) => failureOf(await call(input));

const titles = ({ changes }: { changes: Change[] }) => changes.map(({ title }) => title);

type Withdrawal = [title: string, issn: string, date: string, reason: string];

/** Two entries that end every log served by {@link serveWithdrawals}. */
const OLDEST = ['Removed in bulk', 'Oldest'];

/** Serves these as the current withdrawals, above one entry in each archived sheet. */
function serveWithdrawals(rows: readonly Withdrawal[]): void {
  files.answers['withdrawn-current'] = withdrawnSheet(rows);
  files.answers['withdrawn-archived'] = withdrawnSheet([
    ['Oldest', '', '11-May-2014', 'Ceased publishing'],
  ]);
  files.answers['removed-2016'] = sheetAnswer(
    csv([
      ['Journal Name', 'E-ISSN', 'P-ISSN'],
      ['Removed in bulk', '', ''],
    ]),
  );
}

/** Follows the cursors to the end, with the next of `limits` on each page. */
const walk = (input: Input, limits: readonly number[]) =>
  walkPages(
    (paging) => list({ ...input, ...paging }),
    ({ next_cursor }) => next_cursor,
    limits,
  );

const UNDATED = (count: number) =>
  `Entries that could fall in this window, left out because their date could not be read: ${count}.`;

describe('withdrawals', () => {
  it('come from all three sheets, the newest first', async () => {
    const page = await list({ limit: 100 });
    expect(page).toMatchObject({
      listed_now_checked: true,
      log_through: '2026-12-21',
      order_applied: 'Newest first.',
      source_name: 'DOAJ change log and archived change log, withdrawn journals',
      source_urls: [
        `${CURRENT_LOG}#gid=2104690845`,
        `${ARCHIVED_LOG}#gid=1650882189`,
        `${ARCHIVED_LOG}#gid=1678073646`,
      ],
      total: 35,
    });
    expect(page).not.toHaveProperty('notice');
    expect(page).not.toHaveProperty('next_cursor');
    expect(page.changes.map(({ date, title }) => [title, date])).toEqual([
      ['Psychocentrum Review', '2026-12-21'],
      ['Conflict & Communication Online', '2026-12-14'],
      ['Giornale italiano di educazione alla salute, sport e didattica inclusiva', '2026-12-14'],
      ['European Journal of STEM Education', '2026-08-12'],
      ['Revista CIS', '2026-08-10'],
      ['Lingua Franca: Jurnal Bahasa, Sastra, dan Pengajarannya', '2026-08-10'],
      ['Vok@Sindo: Jurnal Ilmu-Ilmu Terapan dan Hasil Karya Nyata', '2026-08-09'],
      ['Revista Cubana de Educación Superior', '2026-06-01'],
      [undefined, '2026-05-16'],
      ['Archivio Italiano di Urologia e Andrologia', '2025-03-26'],
      ['Egyptian Journal of Basic and Clinical Pharmacology', '2024-02-01'],
      ['Artvin Çoruh Üniversitesi Orman Fakültesi Dergisi', '2024-01-31'],
      [
        'Integrative Journal of Medical Sciences (old title: International Journal of Medicine and Surgery)',
        '2020-12-23',
      ],
      ['Entomologia', '2020-08-12'],
      // Its date can't be right, so it keeps the place it has in the sheet.
      ['Cross-Currents: East Asian History and Culture Review', undefined],
      ['Wine Studies', '2020-08-12'],
      ['Journal of Psychiatry and Brain Science', '2019-11-26'],
      ['e-International Journal of Educational Research', '2017-04-25'],
      ['Geografia em Questão', '2016-10-28'],
      ['Retrovirology : Research and Treatment', '2016-10-26'],
      ['African Journal of Pharmacy and Pharmacology', '2016-09-06'],
      ['International Journal of New Computer Architectures and their Applications', '2016-08-15'],
      ['Interdisciplinary Journal of e-Learning and Learning Objects', '2016-08-15'],
      ['16:9 : a Danish Journal of Film Studies', '2016-05-09'],
      ['AASA Journal of Scholarship and Practice', '2016-05-09'],
      ['Academia Journal of Environmental Sciences', '2016-05-09'],
      ['Journal of Indian Association for Child and Adolescent Mental Health', '2016-05-09'],
      ['Journal of Infection in Developing Countries', '2016-05-09'],
      ['Zootecnia Tropical', '2016-05-09'],
      ['Advances in Petroleum Exploration and Development', '2015-10-23'],
      ['Accounting and Finance Research', '2015-09-11'],
      ['Annals of Innovation and Entrepreneurship', '2014-05-11'],
      ['Mechanical Circulatory Support', '2014-05-11'],
      ['Acta Societatis Martensis', undefined],
      ['Advances in Information Mining', undefined],
    ]);
  });

  it('keep what each row says, and leave out what it does not', async () => {
    index.records.push(
      sparseRecord('Conflict', { pissn: '1618-0747' }),
      // Listed again under the older of the two ISSNs in the log.
      sparseRecord('Integrative', { eissn: '2336-0313' }),
    );
    const { changes } = await list({ limit: 100 });
    const row = (title: string | undefined) => changes.find((change) => change.title === title);
    expect(row('Conflict & Communication Online')).toEqual({
      date: '2026-12-14',
      issns: ['1618-0747'],
      journal_file: {
        as_of: '2026-10-27',
        country: 'Germany',
        issns: ['1618-0747'],
        publisher: 'Berlin Regener Publishing House',
        subjects: [
          'Philosophy. Psychology. Religion: Psychology',
          'Social Sciences: Sociology (General)',
        ],
        title: 'Conflict & Communication Online',
      },
      listed_now: true,
      reason: 'Ceased publishing',
      title: 'Conflict & Communication Online',
    });
    expect(changes[12]).toEqual({
      date: '2020-12-23',
      issns: ['2658-8218', '2336-0313'],
      listed_now: true,
      reason: 'Journal not adhering to Best practice',
      title: expect.stringMatching(/^Integrative/),
    });
    // Without an ISSN there is nothing to look up.
    expect(row('Revista Cubana de Educación Superior')).toEqual({
      date: '2026-06-01',
      issns: [],
      reason: 'Journal not adhering to Best practice',
      title: 'Revista Cubana de Educación Superior',
    });
    expect(changes[8]).toEqual({
      date: '2026-05-16',
      issns: ['1444-3775'],
      listed_now: false,
      reason: expect.stringMatching(/^Journal has transferred/),
    });
    // The space after the reason is the log's own.
    expect(row('Archivio Italiano di Urologia e Andrologia')?.reason).toMatch(
      /^Journal not adhering to Best Practice +$/,
    );
    expect(row('Cross-Currents: East Asian History and Culture Review')).toEqual({
      date_text: '12-Aug-0202',
      issns: ['2158-9674'],
      journal_file: {
        as_of: '2021-04-30',
        country: 'United States',
        issns: ['2158-9666', '2158-9674'],
        publisher: 'University of Hawaii Press',
        subjects: ['History (General) and history of Europe: History of Asia'],
        title: 'Cross-Currents: East Asian History and Culture Review',
      },
      listed_now: false,
      reason: 'Ceased publishing',
      title: 'Cross-Currents: East Asian History and Culture Review',
    });
    expect(row('AASA Journal of Scholarship and Practice')).toEqual({
      date: '2016-05-09',
      issns: ['1550-9850', '1931-6569'],
      journal_file: {
        as_of: '2015-09-09',
        country: 'United States',
        issns: ['1550-9850', '1931-6569'],
        publisher: 'American Association of School Administrators',
        subjects: ['Education: Education (General)'],
        title: 'AASA Journal of Scholarship and Practice',
      },
      listed_now: false,
      reason: BULK_REASON,
      title: 'AASA Journal of Scholarship and Practice',
    });
  });

  it('are what a blank or missing change asks for, 25 to a page', async () => {
    const page = await list({ change: ' ' as 'added' });
    expect(page.source_name).toContain('withdrawn journals');
    expect(page.changes).toHaveLength(25);
    expect(page.next_cursor).toBeDefined();
  });

  it('do not need the other lists', async () => {
    await list();
    expect(files.requested().toSorted()).toEqual([
      'csv-file',
      'csv-link',
      'removed-2016',
      'withdrawn-archived',
      'withdrawn-current',
    ]);
  });
});

describe('additions', () => {
  it('come from both sheets, with the note on a continued journal', async () => {
    const page = await list({ change: 'added', limit: 9 });
    expect(page).toMatchObject({
      log_through: '2026-12-21',
      order_applied: 'Newest first.',
      source_name: 'DOAJ change log and archived change log, added journals',
      source_urls: [`${CURRENT_LOG}#gid=0`, `${ARCHIVED_LOG}#gid=0`],
      total: 31,
    });
    expect(
      page.changes.map(({ continuation, date, title }) => [title, date, continuation]),
    ).toEqual([
      ['Enfoque UTE', '2026-12-21', undefined],
      ['Адам әлемі', '2026-12-21', undefined],
      ['Türk Yoğun Bakım Dergisi', '2026-12-16', 'Yes'],
      ['Journal of Comments and Replications in Economics', '2026-08-13', 'Yes'],
      ['İmgelem', '2025-02-19', undefined],
      ['Applied Mathematics and Nonlinear Sciences', undefined, undefined],
      ['Discover Soil', '2025-02-18', undefined],
      ['AUT Journal of Mathematics and Computing', '2024-02-01', undefined],
      ['Studia Ekonomiczne i Regionalne', '2024-02-01', undefined],
    ]);
    // A blank date has no text to show either.
    expect(page.changes[5]).toEqual({
      issns: ['2444-8656'],
      journal_file: {
        as_of: '2024-03-28',
        country: 'Poland',
        issns: ['2444-8656'],
        publisher: 'Sciendo',
        subjects: ['Science: Mathematics'],
        title: 'Applied Mathematics and Nonlinear Sciences',
      },
      listed_now: false,
      title: 'Applied Mathematics and Nonlinear Sciences',
    });
    expect(page.changes.some((change) => 'reason' in change)).toBe(false);
  });
});

describe('false claims', () => {
  it('keep the order of their list, without dates', async () => {
    index.records.push(sparseRecord('aBIOTECH', { eissn: '2662-1738' }));
    const page = await list({ change: 'false_claim' });
    expect(page).toMatchObject({
      listed_now_checked: true,
      log_through: '2026-12-18',
      order_applied: "In the list's own order.",
      source_name: 'DOAJ false-claims list',
      source_urls: [CLAIMS],
      total: 11,
    });
    expect(page.changes).toEqual([
      { issns: ['2662-1738'], listed_now: true, title: 'aBIOTECH' },
      { issns: ['3030-9522'], listed_now: false, title: 'Abjad' },
      { issns: [], title: 'Al-Hikmah' },
      { issns: ['3165-4827'], listed_now: false },
      { issns: [], title: 'Applied Research in Animal Reproduction' },
      { issns: [], title: 'BONFRING' },
      { issns: [], title: 'EPUB Solutions Private Limited (publisher)' },
      { issns: [], title: 'Global Journal of Arts, Humanities and Social Sciences (GJAHSS)' },
      { issns: [], title: 'IAEME Publication (publisher)' },
      { issns: ['1726-6890'], listed_now: false, title: 'IJ Pharmaceutical Research' },
      { issns: ['2790-6183'], listed_now: false, title: 'Negotium' },
    ]);
  });

  it('say so when the list states no date', async () => {
    files.answers['false-claims'] = sheetAnswer(
      csv([
        ['Journal Title', 'ISSN'],
        ['Abjad', ''],
      ]),
    );
    const result = await call({ change: 'false_claim' });
    expect(result.structuredContent).toMatchObject({ log_through: 'not recorded', total: 1 });
    expect(textOf(result)).toMatch(/\*\*Source reaches:\*\* `?not recorded/);
  });
});

describe('a date filter', () => {
  it.each<[dates: Input, found: string[], undated: number]>([
    [
      { since: '2026-08-10', until: '2026-08-12' },
      ['European Journal of STEM Education', 'Revista CIS', 'Lingua Franca'],
      0,
    ],
    [{ since: '2026-08-12', until: '2026-08-12' }, ['European Journal of STEM Education'], 0],
    [{ since: '2026-12-14' }, ['Psychocentrum Review', 'Conflict', 'Giornale italiano'], 0],
    [{ since: '2026-12-15' }, ['Psychocentrum Review'], 0],
    [
      { until: '2014-05-11' },
      ['Annals of Innovation and Entrepreneurship', 'Mechanical Circulatory Support'],
      2,
    ],
    [{ since: '2016-08-16', until: '2016-10-25' }, ['African Journal of Pharmacy'], 0],
    [{ since: '2020-08-12', until: '2020-08-12' }, ['Entomologia', 'Wine Studies'], 1],
  ])('%j takes in its own days', async (dates, found, undated) => {
    const page = await list(dates);
    expect(page.total).toBe(found.length);
    page.changes.forEach(({ title }, i) => {
      expect(title?.startsWith(found[i] as string)).toBe(true);
    });
    expect(page.notice).toBe(undated ? UNDATED(undated) : undefined);
  });

  it.each<[dates: Input, undated: number]>([
    // Two entries read "Q1, 2014".
    [{ since: '2014-03-31', until: '2015-12-31' }, 2],
    [{ since: '2014-04-01', until: '2015-12-31' }, 0],
    // One stands between two of 12 August 2020.
    [{ since: '2020-01-01', until: '2020-12-31' }, 1],
    [{ since: '2019-01-01', until: '2020-08-11' }, 0],
    [{ since: '2020-08-13', until: '2020-12-31' }, 0],
    // One blank stands between 19 and 18 February 2025, below a row of 2026.
    [{ change: 'added', since: '2025-02-19' }, 1],
    [{ change: 'added', since: '2025-02-20' }, 0],
    [{ change: 'added', since: '2024-01-01', until: '2025-02-18' }, 1],
    [{ change: 'added', since: '2024-01-01', until: '2025-02-17' }, 0],
    // Three between 28 and 27 September 2023, and one between 4 and 3 July.
    [{ change: 'added', since: '2023-07-01', until: '2023-09-30' }, 4],
    [{ change: 'added', since: '2023-07-05', until: '2023-09-30' }, 3],
    // The last row, below one of 31 March 2015.
    [{ change: 'added', until: '2015-03-31' }, 1],
    [{ change: 'added', since: '2015-04-01', until: '2015-12-31' }, 0],
  ])('%j counts the unread dates that could be in it: %s', async (dates, undated) => {
    const page = await list({ ...dates, limit: 100 });
    expect(page.total).toBeGreaterThan(0);
    expect(page.changes.every(({ date }) => date !== undefined)).toBe(true);
    expect(page.notice).toBe(undated ? UNDATED(undated) : undefined);
  });

  it.each<[dates: Input]>([
    [{ since: '2026-01-01' }],
    [{ since: '2024-01-01', until: '2024-12-31' }],
    [{ until: '2016-12-31' }],
  ])('%j counts an entry between rows in the wrong order', async (dates) => {
    serveWithdrawals([
      ['First', '', '1-December-2026', 'Inactive'],
      ['Out of order', '', '1-May-2020', 'Inactive'],
      ['Unread', '', '5/6/2020', 'Inactive'],
      ['Third', '', '1-February-2024', 'Inactive'],
    ]);
    const page = await list(dates);
    expect(page.total).toBeGreaterThan(0);
    expect(titles(page)).not.toContain('Unread');
    expect(page.notice).toBe(UNDATED(1));
  });

  it('with its bounds reversed is read the other way round', async () => {
    const page = await list({ since: '2026-08-12', until: '2026-08-10' });
    expect(titles(page)).toEqual(titles(await list({ since: '2026-08-10', until: '2026-08-12' })));
    expect(page.total).toBe(3);
    expect(page.notice).toBe(
      'since 2026-08-12 is after until 2026-08-10, so the two were swapped.',
    );
    expect((await list({ since: '2020-12-31', until: '2020-01-01' })).notice).toBe(
      `since 2020-12-31 is after until 2020-01-01, so the two were swapped. ${UNDATED(1)}`,
    );
  });

  it('leaves out unread dates among the entries that fit the other filters', async () => {
    const page = await list({ since: '2014-03-19', title_contains: 'advances in' });
    expect(titles(page)).toEqual(['Advances in Petroleum Exploration and Development']);
    expect(page.notice).toBe(UNDATED(1));
    // Of the two quarters and the mistyped year, one is of a journal that is inactive.
    expect((await list({ reason_contains: 'inactive', since: '2014-03-19' })).notice).toBe(
      UNDATED(1),
    );
  });

  it('counts unread and blank dates of additions too', async () => {
    const page = await list({ change: 'added', limit: 100, since: '2014-03-19' });
    expect(page.total).toBe(25);
    expect(page.changes.every(({ date }) => date !== undefined)).toBe(true);
    expect(page.notice).toBe(UNDATED(6));
  });

  it('is needed for that notice', async () => {
    expect(await list({ title_contains: 'advances in' })).toMatchObject({ total: 2 });
    expect(await list({ title_contains: 'advances in' })).not.toHaveProperty('notice');
  });
});

describe('words in a title or a reason', () => {
  it.each<[input: Input, found: string[]]>([
    [{ title_contains: 'coruh UNIVERSITESI' }, ['Artvin Çoruh Üniversitesi Orman']],
    [{ title_contains: 'Çoruh' }, ['Artvin Çoruh Üniversitesi Orman']],
    // Part of a word, and words in another order.
    [{ title_contains: 'ntomol' }, ['Entomologia']],
    [{ title_contains: 'treatment retrovir' }, ['Retrovirology : Research and Treatment']],
    [{ title_contains: 'conflict & communication!' }, ['Conflict & Communication Online']],
    [{ title_contains: '16:9' }, ['16:9 : a Danish Journal of Film Studies']],
    [{ change: 'added', title_contains: 'imgelem' }, ['İmgelem']],
    [{ change: 'added', title_contains: 'АВТОМАТИКА' }, ['Автоматика и телемеханика']],
    [{ change: 'false_claim', title_contains: 'publisher iaeme' }, ['IAEME Publication']],
    [
      { reason_contains: 'NOT open' },
      [
        'International Journal of New Computer Architectures',
        'Interdisciplinary Journal of e-Learning',
      ],
    ],
    [
      { reason_contains: 'url website' },
      ['Psychocentrum Review', 'Revista CIS', 'Egyptian Journal'],
    ],
    [{ reason_contains: 'practise', title_contains: 'wine' }, []],
    [
      { reason_contains: 'inactive', since: '2020-01-01', title_contains: 'wine' },
      ['Wine Studies'],
    ],
  ])('%j find %j', async (input, found) => {
    const page = await list(input);
    expect(page.total).toBe(found.length);
    page.changes.forEach(({ title }, i) => {
      expect(title?.startsWith(found[i] as string)).toBe(true);
    });
  });

  it('leave out an entry without a reason when words of a reason are asked for', async () => {
    serveWithdrawals([
      ['Said', '2090-3677', '3-December-2026', 'Ceased publishing'],
      ['Unsaid', '2447-018X', '2-December-2026', ''],
    ]);
    const page = await list({ reason_contains: 'ceased', since: '2026-12-01' });
    expect(page.changes.map(({ title }) => title)).toEqual(['Said']);
  });

  it('count the entries list_reference counts for a reason', async () => {
    // From the three sheets by hand, whatever the case and the space around it.
    expect((await list({ reason_contains: 'not adhering to best practice' })).total).toBe(13);
    expect((await list({ reason_contains: 'valid reapplication' })).total).toBe(6);
  });

  it('keep & searchable as "and" in both title_contains and reason_contains', async () => {
    const byTitle = await list({ title_contains: '&' });
    expect(byTitle.total).toBe(15);
    expect(titles(byTitle)).toContain('Conflict & Communication Online');
    const byReason = await list({ reason_contains: '&' });
    expect(byReason.total).toBe(2);
    expect(byReason.changes.every(({ reason }) => reason?.includes('and/or'))).toBe(true);
  });
});

describe('no entry', () => {
  const CHANGE = (inputs: string) => `No entry matches. Widen or drop: ${inputs}.`;
  const LOOK_UP = 'To look up one journal, call oajournals_check_journals.';
  const REASONS =
    'oajournals_list_reference topic withdrawal_reasons lists the reasons as written.';
  const NEWEST =
    'No entry matches. The newest dated entry is from 2026-12-21, before this window starts.';
  const OLDEST_DATED =
    'No entry matches. The oldest dated entry is from 2014-05-11, after this window ends.';

  it.each<[input: Input, notice: string]>([
    [{ title_contains: 'zymurgy' }, `${CHANGE('title_contains')} ${LOOK_UP}`],
    [
      { change: 'false_claim', title_contains: 'zymurgy' },
      `${CHANGE('title_contains')} ${LOOK_UP}`,
    ],
    // The log holds nothing for these days, and reaches past them on both sides.
    [{ since: '2026-08-13', until: '2026-12-13' }, CHANGE('since, until')],
    [
      { since: '2020-08-11', title_contains: 'zymurgy', until: '2020-08-11' },
      `${CHANGE('since, until, title_contains')} ${LOOK_UP}`,
    ],
    [
      { reason_contains: 'plagiarism', since: '2020-01-01' },
      `${CHANGE('since, reason_contains')} ${REASONS}`,
    ],
    [{ reason_contains: 'plagiarism' }, `${CHANGE('reason_contains')} ${REASONS}`],
    // The reason is on record, so the notice must not say that it isn't.
    [
      {
        reason_contains: 'ceased publishing',
        since: '2015-01-01',
        title_contains: 'zymurgy',
        until: '2016-12-31',
      },
      `${CHANGE('since, until, title_contains, reason_contains')} ${LOOK_UP} ${REASONS}`,
    ],
    [{ since: '2026-12-22' }, NEWEST],
    [{ since: '2026-12-22', until: '2026-12-31' }, NEWEST],
    [{ since: '2026-12-22', title_contains: 'zymurgy' }, `${NEWEST} ${LOOK_UP}`],
    [{ reason_contains: 'ceased', since: '2026-12-22' }, NEWEST],
    [
      { reason_contains: 'ceased', since: '2026-12-22', title_contains: 'review' },
      `${NEWEST} ${LOOK_UP}`,
    ],
    [
      { since: '2027-01-31', until: '2027-01-01' },
      `since 2027-01-31 is after until 2027-01-01, so the two were swapped. ${NEWEST}`,
    ],
    [{ change: 'added', since: '2026-12-22' }, NEWEST],
    [{ until: '2013-12-31' }, OLDEST_DATED],
    [{ until: '2014-05-10' }, `${UNDATED(2)} ${OLDEST_DATED}`],
    [
      { reason_contains: 'inactive', since: '2014-03-19', until: '2014-05-10' },
      `${UNDATED(1)} ${OLDEST_DATED}`,
    ],
    [{ title_contains: 'zymurgy', until: '2014-05-10' }, `${OLDEST_DATED} ${LOOK_UP}`],
    [
      { since: '2014-05-10', until: '2014-03-01' },
      `since 2014-05-10 is after until 2014-03-01, so the two were swapped. ${UNDATED(2)} ${OLDEST_DATED}`,
    ],
  ])('for %j is an answer with the next step', async (input, notice) => {
    const result = await call(input);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      changes: [],
      listed_now_checked: true,
      notice,
      total: 0,
    });
    expect(result.structuredContent).not.toHaveProperty('next_cursor');
    expect(textOf(result)).toContain('No entries.');
    expect(textOf(result)).toContain(notice);
    // With no row there is nothing to look up.
    expect(index.seen).toEqual([]);
  });

  it('is told of the log as it is now, when a cursor comes back to one that was cut', async () => {
    const day = (date: string): Withdrawal => ['Journal', '', date, 'Inactive'];
    const kept = ['3', '2', '1'].map((date) => day(`${date}-December-2026`));
    serveWithdrawals([day('10-December-2026'), day('9-December-2026'), ...kept, ...kept, ...kept]);
    const { next_cursor: cursor } = await list({ limit: 1, since: '2026-12-09' });
    expect(cursor).toBeDefined();
    serveWithdrawals([...kept, ...kept, ...kept]);
    await clock.advance(6 * HOUR_MS);
    const page = await list({ cursor, limit: 1, since: '2026-12-09' });
    expect(page).toMatchObject({
      changes: [],
      notice:
        'No entry matches. The newest dated entry is from 2026-12-03, before this window starts.',
      total: 0,
    });
    expect(page).not.toHaveProperty('next_cursor');
  });
});

describe('the live check', () => {
  const ROWS: readonly Withdrawal[] = [
    ['Listed again', '2090-3677', '3-December-2026', 'Ceased publishing'],
    ['Gone', '2447-018X', '2-December-2026', 'Ceased publishing'],
    ['Without an ISSN', 'NO ISSN', '1-December-2026', 'Ceased publishing'],
  ];
  const LISTED = sparseRecord('Listed again', { eissn: '2090-3677' });

  it('asks for the ISSNs of the rows returned, and no others', async () => {
    index.records.push(LISTED);
    serveWithdrawals(ROWS);
    const { changes } = await list({ limit: 1 });
    expect(changes).toMatchObject([{ listed_now: true }]);
    expect(index.seen).toHaveLength(1);
    expect(index.seen[0]?.query).toContain('2090-3677');
    expect(index.seen[0]?.query).not.toContain('2447-018X');
  });

  it('is complete when only rows without an ISSN are left unchecked', async () => {
    index.records.push(LISTED);
    serveWithdrawals(ROWS);
    const page = await list();
    expect(page.changes.map(({ listed_now, title }) => [title, listed_now])).toEqual([
      ['Listed again', true],
      ['Gone', false],
      ['Without an ISSN', undefined],
      ...OLDEST.map((title) => [title, undefined]),
    ]);
    expect(page.listed_now_checked).toBe(true);
    expect(page).not.toHaveProperty('notice');
  });

  it('makes no request when no row has an ISSN', async () => {
    serveWithdrawals(ROWS.slice(2));
    expect(await list()).toMatchObject({ listed_now_checked: true, total: 3 });
    expect(index.seen).toEqual([]);
  });

  it.each<[what: string, answer: (request: Request) => Promise<Response> | Response]>([
    ['refuses', () => new Response('', { status: 403 })],
    ['is over its limit', () => new Response('', { status: 429 })],
    ['breaks', () => new Response('', { status: 500 })],
    ['sends a web page', () => htmlPage()],
    ['never answers', hang],
    ['cannot be reached', refuseConnection],
    [
      'finds not even the journals that are always there',
      (request) => simulateIndex([]).respond(request),
    ],
    ['does not know the query', () => Response.json({ error: 'Unknown field' }, { status: 400 })],
  ])('leaves the rows as they are when the index %s', async (_, answer) => {
    serveWithdrawals(ROWS);
    answerSearch = answer;
    const result = await call();
    expect(result.isError).toBeFalsy();
    const page = result.structuredContent as unknown as Page;
    expect(titles(page)).toEqual(['Listed again', 'Gone', 'Without an ISSN', ...OLDEST]);
    expect(page.changes.some((change) => 'listed_now' in change)).toBe(false);
    const notice =
      'Rows checked for listed_now: 0 of 2. Pass the other ISSNs to oajournals_check_journals.';
    expect(page).toMatchObject({ listed_now_checked: false, notice, total: 5 });
    const text = textOf(result);
    expect(text).toContain(notice);
    expect(text).not.toMatch(/listed now: (?:yes|no)$/m);
    expect(text.match(/listed now: not checked/g)).toHaveLength(5);
    expect(clock.elapsedMs()).toBeLessThan(CALL_BUDGET_MS);
  });

  it('counts the rows it reached when one of its requests fails', async () => {
    const filler = Array.from(
      { length: 296 },
      (_, i): Withdrawal => [`Filler ${i + 1}`, `${1_000 + i}-0000`, '3-December-2026', 'Inactive'],
    );
    serveWithdrawals([
      ['Listed', '2090-3677', '4-December-2026', 'Inactive'],
      ['Not listed', '2447-018X', '4-December-2026', 'Inactive'],
      ...filler,
      // Each has one ISSN from above, which is read, and one that is not.
      ['Listed under its second', '9001-0000, 2090-3677', '2-December-2026', 'Inactive'],
      ['In doubt', '9002-0000, 2447-018X', '2-December-2026', 'Inactive'],
    ]);
    index.records.push(LISTED);
    answerSearch = (request) =>
      /900[12]-0000/.test(decodeURIComponent(request.url))
        ? new Response('', { status: 403 })
        : index.respond(request);

    const page = await list({ limit: 300 });
    const read = new Set(index.seen.flatMap(({ query }) => query.match(/\d{4}-\d{3}[\dX]/g) ?? []));
    const row = (title: string) => page.changes.find((change) => change.title === title);
    expect(row('Listed')?.listed_now).toBe(true);
    expect(row('Not listed')?.listed_now).toBe(false);
    expect(row('Listed under its second')?.listed_now).toBe(true);
    expect(row('In doubt')).not.toHaveProperty('listed_now');
    const fillers = page.changes.filter(({ title }) => title?.startsWith('Filler'));
    expect(fillers).toHaveLength(296);
    for (const { issns, listed_now } of fillers) {
      expect(listed_now).toBe(read.has(issns[0] as string) ? false : undefined);
    }

    const readFillers = fillers.filter(({ issns }) => read.has(issns[0] as string)).length;
    // Both kinds are there, or the test shows nothing.
    expect(readFillers).toBeGreaterThan(0);
    expect(readFillers).toBeLessThan(296);
    expect(page.listed_now_checked).toBe(false);
    expect(page.notice).toBe(
      `Rows checked for listed_now: ${readFillers + 3} of 300. Pass the other ISSNs to oajournals_check_journals.`,
    );
  });
});

describe('paging', () => {
  it('goes through the whole log once, whatever the limits', async () => {
    const whole = await list({ limit: 100 });
    const pages = await walk({}, [10, 1, 14]);
    expect(pages.map(({ changes }) => changes.length)).toEqual([10, 1, 14, 10]);
    expect(pages.flatMap(({ changes }) => changes)).toEqual(whole.changes);
    expect(pages.every(({ total }) => total === 35)).toBe(true);
  });

  it('ends without a cursor when the last page is full', async () => {
    const pages = await walk({ reason_contains: 'best practice' }, [13]);
    expect(pages.map(({ changes }) => changes.length)).toEqual([13]);
  });

  it('counts within the entries that fit the filters', async () => {
    const input = { reason_contains: 'best practice', until: '2020-12-31' } satisfies Input;
    const whole = await list(input);
    const pages = await walk(input, [3]);
    expect(pages.map(({ changes }) => changes.length)).toEqual([3, 3, 2]);
    expect(pages.flatMap(titles)).toEqual(titles(whole));
  });

  it('works in the order of the false-claims list', async () => {
    const whole = await list({ change: 'false_claim' });
    const pages = await walk({ change: 'false_claim' }, [4]);
    expect(pages.map(({ changes }) => changes.length)).toEqual([4, 4, 3]);
    expect(pages.flatMap(({ changes }) => changes)).toEqual(whole.changes);
  });

  it.each<[what: string, input: Input]>([
    ['the whole log', {}],
    ['filtered entries', { reason_contains: 'inactive' }],
  ])('neither repeats nor skips when entries land on top of %s', async (_, input) => {
    const entry = (day: number): Withdrawal => [
      `Journal of day ${day}`,
      '',
      `${day}-December-2026`,
      day % 2 ? 'Inactive' : 'Inactive (no articles)',
    ];
    const days = (newest: number) => Array.from({ length: newest }, (_, i) => entry(newest - i));
    serveWithdrawals(days(10));
    const before = titles(await list({ ...input, limit: 100 }));

    const seen: (string | undefined)[] = [];
    let cursor: string | undefined;
    let newest = 10;
    do {
      const page = await list({ ...input, limit: 3, ...(cursor && { cursor }) });
      seen.push(...titles(page));
      // The total keeps up with the log, though the pages stay where they were.
      expect(page.total).toBe(before.length + newest - 10);
      cursor = page.next_cursor;
      newest += 2;
      serveWithdrawals(days(newest));
      await clock.advance(6 * HOUR_MS);
    } while (cursor);
    expect(seen).toEqual(before);
    expect(newest).toBeGreaterThan(16);
  });

  it('stops at 1,000 rows, says so, and leaves the rest to the next page', async () => {
    serveWithdrawals(
      Array.from(
        { length: 1_001 },
        (_, i): Withdrawal => [`Journal ${i + 1}`, '', '1-December-2026', 'Inactive'],
      ),
    );
    const page = await list({ limit: 2_000 });
    expect(page.notice).toBe('Requested limit 2000; applied 1000, the most one call takes.');
    expect(page.total).toBe(1_003);
    expect(page.changes).toHaveLength(1_000);
    const rest = await list({ cursor: page.next_cursor, limit: 2_000 });
    expect(titles(rest)).toEqual(['Journal 1001', ...OLDEST]);
    expect(rest).not.toHaveProperty('next_cursor');
  });
});

describe('a cursor', () => {
  it.each<[what: string, change: Input]>([
    ['another list', { change: 'added' }],
    ['a title filter', { title_contains: 'journal' }],
    ['another date', { since: '2015-01-01' }],
  ])('is turned down with %s', async (_, change) => {
    const { next_cursor: cursor } = await list({ limit: 2 });
    const message = 'This cursor belongs to another tool or to different inputs.';
    const error = await failure({ cursor, ...change });
    expect(error).toMatchObject(invalidCursor(message));
    expect(error.text).toContain(message);
    expect(error.text).toContain('drop cursor to start from the first page');
  });

  it.each<[what: string, change: (cursor: string | undefined) => string]>([
    ['is not one', () => 'page-2'],
    ['has no rows left', (cursor) => movedTo(cursor, { r: 0 })],
    ['holds an offset instead', (cursor) => movedTo(cursor, { k: 2 })],
  ])('that %s is turned down', async (_, change) => {
    const { next_cursor } = await list({ limit: 2 });
    expect(await failure({ cursor: change(next_cursor) })).toMatchObject(
      invalidCursor('This is not a cursor this server returned.'),
    );
  });

  it('past the last match gives an empty page', async () => {
    const input = { title_contains: 'revista' } satisfies Input;
    const { next_cursor } = await list({ ...input, limit: 1 });
    const page = await list({ ...input, cursor: movedTo(next_cursor, { r: 1 }) });
    expect(page).toMatchObject({ changes: [], total: 2 });
    expect(page).not.toHaveProperty('next_cursor');
    expect(page).not.toHaveProperty('notice');
  });
});

describe('failures', () => {
  it.each<[change: Input['change'], endpoint: Endpoint, name: string]>([
    ['withdrawn', 'removed-2016', 'withdrawn journals'],
    ['added', 'added-archived', 'added journals'],
    ['false_claim', 'false-claims', 'false-claims list'],
  ])(
    'for %s say that a sheet is loading, and later that it failed',
    async (change, endpoint, name) => {
      const good = files.answers[endpoint];
      const held = heldAnswer(htmlAnswer);
      files.answers[endpoint] = held.respond;
      const loading = await failure({ change });
      expect(loading).toMatchObject(FILES_UNAVAILABLE);
      expect(loading.message).toMatch(new RegExp(`${name}: still loading\\.$`));
      expect(loading.text).toContain(loading.message);
      expect(loading.text).toContain(FILES_RECOVERY);

      held.release();
      const failed = await failure({ change });
      expect(failed).toMatchObject(FILES_UNAVAILABLE);
      expect(failed.message).toMatch(
        new RegExp(
          `${name}: not loaded\\. The sheet export answered with something other than CSV\\.$`,
        ),
      );

      files.answers[endpoint] = good;
      await clock.advance(30_000);
      expect((await list({ change })).total).toBeGreaterThan(0);
    },
  );

  it.each<[input: Input]>([
    [{ change: 'false_claim', since: '2026-01-01' }],
    [{ change: 'false_claim', until: '2026-01-01' }],
    [{ change: 'false_claim', reason_contains: 'practice' }],
    [{ change: 'added', reason_contains: 'practice' }],
    [{ change: 'added', reason_contains: '—' }],
    [{ change: 'false_claim', reason_contains: '***' }],
  ])('turn down %j, whose filter has nothing to work on', async (input) => {
    const error = await failure(input);
    const hint =
      'Use since, until, country, publisher, and subject only with withdrawn or added, and reason_contains only with withdrawn.';
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'conflicting_filters', recovery: { hint } },
    });
    expect(error.text).toContain(error.message);
    expect(error.text).toContain(hint);
    expect(files.requested()).toEqual([]);
  });

  it('do not come from filters left blank', async () => {
    const page = await list({
      change: 'false_claim',
      country: '',
      publisher: ' ',
      reason_contains: ' ',
      since: '',
      subject: '  ',
      title_contains: '   ',
    });
    expect(page.total).toBe(11);
    expect((await list({ reason_contains: '', title_contains: '  ' })).total).toBe(35);
  });

  it.each(['—', '...', '***', '+', '#', '\u200b', '\u00ad', '\u0301', '\u093f', 'ʻ', 'ʼ'])(
    'turn down punctuation-only %j in title_contains and reason_contains before loading sheets',
    async (value) => {
      const hint =
        'Give at least one letter or digit in title_contains, reason_contains, or publisher, or leave the filter out.';
      for (const [field, input] of [
        ['title_contains', { title_contains: value }],
        ['reason_contains', { reason_contains: value }],
      ] as const) {
        const error = await failure(input);
        const message = `${field} "${value}" holds no letter or digit to search for.`;
        expect(error).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'invalid_query', recovery: { hint }, retryable: false },
          message,
        });
        expect(readBack(error.text)).toContain(message);
        expect(readBack(error.text)).toContain(hint);
        expect(files.requested()).toEqual([]);
      }
    },
  );

  it.each<[what: string, input: Record<string, unknown>]>([
    ['a list there is none of', { change: 'removed' }],
    ['a date in another form', { since: '1 May 2020' }],
    ['a day that does not exist', { until: '2026-02-30' }],
    ['a limit of 0', { limit: 0 }],
  ])('turn down %s before any request', async (_, input) => {
    expect((await failure(input as Input)).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(files.requested()).toEqual([]);
  });

  it.each<[what: string, prepare: () => void]>([
    [
      'the log',
      () => {
        files.answers['withdrawn-current'] = heldAnswer(files.answers['withdrawn-current']).respond;
      },
    ],
    [
      'the live index',
      () => {
        answerSearch = hang;
      },
    ],
  ])('end with the call when the caller cancels while it waits for %s', async (_, prepare) => {
    prepare();
    const caller = new AbortController();
    const running = runToolContract(listChangesTool, {}, { context: { signal: caller.signal } });
    await clock.advance(1_000);
    caller.abort(new Error('stopped by the user'));
    expect((await clock.settle(running)).structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});

describe('both surfaces', () => {
  it('carry every field of a withdrawal, set or missing', async () => {
    index.records.push(sparseRecord('Law', { eissn: '2090-3677' }));
    serveWithdrawals([
      ['Law', '2090-3758 (old: 2090-3677)', '3-December-2026', 'Ceased publishing'],
      ['', 'NO ISSN', 'Q1, 2014', ''],
      ['Physics', '2447-018X', '1-December-2026', 'Website URL no longer works;'],
    ]);
    const result = await call({ limit: 3 });
    const { next_cursor } = result.structuredContent as unknown as Page;
    const sourceUrls = [
      `${CURRENT_LOG}#gid=2104690845`,
      `${ARCHIVED_LOG}#gid=1650882189`,
      `${ARCHIVED_LOG}#gid=1678073646`,
    ];
    expect(result.structuredContent).toEqual({
      changes: [
        {
          date: '2026-12-03',
          issns: ['2090-3758', '2090-3677'],
          listed_now: true,
          reason: 'Ceased publishing',
          title: 'Law',
        },
        { date_text: 'Q1, 2014', issns: [] },
        {
          date: '2026-12-01',
          issns: ['2447-018X'],
          listed_now: false,
          reason: 'Website URL no longer works;',
          title: 'Physics',
        },
      ],
      filters_applied: {},
      listed_now_checked: true,
      log_through: '2026-12-03',
      next_cursor: expect.any(String),
      order_applied: 'Newest first.',
      source_name: 'DOAJ change log and archived change log, withdrawn journals',
      source_urls: sourceUrls,
      total: 5,
    });
    const text = textOf(result);
    expect(text.split('\n').slice(0, 5)).toEqual([
      '- **Law** · ISSN 2090-3758 | 2090-3677 · date 2026-12-03 · reason: Ceased publishing · listed now: yes',
      '- **not recorded** · ISSN not recorded · date not recorded · date as written: Q1, 2014 · listed now: not checked',
      '- **Physics** · ISSN 2447-018X · date 2026-12-01 · reason: Website URL no longer works; · listed now: no',
      '',
      `**Next page:** cursor \`${next_cursor}\``,
    ]);
    expect(text).toContain('**Total:** 5');
    expect(text).toMatch(/\*\*Source reaches:\*\* `?2026-12-03/);
    expect(text).toContain('**Order:** Newest first.');
    expect(text).toContain(
      '**Source:** DOAJ change log and archived change log, withdrawn journals',
    );
    expect(text).toContain(`**Sheets:** ${sourceUrls.map((url) => `<${url}>`).join(' ')}`);
    expect(text).toMatch(/\*\*Listing checked for every row:\*\* `?(?:true|yes)/);
  });

  it('carry the note on an addition', async () => {
    const text = textOf(await call({ change: 'added', title_contains: 'yogun bakim' }));
    expect(text.split('\n')[0]).toBe(
      '- **Türk Yoğun Bakım Dergisi** · ISSN 2602-2974 · date 2026-12-16 · continuation: Yes · listed now: no',
    );
  });

  it('keep Markdown and line breaks in the log as text', async () => {
    const title = '# *Star* | [Letters](https://example.org)';
    const reason = 'Ceased:\n- <b>no</b> articles\n- C:\\old\\';
    serveWithdrawals([[title, '', '3-December-2026', reason]]);
    const result = await call({ limit: 1 });
    expect(result.structuredContent).toMatchObject({ changes: [{ reason, title }] });
    // A backslash at the end of a line is a line break inside the list item.
    expect(textOf(result).split('\n').slice(0, 3)).toEqual([
      '- **\\# \\*Star\\* \\| \\[Letters\\](https://example.org)** · ISSN not recorded · date 2026-12-03 · reason: Ceased:\\',
      '\\- \\<b>no\\</b> articles\\',
      '\\- C:\\old\\\\ · listed now: not checked',
    ]);
  });
});

describe('#44: country, publisher, subject filters and journal_file enrichment', () => {
  it('filters withdrawals by country, publisher, and subject using the bundled archive, counts unjoined rows in notice only when set, and renders journal_file on both surfaces', async () => {
    const result = await call({
      country: 'ID',
      since: '2026-08-01',
      until: '2026-12-22',
    });
    expect(result.isError).toBeFalsy();
    const page = answerOf<Page>(result);
    expect(page.filters_applied).toEqual({
      country: ['Indonesia'],
      since: '2026-08-01',
      until: '2026-12-22',
    });
    expect(page.total).toBe(3);
    expect(page.changes.map((c) => c.title)).toEqual([
      'Psychocentrum Review',
      'Lingua Franca: Jurnal Bahasa, Sastra, dan Pengajarannya',
      'Vok@Sindo: Jurnal Ilmu-Ilmu Terapan dan Hasil Karya Nyata',
    ]);
    // Every row in 2026-08-01..2026-12-22 is joined in the sample, so no unjoined notice here;
    // widening to 2026-05-01 includes two unjoined rows (Revista Cubana & blank-title 1444-3775).
    expect(page.notice).toBeUndefined();
    const wider = await list({ country: 'ID', since: '2026-05-01', until: '2026-12-22' });
    expect(wider.total).toBe(3);
    expect(wider.notice).toBe(
      'Entries left out because they could not be matched to a DOAJ journal file for country, publisher, or subject: 2.',
    );
    // Without country/publisher/subject, the unjoined-row notice is omitted.
    const unfiltered = await list({ since: '2026-05-01', until: '2026-12-22' });
    expect(unfiltered.notice).toBeUndefined();

    for (const row of page.changes) {
      expect(row.journal_file).toMatchObject({
        as_of: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        country: 'Indonesia',
        issns: expect.any(Array),
        subjects: expect.any(Array),
        title: expect.any(String),
      });
    }
    const text = textOf(result);
    expect(text).toContain(
      '**Filters:** since = 2026-08-01; until = 2026-12-22; country = Indonesia',
    );
    expect(text).toContain('  - **Journal file:** title: Psychocentrum Review');
    expect(text).toContain('country: Indonesia');

    // Publisher phrase match + subject hierarchy match on withdrawn and added
    const byPublisher = await list({ publisher: 'PAGEPress' });
    expect(titles(byPublisher)).toEqual([
      'Archivio Italiano di Urologia e Andrologia',
      'Entomologia',
      'Wine Studies',
    ]);
    expect(byPublisher.filters_applied).toEqual({ publisher: ['PAGEPress'] });

    const bySubject = await list({ change: 'added', subject: 'QA1-939' });
    expect(titles(bySubject)).toEqual([
      'Applied Mathematics and Nonlinear Sciences',
      'AUT Journal of Mathematics and Computing',
      'Автоматика и телемеханика',
    ]);
    expect(bySubject.filters_applied).toEqual({ subject: ['Mathematics'] });
  });

  it('works offline via bundled SubjectIndex when live journal CSV fails, and overlays live CSV when newer as_of wins', async () => {
    // 1. Offline degrade: live CSV fails, subject/country/publisher still work via bundled archive.
    files.answers['csv-link'] = htmlAnswer;
    const offline = await list({ change: 'added', country: 'BR', subject: 'Social Sciences' });
    expect(offline.total).toBeGreaterThan(0);
    expect(offline.changes.every((c) => c.journal_file?.country === 'Brazil')).toBe(true);
    expect(
      offline.changes.every(
        (c) => c.journal_file?.as_of === '2026-10-27' || c.journal_file?.as_of === '2026-01-01',
      ),
    ).toBe(true);

    // 2. Live CSV overlay: live snapshot (2026-11-21) is strictly newer than archive (2026-10-27).
    disposeServices();
    files = fakeUpstream();
    files.answers['csv-file'] = csvFileAnswer(
      journalCsv([
        {
          'Country of publisher': 'Brazil',
          'Journal EISSN (online version)': '2602-2974',
          'Journal title': 'Türk Yoğun Bakım Dergisi',
          Publisher: 'Overlay Publisher Press',
          Subjects: 'Medicine: Internal medicine',
        },
      ]),
    );
    initServices({
      fetch: async (input, init) => {
        const request = new Request(input, init);
        return isIndexRequest(request) ? answerSearch(request) : files.fetch(request);
      },
      leastJournals: 1,
      now: clock.now,
    });
    const overlaid = await list({
      change: 'added',
      country: 'BR',
      publisher: 'Overlay Publisher',
      title_contains: 'yogun bakim',
    });
    expect(overlaid.total).toBe(1);
    expect(overlaid.changes[0]?.journal_file).toEqual({
      as_of: '2026-11-21',
      country: 'Brazil',
      issns: ['2602-2974'],
      publisher: 'Overlay Publisher Press',
      subjects: ['Medicine: Internal medicine'],
      title: 'Türk Yoğun Bakım Dergisi',
    });
  });

  it('keeps listed_now strictly on entry.issns without adding journal_file.issns to live index requests', async () => {
    const page = await list({ title_contains: 'cross-currents' });
    expect(page.total).toBe(1);
    expect(page.changes[0]?.issns).toEqual(['2158-9674']);
    expect(page.changes[0]?.journal_file?.issns).toEqual(['2158-9666', '2158-9674']);
    expect(index.seen).toHaveLength(1);
    expect(index.seen[0]?.query).toContain('2158-9674');
    expect(index.seen[0]?.query).not.toContain('2158-9666');
  });

  it('supports fixture archive injection, retired historical subjects, sparse journal_file formatting, Markdown escaping, zero-hit hints, and cursor binding', async () => {
    disposeServices();
    const fixture = createHistoricalJournalsArchive(
      [
        {
          asOf: '2020-05-01',
          country: 'DE',
          issns: ['2090-3758', '2090-3677'],
          publisher: 'Alpha *Press* | [Site](https://example.org)',
          subjects: ['Fine Arts: Painting'],
          title: 'Journal One',
        },
        {
          asOf: '2019-01-01',
          issns: ['2447-018X'],
          title: 'Sparse Journal',
        },
      ],
      { asOf: '2020-05-01', subjectCodes: { 'Fine Arts: Painting': 'ND' } },
    );
    files = fakeUpstream();
    files.answers['csv-link'] = htmlAnswer;
    serveWithdrawals([
      ['Journal One', '2090-3758', '3-December-2026', 'Ceased publishing'],
      ['Sparse Journal', '2447-018X', '2-December-2026', 'Ceased publishing'],
      ['Unjoined Journal', '1234-5679', '1-December-2026', 'Ceased publishing'],
    ]);
    initServices({
      fetch: async (input, init) => {
        const request = new Request(input, init);
        return isIndexRequest(request) ? answerSearch(request) : files.fetch(request);
      },
      historicalJournals: fixture,
      leastJournals: 1,
      now: clock.now,
    });

    // Retired subject matches offline + Markdown in journal_file is escaped via _text.ts
    const byRetired = await call({ publisher: 'Alpha*', subject: 'ND' });
    expect(byRetired.isError).toBeFalsy();
    const retiredPage = answerOf<Page>(byRetired);
    expect(retiredPage.total).toBe(1);
    expect(retiredPage.notice).toContain('Wildcards (* and ?) in publisher were ignored.');
    expect(retiredPage.notice).toContain('could not be matched to a DOAJ journal file');
    const retiredText = textOf(byRetired);
    expect(retiredText).toContain('Alpha \\*Press\\* \\| \\[Site\\](https://example.org)');
    expect(retiredText).toContain('subjects: Fine Arts: Painting');
    expect(retiredText).toContain('as of 2020-05-01');

    // Sparse journal_file renders absent publisher/country/subjects as not recorded
    const sparse = await call({ title_contains: 'sparse journal' });
    const sparseText = textOf(sparse);
    expect(sparseText).toContain(
      '  - **Journal file:** title: Sparse Journal · ISSN 2447-018X · publisher: not recorded · country: not recorded · subjects: not recorded · as of 2019-01-01',
    );

    // Zero-hit notice lists country, publisher, and subject in Widen or drop:
    const zeroHit = await list({ country: 'BR', publisher: 'Nonexistent', subject: 'Fine Arts' });
    expect(zeroHit.total).toBe(0);
    expect(zeroHit.notice).toContain('Widen or drop: country, publisher, subject.');

    // Cursor is bound to country/publisher/subject
    const first = await list({ limit: 1 });
    expect(await failure({ country: 'DE', cursor: first.next_cursor })).toMatchObject(
      invalidCursor('This cursor belongs to another tool or to different inputs.'),
    );
  });

  it('never populates journal_file on false_claim and rejects country, publisher, and subject with conflicting_filters before loading files', async () => {
    const claimsPage = await list({ change: 'false_claim' });
    expect(claimsPage.changes.every((row) => !('journal_file' in row))).toBe(true);
    files = fakeUpstream();
    disposeServices();
    initServices({
      fetch: async (input, init) => {
        const request = new Request(input, init);
        return isIndexRequest(request) ? answerSearch(request) : files.fetch(request);
      },
      leastJournals: 1,
      now: clock.now,
    });
    for (const input of [
      { change: 'false_claim', country: 'BR' },
      { change: 'false_claim', publisher: 'Elsevier' },
      { change: 'false_claim', subject: 'Medicine' },
    ] as Input[]) {
      const error = await failure(input);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'conflicting_filters', retryable: false },
      });
      expect(files.requested()).toEqual([]);
    }
  });

  it('throws unknown_filter_value for bad country/subject and invalid_query for punctuation-only publisher', async () => {
    const badCountry = await failure({ country: 'Atlantis' });
    expect(badCountry).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'unknown_filter_value',
        recovery: {
          hint: 'Call oajournals_list_reference with topic subjects or countries and part of the name in contains, then pass a returned value.',
        },
        retryable: false,
      },
    });
    expect(files.requested()).toEqual([]);

    const badPublisher = await failure({ publisher: '—' });
    expect(badPublisher).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'invalid_query',
        recovery: {
          hint: 'Give at least one letter or digit in title_contains, reason_contains, or publisher, or leave the filter out.',
        },
        retryable: false,
      },
    });
    expect(files.requested()).toEqual([]);

    // Offline subject validation works without live CSV
    files.answers['csv-link'] = htmlAnswer;
    const badSubject = await failure({ subject: 'Zymurgy Studies' });
    expect(badSubject).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unknown_filter_value', retryable: false },
    });
  });
});
