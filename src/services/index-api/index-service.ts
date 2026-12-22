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
  type KeyQuery,
  LOOKUP_SORT,
  lookupQuery,
  packKeys,
} from './batches.js';
import { recordDois, recordIssns } from './mappers.js';
import {
  advance,
  continuedQuery,
  longestInput,
  longestUrlChars,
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
  'query_too_long' | 'rate_limited' | 'upstream_rejected' | 'upstream_unavailable';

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
   * the most pages one call reads. `window`: later rows can't be reached.
   */
  stopped: 'end' | 'full' | 'read_limit' | 'window';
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
  readonly reason: 'defect' | 'upstream_rejected' | 'upstream_unavailable';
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

/** A failure is a value here because some readers keep what they already have. */
type Answer<T> =
  | { ok: true; value: T }
  | {
      error: McpError;
      ok: false;
      /** The call ran out of time, whatever `error` says of the last attempt. */
      outOfTime: boolean;
    };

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
    minStartGapMs: 500,
    maxConcurrent: 4,
    cooldown: { baseMs: 5_000, maxMs: 60_000 },
  });

  constructor({ fetch, now }: IndexServiceOptions) {
    this.#fetch = fetch;
    this.#now = now;
  }

  dispose(): void {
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

    const request = async (
      segment: string,
      bound: string | undefined,
      page: PageRequest,
      signal = call.ctx.signal,
    ) => {
      pagesRead++;
      return unwrap(
        await this.#ask(
          {
            ...page,
            query: continuedQuery(plan, segment, bound),
            signal,
            sort: plan.upstreamSort,
            target: plan.target,
          },
          call,
        ),
      );
    };
    const pageFrom = (offset: number) =>
      pageAt(offset, check ? PAGE_SIZE : Math.max(1, limit - records.length));

    // The total is the sum over all segments, so a first page starts by reading each one.
    const firstPages = from
      ? []
      : await together(
          call.ctx.signal,
          plan.segments.map(
            (segment) => (signal) => request(segment, undefined, pageFrom(0), signal),
          ),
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
        if (!ready && pagesRead >= CHECKED_PAGES) {
          return finish(records.length === limit ? 'full' : 'read_limit');
        }
        const page = pageFrom(offset);
        const answer: Rows<RecordOf[T]> = ready ?? (await request(segment, bound, page));
        const rows = ready ? answer.results : answer.results.slice(page.drop);
        ready = undefined;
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
    const pageSize = Math.min(PAGE_SIZE, sample);
    const request = (page: number, signal: AbortSignal) =>
      this.#ask(
        {
          page,
          pageSize,
          query: plan.indexQuery,
          signal,
          sort: plan.upstreamSort,
          target: plan.target,
        },
        call,
      );

    const first = unwrap(await request(1, call.ctx.signal));
    const pageCount = Math.ceil(Math.min(sample, first.total, WINDOW_ROWS) / pageSize);
    const rest = await together(
      call.ctx.signal,
      pagesAfterFirst(pageCount).map((page) => async (signal) => {
        const answer = await request(page, signal);
        return !answer.ok && answer.outOfTime ? undefined : unwrap(answer).results;
      }),
    );
    const cutAt = rest.indexOf(undefined);
    const rows = [first.results, ...(cutAt < 0 ? rest : rest.slice(0, cutAt))]
      .flatMap((results) => results ?? [])
      .slice(0, sample);
    return {
      // Articles of one month have no fixed order, so one can show up on two pages.
      records: [...new Map(rows.map((record) => [record.id, record])).values()],
      cutShort: cutAt >= 0,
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
        field: 'index.issn.exact',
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
    const request = (page: number) =>
      this.#ask({ page, pageSize: PAGE_SIZE, query, sideRead, sort: LOOKUP_SORT, target }, call);
    const first = await request(1);
    if (!first.ok) return first;
    // A batch asks for some hundred keys at most, and rows past the window can't be read.
    if (first.value.total > WINDOW_ROWS) {
      return {
        error: unavailable('DOAJ answered a lookup with more records than it can have.'),
        ok: false,
        outOfTime: false,
      };
    }
    const records = [...first.value.results];
    const pageCount = Math.ceil(first.value.total / PAGE_SIZE);
    for (const answer of await Promise.all(pagesAfterFirst(pageCount).map(request))) {
      if (!answer.ok) return answer;
      records.push(...answer.value.results);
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
            return readRows(target, await this.#send(url, attempt.signal, signal, maxWaitMs));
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
      };
    }
  }

  /**
   * One paced attempt. The queue watches the caller's signal alone, so a wait
   * that outlasts the deadline ends as the pacer's own error, which knows when
   * the next request can start.
   */
  #send(
    url: string,
    attemptSignal: AbortSignal,
    callerSignal: AbortSignal,
    maxWaitMs: number,
  ): Promise<{ body: string; status: number }> {
    return this.#pacer.run(
      async () => {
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
            // The pacer reads this code and `retryAfter` to hold back every other request.
            throw rateLimited('DOAJ answered 429.', this.#retryAfter(response.headers));
          }
          const body = await readBody(response, MAX_ANSWER_BYTES);
          return { body: new TextDecoder().decode(body), status: response.status };
        } catch (error) {
          if (error instanceof McpError) throw error;
          if (error instanceof BodyTooLargeError) {
            throw new AttemptError(
              'upstream_unavailable',
              'DOAJ answered with more data than a page of records holds.',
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
      },
      { maxWaitMs, signal: callerSignal },
    );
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
      return reason === 'defect'
        ? internalError('DOAJ refused a query this server built.', undefined, { cause: failure })
        : serviceUnavailable(message, { reason } satisfies FailureData, { cause: failure });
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

function pagesAfterFirst(pageCount: number): number[] {
  return Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => index + 2);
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
  if (longestUrlChars(plan) > MAX_URL_CHARS) throw queryTooLong(longestInput(plan.query));
}

function queryTooLong(input: string | undefined): McpError {
  return validationError(
    `The query is longer than DOAJ accepts.${input ? ` Its longest part comes from ${input}.` : ''}`,
    { reason: 'query_too_long', ...(input && { input }) } satisfies FailureData,
  );
}
