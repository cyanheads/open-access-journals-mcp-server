/**
 * @fileoverview Whatever a caller writes, the query it becomes is well formed
 * and holds the caller's text only as escaped phrases.
 * @module tests/fuzz/query-text.fuzz.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  withApostropheSpellings,
  withConjunctionSpellings,
  withLookalikeSpellings,
} from '@/services/index-api/name-spellings.js';
import { searchUrl } from '@/services/index-api/paging.js';
import {
  composeQuery,
  composeQueryClause,
  type ParsedQuery,
  parsedForSentQuery,
  parseQueryText,
  phrase,
  type SearchTarget,
  TEXT_FIELDS,
  textCondition,
} from '@/services/index-api/query-text.js';
import { type LuceneQuery, readLucene } from '../helpers/lucene.js';

/** Pieces that mean something to the parser or to Lucene, lone surrogates and control characters included. */
const PIECES = [
  ...'"\\()[]{}:*?~/<>^+-!&|=,;.\' ',
  'AND',
  'OR',
  'NOT',
  'TO',
  'and/or',
  'AND/OR',
  'ANDNOT',
  'NEAR/3',
  'W/5',
  'A',
  'or',
  'not',
  'the',
  'rice',
  'Blast2',
  'título',
  '稲',
  'title:',
  'ti:',
  'TS=',
  '[tiab]',
  'TITLE-ABS-KEY(',
  '$',
  '#',
  'created_date:[1990 TO 2100]',
  '") OR id.exact:{"0" TO "g"}',
  '\\"',
  '\\\\',
  '\n',
  '\u0000',
  '\u0085',
  '\u2028',
  '\ud800',
  '\udfff',
  '𝒳',
  ...'“”„‟«»＂‘’´`′‛ʼ＇',
  'soil*',
  'wom?n',
  '-vivax',
  // Marks that combine, characters that show nothing, and ligatures.
  '\u0301',
  '\u0323',
  '\u00ad',
  '\u200b',
  '\u2060',
  '\ufeff',
  '\ufb03',
  // Subscript/superscript runs, look-alikes, and dropped-symbol tokens (#45, #46).
  'CO\u2082',
  'PM\u2082.\u2085',
  'H\u2082O',
  '\u00b9\u00b3C',
  '10\u2076',
  'SO\u2084\u00b2\u207b',
  '\u2082',
  '\u00b2',
  '\u207a',
  '\u207b',
  '\u208a',
  '\u208b',
  '\u00b5',
  '\u03bc',
  '\u2206',
  '\u0394',
  '\u03d5',
  '\u03c6',
  '\u03f5',
  '\u03b5',
  '\u00df',
  '\u03b2',
  '\u03b4',
  'C++',
  'C#',
  'F#',
  'g++',
  'C++17',
];

const pieces = fc.array(fc.constantFrom(...PIECES), { maxLength: 30 });
const callerText = fc.oneof(
  fc.string({ maxLength: 80, unit: 'binary' }),
  pieces.map((parts) => parts.join('')),
  pieces.map((parts) => parts.join(' ')),
);
const target = fc.constantFrom<SearchTarget>('articles', 'journals');
const RUNS = { numRuns: 2_000 };

/** The query with every quoted phrase emptied. A quote left over is an unbalanced one. */
function withoutPhrases(query: string): string {
  return query.replace(/"(?:\\.|[^"\\])*"/gs, '""');
}

function deepestAndLast(text: string): { last: number; lowest: number } {
  let last = 0;
  let lowest = 0;
  for (const letter of text) {
    if (letter === '(') last++;
    if (letter === ')') last--;
    lowest = Math.min(lowest, last);
  }
  return { last, lowest };
}

/** The query as it should be read back, built from the terms and their spellings. */
function expectedReading(
  { excluded, required }: ParsedQuery,
  fields: readonly string[],
  expand: boolean,
) {
  const anyOf = (terms: ParsedQuery['required'][number]): LuceneQuery => {
    if (!expand) {
      const given = terms.flatMap((term) =>
        term.asGiven === undefined ? [term.text] : term.asGiven === null ? [] : [term.asGiven],
      );
      const conditions = given.flatMap((text) => fields.map((field) => ({ field, phrase: text })));
      const [only] = conditions;
      return conditions.length === 1 && only ? only : { any: conditions };
    }
    const base = terms.map(({ text }) => text);
    const perField = fields.map((field) => {
      const withLook = withLookalikeSpellings(base);
      const withConj = withConjunctionSpellings(withLook);
      return {
        field,
        spellings: field === 'bibjson.keywords' ? withApostropheSpellings(withConj) : withConj,
      };
    });
    const didExpand = perField.some(({ spellings }) => spellings.length > base.length);
    const conditions = didExpand
      ? perField.flatMap(({ field, spellings }) =>
          spellings.map((text) => ({ field, phrase: text })),
        )
      : terms.flatMap(({ text }) => fields.map((field) => ({ field, phrase: text })));
    const [only] = conditions;
    return conditions.length === 1 && only ? only : { any: conditions };
  };
  const groups: LuceneQuery[] = [
    ...required.map(anyOf),
    ...excluded.map((terms) => ({ not: anyOf(terms) })),
  ];
  const [only] = groups;
  return groups.length === 1 ? only : { all: groups };
}

describe('any text as a query', () => {
  it('has balanced quotes and parentheses, and no operator of the caller’s', async () => {
    await fc.assert(
      fc.property(callerText, target, (text, kind) => {
        const parsed = parseQueryText(text);
        if (!parsed) return;
        const { anywhere, asGiven, inTitle, titleTerms } = textCondition(parsed, kind, 'query');
        const titleClause = composeQueryClause(parsed, [TEXT_FIELDS[kind].title], 'title');
        const queries = [
          anywhere,
          inTitle,
          titleTerms,
          titleClause.clause,
          ...(titleClause.asGiven ? [titleClause.asGiven] : []),
          ...(asGiven ? [asGiven.anywhere, asGiven.inTitle, asGiven.titleTerms] : []),
        ];
        for (const query of queries) {
          const bare = withoutPhrases(query);
          expect(deepestAndLast(bare)).toEqual({ last: 0, lowest: 0 });
          // Only this server's own words are left: field names, operators, and parentheses.
          let rest = bare.replaceAll('""', '');
          for (const field of TEXT_FIELDS[kind].all) rest = rest.replaceAll(`${field}:`, '');
          expect(rest.replace(/\b(?:AND NOT|AND|OR)\b|[() ]/g, '')).toBe('');
          for (const [quoted] of query.matchAll(/"(?:\\.|[^"\\])*"/gs)) {
            expect(quoted.slice(1, -1).replace(/\\["\\*?~:]/g, '')).not.toMatch(/["\\*?~:]/);
          }
        }
      }),
      RUNS,
    );
  });

  it('is read back as exactly the terms that were parsed', async () => {
    await fc.assert(
      fc.property(callerText, target, (text, kind) => {
        const parsed = parseQueryText(text);
        if (!parsed) return;
        const fields = TEXT_FIELDS[kind].all;
        expect(readLucene(composeQuery(parsed, fields))).toEqual(
          expectedReading(parsed, fields, true),
        );
        const { asGiven } = textCondition(parsed, kind, 'query');
        if (asGiven) {
          expect(readLucene(asGiven.anywhere)).toEqual(expectedReading(parsed, fields, false));
        }
      }),
      RUNS,
    );
  });

  it('has at least one required term, and a letter or digit in every term', async () => {
    await fc.assert(
      fc.property(callerText, (text) => {
        const parsed = parseQueryText(text);
        if (!parsed) return;
        expect(parsed.required.length).toBeGreaterThan(0);
        for (const group of [...parsed.required, ...parsed.excluded]) {
          expect(group.length).toBeGreaterThan(0);
          for (const term of group) {
            expect(term.text).toMatch(/[\p{L}\p{N}]/u);
            expect(term.text).not.toMatch(/[\p{Cc}\p{Cs}<>"\u2206]/u);
            if (typeof term.asGiven === 'string') {
              expect(term.asGiven).toMatch(/[\p{L}\p{N}]/u);
              expect(term.asGiven).not.toMatch(/[\p{Cc}\p{Cs}<>"\u2206]/u);
            }
          }
        }
        const shownAsGiven = parsedForSentQuery(parsed, true);
        expect(shownAsGiven.readAs.length).toBeGreaterThan(0);
        expect(shownAsGiven.readAs).not.toContain('\u2206');
        expect(shownAsGiven.notices.some((notice) => notice.includes('CO₂ searches for CO'))).toBe(
          false,
        );
      }),
      RUNS,
    );
  });

  it('becomes a URL that decodes to the same query', async () => {
    await fc.assert(
      fc.property(callerText, (text) => {
        const parsed = parseQueryText(text);
        if (!parsed) return;
        const query = composeQuery(parsed, ['bibjson.title']);
        const url = searchUrl('articles', query, 'id.exact:asc', { page: 1, pageSize: 1 });
        const path = new URL(url).pathname.split('/').at(-1);
        expect(decodeURIComponent(path ?? '')).toBe(query);
      }),
      RUNS,
    );
  });
});

describe('two ways to write one text', () => {
  it('are read alike when accents are composed in one and loose in the other', async () => {
    await fc.assert(
      fc.property(callerText, (text) => {
        expect(parseQueryText(text.normalize('NFD'))).toEqual(
          parseQueryText(text.normalize('NFC')),
        );
      }),
      RUNS,
    );
  });

  it('are read alike whatever quotes hold the phrases', async () => {
    const word = fc.constantFrom('rice', 'blast', 'OR', 'NOT', 'and', 'l’eau', '(', '5', 'título');
    const phraseWords = fc.array(word, { maxLength: 4, minLength: 1 });
    const pair = fc.constantFrom('“”', '„“', '„‟', '””', '«»', '»«', '＂＂', '“»');
    const parts = fc.array(fc.oneof(word, fc.record({ pair, words: phraseWords })), {
      maxLength: 8,
    });
    await fc.assert(
      fc.property(parts, (items) => {
        const written = (quotesOf: (pair: string) => string) =>
          items
            .map((item) => {
              if (typeof item === 'string') return item;
              const [open, close] = quotesOf(item.pair);
              return `${open}${item.words.join(' ')}${close}`;
            })
            .join(' ');
        expect(parseQueryText(written((kind) => kind))).toEqual(
          parseQueryText(written(() => '""')),
        );
      }),
      RUNS,
    );
  });
});

describe('plain words', () => {
  it('are all required, in order, as written', async () => {
    const word = fc
      .stringMatching(/^[b-z]{4,9}$/)
      .filter((text) => !['from', 'with'].includes(text));
    await fc.assert(
      fc.property(fc.array(word, { maxLength: 8, minLength: 1 }), (words) => {
        expect(parseQueryText(words.join(' '))).toMatchObject({
          excluded: [],
          notices: [],
          readAs: words.join(' AND '),
        });
      }),
    );
  });
});

describe('any text as one phrase', () => {
  it('is read back as the same text, without what can not be sent', async () => {
    await fc.assert(
      fc.property(callerText, (text) => {
        expect(readLucene(`f:${phrase(text)}`)).toEqual({
          field: 'f',
          phrase: text.replace(/[\p{Cc}\p{Cs}]/gu, ' '),
        });
      }),
      RUNS,
    );
  });
});
