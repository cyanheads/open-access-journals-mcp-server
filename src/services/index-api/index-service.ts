/**
 * @fileoverview Client for the live index: paces and retries its requests,
 * states every failure as one of the reasons the tools declare, and reads
 * result pages, article samples, and identifier batches.
 * @module services/index-api/index-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  internalError,
  JsonRpcErrorCode,
  McpError,
  rateLimited,
  requestCancelled,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  logger,
  type Pacer,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import { BodyTooLargeError, readBody } from '@/services/http/body.js';
import type { CallDeadline } from '@/services/http/deadline.js';
import { Turns } from '@/services/http/turns.js';
import { userAgent } from '@/services/http/user-agent.js';
import { canonicalIssns } from '@/services/journals/identifiers.js';
import {
  CONTROL_ISSNS,
  CONTROL_PREDECESSOR_ISSNS,
  ISSN_FIELD,
  type KeyQuery,
  LOOKUP_SORT,
  lookupQuery,
  packKeys,
} from './batches.js';
import { recordDois, recordIssns } from './mappers.js';
import {
  advance,
  continuedQuery,
  isSendable,
  longestInput,
  MAX_URL_CHARS,
  PAGE_SIZE,
  type PageRequest,
  type Position,
  pageAt,
  planSearch,
  type SearchPlan,
  type SearchQuery,
  searchUrl,
  toPlace,
  toPosition,
  WINDOW_ROWS,
} from './paging.js';
import type { QueryClause, SearchTarget } from './query-text.js';
import {
  type ArticleRecord,
  ArticleRecordSchema,
  type JournalRecord,
  JournalRecordSchema,
  SearchEnvelopeSchema,
} from './records.js';

/** Pacer limits shared across all callers of the live index. */
const PACER_MIN_START_GAP_MS = 500;
const PACER_MAX_CONCURRENT = 4;
const PACER_COOLDOWN_BASE_MS = 5_000;
const PACER_COOLDOWN_MAX_MS = 60_000;
/** Optional side reads hold at most one slot so primary requests keep at least three. */
const MAX_CONCURRENT_SIDE_READS = 1;
/** One attempt, body included. */
const ATTEMPT_MS = 15_000;
const RETRIES = 2;
/** Time a side read must leave, so that it never costs the call its answer. */
const SIDE_READ_RESERVE_MS = 3_000;
/**
 * Requests of one tool call that are out or in line at a time. The line is shared
 * by all callers, and a check of 1,000 journals would otherwise fill it.
 */
const REQUESTS_PER_CALL = 2;
/** A page of 50 records takes about 200 kB. */
const MAX_ANSWER_BYTES = 16_000_000;
/** Upstream pages one search page reads when its rows are also checked here. */
const CHECKED_PAGES = 8;

/** The upstream gives this 400 for a refused query and for a failed search alike. */
const REFUSED_QUERY = /^There was an error executing your query/;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface IndexServiceOptions {
  fetch: Fetch;
  now: () => number;
}

/** What each request of one tool call shares. */
export interface IndexCall {
  ctx: Context;
  deadline: CallDeadline;
}

/** The `data.reason` of every failure this service states. A tool declares those it can meet. */
export type IndexFailureReason =
  | 'query_too_long'
  | 'rate_limited'
  | 'record_too_large'
  | 'upstream_rejected'
  | 'upstream_unavailable';

interface RecordOf {
  articles: ArticleRecord;
  journals: JournalRecord;
}

const RECORD_SCHEMAS: { [T in SearchTarget]: z.ZodType<RecordOf[T]> } = {
  articles: ArticleRecordSchema,
  journals: JournalRecordSchema,
};

export interface PageOptions<R> {
  /** Keeps a row when true. For a condition the index can't test. */
  check?: ((record: R) => boolean) | undefined;
  /** The position and total an earlier page's cursor held. */
  from?: { position: Position; total: number } | undefined;
  limit: number;
}

export interface ResultPage<R> {
  /** Where the next page starts. Absent when there is none. */
  next?: Position;
  /** At most `limit`. */
  records: R[];
  /** Upstream rows consumed, the ones `check` turned down included. */
  rowsRead: number;
  /**
   * `full`: the page holds `limit` rows. `end`: the list is over. `read_limit`:
   * the most pages one call reads when `check` is set. `deadline`: the call ran
   * out of time after reading at least one row. `window`: later rows can't be reached.
   */
  stopped: 'deadline' | 'end' | 'full' | 'read_limit' | 'window';
  total: number;
  /** Set when `check` was used and this call didn't read the whole list. */
  totalIsUpperBound: boolean;
}

export interface ArticleSample {
  /** Fewer articles were read than asked for, because time ran out. */
  cutShort: boolean;
  /** Newest first, each article once. */
  records: ArticleRecord[];
  /** Articles that match, read or not. */
  total: number;
}

/** A key in neither `found` nor `unread` has no record. */
export interface KeyLookup<R> {
  /** Why keys were left unread. Set exactly when some were. */
  failure?: McpError;
  /** A record is listed under each key it holds. Two keys can share one record. */
  found: ReadonlyMap<string, readonly R[]>;
  unread: readonly string[];
}

export interface IssnLookupOptions {
  /** Conditions a journal must also meet. They replace the control ISSNs, which might not meet them. */
  clauses?: readonly QueryClause[] | undefined;
  /** Makes one attempt, leaves time for the answer, and reports failures as unread keys. */
  sideRead?: boolean | undefined;
}

export interface IndexService {
  /** Stops the pacer. Queued requests reject. */
  dispose(): void;
  /**
   * Articles by DOI, given in the form `normalizeDoi` returns.
   * @throws when no batch could be read, or when a DOI is too long to send
   */
  findArticlesByDoi(dois: readonly string[], call: IndexCall): Promise<KeyLookup<ArticleRecord>>;
  /**
   * Journals by either ISSN, given in the form `normalizeIssn` returns.
   * @throws when no batch could be read, unless it is a side read
   */
  findJournalsByIssn(
    issns: readonly string[],
    call: IndexCall,
    options?: IssnLookupOptions,
  ): Promise<KeyLookup<JournalRecord>>;
  /** Journals by an ISSN they record as a predecessor's. Always a side read. */
  findSuccessors(issns: readonly string[], call: IndexCall): Promise<KeyLookup<JournalRecord>>;
  /**
   * The newest matching articles, at most 1,000. When time runs short it keeps
   * the unbroken run of pages from the newest on.
   */
  sampleArticles(query: SearchQuery, sample: number, call: IndexCall): Promise<ArticleSample>;
  /**
   * One page of a search. `next` is set only when a later page has a row, or
   * when the read limit ended the search for one.
   */
  search<T extends SearchTarget>(
    plan: SearchPlan<T>,
    options: PageOptions<RecordOf[T]>,
    call: IndexCall,
  ): Promise<ResultPage<RecordOf[T]>>;
}

/** Why one attempt failed, before it is put in terms a caller can act on. */
class AttemptError extends Error {
  override readonly name = 'AttemptError';
  readonly reason: 'defect' | 'record_too_large' | 'upstream_rejected' | 'upstream_unavailable';
  readonly retry: boolean;

  constructor(
    reason: AttemptError['reason'],
    message: string,
    { cause, retry }: { cause?: unknown; retry: boolean },
  ) {
    super(message, { cause });
    this.reason = reason;
    this.retry = retry;
  }
}

/**
 * Thrown inside the pacer task for a side-read 429 so the shared pacer does not
 * close or deepen its global cooldown gate against primary calls.
 */
class SideReadRateLimitError extends Error {
  override readonly name = 'SideReadRateLimitError';
  readonly retryAfter: number | undefined;

  constructor(retryAfter?: number) {
    super('DOAJ answered 429 on a side read.');
    this.retryAfter = retryAfter;
  }
}

/** A failure is a value here because some readers keep what they already have. */
type Answer<T> =
  | { ok: true; value: T }
  | {
      error: McpError;
      ok: false;
      /** The call ran out of time, whatever `error` says of the last attempt. */
      outOfTime: boolean;
      /** The upstream response body exceeded {@link MAX_ANSWER_BYTES}. */
      tooLarge?: boolean;
    };

interface SideReadWaiter {
  dispatch: () => void;
  onAbort?: (() => void) | undefined;
  reject: (error: unknown) => void;
  shedTimer?: ReturnType<typeof setTimeout> | undefined;
  signal: AbortSignal;
}

interface Rows<R> {
  results: R[];
  total: number;
}

interface IndexRequest<T extends SearchTarget> extends PageRequest {
  query: string;
  sideRead?: boolean;
  /** Ends this request early. Defaults to the caller's own signal. */
  signal?: AbortSignal;
  sort: string;
  target: T;
}

export function createIndexService(options: IndexServiceOptions): IndexService {
  return new LiveIndexService(options);
}

class LiveIndexService implements IndexService {
  readonly #fetch: Fetch;
  readonly #now: () => number;
  /** Keyed by the context of a tool call, so a call that ends takes its turns with it. */
  readonly #turns = new WeakMap<Context, Turns>();
  readonly #pacer: Pacer = createPacer({
    name: 'journal-index',
    minStartGapMs: PACER_MIN_START_GAP_MS,
    maxConcurrent: PACER_MAX_CONCURRENT,
    cooldown: { baseMs: PACER_COOLDOWN_BASE_MS, maxMs: PACER_COOLDOWN_MAX_MS },
  });
  /** Primary requests waiting in `#pacer` before dispatch, and primaries currently in flight. */
  #waitingPrimary = 0;
  #activePrimary = 0;
  /** Optional side reads currently dispatched through `#pacer` (capped at 1). */
  #activeSideReads = 0;
  /** Instant of the most recent request dispatched through `#pacer`, so side reads never jump ahead of a start gap. */
  #lastStartAt = Number.NEGATIVE_INFINITY;
  /** Dedicated process-wide pause for side reads after any side-read 429 (5 s–60 s). */
  #sideReadPausedUntil = 0;
  readonly #sideReadQueue: SideReadWaiter[] = [];
  #sideReadTimer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor({ fetch, now }: IndexServiceOptions) {
    this.#fetch = fetch;
    this.#now = now;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#clearSideReadTimer();
    for (const entry of this.#sideReadQueue.splice(0, this.#sideReadQueue.length)) {
      this.#detachSideRead(entry);
      entry.reject(requestCancelled('The journal-index pacer has been disposed.'));
    }
    this.#pacer.dispose();
  }

  async search<T extends SearchTarget>(
    plan: SearchPlan<T>,
    { check, from, limit }: PageOptions<RecordOf[T]>,
    call: IndexCall,
  ): Promise<ResultPage<RecordOf[T]>> {
    assertSendable(plan);
    const records: RecordOf[T][] = [];
    let place = toPlace(from?.position);
    let rowsRead = 0;
    let pagesRead = 0;
    let maxPageSize = PAGE_SIZE;

    const pageFrom = (offset: number) =>
      pageAt(offset, check ? maxPageSize : Math.max(1, limit - records.length), maxPageSize);

    const readFitted = async (
      segment: string,
      bound: string | undefined,
      offset: number,
      signal = call.ctx.signal,
    ): Promise<{ answer: Answer<Rows<RecordOf[T]>>; drop: number }> => {
      for (;;) {
        const page = pageFrom(offset);
        const answer = await this.#ask(
          {
            page: page.page,
            pageSize: page.pageSize,
            query: continuedQuery(plan, segment, bound),
            signal,
            sort: plan.upstreamSort,
            target: plan.target,
          },
          call,
        );
        if (answer.ok) {
          pagesRead++;
          return { answer, drop: page.drop };
        }
        if (answer.tooLarge && page.pageSize > 1) {
          maxPageSize = Math.min(maxPageSize, Math.floor(page.pageSize / 2));
          continue;
        }
        return { answer, drop: page.drop };
      }
    };

    // The total is the sum over all segments, so a first page starts by reading each one.
    const firstPages = from
      ? []
      : await together(
          call.ctx.signal,
          plan.segments.map((segment) => async (signal) => {
            const { answer } = await readFitted(segment, undefined, 0, signal);
            return unwrap(answer);
          }),
        );
    const total = from?.total ?? firstPages.reduce((sum, page) => sum + page.total, 0);

    const finish = (stopped: ResultPage<RecordOf[T]>['stopped']): ResultPage<RecordOf[T]> => {
      const readAll = stopped === 'end' && !from;
      const reachable = place.skip < WINDOW_ROWS;
      return {
        records,
        rowsRead,
        stopped: stopped === 'end' || reachable ? stopped : 'window',
        total: check && readAll ? records.length : total,
        totalIsUpperBound: check !== undefined && !readAll,
        ...(stopped !== 'end' && reachable && { next: toPosition(plan, place) }),
      };
    };

    for (const [index, segment] of plan.segments.entries()) {
      if (index < place.segment) continue;
      if (index > place.segment) place = { segment: index, skip: 0 };
      let { bound, skip: offset } = place;
      let ready = firstPages[index];
      for (;;) {
        if (offset >= WINDOW_ROWS) {
          // Asking again from the last row consumed opens a new window, except under an offset sort.
          ({ bound, skip: offset } = place);
          if (offset >= WINDOW_ROWS) return finish('window');
        }
        if (check && !ready && pagesRead >= CHECKED_PAGES) {
          return finish(records.length === limit ? 'full' : 'read_limit');
        }
        let answer: Rows<RecordOf[T]>;
        let drop = 0;
        if (ready) {
          answer = ready;
          ready = undefined;
        } else {
          const read = await readFitted(segment, bound, offset);
          if (!read.answer.ok) {
            if (read.answer.outOfTime && records.length > 0) {
              return finish(records.length === limit ? 'full' : 'deadline');
            }
            throw read.answer.error;
          }
          answer = read.answer.value;
          drop = read.drop;
        }
        const rows = answer.results.slice(drop);
        for (const row of rows) {
          const kept = check?.(row) ?? true;
          // The page is full and this row is the first of the next one.
          if (kept && records.length === limit) return finish('full');
          if (kept) records.push(row);
          place = advance(plan, place, row);
          offset++;
          rowsRead++;
        }
        if (offset >= answer.total) break;
        if (rows.length === 0) {
          throw unavailable('DOAJ returned an empty page in the middle of a list.');
        }
        if (!check && records.length === limit) return finish('full');
      }
    }
    return finish('end');
  }

  async sampleArticles(
    query: SearchQuery,
    sample: number,
    call: IndexCall,
  ): Promise<ArticleSample> {
    const plan = planSearch('articles', query, 'newest');
    assertSendable(plan);
    let maxPageSize = Math.min(PAGE_SIZE, sample);

    let firstAnswer: Answer<Rows<ArticleRecord>>;
    for (;;) {
      firstAnswer = await this.#ask(
        {
          page: 1,
          pageSize: maxPageSize,
          query: plan.indexQuery,
          signal: call.ctx.signal,
          sort: plan.upstreamSort,
          target: plan.target,
        },
        call,
      );
      if (firstAnswer.ok || !firstAnswer.tooLarge || maxPageSize === 1) break;
      maxPageSize = Math.floor(maxPageSize / 2);
    }
    const first = unwrap(firstAnswer);
    const targetRows = Math.min(sample, first.total, WINDOW_ROWS);
    const ranges: { end: number; start: number }[] = [];
    if (first.results.length > 0) {
      for (let start = first.results.length; start < targetRows; start += maxPageSize) {
        ranges.push({ end: Math.min(start + maxPageSize, targetRows), start });
      }
    }

    const readRange = async (
      start: number,
      end: number,
      signal: AbortSignal,
    ): Promise<{ cutShort: boolean; results: ArticleRecord[] }> => {
      const collected: ArticleRecord[] = [];
      let offset = start;
      while (offset < end) {
        const page = pageAt(offset, maxPageSize, maxPageSize);
        const answer = await this.#ask(
          {
            page: page.page,
            pageSize: page.pageSize,
            query: plan.indexQuery,
            signal,
            sort: plan.upstreamSort,
            target: plan.target,
          },
          call,
        );
        if (!answer.ok) {
          if (answer.tooLarge && page.pageSize > 1) {
            maxPageSize = Math.min(maxPageSize, Math.floor(page.pageSize / 2));
            continue;
          }
          if (answer.outOfTime) return { cutShort: true, results: collected };
          throw answer.error;
        }
        const slice = answer.value.results.slice(page.drop, page.drop + (end - offset));
        collected.push(...slice);
        offset += slice.length;
        if (offset >= answer.value.total || slice.length === 0) break;
      }
      return { cutShort: false, results: collected };
    };

    const rest = await together(
      call.ctx.signal,
      ranges.map(
        ({ end, start }) =>
          (signal) =>
            readRange(start, end, signal),
      ),
    );
    const rows: ArticleRecord[] = [...first.results];
    let cutShort = false;
    for (const part of rest) {
      rows.push(...part.results);
      if (part.cutShort) {
        cutShort = true;
        break;
      }
    }
    const kept = rows.slice(0, sample);
    return {
      // Articles of one month have no fixed order, so one can show up on two pages.
      records: [...new Map(kept.map((record) => [record.id, record])).values()],
      cutShort,
      total: first.total,
    };
  }

  findJournalsByIssn(
    issns: readonly string[],
    call: IndexCall,
    { clauses = [], sideRead = false }: IssnLookupOptions = {},
  ): Promise<KeyLookup<JournalRecord>> {
    return this.#lookup(
      {
        always: clauses.length > 0 ? [] : CONTROL_ISSNS,
        clauses,
        field: ISSN_FIELD,
        keyInput: 'issns',
        keysOf: recordIssns,
        sideRead,
        target: 'journals',
      },
      issns,
      call,
    );
  }

  findSuccessors(issns: readonly string[], call: IndexCall): Promise<KeyLookup<JournalRecord>> {
    return this.#lookup(
      {
        always: CONTROL_PREDECESSOR_ISSNS,
        clauses: [],
        field: 'bibjson.replaces.exact',
        keyInput: 'issns',
        keysOf: ({ bibjson }) => canonicalIssns(bibjson.replaces ?? []),
        sideRead: true,
        target: 'journals',
      },
      issns,
      call,
    );
  }

  findArticlesByDoi(dois: readonly string[], call: IndexCall): Promise<KeyLookup<ArticleRecord>> {
    return this.#lookup(
      {
        always: [],
        clauses: [],
        field: 'index.doi.exact',
        keyInput: 'dois',
        keysOf: recordDois,
        sideRead: false,
        target: 'articles',
      },
      dois,
      call,
    );
  }

  async #lookup<T extends SearchTarget>(
    lookup: Lookup<T>,
    keys: readonly string[],
    call: IndexCall,
  ): Promise<KeyLookup<RecordOf[T]>> {
    const query: KeyQuery = {
      ...lookup,
      clauses: lookup.clauses.map(({ clause }) => clause),
    };
    const batches = packKeys(query, [...new Set(keys)]);
    if (!batches) throw queryTooLong(longestInput(lookup) ?? lookup.keyInput);

    const answers = await Promise.all(
      batches.map(async (batch) => ({
        answer: await this.#readBatch(lookup, lookupQuery(query, batch), call),
        batch,
      })),
    );

    const found = new Map<string, RecordOf[T][]>();
    const unread: string[] = [];
    let failure: McpError | undefined;
    for (const { answer, batch } of answers) {
      if (!answer.ok) {
        failure ??= answer.error;
        unread.push(...batch);
        continue;
      }
      const asked = new Set(batch);
      let hasStray = false;
      for (const record of answer.value) {
        const held = lookup.keysOf(record);
        const matched = new Set(held.filter((key) => asked.has(key)));
        for (const key of matched) {
          const records = found.get(key);
          if (records) records.push(record);
          else found.set(key, [record]);
        }
        hasStray ||= matched.size === 0 && !held.some((key) => lookup.always.includes(key));
      }
      // A record that holds none of the keys was found by one of them, so none is a sure miss.
      const missing = hasStray ? batch.filter((key) => !found.has(key)) : [];
      if (missing.length > 0) {
        failure ??= unavailable(
          'DOAJ returned a record that holds none of the identifiers asked for.',
        );
        unread.push(...missing);
      }
    }
    if (failure && !lookup.sideRead && !answers.some(({ answer }) => answer.ok)) throw failure;
    return { found, unread, ...(failure && { failure }) };
  }

  /** Every record of one batch, or the first failure. Part of a batch can't show that a key has no record. */
  async #readBatch<T extends SearchTarget>(
    { always, keysOf, sideRead, target }: Lookup<T>,
    query: string,
    call: IndexCall,
  ): Promise<Answer<RecordOf[T][]>> {
    let maxPageSize = PAGE_SIZE;
    let first: Answer<Rows<RecordOf[T]>>;
    for (;;) {
      first = await this.#ask(
        { page: 1, pageSize: maxPageSize, query, sideRead, sort: LOOKUP_SORT, target },
        call,
      );
      if (first.ok || !first.tooLarge || maxPageSize === 1) break;
      maxPageSize = Math.floor(maxPageSize / 2);
    }
    if (!first.ok) return first;
    // A batch asks for some hundred keys at most, and rows past the window can't be read.
    if (first.value.total > WINDOW_ROWS) {
      return {
        error: unavailable('DOAJ answered a lookup with more records than it can have.'),
        ok: false,
        outOfTime: false,
      };
    }
    if (first.value.total > 0 && first.value.results.length === 0) {
      return {
        error: unavailable('DOAJ returned an empty page in the middle of a lookup.'),
        ok: false,
        outOfTime: false,
      };
    }
    const records = [...first.value.results];
    const ranges: { end: number; start: number }[] = [];
    for (let start = first.value.results.length; start < first.value.total; start += maxPageSize) {
      ranges.push({ end: Math.min(start + maxPageSize, first.value.total), start });
    }

    const readRange = async (start: number, end: number): Promise<Answer<RecordOf[T][]>> => {
      const collected: RecordOf[T][] = [];
      let offset = start;
      while (offset < end) {
        const page = pageAt(offset, maxPageSize, maxPageSize);
        const answer = await this.#ask(
          { page: page.page, pageSize: page.pageSize, query, sideRead, sort: LOOKUP_SORT, target },
          call,
        );
        if (!answer.ok) {
          if (answer.tooLarge && page.pageSize > 1) {
            maxPageSize = Math.min(maxPageSize, Math.floor(page.pageSize / 2));
            continue;
          }
          return answer;
        }
        const slice = answer.value.results.slice(page.drop, page.drop + (end - offset));
        collected.push(...slice);
        offset += slice.length;
        if (offset >= answer.value.total) break;
        if (slice.length === 0) {
          return {
            error: unavailable('DOAJ returned an empty page in the middle of a lookup.'),
            ok: false,
            outOfTime: false,
          };
        }
      }
      return { ok: true, value: collected };
    };

    for (const answer of await Promise.all(ranges.map(({ end, start }) => readRange(start, end)))) {
      if (!answer.ok) return answer;
      records.push(...answer.value);
    }
    if (
      always.length > 0 &&
      !records.some((record) => keysOf(record).some((key) => always.includes(key)))
    ) {
      return {
        error: unavailable('DOAJ answered a lookup without the journals that are always listed.'),
        ok: false,
        outOfTime: false,
      };
    }
    return { ok: true, value: records };
  }

  /**
   * One request with its retries. Every upstream failure is put into the
   * tools' terms here and nowhere else. Rejects only with an abort's own
   * reason, or with an error that is a bug.
   */
  #ask<T extends SearchTarget>(
    request: IndexRequest<T>,
    call: IndexCall,
  ): Promise<Answer<Rows<RecordOf[T]>>> {
    let turns = this.#turns.get(call.ctx);
    if (!turns) {
      turns = new Turns(REQUESTS_PER_CALL);
      this.#turns.set(call.ctx, turns);
    }
    return turns.take(() => this.#askNow(request, call));
  }

  async #askNow<T extends SearchTarget>(
    { query, sideRead = false, sort, target, ...request }: IndexRequest<T>,
    { ctx, deadline }: IndexCall,
  ): Promise<Answer<Rows<RecordOf[T]>>> {
    const signal = request.signal ?? ctx.signal;
    signal.throwIfAborted();
    const url = searchUrl(target, query, sort, request);
    if (url.length > MAX_URL_CHARS) throw queryTooLong(undefined);
    const reserveMs = sideRead ? SIDE_READ_RESERVE_MS : 0;
    const deadlineMs = deadline.remainingMs();
    if (deadlineMs <= reserveMs) {
      return {
        error: unavailable('No time was left in this call to ask DOAJ.'),
        ok: false,
        outOfTime: true,
      };
    }
    // Kept apart from what withRetry throws, which on an expired deadline is not the cause.
    let failure: unknown;
    try {
      const value = await withRetry(
        async (attempt) => {
          try {
            const maxWaitMs = Math.max(0, deadline.remainingMs() - reserveMs);
            return readRows(
              target,
              await this.#send(url, attempt.signal, signal, maxWaitMs, sideRead),
            );
          } catch (error) {
            failure = error;
            throw error;
          }
        },
        {
          context: ctx,
          deadlineMs,
          isTransient,
          maxDelayMs: deadlineMs,
          maxRetries: sideRead ? 0 : RETRIES,
          operation: 'journal-index search',
          signal,
        },
      );
      return { ok: true, value };
    } catch (error) {
      signal.throwIfAborted();
      if (failure instanceof AttemptError && failure.reason === 'defect') {
        // Not `ctx.log`, which the client reads too: the message quotes DOAJ's own answer.
        const context = requestContextService.createRequestContext({
          additionalContext: { query, sort, target },
          operation: 'journal-index search',
          parentContext: { requestId: ctx.requestId },
        });
        logger.error(failure.message, failure, context);
      }
      return {
        error: this.#stated(failure ?? error),
        ok: false,
        outOfTime: isShed(failure) || dataOf(error)?.reason === 'retry_deadline_exceeded',
        ...(failure instanceof AttemptError &&
          failure.reason === 'record_too_large' && { tooLarge: true }),
      };
    }
  }

  /**
   * One paced attempt. Primary requests go straight into `#pacer` ahead of
   * queued side reads. Optional side reads wait outside `#pacer` until no
   * primary is waiting, at most one side read is active, and the start gap has
   * cleared; during any cooldown or side-read 429 pause they shed immediately.
   */
  #send(
    url: string,
    attemptSignal: AbortSignal,
    callerSignal: AbortSignal,
    maxWaitMs: number,
    sideRead: boolean,
  ): Promise<{ body: string; status: number }> {
    return sideRead
      ? this.#sendSideRead(url, attemptSignal, callerSignal, maxWaitMs)
      : this.#sendPrimary(url, attemptSignal, callerSignal, maxWaitMs);
  }

  async #sendPrimary(
    url: string,
    attemptSignal: AbortSignal,
    callerSignal: AbortSignal,
    maxWaitMs: number,
  ): Promise<{ body: string; status: number }> {
    this.#waitingPrimary++;
    let started = false;
    try {
      return await this.#pacer.run(
        async () => {
          started = true;
          this.#waitingPrimary--;
          this.#activePrimary++;
          this.#lastStartAt = this.#now();
          this.#pumpSideReads();
          return await this.#performFetch(url, attemptSignal, false);
        },
        { maxWaitMs, signal: callerSignal },
      );
    } finally {
      if (started) this.#activePrimary--;
      else this.#waitingPrimary--;
      this.#pumpSideReads();
    }
  }

  #sendSideRead(
    url: string,
    attemptSignal: AbortSignal,
    callerSignal: AbortSignal,
    maxWaitMs: number,
  ): Promise<{ body: string; status: number }> {
    if (this.#disposed) {
      return Promise.reject(requestCancelled('The journal-index pacer has been disposed.'));
    }
    if (callerSignal.aborted) return Promise.reject(callerSignal.reason);
    const pauseMs = this.#sideReadPauseRemainingMs();
    if (pauseMs > 0) return Promise.reject(sideReadPauseError(pauseMs));

    const enqueuedAt = this.#now();
    return new Promise((resolve, reject) => {
      const entry: SideReadWaiter = {
        dispatch: () => {
          this.#activeSideReads++;
          const remainingWaitMs = Math.max(0, maxWaitMs - (this.#now() - enqueuedAt));
          void this.#pacer
            .run(
              async () => {
                this.#lastStartAt = this.#now();
                return await this.#performFetch(url, attemptSignal, true);
              },
              { maxWaitMs: remainingWaitMs, signal: callerSignal },
            )
            .then(
              (value) => {
                this.#activeSideReads--;
                this.#pumpSideReads();
                resolve(value);
              },
              (error: unknown) => {
                this.#activeSideReads--;
                if (error instanceof SideReadRateLimitError) {
                  const waitMs = Math.min(
                    Math.max(PACER_COOLDOWN_BASE_MS, (error.retryAfter ?? 0) * 1_000),
                    PACER_COOLDOWN_MAX_MS,
                  );
                  this.#sideReadPausedUntil = Math.max(
                    this.#sideReadPausedUntil,
                    this.#now() + waitMs,
                  );
                  this.#pumpSideReads();
                  reject(
                    rateLimited('DOAJ answered 429.', {
                      retryAfter: error.retryAfter ?? Math.ceil(waitMs / 1_000),
                    }),
                  );
                  return;
                }
                this.#pumpSideReads();
                reject(error);
              },
            );
        },
        reject,
        signal: callerSignal,
      };

      entry.shedTimer = setTimeout(() => {
        entry.shedTimer = undefined;
        this.#pumpSideReads();
        if (!this.#removeSideRead(entry)) return;
        reject(
          rateLimited('No journal-index request slot available for side read.', {
            reason: 'pacer_shed',
            retryAfter: 1,
          }),
        );
      }, maxWaitMs);
      entry.shedTimer.unref?.();

      entry.onAbort = () => {
        if (!this.#removeSideRead(entry)) return;
        reject(callerSignal.reason);
        this.#pumpSideReads();
      };
      callerSignal.addEventListener('abort', entry.onAbort, { once: true });

      this.#sideReadQueue.push(entry);
      this.#pumpSideReads();
    });
  }

  async #performFetch(
    url: string,
    attemptSignal: AbortSignal,
    sideRead: boolean,
  ): Promise<{ body: string; status: number }> {
    const attempt = new AbortController();
    const timer = setTimeout(
      () => attempt.abort(new DOMException('The attempt timed out.', 'TimeoutError')),
      ATTEMPT_MS,
    );
    try {
      const response = await this.#fetch(url, {
        headers: { accept: 'application/json', 'user-agent': userAgent() },
        signal: AbortSignal.any([attemptSignal, attempt.signal]),
      });
      if (response.status === 429) {
        await response.body?.cancel();
        const hint = this.#retryAfter(response.headers);
        if (sideRead) throw new SideReadRateLimitError(hint.retryAfter);
        // The pacer reads this code and `retryAfter` to hold back every other request.
        throw rateLimited('DOAJ answered 429.', hint);
      }
      const body = await readBody(response, MAX_ANSWER_BYTES);
      return { body: new TextDecoder().decode(body), status: response.status };
    } catch (error) {
      if (error instanceof McpError || error instanceof SideReadRateLimitError) throw error;
      if (error instanceof BodyTooLargeError) {
        throw new AttemptError(
          'record_too_large',
          'DOAJ returned a record larger than this server can read.',
          { cause: error, retry: false },
        );
      }
      throw new AttemptError(
        'upstream_unavailable',
        isNamed(error, 'TimeoutError')
          ? 'DOAJ did not answer in time.'
          : 'DOAJ could not be reached.',
        { cause: error, retry: true },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  #sideReadPauseRemainingMs(): number {
    return Math.max(
      this.#pacer.cooldown.remainingMs,
      Math.max(0, this.#sideReadPausedUntil - this.#now()),
    );
  }

  #clearSideReadTimer(): void {
    if (this.#sideReadTimer === undefined) return;
    clearTimeout(this.#sideReadTimer);
    this.#sideReadTimer = undefined;
  }

  #detachSideRead(entry: SideReadWaiter): void {
    if (entry.shedTimer !== undefined) {
      clearTimeout(entry.shedTimer);
      entry.shedTimer = undefined;
    }
    if (entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort);
      entry.onAbort = undefined;
    }
  }

  #removeSideRead(entry: SideReadWaiter): boolean {
    const index = this.#sideReadQueue.indexOf(entry);
    if (index === -1) return false;
    this.#sideReadQueue.splice(index, 1);
    this.#detachSideRead(entry);
    return true;
  }

  #pumpSideReads(): void {
    this.#clearSideReadTimer();
    if (this.#sideReadQueue.length === 0) return;
    const pauseMs = this.#sideReadPauseRemainingMs();
    if (pauseMs > 0) {
      const error = sideReadPauseError(pauseMs);
      for (const entry of this.#sideReadQueue.splice(0, this.#sideReadQueue.length)) {
        this.#detachSideRead(entry);
        entry.reject(error);
      }
      return;
    }
    if (
      this.#waitingPrimary > 0 ||
      this.#activeSideReads >= MAX_CONCURRENT_SIDE_READS ||
      this.#activePrimary + this.#activeSideReads >= PACER_MAX_CONCURRENT
    ) {
      return;
    }
    const now = this.#now();
    const earliest = this.#lastStartAt + PACER_MIN_START_GAP_MS;
    if (earliest > now) {
      this.#sideReadTimer = setTimeout(() => {
        this.#sideReadTimer = undefined;
        this.#pumpSideReads();
      }, earliest - now);
      this.#sideReadTimer.unref?.();
      return;
    }
    const entry = this.#sideReadQueue.shift();
    if (!entry) return;
    this.#detachSideRead(entry);
    entry.dispatch();
  }

  /** Whole seconds from a `Retry-After` header, which holds seconds or a date. */
  #retryAfter(headers: Headers): { retryAfter?: number } {
    const text = headers.get('retry-after')?.trim();
    if (!text) return {};
    if (/^\d+$/.test(text)) return { retryAfter: Number(text) };
    const waitMs = Date.parse(text) - this.#now();
    return Number.isNaN(waitMs) ? {} : { retryAfter: Math.max(0, Math.ceil(waitMs / 1_000)) };
  }

  #stated(failure: unknown): McpError {
    if (failure instanceof AttemptError) {
      const { message, reason } = failure;
      if (reason === 'defect') {
        return internalError('DOAJ refused a query this server built.', undefined, {
          cause: failure,
        });
      }
      if (reason === 'record_too_large') {
        return serviceUnavailable(
          message,
          { reason: 'record_too_large', retryable: false } satisfies FailureData,
          { cause: failure },
        );
      }
      return serviceUnavailable(message, { reason } satisfies FailureData, { cause: failure });
    }
    if (failure instanceof McpError && failure.code === JsonRpcErrorCode.RateLimited) {
      const stated = failure.data?.retryAfter;
      const seconds =
        typeof stated === 'number' ? stated : Math.ceil(this.#pacer.cooldown.remainingMs / 1_000);
      const retryAfter = Math.max(1, seconds);
      return rateLimited(
        `The request limit for DOAJ is reached. The next request can start in ${retryAfter} ${retryAfter === 1 ? 'second' : 'seconds'}.`,
        { reason: 'rate_limited', retryAfter } satisfies FailureData,
        { cause: failure },
      );
    }
    throw failure;
  }
}

interface Lookup<T extends SearchTarget> {
  always: readonly string[];
  clauses: readonly QueryClause[];
  field: string;
  /** Tool input to name when a key is too long to send. */
  keyInput: string;
  /** The keys a record answers to, in the form they are asked for. */
  keysOf: (record: RecordOf[T]) => string[];
  sideRead: boolean;
  target: T;
}

interface FailureData extends Record<string, unknown> {
  reason: IndexFailureReason;
}

/** Runs requests that are only useful together. The first failure cancels the others. */
async function together<T>(
  signal: AbortSignal,
  tasks: readonly ((signal: AbortSignal) => Promise<T>)[],
): Promise<T[]> {
  const group = new AbortController();
  const shared = AbortSignal.any([signal, group.signal]);
  try {
    return await Promise.all(tasks.map((task) => task(shared)));
  } catch (error) {
    group.abort(error);
    throw error;
  }
}

function sideReadPauseError(pauseMs: number): McpError {
  return rateLimited('Optional side reads are paused during a DOAJ rate-limit window.', {
    reason: 'pacer_shed',
    retryAfter: Math.max(1, Math.ceil(pauseMs / 1_000)),
  });
}

/** Reads the records of one answer. A record is never skipped, because a skipped one would read as not listed. */
function readRows<T extends SearchTarget>(
  target: T,
  { body, status }: { body: string; status: number },
): Rows<RecordOf[T]> {
  const json = parseJson(body);
  if (status === 200) {
    if (json === undefined) {
      throw new AttemptError('upstream_unavailable', 'DOAJ answered with a web page, not data.', {
        retry: true,
      });
    }
    const envelope = SearchEnvelopeSchema.safeParse(json);
    const records = z.array(RECORD_SCHEMAS[target]).safeParse(envelope.data?.results);
    if (envelope.success && records.success) {
      return { results: records.data, total: envelope.data.total };
    }
    throw new AttemptError(
      'upstream_unavailable',
      'DOAJ answered in a form this server does not know.',
      {
        cause: envelope.error ?? records.error,
        retry: false,
      },
    );
  }
  if (status === 400) {
    const { data } = ErrorBodySchema.safeParse(json);
    throw data && REFUSED_QUERY.test(data.error)
      ? new AttemptError('upstream_rejected', 'DOAJ could not run this query.', { retry: true })
      : new AttemptError('defect', `DOAJ answered 400: ${data?.error ?? 'no reason given'}`, {
          retry: false,
        });
  }
  throw new AttemptError('upstream_unavailable', `DOAJ answered with HTTP status ${status}.`, {
    retry: status >= 500 || status === 408,
  });
}

const ErrorBodySchema = z.object({ error: z.string() });

/** `undefined` for text that isn't JSON, which the upstream sends as an HTML page. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

/** A 429 is worth another attempt only when the upstream says how long to wait. */
function isTransient(error: unknown): boolean {
  if (error instanceof AttemptError) return error.retry;
  return !isShed(error) && dataOf(error)?.retryAfter !== undefined;
}

function isShed(error: unknown): boolean {
  return dataOf(error)?.reason === 'pacer_shed';
}

function dataOf(error: unknown): Record<string, unknown> | undefined {
  return error instanceof McpError ? error.data : undefined;
}

function isNamed(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name;
}

function unwrap<T>(answer: Answer<T>): T {
  if (answer.ok) return answer.value;
  throw answer.error;
}

function unavailable(message: string): McpError {
  return serviceUnavailable(message, { reason: 'upstream_unavailable' } satisfies FailureData);
}

function assertSendable(plan: SearchPlan): void {
  if (!isSendable(plan)) throw queryTooLong(longestInput(plan.query));
}

function queryTooLong(input: string | undefined): McpError {
  return validationError(
    `The query is longer than DOAJ accepts.${input ? ` Its longest part comes from ${input}.` : ''}`,
    { reason: 'query_too_long', ...(input && { input }) } satisfies FailureData,
  );
}
