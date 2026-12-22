/**
 * @fileoverview The name the server gives itself to the sources it reads.
 * @module tests/services/http/user-agent.test
 */

import { describe, expect, it } from 'vitest';
import { userAgent } from '@/services/http/user-agent.js';
import packageJson from '../../../package.json' with { type: 'json' };

describe('userAgent', () => {
  it('is the server’s name and package version, with no URL and no contact', () => {
    expect(userAgent()).toBe(`open-access-journals-mcp-server/${packageJson.version}`);
  });
});
