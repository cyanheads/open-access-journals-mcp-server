/**
 * @fileoverview The count inputs: what they advertise, how a larger request is
 * lowered, and strict mode.
 * @module tests/mcp-server/tools/helpers/counts.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Loads what the module depends on before any test's clock starts.
import '@/mcp-server/tools/definitions/_counts.js';

const metrics = vi.hoisted(() => ({ added: [] as unknown[][] }));

// Metric export is a process boundary. The rest of the module stays real.
vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>()),
  createCounter: (name: string) => ({
    add: (...args: unknown[]) => {
      metrics.added.push([name, ...args]);
    },
  }),
}));

/** `limit` as `search_journals` declares it, under the given setting. */
async function limitWith(setting: string | undefined) {
  vi.stubEnv('OAJOURNALS_CLAMP_LIMITS', setting);
  const { countLimit } = await import('@/mcp-server/tools/definitions/_counts.js');
  return countLimit({ cap: 50, default: 25 });
}

const advertised = (schema: z.ZodType) =>
  z.toJSONSchema(z.object({ limit: schema }), { io: 'input' }).properties?.limit;

beforeEach(() => {
  vi.resetModules();
  metrics.added.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the schema', () => {
  it('advertises its minimum and default, and no maximum', async () => {
    const { schema } = await limitWith(undefined);
    expect(advertised(schema)).toMatchObject({ default: 25, minimum: 1 });
    expect(advertised(schema)).not.toHaveProperty('maximum');
    expect(advertised(schema)).not.toHaveProperty('exclusiveMaximum');
  });

  it.each([
    [undefined, 25],
    ['', 25],
    ['  ', 25],
    [1, 1],
    ['10', 10],
    [' 10 ', 10],
    [900, 900],
  ])('reads %j as %d', async (given, count) => {
    const { schema } = await limitWith(undefined);
    expect(schema.parse(given)).toBe(count);
  });

  it.each([0, -1, 2.5, '2.5', '1e3', '010', 'ten', true, [10]])('turns down %j', async (given) => {
    const { schema } = await limitWith(undefined);
    expect(schema.safeParse(given).success).toBe(false);
  });

  it('does not read the environment before its first use', async () => {
    const { schema } = await limitWith('maybe');
    expect(() => schema.safeParse(5)).toThrow(
      expect.objectContaining({ code: JsonRpcErrorCode.ConfigurationError }),
    );
  });
});

describe('a request above the cap', () => {
  it('is lowered to the cap with a notice, one log line, and one count', async () => {
    const { apply } = await limitWith(undefined);
    const ctx = createMockContext();
    const notice = 'Requested limit 900; applied 50, the most one call takes.';
    expect(apply(900, { input: 'limit', tool: 'oajournals_search_journals' }, ctx)).toEqual({
      count: 50,
      notice,
    });
    const { calls } = ctx.log as MockContextLogger;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ level: 'info', msg: notice });
    expect(metrics.added).toEqual([
      ['oajournals.input.clamps', 1, { input: 'limit', tool: 'oajournals_search_journals' }],
    ]);
  });

  it('names the input it was given', async () => {
    const { apply } = await limitWith(undefined);
    const { notice } = apply(51, { input: 'sample', tool: 't' }, createMockContext());
    expect(notice).toBe('Requested sample 51; applied 50, the most one call takes.');
  });
});

describe('a request up to the cap', () => {
  it.each([1, 49, 50])('of %d is applied as it is', async (requested) => {
    const { apply } = await limitWith(undefined);
    const ctx = createMockContext();
    expect(apply(requested, { input: 'limit', tool: 't' }, ctx)).toEqual({ count: requested });
    expect((ctx.log as MockContextLogger).calls).toEqual([]);
    expect(metrics.added).toEqual([]);
  });
});

describe('with OAJOURNALS_CLAMP_LIMITS=false', () => {
  it('the schema advertises the cap and rejects a larger value', async () => {
    const { schema } = await limitWith('false');
    expect(advertised(schema)).toMatchObject({ default: 25, maximum: 50, minimum: 1 });
    expect(schema.parse(50)).toBe(50);
    expect(schema.parse(undefined)).toBe(25);
    expect(schema.safeParse(51).success).toBe(false);
    expect(schema.safeParse('51').success).toBe(false);
  });
});
