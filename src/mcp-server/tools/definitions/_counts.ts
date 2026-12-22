/**
 * @fileoverview The `limit` and `sample` inputs: how many items one call takes,
 * and what happens to a larger request.
 * @module mcp-server/tools/definitions/_counts
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { numberInput } from './_schemas.js';

const clamps = createCounter(
  'oajournals.input.clamps',
  'Requested counts lowered to the most one call takes',
  '{clamps}',
);

/**
 * A count input with its cap. `schema` advertises a maximum only when
 * `OAJOURNALS_CLAMP_LIMITS` is false, and reads that setting on first use rather
 * than at import. Pass the parsed value through `apply`.
 */
export function countLimit({ cap, default: fallback }: { cap: number; default: number }) {
  return {
    /** The count to use. Logs and counts a lowered one, and says so in `notice`. */
    apply(
      requested: number,
      { input, tool }: { input: 'limit' | 'sample'; tool: string },
      ctx: Pick<Context, 'log'>,
    ): { count: number; notice?: string } {
      if (requested <= cap) return { count: requested };
      const notice = `Requested ${input} ${requested}; applied ${cap}, the most one call takes.`;
      ctx.log.info(notice, { applied: cap, input, requested, tool });
      clamps.add(1, { input, tool });
      return { count: cap, notice };
    },
    schema: numberInput(
      z.lazy(() => {
        // Not `.int()`, which would advertise the largest safe integer as a maximum.
        const count = z.number().min(1).multipleOf(1, 'Expected a whole number.');
        return (getServerConfig().clampLimits ? count : count.max(cap)).default(fallback);
      }),
    ),
  };
}
