/**
 * @fileoverview How caller text is read, and the queries it becomes.
 * @module tests/services/index-api/query-text.test
 */

import { describe, expect, it } from 'vitest';
import {
  composeQuery,
  type ParsedQuery,
  parseQueryText,
  phrase,
  TEXT_FIELDS,
  textCondition,
} from '@/services/index-api/query-text.js';

const PARENTHESES_NOTICE =
  'Parentheses are ignored. See query_read_as for how the words were combined.';
const LOWERCASE_NOTICE =
  'Lowercase or and not are searched as ordinary words. Write OR or NOT in capitals to combine terms.';

function parse(text: string): ParsedQuery {
  const parsed = parseQueryText(text);
  if (!parsed) throw new Error(`Nothing to search in: ${text}`);
  return parsed;
}

/** The query over one field `f`, which shows the escaping without repetition. */
const compose = (text: string) => composeQuery(parse(text), ['f']);

describe('reading words and operators', () => {
  it.each([
    ['joins words with an implied AND', 'malaria brazil', 'malaria AND brazil'],
    ['drops an uppercase AND', 'malaria AND brazil', 'malaria AND brazil'],
    [
      'binds OR tighter than the implied AND',
      'malaria brazil OR peru',
      'malaria AND (brazil OR peru)',
    ],
    ['chains OR over several terms', 'brazil OR peru OR chile', '(brazil OR peru OR chile)'],
    [
      'puts exclusions last',
      'malaria NOT vivax brazil OR peru',
      'malaria AND (brazil OR peru) AND NOT vivax',
    ],
    [
      'excludes both sides of an OR after NOT',
      'rice NOT corn OR wheat',
      'rice AND NOT (corn OR wheat)',
    ],
    ['ignores an OR before NOT', 'rice OR NOT wheat', 'rice AND NOT wheat'],
    [
      'keeps a later OR out of an exclusion it does not touch',
      'rice NOT corn oats OR rye',
      'rice AND (oats OR rye) AND NOT corn',
    ],
    ['ignores a leading operator', 'OR malaria', 'malaria'],
    ['ignores a trailing OR', 'malaria OR', 'malaria'],
    ['ignores a trailing NOT', 'malaria NOT', 'malaria'],
    ['ignores a doubled operator', 'brazil OR OR peru', '(brazil OR peru)'],
    ['reads OR through an AND', 'brazil OR AND peru', '(brazil OR peru)'],
    ['joins across a dropped word', 'malaria OR the gambia', '(malaria OR gambia)'],
    ['excludes across a dropped word', 'malaria NOT the gambia', 'malaria AND NOT gambia'],
    ['joins across a term with no letter or digit', 'malaria OR -- peru', '(malaria OR peru)'],
    ['keeps the case of a word', 'Malaria', 'Malaria'],
    ['reads mixed-case operators as words', 'rice And Or Not', 'rice AND Or AND Not'],
  ])('%s', (_, text, readAs) => {
    expect(parse(text).readAs).toBe(readAs);
  });

  it('drops every unquoted function word, in any case', () => {
    expect(parse('A an AND and BY for From in OF on the To with soil').readAs).toBe('soil');
  });

  it('drops a function word with punctuation at its edge', () => {
    expect(parse('soil, of, (the) roots').readAs).toBe('soil, AND roots');
  });

  it('keeps a longer word that starts with a function word', () => {
    expect(parse('android inform theory').readAs).toBe('android AND inform AND theory');
  });

  it('searches words in any script', () => {
    expect(parse('植物病理学 φυτά').readAs).toBe('植物病理学 AND φυτά');
  });
});

describe('reading quoted phrases', () => {
  it('keeps a phrase whole, function words included', () => {
    expect(parse('"the health of nations" policy').readAs).toBe(
      '"the health of nations" AND policy',
    );
  });

  it('reads operators and parentheses inside quotes as text', () => {
    const parsed = parse('"rice OR (wheat) or NOT corn"');
    expect(parsed.readAs).toBe('"rice OR (wheat) or NOT corn"');
    expect(parsed.notices).toEqual([]);
  });

  it('runs an unbalanced quote to the end of the text', () => {
    expect(parse('soil "root rot OR blight').readAs).toBe('soil AND "root rot OR blight"');
  });

  it('collapses the space in a phrase', () => {
    expect(parse('"  root \t rot  "').readAs).toBe('"root rot"');
  });

  it('combines phrases with OR and NOT', () => {
    expect(parse('"root rot" OR blight NOT "sweet corn"').readAs).toBe(
      '("root rot" OR blight) AND NOT "sweet corn"',
    );
  });

  it('splits a word from a quote that touches it', () => {
    expect(parse('soil"root rot"wilt').readAs).toBe('soil AND "root rot" AND wilt');
  });

  it('keeps a quoted function word, alone or beside others', () => {
    expect(parse('"the"').readAs).toBe('"the"');
    expect(parse('who AND "The" band').readAs).toBe('who AND "The" AND band');
  });

  it('drops an empty phrase and one with no letter or digit', () => {
    expect(parse('soil "" "--"').readAs).toBe('soil');
  });
});

describe('text with nothing to search', () => {
  it.each([
    ['empty text', ''],
    ['blank text', ' \t\n '],
    ['a lone OR', 'OR'],
    ['only operators', 'AND OR NOT'],
    ['only function words', 'the and of'],
    ['only punctuation', '--- ??? *'],
    ['only exclusions', 'NOT malaria'],
    ['only parentheses', '(())'],
    ['an empty phrase', '""'],
    ['only angle brackets', '<<>>'],
    ['only control characters', '\u0000\u0007'],
  ])('has no reading: %s', (_, text) => {
    expect(parseQueryText(text)).toBeUndefined();
  });
});

describe('notices on how text was read', () => {
  it('says that parentheses are ignored', () => {
    const parsed = parse('(malaria OR dengue) brazil');
    expect(parsed.readAs).toBe('(malaria OR dengue) AND brazil');
    expect(parsed.notices).toEqual([PARENTHESES_NOTICE]);
  });

  it.each(['rice or wheat', 'rice not wheat'])(
    'says a lowercase operator is a word: %s',
    (text) => {
      expect(parse(text).notices).toEqual([LOWERCASE_NOTICE]);
    },
  );

  it('searches the lowercase operators as words', () => {
    expect(parse('rice or wheat not corn').readAs).toBe('rice AND or AND wheat AND not AND corn');
  });

  it('gives both notices once each, parentheses first', () => {
    expect(parse('rice or (wheat) or not (corn)').notices).toEqual([
      PARENTHESES_NOTICE,
      LOWERCASE_NOTICE,
    ]);
  });

  it('says nothing about ordinary text', () => {
    expect(parse('organic android notes').notices).toEqual([]);
  });
});

describe('characters the upstream refuses', () => {
  it('turns control characters into spaces', () => {
    expect(parse('root\u0000rot\u0085wilt\u001b').readAs).toBe('root AND rot AND wilt');
  });

  it('turns lone surrogates into spaces and keeps paired ones', () => {
    expect(parse('root\ud800rot \udc00𝒳').readAs).toBe('root AND rot AND 𝒳');
  });

  it('turns angle brackets into spaces', () => {
    expect(parse('<i>Oryza</i> sativa').readAs).toBe('i AND Oryza AND /i AND sativa');
  });
});

describe('phrase', () => {
  it('escapes the six characters that are syntax inside quotes, and no other', () => {
    expect(phrase('\\ " * ? ~ : / ( ) [ ] { } + - ! ^ & | <x>')).toBe(
      '"\\\\ \\" \\* \\? \\~ \\: / ( ) [ ] { } + - ! ^ & | <x>"',
    );
  });

  it('escapes the colon of a URL and leaves its slashes', () => {
    expect(phrase('https://orcid.org/0000-0002-1825-0097')).toBe(
      '"https\\://orcid.org/0000-0002-1825-0097"',
    );
  });

  it('replaces control characters and lone surrogates', () => {
    expect(phrase('a\u0000b\ud800c')).toBe('"a b c"');
  });
});

describe('text that tries to become query syntax', () => {
  it.each([
    ['a trailing backslash', 'soil\\', '(f:"soil\\\\")'],
    ['a backslash before the end of a phrase', '"soil\\"', '(f:"soil\\\\")'],
    ['a field prefix', 'title:soil', '(f:"title\\:soil")'],
    ['a wildcard', 'soil*', '(f:"soil\\*")'],
    ['a fuzzy operator', 'soil~2', '(f:"soil\\~2")'],
    ['a closing parenthesis', 'soil) OR (id:x', '(f:"soil" OR f:"id\\:x")'],
    [
      'a phrase that closes the group and adds a range',
      '"soil\\") OR created_date:[1990 TO 2100"',
      '(f:"soil\\\\" OR f:"created_date\\:[1990") AND (f:"2100")',
    ],
  ])('stays text: %s', (_, text, query) => {
    expect(compose(text)).toBe(query);
  });
});

describe('composing a query', () => {
  it('asks for each term in any field, joins groups with AND, and exclusions with AND NOT', () => {
    expect(composeQuery(parse('plant "root rot" OR blight NOT corn'), ['f1', 'f2'])).toBe(
      '(f1:"plant" OR f2:"plant") AND (f1:"root rot" OR f2:"root rot" OR f1:"blight" OR f2:"blight") AND NOT (f1:"corn" OR f2:"corn")',
    );
  });

  it('searches the documented fields of each kind of record', () => {
    expect(TEXT_FIELDS.journals.all).toEqual([
      'index.title',
      'bibjson.keywords',
      'index.classification',
    ]);
    expect(TEXT_FIELDS.articles.all).toEqual([
      'bibjson.title',
      'bibjson.abstract',
      'bibjson.keywords',
    ]);
  });

  it('puts every required term in the title and keeps exclusions over every field', () => {
    expect(textCondition(parse('rice blast NOT wheat'), 'articles', 'query')).toEqual({
      anywhere:
        '(bibjson.title:"rice" OR bibjson.abstract:"rice" OR bibjson.keywords:"rice") AND (bibjson.title:"blast" OR bibjson.abstract:"blast" OR bibjson.keywords:"blast") AND NOT (bibjson.title:"wheat" OR bibjson.abstract:"wheat" OR bibjson.keywords:"wheat")',
      inTitle:
        '(bibjson.title:"rice") AND (bibjson.title:"blast") AND NOT (bibjson.title:"wheat" OR bibjson.abstract:"wheat" OR bibjson.keywords:"wheat")',
      input: 'query',
      titleTerms: '(bibjson.title:"rice") AND (bibjson.title:"blast")',
    });
  });

  it('uses the journal title field for journals', () => {
    expect(textCondition(parse('botany'), 'journals', 'topic')).toMatchObject({
      input: 'topic',
      titleTerms: '(index.title:"botany")',
    });
  });
});
