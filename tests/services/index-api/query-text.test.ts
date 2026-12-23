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
const WILDCARD_NOTICE =
  'Wildcards (* and ?) are not supported and were ignored. Join the variants with OR, as in antibiotic OR antibiotics.';
const HYPHEN_NOTICE =
  'A hyphen before a word does not exclude it. Write NOT in capitals instead, as in malaria NOT vivax.';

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

describe('quotes that are not straight', () => {
  it.each([
    ['English', '“sea level” flood'],
    ['German', '„sea level“ flood'],
    ['low and reversed', '„sea level‟ flood'],
    ['Swedish', '”sea level” flood'],
    ['French', '«sea level» flood'],
    ['French, set apart by spaces', '« sea level » flood'],
    ['Danish', '»sea level« flood'],
    ['full-width', '＂sea level＂ flood'],
    ['closed by a straight one', '“sea level" flood'],
    ['closed before a comma', '“sea level”, flood'],
  ])('hold a phrase as straight ones do: %s', (_, text) => {
    expect(parse(text)).toMatchObject({ notices: [], readAs: '"sea level" AND flood' });
  });

  it.each([
    [
      'OR joins whole phrases',
      '“sea level” OR “storm surge” Bangladesh',
      '("sea level" OR "storm surge") AND Bangladesh',
    ],
    ['NOT excludes the whole phrase', 'flood NOT “sea level”', 'flood AND NOT "sea level"'],
    [
      'operators and parentheses inside are text',
      '“rice OR (wheat) and NOT corn” yield',
      '"rice OR (wheat) and NOT corn" AND yield',
    ],
    ['an apostrophe inside is text', '“children’s rights”', '"children’s rights"'],
    ['a quote inside a word is text', '“the צה”ל archive”', '"the צה”ל archive"'],
    ['kinds can be mixed', '“sea level» AND «storm surge”', '"sea level" AND "storm surge"'],
    [
      'the kinds stand beside straight ones',
      '“sea level” OR "storm surge" OR «king tide»',
      '("sea level" OR "storm surge" OR "king tide")',
    ],
    ['an empty pair is dropped', 'flood “” « »', 'flood'],
    ['a pair that a straight one closes leaves the next', '“a b" “c d”', '"a b" AND "c d"'],
  ])('%s', (_, text, readAs) => {
    expect(parse(text)).toMatchObject({ notices: [], readAs });
  });

  it('says that parentheses outside a phrase are ignored', () => {
    expect(parse('(“sea level” OR flood)')).toMatchObject({
      notices: [PARENTHESES_NOTICE],
      readAs: '("sea level" OR flood)',
    });
  });

  it.each([
    ['an opening quote without a partner', '“sea level rise', '“sea AND level AND rise'],
    [
      'an opening quote whose partner is inside a word, before another phrase',
      '“人工智能”教育 “数字化 转型”',
      '“人工智能”教育 AND "数字化 转型"',
    ],
    ['a quote between spaces, before a phrase', '5 ” pipe “root rot”', '5 AND pipe AND "root rot"'],
    ['a closing quote without a partner', 'sea level” rise', 'sea AND level” AND rise'],
    ['a mark of inches', '5” pipe corrosion', '5” AND pipe AND corrosion'],
    ['two marks of inches', '5” and 6” pipes', '5” AND 6” AND pipes'],
    ['a Hebrew acronym', 'צה”ל army', 'צה”ל AND army'],
    ['a Hebrew acronym with a vowel point', 'צַ”ל army” x', 'צַ”ל AND army” AND x'],
    ['quotes inside words', 'soil“root rot”wilt', 'soil“root AND rot”wilt'],
    ['single quotes', '‘sea level’ flood', '‘sea AND level’ AND flood'],
    ['straight single quotes', "'sea level' flood", "'sea AND level' AND flood"],
    ['primes', '″sea level″ ′flood′', '″sea AND level″ AND ′flood′'],
    [
      'curly quotes inside straight ones',
      '"the “new” normal" flood',
      '"the “new” normal" AND flood',
    ],
    ['curly quotes around straight ones', '“the "new" normal”', '"new" AND normal”'],
    ['an unbalanced straight quote', 'soil "root “rot blight” x', 'soil AND "root “rot blight” x"'],
    ['a straight quote that opens a word', '“sea "level”', '“sea AND "level”"'],
    ['a straight mark of inches', '5" pipe corrosion', '5 AND "pipe corrosion"'],
  ])('are punctuation: %s', (_, text, readAs) => {
    expect(parse(text)).toMatchObject({ notices: [], readAs });
  });
});

describe('text that looks the same but is written another way', () => {
  it.each([
    ['decomposed accents', 'e\u0301ducation', '\u00e9ducation'],
    ['decomposed Korean', '\u1112\u1161\u11ab\u1100\u116e\u11a8', '\ud55c\uad6d'],
    ['a soft hyphen', 'fin\u00adance', 'finance'],
    ['a soft hyphen before an accent', 'e\u00ad\u0301tude', '\u00e9tude'],
    ['a word joiner', 'fin\u2060ance', 'finance'],
    ['a zero-width no-break space', 'fin\ufeffance', 'finance'],
    ['zero-width spaces in a word', 'fin\u200b\u200bance', 'finance'],
    ['ligatures', '\ufb01nance o\ufb03ce \ufb06aff', 'finance AND office AND staff'],
    ['an acute accent as an apostrophe', 'O\u00b4Brien', "O'Brien"],
    ['a grave accent as an apostrophe', 'O`Brien', "O'Brien"],
    ['a prime as an apostrophe', 'O\u2032Brien', "O'Brien"],
    ['a reversed quote as an apostrophe', 'O\u201bBrien', "O'Brien"],
    ['a letter apostrophe', 'комп\u02bcютерних', "комп'ютерних"],
    ['a letter apostrophe after a loose accent', 'x\u0301\u02bcy', "x\u0301'y"],
  ])('is read alike: %s', (_, text, readAs) => {
    expect(parse(text).readAs).toBe(readAs);
    expect(parse(`"${text}"`).readAs).toBe(`"${readAs.replaceAll(' AND ', ' ')}"`);
    expect(compose(text)).toBe(
      readAs
        .split(' AND ')
        .map((word) => `(f:"${word}")`)
        .join(' AND '),
    );
  });

  it('is repaired in every part of a query at once', () => {
    const parsed = parse('“l\u00b4e\u0301duca\u00adtion* nationale” NOT \ufb01nance');
    expect(parsed.readAs).toBe('"l\'\u00e9ducation nationale" AND NOT finance');
    expect(parsed.notices).toEqual([WILDCARD_NOTICE]);
  });

  it.each([
    ['a subscript', 'CO\u2082'],
    ['a micro sign', '\u00b5g'],
    ['full-width letters', '\uff26\uff29\uff2e'],
    ['both apostrophes the index folds', "O'Brien d’Afrique"],
    ['an okina, which titles are stored with', 'Hawai\u02bbi'],
    ['a prime after a digit', '5\u2032UTR'],
    ['a grave accent at the edge of a word', '`code`'],
    ['zero-width spaces between Thai words', '\u0e02\u0e49\u0e32\u0e27\u200b\u0e44\u0e17\u0e22'],
    ['the joiners Persian is written with', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'],
  ])('is sent as given: %s', (_, text) => {
    expect(parse(text).readAs).toBe(text.replaceAll(' ', ' AND '));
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

  it.each([
    ['antibiotic*', 'antibiotic'],
    ['*omics', 'omics'],
    ['colo*r', '"colo r"'],
    ['wo*men', '"wo men"'],
    ['wom?n', '"wom n"'],
    ['WOM?N', '"WOM N"'],
    ['behavio??r', '"behavio r"'],
    ['antibiot*?', 'antibiot'],
    ['(antibiotic*), soil', 'antibiotic AND soil'],
    ['антибиотик*', 'антибиотик'],
    ['*innovation', 'innovation'],
    ['infér*ieur', '"infér ieur"'],
    ['"antibiotic* resistance"', '"antibiotic resistance"'],
    ['"wom?n leader"', '"wom n leader"'],
    ['soil the*', 'soil'],
    ['soil NOT antibiotic*', 'soil AND NOT antibiotic'],
    ['nurs* OR wom?n', '(nurs OR "wom n")'],
  ])('says that a wildcard is ignored, once, and reads the text without it: %s', (text, readAs) => {
    const parsed = parse(text);
    expect(parsed.readAs).toBe(readAs);
    expect(parsed.notices.filter((notice) => notice === WILDCARD_NOTICE)).toHaveLength(1);
  });

  it.each([
    'does coffee cause cancer?',
    'what works? evidence',
    '"what works? evidence"',
    'effective?A review',
    'C*-algebra',
    'soil*-based',
    'HLA-B*27',
    'TPMT*3A',
    'CYP2C19*2',
    'Lehrer*innenbildung',
    'Forscher*in',
    'LEHRER*INNEN',
    '"soil * rot"',
    '¿Qué es?',
    '何?何',
  ])('takes no mark for a wildcard in %s', (text) => {
    const parsed = parse(text);
    expect(parsed.readAs).toBe(text.startsWith('"') ? text : text.replaceAll(' ', ' AND '));
    expect(parsed.notices).toEqual([]);
  });

  it.each(['* soil', 'soil ?', 'soil A*', 'soil ***'])('drops a lone mark: %s', (text) => {
    expect(parse(text)).toMatchObject({ notices: [], readAs: 'soil' });
  });

  it.each([
    ['malaria -vivax', 'malaria AND -vivax'],
    ['"cerebral malaria" -vivax', '"cerebral malaria" AND -vivax'],
    ['malaria OR -vivax -ovale', '(malaria OR -vivax) AND -ovale'],
    ['malaria -"plasmodium vivax"', 'malaria AND "plasmodium vivax"'],
    ['malaria -“plasmodium vivax”', 'malaria AND "plasmodium vivax"'],
    ['β -catenin', 'β AND -catenin'],
  ])('says that a hyphen excludes nothing, and searches as before: %s', (text, readAs) => {
    expect(parse(text)).toMatchObject({ excluded: [], notices: [HYPHEN_NOTICE], readAs });
  });

  it.each([
    'malaria - vivax',
    'malaria --vivax',
    'malaria anti-vivax',
    'malaria pre-"vivax"',
    'malaria - "vivax"',
    'malaria -20',
    'malaria -in',
    '-vivax malaria',
    '-"vivax" malaria',
    '"malaria -vivax"',
    'malaria NOT -vivax',
    'malaria NOT -"vivax"',
  ])('says nothing of the hyphen in %s', (text) => {
    expect(parse(text).notices).toEqual([]);
  });

  it('gives all four in one order', () => {
    expect(parse('malaria -vivax wom?n or (soil)').notices).toEqual([
      PARENTHESES_NOTICE,
      LOWERCASE_NOTICE,
      WILDCARD_NOTICE,
      HYPHEN_NOTICE,
    ]);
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

  it('leaves every other character as it is, since a DOI matches only as deposited', () => {
    const doi = '10.5555/e\u0301-\ufb01-a\u00adb*';
    expect(phrase(doi)).toBe('"10.5555/e\u0301-\ufb01-a\u00adb\\*"');
  });
});

describe('text that tries to become query syntax', () => {
  it.each([
    ['a trailing backslash', 'soil\\', '(f:"soil\\\\")'],
    ['a backslash before the end of a phrase', '"soil\\"', '(f:"soil\\\\")'],
    ['a field prefix', 'title:soil', '(f:"title\\:soil")'],
    ['a wildcard, which is dropped', 'soil*', '(f:"soil")'],
    ['marks that are no wildcards', 'C*-algebra? A*2', '(f:"C\\*-algebra\\?") AND (f:"A\\*2")'],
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
