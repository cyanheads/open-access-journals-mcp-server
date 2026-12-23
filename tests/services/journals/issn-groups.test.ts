/**
 * @fileoverview Which rows count as one journal.
 * @module tests/services/journals/issn-groups.test
 */

import { describe, expect, it } from 'vitest';
import { groupByIssn } from '@/services/journals/issn-groups.js';

const [ONE, TWO, THREE] = ['0000-0019', '0000-0027', '0000-0035'];

const row = (name: string, ...issns: string[]) => ({ issns, name });

const namesIn = (rows: readonly ReturnType<typeof row>[]) =>
  groupByIssn(rows).map((group) => group.map(({ name }) => name));

describe('rows grouped by ISSN', () => {
  it('join when they share one, and keep the order given', () => {
    expect(namesIn([row('a', ONE), row('b', TWO), row('c', ONE, THREE)])).toEqual([
      ['a', 'c'],
      ['b'],
    ]);
  });

  it('join through a later row that holds both ISSNs', () => {
    expect(namesIn([row('a', ONE), row('b', THREE), row('c', TWO), row('d', TWO, ONE)])).toEqual([
      ['a', 'c', 'd'],
      ['b'],
    ]);
  });

  it('stay apart without an ISSN, because nothing links them', () => {
    expect(namesIn([row('a'), row('b', ONE), row('c')])).toEqual([['a'], ['b'], ['c']]);
  });
});
