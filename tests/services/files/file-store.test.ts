/**
 * @fileoverview The file store against fake hosts and a fake clock: shared
 * loads, waiting, retries, refreshes, what it turns down, and disposal.
 * @module tests/services/files/file-store.test
 */

import { Buffer } from 'node:buffer';
import { inspect } from 'node:util';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileStore, type FileStore } from '@/services/files/file-store.js';
import { patient, CALL_BUDGET_MS as WAIT } from '../../helpers/call-context.js';
import {
  type Answer,
  CSV_NAME,
  csv,
  csvFileAnswer,
  type Endpoint,
  fakeUpstream,
  heldAnswer,
  htmlAnswer,
  journalCsv,
  redirectAnswer,
  SIGNATURE,
  sample,
  sheetAnswer,
  storageUrl,
  TODAY,
  type Upstream,
} from './support.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const NEXT_CSV_NAME = 'doaj_journalcsv_20261221_2320_utf8.csv';

const LOG_LEVELS = [
  'debug',
  'info',
  'notice',
  'warning',
  'error',
  'crit',
  'alert',
  'emerg',
  'fatal',
] as const;

let upstream: Upstream;
let store: FileStore;
/** Everything handed to the logger. */
let logged: unknown[][];

beforeEach(() => {
  // Only what the store uses: response bodies are read on the real event loop.
  vi.useFakeTimers({
    now: Date.parse(`${TODAY}T13:00:00Z`),
    toFake: ['Date', 'clearTimeout', 'setTimeout'],
  });
  logged = [];
  for (const level of LOG_LEVELS) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      logged.push([level, ...args]);
    });
  }
  upstream = fakeUpstream();
  store = createFileStore({ fetch: upstream.fetch, leastJournals: 1, now: Date.now });
});

afterEach(() => {
  store.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Lets work that waits on no timer run to its end. */
async function eventLoopTurns(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Whether `promise` has settled yet. */
function watch(promise: Promise<unknown>): () => boolean {
  let settled = false;
  const settle = () => {
    settled = true;
  };
  promise.then(settle, settle);
  return () => settled;
}

/** Holds back `endpoint`, which then answers as it does now. */
function hold(endpoint: Endpoint) {
  const held = heldAnswer(upstream.answers[endpoint]);
  upstream.answers[endpoint] = held.respond;
  return held;
}

/** A false-claims sheet with this many rows. */
function claims(rows: number): Answer {
  return sheetAnswer(
    csv([
      ['Last updated: 18 December 2026', ''],
      ['Journal Title', 'ISSN'],
      ...Array.from({ length: rows }, (_, i) => [`Claimant ${i + 1}`, '1234-5679']),
    ]),
  );
}

describe('before any read', () => {
  it('requests nothing and says so', async () => {
    await eventLoopTurns();
    expect(upstream.requested()).toEqual([]);
    expect(store.status()).toEqual({
      added_log: { state: 'not_loaded' },
      false_claims_list: { state: 'not_loaded' },
      journal_snapshot: { state: 'not_loaded' },
      withdrawal_log: { state: 'not_loaded' },
    });
  });
});

describe('a first read', () => {
  it('follows the CSV link to its storage and loads the journals', async () => {
    const read = await store.journals(patient, WAIT);
    expect(read).toMatchObject({ asOf: '2026-11-21', loaded: true, rows: 18 });
    expect(upstream.requested()).toEqual(['csv-link', 'csv-file']);
    // Followed automatically, the link would never show the name of its target.
    expect(upstream.requests()[0]?.redirect).toBe('manual');
    expect(store.status().journal_snapshot).toEqual({
      asOf: '2026-11-21',
      checkedAt: '2026-12-22T13:00:00.000Z',
      rows: 18,
      state: 'loaded',
    });
  });

  it.each<[source: 'addedLog' | 'falseClaims' | 'withdrawalLog', sheets: Endpoint[], object]>([
    ['addedLog', ['added-archived', 'added-current'], { asOf: '2026-12-21', rows: 9 + 22 }],
    [
      'withdrawalLog',
      ['removed-2016', 'withdrawn-archived', 'withdrawn-current'],
      { asOf: '2026-12-21', rows: 11 + 18 + 6 },
    ],
    ['falseClaims', ['false-claims'], { asOf: '2026-12-18', rows: 11 }],
  ])('%s reads its own sheets and nothing else', async (source, sheets, expected) => {
    expect(await store[source](patient, WAIT)).toMatchObject({ loaded: true, ...expected });
    expect(upstream.requested().toSorted()).toEqual(sheets);
  });

  it('carries a User-Agent of name and version, and nothing else', async () => {
    await store.journals(patient, WAIT);
    await store.falseClaims(patient, WAIT);
    const agents = upstream.requests().map((request) => request.headers.get('user-agent'));
    expect(agents).toHaveLength(3);
    for (const agent of agents) {
      expect(agent).toMatch(/^open-access-journals-mcp-server\/\d+\.\d+\.\d+[\w.-]*$/);
    }
  });

  it('leaves out the date of a false-claims list that states none', async () => {
    upstream.answers['false-claims'] = sheetAnswer(
      csv([
        ['Journal Title', 'ISSN'],
        ['A', '1234-5679'],
      ]),
    );
    expect(await store.falseClaims(patient, WAIT)).not.toHaveProperty('asOf');
    expect(store.status().false_claims_list).not.toHaveProperty('asOf');
  });
});

describe('callers that read at the same time', () => {
  it('share one load', async () => {
    const [first, second] = await Promise.all([
      store.journals(patient, WAIT),
      store.journals(patient, WAIT),
    ]);
    expect(upstream.requested()).toEqual(['csv-link', 'csv-file']);
    if (!first.loaded || !second.loaded) throw new Error('Expected both callers to be served.');
    expect(second.data).toBe(first.data);
  });

  it('leave the load to the others when one of them aborts', async () => {
    const link = hold('csv-link');
    const leaving = new AbortController();
    const left = store.journals(leaving.signal, WAIT);
    const stayed = store.journals(patient, WAIT);
    const reason = new Error('The caller left.');
    leaving.abort(reason);
    await expect(left).rejects.toBe(reason);
    expect(link.aborts()).toBe(0);
    link.release();
    expect(await stayed).toMatchObject({ loaded: true, rows: 18 });
    expect(upstream.requested()).toEqual(['csv-link', 'csv-file']);
  });

  it('keep the load going when the only one of them aborts', async () => {
    const link = hold('csv-link');
    const leaving = new AbortController();
    const left = store.journals(leaving.signal, WAIT);
    leaving.abort(new Error('The caller left.'));
    await expect(left).rejects.toThrow('The caller left.');
    link.release();
    expect(await store.journals(patient, WAIT)).toMatchObject({ loaded: true });
    expect(upstream.requested()).toEqual(['csv-link', 'csv-file']);
  });

  it('start no load with a signal that is already aborted', async () => {
    const reason = new Error('Too late.');
    await expect(store.journals(AbortSignal.abort(reason), WAIT)).rejects.toBe(reason);
    expect(upstream.requested()).toEqual([]);
    expect(store.status().journal_snapshot.state).toBe('not_loaded');
  });
});

describe('waiting for a first load', () => {
  it('ends after 20 seconds with "loading", and a later call gets the data', async () => {
    const link = hold('csv-link');
    const read = store.journals(patient, WAIT);
    const settled = watch(read);
    await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
    expect(settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toEqual({ loaded: false, reason: 'loading' });
    expect(store.status().journal_snapshot).toEqual({ state: 'loading' });

    link.release();
    expect(await store.journals(patient, WAIT)).toMatchObject({ loaded: true, rows: 18 });
    expect(upstream.requested()).toEqual(['csv-link', 'csv-file']);
  });

  it('ends sooner when the caller has less time', async () => {
    hold('csv-link');
    const read = store.journals(patient, 3 * SECOND);
    const settled = watch(read);
    await vi.advanceTimersByTimeAsync(3 * SECOND - 1);
    expect(settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toEqual({ loaded: false, reason: 'loading' });
  });

  it('leaves a log unread while one of its sheets is loading', async () => {
    const archive = hold('added-archived');
    const read = store.addedLog(patient, SECOND);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(await read).toEqual({ loaded: false, reason: 'loading' });
    archive.release();
    expect(await store.addedLog(patient, WAIT)).toMatchObject({ loaded: true, rows: 31 });
    expect(upstream.requested().toSorted()).toEqual(['added-archived', 'added-current']);
  });
});

describe('a load that takes too long', () => {
  it('is aborted after 60 seconds and recorded as a timeout', async () => {
    const link = hold('csv-link');
    const read = store.journals(patient, WAIT);
    await vi.advanceTimersByTimeAsync(60 * SECOND - 1);
    await read;
    expect(link.aborts()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(link.aborts()).toBe(1);
    expect(store.status().journal_snapshot).toEqual({
      lastFailure: {
        at: '2026-12-22T13:01:00.000Z',
        message: 'The file did not arrive within 60 seconds.',
        reason: 'timeout',
      },
      state: 'failed',
    });
  });

  it('ends even when the request ignores its signal', async () => {
    upstream.answers['csv-link'] = () => new Promise(() => {});
    const read = store.journals(patient, WAIT);
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    await read;
    expect(store.status().journal_snapshot.lastFailure?.reason).toBe('timeout');
  });
});

describe('after a failed first load', () => {
  it('tries again only once 30 seconds have passed', async () => {
    const good = upstream.answers['csv-link'];
    upstream.answers['csv-link'] = () => new Response('busy', { status: 503 });
    const failure = {
      at: '2026-12-22T13:00:00.000Z',
      message: expect.stringContaining('503'),
      reason: 'http_status',
    };
    expect(await store.journals(patient, WAIT)).toEqual({
      failure,
      loaded: false,
      reason: 'failed',
    });

    upstream.answers['csv-link'] = good;
    await vi.advanceTimersByTimeAsync(30 * SECOND - 1);
    expect(await store.journals(patient, WAIT)).toEqual({
      failure,
      loaded: false,
      reason: 'failed',
    });
    expect(upstream.requested()).toEqual(['csv-link']);

    await vi.advanceTimersByTimeAsync(1);
    expect(await store.journals(patient, WAIT)).toMatchObject({ loaded: true, rows: 18 });
    expect(store.status().journal_snapshot).not.toHaveProperty('lastFailure');
  });

  it('asks again only for the sheet of a log that failed', async () => {
    const good = upstream.answers['removed-2016'];
    upstream.answers['removed-2016'] = htmlAnswer;
    expect(await store.withdrawalLog(patient, WAIT)).toMatchObject({
      failure: { reason: 'not_csv' },
      loaded: false,
      reason: 'failed',
    });
    expect(store.status().withdrawal_log).not.toHaveProperty('rows');

    upstream.answers['removed-2016'] = good;
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(await store.withdrawalLog(patient, WAIT)).toMatchObject({ loaded: true, rows: 35 });
    expect(upstream.requested().slice(3)).toEqual(['removed-2016']);
  });

  it('does not hold back the other sources', async () => {
    upstream.answers['csv-link'] = htmlAnswer;
    await store.journals(patient, WAIT);
    expect(await store.falseClaims(patient, WAIT)).toMatchObject({ loaded: true });
  });
});

describe('a file that is turned down', () => {
  const dropped: Answer = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('Journal Title,ISSN\r\n'));
          controller.error(new Error('connection reset'));
        },
      }),
      { headers: { 'content-type': 'text/csv' } },
    );
  const refused: Answer = () => Promise.reject(new TypeError('fetch failed'));
  const journals = sample('journals');

  it.each<[what: string, endpoint: Endpoint, answer: Answer, reason: string]>([
    ['an HTML page for the CSV', 'csv-file', htmlAnswer, 'columns_missing'],
    ['an empty CSV', 'csv-file', csvFileAnswer(Buffer.alloc(0)), 'too_few_rows'],
    ['a CSV of a header alone', 'csv-file', csvFileAnswer(journalCsv([])), 'too_few_rows'],
    [
      'a CSV cut off in a record',
      'csv-file',
      csvFileAnswer(journals.subarray(0, journals.length - 300)),
      'malformed',
    ],
    ['storage answering 403', 'csv-file', () => new Response('', { status: 403 }), 'http_status'],
    ['storage out of reach', 'csv-file', refused, 'network'],
    ['a CSV whose connection drops', 'csv-file', dropped, 'network'],
    ['a CSV named without a date', 'csv-link', redirectAnswer(storageUrl('j.csv')), 'malformed'],
    ['a CSV link that answers a page', 'csv-link', htmlAnswer, 'http_status'],
    ['a CSV link out of reach', 'csv-link', refused, 'network'],
    [
      'a CSV link that redirects nowhere',
      'csv-link',
      () => new Response(null, { status: 307 }),
      'bad_redirect',
    ],
  ])('%s', async (_, endpoint, answer, reason) => {
    upstream.answers[endpoint] = answer;
    const read = await store.journals(patient, WAIT);
    expect(read).toMatchObject({ failure: { reason }, loaded: false, reason: 'failed' });
    expect(store.status().journal_snapshot.state).toBe('failed');
    expect(logged).toHaveLength(1);
    expect(logged[0]?.[0]).toBe('warning');
  });

  it('a first CSV with a small part of the journals DOAJ lists', async () => {
    store.dispose();
    store = createFileStore({ fetch: upstream.fetch, now: Date.now });
    expect(await store.journals(patient, WAIT)).toMatchObject({
      failure: {
        message: 'The file holds 18 rows, and a whole one has at least 10000.',
        reason: 'too_few_rows',
      },
      loaded: false,
    });
  });

  it('a CSV that does not end', async () => {
    const block = new Uint8Array(4_000_000).fill(0x20);
    let sent = 0;
    upstream.answers['csv-file'] = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (sent === 200) controller.close();
            else controller.enqueue(block);
            sent++;
          },
        }),
      );
    expect(await store.journals(patient, WAIT)).toMatchObject({
      failure: { reason: 'too_large' },
      loaded: false,
    });
    expect(sent).toBeLessThan(50);
  });

  it.each<[what: string, answer: Answer, reason: string]>([
    ['an HTML page', htmlAnswer, 'not_csv'],
    ['an empty file', sheetAnswer(Buffer.alloc(0)), 'columns_missing'],
    ['a header alone', claims(0), 'too_few_rows'],
    [
      'a file cut off in a quoted cell',
      sheetAnswer(Buffer.from('Journal Title,ISSN\r\nA,1234-5679\r\n"B, C')),
      'malformed',
    ],
    ['a status of 404', () => new Response('', { status: 404 }), 'http_status'],
    ['a connection that drops', dropped, 'network'],
    ['no answer', refused, 'network'],
  ])('%s for a sheet', async (_, answer, reason) => {
    upstream.answers['false-claims'] = answer;
    expect(await store.falseClaims(patient, WAIT)).toMatchObject({
      failure: { reason },
      loaded: false,
      reason: 'failed',
    });
  });

  it.each([
    'https://evil.example/doaj_journalcsv_20261121_2320_utf8.csv',
    'https://amazonaws.com.evil.example/doaj_journalcsv_20261121_2320_utf8.csv',
    'https://evilamazonaws.com/doaj_journalcsv_20261121_2320_utf8.csv',
    'https://x.s3.amazonaws.com@evil.example/doaj_journalcsv_20261121_2320_utf8.csv',
    'http://doaj-data.s3.amazonaws.com/doaj_journalcsv_20261121_2320_utf8.csv',
    'file:///etc/doaj_journalcsv_20261121_2320_utf8.csv',
    '/csv/doaj_journalcsv_20261121_2320_utf8.csv',
  ])('never requests a redirect to %s', async (location) => {
    upstream.answers['csv-link'] = redirectAnswer(location);
    expect(await store.journals(patient, WAIT)).toMatchObject({
      failure: { reason: 'bad_redirect' },
      loaded: false,
    });
    expect(upstream.requested()).toEqual(['csv-link']);
  });

  it('reports a defect of its own without the details', async () => {
    upstream.answers['csv-link'] = () => ({}) as Response;
    expect(await store.journals(patient, WAIT)).toMatchObject({
      failure: {
        message: 'The file could not be read because of a server defect.',
        reason: 'internal',
      },
      loaded: false,
    });
    expect(logged.map(([level]) => level)).toEqual(['error']);
  });
});

describe('a refresh', () => {
  it('leaves the CSV alone for 24 hours, then asks only for its name', async () => {
    const first = await store.journals(patient, WAIT);
    await vi.advanceTimersByTimeAsync(24 * HOUR - 1);
    await store.journals(patient, WAIT);
    expect(upstream.requested()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1);
    const second = await store.journals(patient, WAIT);
    // The name is the same, so the 26 MB behind it are not downloaded again.
    expect(upstream.requested()).toEqual(['csv-link', 'csv-file', 'csv-link']);
    if (!first.loaded || !second.loaded) throw new Error('Expected both reads to be served.');
    expect(second.data).toBe(first.data);
    expect(store.status().journal_snapshot).toMatchObject({
      checkedAt: '2026-12-23T13:00:00.000Z',
      state: 'loaded',
    });

    await vi.advanceTimersByTimeAsync(24 * HOUR - 1);
    await store.journals(patient, WAIT);
    expect(upstream.requested()).toHaveLength(3);
  });

  it('replaces the CSV when its name changes', async () => {
    await store.journals(patient, WAIT);
    upstream.answers['csv-link'] = redirectAnswer(storageUrl(NEXT_CSV_NAME));
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(await store.journals(patient, WAIT)).toMatchObject({
      asOf: '2026-12-21',
      data: { fileName: NEXT_CSV_NAME },
      loaded: true,
    });
    expect(upstream.requested().slice(2)).toEqual(['csv-link', 'csv-file']);
  });

  it('asks for a current sheet every 6 hours and never again for a frozen one', async () => {
    const first = await store.withdrawalLog(patient, WAIT);
    await vi.advanceTimersByTimeAsync(6 * HOUR - 1);
    const unchanged = await store.withdrawalLog(patient, WAIT);
    expect(upstream.requested()).toHaveLength(3);
    if (!first.loaded || !unchanged.loaded) throw new Error('Expected both reads to be served.');
    expect(unchanged.data).toBe(first.data);

    await vi.advanceTimersByTimeAsync(1);
    await store.withdrawalLog(patient, WAIT);
    await vi.advanceTimersByTimeAsync(365 * 24 * HOUR);
    await store.withdrawalLog(patient, WAIT);
    expect(upstream.requested().slice(3)).toEqual(['withdrawn-current', 'withdrawn-current']);
  });

  it('puts new log entries in the joined log', async () => {
    await store.addedLog(patient, WAIT);
    const text = sample('added-current').toString('utf8');
    upstream.answers['added-current'] = sheetAnswer(
      Buffer.from(
        text.replace('Enfoque UTE,', 'Newest,1234-5679,22-December-2026,\r\nEnfoque UTE,'),
      ),
    );
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    const read = await store.addedLog(patient, WAIT);
    if (!read.loaded) throw new Error('Expected the log to be served.');
    expect(read).toMatchObject({ asOf: '2026-12-22', rows: 32 });
    expect(read.data.entries[0]?.title).toBe('Newest');
  });

  it('is awaited for 5 seconds from its start, then the held copy is served', async () => {
    const first = await store.falseClaims(patient, WAIT);
    if (!first.loaded) throw new Error('Expected the first read to be served.');
    upstream.answers['false-claims'] = claims(20);
    const sheet = hold('false-claims');
    await vi.advanceTimersByTimeAsync(6 * HOUR);

    const early = store.falseClaims(patient, WAIT);
    const earlySettled = watch(early);
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    const later = store.falseClaims(patient, WAIT);
    const laterSettled = watch(later);
    await vi.advanceTimersByTimeAsync(2 * SECOND - 1);
    expect([earlySettled(), laterSettled()]).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(1);
    // The later caller waited 2 seconds, not 5 of its own.
    for (const read of await Promise.all([early, later])) {
      expect(read).toMatchObject({ asOf: '2026-12-18', loaded: true, rows: 11 });
    }

    sheet.release();
    await eventLoopTurns();
    expect(await store.falseClaims(patient, WAIT)).toMatchObject({ loaded: true, rows: 20 });
    expect(upstream.requested()).toEqual(['false-claims', 'false-claims']);
  });
});

describe('a refresh that fails', () => {
  it('keeps the old copy and tries again after 5 minutes', async () => {
    const first = await store.journals(patient, WAIT);
    if (!first.loaded) throw new Error('Expected the first read to be served.');
    upstream.answers['csv-link'] = redirectAnswer(storageUrl(NEXT_CSV_NAME));
    const good = upstream.answers['csv-file'];
    upstream.answers['csv-file'] = htmlAnswer;
    await vi.advanceTimersByTimeAsync(24 * HOUR);

    const second = await store.journals(patient, WAIT);
    expect(second).toEqual({ asOf: '2026-11-21', data: first.data, loaded: true, rows: 18 });
    expect(store.status().journal_snapshot).toMatchObject({
      asOf: '2026-11-21',
      checkedAt: '2026-12-22T13:00:00.000Z',
      lastFailure: { at: '2026-12-23T13:00:00.000Z', reason: 'columns_missing' },
      rows: 18,
      state: 'refresh_failed',
    });

    upstream.answers['csv-file'] = good;
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1);
    await store.journals(patient, WAIT);
    expect(upstream.requested()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(await store.journals(patient, WAIT)).toMatchObject({ asOf: '2026-12-21' });
    expect(store.status().journal_snapshot.state).toBe('loaded');
    expect(store.status().journal_snapshot).not.toHaveProperty('lastFailure');
  });

  it.each<[what: string, answer: Answer, reason: string]>([
    ['an HTML page', htmlAnswer, 'not_csv'],
    ['an empty file', sheetAnswer(Buffer.alloc(0)), 'columns_missing'],
    [
      'a file cut off in a quoted cell',
      sheetAnswer(Buffer.concat([sample('false-claims'), Buffer.from('"A, B')])),
      'malformed',
    ],
    ['7 rows in place of 10', claims(7), 'too_few_rows'],
  ])('keeps the old copy for %s', async (_, answer, reason) => {
    upstream.answers['false-claims'] = claims(10);
    const first = await store.falseClaims(patient, WAIT);
    upstream.answers['false-claims'] = answer;
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    expect(await store.falseClaims(patient, WAIT)).toEqual(first);
    expect(store.status().false_claims_list).toMatchObject({
      lastFailure: { reason },
      rows: 10,
      state: 'refresh_failed',
    });
  });

  it('is not one that brings 80% of the rows', async () => {
    upstream.answers['false-claims'] = claims(10);
    await store.falseClaims(patient, WAIT);
    upstream.answers['false-claims'] = claims(8);
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    expect(await store.falseClaims(patient, WAIT)).toMatchObject({ loaded: true, rows: 8 });
  });

  it('keeps the CSV when far fewer journals come under a new name', async () => {
    await store.journals(patient, WAIT);
    upstream.answers['csv-link'] = redirectAnswer(storageUrl(NEXT_CSV_NAME));
    upstream.answers['csv-file'] = csvFileAnswer(
      journalCsv(Array.from({ length: 14 }, () => ({}))),
    );
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(await store.journals(patient, WAIT)).toMatchObject({ asOf: '2026-11-21', rows: 18 });
    expect(store.status().journal_snapshot.lastFailure).toMatchObject({
      message: 'The file holds 14 rows, too few to replace 18.',
      reason: 'too_few_rows',
    });
  });

  it('leaves a log readable when one sheet cannot be renewed', async () => {
    await store.addedLog(patient, WAIT);
    upstream.answers['added-current'] = htmlAnswer;
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    expect(await store.addedLog(patient, WAIT)).toMatchObject({ loaded: true, rows: 31 });
    expect(store.status().added_log).toMatchObject({
      asOf: '2026-12-21',
      lastFailure: { reason: 'not_csv' },
      rows: 31,
      state: 'refresh_failed',
    });
  });
});

describe('disposal', () => {
  it('aborts running loads, answers their callers, and leaves no rejection unhandled', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const held = (
        ['csv-link', 'added-current', 'added-archived', 'false-claims', 'removed-2016'] as const
      ).map(hold);
      const reads = [
        store.journals(patient, WAIT),
        store.addedLog(patient, WAIT),
        store.withdrawalLog(patient, WAIT),
        store.falseClaims(patient, WAIT),
      ];
      await eventLoopTurns();
      store.dispose();
      for (const read of await Promise.all(reads)) expect(read.loaded).toBe(false);
      await eventLoopTurns();
      expect(held.map(({ aborts }) => aborts())).toEqual([1, 1, 1, 1, 1]);
      expect(unhandled).toEqual([]);
      expect(logged).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('leaves held copies readable and loads nothing more', async () => {
    await store.falseClaims(patient, WAIT);
    store.dispose();
    await vi.advanceTimersByTimeAsync(7 * HOUR);
    expect(await store.falseClaims(patient, WAIT)).toMatchObject({ loaded: true, rows: 11 });
    expect(await store.journals(patient, WAIT)).toMatchObject({ loaded: false });
    expect(upstream.requested()).toEqual(['false-claims']);
  });
});

describe('the signed storage address', () => {
  const failures: [what: string, endpoint: Endpoint, answer: Answer][] = [
    [
      'storage refuses it',
      'csv-file',
      (request) => new Response(`<Error>${request.url}</Error>`, { status: 403 }),
    ],
    [
      'the request fails',
      'csv-file',
      (request) => Promise.reject(new TypeError(`fetch failed: ${request.url}`)),
    ],
    [
      'the connection drops',
      'csv-file',
      (request) =>
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(new Error(`reset: ${request.url}`)),
          }),
        ),
    ],
    ['storage answers a page', 'csv-file', htmlAnswer],
    [
      'the link leads to another host',
      'csv-link',
      redirectAnswer(`https://evil.example/${CSV_NAME}?X-Amz-Signature=${SIGNATURE}`),
    ],
  ];

  it.each(failures)(
    'stays out of results, status, and logs when %s',
    async (_, endpoint, answer) => {
      upstream.answers[endpoint] = answer;
      const read = await store.journals(patient, WAIT);
      expect(read.loaded).toBe(false);
      expect(logged).toHaveLength(1);
      // `inspect` also shows an error's cause, which JSON leaves out.
      const seen = inspect([read, store.status(), logged], { depth: Number.POSITIVE_INFINITY });
      expect(seen).not.toContain(SIGNATURE);
      expect(seen).not.toContain('X-Amz');
    },
  );

  it('is not kept with the file it led to', async () => {
    const read = await store.journals(patient, WAIT);
    if (!read.loaded) throw new Error('Expected the read to be served.');
    expect(read.data.fileName).toBe(CSV_NAME);
    expect(inspect(store.status())).not.toContain(SIGNATURE);
    expect(logged).toEqual([]);
  });
});
