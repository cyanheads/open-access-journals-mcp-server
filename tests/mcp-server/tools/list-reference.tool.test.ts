/**
 * @fileoverview `oajournals_list_reference` through its contract: every topic
 * with and without its file, the word filter, paging, and both surfaces.
 * @module tests/mcp-server/tools/list-reference.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { disposeServices, initServices } from '@/services/init-services.js';
import { REFERENCE_TOPICS, type ReferenceTopic } from '@/services/reference/topics.js';
import { CURSOR_RECOVERY, FILES_RECOVERY, invalidCursor } from '../../fixtures/texts.js';
import { HOUR_MS, useFakeClock } from '../../helpers/fake-clock.js';
import { readBack } from '../../helpers/markdown.js';
import {
  answerOf,
  failureOf,
  movedTo,
  readCursor,
  textOf,
  walkPages,
} from '../../helpers/tool-call.js';
import {
  type Endpoint,
  fakeUpstream,
  heldAnswer,
  htmlAnswer,
  reasonsSheet,
  redirectAnswer,
  storageUrl,
  type Upstream,
} from '../../services/files/support.js';

const clock = useFakeClock();

const COUNTS_MISSING =
  'Journal counts are missing, because the journal file has not loaded. Call again in a minute.';

type Input = z.input<typeof listReferenceTool.input>;
type Page = z.infer<typeof listReferenceTool.output> & {
  counts_as_of: string;
  notice?: string;
  total: number;
};

let upstream: Upstream;

beforeEach(() => {
  upstream = fakeUpstream();
  initServices({ fetch: upstream.fetch, leastJournals: 1, now: clock.now });
});
afterEach(() => {
  disposeServices();
  // The live index is an address the file hosts don't have. No topic asks it.
  expect(upstream.requested()).not.toContain('unexpected');
});

const call = (input: Input, context: { signal?: AbortSignal } = {}) =>
  clock.settle(runToolContract(listReferenceTool, input, { context }));

/** A page, with its text as it was written and with the Markdown escapes undone. */
async function list(input: Input) {
  const result = await call(input);
  const page = answerOf<Page>(result);
  const markdown = textOf(result);
  return { markdown, page, text: readBack(markdown) };
}

const failure = async (input: Input) => failureOf(await call(input));

/** Holds back every file, and returns what lets them all through. */
function holdFiles(): () => void {
  const held = (Object.keys(upstream.answers) as Endpoint[]).map((endpoint) => {
    const answer = heldAnswer(upstream.answers[endpoint]);
    upstream.answers[endpoint] = answer.respond;
    return answer;
  });
  return () => {
    for (const { release } of held) release();
  };
}

/** The same cursor at another offset. */
const atOffset = (cursor: string | undefined, k: number) =>
  movedTo(cursor, { ...readCursor(cursor).p, k });

/** Follows the cursors to the end, with the next of `limits` on each page. */
const walk = (input: Input, limits: readonly number[]) =>
  walkPages(
    async (paging) => (await list({ ...input, ...paging })).page,
    ({ next_cursor }) => next_cursor,
    limits,
  );

describe('every topic', () => {
  it.each<[topic: ReferenceTopic, total: number, countsAsOf: string]>([
    ['subjects', 20, '2026-11-21'],
    ['countries', 142, '2026-11-21'],
    ['languages', 92, '2026-11-21'],
    ['licenses', 9, '2026-11-21'],
    ['review_types', 6, '2026-11-21'],
    ['statuses', 9, 'no counts'],
    ['withdrawal_reasons', 9, '2026-12-21'],
    ['coverage', 5, 'no counts'],
  ])('%s: says all %d entries on both surfaces', async (topic, total, countsAsOf) => {
    const { page, text } = await list({ limit: 1_000, topic });
    expect(page).toMatchObject({ counts_as_of: countsAsOf, total });
    expect(page).not.toHaveProperty('notice');
    expect(page).not.toHaveProperty('next_cursor');
    expect(page.entries).toHaveLength(total);
    expect(page.notes.length).toBeGreaterThan(0);

    const lines = text.split('\n');
    // One line for each entry, in the same order, with everything the entry holds.
    page.entries.forEach(({ code, description, journals, parent, value }, i) => {
      const line = lines[i] ?? '';
      expect(line.startsWith(`- **${value}**`)).toBe(true);
      if (code !== undefined) expect(line).toContain(`code ${code}`);
      if (parent !== undefined) expect(line).toContain(`under ${parent}`);
      if (journals !== undefined) expect(line).toContain(`journals ${journals}`);
      if (description !== undefined) expect(line).toContain(description);
    });
    for (const note of page.notes) expect(lines).toContain(`- ${note}`);
    expect(text).toContain(`**Total:** ${total}`);
    expect(text).toContain(countsAsOf);
    expect(text).not.toContain('Next page');
  });

  it('are the ones above', () => {
    expect(REFERENCE_TOPICS).toHaveLength(8);
  });

  it('write a subject with its code, path, and count, and say when it has no code', async () => {
    const { page, text } = await list({ contains: 'medicine', topic: 'subjects' });
    expect(page.entries).toEqual([
      { code: 'R', journals: 6, value: 'Medicine' },
      { journals: 2, parent: 'Medicine', value: 'Medicine (General)' },
      {
        code: 'R5-130.5',
        journals: 2,
        parent: 'Medicine: Medicine (General)',
        value: 'General works',
      },
      { code: 'RT1-120', journals: 1, parent: 'Medicine', value: 'Nursing' },
    ]);
    expect(text.split('\n').slice(0, 5)).toEqual([
      '- **Medicine** · code R · journals 6',
      '- **Medicine (General)** · code not recorded · under Medicine · journals 2',
      '- **General works** · code R5-130.5 · under Medicine: Medicine (General) · journals 2',
      '- **Nursing** · code RT1-120 · under Medicine · journals 1',
      '',
    ]);
  });

  it('keep Markdown in a reason as text', async () => {
    const reason = '**Closed** | [see](https://example.org) <b>now</b>';
    upstream.answers['withdrawn-current'] = reasonsSheet([reason]);
    const result = await call({ contains: 'closed', topic: 'withdrawal_reasons' });
    expect(result.structuredContent).toMatchObject({ entries: [{ journals: 1, value: reason }] });
    expect(textOf(result).split('\n')[0]).toBe(
      String.raw`- **\*\*Closed\*\* \| \[see\](https://example.org) \<b>now\</b>** · journals 1`,
    );
  });
});

describe('while no file has loaded', () => {
  it.each([
    ['countries', 142],
    ['languages', 92],
    ['licenses', 9],
    ['review_types', 6],
  ] as const)('%s are listed without counts, and the notice says so', async (topic, total) => {
    const release = holdFiles();
    const { page, text } = await list({ limit: 1_000, topic });
    expect(page).toMatchObject({ counts_as_of: 'not loaded', notice: COUNTS_MISSING, total });
    expect(page.entries).toHaveLength(total);
    expect(page.entries.some((entry) => 'journals' in entry)).toBe(false);
    expect(text).toContain(COUNTS_MISSING);
    expect(text).not.toMatch(/ · journals /);
    release();
    const { page: loaded } = await list({ limit: 1_000, topic });
    expect(loaded.counts_as_of).toBe('2026-11-21');
    expect(loaded).not.toHaveProperty('notice');
  });

  it('statuses are complete at once', async () => {
    holdFiles();
    const { page } = await list({ topic: 'statuses' });
    expect(page).toMatchObject({ counts_as_of: 'no counts', total: 9 });
    expect(page).not.toHaveProperty('notice');
    expect(clock.elapsedMs()).toBe(0);
    expect(upstream.requested()).toEqual([]);
  });

  it('coverage reports each file as loading, and later as loaded', async () => {
    const release = holdFiles();
    const { page } = await list({ topic: 'coverage' });
    const [live, ...sources] = page.entries;
    expect(live).toMatchObject({ value: 'live_index' });
    expect(sources).toHaveLength(4);
    for (const { description } of sources) expect(description).toMatch(/^Still loading\./);
    release();
    const { page: later } = await list({ topic: 'coverage' });
    for (const { description } of later.entries.slice(1)) expect(description).toMatch(/^Loaded: /);
  });

  it.each([
    ['subjects', 'journal file'],
    ['withdrawal_reasons', 'withdrawal log'],
  ] as const)('%s fail with what is missing', async (topic, file) => {
    holdFiles();
    const loading = await failure({ topic });
    expect(loading).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: {
        reason: 'files_unavailable',
        recovery: { hint: FILES_RECOVERY },
        retryable: true,
      },
      message: `The ${file} is still loading.`,
    });
    expect(loading.text).toContain(`The ${file} is still loading.`);
    expect(loading.text).toContain(FILES_RECOVERY);
  });

  it.each([
    [
      'subjects',
      'csv-file',
      'The journal file has not loaded. The answer is not the journal CSV: none of its columns are there.',
    ],
    [
      'withdrawal_reasons',
      'withdrawn-current',
      'The withdrawal log has not loaded. The sheet export answered with something other than CSV.',
    ],
  ] as const)('%s fail with why the last attempt failed', async (topic, endpoint, message) => {
    upstream.answers[endpoint] = htmlAnswer;
    expect(await failure({ topic })).toMatchObject({
      data: { reason: 'files_unavailable', retryable: true },
      message,
    });
  });
});

describe('coverage', () => {
  it('loads each file once and asks for nothing else', async () => {
    await list({ topic: 'coverage' });
    const once = upstream.requested().toSorted();
    expect(once).toEqual(Object.keys(upstream.answers).toSorted());
    await list({ topic: 'coverage' });
    expect(upstream.requested()).toHaveLength(once.length);
  });
});

describe('contains', () => {
  it.each<[topic: ReferenceTopic, contains: string, values: string[]]>([
    ['countries', "cote d'IVOIRE", ["Côte d'Ivoire"]],
    ['countries', 'türkiye', ['Türkiye']],
    ['countries', 'turkiye', ['Türkiye']],
    ['countries', 'islamic iran', ['Iran, Islamic Republic of']],
    ['countries', 'GBR', ['United Kingdom']],
    ['countries', 'UAE', ['United Arab Emirates']],
    ['languages', 'pt-BR', ['Portuguese']],
    ['languages', 'zh-Hans', ['Chinese']],
    ['languages', 'Castilian', ['Spanish']],
    ['languages', '1453', ['Modern Greek (1453-)']],
    // A code, and part of a word in the parent.
    ['subjects', 'rt1-120', ['Nursing']],
    ['subjects', '&', ['Instruments and machines', 'Electronic computers. Computer science']],
    ['subjects', 'commerc', ['Commerce']],
    ['subjects', 'societ benevol', ['secret, benevolent, etc.']],
    ['licenses', 'by nc sa', ['CC BY-NC-SA']],
    ['statuses', 'predecessor', ['continued']],
    ['withdrawal_reasons', 'URL works', ['Website URL no longer works']],
    ['coverage', 'false claims', ['false_claims_list']],
  ])('in %s, %j finds %j', async (topic, contains, values) => {
    const { page } = await list({ contains, topic });
    expect(page.entries.map(({ value }) => value)).toEqual(values);
    expect(page.total).toBe(values.length);
    expect(page).not.toHaveProperty('notice');
  });

  it.each(['zymurgy', 'medicine zymurgy'])('finds nothing for %j', async (contains) => {
    const { page, text } = await list({ contains, topic: 'subjects' });
    expect(page).toMatchObject({
      entries: [],
      notice:
        'Nothing in subjects contains those words. Call again with a shorter contains, or without it for the full list.',
      total: 0,
    });
    expect(page).not.toHaveProperty('next_cursor');
    expect(text).toContain('No entries.');
    expect(text).toContain('Nothing in subjects contains those words.');
  });

  it('left blank keeps every entry', async () => {
    expect((await list({ contains: '  ', topic: 'licenses' })).page.total).toBe(9);
    expect((await list({ contains: '', topic: 'licenses' })).page.total).toBe(9);
  });

  it('finds a dotted country initialism on both surfaces', async () => {
    const { page, text } = await list({ contains: 'U.S.A.', topic: 'countries' });
    expect(page.entries.map(({ value }) => value)).toContain('United States');
    expect(text).toContain('**United States** · code US');
  });

  it.each(['—', '...', '***', '+', '#', '\u200b', '\u00ad', '\u0301', '\u093f', 'ʻ', 'ʼ'])(
    'turns down punctuation-only %j before loading files',
    async (contains) => {
      holdFiles();
      const hint =
        'Give at least one letter or digit in contains, or leave it out for the full list.';
      const message = `contains "${contains}" holds no letter or digit to search for.`;
      const error = await failure({ contains, topic: 'subjects' });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_query', recovery: { hint }, retryable: false },
        message,
      });
      expect(readBack(error.text)).toContain(message);
      expect(readBack(error.text)).toContain(hint);
      expect(upstream.requested()).toEqual([]);
    },
  );

  it.each(REFERENCE_TOPICS)(
    'turns down punctuation-only contains for %s before loading files',
    async (topic) => {
      holdFiles();
      const error = await failure({ contains: '—', topic });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'invalid_query', retryable: false },
      });
      expect(upstream.requested()).toEqual([]);
    },
  );
});

describe('paging', () => {
  it('goes through the whole list once, whatever the limits', async () => {
    const { page: whole } = await list({ limit: 1_000, topic: 'subjects' });
    const pages = await walk({ topic: 'subjects' }, [7, 1, 6]);
    expect(pages.map(({ entries }) => entries.length)).toEqual([7, 1, 6, 6]);
    expect(pages.flatMap(({ entries }) => entries)).toEqual(whole.entries);
    expect(pages.every(({ total }) => total === 20)).toBe(true);
  });

  it('ends without a cursor when the last page is full', async () => {
    const pages = await walk({ topic: 'subjects' }, [10]);
    expect(pages.map(({ entries }) => entries.length)).toEqual([10, 10]);
  });

  it('counts within the entries that fit contains', async () => {
    const pages = await walk({ contains: 'science', topic: 'subjects' }, [4]);
    const values = pages.flatMap(({ entries }) => entries.map(({ value }) => value));
    expect(values).toEqual([
      'Bibliography. Library science. Information resources',
      'Bibliography',
      'Science',
      'Mathematics',
      'Instruments and machines',
      'Electronic computers. Computer science',
      'Science (General)',
      'Social Sciences',
      'Commerce',
      'Social sciences (General)',
      'Societies',
      'secret, benevolent, etc.',
    ]);
    expect(pages.map(({ total }) => total)).toEqual([12, 12, 12]);
  });

  it('gives 50 entries when no limit is set, and the cursor on both surfaces', async () => {
    const { markdown, page } = await list({ topic: 'languages' });
    expect(page.entries).toHaveLength(50);
    expect(markdown).toContain(`**Next page:** cursor \`${page.next_cursor}\``);
  });

  it('is empty past the end', async () => {
    const { page } = await list({ limit: 5, topic: 'subjects' });
    const { page: past } = await list({
      cursor: atOffset(page.next_cursor, 20),
      topic: 'subjects',
    });
    expect(past).toMatchObject({ entries: [], total: 20 });
    expect(past).not.toHaveProperty('next_cursor');
  });
});

describe('a cursor', () => {
  const CHANGED = 'The list has changed since this cursor was returned.';

  it('ends when another edition of the journal file is out', async () => {
    const { page } = await list({ limit: 5, topic: 'subjects' });
    const name = 'doaj_journalcsv_20261221_2320_utf8.csv';
    upstream.answers['csv-link'] = redirectAnswer(storageUrl(name));
    await clock.advance(24 * HOUR_MS);
    const cursor = page.next_cursor;
    const error = await failure({ cursor, topic: 'subjects' });
    expect(error).toMatchObject(invalidCursor(CHANGED));
    expect(error.text).toContain(CHANGED);
    expect(error.text).toContain(CURSOR_RECOVERY);
  });

  it('ends when the log gains an entry, even of the same day', async () => {
    const reasons = ['Ceased publishing', 'Website URL no longer works', 'Inactive'];
    upstream.answers['withdrawn-current'] = reasonsSheet(reasons);
    const { page } = await list({ limit: 1, topic: 'withdrawal_reasons' });
    upstream.answers['withdrawn-current'] = reasonsSheet(['Inactive', ...reasons]);
    await clock.advance(6 * HOUR_MS);
    const input = { cursor: page.next_cursor, topic: 'withdrawal_reasons' } as const;
    expect(await failure(input)).toMatchObject(invalidCursor(CHANGED));
  });

  it('ends when the counts of a fixed list arrive', async () => {
    const release = holdFiles();
    const { page } = await list({ limit: 1, topic: 'licenses' });
    release();
    const input = { cursor: page.next_cursor, topic: 'licenses' } as const;
    expect(await failure(input)).toMatchObject(invalidCursor(CHANGED));
  });

  it('lasts while the files stay as they are', async () => {
    const { page } = await list({ limit: 5, topic: 'subjects' });
    await clock.advance(48 * HOUR_MS);
    const { page: next } = await list({ cursor: page.next_cursor, topic: 'subjects' });
    expect(next.entries).toHaveLength(15);
  });

  it.each<[what: string, change: (cursor: string | undefined) => Input, message: string]>([
    [
      'with another topic',
      (cursor) => ({ cursor, topic: 'countries' }),
      'This cursor belongs to another tool or to different inputs.',
    ],
    [
      'with another contains',
      (cursor) => ({ contains: 'science', cursor, topic: 'subjects' }),
      'This cursor belongs to another tool or to different inputs.',
    ],
    [
      'with an offset below 1',
      (cursor) => ({ cursor: atOffset(cursor, 0), topic: 'subjects' }),
      'This is not a cursor this server returned.',
    ],
    [
      'that is no cursor',
      () => ({ cursor: 'page-2', topic: 'subjects' }),
      'This is not a cursor this server returned.',
    ],
  ])('%s is turned down', async (_, change, message) => {
    const { page } = await list({ limit: 5, topic: 'subjects' });
    expect(await failure(change(page.next_cursor))).toMatchObject(invalidCursor(message));
  });
});

describe('the limit', () => {
  it('stops at 1,000 entries, says so, and leaves the rest to the next page', async () => {
    const reasons = Array.from({ length: 1_001 }, (_, i) => `Reason ${10_000 + i}`);
    upstream.answers['withdrawn-current'] = reasonsSheet(reasons);
    // The two archived sheets add reasons of their own.
    const input = { contains: 'reason 1', topic: 'withdrawal_reasons' } as const;
    const { page, text } = await list({ ...input, limit: 1_200 });
    const notice = 'Requested limit 1200; applied 1000, the most one call takes.';
    expect(page).toMatchObject({ notice, total: 1_001 });
    expect(page.entries).toHaveLength(1_000);
    expect(text).toContain(notice);
    const { page: rest } = await list({ ...input, cursor: page.next_cursor, limit: 1_200 });
    expect(rest.entries).toEqual([{ journals: 1, value: 'Reason 11000' }]);
    expect(rest).not.toHaveProperty('next_cursor');
  });

  it('joins its notice with the others', async () => {
    holdFiles();
    const { page } = await list({ contains: 'zymurgy', limit: 1_001, topic: 'countries' });
    expect(page.notice).toBe(
      `Requested limit 1001; applied 1000, the most one call takes. ${COUNTS_MISSING} Nothing in countries contains those words. Call again with a shorter contains, or without it for the full list.`,
    );
  });
});

describe('the inputs', () => {
  it('take a number as text and blanks as unset', async () => {
    const input = { contains: '', cursor: ' ', limit: '2', topic: ' licenses ' };
    expect((await list(input as unknown as Input)).page.entries).toHaveLength(2);
  });

  it.each<[what: string, input: Record<string, unknown>]>([
    ['no topic', {}],
    ['a blank topic', { topic: ' ' }],
    ['a topic there is none of', { topic: 'publishers' }],
    ['a limit of 0', { limit: 0, topic: 'licenses' }],
    ['a fractional limit', { limit: 2.5, topic: 'licenses' }],
  ])('are turned down with %s, before any request', async (_, input) => {
    expect((await failure(input as Input)).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream.requested()).toEqual([]);
  });

  it('end with the call when the caller cancels', async () => {
    holdFiles();
    const caller = new AbortController();
    const running = call({ topic: 'coverage' }, { signal: caller.signal });
    caller.abort(new Error('stopped by the user'));
    const { isError, structuredContent } = await running;
    expect(isError).toBe(true);
    expect(structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});
