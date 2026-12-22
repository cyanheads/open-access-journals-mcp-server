/**
 * @fileoverview `oajournals_list_changes` through its contract: each list, its
 * filters, the live check of its rows, paging, failures, and both surfaces.
 * @module tests/mcp-server/tools/list-changes.tool.test
 */

import { Buffer } from 'node:buffer';
import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listChangesTool } from '@/mcp-server/tools/definitions/list-changes.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import { fixtureRecord } from '../../helpers/fixtures.js';
import { type SimulatedIndex, simulateIndex, sparseRecord } from '../../helpers/simulated-index.js';
import { hang, htmlPage, refuseConnection } from '../../helpers/upstream.js';
import {
  csv,
  type Endpoint,
  fakeUpstream,
  heldAnswer,
  htmlAnswer,
  sheetAnswer,
  type Upstream,
} from '../../services/files/support.js';

const clock = useFakeClock();

const HOUR_MS = 3_600_000;
/** What a call may take before clients give up on it. */
const CALL_BUDGET_MS = 45_000;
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
  listed_now_checked: boolean;
  log_through: string;
  next_cursor?: string;
  notice?: string;
  order_applied: string;
  source_name: string;
  source_urls: string[];
  total: number;
}

/** A journal every lookup also asks for, to show that it was understood. */
const CONTROL = fixtureRecord('index-api/journal-search-one-issn.json');

let files: Upstream;
let index: SimulatedIndex;
/** Answers the live index. */
let answerSearch: (request: Request) => Promise<Response> | Response;

beforeEach(() => {
  files = fakeUpstream();
  index = simulateIndex([CONTROL]);
  answerSearch = index.respond;
  initServices({
    fetch: async (input, init) => {
      const request = new Request(input, init);
      return new URL(request.url).pathname.startsWith('/api/')
        ? answerSearch(request)
        : files.fetch(request);
    },
    now: clock.now,
  });
});
afterEach(() => {
  disposeServices();
  expect(files.requested()).not.toContain('unexpected');
});

const call = (input: Input = {}, context: { signal?: AbortSignal } = {}) =>
  clock.settle(runToolContract(listChangesTool, input, { context }));

const textOf = ({ content }: Awaited<ReturnType<typeof call>>) =>
  content.map((block) => (block.type === 'text' ? block.text : '')).join('');

async function list(input: Input = {}): Promise<Page> {
  const result = await call(input);
  if (result.isError) throw new Error(textOf(result));
  return result.structuredContent as unknown as Page;
}

async function failure(input: Input) {
  const result = await call(input);
  expect(result.isError).toBe(true);
  const { error } = result.structuredContent as {
    error: { code: number; data: Record<string, unknown>; message: string };
  };
  return { ...error, text: textOf(result) };
}

const titles = ({ changes }: { changes: Change[] }) => changes.map(({ title }) => title);

type Withdrawal = [title: string, issn: string, date: string, reason: string];

/** Two entries that end every log served by {@link serveWithdrawals}. */
const OLDEST = ['Removed in bulk', 'Oldest'];

/** Serves these as the current withdrawals, above one entry in each archived sheet. */
function serveWithdrawals(rows: readonly Withdrawal[]): void {
  const header = ['Journal Title', 'ISSN', 'Date Removed (dd/mm/yyyy)', 'Reason'];
  files.answers['withdrawn-current'] = sheetAnswer(csv([header, ...rows]));
  files.answers['withdrawn-archived'] = sheetAnswer(
    csv([header, ['Oldest', '', '11-May-2014', 'Ceased publishing']]),
  );
  files.answers['removed-2016'] = sheetAnswer(
    csv([
      ['Journal Name', 'E-ISSN', 'P-ISSN'],
      ['Removed in bulk', '', ''],
    ]),
  );
}

/** Follows the cursors to the end, with the next of `limits` on each page. */
async function walk(input: Input, limits: readonly number[]): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | undefined;
  do {
    const limit = limits[pages.length % limits.length];
    const page = await list({ ...input, limit, ...(cursor && { cursor }) });
    pages.push(page);
    cursor = page.next_cursor;
  } while (cursor);
  return pages;
}

const UNDATED = (count: number) =>
  `Entries left out by the date filter because their date could not be read: ${count}.`;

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
      listed_now: false,
      reason: 'Ceased publishing',
      title: 'Cross-Currents: East Asian History and Culture Review',
    });
    expect(row('AASA Journal of Scholarship and Practice')).toEqual({
      date: '2016-05-09',
      issns: ['1550-9850', '1931-6569'],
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
  it.each<[dates: Input, found: string[]]>([
    [
      { since: '2026-08-10', until: '2026-08-12' },
      ['European Journal of STEM Education', 'Revista CIS', 'Lingua Franca'],
    ],
    [{ since: '2026-08-12', until: '2026-08-12' }, ['European Journal of STEM Education']],
    [{ since: '2026-12-14' }, ['Psychocentrum Review', 'Conflict', 'Giornale italiano']],
    [{ since: '2026-12-15' }, ['Psychocentrum Review']],
    [
      { until: '2014-05-11' },
      ['Annals of Innovation and Entrepreneurship', 'Mechanical Circulatory Support'],
    ],
    [{ since: '2016-08-16', until: '2016-10-25' }, ['African Journal of Pharmacy']],
  ])('%j takes in its own days', async (dates, found) => {
    const page = await list(dates);
    expect(page.total).toBe(found.length);
    page.changes.forEach(({ title }, i) => {
      expect(title?.startsWith(found[i] as string)).toBe(true);
    });
    expect(page.notice).toBe(UNDATED(3));
  });

  it('with its bounds reversed is read the other way round', async () => {
    const page = await list({ since: '2026-08-12', until: '2026-08-10' });
    expect(titles(page)).toEqual(titles(await list({ since: '2026-08-10', until: '2026-08-12' })));
    expect(page.total).toBe(3);
    expect(page.notice).toBe(
      `since 2026-08-12 is after until 2026-08-10, so the two were swapped. ${UNDATED(3)}`,
    );
  });

  it('leaves out unread dates among the entries that fit the other filters', async () => {
    const page = await list({ since: '2014-03-19', title_contains: 'advances in' });
    expect(titles(page)).toEqual(['Advances in Petroleum Exploration and Development']);
    expect(page.notice).toBe(UNDATED(1));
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
});

describe('no entry', () => {
  const CHANGE = (inputs: string) => `No entry matches. Widen or drop: ${inputs}.`;
  const LOOK_UP = 'To look up one journal, call oajournals_check_journals.';
  const REASONS =
    'oajournals_list_reference topic withdrawal_reasons lists the reasons as written.';

  it.each<[input: Input, notice: string]>([
    [{ title_contains: 'zymurgy' }, `${CHANGE('title_contains')} ${LOOK_UP}`],
    [{ title_contains: '***' }, `${CHANGE('title_contains')} ${LOOK_UP}`],
    [
      { change: 'false_claim', title_contains: 'zymurgy' },
      `${CHANGE('title_contains')} ${LOOK_UP}`,
    ],
    [{ since: '2026-12-22' }, `${UNDATED(3)} ${CHANGE('since')}`],
    [{ reason_contains: 'plagiarism' }, `${CHANGE('reason_contains')} ${REASONS}`],
    [{ reason_contains: '—' }, `${CHANGE('reason_contains')} ${REASONS}`],
    // The reason is on record, so the notice must not say that it isn't.
    [
      {
        reason_contains: 'ceased publishing',
        since: '2013-01-01',
        title_contains: 'zymurgy',
        until: '2013-12-31',
      },
      `${CHANGE('since, until, title_contains, reason_contains')} ${LOOK_UP} ${REASONS}`,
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
  const refused = (message: string) => ({
    code: JsonRpcErrorCode.ValidationError,
    data: {
      reason: 'invalid_cursor',
      recovery: {
        hint: 'Repeat the call with exactly the inputs that returned the cursor, or drop cursor to start from the first page.',
      },
    },
    message,
  });
  /** The same cursor at another place. */
  const moved = (cursor: string | undefined, position: object) => {
    const content = JSON.parse(Buffer.from(cursor ?? '', 'base64url').toString());
    return Buffer.from(JSON.stringify({ ...content, p: position })).toString('base64url');
  };

  it.each<[what: string, change: Input]>([
    ['another list', { change: 'added' }],
    ['a title filter', { title_contains: 'journal' }],
    ['another date', { since: '2015-01-01' }],
  ])('is turned down with %s', async (_, change) => {
    const { next_cursor: cursor } = await list({ limit: 2 });
    const message = 'This cursor belongs to another tool or to different inputs.';
    const error = await failure({ cursor, ...change });
    expect(error).toMatchObject(refused(message));
    expect(error.text).toContain(message);
    expect(error.text).toContain('drop cursor to start from the first page');
  });

  it.each<[what: string, change: (cursor: string | undefined) => string]>([
    ['is not one', () => 'page-2'],
    ['has no rows left', (cursor) => moved(cursor, { r: 0 })],
    ['holds an offset instead', (cursor) => moved(cursor, { k: 2 })],
  ])('that %s is turned down', async (_, change) => {
    const { next_cursor } = await list({ limit: 2 });
    expect(await failure({ cursor: change(next_cursor) })).toMatchObject(
      refused('This is not a cursor this server returned.'),
    );
  });

  it('past the last match gives an empty page', async () => {
    const input = { title_contains: 'revista' } satisfies Input;
    const { next_cursor } = await list({ ...input, limit: 1 });
    const page = await list({ ...input, cursor: moved(next_cursor, { r: 1 }) });
    expect(page).toMatchObject({ changes: [], total: 2 });
    expect(page).not.toHaveProperty('next_cursor');
    expect(page).not.toHaveProperty('notice');
  });
});

describe('failures', () => {
  const FILES_RECOVERY =
    "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.";
  const missing = {
    code: JsonRpcErrorCode.ServiceUnavailable,
    data: { reason: 'files_unavailable', recovery: { hint: FILES_RECOVERY }, retryable: true },
  };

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
      expect(loading).toMatchObject(missing);
      expect(loading.message).toMatch(new RegExp(`${name}: still loading\\.$`));
      expect(loading.text).toContain(loading.message);
      expect(loading.text).toContain(FILES_RECOVERY);

      held.release();
      const failed = await failure({ change });
      expect(failed).toMatchObject(missing);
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
  ])('turn down %j, whose filter has nothing to work on', async (input) => {
    const error = await failure(input);
    const hint =
      'Use since and until only with withdrawn or added, and reason_contains only with withdrawn.';
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'conflicting_filters', recovery: { hint } },
    });
    expect(error.text).toContain(error.message);
    expect(error.text).toContain(hint);
    expect(files.requested()).toEqual([]);
  });

  it('do not come from filters left blank', async () => {
    const page = await list({ change: 'false_claim', reason_contains: ' ', since: '' });
    expect(page.total).toBe(11);
  });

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
