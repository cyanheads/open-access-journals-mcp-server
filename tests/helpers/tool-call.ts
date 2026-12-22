/**
 * @fileoverview Reading what `runToolContract` gives back, and following and
 * altering the cursors a tool returns.
 * @module tests/helpers/tool-call
 */

import { Buffer } from 'node:buffer';
import type { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect } from 'vitest';

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

/** The text blocks of `content[]`, joined. */
export function textOf({ content }: ToolResult, separator = ''): string {
  return content.map((block) => (block.type === 'text' ? block.text : '')).join(separator);
}

/** All of `structuredContent`. Throws the text of a call that failed. */
export function answerOf<T>(result: ToolResult): T {
  if (result.isError) throw new Error(textOf(result));
  return result.structuredContent as unknown as T;
}

/** The error of a call that has to fail, with its text. */
export function failureOf(result: ToolResult) {
  expect(result.isError).toBe(true);
  const { error } = result.structuredContent as unknown as {
    error: { code: number; data: Record<string, unknown>; message: string };
  };
  return { ...error, text: textOf(result) };
}

/**
 * Reads page after page until one has no cursor. `read` is handed the inputs
 * that ask for the next page, with the next of `limits` when there are any.
 */
export async function walkPages<P>(
  read: (paging: { cursor?: string; limit?: number }) => Promise<P>,
  cursorOf: (page: P) => string | undefined,
  limits: readonly number[] = [],
): Promise<P[]> {
  const pages: P[] = [];
  let cursor: string | undefined;
  do {
    const limit = limits[pages.length % limits.length];
    const page = await read({
      ...(limit !== undefined && { limit }),
      ...(cursor && { cursor }),
    });
    pages.push(page);
    cursor = cursorOf(page);
    if (pages.length > 100) throw new Error('The pages do not end.');
  } while (cursor);
  return pages;
}

/** What a cursor holds: its position under `p`, among the rest. */
export function readCursor(cursor: string | undefined) {
  return JSON.parse(Buffer.from(cursor ?? '', 'base64url').toString()) as {
    p: Record<string, unknown>;
  };
}

/** A cursor for another place in the list of the one given. */
export function movedTo(cursor: string | undefined, position: object): string {
  const content = { ...readCursor(cursor), p: position };
  return Buffer.from(JSON.stringify(content)).toString('base64url');
}
