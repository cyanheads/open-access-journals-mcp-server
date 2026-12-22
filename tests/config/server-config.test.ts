/**
 * @fileoverview `OAJOURNALS_CLAMP_LIMITS`: its default, its spellings, and a
 * value that is neither.
 * @module tests/config/server-config.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Loads what the module depends on before any test's clock starts.
import '@/config/server-config.js';

const NAME = 'OAJOURNALS_CLAMP_LIMITS';

/** A fresh module each time, because the parsed config is kept for the life of the process. */
async function configWith(value: string | undefined) {
  vi.stubEnv(NAME, value);
  const { getServerConfig } = await import('@/config/server-config.js');
  return getServerConfig;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('OAJOURNALS_CLAMP_LIMITS', () => {
  it.each([undefined, ''])('is on when it reads %j', async (value) => {
    expect((await configWith(value))()).toEqual({ clampLimits: true });
  });

  it.each([
    ['false', false],
    ['FALSE', false],
    ['0', false],
    ['no', false],
    ['off', false],
    ['true', true],
    ['1', true],
    ['yes', true],
  ])('reads %j as %s', async (value, clampLimits) => {
    expect((await configWith(value))()).toEqual({ clampLimits });
  });

  it.each(['maybe', '2', 'null'])('fails on %j, naming the variable', async (value) => {
    const getServerConfig = await configWith(value);
    expect(getServerConfig).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.ConfigurationError,
        message: expect.stringContaining(NAME),
      }),
    );
  });

  it('is read on first use and kept', async () => {
    const getServerConfig = await configWith('false');
    expect(getServerConfig()).toEqual({ clampLimits: false });
    vi.stubEnv(NAME, 'true');
    expect(getServerConfig()).toEqual({ clampLimits: false });
  });
});
