/**
 * @fileoverview Packing identifiers into lookup URLs the upstream accepts.
 * @module tests/services/index-api/batches.test
 */

import { describe, expect, it } from 'vitest';
import {
  CONTROL_ISSNS,
  CONTROL_PREDECESSOR_ISSNS,
  type KeyQuery,
  lookupQuery,
  packKeys,
} from '@/services/index-api/batches.js';
import { URL_LIMIT } from '../../helpers/simulated-index.js';

const issns: KeyQuery = {
  always: CONTROL_ISSNS,
  clauses: [],
  field: 'index.issn.exact',
  target: 'journals',
};
const dois: KeyQuery = {
  always: [],
  clauses: [],
  field: 'index.doi.exact',
  target: 'articles',
};

/** Characters in the URL of a batch, on the last page it could have. */
function urlChars(query: KeyQuery, keys: readonly string[]): number {
  const path = encodeURIComponent(lookupQuery(query, keys));
  return `https://doaj.org/api/v4/search/${query.target}/${path}?page=1000&pageSize=1&sort=id.exact:asc`
    .length;
}

/** A DOI that brings the URL of `keys` to `chars`. Its characters are sent as they are. */
function doiReaching(chars: number, query: KeyQuery, keys: readonly string[] = []): string {
  const shortest = '10.5555/x';
  const doi = shortest + 'x'.repeat(chars - urlChars(query, [...keys, shortest]));
  if (urlChars(query, [...keys, doi]) !== chars) throw new Error('The padding is off.');
  return doi;
}

describe('the lookup query', () => {
  it('sends ISSNs unquoted, the control ISSNs first', () => {
    expect(lookupQuery(issns, ['2039-9251', '2447-018X'])).toBe(
      'index.issn.exact:(1932-6203 OR 2045-2322 OR 2039-9251 OR 2447-018X)',
    );
  });

  it('asks once for a control ISSN the caller also asked for', () => {
    expect(lookupQuery(issns, ['2045-2322'])).toBe('index.issn.exact:(1932-6203 OR 2045-2322)');
  });

  it('carries the control ISSNs of predecessors on their own field', () => {
    expect(
      lookupQuery(
        { ...issns, always: CONTROL_PREDECESSOR_ISSNS, field: 'bibjson.replaces.exact' },
        ['2039-926X'],
      ),
    ).toBe('bibjson.replaces.exact:(1304-9399 OR 2333-7931 OR 2039-926X)');
  });

  it('quotes and escapes DOIs, and keeps their angle brackets', () => {
    expect(lookupQuery(dois, ['10.1002/(sici)1099<3::aid-x>3.0.co;2-#', '10.5555/a"b\\c'])).toBe(
      'index.doi.exact:("10.1002/(sici)1099<3\\:\\:aid-x>3.0.co;2-#" OR "10.5555/a\\"b\\\\c")',
    );
  });

  it('puts conditions after the keys', () => {
    expect(
      lookupQuery({ ...issns, always: [], clauses: ['a:true', '(b:1 OR c:2)'] }, ['2039-9251']),
    ).toBe('index.issn.exact:(2039-9251) AND a:true AND (b:1 OR c:2)');
  });
});

describe('packing keys into batches', () => {
  it('has no batch without keys', () => {
    expect(packKeys(issns, [])).toEqual([]);
  });

  it('keeps every key once, in order, in URLs that fit', () => {
    const keys = Array.from({ length: 1_000 }, (_, index) => `${1_000 + index}-0000`);
    const batches = packKeys(issns, keys) ?? [];
    expect(batches.flat()).toEqual(keys);
    for (const batch of batches) expect(urlChars(issns, batch)).toBeLessThanOrEqual(URL_LIMIT);
    // 99 characters around the keys, 9 a key, and 8 a join leave room for 235, two of them controls.
    expect(batches.map((batch) => batch.length)).toEqual([233, 233, 233, 233, 68]);
  });

  it('keeps every DOI once, in order, in URLs that fit, whatever its characters', () => {
    const keys = Array.from(
      { length: 200 },
      (_, index) => `10.5555/${'<é:"\\>'.repeat(index % 9)}${index}`,
    );
    const batches = packKeys(dois, keys) ?? [];
    expect(batches.flat()).toEqual(keys);
    for (const batch of batches) expect(urlChars(dois, batch)).toBeLessThanOrEqual(URL_LIMIT);
  });

  it('fills a URL to 4,097 characters and starts another at 4,098', () => {
    const query = { ...dois, always: ['10.5555/always'] };
    const fits = doiReaching(URL_LIMIT, query, ['10.5555/first']);
    expect(packKeys(query, ['10.5555/first', fits])).toEqual([['10.5555/first', fits]]);
    expect(packKeys(query, ['10.5555/first', `${fits}x`])).toEqual([
      ['10.5555/first'],
      [`${fits}x`],
    ]);
  });

  it('sends a lone key whose URL has 4,097 characters, and refuses one with 4,098', () => {
    const query = { ...dois, always: ['10.5555/always'] };
    const fits = doiReaching(URL_LIMIT, query);
    expect(packKeys(query, [fits])).toEqual([[fits]]);
    expect(packKeys(query, [`${fits}x`])).toBeUndefined();
  });

  it('sends a lone key of 4,097 characters when nothing is always asked for', () => {
    const fits = doiReaching(URL_LIMIT, dois);
    expect(packKeys(dois, [`${fits}x`])).toBeUndefined();
    expect(packKeys(dois, [fits])?.map((batch) => batch.length)).toEqual([1]);
  });

  it('refuses the whole list when one key can not fit, wherever it stands', () => {
    const tooLong = `${doiReaching(URL_LIMIT, dois)}x`;
    expect(packKeys(dois, ['10.5555/a', tooLong, '10.5555/b'])).toBeUndefined();
  });

  it('counts the conditions that go with every batch', () => {
    const clause = `x:"${'y'.repeat(4_000)}"`;
    expect(packKeys({ ...issns, always: [], clauses: [clause] }, ['2039-9251'])).toBeUndefined();
  });
});
