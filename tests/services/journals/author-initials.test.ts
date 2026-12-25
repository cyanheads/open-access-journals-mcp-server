/**
 * @fileoverview Author initial recognition, Lucene clause expansion, edge-case
 * boundaries, Unicode support, and linear-time guarantees.
 * @module tests/services/journals/author-initials.test
 */

import { describe, expect, it } from 'vitest';
import { authorClause, parseAuthorTerms } from '@/services/journals/author-initials.js';
import { expectLinear } from '../../helpers/cpu-time.js';

describe('author initial recognition and clause expansion', () => {
  it.each([
    'John P. A. Ioannidis',
    'John P.A. Ioannidis',
    'John P.A Ioannidis',
    'John P A Ioannidis',
    'John PA Ioannidis',
  ])('expands %j into the three-form PA disjunction', (name) => {
    expect(parseAuthorTerms(name)).toEqual([
      { kind: 'word', word: 'John' },
      { kind: 'initials', letters: ['P', 'A'] },
      { kind: 'word', word: 'Ioannidis' },
    ]);
    expect(authorClause(name)).toBe(
      'bibjson.author.name:("John" AND ("P.A." OR "P A" OR "PA") AND "Ioannidis")',
    );
  });

  it.each([
    'J.P.A. Ioannidis',
    'J.P.A Ioannidis',
    'J. P. A. Ioannidis',
    'J. P.A. Ioannidis',
    'J P A Ioannidis',
    'JPA Ioannidis',
  ])('expands %j into the three-form JPA disjunction', (name) => {
    expect(parseAuthorTerms(name)).toEqual([
      { kind: 'initials', letters: ['J', 'P', 'A'] },
      { kind: 'word', word: 'Ioannidis' },
    ]);
    expect(authorClause(name)).toBe(
      'bibjson.author.name:(("J.P.A." OR "J P A" OR "JPA") AND "Ioannidis")',
    );
  });

  it('merges initials within a comma/semicolon segment, never across a comma or semicolon', () => {
    expect(authorClause('Ioannidis, J. P. A.')).toBe(
      'bibjson.author.name:("Ioannidis" AND ("J.P.A." OR "J P A" OR "JPA"))',
    );
    expect(authorClause('Ioannidis; JPA')).toBe(
      'bibjson.author.name:("Ioannidis" AND ("J.P.A." OR "J P A" OR "JPA"))',
    );
    expect(authorClause('J., P. Smith')).toBe('bibjson.author.name:("J." AND "P." AND "Smith")');
    expect(authorClause('J.; P. Smith')).toBe('bibjson.author.name:("J." AND "P." AND "Smith")');
  });

  it('expands dotted initials and runs of single capitals even beside an all-caps surname', () => {
    expect(authorClause('J. P. A. IOANNIDIS')).toBe(
      'bibjson.author.name:(("J.P.A." OR "J P A" OR "JPA") AND "IOANNIDIS")',
    );
    expect(authorClause('P.A. SMITH')).toBe(
      'bibjson.author.name:(("P.A." OR "P A" OR "PA") AND "SMITH")',
    );
  });

  it('does not merge a single initial into a following 2-letter uppercase surname', () => {
    expect(parseAuthorTerms('John J. LI')).toEqual([
      { kind: 'word', word: 'John' },
      { kind: 'word', word: 'J.' },
      { kind: 'initials', letters: ['L', 'I'] },
    ]);
    expect(authorClause('John J. LI')).toBe(
      'bibjson.author.name:("John" AND "J." AND ("L.I." OR "L I" OR "LI"))',
    );
  });

  it.each<[string, string, string]>([
    [
      'single initial',
      'John P. Ioannidis',
      'bibjson.author.name:("John" AND "P." AND "Ioannidis")',
    ],
    ['surname then single initial', 'Smith, J.', 'bibjson.author.name:("Smith" AND "J.")'],
    ['hyphenated initials', 'J.-P. Sartre', 'bibjson.author.name:("J.-P." AND "Sartre")'],
    ['all-caps 2-letter surname', 'WEI LI', 'bibjson.author.name:("WEI" AND "LI")'],
    [
      'all-caps fused initials',
      'JOHN PA IOANNIDIS',
      'bibjson.author.name:("JOHN" AND "PA" AND "IOANNIDIS")',
    ],
    [
      'all-lowercase fused initials',
      'john pa ioannidis',
      'bibjson.author.name:("john" AND "pa" AND "ioannidis")',
    ],
    [
      'lowercase dotted initials',
      'j.p.a. ioannidis',
      'bibjson.author.name:("j.p.a." AND "ioannidis")',
    ],
    ['mixed-case suffix', 'John Smith PhD', 'bibjson.author.name:("John" AND "Smith" AND "PhD")'],
    ['4+ letter all-caps surname', 'Wei CHEN', 'bibjson.author.name:("Wei" AND "CHEN")'],
    ['family name alone', 'Ioannidis', 'bibjson.author.name:("Ioannidis")'],
    ['caseless CJK script', '山田 太郎', 'bibjson.author.name:("山田" AND "太郎")'],
    ['wildcard-split word', 'garc?a, J.', 'bibjson.author.name:("garc a" AND "J.")'],
  ])('leaves %s untouched (%s)', (_, name, expected) => {
    expect(authorClause(name)).toBe(expected);
  });

  it('expands non-Latin and accented uppercase initials via Unicode properties', () => {
    expect(authorClause('É. Á. García')).toBe(
      'bibjson.author.name:(("É.Á." OR "É Á" OR "ÉÁ") AND "García")',
    );
    expect(authorClause('А. С. Пушкин')).toBe(
      'bibjson.author.name:(("А.С." OR "А С" OR "АС") AND "Пушкин")',
    );
    expect(authorClause('Ε. Π. Παπαδόπουλος')).toBe(
      'bibjson.author.name:(("Ε.Π." OR "Ε Π" OR "ΕΠ") AND "Παπαδόπουλος")',
    );
    expect(authorClause('АС Пушкин')).toBe(
      'bibjson.author.name:(("А.С." OR "А С" OR "АС") AND "Пушкин")',
    );
  });

  it('accepts pre-parsed terms directly in authorClause and returns empty terms for punctuation', () => {
    const terms = parseAuthorTerms('John P.A. Ioannidis');
    expect(authorClause(terms)).toBe(
      'bibjson.author.name:("John" AND ("P.A." OR "P A" OR "PA") AND "Ioannidis")',
    );
    expect(parseAuthorTerms(' -, . ')).toEqual([]);
  });
});

describe('linear-time parsing over adversarial inputs', () => {
  it('stays linear on long dotted runs with a non-matching tail, single-capital runs, and line breaks', {
    timeout: 0,
  }, () => {
    expectLinear((chars) => {
      const input = `${'A.'.repeat(Math.floor(chars / 2))}!`;
      return () => parseAuthorTerms(input);
    });
    expectLinear((chars) => {
      const input = 'A '.repeat(Math.floor(chars / 2));
      return () => parseAuthorTerms(input);
    });
    expectLinear((chars) => {
      const input = `${'A. '.repeat(Math.floor(chars / 3))}\ny`;
      return () => parseAuthorTerms(input);
    });
    expectLinear((chars) => {
      const input = '  \r\n'.repeat(Math.floor(chars / 4));
      return () => parseAuthorTerms(input);
    });
  });
});
