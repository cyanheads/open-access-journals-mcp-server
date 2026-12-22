/**
 * @fileoverview Looking up journals and articles by identifier: a miss must be
 * a sure miss, and anything short of that is an unread key or a failed call.
 * @module tests/services/index-api/index-service.lookups.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createIndexService,
  type IndexService,
  type IssnLookupOptions,
} from '@/services/index-api/index-service.js';
import { planSearch } from '@/services/index-api/paging.js';
import { issnOf } from '../../fixtures/check/sources.js';
import { CONTROL_SUCCESSOR, PLOS_ONE } from '../../fixtures/index-controls.js';
import { startCall, type TestCallOptions } from '../../helpers/call-context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import {
  fixtureJson,
  fixtureRecord,
  type RawRecord,
  type SearchAnswer,
} from '../../helpers/fixtures.js';
import { type SimulatedIndex, simulateIndex, sparseRecord } from '../../helpers/simulated-index.js';
import { hang, hostRoute, useUpstream } from '../../helpers/upstream.js';

const clock = useFakeClock();
const upstream = useUpstream();

let service: IndexService;
beforeEach(() => {
  service = createIndexService({ fetch: globalThis.fetch, now: clock.now });
});
afterEach(() => service.dispose());

const DISCONTINUED = fixtureRecord('index-api/journal-search-discontinued.json');
const SUCCESSORS = fixtureJson<SearchAnswer>('index-api/journal-search-replaces.json').results;

const UNAVAILABLE = {
  code: JsonRpcErrorCode.ServiceUnavailable,
  data: { reason: 'upstream_unavailable' },
};

/** Serves the records, and answers `failing` requests, counted from 1, with a 403. */
function serve(records: readonly RawRecord[], ...failing: number[]): SimulatedIndex {
  const index = simulateIndex(records);
  let count = 0;
  upstream.route(
    hostRoute('doaj.org', (request) => {
      const answer = index.respond(request);
      return failing.includes(++count) ? new Response('', { status: 403 }) : answer;
    }),
  );
  return index;
}

const byIssn = (issns: readonly string[], options?: IssnLookupOptions, call?: TestCallOptions) =>
  clock.settle(service.findJournalsByIssn(issns, startCall(call), options));
const byPredecessor = (issns: readonly string[], call?: TestCallOptions) =>
  clock.settle(service.findSuccessors(issns, startCall(call)));
const byDoi = (dois: readonly string[]) =>
  clock.settle(service.findArticlesByDoi(dois, startCall()));

/** What was found, as the titles or IDs under each key. */
const titles = (
  found: ReadonlyMap<string, readonly { bibjson: { title?: string | undefined } }[]>,
) =>
  Object.fromEntries(
    [...found].map(([key, records]) => [key, records.map(({ bibjson }) => bibjson.title)]),
  );
const ids = (found: ReadonlyMap<string, readonly { id: string }[]>) =>
  Object.fromEntries([...found].map(([key, records]) => [key, records.map(({ id }) => id)]));

/** Distinct made-up ISSNs. The service takes them as they are. */
const madeUpIssns = (count: number) =>
  Array.from({ length: count }, (_, index) => `${1_000 + index}-0000`);

describe('looking up journals by ISSN', () => {
  it('finds listed journals and leaves a confirmed miss out of both lists', async () => {
    const index = serve([PLOS_ONE, DISCONTINUED]);
    const lookup = await byIssn(['2447-018X', '0000-0000']);
    expect(titles(lookup.found)).toEqual({ '2447-018X': ['Conexões Culturais'] });
    expect(lookup.unread).toEqual([]);
    expect(lookup).not.toHaveProperty('failure');
    expect(index.seen).toMatchObject([
      {
        page: 1,
        pageSize: 50,
        query: 'index.issn.exact:(1932-6203 OR 2045-2322 OR 2447-018X OR 0000-0000)',
        sort: 'id.exact:asc',
        target: 'journals',
      },
    ]);
  });

  it('lists one journal under both of its ISSNs', async () => {
    serve([PLOS_ONE, sparseRecord('both', { eissn: '2090-3758', pissn: '2090-3677' })]);
    const { found } = await byIssn(['2090-3677', '2090-3758']);
    expect(titles(found)).toEqual({ '2090-3677': ['Record both'], '2090-3758': ['Record both'] });
    expect(found.get('2090-3677')?.[0]?.id).toBe(found.get('2090-3758')?.[0]?.id);
  });

  it('lists two journals under one ISSN they share', async () => {
    serve([
      PLOS_ONE,
      sparseRecord('older', { pissn: '2090-3677' }),
      sparseRecord('newer', { eissn: '2090-3677' }),
    ]);
    const { found } = await byIssn(['2090-3677']);
    expect(titles(found)['2090-3677']?.toSorted()).toEqual(['Record newer', 'Record older']);
  });

  it('drops a control journal the caller did not ask for, and returns one they did', async () => {
    serve([PLOS_ONE]);
    expect((await byIssn(['0000-0000'])).found.size).toBe(0);
    expect(titles((await byIssn(['1932-6203'])).found)).toEqual({ '1932-6203': ['PLoS ONE'] });
  });

  it('matches an ISSN stored with a lowercase check digit', async () => {
    upstream.route(
      hostRoute('doaj.org', () =>
        Response.json({
          results: [PLOS_ONE, sparseRecord('lower', { eissn: '2447-018x' })],
          total: 2,
        }),
      ),
    );
    expect(titles((await byIssn(['2447-018X'])).found)).toEqual({ '2447-018X': ['Record lower'] });
  });

  it('asks nothing when there is nothing to look up', async () => {
    const lookup = await byIssn([]);
    expect(lookup).toEqual({ found: new Map(), unread: [] });
    expect(upstream.calls).toEqual([]);
  });

  it('asks once for a repeated ISSN', async () => {
    const index = serve([PLOS_ONE, DISCONTINUED]);
    const { found } = await byIssn(['2447-018X', '2447-018X']);
    expect(titles(found)).toEqual({ '2447-018X': ['Conexões Culturais'] });
    expect(index.seen[0]?.query).toBe('index.issn.exact:(1932-6203 OR 2045-2322 OR 2447-018X)');
  });

  it('reads every page of a long answer', async () => {
    const issns = madeUpIssns(120);
    const index = serve([PLOS_ONE, ...issns.map((pissn) => sparseRecord(pissn, { pissn }))]);
    const lookup = await byIssn(issns);
    expect([...lookup.found.keys()].toSorted()).toEqual(issns);
    expect(lookup.unread).toEqual([]);
    expect(index.seen.map(({ page }) => page)).toEqual([1, 2, 3]);
  });

  it('sends a long list as several URLs of at most 4,097 characters', async () => {
    const issns = madeUpIssns(500);
    const index = serve([PLOS_ONE, sparseRecord('last', { pissn: '1499-0000' })]);
    const lookup = await byIssn(issns);
    expect([...lookup.found.keys()]).toEqual(['1499-0000']);
    expect(index.seen).toHaveLength(3);
    for (const { query, url } of index.seen) {
      expect(url.length).toBeLessThanOrEqual(4_097);
      expect(query).toContain('(1932-6203 OR 2045-2322 OR ');
    }
  });
});

describe('an answer that can not be trusted', () => {
  it('fails a lookup answered with no record at all, not even the control journals', async () => {
    serve([]);
    await expect(byIssn(['2447-018X'])).rejects.toMatchObject(UNAVAILABLE);
  });

  it('fails a lookup answered with records but neither control journal', async () => {
    serve([DISCONTINUED]);
    await expect(byIssn(['2447-018X'])).rejects.toMatchObject(UNAVAILABLE);
  });

  it('trusts an answer that holds one of the two control journals', async () => {
    serve([sparseRecord('control', { eissn: '2045-2322' })]);
    expect(await byIssn(['2447-018X'])).toMatchObject({ found: new Map(), unread: [] });
  });

  it('leaves unread what it did not find beside a record nobody asked for', async () => {
    const stray = sparseRecord('stray', { eissn: '9999-9994' });
    upstream.route(
      hostRoute('doaj.org', () =>
        Response.json({ results: [PLOS_ONE, DISCONTINUED, stray], total: 3 }),
      ),
    );
    const lookup = await byIssn(['2447-018X', '0000-0000']);
    expect(titles(lookup.found)).toEqual({ '2447-018X': ['Conexões Culturais'] });
    expect(lookup.unread).toEqual(['0000-0000']);
    expect(lookup.failure).toMatchObject(UNAVAILABLE);
  });

  it('states no failure when a stray record left no key unread', async () => {
    const stray = sparseRecord('stray', { eissn: '9999-9994' });
    upstream.route(
      hostRoute('doaj.org', () =>
        Response.json({ results: [PLOS_ONE, DISCONTINUED, stray], total: 3 }),
      ),
    );
    const lookup = await byIssn(['2447-018X']);
    expect(lookup.unread).toEqual([]);
    expect(lookup).not.toHaveProperty('failure');
  });
});

describe('a lookup that is only partly read', () => {
  it('keeps the batches it read, and names every key of the one it did not', async () => {
    const issns = madeUpIssns(300);
    serve([PLOS_ONE, ...issns.map((pissn) => sparseRecord(pissn, { pissn })).slice(-20)], 1);
    const lookup = await byIssn(issns);
    // The first URL holds 233 keys beside the two control ISSNs.
    expect(lookup.unread).toEqual(issns.slice(0, 233));
    expect([...lookup.found.keys()].toSorted()).toEqual(issns.slice(-20));
    expect(lookup.failure).toMatchObject(UNAVAILABLE);
  });

  it('leaves a whole batch unread when a later page of it fails', async () => {
    const issns = madeUpIssns(80);
    serve([PLOS_ONE, ...issns.map((pissn) => sparseRecord(pissn, { pissn }))], 2);
    const lookup = await byIssn(issns, { sideRead: true });
    expect(lookup.found.size).toBe(0);
    expect(lookup.unread).toEqual(issns);
    expect(lookup.failure).toMatchObject(UNAVAILABLE);
  });

  it('throws when no batch could be read', async () => {
    serve([PLOS_ONE], 1, 2);
    await expect(byIssn(madeUpIssns(300))).rejects.toMatchObject(UNAVAILABLE);
  });
});

describe('a lookup with conditions', () => {
  const clauses = [{ clause: 'bibjson.apc.has_apc:false', input: 'fees' }];

  it('sends the conditions in place of the control ISSNs', async () => {
    const index = serve([PLOS_ONE, DISCONTINUED]);
    const lookup = await byIssn(['2447-018X', '1932-6203'], { clauses });
    expect(titles(lookup.found)).toEqual({ '2447-018X': ['Conexões Culturais'] });
    expect(index.seen[0]?.query).toBe(
      'index.issn.exact:(2447-018X OR 1932-6203) AND bibjson.apc.has_apc:false',
    );
  });

  it('accepts an empty answer, since no journal has to meet them', async () => {
    serve([PLOS_ONE]);
    expect(await byIssn(['1932-6203'], { clauses })).toEqual({ found: new Map(), unread: [] });
  });

  it('names the longest condition when they leave no room for an ISSN', async () => {
    const long = { clause: `x:"${'y'.repeat(4_050)}"`, input: 'publisher' };
    await expect(byIssn(['1932-6203'], { clauses: [...clauses, long] })).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { input: 'publisher', reason: 'query_too_long' },
    });
    expect(upstream.calls).toEqual([]);
  });
});

describe('a side read', () => {
  it('makes one attempt and reports a failure as unread keys', async () => {
    upstream.route(hostRoute('doaj.org', () => new Response('', { status: 503 })));
    const lookup = await byIssn(['2447-018X'], { sideRead: true });
    expect(lookup.unread).toEqual(['2447-018X']);
    expect(lookup.failure).toMatchObject(UNAVAILABLE);
    expect(upstream.calls).toHaveLength(1);
  });

  it('reports a rate limit as unread keys, with the reason', async () => {
    upstream.route(
      hostRoute(
        'doaj.org',
        () => new Response('', { headers: { 'retry-after': '9' }, status: 429 }),
      ),
    );
    const lookup = await byIssn(['2447-018X'], { sideRead: true });
    expect(lookup.unread).toEqual(['2447-018X']);
    expect(lookup.failure).toMatchObject({ data: { reason: 'rate_limited', retryAfter: 9 } });
    expect(upstream.calls).toHaveLength(1);
  });

  it('reports a missing control journal as unread keys', async () => {
    serve([DISCONTINUED]);
    expect((await byIssn(['2447-018X'], { sideRead: true })).unread).toEqual(['2447-018X']);
  });

  it('is not started with less than 3 s left', async () => {
    const lookup = await byIssn(['2447-018X'], { sideRead: true }, { budgetMs: 2_999 });
    expect(lookup.unread).toEqual(['2447-018X']);
    expect(lookup.failure).toMatchObject(UNAVAILABLE);
    expect(upstream.calls).toEqual([]);
  });

  it('is started with more than 3 s left', async () => {
    serve([PLOS_ONE, DISCONTINUED]);
    const lookup = await byIssn(['2447-018X'], { sideRead: true }, { budgetMs: 3_001 });
    expect(titles(lookup.found)).toEqual({ '2447-018X': ['Conexões Culturais'] });
  });

  it('still rethrows an abort by the caller', async () => {
    upstream.route(hostRoute('doaj.org', hang));
    const reason = new Error('The client went away.');
    const controller = new AbortController();
    const lookup = service.findJournalsByIssn(
      ['2447-018X'],
      startCall({ signal: controller.signal }),
      { sideRead: true },
    );
    const failure = lookup.catch((error: unknown) => error);
    await clock.advance(100);
    controller.abort(reason);
    expect(await failure).toBe(reason);
  });
});

describe('looking up successors by a predecessor’s ISSN', () => {
  it('finds the journals that replaced one, and confirms a miss', async () => {
    const index = serve([CONTROL_SUCCESSOR, ...SUCCESSORS]);
    const lookup = await byPredecessor(['2039-926X', '2300-3235', '0000-0000']);
    expect(titles(lookup.found)).toEqual({
      '2039-926X': ['Itinera'],
      '2300-3235': ['Journal of Veterinary Research'],
    });
    expect(lookup.unread).toEqual([]);
    expect(index.seen[0]?.query).toBe(
      'bibjson.replaces.exact:(1304-9399 OR 2333-7931 OR 2039-926X OR 2300-3235 OR 0000-0000)',
    );
  });

  it('leaves the ISSNs unread when neither control journal is in the answer', async () => {
    serve([]);
    const lookup = await byPredecessor(['2039-926X']);
    expect(lookup.unread).toEqual(['2039-926X']);
    expect(lookup.failure).toMatchObject(UNAVAILABLE);
  });

  it('never fails the call, and makes one attempt', async () => {
    upstream.route(hostRoute('doaj.org', () => new Response('', { status: 500 })));
    expect((await byPredecessor(['2039-926X'])).unread).toEqual(['2039-926X']);
    expect(upstream.calls).toHaveLength(1);
  });

  it('is not started with less than 3 s left', async () => {
    expect((await byPredecessor(['2039-926X'], { budgetMs: 2_999 })).unread).toEqual(['2039-926X']);
    expect(upstream.calls).toEqual([]);
  });
});

describe('looking up articles by DOI', () => {
  const withDoi = (seed: string, ...dois: string[]) =>
    sparseRecord(seed, { identifier: dois.map((id) => ({ id, type: 'doi' })) });

  it('finds an article by the lowercase form of its DOI, and confirms a miss', async () => {
    const index = serve([withDoi('one', '10.5555/Example.94491')]);
    const lookup = await byDoi(['10.5555/example.94491', '10.5555/nothing']);
    expect(titles(lookup.found)).toEqual({ '10.5555/example.94491': ['Record one'] });
    expect(lookup.unread).toEqual([]);
    expect(index.seen[0]).toMatchObject({
      query: 'index.doi.exact:("10.5555/example.94491" OR "10.5555/nothing")',
      target: 'articles',
    });
  });

  it('lists both records of one DOI', async () => {
    const records = [withDoi('first', '10.5555/twice'), withDoi('again', '10.5555/TWICE')];
    serve(records);
    const { found } = await byDoi(['10.5555/twice']);
    expect(ids(found)['10.5555/twice']?.toSorted()).toEqual(records.map(({ id }) => id).toSorted());
  });

  it('accepts an answer with no record, since DOIs carry no control', async () => {
    serve([]);
    expect(await byDoi(['10.5555/nothing'])).toEqual({ found: new Map(), unread: [] });
  });

  it('finds a DOI that holds reserved characters', async () => {
    const dois = [
      '10.1002/(sici)1099-1409<3::aid-jpp>3.0.co;2-#',
      '10.5555/a?b&c%d+e',
      '10.5555/quote"back\\slash',
      '10.5555/star*tilde~',
    ];
    serve(dois.map((doi) => withDoi(doi, doi)));
    const lookup = await byDoi(dois);
    expect([...lookup.found.keys()].toSorted()).toEqual(dois.toSorted());
  });

  it('refuses a DOI too long for a URL of its own, and names the input', async () => {
    await expect(byDoi(['10.5555/short', `10.5555/${'x'.repeat(4_100)}`])).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { input: 'dois', reason: 'query_too_long' },
      message: expect.stringContaining('dois'),
    });
    expect(upstream.calls).toEqual([]);
  });

  it('names the DOIs of a batch it could not read, and keeps the rest', async () => {
    const dois = Array.from({ length: 80 }, (_, index) => `10.5555/${'x'.repeat(60)}${index}`);
    const index = serve(
      dois.map((doi) => withDoi(doi, doi)),
      1,
    );
    const lookup = await byDoi(dois);
    const read = [...lookup.found.keys()];
    expect(read.length).toBeGreaterThan(0);
    expect(lookup.unread.length).toBeGreaterThan(0);
    // The first batch failed, so what is unread comes first and nothing is in both or neither.
    expect([...lookup.unread, ...dois.filter((doi) => lookup.found.has(doi))]).toEqual(dois);
    expect(index.seen[0]?.query).toContain(`"${lookup.unread.at(-1)}"`);
  });
});

describe('a lookup among others', () => {
  const MANY = Array.from({ length: 1_000 }, (_, i) => issnOf(i + 1));

  it('has two requests in line at most, so another call gets its turn', async () => {
    serve([PLOS_ONE]);
    const lookup = service.findJournalsByIssn(MANY, startCall());
    const plan = planSearch(
      'journals',
      { clauses: [{ clause: 'bibjson.title:"plos"', input: 'query' }] },
      'id',
    );
    await clock.settle(service.search(plan, { limit: 1 }, startCall()));
    const asked = upstream.calls.map(({ request }) => decodeURIComponent(request.url));
    expect(asked.findIndex((url) => url.includes('bibjson.title:"plos"'))).toBeLessThanOrEqual(2);
    expect((await clock.settle(lookup)).unread).toEqual([]);
  });

  it('takes no longer alone than the pace of its requests', async () => {
    serve([PLOS_ONE]);
    await clock.settle(service.findJournalsByIssn(MANY, startCall()));
    expect(upstream.calls.length).toBeGreaterThan(3);
    expect(clock.elapsedMs()).toBe((upstream.calls.length - 1) * 500);
  });
});

describe('a total no lookup can have', () => {
  it('fails after one request, and is never turned into pages', async () => {
    const records = [PLOS_ONE];
    upstream.route(
      hostRoute('doaj.org', () => Response.json({ results: records, total: 11_000_000 })),
    );
    const failure = clock.settle(service.findArticlesByDoi(['10.5555/a'], startCall()));
    await expect(failure).rejects.toMatchObject(UNAVAILABLE);
    expect(upstream.calls).toHaveLength(1);
  });
});
