/**
 * @fileoverview The faked network. A request no route answers fails the test,
 * even when the code under test turns the refusal into an ordinary error.
 * @module tests/helpers/upstream
 */

import {
  createFetchMock,
  type FetchMockHarness,
  type FetchMockResponder,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach } from 'vitest';

/**
 * Call at the top of a `describe` or a file, then add routes in each test. It
 * also stands in for the global `fetch`, so code that reaches past the injected
 * one is caught too.
 */
export function useUpstream(): FetchMockHarness {
  const upstream = createFetchMock();
  beforeEach(() => upstream.install());
  afterEach(() => {
    const unexpected = upstream.calls
      .filter(({ route }) => !route)
      .map(({ request }) => request.url);
    upstream.restore();
    upstream.reset();
    if (unexpected.length > 0) {
      throw new Error(`Requests no route answers:\n${unexpected.join('\n')}`);
    }
  });
  return upstream;
}

/** Whether a request is for the live index, not a file. */
export function isIndexRequest({ url }: Request): boolean {
  const { origin, pathname } = new URL(url);
  return origin === 'https://doaj.org' && pathname.startsWith('/api/');
}

/** A route for every request to one host. */
export function hostRoute(host: string, respond: FetchMockResponder) {
  return { match: (request: Request) => new URL(request.url).host === host, respond };
}

/** Gives the answers in turn, and the last one to every request after it. */
export function inTurn(...answers: readonly FetchMockResponder[]): FetchMockResponder {
  let index = 0;
  return (request) => {
    const answer = answers[Math.min(index++, answers.length - 1)];
    if (!answer) throw new Error('inTurn() needs an answer.');
    return answer instanceof Response ? answer.clone() : answer(request);
  };
}

/** Never answers. Rejects as `fetch` does when the request is aborted. */
export function hang(request: Request): Promise<Response> {
  return new Promise((_, reject) => {
    request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
  });
}

/** Answers with headers and the start of a body whose end never comes. */
export function hangInBody(request: Request): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"total": 1, '));
      request.signal.addEventListener('abort', () => controller.error(request.signal.reason), {
        once: true,
      });
    },
  });
  return new Response(body, { headers: { 'content-type': 'application/json' } });
}

/** Rejects as `fetch` does when the host can't be reached. */
export function refuseConnection(): never {
  throw new TypeError('fetch failed');
}

export function htmlPage(status = 200): Response {
  return new Response('<!DOCTYPE html><html><body>One moment</body></html>', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
    status,
  });
}
