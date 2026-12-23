/**
 * @fileoverview The queries each order runs, the positions a cursor may hold,
 * and the length of the URLs they produce.
 * @module tests/services/index-api/paging.test
 */

import { describe, expect, it } from 'vitest';
import {
  advance,
  asGiven,
  continuedQuery,
  longestInput,
  longestUrlChars,
  pageAt,
  planSearch,
  planToFit,
  positionSchema,
  type SearchQuery,
  type SortName,
  searchUrl,
  toPlace,
  toPosition,
} from '@/services/index-api/paging.js';
import { parseQueryText, textCondition } from '@/services/index-api/query-text.js';

const NO_CONDITION: SearchQuery = { clauses: [] };

function textQuery(text: string, ...clauses: string[]): SearchQuery {
  const parsed = parseQueryText(text);
  if (!parsed) throw new Error(`Nothing to search in: ${text}`);
  return {
    clauses: clauses.map((clause) => ({ clause, input: 'filter' })),
    text: textCondition(parsed, 'journals', 'query'),
  };
}

const RICE_ANYWHERE =
  '(index.title:"rice" OR bibjson.keywords:"rice" OR index.classification:"rice")';
const CORN_ANYWHERE =
  '(index.title:"corn" OR bibjson.keywords:"corn" OR index.classification:"corn")';

describe('planning a search', () => {
  it.each<[SortName, string]>([
    ['added_newest', 'created_date:desc'],
    ['best_match', 'created_date:desc'],
    ['fastest', 'bibjson.publication_time_weeks:asc'],
    ['id', 'id.exact:asc'],
    ['newest', 'index.date:desc'],
  ])('sorts %s by %s', (sort, upstreamSort) => {
    expect(planSearch('journals', NO_CONDITION, sort).upstreamSort).toBe(upstreamSort);
  });

  it('reads best_match as title matches, then the full query without them', () => {
    const plan = planSearch('journals', textQuery('rice NOT corn', 'bibjson.x:true'), 'best_match');
    const whole = `${RICE_ANYWHERE} AND NOT ${CORN_ANYWHERE} AND bibjson.x:true`;
    expect(plan.indexQuery).toBe(whole);
    expect(plan.segments).toEqual([
      `(index.title:"rice") AND NOT ${CORN_ANYWHERE} AND bibjson.x:true`,
      `${whole} AND NOT ((index.title:"rice"))`,
    ]);
  });

  it.each<SortName>(['added_newest', 'fastest', 'id', 'newest'])(
    'reads %s as one query',
    (sort) => {
      const plan = planSearch('journals', textQuery('rice', 'bibjson.x:true'), sort);
      expect(plan.segments).toEqual([`${RICE_ANYWHERE} AND bibjson.x:true`]);
      expect(plan.indexQuery).toBe(plan.segments[0]);
    },
  );

  it('reads best_match without text as one query', () => {
    const plan = planSearch(
      'journals',
      { clauses: [{ clause: 'bibjson.x:true', input: 'filter' }] },
      'best_match',
    );
    expect(plan.segments).toEqual(['bibjson.x:true']);
  });

  it('matches every record when there is no condition', () => {
    expect(planSearch('articles', NO_CONDITION, 'id').segments).toEqual([
      'created_date:[1990-01-01 TO 2100-01-01]',
    ]);
  });
});

describe('positions a cursor may hold', () => {
  const plans = {
    added: planSearch('journals', NO_CONDITION, 'added_newest'),
    halves: planSearch('journals', textQuery('rice'), 'best_match'),
    id: planSearch('journals', NO_CONDITION, 'id'),
    offset: planSearch('journals', NO_CONDITION, 'fastest'),
  };
  const time = '2026-12-01T10:00:00Z';
  const id = '0123456789abcdef0123456789abcdef';

  it.each<[string, keyof typeof plans, unknown]>([
    ['a creation time and a count', 'added', { b: time, k: 49, s: 0 }],
    ['the start of the second half', 'halves', { b: '2100-01-01T00:00:00Z', k: 0, s: 1 }],
    ['a record ID', 'id', { b: id }],
    ['an offset inside the window', 'offset', { k: 999 }],
  ])('accepts %s', (_, plan, position) => {
    expect(positionSchema(plans[plan]).safeParse(position)).toEqual({
      data: position,
      success: true,
    });
  });

  it.each<[string, keyof typeof plans, unknown]>([
    ['a segment the plan does not have', 'added', { b: time, k: 0, s: 1 }],
    ['a third half', 'halves', { b: time, k: 0, s: 2 }],
    ['a negative segment', 'halves', { b: time, k: 0, s: -1 }],
    ['a count past the window', 'added', { b: time, k: 1_000, s: 0 }],
    ['a fractional count', 'added', { b: time, k: 1.5, s: 0 }],
    ['a date without a time', 'added', { b: '2026-12-01', k: 0, s: 0 }],
    ['query syntax in the time', 'added', { b: `${time}" TO "2100`, k: 0, s: 0 }],
    ['a missing count', 'added', { b: time, s: 0 }],
    ['an extra field', 'added', { b: time, k: 0, s: 0, x: 1 }],
    ['an offset under a dated order', 'added', { k: 3 }],
    ['query syntax in the ID', 'id', { b: `${id.slice(1)}"` }],
    ['an ID that is too short', 'id', { b: id.slice(1) }],
    ['an uppercase ID', 'id', { b: id.toUpperCase() }],
    ['a creation time under ID order', 'id', { b: time }],
    ['an offset at the window', 'offset', { k: 1_000 }],
    ['a negative offset', 'offset', { k: -1 }],
    ['an ID under an offset order', 'offset', { b: id }],
    ['null', 'offset', null],
    ['text', 'offset', '3'],
  ])('refuses %s', (_, plan, position) => {
    expect(positionSchema(plans[plan]).safeParse(position).success).toBe(false);
  });

  it('continues at the second half when a page ends exactly with the first', () => {
    expect(toPosition(plans.halves, { segment: 1, skip: 0 })).toEqual({
      b: '2100-01-01T00:00:00Z',
      k: 0,
      s: 1,
    });
  });

  it('counts the rows consumed at one creation time, and starts again at the next', () => {
    let place = toPlace(undefined);
    const positions = [time, time, '2026-11-30T09:00:00Z'].map((created_date) => {
      place = advance(plans.added, place, { created_date, id });
      return toPosition(plans.added, place);
    });
    expect(positions).toEqual([
      { b: time, k: 1, s: 0 },
      { b: time, k: 2, s: 0 },
      { b: '2026-11-30T09:00:00Z', k: 1, s: 0 },
    ]);
  });

  it('goes on counting from a position read out of a cursor', () => {
    const place = advance(plans.halves, toPlace({ b: time, k: 4, s: 1 }), {
      created_date: time,
      id,
    });
    expect(toPosition(plans.halves, place)).toEqual({ b: time, k: 5, s: 1 });
  });

  it('holds the last ID under ID order and the rows consumed under an offset order', () => {
    const row = { created_date: time, id };
    expect(toPosition(plans.id, advance(plans.id, toPlace(undefined), row))).toEqual({ b: id });
    expect(toPosition(plans.offset, advance(plans.offset, toPlace({ k: 41 }), row))).toEqual({
      k: 42,
    });
  });

  it('bounds the next query by the position, closed for a time and open for an ID', () => {
    expect(continuedQuery(plans.added, 'x:"y"', time)).toBe(
      `x:"y" AND created_date:[1990-01-01 TO "${time}"]`,
    );
    expect(continuedQuery(plans.id, 'x:"y"', id)).toBe(`x:"y" AND id.exact:{"${id}" TO "g"}`);
    expect(continuedQuery(plans.added, 'x:"y"')).toBe('x:"y"');
  });
});

describe('the request that reads the next rows', () => {
  it.each([
    { drop: 0, offset: 0, page: 1, pageSize: 10, want: 10 },
    { drop: 0, offset: 0, page: 1, pageSize: 50, want: 50 },
    { drop: 0, offset: 0, page: 1, pageSize: 50, want: 200 },
    { drop: 43, offset: 43, page: 1, pageSize: 50, want: 7 },
    { drop: 44, offset: 44, page: 1, pageSize: 50, want: 7 },
    { drop: 0, offset: 50, page: 2, pageSize: 50, want: 1 },
    { drop: 49, offset: 999, page: 20, pageSize: 50, want: 50 },
  ])('reads $want rows from $offset as page $page of $pageSize', ({ offset, want, ...request }) => {
    expect(pageAt(offset, want)).toEqual(request);
  });
});

describe('building a URL', () => {
  it('puts the encoded query in the path and always sends page, size, and sort', () => {
    expect(searchUrl('articles', 'a.b:"c d/é"', 'id.exact:asc', { page: 2, pageSize: 50 })).toBe(
      'https://doaj.org/api/v4/search/articles/a.b%3A%22c%20d%2F%C3%A9%22?page=2&pageSize=50&sort=id.exact:asc',
    );
  });

  it('survives a lone surrogate', () => {
    expect(() =>
      searchUrl('articles', 'a:"\ud800"', 'id.exact:asc', { page: 1, pageSize: 1 }),
    ).not.toThrow();
  });
});

describe('measuring the longest URL of a search', () => {
  const API = 'https://doaj.org/api/v4/search/journals/';
  const urlOf = (query: string, sort: string) =>
    `${API}${encodeURIComponent(query)}?page=20&pageSize=50&sort=${sort}`;

  it('counts the clause that continues a dated order', () => {
    const plan = planSearch(
      'journals',
      { clauses: [{ clause: 'a:"b"', input: 'x' }] },
      'added_newest',
    );
    expect(longestUrlChars(plan)).toBe(
      urlOf('a:"b" AND created_date:[1990-01-01 TO "2100-01-01T00:00:00Z"]', 'created_date:desc')
        .length,
    );
  });

  it('counts the clause that continues ID order', () => {
    const plan = planSearch('journals', { clauses: [{ clause: 'a:"b"', input: 'x' }] }, 'id');
    expect(longestUrlChars(plan)).toBe(
      urlOf(`a:"b" AND id.exact:{"${'0'.repeat(32)}" TO "g"}`, 'id.exact:asc').length,
    );
  });

  it('counts the longer half of best_match', () => {
    const plan = planSearch('journals', textQuery('rice'), 'best_match');
    expect(longestUrlChars(plan)).toBe(
      urlOf(
        `${RICE_ANYWHERE} AND NOT ((index.title:"rice")) AND created_date:[1990-01-01 TO "2100-01-01T00:00:00Z"]`,
        'created_date:desc',
      ).length,
    );
  });

  it('counts characters as they are once encoded', () => {
    const lengthWith = (letter: string) =>
      longestUrlChars(
        planSearch('journals', { clauses: [{ clause: `a:"${letter}"`, input: 'x' }] }, 'newest'),
      );
    // Three UTF-8 bytes, each sent as %XX.
    expect(lengthWith('稲') - lengthWith('r')).toBe(8);
  });
});

describe('giving something up so that a search fits', () => {
  /** A clause of names whose other spellings take `more` characters. */
  const named = (chars: number, more: number) => ({
    asGiven: `a:"${'x'.repeat(chars)}"`,
    clause: `a:"${'x'.repeat(chars + more)}"`,
    input: 'publisher',
  });
  const LIMIT = 4_097;
  const words = (count: number) =>
    textQuery(Array.from({ length: count }, (_, at) => `lagoon${at}`).join(' '));
  const outcome = (query: SearchQuery, asked: SortName) => {
    const { asGivenInput, plan, sort } = planToFit('journals', query, asked);
    return { asGivenInput, fits: longestUrlChars(plan) <= LIMIT, sort };
  };

  it('gives up nothing while everything fits', () => {
    const query = { ...words(3), clauses: [named(100, 200)] };
    expect(outcome(query, 'best_match')).toEqual({ fits: true, sort: 'best_match' });
    const { plan } = planToFit('journals', query, 'best_match');
    expect(plan.indexQuery).toContain(`"${'x'.repeat(300)}"`);
  });

  it('gives up title matches first before the spellings', () => {
    const query = { ...words(20), clauses: [named(100, 900)] };
    expect(outcome(query, 'best_match')).toEqual({ fits: true, sort: 'added_newest' });
  });

  it('gives up the spellings before the names, in the order asked for', () => {
    const query = { ...words(3), clauses: [named(100, 4_000)] };
    expect(outcome(query, 'best_match')).toEqual({
      asGivenInput: 'publisher',
      fits: true,
      sort: 'best_match',
    });
    const { plan } = planToFit('journals', query, 'best_match');
    expect(plan.indexQuery).toMatch(/ AND a:"x{100}"$/);
  });

  it('gives up both for a search that fits no other way', () => {
    const query = { ...words(27), clauses: [named(100, 4_000)] };
    expect(outcome({ ...query, clauses: [] }, 'best_match').sort).toBe('added_newest');
    expect(outcome(query, 'best_match')).toEqual({
      asGivenInput: 'publisher',
      fits: true,
      sort: 'added_newest',
    });
  });

  it.each<SortName>(['added_newest', 'fastest', 'id', 'newest'])(
    'keeps sort %s, which no other is shorter than',
    (sort) => {
      expect(outcome({ clauses: [named(100, 4_000)] }, sort)).toEqual({
        asGivenInput: 'publisher',
        fits: true,
        sort,
      });
    },
  );

  it('turns over at exactly 4,097 characters', () => {
    const room = LIMIT - longestUrlChars(planSearch('journals', { clauses: [named(9, 0)] }, 'id'));
    const spelled = (more: number) => outcome({ clauses: [named(9, more)] }, 'id');
    expect(spelled(room)).toEqual({ fits: true, sort: 'id' });
    expect(spelled(room + 1)).toEqual({ asGivenInput: 'publisher', fits: true, sort: 'id' });
  });

  it('ends with the names as given when nothing fits', () => {
    const query = { ...words(3), clauses: [named(5_000, 100)] };
    expect(outcome(query, 'best_match')).toEqual({
      asGivenInput: 'publisher',
      fits: false,
      sort: 'added_newest',
    });
    const plain = { clauses: [{ clause: `a:"${'x'.repeat(5_000)}"`, input: 'country' }] };
    expect(outcome(plain, 'id')).toEqual({ fits: false, sort: 'id' });
  });

  it('keeps every clause without other spellings', () => {
    const other = { clause: 'b:true', input: 'waiver' };
    const query = { clauses: [other, named(3, 9), other] };
    expect(asGiven(query)).toEqual({
      input: 'publisher',
      query: { clauses: [other, { clause: 'a:"xxx"', input: 'publisher' }, other] },
    });
    expect(asGiven({ clauses: [other] })).toBeUndefined();
  });
});

describe('naming the input that makes a query too long', () => {
  const clauses = [
    { clause: 'a:"short"', input: 'country' },
    { clause: `b:"${'x'.repeat(100)}"`, input: 'publisher' },
  ];

  it('names the longest clause', () => {
    expect(longestInput({ clauses })).toBe('publisher');
  });

  it('names the text when it is longer than every clause', () => {
    expect(longestInput({ ...textQuery('rice '.repeat(20).concat('blast')), clauses })).toBe(
      'query',
    );
  });

  it('compares encoded lengths', () => {
    expect(
      longestInput({
        clauses: [
          { clause: `a:"${'x'.repeat(60)}"`, input: 'publisher' },
          { clause: `b:"${'稲'.repeat(20)}"`, input: 'subject' },
        ],
      }),
    ).toBe('subject');
  });

  it('names nothing when there is no condition', () => {
    expect(longestInput(NO_CONDITION)).toBeUndefined();
  });
});
