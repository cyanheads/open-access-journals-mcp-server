/**
 * @fileoverview What the entry point registers. `createApp` is replaced, because
 * it starts the server; everything it would be given is real.
 * @module tests/smoke/registration.smoke.test
 */

import { readFileSync } from 'node:fs';
import type { CoreServices, CreateAppOptions } from '@cyanheads/mcp-ts-core';
import { validateDefinitions, validateSkillTree } from '@cyanheads/mcp-ts-core/linter';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { createApp } = vi.hoisted(() => ({ createApp: vi.fn() }));
vi.mock('@cyanheads/mcp-ts-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core')>()),
  createApp,
}));

const TOOLS = [
  'oajournals_check_journals',
  'oajournals_find_venues',
  'oajournals_list_changes',
  'oajournals_list_reference',
  'oajournals_search_articles',
  'oajournals_search_journals',
  'oajournals_summarize_journals',
];

const SKILLS = new URL('../../skills/', import.meta.url);

/** Every tool a text names. */
const toolsIn = (text: string) => [...new Set(text.match(/\boajournals_[a-z_]*[a-z]/g))].sort();

/** Addresses asked for, at import or later. Kept here, because Vitest clears a mock's calls before each test. */
const requested: string[] = [];
function noNetwork(input: Request | URL | string): Promise<Response> {
  requested.push(input instanceof Request ? input.url : String(input));
  return Promise.reject(new Error('There is no network here.'));
}

let app: CreateAppOptions;
let starts: number;
beforeAll(async () => {
  vi.stubGlobal('fetch', noNetwork);
  await import('@/index.js');
  starts = createApp.mock.calls.length;
  app = createApp.mock.calls[0]?.[0];
});
beforeEach(() => {
  vi.stubGlobal('fetch', noNetwork);
});
afterEach(() => {
  app.teardown?.({} as CoreServices);
});

describe('the server', () => {
  it('starts once, under its own name, without a request', () => {
    expect(starts).toBe(1);
    expect(app).toMatchObject({
      name: 'open-access-journals-mcp-server',
      sessionMode: 'stateless',
      title: 'open-access-journals-mcp-server',
    });
    expect(requested).toEqual([]);
  });

  it('registers seven tools that only read, and nothing else', () => {
    const tools = app.tools ?? [];
    expect(tools.map(({ name }) => name).sort()).toEqual(TOOLS);
    for (const { annotations } of tools) {
      expect(annotations).toEqual({
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      });
    }
    expect(app.resources ?? []).toEqual([]);
    expect(app.prompts ?? []).toEqual([]);
  });

  it('registers definitions a client can read', () => {
    const { errors } = validateDefinitions({ tools: app.tools ?? [] });
    expect(errors).toEqual([]);
  });

  it('answers a call once set up, before any source has loaded', async () => {
    await app.setup?.({} as CoreServices);
    const reference = app.tools?.find(({ name }) => name === 'oajournals_list_reference');
    if (!reference) throw new Error('The reference tool is not registered.');
    const result = await runToolContract(reference as Parameters<typeof runToolContract>[0], {
      topic: 'statuses',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ total: 9 });
    expect(requested).toEqual([]);
  });
});

describe('the instructions', () => {
  it('are one paragraph that no client cuts', () => {
    const { instructions = '' } = app;
    expect(instructions.length).toBeGreaterThan(200);
    expect(instructions.length).toBeLessThan(2_048);
    expect(instructions).not.toMatch(/[\r\n]/);
  });

  it('name every tool, and none that does not exist', () => {
    expect(toolsIn(app.instructions ?? '')).toEqual(TOOLS);
  });

  it('warn that DOAJ article records do not mark retractions', () => {
    expect(app.instructions ?? '').toMatch(/retraction.*Crossref/i);
  });
});

describe('the published skill', () => {
  const skill = readFileSync(new URL('open-access-journals-guide/SKILL.md', SKILLS), 'utf8');

  it('is served from a tree without a problem', async () => {
    expect(app.skills).toBe('skills');
    expect(await validateSkillTree(SKILLS.pathname)).toEqual([]);
    expect(skill).toMatch(/^---\nname: open-access-journals-guide\n/);
  });

  it('names no tool that does not exist', () => {
    const named = toolsIn(skill);
    expect(named).not.toHaveLength(0);
    expect(named.filter((name) => !TOOLS.includes(name))).toEqual([]);
  });
});
