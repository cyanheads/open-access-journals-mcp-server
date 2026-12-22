/**
 * @fileoverview What the three live searches promise alike: every shared failure
 * with its way out, the cursors they refuse, blank inputs, and a caller who
 * leaves. Codes and recovery texts are those of "Errors shared by the live
 * tools" in `docs/design.md`.
 * @module tests/fixtures/search/live-tool-suite
 */

import { Buffer } from 'node:buffer';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { fixtureJson } from '../../helpers/fixtures.js';
import { sparseRecord } from '../../helpers/simulated-index.js';
import { hang, htmlPage, refuseConnection } from '../../helpers/upstream.js';
import { htmlAnswer } from '../../services/files/support.js';
import { filedUnder } from './records.js';
import type { SearchTools, ToolFailure, ToolInput } from './tool-calls.js';

interface FailureTerms {
  code: number;
  recovery: string;
  retryable: boolean;
}

const SHARED_FAILURES = {
  files_unavailable: {
    code: JsonRpcErrorCode.ServiceUnavailable,
    recovery:
      "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.",
    retryable: true,
  },
  invalid_cursor: {
    code: JsonRpcErrorCode.ValidationError,
    recovery:
      'Repeat the call with exactly the inputs that returned the cursor, or drop cursor to start from the first page.',
    retryable: false,
  },
  invalid_query: {
    code: JsonRpcErrorCode.ValidationError,
    recovery:
      'Give at least one distinctive word that is not excluded with NOT, and put a short word such as "the" in quotes if you need it.',
    retryable: false,
  },
  query_too_long: {
    code: JsonRpcErrorCode.ValidationError,
    recovery:
      'Shorten the input this error names: use a few distinctive words, or split a long list of values over several calls. Non-Latin letters take several characters each once encoded.',
    retryable: false,
  },
  rate_limited: {
    code: JsonRpcErrorCode.RateLimited,
    recovery: 'Wait the number of seconds this error states, then repeat the same call.',
    retryable: true,
  },
  unknown_filter_value: {
    code: JsonRpcErrorCode.ValidationError,
    recovery:
      'Call oajournals_list_reference with topic subjects, countries, or languages and part of the name in contains, then pass a returned value.',
    retryable: false,
  },
  upstream_rejected: {
    code: JsonRpcErrorCode.ServiceUnavailable,
    recovery:
      'Repeat the call once. If it fails again, use fewer or simpler words in the text inputs.',
    retryable: true,
  },
  upstream_unavailable: {
    code: JsonRpcErrorCode.ServiceUnavailable,
    recovery:
      'DOAJ did not answer, or its answer could not be used. Repeat the same call in a minute.',
    retryable: true,
  },
} as const satisfies Record<string, FailureTerms>;

/** Checks a failure on both of its surfaces. */
export function expectFailure(
  { code, data, message, text }: ToolFailure,
  reason: string,
  expected: FailureTerms,
): void {
  expect({
    code,
    reason: data.reason,
    recovery: data.recovery?.hint,
    retryable: data.retryable,
  }).toEqual({ ...expected, reason });
  expect(text).toContain(message);
  expect(text).toContain(expected.recovery);
  expect(text).toContain(reason);
}

export function expectSharedFailure(
  failure: ToolFailure,
  reason: keyof typeof SHARED_FAILURES,
): void {
  expectFailure(failure, reason, SHARED_FAILURES[reason]);
}

/** Three journals and an article in each, all of which match "reef" and are filed under Science. */
const JOURNALS = ['0000-0019', '0000-0027', '0000-0035'].map((eissn) =>
  filedUnder(sparseRecord(eissn, { eissn, keywords: ['reef'] }), 'Q', 'QH1-278.5'),
);
const ARTICLES = JOURNALS.map(({ bibjson: { eissn } }) =>
  filedUnder(
    sparseRecord(`article ${eissn}`, {
      journal: { issns: [eissn] },
      title: `Reef in ${eissn}`,
      year: '2025',
    }),
    'Q',
    'QH1-278.5',
  ),
);
const RECORDS = { articles: ARTICLES, journals: JOURNALS };

export interface LiveToolCase {
  /** A list of phrases, which can grow past what a URL holds. */
  listInput: 'affiliation' | 'publisher';
  /** Every input that can be left out, except `cursor`. */
  optionalInputs: readonly string[];
  /** A call to a different tool that returns a cursor, over the same records. */
  other: { input: ToolInput; tool: AnyToolDefinition };
  /** The input that holds the caller's words. */
  textInput: 'query' | 'topic';
  tool: AnyToolDefinition;
}

/** Registers the tests. Call it once for a tool. */
export function describeLiveTool(
  { ask, askFailing, clock, serve, serveFiles, upstream }: SearchTools,
  { listInput, optionalInputs, other, textInput, tool }: LiveToolCase,
): void {
  const REEF = { [textInput]: 'reef' };
  const failing = (input: ToolInput = REEF, signal?: AbortSignal) =>
    askFailing(tool, input, signal);

  describe('when the index does not answer', () => {
    it('states the seconds of a rate limit, as the index gives them', async () => {
      serve(RECORDS, () => new Response('', { headers: { 'retry-after': '120' }, status: 429 }));
      const failure = await failing();
      expectSharedFailure(failure, 'rate_limited');
      expect(failure.data.retryAfter).toBe(120);
      expect(failure.text).toContain('120 seconds');
    });

    it('states the seconds of a rate limit that names none', async () => {
      serve(RECORDS, () => new Response('', { status: 429 }));
      const failure = await failing();
      expectSharedFailure(failure, 'rate_limited');
      expect(failure.data.retryAfter).toBeGreaterThan(0);
      expect(failure.text).toContain(`${failure.data.retryAfter} seconds`);
    });

    it.each([
      ['a refusal', () => new Response('', { status: 403 })],
      ['a server error', () => new Response('', { status: 502 })],
      ['a web page in place of data', () => htmlPage()],
      ['records of an unknown form', () => Response.json({ results: [{ id: 7 }], total: 1 })],
      ['no connection', refuseConnection],
      ['no answer in time', hang],
    ])('fails for %s, within the time one call has', async (_, answer) => {
      serve(RECORDS, answer);
      expectSharedFailure(await failing(), 'upstream_unavailable');
      expect(clock.elapsedMs()).toBeLessThanOrEqual(45_000);
    });

    it('tells a refused query from an index that is down', async () => {
      const { refused_query: refusal } =
        fixtureJson<Record<string, { body: unknown; status: number }>>('index-api/errors.json');
      serve(RECORDS, () => Response.json(refusal?.body, { status: 400 }));
      expectSharedFailure(await failing(), 'upstream_rejected');
    });

    it('ends as canceled when the caller leaves in the middle of a request', async () => {
      const caller = new AbortController();
      serve(RECORDS, (request) => {
        const answer = hang(request);
        caller.abort(new Error('The client went away.'));
        return answer;
      });
      const { code, message, text } = await failing(REEF, caller.signal);
      expect(code).toBe(JsonRpcErrorCode.RequestCancelled);
      expect(message).toBe('The client went away.');
      expect(text).toContain('The client went away.');
      expect(upstream.calls).toHaveLength(1);
    });
  });

  describe('when an input can not be used', () => {
    it.each(['the of and', '()', '-- !? …', 'NOT reef', '""', '<>', 'AND OR NOT'])(
      `finds no word to search for in ${textInput} %j`,
      async (words) => {
        expectSharedFailure(await failing({ [textInput]: words }), 'invalid_query');
        expect(upstream.calls).toHaveLength(0);
      },
    );

    it(`finds nothing to search for in ${listInput} "--"`, async () => {
      expectSharedFailure(
        await failing({ ...REEF, [listInput]: ['Example', '--'] }),
        'invalid_query',
      );
      expect(upstream.calls).toHaveLength(0);
    });

    it.each([
      [textInput, { country: 'BR', [textInput]: '珊'.repeat(500) }],
      [
        listInput,
        { ...REEF, [listInput]: Array.from({ length: 45 }, (_, i) => `${i} ${'x'.repeat(100)}`) },
      ],
    ])('names %s when it makes the query too long, and sends nothing', async (name, input) => {
      const failure = await failing(input);
      expectSharedFailure(failure, 'query_too_long');
      expect(failure.data.input).toBe(name);
      expect(failure.message).toContain(name);
      expect(upstream.calls).toHaveLength(0);
    });

    it('refuses more than 500 characters of text', async () => {
      const { code } = await failing({ [textInput]: 'x'.repeat(501) });
      expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    });

    it('names every value of a list it does not know, and sends nothing', async () => {
      const failure = await failing({ ...REEF, country: ['Brazil', 'Atlantis', 'Lilliput'] });
      expectSharedFailure(failure, 'unknown_filter_value');
      expect(failure.message).toContain('Atlantis');
      expect(failure.message).toContain('Lilliput');
      expect(failure.message).not.toContain('"Brazil"');
      expect(upstream.calls).toHaveLength(0);
    });

    it('reads blank inputs as unset', async () => {
      serve(RECORDS);
      const plain = await ask(tool, REEF);
      const blanks = Object.fromEntries(
        [...optionalInputs, 'cursor'].map((name, index) => [name, index % 2 ? '' : '  ']),
      );
      const blank = await ask(tool, { ...REEF, ...blanks });
      const { searched_at: _then, ...before } = plain.data as Record<string, unknown>;
      const { searched_at: _now, ...after } = blank.data as Record<string, unknown>;
      expect(after).toEqual(before);
      expect(after).toMatchObject({ filters_applied: {}, total: 3 });
    });
  });

  describe('given a cursor', () => {
    const firstCursor = async (from: AnyToolDefinition, input: ToolInput) => {
      const { data } = await ask(from, { ...input, limit: 1 });
      const { next_cursor: cursor } = data as { next_cursor?: string };
      if (cursor === undefined) throw new Error('There is no second page.');
      return cursor;
    };

    it.each(['7', 'not a cursor', 'e30', Buffer.from('{"v":1}').toString('base64url')])(
      'refuses the malformed %j',
      async (cursor) => {
        expectSharedFailure(await failing({ ...REEF, cursor }), 'invalid_cursor');
        expect(upstream.calls).toHaveLength(0);
      },
    );

    it('refuses its own cursor beside other inputs', async () => {
      serve(RECORDS);
      const cursor = await firstCursor(tool, REEF);
      const sent = upstream.calls.length;
      for (const changed of [{ [textInput]: 'coral' }, { ...REEF, country: 'BR' }]) {
        expectSharedFailure(await failing({ ...changed, cursor }), 'invalid_cursor');
      }
      expect(upstream.calls).toHaveLength(sent);
    });

    it('refuses a cursor of another tool', async () => {
      serve(RECORDS);
      const cursor = await firstCursor(other.tool, other.input);
      const sent = upstream.calls.length;
      expectSharedFailure(await failing({ ...REEF, cursor }), 'invalid_cursor');
      expect(upstream.calls).toHaveLength(sent);
    });

    it('goes on beside another limit', async () => {
      serve(RECORDS);
      const cursor = await firstCursor(tool, REEF);
      const { data, rows } = await ask(tool, { ...REEF, cursor, limit: 40 });
      expect(rows).toHaveLength(2);
      expect(data).not.toHaveProperty('next_cursor');
    });
  });

  describe('and the journal file', () => {
    it('is not asked for without a subject', async () => {
      serve(RECORDS);
      await ask(tool, { ...REEF, country: 'BR' });
      const paths = upstream.calls.map(({ request }) => new URL(request.url).pathname);
      expect(paths).not.toHaveLength(0);
      expect(paths.filter((path) => !path.startsWith('/api/v4/search/'))).toEqual([]);
    });

    it('is needed for a subject given by name', async () => {
      serveFiles(htmlAnswer);
      expectSharedFailure(await failing({ ...REEF, subject: 'Science' }), 'files_unavailable');
    });

    it('is not needed for a subject given by code, which goes out unchecked', async () => {
      serveFiles(htmlAnswer);
      const index = serve(RECORDS);
      const { data } = await ask(tool, { ...REEF, subject: 'QH1-278.5' });
      expect(data).toMatchObject({
        filters_applied: { subject: ['QH1-278.5'] },
        notice:
          'Subject QH1-278.5 was sent unchecked, because the subject list has not loaded. A mistyped code finds nothing.',
        total: 3,
      });
      expect(index.seen.map(({ query }) => query).join('\n')).toContain(
        'index.schema_codes_tree.exact:("LCC\\:QH1-278.5")',
      );
    });

    it('resolves a subject by name once it is there', async () => {
      serveFiles();
      serve(RECORDS);
      const { data } = await ask(tool, { ...REEF, subject: 'science' });
      expect(data).toMatchObject({ filters_applied: { subject: ['Science'] }, total: 3 });
      const none = await ask(tool, { ...REEF, subject: 'Medicine' });
      expect(none.data).toMatchObject({ filters_applied: { subject: ['Medicine'] }, total: 0 });
    });
  });
}
