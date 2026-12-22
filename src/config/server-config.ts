/**
 * @fileoverview Server-specific configuration, parsed from the environment on
 * first use. Framework settings (transport, logging, auth) are handled by
 * `@cyanheads/mcp-ts-core`.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  clampLimits: z
    .stringbool()
    .default(true)
    .describe(
      'Apply a count above its cap as the cap, with a notice. False advertises each cap as a strict maximum and rejects larger values.',
    ),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let parsed: ServerConfig | undefined;

/** The parsed configuration. Throws `ConfigurationError` naming the variable when a value is invalid. */
export function getServerConfig(): ServerConfig {
  parsed ??= parseEnvConfig(ServerConfigSchema, { clampLimits: 'OAJOURNALS_CLAMP_LIMITS' });
  return parsed;
}
