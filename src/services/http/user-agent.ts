/**
 * @fileoverview The `User-Agent` every outbound request carries: the server's
 * name and version, and nothing that identifies an operator or a caller.
 * @module services/http/user-agent
 */

import { config } from '@cyanheads/mcp-ts-core/config';

/** Read on each call, because the framework resolves the version at startup. */
export function userAgent(): string {
  return `open-access-journals-mcp-server/${config.mcpServerVersion}`;
}
