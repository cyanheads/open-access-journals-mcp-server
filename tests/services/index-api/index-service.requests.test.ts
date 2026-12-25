/**
 * @fileoverview One request to the live index: what is sent, how requests are
 * spaced and retried, what each upstream failure becomes, and what an abort
 * stops. The pacer and the retry loop are the real ones, on a fake clock.
 * @module tests/services/index-api/index-service.requests.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { FetchMockResponder } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIndexService,
  type IndexCall,
  type IndexService,
} from '@/services/index-api/index-service.js';
import { planSearch } from '@/services/index-api/paging.js';
import packageJson from '../../../package.json' with { type: 'json' };
import { startCall } from '../../helpers/call-context.js';
import { START_TIME, useFakeClock } from '../../helpers/fake-clock.js';
import { capturedError, fixtureJson, type SearchAnswer } from '../../helpers/fixtures.js';
import {
  hang,
  hangInBody,
  hostRoute,
  htmlPage,
  inTurn,
  refuseConnection,
  useUpstream,
} from '../../helpers/upstream.js';

const clock = useFakeClock();
const upstream = useUpstream();

const ANSWER = fixtureJson<SearchAnswer>('index-api/journal-search-one-issn.json');
const PLAN = planSearch(
  'journals',
  { clauses: [{ clause: 'index.issn.exact:(1932-6203)', input: 'issns' }] },
  'added_newest',
);

let service: IndexService;
let startedAt: number[];

beforeEach(() => {
  service = createIndexService({ fetch: globalThis.fetch, now: clock.now });
  startedAt = [];
});
afterEach(() => service.dispose());

/** Answers every request to the index and notes when each one started. */
function answerWith(respond: FetchMockResponder): void {
  upstream.route(
    hostRoute('doaj.org', (request) => {
      startedAt.push(clock.elapsedMs());
      return respond instanceof Response ? respond.clone() : respond(request);
    }),
  );
}

const good = () => Response.json(ANSWER);
const status = (code: number) => () => new Response('', { status: code });
const tooMany = (retryAfter?: string) => () =>
  new Response('', {
    headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter },
    status: 429,
  });
const captured = (name: Parameters<typeof capturedError>[0]) => () => capturedError(name);

const search = (call: IndexCall = startCall()) => service.search(PLAN, { limit: 1 }, call);
const titleOf = async (page: ReturnType<typeof search>) =>
  (await clock.settle(page)).records[0]?.bibjson.title;
/** What the work fails with. The test moves the clock. */
const caught = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    (value) => ({ succeededWith: value }),
    (error: unknown) => error,
  );
/** What the work fails with, moving the clock until it does. */
const failureOf = (work: Promise<unknown>) => clock.settle(caught(work));

const UNAVAILABLE = {
  code: JsonRpcErrorCode.ServiceUnavailable,
  data: { reason: 'upstream_unavailable' },
};

describe('what is sent', () => {
  it('asks with GET for the encoded query, one page, and the sort', async () => {
    answerWith(good);
    await clock.settle(search());
    expect(upstream.calls.map(({ request }) => [request.method, request.url])).toEqual([
      [
        'GET',
        'https://doaj.org/api/v4/search/journals/index.issn.exact%3A(1932-6203)?page=1&pageSize=1&sort=created_date:desc',
      ],
    ]);
  });

  it('names the server and its version, and sends no other header but accept', async () => {
    answerWith(good);
    await clock.settle(search());
    const [call] = upstream.calls;
    expect(Object.fromEntries(call?.request.headers ?? [])).toEqual({
      accept: 'application/json',
      'user-agent': `open-access-journals-mcp-server/${packageJson.version}`,
    });
  });
});

describe('spacing requests', () => {
  it('starts requests of concurrent callers 500 ms apart, in the order they came', async () => {
    const seen: string[] = [];
    answerWith((request) => {
      seen.push(new URL(request.url).pathname.at(-2) ?? '');
      return good();
    });
    const pages = ['1', '2', '3', '4', '5'].map((name) =>
      service.search(
        planSearch('journals', { clauses: [{ clause: `a:(${name})`, input: 'x' }] }, 'id'),
        { limit: 1 },
        startCall(),
      ),
    );
    await clock.settle(Promise.all(pages));
    expect(startedAt).toEqual([0, 500, 1_000, 1_500, 2_000]);
    expect(seen).toEqual(['1', '2', '3', '4', '5']);
  });

  it('starts at once when the last request is 500 ms old', async () => {
    answerWith(good);
    await clock.settle(search());
    await clock.advance(500);
    await clock.settle(search());
    expect(startedAt).toEqual([0, 500]);
  });

  it('keeps at most four requests open', async () => {
    const finish: (() => void)[] = [];
    answerWith(() => new Promise((resolve) => finish.push(() => resolve(good()))));
    const pages = Promise.all(Array.from({ length: 5 }, () => search()));
    await clock.advance(5_000);
    expect(startedAt).toEqual([0, 500, 1_000, 1_500]);
    finish[2]?.();
    await clock.advance(0);
    expect(startedAt).toEqual([0, 500, 1_000, 1_500, 5_000]);
    for (const end of finish) end();
    await clock.settle(pages);
  });
});

describe('a 429', () => {
  it.each([
    ['seconds', '20', 20_000],
    ['an HTTP date', new Date(Date.parse(START_TIME) + 25_000).toUTCString(), 25_000],
    ['less than the pacer cools down', '1', 5_000],
  ])('is retried when Retry-After gives %s', async (_, retryAfter, secondStart) => {
    answerWith(inTurn(tooMany(retryAfter), good));
    expect(await titleOf(search())).toBe('PLoS ONE');
    expect(startedAt).toEqual([0, secondStart]);
  });

  it('fails at once when Retry-After outlasts the call, and states the seconds', async () => {
    answerWith(tooMany('60'));
    const error = await failureOf(search());
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 60 },
      message: expect.stringContaining('60'),
    });
    expect(startedAt).toEqual([0]);
    expect(clock.elapsedMs()).toBe(0);
  });

  it('is not retried without Retry-After, and states the cooldown', async () => {
    answerWith(tooMany());
    expect(await failureOf(search())).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 5 },
      message: expect.stringContaining('5'),
    });
    expect(startedAt).toEqual([0]);
  });

  it('reads an unreadable Retry-After as none', async () => {
    answerWith(tooMany('soon'));
    expect(await failureOf(search())).toMatchObject({
      data: { reason: 'rate_limited', retryAfter: 5 },
    });
    expect(startedAt).toEqual([0]);
  });

  it('gives up after two retries', async () => {
    answerWith(tooMany('6'));
    expect(await failureOf(search())).toMatchObject({
      data: { reason: 'rate_limited', retryAfter: 6 },
    });
    expect(startedAt).toHaveLength(3);
  });

  it('holds back every other caller until it is over', async () => {
    answerWith(inTurn(tooMany('20'), good));
    const first = search();
    await clock.advance(100);
    const second = search();
    await clock.settle(Promise.all([first, second]));
    expect(startedAt).toEqual([0, 20_000, 20_500]);
  });

  it('fails a caller whose time ends before the queue opens, without a request', async () => {
    answerWith(tooMany('50'));
    await failureOf(search());
    await clock.advance(10_000);
    expect(await failureOf(search(startCall({ budgetMs: 5_000 })))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 40 },
    });
    expect(startedAt).toEqual([0]);
  });

  it('fails the callers already queued as soon as their time can not be met', async () => {
    answerWith(tooMany('50'));
    const failures = Promise.all([caught(search()), caught(search())]);
    const [, queued] = await clock.settle(failures);
    expect(queued).toMatchObject({ data: { reason: 'rate_limited', retryAfter: 50 } });
    expect(startedAt).toEqual([0]);
    expect(clock.elapsedMs()).toBe(0);
  });
});

describe('a queue that does not move', () => {
  it('fails a caller whose time ends behind four open requests, and says when to return', async () => {
    answerWith(hang);
    const open = Array.from({ length: 4 }, () => caught(search()));
    await clock.advance(1_500);
    const error = await failureOf(search(startCall({ budgetMs: 10_000 })));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: expect.any(Number) },
    });
    const { retryAfter } = (error as { data: { retryAfter: number } }).data;
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect((error as Error).message).toContain(String(retryAfter));
    expect(startedAt).toEqual([0, 500, 1_000, 1_500]);
    expect(clock.elapsedMs()).toBe(11_500);
    await clock.settle(Promise.all(open));
  });
});

describe('failures worth another attempt', () => {
  it.each<[string, FetchMockResponder]>([
    ['a 500', status(500)],
    ['a 503', status(503)],
    ['a 408', status(408)],
    ['a network failure', refuseConnection],
    ['an HTML page with status 200', () => htmlPage()],
  ])('retries %s and reads the answer', async (_, failure) => {
    answerWith(inTurn(failure, failure, good));
    expect(await titleOf(search())).toBe('PLoS ONE');
    expect(startedAt).toHaveLength(3);
  });

  it.each<[string, FetchMockResponder]>([
    ['a 503', status(503)],
    ['a network failure', refuseConnection],
    ['an HTML page with status 200', () => htmlPage()],
  ])('gives up on %s after two retries', async (_, failure) => {
    answerWith(failure);
    expect(await failureOf(search())).toMatchObject(UNAVAILABLE);
    expect(startedAt).toHaveLength(3);
  });

  it('waits longer before the second retry than before the first', async () => {
    answerWith(status(503));
    await failureOf(search());
    const [first = 0, second = 0, third = 0] = startedAt;
    // One second, then two, give or take the retry loop's quarter of jitter.
    expect(second - first).toBeGreaterThanOrEqual(750);
    expect(second - first).toBeLessThanOrEqual(1_250);
    expect(third - second).toBeGreaterThanOrEqual(1_500);
    expect(third - second).toBeLessThanOrEqual(2_500);
  });

  it('retries the 400 that also stands for a failed search, then calls the query refused', async () => {
    answerWith(captured('refused_query'));
    expect(await failureOf(search())).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_rejected' },
    });
    expect(startedAt).toHaveLength(3);
  });

  it('reads the answer when that 400 passes', async () => {
    answerWith(inTurn(captured('refused_query'), good));
    expect(await titleOf(search())).toBe('PLoS ONE');
  });

  it('calls a truncated JSON body unavailable, never an empty result', async () => {
    const body = JSON.stringify(ANSWER);
    answerWith(() => new Response(body.slice(0, body.length / 2)));
    expect(await failureOf(search())).toMatchObject(UNAVAILABLE);
  });
});

describe('failures no attempt would change', () => {
  it.each<[string, FetchMockResponder]>([
    ['a 403', () => htmlPage(403)],
    ['a 404', captured('not_found')],
    ['a redirect', () => new Response(null, { status: 302 })],
    ['an envelope without a total', () => Response.json({ page: 1, results: ANSWER.results })],
    ['an envelope without results', () => Response.json({ page: 1, total: 1 })],
    ['JSON of another kind', () => Response.json(['unexpected'])],
  ])('asks once for %s', async (_, failure) => {
    answerWith(failure);
    expect(await failureOf(search())).toMatchObject(UNAVAILABLE);
    expect(startedAt).toHaveLength(1);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no ID', { id: undefined }],
    ['no creation time', { created_date: undefined }],
    ['no title', { bibjson: {} }],
  ])('fails a good page that holds one record with %s, and never skips it', async (_, change) => {
    const [record] = ANSWER.results;
    answerWith(() =>
      Response.json({ results: [record, { ...record, ...change }, record], total: 3 }),
    );
    expect(await failureOf(service.search(PLAN, { limit: 3 }, startCall()))).toMatchObject(
      UNAVAILABLE,
    );
    expect(startedAt).toHaveLength(1);
  });

  it.each<[string, FetchMockResponder]>([
    ['another 400', captured('past_the_window')],
    ['a 400 with an HTML body', () => htmlPage(400)],
  ])(
    'reports %s as this server’s own defect, and logs the query where no caller reads it',
    async (_, failure) => {
      const logged = vi.spyOn(logger, 'error').mockImplementation(() => {});
      answerWith(failure);
      const call = startCall();
      const error = await failureOf(search(call));
      expect(error).toMatchObject({ code: JsonRpcErrorCode.InternalError });
      expect(error).not.toHaveProperty('data.reason');
      expect(startedAt).toHaveLength(1);
      expect(logged.mock.calls).toEqual([
        [
          expect.stringMatching(/^DOAJ answered 400: /),
          expect.any(Error),
          expect.objectContaining({
            extra: expect.objectContaining({ query: 'index.issn.exact:(1932-6203)' }),
            requestId: call.ctx.requestId,
          }),
        ],
      ]);
      // A call's own log goes to the client as well, and the answer can hold anything.
      expect(call.logged).toEqual([]);
      logged.mockRestore();
    },
  );

  it('stops reading an answer that is far longer than a page of records', async () => {
    const block = new Uint8Array(1_000_000).fill(0x20);
    let sent = 0;
    answerWith(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              if (sent === 100) controller.close();
              else controller.enqueue(block);
              sent++;
            },
          }),
        ),
    );
    expect(await failureOf(search())).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'record_too_large', retryable: false },
    });
    expect(startedAt).toHaveLength(1);
    expect(sent).toBeLessThan(25);
  });

  it('never sends an address longer than DOAJ takes, whatever a position holds', async () => {
    answerWith(good);
    const position = { b: `2026-01-01T00:00:00.${'0'.repeat(5_000)}Z`, k: 0, s: 0 };
    const page = service.search(PLAN, { from: { position, total: 9 }, limit: 1 }, startCall());
    expect(await failureOf(page)).toMatchObject({ data: { reason: 'query_too_long' } });
    expect(startedAt).toEqual([]);
  });

  it('refuses a query of 4,098 characters before sending it, and names the longest input', async () => {
    answerWith(good);
    const urlChars = (letters: number) =>
      `https://doaj.org/api/v4/search/journals/${encodeURIComponent(
        `a:"b" AND c:"${'x'.repeat(letters)}" AND created_date:[1990-01-01 TO "2100-01-01T00:00:00Z"]`,
      )}?page=1000&pageSize=1&sort=created_date:desc`.length;
    const letters = 4_097 - urlChars(0);
    const plan = (length: number) =>
      planSearch(
        'journals',
        {
          clauses: [
            { clause: 'a:"b"', input: 'country' },
            { clause: `c:"${'x'.repeat(length)}"`, input: 'publisher' },
          ],
        },
        'added_newest',
      );
    await clock.settle(service.search(plan(letters), { limit: 1 }, startCall()));
    expect(startedAt).toHaveLength(1);
    expect(
      await failureOf(service.search(plan(letters + 1), { limit: 1 }, startCall())),
    ).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { input: 'publisher', reason: 'query_too_long' },
      message: expect.stringContaining('publisher'),
    });
    expect(startedAt).toHaveLength(1);
  });
});

describe('the time a call has', () => {
  it.each<[string, FetchMockResponder]>([
    ['never answers', hang],
    ['stops in the middle of a body', hangInBody],
  ])('ends an attempt that %s after 15 s, and tries again', async (_, stall) => {
    answerWith(inTurn(stall, good));
    expect(await titleOf(search())).toBe('PLoS ONE');
    const [, second = 0] = startedAt;
    expect(second).toBeGreaterThanOrEqual(15_750);
    expect(second).toBeLessThanOrEqual(16_250);
  });

  it('spends no more than 45 s on an index that never answers', async () => {
    answerWith(hang);
    expect(await failureOf(search())).toMatchObject(UNAVAILABLE);
    expect(startedAt).toHaveLength(3);
    expect(clock.elapsedMs()).toBe(45_000);
  });

  it('ends an attempt when the call ends, if that is sooner than 15 s', async () => {
    answerWith(hang);
    expect(await failureOf(search(startCall({ budgetMs: 4_000 })))).toMatchObject(UNAVAILABLE);
    expect(startedAt).toHaveLength(1);
    expect(clock.elapsedMs()).toBe(4_000);
  });

  it('starts no retry that the call has no time for', async () => {
    answerWith(status(503));
    expect(await failureOf(search(startCall({ budgetMs: 2_000 })))).toMatchObject(UNAVAILABLE);
    expect(startedAt).toHaveLength(2);
    expect(clock.elapsedMs()).toBeLessThanOrEqual(2_000);
  });

  it('counts from the start of the call, whatever ran before the request', async () => {
    answerWith(hang);
    const call = startCall();
    await clock.advance(40_000);
    await failureOf(search(call));
    expect(clock.elapsedMs()).toBe(45_000);
  });

  it('sends nothing when no time is left', async () => {
    answerWith(good);
    const call = startCall({ budgetMs: 1_000 });
    await clock.advance(1_000);
    expect(await failureOf(search(call))).toMatchObject(UNAVAILABLE);
    expect(startedAt).toEqual([]);
  });
});

describe('an abort by the caller', () => {
  const reason = new Error('The client went away.');

  it('is rethrown untouched before anything is sent', async () => {
    answerWith(good);
    expect(await failureOf(search(startCall({ signal: AbortSignal.abort(reason) })))).toBe(reason);
    expect(startedAt).toEqual([]);
  });

  it('is rethrown untouched while the request is queued, and gives up its place', async () => {
    answerWith(good);
    const controller = new AbortController();
    const [first, queued, third] = [
      search(),
      search(startCall({ signal: controller.signal })),
      search(),
    ];
    const failure = caught(queued);
    await clock.advance(100);
    controller.abort(reason);
    expect(await failure).toBe(reason);
    await clock.settle(Promise.all([first, third]));
    expect(startedAt).toEqual([0, 500]);
  });

  it('is rethrown untouched while the request is open, and ends that request', async () => {
    answerWith(hang);
    const controller = new AbortController();
    const failure = caught(search(startCall({ signal: controller.signal })));
    await clock.advance(2_000);
    controller.abort(reason);
    expect(await failure).toBe(reason);
    expect(clock.elapsedMs()).toBe(2_000);
    expect(upstream.calls[0]?.request.signal.aborted).toBe(true);
    expect(startedAt).toEqual([0]);
  });

  it('is rethrown untouched during the wait before a retry, and nothing more is sent', async () => {
    answerWith(tooMany('20'));
    const controller = new AbortController();
    const failure = caught(search(startCall({ signal: controller.signal })));
    await clock.advance(3_000);
    controller.abort(reason);
    expect(await failure).toBe(reason);
    expect(clock.elapsedMs()).toBe(3_000);
    await clock.advance(60_000);
    expect(startedAt).toEqual([0]);
  });

  it('leaves the requests of other callers alone', async () => {
    answerWith(inTurn(hang, good));
    const controller = new AbortController();
    const failure = caught(search(startCall({ signal: controller.signal })));
    const other = search();
    await clock.advance(100);
    controller.abort(reason);
    expect(await failure).toBe(reason);
    expect(await titleOf(other)).toBe('PLoS ONE');
  });
});

describe('disposing the service', () => {
  it('rejects the queued requests and sends no more', async () => {
    answerWith(good);
    const [open, queued] = [search(), search()];
    const failure = caught(queued);
    await clock.advance(100);
    service.dispose();
    expect(await titleOf(open)).toBe('PLoS ONE');
    expect(await failure).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    await clock.advance(5_000);
    expect(startedAt).toEqual([0]);
  });
});
