/**
 * @fileoverview Page cursors: base64url JSON holding a position, the total from
 * the first page, and a hash of the inputs the list was made from.
 * @module mcp-server/tools/definitions/_cursor
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';

/** Inputs that may differ from one page to the next: they decide how much is shown, not which rows match. */
const PAGE_INPUTS: ReadonlySet<string> = new Set(['cursor', 'detail', 'include', 'limit']);

export interface CursorContent<Position> {
  /** From {@link inputHash}. */
  hash: string;
  position: Position;
  /** Total reported on the first page. */
  total: number;
}

/** Identifies a tool and its parsed inputs, apart from {@link PAGE_INPUTS}. */
export function inputHash(tool: string, input: Readonly<Record<string, unknown>>): string {
  const listInputs = Object.entries(input)
    .filter(([name, value]) => value !== undefined && !PAGE_INPUTS.has(name))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify([tool, listInputs]))
    .digest('base64url')
    .slice(0, 16);
}

export function encodeCursor({ hash, position, total }: CursorContent<unknown>): string {
  return Buffer.from(JSON.stringify({ v: 1, q: hash, p: position, n: total })).toString(
    'base64url',
  );
}

/**
 * Reads a cursor back. Its fields are caller input like any other, so `position`
 * has to be a strict schema that admits only what this server issues.
 *
 * Throws `invalid_cursor` when the cursor is malformed or its hash isn't `hash`.
 */
export function decodeCursor<Schema extends z.ZodType>(
  cursor: string,
  { hash, position }: { hash: string; position: Schema },
): Omit<CursorContent<z.infer<Schema>>, 'hash'> {
  const envelope = z.strictObject({
    v: z.literal(1),
    q: z.string(),
    p: z.unknown(),
    n: z.int().min(0),
  });
  const read = envelope.safeParse(parseJson(Buffer.from(cursor, 'base64url').toString()));
  if (!read.success) throw invalidCursor('This is not a cursor this server returned.');
  // Checked before the position, whose shape depends on the tool and its sort.
  if (read.data.q !== hash) {
    throw invalidCursor('This cursor belongs to another tool or to different inputs.');
  }
  const at = position.safeParse(read.data.p);
  if (!at.success) throw invalidCursor('This is not a cursor this server returned.');
  return { position: at.data, total: read.data.n };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw invalidCursor('This is not a cursor this server returned.', { cause });
  }
}

function invalidCursor(message: string, options?: { cause: unknown }) {
  return validationError(message, { reason: 'invalid_cursor' }, options);
}
