/**
 * @fileoverview Page cursors: the round trip, the inputs a cursor is tied to,
 * and every way one is turned down.
 * @module tests/mcp-server/tools/helpers/cursor.test
 */

import { Buffer } from 'node:buffer';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, inputHash } from '@/mcp-server/tools/definitions/_cursor.js';
import { thrownBy } from '../../../services/files/support.js';

const TOOL = 'oajournals_search_journals';
const INPUT = { apc_currency: 'USD', country: ['BR', 'AR'], fees: 'none', limit: 25 };
const hash = inputHash(TOOL, INPUT);

const offset = z.strictObject({ k: z.int().min(0) });
const segment = z.strictObject({ b: z.string(), k: z.int().min(0), s: z.literal([0, 1]) });

const encoded = (value: unknown) =>
  Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

describe('a cursor', () => {
  it('is base64url JSON of a version, the hash, the position, and the total', () => {
    const cursor = encodeCursor({ hash, position: { k: 50 }, total: 123 });
    expect(cursor).toMatch(/^[\w-]+$/);
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString())).toEqual({
      n: 123,
      p: { k: 50 },
      q: hash,
      v: 1,
    });
  });

  it.each<[what: string, position: unknown, schema: z.ZodType]>([
    ['an offset', { k: 50 }, offset],
    ['a segment, an instant, and a count', { b: '2026-11-21T05:35:11Z', k: 3, s: 1 }, segment],
    ['text of another script', { b: 'Адам әлемі' }, z.strictObject({ b: z.string() })],
  ])('comes back with %s and the first page total', (_, position, schema) => {
    const cursor = encodeCursor({ hash, position, total: 23_981 });
    expect(decodeCursor(cursor, { hash, position: schema })).toEqual({ position, total: 23_981 });
  });

  it('carries on with another limit, cursor, include, or detail', () => {
    const cursor = encodeCursor({ hash, position: { k: 25 }, total: 60 });
    const next = { ...INPUT, cursor, detail: 'full', include: ['abstract'], limit: 50 };
    expect(decodeCursor(cursor, { hash: inputHash(TOOL, next), position: offset })).toEqual({
      position: { k: 25 },
      total: 60,
    });
  });
});

describe('the input hash', () => {
  it('does not depend on the order of the inputs, or on ones left undefined', () => {
    const { apc_currency, country, fees } = INPUT;
    expect(inputHash(TOOL, { country, fees, query: undefined, apc_currency })).toBe(hash);
  });

  it.each<[what: string, tool: string, input: Record<string, unknown>]>([
    ['another tool', 'oajournals_find_venues', INPUT],
    ['another value', TOOL, { ...INPUT, fees: 'apc' }],
    ['one value fewer', TOOL, { ...INPUT, country: ['BR'] }],
    ['one input more', TOOL, { ...INPUT, waiver: false }],
    ['a value under another input', TOOL, { ...INPUT, country: undefined, language: ['BR', 'AR'] }],
  ])('changes with %s, and the cursor is turned down', (_, tool, input) => {
    const cursor = encodeCursor({ hash, position: { k: 25 }, total: 60 });
    expect(
      thrownBy(() => decodeCursor(cursor, { hash: inputHash(tool, input), position: offset })),
    ).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_cursor' },
      message: 'This cursor belongs to another tool or to different inputs.',
    });
  });
});

describe('a cursor this server did not return', () => {
  const good = { n: 60, p: { k: 25 }, q: hash, v: 1 };

  it.each<[what: string, cursor: string]>([
    ['is blank', ''],
    ['holds characters base64url lacks', '%%% ###'],
    ['is a word', 'nextpage'],
    ['is cut short', encoded(good).slice(0, 20)],
    ['is JSON that was never encoded', JSON.stringify(good)],
    ['encodes null', encoded('null')],
    ['encodes a list', encoded([good])],
    ['encodes a string', encoded('"x"')],
    ['encodes an object without fields', encoded({})],
    ['has another version', encoded({ ...good, v: 2 })],
    ['has a hash that is no string', encoded({ ...good, q: 7 })],
    ['has a negative total', encoded({ ...good, n: -1 })],
    ['has a fractional total', encoded({ ...good, n: 1.5 })],
    ['has an endless total', encoded(JSON.stringify(good).replace('"n":60', '"n":1e999'))],
    ['has a field too many', encoded({ ...good, x: 1 })],
    ['has no position', encoded({ ...good, p: undefined })],
    ['has a negative offset', encoded({ ...good, p: { k: -1 } })],
    ['has a position of another tool', encoded({ ...good, p: { b: 'id', k: 1 } })],
    ['has a position that is no object', encoded({ ...good, p: 25 })],
  ])('%s', (_, cursor) => {
    expect(thrownBy(() => decodeCursor(cursor, { hash, position: offset }))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_cursor' },
      message: 'This is not a cursor this server returned.',
    });
  });
});
