/**
 * @fileoverview Loads the journal CSV and the public sheets on first use, keeps
 * them in memory, and refreshes them. Callers wait for a load without owning
 * it, and a refresh that fails leaves the last good copy in place.
 * @module services/files/file-store
 */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { logger, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import {
  type ChangeEntry,
  type ChangeKind,
  ChangeLog,
  LOG_SHEETS,
  type LogSheet,
  parseLogSheet,
  type Sheet,
} from '@/services/files/change-log.js';
import { SourceFileError, type SourceFileProblem } from '@/services/files/csv-bytes.js';
import {
  FALSE_CLAIMS_SHEET,
  type FalseClaimsList,
  parseFalseClaims,
} from '@/services/files/false-claims.js';
import {
  HISTORICAL_ARCHIVE_URL,
  type HistoricalJournalsArchive,
  isHistoricalArchiveData,
  parseHistoricalJournals,
} from '@/services/files/historical-journals.js';
import { type JournalSnapshot, parseJournalCsv } from '@/services/files/journal-snapshot.js';
import { BodyTooLargeError, readBody } from '@/services/http/body.js';
import { waitFor } from '@/services/http/deadline.js';
import { userAgent } from '@/services/http/user-agent.js';

/** The public address of the journal CSV, which redirects to the file of the day. */
export const JOURNAL_CSV_URL = 'https://doaj.org/csv';
const JOURNAL_CSV_HOST = '.amazonaws.com';

const HOUR_MS = 3_600_000;
const CSV_RECHECK_MS = 24 * HOUR_MS;
const SHEET_RECHECK_MS = 6 * HOUR_MS;

const LOAD_TIMEOUT_MS = 60_000;
const FIRST_LOAD_WAIT_MS = 20_000;
const RECHECK_WAIT_MS = 5_000;
const RETRY_WITHOUT_COPY_MS = 30_000;
const RETRY_WITH_COPY_MS = 5 * 60_000;

/** A refresh with fewer rows than this share of the held copy is taken for a truncated file. */
const LEAST_ROWS_KEPT = 0.8;
/** DOAJ lists over 23,000 journals. A first copy has none before it to be measured against. */
const LEAST_JOURNALS = 10_000;
/** Five times the journal CSV, the largest of the files. */
const MAX_FILE_BYTES = 130_000_000;

export type SourceName = 'journal_snapshot' | 'added_log' | 'withdrawal_log' | 'false_claims_list';

export interface SourceFailure {
  /** ISO instant. */
  at: string;
  message: string;
  reason: SourceFileProblem;
}

export type SourceRead<T> =
  | {
      loaded: true;
      /** The day the data describes, `YYYY-MM-DD`. Absent only for a false-claims list that states no date. */
      asOf?: string;
      data: T;
      rows: number;
    }
  | {
      loaded: false;
      /** `loading`: the wait ended first, and the load goes on. `failed`: no copy, and the next attempt isn't due. */
      reason: 'loading' | 'failed';
      failure?: SourceFailure;
    };

/**
 * `not_loaded`: nothing has asked for it yet. `loading`: a first load is
 * running. `failed`: no copy, and the last attempt failed. `loaded`: a copy is
 * held. `refresh_failed`: a copy is held, and the last attempt to renew it failed.
 */
export type SourceState = 'not_loaded' | 'loading' | 'failed' | 'loaded' | 'refresh_failed';

export interface SourceStatus {
  asOf?: string;
  /** ISO instant the source last answered with a valid file. */
  checkedAt?: string;
  /** The last failure since then. */
  lastFailure?: SourceFailure;
  rows?: number;
  state: SourceState;
}

/** Waits at most `waitMs`, and rejects only when `signal` aborts. */
export type SourceReader<T> = (signal: AbortSignal, waitMs: number) => Promise<SourceRead<T>>;

export interface FileStore {
  addedLog: SourceReader<ChangeLog>;
  /** Aborts running loads. Copies already held stay readable, and nothing loads again. */
  dispose(): void;
  falseClaims: SourceReader<FalseClaimsList>;
  /**
   * Lazily loads the bundled historical DOAJ journal archive (zero startup cost,
   * zero runtime network calls). Rejects if `signal` aborts before it resolves.
   */
  historicalJournals(signal?: AbortSignal): Promise<HistoricalJournalsArchive>;
  journals: SourceReader<JournalSnapshot>;
  /** Reports without loading anything. */
  status(): Record<SourceName, SourceStatus>;
  withdrawalLog: SourceReader<ChangeLog>;
}

export interface FileStoreOptions {
  fetch: typeof globalThis.fetch;
  /** Fixture archive for tests. Defaults to lazy-loading the bundled asset. */
  historicalJournals?: HistoricalJournalsArchive | undefined;
  /** Fewest journals the journal CSV may hold. */
  leastJournals?: number | undefined;
  now: () => number;
}

interface Copy<T> {
  asOf?: string;
  data: T;
  rows: number;
}

interface SourceFileOptions<T> {
  /** Fewest rows a file may have, whatever copy is held. */
  leastRows?: number;
  /** Fetches and parses the file. Returns `held` itself when the source hasn't changed. */
  load(signal: AbortSignal, held: Copy<T> | undefined): Promise<Copy<T>>;
  /** Names the file in logs. */
  name: string;
  now: () => number;
  /** `Infinity` for a file that never changes. */
  recheckMs: number;
}

/** One file: at most one load at a time, shared by every caller. */
class SourceFile<T> {
  readonly #options: SourceFileOptions<T>;
  #checkedAt: number | undefined;
  #disposed = false;
  #failure: SourceFailure | undefined;
  #held: Copy<T> | undefined;
  #load: { controller: AbortController; settled: Promise<void>; startedAt: number } | undefined;
  #nextAttemptAt = 0;

  constructor(options: SourceFileOptions<T>) {
    this.#options = options;
  }

  /** The held copy, after waiting for a load that is due or running. */
  async read(signal: AbortSignal, waitMs: number): Promise<Copy<T> | undefined> {
    signal.throwIfAborted();
    const now = this.#options.now();
    if (!this.#load && !this.#disposed && now >= this.#nextAttemptAt) this.#start(now);
    if (this.#load) {
      const patienceMs = this.#held
        ? Math.max(0, this.#load.startedAt + RECHECK_WAIT_MS - now)
        : FIRST_LOAD_WAIT_MS;
      await waitFor(this.#load.settled, signal, Math.min(waitMs, patienceMs));
    }
    return this.#held;
  }

  status(): SourceStatus {
    const state = this.#held
      ? this.#failure
        ? 'refresh_failed'
        : 'loaded'
      : this.#load
        ? 'loading'
        : this.#failure
          ? 'failed'
          : 'not_loaded';
    return {
      state,
      ...(this.#held && { rows: this.#held.rows }),
      ...(this.#held?.asOf && { asOf: this.#held.asOf }),
      ...(this.#checkedAt !== undefined && { checkedAt: new Date(this.#checkedAt).toISOString() }),
      ...(this.#failure && { lastFailure: this.#failure }),
    };
  }

  dispose(): void {
    this.#disposed = true;
    this.#load?.controller.abort();
  }

  #start(startedAt: number): void {
    const controller = new AbortController();
    const settled = this.#refresh(controller).finally(() => {
      this.#load = undefined;
    });
    this.#load = { controller, settled, startedAt };
  }

  /** Never rejects: a failure becomes this file's state. */
  async #refresh(controller: AbortController): Promise<void> {
    const { leastRows: floor = 1, load, now, recheckMs } = this.#options;
    try {
      const outcome = await waitFor(
        load(controller.signal, this.#held),
        controller.signal,
        LOAD_TIMEOUT_MS,
      );
      if (!outcome.done) {
        controller.abort();
        throw new SourceFileError(
          'timeout',
          `The file did not arrive within ${LOAD_TIMEOUT_MS / 1000} seconds.`,
        );
      }
      const copy = outcome.value;
      const leastRows = Math.max(floor, (this.#held?.rows ?? 0) * LEAST_ROWS_KEPT);
      if (copy.rows < leastRows) {
        const shortfall = this.#held
          ? `too few to replace ${this.#held.rows}`
          : `and a whole one has at least ${floor}`;
        throw new SourceFileError(
          'too_few_rows',
          `The file holds ${copy.rows} rows, ${shortfall}.`,
        );
      }
      this.#held = copy;
      this.#failure = undefined;
      this.#checkedAt = now();
      this.#nextAttemptAt = this.#checkedAt + recheckMs;
    } catch (error) {
      if (this.#disposed) return;
      this.#recordFailure(error);
    }
  }

  #recordFailure(error: unknown): void {
    const now = this.#options.now();
    const known = error instanceof SourceFileError;
    this.#failure = {
      at: new Date(now).toISOString(),
      message: known ? error.message : 'The file could not be read because of a server defect.',
      reason: known ? error.reason : 'internal',
    };
    this.#nextAttemptAt = now + (this.#held ? RETRY_WITH_COPY_MS : RETRY_WITHOUT_COPY_MS);
    const context = requestContextService.createRequestContext({
      operation: 'loadSourceFile',
      additionalContext: { file: this.#options.name, reason: this.#failure.reason },
    });
    if (known) logger.warning(`Source file not loaded: ${error.message}`, context);
    else logger.error('Source file not loaded', error as Error, context);
  }
}

function readResult<T>(copy: Copy<T> | undefined, status: SourceStatus): SourceRead<T> {
  if (copy) {
    return {
      loaded: true,
      data: copy.data,
      rows: copy.rows,
      ...(copy.asOf && { asOf: copy.asOf }),
    };
  }
  return {
    loaded: false,
    reason: status.state === 'loading' ? 'loading' : 'failed',
    ...(status.lastFailure && { failure: status.lastFailure }),
  };
}

/** One log over its sheets. It is readable once every sheet has loaded. */
class LogSource {
  readonly #files: readonly SourceFile<readonly ChangeEntry[]>[];
  readonly #sheets: readonly LogSheet[];
  #joined: { copy: Copy<ChangeLog>; parts: readonly (readonly ChangeEntry[])[] } | undefined;

  constructor(sheets: readonly LogSheet[], files: readonly SourceFile<readonly ChangeEntry[]>[]) {
    this.#sheets = sheets;
    this.#files = files;
  }

  async read(signal: AbortSignal, waitMs: number): Promise<SourceRead<ChangeLog>> {
    const copies = await Promise.all(this.#files.map((file) => file.read(signal, waitMs)));
    const parts = copies.flatMap((copy) => (copy ? [copy.data] : []));
    const copy = parts.length === this.#sheets.length ? this.#join(parts) : undefined;
    return readResult(copy, this.status());
  }

  /** The state that limits the log most, over all its sheets. */
  status(): SourceStatus {
    const statuses = this.#files.map((file) => file.status());
    const order: SourceState[] = ['loading', 'failed', 'not_loaded', 'refresh_failed', 'loaded'];
    const state = order.find((name) => statuses.some((status) => status.state === name));
    const failures = statuses.flatMap((status) => status.lastFailure ?? []);
    const lastFailure = failures.sort((a, b) => b.at.localeCompare(a.at))[0];
    // A frozen sheet is read once, so the most recent check is the updated sheet's.
    const checkedAt = statuses
      .flatMap((status) => status.checkedAt ?? [])
      .sort()
      .at(-1);
    const complete = statuses.every((status) => status.rows !== undefined);
    const dates = statuses.flatMap((status) => status.asOf ?? []).sort();
    return {
      state: state ?? 'not_loaded',
      ...(complete && {
        asOf: dates.at(-1) as string,
        rows: statuses.reduce((sum, status) => sum + (status.rows ?? 0), 0),
      }),
      ...(checkedAt && { checkedAt }),
      ...(lastFailure && { lastFailure }),
    };
  }

  dispose(): void {
    for (const file of this.#files) file.dispose();
  }

  /** Joins the sheets again only when one of them was replaced. */
  #join(parts: readonly (readonly ChangeEntry[])[]): Copy<ChangeLog> {
    const held = this.#joined;
    if (held?.parts.every((part, i) => part === parts[i])) return held.copy;
    const log = new ChangeLog(this.#sheets, parts);
    const copy = { asOf: log.through, data: log, rows: log.entries.length };
    this.#joined = { copy, parts };
    return copy;
  }
}

let bundledHistoricalArchive: HistoricalJournalsArchive | undefined;

/**
 * Lazily reads and parses the bundled historical archive once per process.
 * Uses synchronous `readFileSync` + `gunzipSync` alongside the synchronous
 * JSON parse and index build so callers settle cleanly under fake-timer event
 * loops without stalling on libuv threadpool work.
 */
function loadBundledHistoricalArchive(): HistoricalJournalsArchive {
  if (!bundledHistoricalArchive) {
    const parsed: unknown = JSON.parse(
      gunzipSync(readFileSync(HISTORICAL_ARCHIVE_URL)).toString('utf8'),
    );
    if (!isHistoricalArchiveData(parsed)) {
      throw new Error('Historical journals archive is malformed or uses an unsupported version.');
    }
    bundledHistoricalArchive = parseHistoricalJournals(parsed);
  }
  return bundledHistoricalArchive;
}

/** The files behind every tool. Nothing is requested until the first read. */
export function createFileStore({
  fetch,
  historicalJournals,
  leastJournals = LEAST_JOURNALS,
  now,
}: FileStoreOptions): FileStore {
  let cachedArchive: HistoricalJournalsArchive | undefined = historicalJournals;
  const readHistorical = (signal?: AbortSignal): Promise<HistoricalJournalsArchive> => {
    try {
      signal?.throwIfAborted();
      cachedArchive ??= loadBundledHistoricalArchive();
      return Promise.resolve(cachedArchive);
    } catch (error) {
      return Promise.reject(error);
    }
  };
  const journals = new SourceFile<JournalSnapshot>({
    leastRows: leastJournals,
    load: (signal, held) => loadJournals(fetch, signal, held),
    name: 'journal CSV',
    now,
    recheckMs: CSV_RECHECK_MS,
  });

  const falseClaims = new SourceFile<FalseClaimsList>({
    load: async (signal) => {
      const list = parseFalseClaims(await fetchSheet(fetch, FALSE_CLAIMS_SHEET, signal));
      return {
        data: list,
        rows: list.entries.length,
        ...(list.updatedOn && { asOf: list.updatedOn }),
      };
    },
    name: FALSE_CLAIMS_SHEET.name,
    now,
    recheckMs: SHEET_RECHECK_MS,
  });

  const logSource = (change: ChangeKind) =>
    new LogSource(
      LOG_SHEETS[change],
      LOG_SHEETS[change].map(
        (source) =>
          new SourceFile<readonly ChangeEntry[]>({
            load: async (signal) => {
              const bytes = await fetchSheet(fetch, source, signal);
              const today = new Date(now()).toISOString().slice(0, 10);
              const entries = parseLogSheet(bytes, source, today);
              const dates = entries.map((entry) => entry.orderDate).sort();
              return { asOf: dates.at(-1) ?? '', data: entries, rows: entries.length };
            },
            name: source.name,
            now,
            recheckMs: source.frozen ? Number.POSITIVE_INFINITY : SHEET_RECHECK_MS,
          }),
      ),
    );
  const added = logSource('added');
  const withdrawn = logSource('withdrawn');

  return {
    addedLog: (signal, waitMs) => added.read(signal, waitMs),
    dispose: () => {
      for (const source of [journals, added, withdrawn, falseClaims]) source.dispose();
    },
    falseClaims: async (signal, waitMs) => {
      const copy = await falseClaims.read(signal, waitMs);
      return readResult(copy, falseClaims.status());
    },
    historicalJournals: readHistorical,
    journals: async (signal, waitMs) => {
      const copy = await journals.read(signal, waitMs);
      return readResult(copy, journals.status());
    },
    status: () => ({
      journal_snapshot: journals.status(),
      added_log: added.status(),
      withdrawal_log: withdrawn.status(),
      false_claims_list: falseClaims.status(),
    }),
    withdrawalLog: (signal, waitMs) => withdrawn.read(signal, waitMs),
  };
}

/** Downloads the CSV only when its name, which carries the date, has changed. */
async function loadJournals(
  fetch: typeof globalThis.fetch,
  signal: AbortSignal,
  held: Copy<JournalSnapshot> | undefined,
): Promise<Copy<JournalSnapshot>> {
  const pointer = await request(fetch, JOURNAL_CSV_URL, signal, 'manual');
  await pointer.body?.cancel();
  const target = journalCsvTarget(pointer);
  const fileName = target.pathname.slice(target.pathname.lastIndexOf('/') + 1);
  if (held?.data.fileName === fileName) return held;

  const response = await request(fetch, target.href, signal, 'error');
  await requireOk(response);
  const snapshot = parseJournalCsv(await readFile(response), fileName);
  return { asOf: snapshot.date, data: snapshot, rows: snapshot.rows.length };
}

/**
 * The storage address the CSV link redirects to. It is signed, so it never goes
 * into a message or a log.
 */
function journalCsvTarget(pointer: Response): URL {
  const location = pointer.headers.get('location');
  const redirects = pointer.status >= 300 && pointer.status < 400;
  if (!redirects || !location) {
    throw new SourceFileError(
      redirects ? 'bad_redirect' : 'http_status',
      `The journal CSV link answered ${pointer.status} without the redirect that names the file.`,
    );
  }
  const target = URL.parse(location, JOURNAL_CSV_URL);
  if (target?.protocol !== 'https:' || !target.hostname.endsWith(JOURNAL_CSV_HOST)) {
    throw new SourceFileError(
      'bad_redirect',
      'The journal CSV link redirects to an address that is not its storage host.',
    );
  }
  return target;
}

async function fetchSheet(
  fetch: typeof globalThis.fetch,
  { gid, id }: Sheet,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const url = `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
  const response = await request(fetch, url, signal, 'follow');
  await requireOk(response);
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/csv')) {
    await response.body?.cancel();
    throw new SourceFileError(
      'not_csv',
      'The sheet export answered with something other than CSV.',
    );
  }
  return readFile(response);
}

async function request(
  fetch: typeof globalThis.fetch,
  url: string,
  signal: AbortSignal,
  redirect: 'error' | 'follow' | 'manual',
): Promise<Response> {
  try {
    return await fetch(url, { headers: { 'User-Agent': userAgent() }, redirect, signal });
  } catch (cause) {
    throw new SourceFileError('network', 'The request failed before an answer arrived.', { cause });
  }
}

async function requireOk(response: Response): Promise<void> {
  if (response.status === 200) return;
  await response.body?.cancel();
  throw new SourceFileError('http_status', `The source answered with status ${response.status}.`);
}

async function readFile(response: Response): Promise<Uint8Array> {
  try {
    return await readBody(response, MAX_FILE_BYTES);
  } catch (cause) {
    if (cause instanceof BodyTooLargeError) {
      throw new SourceFileError('too_large', 'The file is far larger than it should be.', {
        cause,
      });
    }
    throw new SourceFileError('network', 'The connection closed before the file was complete.', {
      cause,
    });
  }
}
