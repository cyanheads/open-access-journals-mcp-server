/**
 * @fileoverview Calls a live-search tool as a client does, with the index and
 * the files faked at the network. Every answer is checked to say the same on
 * both of its surfaces before a test sees it.
 * @module tests/fixtures/search/tool-calls
 */

import { Buffer } from 'node:buffer';
import type { AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { type FetchMockHarness, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect } from 'vitest';
import { disposeServices, initServices } from '@/services/init-services.js';
import { type FakeClock, useFakeClock } from '../../helpers/fake-clock.js';
import type { RawRecord } from '../../helpers/fixtures.js';
import { type SimulatedDirectory, simulateDirectory } from '../../helpers/simulated-index.js';
import { useUpstream } from '../../helpers/upstream.js';
import {
  type Answer as FileAnswer,
  fakeUpstream,
  type Upstream,
} from '../../services/files/support.js';

type EnrichmentOf<D extends AnyToolDefinition> = D extends { enrichment?: infer E }
  ? NonNullable<E> extends z.ZodRawShape
    ? z.infer<z.ZodObject<NonNullable<E>>>
    : unknown
  : unknown;

/** All of a tool's `structuredContent`. */
export type DataOf<D extends AnyToolDefinition> = z.infer<D['output']> & EnrichmentOf<D>;

export interface ToolAnswer<D extends AnyToolDefinition> {
  data: DataOf<D>;
  /** Each row of the answer as text, its Markdown escapes undone. */
  rows: string[];
  /** All of `content[]`, its Markdown escapes undone. */
  text: string;
}

export interface ToolFailure {
  code: number;
  data: {
    input?: string;
    reason?: string;
    recovery?: { hint: string };
    retryable?: boolean;
    retryAfter?: number;
  };
  message: string;
  text: string;
}

/** Inputs as a client sends them, which the schema has yet to read. */
export type ToolInput = Readonly<Record<string, unknown>>;

export interface SearchTools {
  /** Calls a tool that is expected to answer. */
  ask<D extends AnyToolDefinition>(tool: D, input: ToolInput): Promise<ToolAnswer<D>>;
  /** Calls a tool that is expected to fail. */
  askFailing(tool: AnyToolDefinition, input: ToolInput, signal?: AbortSignal): Promise<ToolFailure>;
  clock: FakeClock;
  /** Follows `next_cursor` to the last page. */
  readAll<D extends AnyToolDefinition>(tool: D, input: ToolInput): Promise<ToolAnswer<D>[]>;
  /** Answers searches from these records, or as `answer` does. */
  serve(
    records: { articles?: readonly RawRecord[]; journals?: readonly RawRecord[] },
    answer?: (request: Request, index: SimulatedDirectory) => Promise<Response> | Response,
  ): SimulatedDirectory;
  /** Answers file requests with the samples. Until it is called, a file request fails the test. */
  serveFiles(journalFile?: FileAnswer): Upstream;
  upstream: FetchMockHarness;
}

/** Call at the top of a file. Each test gets new services, and a clock and a network of its own. */
export function useSearchTools(): SearchTools {
  const clock = useFakeClock();
  const upstream = useUpstream();
  beforeEach(() => initServices({ now: clock.now }));
  afterEach(() => disposeServices());

  const call = async (tool: AnyToolDefinition, input: ToolInput, signal?: AbortSignal) => {
    const result = await runToolContract(tool, input as z.input<AnyToolDefinition['input']>, {
      context: signal ? { signal } : {},
    });
    const blocks = result.content.map((block) => (block.type === 'text' ? block.text : ''));
    return { blocks, isError: result.isError === true, structured: result.structuredContent };
  };
  const answered = <D extends AnyToolDefinition>({
    blocks,
    isError,
    structured,
  }: Awaited<ReturnType<typeof call>>): ToolAnswer<D> => {
    if (isError) throw new Error(blocks.join('\n'));
    const data = structured as DataOf<D>;
    const rows = rowsIn(blocks[0] ?? '');
    const text = readBack(blocks.join('\n'));
    expect(missingFromText(data as Record<string, unknown>, rows, text)).toEqual([]);
    return { data, rows, text };
  };
  const tools: SearchTools = {
    async ask<D extends AnyToolDefinition>(tool: D, input: ToolInput) {
      return answered<D>(await clock.settle(call(tool, input)));
    },
    async askFailing(tool, input, signal) {
      const { blocks, isError, structured } = await clock.settle(call(tool, input, signal));
      if (!isError) throw new Error('The call succeeded.');
      const { error } = structured as unknown as { error: Omit<ToolFailure, 'text'> };
      return { ...error, data: error.data ?? {}, text: readBack(blocks.join('\n')) };
    },
    clock,
    async readAll<D extends AnyToolDefinition>(tool: D, input: ToolInput) {
      const pages: ToolAnswer<D>[] = [];
      let cursor: string | undefined;
      do {
        const page = await tools.ask(tool, { ...input, ...(cursor && { cursor }) });
        pages.push(page);
        cursor = (page.data as { next_cursor?: string }).next_cursor;
        if (pages.length > 60) throw new Error('The pages do not end.');
      } while (cursor);
      return pages;
    },
    serve(records, answer) {
      const index = simulateDirectory(records);
      upstream.route({
        match: ({ url }) => {
          const { origin, pathname } = new URL(url);
          return origin === 'https://doaj.org' && pathname.startsWith('/api/');
        },
        respond: (request) => (answer ? answer(request, index) : index.respond(request)),
      });
      return index;
    },
    serveFiles(journalFile) {
      const files = fakeUpstream();
      if (journalFile) files.answers['csv-link'] = journalFile;
      upstream.route({
        match: ({ url }) => {
          const { hostname, pathname } = new URL(url);
          return pathname === '/csv' || hostname === 'doaj-data.s3.amazonaws.com';
        },
        respond: (request) => files.fetch(request),
      });
      return files;
    },
    upstream,
  };
  return tools;
}

/** Whether a request is for articles. */
export function isArticleSearch({ url }: Request): boolean {
  return new URL(url).pathname.includes('/search/articles/');
}

/** A cursor for another place in the list of the one given. */
export function movedTo(cursor: string | undefined, position: Record<string, unknown>): string {
  const content = JSON.parse(Buffer.from(cursor ?? '', 'base64url').toString());
  return Buffer.from(JSON.stringify({ ...content, p: position })).toString('base64url');
}

/** `label: text` of a row's own fields. */
export function fieldsOf(row: string | undefined): Record<string, string> {
  return Object.fromEntries(
    [...(row ?? '').matchAll(/^ {2}- \*\*(.+?):\*\* ?(.*)$/gm)].map(([, label, text]) => [
      label,
      text,
    ]),
  );
}

/** Markdown without its escapes, which is what the values were before they were written. */
function readBack(markdown: string): string {
  const entities: Record<string, string> = { amp: '&', gt: '>', lt: '<' };
  // A code span comes first, because nothing in it is an escape.
  return markdown.replace(
    /`([^`\n]+)`|\\([!-/:-@[-`{-~\n])|&(?:#(\d+)|(amp|gt|lt));/g,
    (_match, span?: string, escaped?: string, code?: string, name = '') =>
      span ?? escaped ?? (code ? String.fromCodePoint(Number(code)) : (entities[name] ?? '')),
  );
}

function rowsIn(markdown: string): string[] {
  return markdown
    .split(/^(?=- \*\*)/m)
    .filter((part) => part.startsWith('- **'))
    .map(readBack);
}

const ROW_LISTS = ['articles', 'journals', 'venues'];

const yesOrNo = (label: string) => (value: boolean) => `${label} ${value ? 'yes' : 'no'}`;

/** How a yes or no reads, by the field it is in. A field not named here fails the comparison. */
const FLAGS: Readonly<Record<string, (value: boolean) => string>> = {
  author_keeps_copyright: yesOrNo('Authors keep copyright:**'),
  'fees.apc': yesOrNo('APC'),
  'fees.other_charges': yesOrNo('other charges'),
  'fees.waiver': yesOrNo('waiver policy'),
  'filters_applied.author_keeps_copyright': yesOrNo('author_keeps_copyright ='),
  'filters_applied.preserved': yesOrNo('preserved ='),
  'filters_applied.waiver': yesOrNo('waiver ='),
  preserved: yesOrNo('Preserved:**'),
  total_is_upper_bound: (value) => `Total is an upper bound:** ${value}`,
};

/** Every value under its path, places in a list left out. */
function leavesOf(value: unknown, path = ''): [path: string, value: unknown][] {
  if (Array.isArray(value)) return value.flatMap((item) => leavesOf(item, path));
  if (typeof value !== 'object' || value === null) return [[path, value]];
  return Object.entries(value).flatMap(([key, held]) =>
    leavesOf(held, path ? `${path}.${key}` : key),
  );
}

/** What `structuredContent` holds and the text doesn't, each value of a row looked for in that row. */
function missingFromText(
  data: Record<string, unknown>,
  rows: readonly string[],
  text: string,
): string[] {
  const missing: string[] = [];
  const look = (where: string, name: string, value: unknown) => {
    for (const [path, leaf] of leavesOf(value)) {
      if (!states(where, path, leaf)) missing.push(`${name}${path}: ${leaf}`);
    }
  };
  for (const [name, value] of Object.entries(data)) {
    if (!ROW_LISTS.includes(name)) {
      look(text, '', { [name]: value });
      continue;
    }
    const list = value as unknown[];
    if (list.length !== rows.length) missing.push(`${name}: ${rows.length} of ${list.length}`);
    for (const [index, row] of list.entries()) look(rows[index] ?? '', `${name} ${index} `, row);
  }
  return missing;
}

function states(text: string, path: string, value: unknown): boolean {
  switch (typeof value) {
    case 'boolean': {
      const flag = FLAGS[path];
      return flag !== undefined && text.includes(flag(value));
    }
    case 'number':
      return new RegExp(`(?<![\\d.-])${String(value).replace('.', '\\.')}(?![\\d-])`).test(text);
    default:
      // A text of several lines is quoted line by line.
      return String(value)
        .split('\n')
        .every((line) => text.includes(line));
  }
}
