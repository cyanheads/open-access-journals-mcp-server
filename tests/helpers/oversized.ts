/**
 * @fileoverview Helpers for simulating upstream responses that exceed the 16 MB
 * response body limit without allocating large body strings.
 * @module tests/helpers/oversized
 */

import type { FetchMockHarness } from '@cyanheads/mcp-ts-core/testing';
import type { RawRecord, SearchAnswer } from './fixtures.js';
import { type SimulatedIndex, simulateIndex } from './simulated-index.js';
import { hostRoute } from './upstream.js';

const ONE_MB = new Uint8Array(1_000_000).fill(0x20);
const RESPONSE_LIMIT_BYTES = 16_000_000;

/** Streams > 16 MB in 1 MB chunks without allocating a large body string. */
export function oversizedResponse(): Response {
  let sent = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 20) controller.close();
        else controller.enqueue(ONE_MB);
        sent++;
      },
    }),
    { headers: { 'content-type': 'application/json' }, status: 200 },
  );
}

/**
 * Routes `doaj.org` to a simulated index that returns {@link oversizedResponse}
 * whenever the matched page's simulated byte weight exceeds 16 MB.
 */
export function serveWeighted(
  upstream: FetchMockHarness,
  records: readonly RawRecord[],
  weightOf: (record: RawRecord) => number,
): SimulatedIndex {
  const index = simulateIndex(records);
  upstream.route(
    hostRoute('doaj.org', async (request) => {
      const answer = index.respond(request);
      if (answer.status !== 200) return answer;
      const parsed = (await answer.clone().json()) as SearchAnswer;
      const bytes = parsed.results.reduce((sum, record) => sum + weightOf(record), 0);
      return bytes > RESPONSE_LIMIT_BYTES ? oversizedResponse() : answer;
    }),
  );
  return index;
}
