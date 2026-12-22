/**
 * @fileoverview What the source-file tests share: samples cut from the real
 * files, builders for small CSVs, and a fake of the hosts that serve them.
 * @module tests/services/files/support
 */

import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import { type JournalSnapshot, parseJournalCsv } from '@/services/files/journal-snapshot.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';

/** The day the samples were downloaded. */
export const TODAY = '2026-12-22';

/** The real name of the edition the journal sample was cut from. */
export const CSV_NAME = 'doaj_journalcsv_20261121_2320_utf8.csv';

/** Samples cut from the real files, record by record, with their bytes unchanged. */
export type Sample =
  | 'added-archived'
  | 'added-current'
  | 'false-claims'
  | 'journals'
  | 'removed-2016'
  | 'withdrawn-archived'
  | 'withdrawn-current';

export function sample(name: Sample): Buffer {
  return readFileSync(new URL(`../../fixtures/files/${name}.csv`, import.meta.url));
}

/** CSV bytes with CRLF line ends, quoting only the cells that need it. */
export function csv(records: readonly (readonly string[])[]): Buffer {
  const cell = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  return Buffer.from(records.map((record) => `${record.map(cell).join(',')}\r\n`).join(''));
}

/** Column names from the real file's header record, which quotes none of them. */
export const JOURNAL_COLUMNS: readonly string[] = (
  sample('journals').toString('utf8').split(/\r?\n/, 1)[0] as string
).split(',');

/** One journal's cells by column name. */
export type JournalCells = Readonly<Record<string, string>>;

/**
 * A journal CSV under the real header. Each row gets a title, page URL, and date
 * of its own, and every other cell is blank unless given.
 */
export function journalCsv(rows: readonly JournalCells[]): Buffer {
  const records = rows.map((cells, i) => {
    const known: JournalCells = {
      'Journal title': `Journal ${i + 1}`,
      'URL in DOAJ': `https://doaj.org/toc/record${i + 1}`,
      'Added on Date': '2020-01-02T03:04:05Z',
      ...cells,
    };
    const strangers = Object.keys(cells).filter((name) => !JOURNAL_COLUMNS.includes(name));
    if (strangers.length > 0) throw new Error(`No such column: ${strangers.join(', ')}`);
    return JOURNAL_COLUMNS.map((name) => known[name] ?? '');
  });
  return csv([JOURNAL_COLUMNS, ...records]);
}

export function parseJournals(rows: readonly JournalCells[]): JournalSnapshot {
  return parseJournalCsv(journalCsv(rows), CSV_NAME);
}

/** A row of the journal file that lacks everything the values given don't state. */
export function snapshotRow(
  values: Partial<SnapshotRow> & Pick<SnapshotRow, 'issns' | 'recordId' | 'title'>,
): SnapshotRow {
  return {
    addedAt: '2020-01-02T03:04:05Z',
    languages: [],
    licenses: [],
    preserved: false,
    prices: [],
    reviewProcess: [],
    subjectPaths: [],
    ...values,
  };
}

/** The error `run` throws. Fails when it returns instead. */
export function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected a throw, and the call returned.');
}

/** Everything the file store requests, by what it holds. */
export type Endpoint =
  | 'added-archived'
  | 'added-current'
  | 'csv-file'
  | 'csv-link'
  | 'false-claims'
  | 'removed-2016'
  | 'withdrawn-archived'
  | 'withdrawn-current';

/** Spreadsheet IDs and tab numbers as the source publishes them. */
const SHEETS: Readonly<Record<string, Endpoint>> = {
  '1Kv3MbgFSgtSDnEGkA2JacrSjunRu0umHeZCtcMeqO5E/0': 'added-current',
  '1Kv3MbgFSgtSDnEGkA2JacrSjunRu0umHeZCtcMeqO5E/2104690845': 'withdrawn-current',
  '183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/0': 'added-archived',
  '183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/1650882189': 'withdrawn-archived',
  '183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/1678073646': 'removed-2016',
  '1Y_Sza4rPDkf-NNX9kwiErGrKeNTM75md9B63A_gVpaQ/0': 'false-claims',
};

const STORAGE_HOST = 'doaj-data.s3.amazonaws.com';

/** The secret part of the storage address. */
export const SIGNATURE = 'c2lnbmVkLXNlY3JldA';

function endpointOf(request: Request): Endpoint | undefined {
  const url = new URL(request.url);
  if (url.origin === 'https://doaj.org' && url.pathname === '/csv') return 'csv-link';
  if (url.hostname === STORAGE_HOST) return 'csv-file';
  const [, id] = /^\/spreadsheets\/d\/([^/]+)\/export$/.exec(url.pathname) ?? [];
  if (url.origin !== 'https://docs.google.com' || url.searchParams.get('format') !== 'csv') return;
  return SHEETS[`${id}/${url.searchParams.get('gid')}`];
}

export type Answer = (request: Request) => Promise<Response> | Response;

export function sheetAnswer(body: Uint8Array): Answer {
  return () =>
    new Response(new Uint8Array(body), {
      headers: { 'content-type': 'text/csv; charset=utf-8' },
    });
}

/** The header record of a withdrawn sheet. */
export const WITHDRAWN_HEADER = ['Journal Title', 'ISSN', 'Date Removed (dd/mm/yyyy)', 'Reason'];

/** A withdrawn sheet with these rows under its header. */
export function withdrawnSheet(rows: readonly (readonly string[])[]): Answer {
  return sheetAnswer(csv([WITHDRAWN_HEADER, ...rows]));
}

/** A withdrawn sheet with one entry for each reason, the newest on top, all dated `date`. */
export function reasonsSheet(reasons: readonly string[], date = '1-December-2026'): Answer {
  return withdrawnSheet(reasons.map((reason, i) => [`Journal ${i + 1}`, '', date, reason]));
}

/** Storage serves the CSV under a type that says nothing. */
export function csvFileAnswer(body: Uint8Array): Answer {
  return () =>
    new Response(new Uint8Array(body), { headers: { 'content-type': 'binary/octet-stream' } });
}

export function redirectAnswer(location: string): Answer {
  return () => new Response(null, { headers: { location }, status: 307 });
}

export function storageUrl(fileName: string): string {
  return `https://${STORAGE_HOST}/${fileName}?X-Amz-Expires=60&X-Amz-Signature=${SIGNATURE}`;
}

export const htmlAnswer: Answer = () =>
  new Response('<!DOCTYPE html>\n<html lang="en"><body>Sorry, "busy", try later</body></html>', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

/** An answer that waits for `release`, and fails as `fetch` does when its request is aborted. */
export function heldAnswer(answer: Answer) {
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  let aborts = 0;
  const respond: Answer = (request) => {
    const aborted = new Promise<never>((_, reject) => {
      request.signal.addEventListener('abort', () => {
        aborts++;
        reject(request.signal.reason);
      });
    });
    return Promise.race([released.then(() => answer(request)), aborted]);
  };
  return { aborts: () => aborts, release, respond };
}

/** The hosts behind the file store, answering with the samples until told otherwise. */
export function fakeUpstream() {
  const answers: Record<Endpoint, Answer> = {
    'added-archived': sheetAnswer(sample('added-archived')),
    'added-current': sheetAnswer(sample('added-current')),
    'csv-file': csvFileAnswer(sample('journals')),
    'csv-link': redirectAnswer(storageUrl(CSV_NAME)),
    'false-claims': sheetAnswer(sample('false-claims')),
    'removed-2016': sheetAnswer(sample('removed-2016')),
    'withdrawn-archived': sheetAnswer(sample('withdrawn-archived')),
    'withdrawn-current': sheetAnswer(sample('withdrawn-current')),
  };
  const http = createFetchMock([
    {
      match: (request) => endpointOf(request) !== undefined,
      respond: (request) => answers[endpointOf(request) as Endpoint](request),
    },
  ]);
  return {
    /** Replace an entry to change what that endpoint answers from now on. */
    answers,
    fetch: http.fetch,
    /** Every request so far. One to an address the source doesn't use reads `unexpected`. */
    requested: (): (Endpoint | 'unexpected')[] =>
      http.calls.map(({ request }) => endpointOf(request) ?? 'unexpected'),
    requests: (): Request[] => http.calls.map(({ request }) => request),
  };
}

export type Upstream = ReturnType<typeof fakeUpstream>;
