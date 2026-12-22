/**
 * @fileoverview Reads the captured upstream answers under `tests/fixtures/`.
 * @module tests/helpers/fixtures
 */

import { readFileSync } from 'node:fs';

const ROOT = new URL('../fixtures/', import.meta.url);

/** A file as text, by its path under `tests/fixtures/`. */
export function fixtureText(path: string): string {
  return readFileSync(new URL(path, ROOT), 'utf8');
}

/** A JSON file, read anew on each call, so a test can change what it gets. */
export function fixtureJson<T>(path: string): T {
  return JSON.parse(fixtureText(path)) as T;
}

/** The answer to an index search, with its records as the upstream sends them. */
export interface SearchAnswer<R = RawRecord> {
  results: R[];
  total: number;
}

/** A record before any schema has read it. */
export interface RawRecord {
  bibjson: Record<string, unknown>;
  created_date: string;
  id: string;
  [field: string]: unknown;
}

/** A refusal the upstream was seen to send. */
export function capturedError(name: 'not_found' | 'past_the_window' | 'refused_query'): Response {
  const { body, status } =
    fixtureJson<Record<typeof name, { body: unknown; status: number }>>('index-api/errors.json')[
      name
    ];
  return Response.json(body, { status });
}

/** The first record of a captured answer. */
export function fixtureRecord(path: string, index = 0): RawRecord {
  const record = fixtureJson<SearchAnswer>(path).results[index];
  if (!record) throw new Error(`${path} has no record ${index}.`);
  return record;
}
