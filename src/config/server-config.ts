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
      "What to do when limit or sample is above a tool's maximum. True applies the maximum, with a notice; false states the maximum in the schema and rejects the call.",
    ),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let parsed: ServerConfig | undefined;

/** The parsed configuration. Throws `ConfigurationError` naming the variable when a value is invalid. */
export function getServerConfig(): ServerConfig {
  parsed ??= parseEnvConfig(ServerConfigSchema, { clampLimits: 'OAJOURNALS_CLAMP_LIMITS' });
  return parsed;
}
