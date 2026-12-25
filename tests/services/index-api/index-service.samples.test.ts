/**
 * @fileoverview Sampling the newest articles on a topic, whole or cut short.
 * @module tests/services/index-api/index-service.samples.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIndexService, type IndexService } from '@/services/index-api/index-service.js';
import type { SearchQuery } from '@/services/index-api/paging.js';
import { parseQueryText, textCondition } from '@/services/index-api/query-text.js';
import { startCall, type TestCallOptions } from '../../helpers/call-context.js';
import { useFakeClock } from '../../helpers/fake-clock.js';
import type { RawRecord, SearchAnswer } from '../../helpers/fixtures.js';
import { oversizedResponse, serveWeighted } from '../../helpers/oversized.js';
import { simulateIndex, sparseRecord } from '../../helpers/simulated-index.js';
import { hang, hostRoute, useUpstream } from '../../helpers/upstream.js';

const clock = useFakeClock();
const upstream = useUpstream();

let service: IndexService;
beforeEach(() => {
  service = createIndexService({ fetch: globalThis.fetch, now: clock.now });
});
afterEach(() => service.dispose());

const topic = parseQueryText('rice');
const QUERY: SearchQuery = {
  clauses: [],
  text: topic && textCondition(topic, 'articles', 'topic'),
};

/** Articles on rice, newest month first, twelve a year. */
const articles = (count: number): RawRecord[] =>
  Array.from({ length: count }, (_, index) =>
    sparseRecord(index, {
      month: String(12 - (index % 12)),
      title: 'Rice',
      year: String(2100 - Math.floor(index / 12)),
    }),
  );
const idsOf = (records: readonly { id: string }[]) => records.map(({ id }) => id);

const sample = (size: number, call?: TestCallOptions) =>
  clock.settle(service.sampleArticles(QUERY, size, startCall(call)));

/** The page a request asks for. */
const pageOf = (request: Request) => Number(new URL(request.url).searchParams.get('page'));

describe('a whole sample', () => {
  it.each([
    { pages: [1], size: 20 },
    { pages: [1], size: 50 },
    { pages: [1, 2, 3], size: 120 },
  ])('reads the newest $size articles in as few pages as it takes', async ({ pages, size }) => {
    const records = articles(300);
    const index = simulateIndex(records);
    upstream.route(hostRoute('doaj.org', index.respond));
    const result = await sample(size);
    expect(idsOf(result.records)).toEqual(idsOf(records.slice(0, size)));
    expect(result).toMatchObject({ cutShort: false, total: 300 });
    expect(index.seen.map(({ page }) => page)).toEqual(pages);
    expect(new Set(index.seen.map(({ sort }) => sort))).toEqual(new Set(['index.date:desc']));
  });

  it('reads every article when there are fewer than asked for', async () => {
    const records = articles(70);
    upstream.route(hostRoute('doaj.org', simulateIndex(records).respond));
    const result = await sample(200);
    expect(idsOf(result.records)).toEqual(idsOf(records));
    expect(result).toMatchObject({ cutShort: false, total: 70 });
  });

  it('is empty when nothing matches', async () => {
    upstream.route(hostRoute('doaj.org', simulateIndex([]).respond));
    expect(await sample(200)).toEqual({ cutShort: false, records: [], total: 0 });
  });

  it('never asks past the first 1,000 records', async () => {
    const records = articles(1_100);
    const asked: number[] = [];
    upstream.route(
      hostRoute('doaj.org', (request) => {
        const page = pageOf(request);
        asked.push(page);
        return Response.json({ results: records.slice((page - 1) * 50, page * 50), total: 1_100 });
      }),
    );
    const result = await sample(1_000);
    expect(idsOf(result.records)).toEqual(idsOf(records.slice(0, 1_000)));
    expect(result).toMatchObject({ cutShort: false, total: 1_100 });
    expect(asked).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  });

  it('counts an article once when it shows up on two pages', async () => {
    const records = articles(100);
    const shifted = [...records.slice(0, 50), ...records.slice(48, 98)];
    upstream.route(
      hostRoute('doaj.org', (request) => {
        const first = (pageOf(request) - 1) * 50;
        return Response.json({ results: shifted.slice(first, first + 50), total: 100 });
      }),
    );
    expect(idsOf((await sample(100)).records)).toEqual(idsOf(records.slice(0, 98)));
  });
});

describe('a sample cut short', () => {
  it('keeps the unbroken run of pages from the newest on when time runs out', async () => {
    const records = articles(300);
    const index = simulateIndex(records);
    upstream.route(
      hostRoute('doaj.org', (request) =>
        pageOf(request) === 3 ? hang(request) : index.respond(request),
      ),
    );
    const result = await sample(250, { budgetMs: 10_000 });
    // Pages 4 and 5 arrived, but between them and page 2 there is a gap.
    expect(idsOf(result.records)).toEqual(idsOf(records.slice(0, 100)));
    expect(result).toMatchObject({ cutShort: true, total: 300 });
    expect(clock.elapsedMs()).toBe(10_000);
  });

  it('keeps what it read when the queue can not start the other pages in time', async () => {
    const records = articles(1_000);
    upstream.route(hostRoute('doaj.org', simulateIndex(records).respond));
    // Pages start 500 ms apart, so 2.2 s has room for the ones at 0, 0.5, 1, 1.5, and 2 s.
    const result = await sample(1_000, { budgetMs: 2_200 });
    expect(idsOf(result.records)).toEqual(idsOf(records.slice(0, 250)));
    expect(result.cutShort).toBe(true);
  });

  it('fails when time ran out before the first page', async () => {
    upstream.route(hostRoute('doaj.org', hang));
    await expect(sample(100, { budgetMs: 5_000 })).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('fails when a page is refused, rather than passing off a part as the sample', async () => {
    const index = simulateIndex(articles(300));
    upstream.route(
      hostRoute('doaj.org', (request) =>
        pageOf(request) === 3 ? new Response('', { status: 403 }) : index.respond(request),
      ),
    );
    await expect(sample(250)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('rethrows an abort by the caller untouched', async () => {
    const index = simulateIndex(articles(300));
    upstream.route(
      hostRoute('doaj.org', (request) =>
        pageOf(request) === 1 ? index.respond(request) : hang(request),
      ),
    );
    const reason = new Error('The client went away.');
    const controller = new AbortController();
    const failure = service
      .sampleArticles(QUERY, 250, startCall({ signal: controller.signal }))
      .catch((error: unknown) => error);
    await clock.advance(3_000);
    controller.abort(reason);
    expect(await failure).toBe(reason);
  });
});

describe('a topic too long to send', () => {
  it('is refused before anything is sent, and named', async () => {
    const parsed = parseQueryText(`"${'稲'.repeat(200)}"`);
    const query: SearchQuery = {
      clauses: [{ clause: 'bibjson.year:[2020 TO 2026]', input: 'year_from' }],
      text: parsed && textCondition(parsed, 'articles', 'topic'),
    };
    await expect(
      clock.settle(service.sampleArticles(query, 200, startCall())),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { input: 'topic', reason: 'query_too_long' },
    });
    expect(upstream.calls).toEqual([]);
  });
});

describe('adaptive page halving in sampleArticles', () => {
  it('halves page 1 on overflow and reads remaining pages at the reduced cap', async () => {
    const records = articles(30);
    // Records 0..4 weigh 5 MB each (25 MB > 16 MB), so page 1 halves until <= 3 heavy records fit.
    const heavy = new Set(idsOf(records.slice(0, 5)));
    const index = serveWeighted(upstream, records, (record) =>
      heavy.has(record.id) ? 5_000_000 : 1_000,
    );
    const result = await sample(30);
    expect(idsOf(result.records)).toEqual(idsOf(records));
    expect(result).toMatchObject({ cutShort: false, total: 30 });
    expect(index.seen[0]?.pageSize).toBe(30);
    expect(index.seen.some(({ pageSize }) => pageSize < 30)).toBe(true);
  });

  it('splits a later overflowing page cleanly without losing articles', async () => {
    const records = articles(150);
    // Page 1 (0..49) and page 2 (50..99) are light; page 3 (100..149) has 4 records of 7 MB each.
    const heavy = new Set(idsOf(records.slice(100, 104)));
    const index = serveWeighted(upstream, records, (record) =>
      heavy.has(record.id) ? 7_000_000 : 1_000,
    );
    const result = await sample(150);
    expect(idsOf(result.records)).toEqual(idsOf(records));
    expect(result).toMatchObject({ cutShort: false, total: 150 });
    expect(index.seen.slice(0, 2).map(({ page, pageSize }) => [page, pageSize])).toEqual([
      [1, 50],
      [2, 50],
    ]);
  });

  it('fails with non-retryable record_too_large when a single article exceeds 16 MB', async () => {
    const records = articles(10);
    const index = serveWeighted(upstream, records, () => 17_000_000);
    await expect(sample(4)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'record_too_large', retryable: false },
    });
    expect(index.seen.map(({ pageSize }) => pageSize)).toEqual([4, 2, 1]);
  });

  it('keeps the unbroken prefix when a halved later page runs out of time', async () => {
    const records = articles(150);
    const heavy = new Set(idsOf(records.slice(100, 108)));
    const index = simulateIndex(records);
    let page3HalfCalls = 0;
    upstream.route(
      hostRoute('doaj.org', async (request) => {
        const answer = index.respond(request);
        if (answer.status !== 200) return answer;
        const parsed = (await answer.clone().json()) as SearchAnswer;
        const bytes = parsed.results.reduce(
          (sum, record) => sum + (heavy.has(record.id) ? 7_000_000 : 1_000),
          0,
        );
        if (bytes > 16_000_000) return oversizedResponse();
        const pageSize = Number(new URL(request.url).searchParams.get('pageSize'));
        if (pageSize < 50 && ++page3HalfCalls >= 2) return hang(request);
        return answer;
      }),
    );
    const result = await sample(150, { budgetMs: 8_000 });
    expect(result.cutShort).toBe(true);
    // Page 1 (50) + page 2 (50) + at least the first halved chunk of page 3.
    expect(result.records.length).toBeGreaterThan(100);
    expect(idsOf(result.records)).toEqual(idsOf(records.slice(0, result.records.length)));
  });
});
