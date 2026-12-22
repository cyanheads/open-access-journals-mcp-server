/**
 * @fileoverview The simulated index refuses what the upstream refuses, so a
 * paging test can't pass on a query or a page the upstream wouldn't take.
 * @module tests/helpers/simulated-index.test
 */

import { describe, expect, it } from 'vitest';
import type { SearchAnswer } from './fixtures.js';
import { readLucene } from './lucene.js';
import { simulateDirectory, simulateIndex, sparseRecord } from './simulated-index.js';

const records = [
  sparseRecord(1, { eissn: '2090-3758', title: 'Études on Rice' }, '2024-01-01T00:00:00Z'),
  sparseRecord(2, { keywords: ['rice paddies'] }, '2025-01-01T00:00:00Z'),
  sparseRecord(3, { apc: { has_apc: false } }, '2026-01-01T00:00:00Z'),
];

function ask(query: string, { page = 1, pageSize = 50, sort = 'created_date:desc' } = {}) {
  const path = encodeURIComponent(query);
  return simulateIndex(records).respond(
    new Request(
      `https://doaj.org/api/v4/search/journals/${path}?page=${page}&pageSize=${pageSize}&sort=${sort}`,
    ),
  );
}

async function titlesFor(query: string): Promise<unknown[]> {
  const { results } = (await ask(query).json()) as SearchAnswer;
  return results.map(({ bibjson }) => bibjson.title);
}

describe('reading queries', () => {
  it.each([
    ['whole words in any case, without accents', 'index.title:"etudes"', ['Études on Rice']],
    ['not a part of a word', 'bibjson.keywords:"paddy"', []],
    ['words in order', 'index.title:"rice on"', []],
    [
      'alternatives',
      '(index.title:"rice" OR bibjson.keywords:"rice")',
      ['Record 2', 'Études on Rice'],
    ],
    [
      'an exclusion',
      'created_date:[1990-01-01 TO 2100-01-01] AND NOT (index.title:"rice")',
      ['Record 3', 'Record 2'],
    ],
    ['a list on one field', 'index.issn.exact:(0000-0000 OR 2090-3758)', ['Études on Rice']],
    ['a flag', 'bibjson.apc.has_apc:false', ['Record 3']],
    ['a closed bound', 'created_date:[1990-01-01 TO "2024-01-01T00:00:00Z"]', ['Études on Rice']],
    ['no field of that name', 'publisher:"rice"', []],
  ])('matches %s', async (_, query, titles) => {
    expect(await titlesFor(query)).toEqual(titles);
  });

  it.each([
    'a:"b*"',
    'a:"b:c"',
    'a:"b',
    'a:"b" c:"d"',
    'NOT a:"b"',
    'a:"b" AND c:"d" OR e:"f"',
    '(a:"b"',
    'a:"b")',
    'a:()',
    '"b"',
  ])('refuses %s', (query) => {
    expect(() => readLucene(query)).toThrow();
    expect(ask(query).status).toBe(400);
  });
});

describe('an index of both kinds', () => {
  const article = (seed: string, bibjson: Record<string, unknown>) => sparseRecord(seed, bibjson);
  const directory = simulateDirectory({
    articles: [
      article('undated', {}),
      article('year alone', { year: '2025' }),
      article('June, as a name', { month: 'June', year: '2025' }),
      article('March', { month: '03', year: '2025' }),
      article('December before', { month: '12', year: '2024' }),
      article('June, as a number', { month: '6', year: '2025' }),
    ],
    journals: [
      sparseRecord('journal', { license: [{ type: 'CC BY' }], title: 'Record of a journal' }),
    ],
  });
  const search = async (target: string, query: string, sort = 'index.date:desc') => {
    const url = `https://doaj.org/api/v4/search/${target}/${encodeURIComponent(query)}?page=1&pageSize=50&sort=${sort}`;
    const { results } = (await directory.respond(new Request(url)).json()) as SearchAnswer;
    return results.map(({ bibjson }) => bibjson.title);
  };

  it('shows a search only the records of its own kind', async () => {
    expect(await search('journals', 'bibjson.title:"record"')).toEqual(['Record of a journal']);
    expect(await search('articles', 'bibjson.title:"record"')).not.toContain('Record of a journal');
  });

  it('sorts articles by month, keeps the order of equal ones, and puts undated ones last', async () => {
    expect(await search('articles', 'bibjson.title:"record"')).toEqual([
      'Record June, as a name',
      'Record June, as a number',
      'Record March',
      'Record year alone',
      'Record December before',
      'Record undated',
    ]);
  });

  it('dates an article to the first of its month, and to January without one', async () => {
    expect(await search('articles', 'index.date:[2025-03-01 TO 2025-06-01]')).toEqual([
      'Record June, as a name',
      'Record June, as a number',
      'Record March',
    ]);
    expect(await search('articles', 'index.date:[2025-03-02 TO 2025-05-31]')).toEqual([]);
    expect(await search('articles', 'index.date:[2025-01-01 TO 2025-02-28]')).toEqual([
      'Record year alone',
    ]);
  });

  it('finds a journal by the licenses it names', async () => {
    expect(await search('journals', 'index.license.exact:("CC BY")')).toEqual([
      'Record of a journal',
    ]);
    expect(await search('journals', 'index.license.exact:("CC")')).toEqual([]);
  });
});

describe('limits', () => {
  it('refuses a page at record 1,000, an unknown sort, and a URL of 4,098 characters', () => {
    expect(ask('a:"b"', { page: 20 }).status).toBe(200);
    expect(ask('a:"b"', { page: 21 }).status).toBe(400);
    expect(ask('a:"b"', { sort: 'title:asc' }).status).toBe(400);
    const base = `https://doaj.org/api/v4/search/journals/${encodeURIComponent('a:""')}?page=1&pageSize=50&sort=created_date:desc`;
    const letters = 4_097 - base.length;
    expect(ask(`a:"${'x'.repeat(letters)}"`).status).toBe(200);
    expect(ask(`a:"${'x'.repeat(letters + 1)}"`).status).toBe(400);
  });
});
