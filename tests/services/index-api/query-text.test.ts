/**
 * @fileoverview How caller text is read, and the queries it becomes.
 * @module tests/services/index-api/query-text.test
 */

import { describe, expect, it } from 'vitest';
import {
  composeQuery,
  composeQueryClause,
  type ParsedQuery,
  parseQueryText,
  phrase,
  TEXT_FIELDS,
  textCondition,
} from '@/services/index-api/query-text.js';
import { expectLinear } from '../../helpers/cpu-time.js';

const PARENTHESES_NOTICE =
  'Parentheses are ignored. See query_read_as for how the words were combined.';
const LOWERCASE_NOTICE =
  'Lowercase or and not are searched as ordinary words. Write OR or NOT in capitals to combine terms.';
const WILDCARD_NOTICE =
  'Wildcards (* and ?) are not supported and were ignored. Join the variants with OR, as in antibiotic OR antibiotics.';
const HYPHEN_NOTICE =
  'A hyphen before a word does not exclude it. Write NOT in capitals instead, as in malaria NOT vivax.';
const FIELD_TAG_NOTICE =
  "Field tags such as ti: and [tiab] are not supported and were searched as words. Remove them and use the tool's separate filter inputs instead.";
const PROXIMITY_NOTICE =
  'Proximity and fuzzy operators such as NEAR/3 and ~3 are not supported and were searched as words. Put the words next to each other, or in quotes for an exact phrase.';
const ANDNOT_NOTICE =
  'ANDNOT is not supported and was searched as a word. Write NOT in capitals instead, as in malaria NOT vivax.';
const PIPE_OR_NOTICE =
  '| and || are not supported and were ignored, so the words were joined with AND. Write OR in capitals instead.';
const OTHER_WILDCARD_NOTICE =
  '$ and # are not supported as wildcards. Join the variants with OR, as in nurse OR nursing.';
const CAPITAL_A_NOTICE =
  'An unquoted A is ignored as a common word. Put it in a quoted phrase to search for it, as in "hepatitis A".';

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

  it.each(['* soil', 'soil ?', 'soil a*', 'soil ***'])('drops a lone mark: %s', (text) => {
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

  describe('and/or operator (#31)', () => {
    it.each([
      ['lowercase', 'depression and/or anxiety', '(depression OR anxiety)'],
      ['uppercase', 'depression AND/OR anxiety', '(depression OR anxiety)'],
      ['mixed case', 'depression And/Or anxiety', '(depression OR anxiety)'],
      ['chained', 'malaria and/or dengue and/or zika', '(malaria OR dengue OR zika)'],
      [
        'after NOT',
        'malaria NOT depression and/or anxiety',
        'malaria AND NOT (depression OR anxiety)',
      ],
      ['before NOT', 'depression and/or NOT anxiety', 'depression AND NOT anxiety'],
      ['leading', 'and/or anxiety', 'anxiety'],
      ['trailing', 'depression and/or', 'depression'],
      ['doubled', 'depression and/or and/or anxiety', '(depression OR anxiety)'],
      ['across a function word', 'malaria and/or the gambia', '(malaria OR gambia)'],
      ['quoted alone', '"and/or" anxiety', '"and/or" AND anxiety'],
      ['quoted in phrase', '"depression and/or anxiety"', '"depression and/or anxiety"'],
    ])('%s: %s', (_, text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [], readAs });
    });

    it('returns undefined when and/or stands alone', () => {
      expect(parseQueryText('and/or')).toBeUndefined();
      expect(parseQueryText('AND/OR')).toBeUndefined();
    });

    it('keeps unquoted and/or literal when literalAndOr is true', () => {
      expect(parseQueryText('depression and/or anxiety', { literalAndOr: true })).toMatchObject({
        notices: [],
        readAs: 'depression AND and/or AND anxiety',
      });
      expect(parseQueryText('and/or', { literalAndOr: true })).toMatchObject({
        notices: [],
        readAs: 'and/or',
      });
      expect(parseQueryText('A and/or B', { literalAndOr: true })).toMatchObject({
        notices: [],
        readAs: 'and/or AND B',
      });
    });
  });

  describe('dropped capital A notice (#25)', () => {
    it.each([
      ['influenza A OR B', '(influenza OR B)'],
      ['hepatitis A vaccine', 'hepatitis AND vaccine'],
      ['vitamin A', 'vitamin'],
      ['group A streptococcus', 'group AND streptococcus'],
      ['hepatitis A, vaccine', 'hepatitis AND vaccine'],
      ['the A team', 'team'],
      ['B OR A', 'B'],
      ['A OR B', 'B'],
      ['A and/or B', 'B'],
      ['soil A*', 'soil'],
      ['vitamin A and hepatitis A', 'vitamin AND hepatitis'],
      ['Hepatitis A: a review', 'Hepatitis AND review'],
      ['Vitamin A - a review', 'Vitamin AND review'],
      ['Section A. B', 'Section AND B'],
      ['Model A: A review', 'Model AND review'],
      ['Study: A OR B', '(Study: OR B)'],
      ['Study: A and/or B', '(Study: OR B)'],
      ['Study: A NOT B', 'Study: AND NOT B'],
      ['Study: A AND B', 'Study: AND B'],
      ['Study: A', 'Study:'],
      ['Series - A', 'Series'],
      ['Vitamins: A and E', 'Vitamins: AND E'],
      ['Vitamins: A to E', 'Vitamins: AND E'],
      ['Series: A - B', 'Series: AND B'],
      ['Hepatitis B / A', 'Hepatitis AND B'],
      ['Hepatitis B / A study', 'Hepatitis AND B AND study'],
      [
        'Egyptian Academic Journal of Biological Sciences. A, Entomology',
        'Egyptian AND Academic AND Journal AND Biological AND Sciences. AND Entomology',
      ],
      ['vitamin A.', 'vitamin'],
      ['Study: A. B', 'Study: AND B'],
      ['Study: A* review', 'Study: AND review'],
      ['Study: A ""', 'Study:'],
      ['Study: A A review', 'Study: AND review'],
      ['Part 1: A review: A', 'Part AND 1: AND review:'],
    ])('emits capital-A notice once for %s', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [CAPITAL_A_NOTICE], readAs });
    });

    it.each([
      ['A | B', 'B'],
      ['A || B hepatitis', 'B AND hepatitis'],
      ['Study: A | B', 'Study: AND B'],
      ['Study: A || B', 'Study: AND B'],
    ])('emits pipe-OR and capital-A notices for capital A before pipe in %s', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [PIPE_OR_NOTICE, CAPITAL_A_NOTICE], readAs });
    });

    it.each([
      ['Vitamin (A, D₃ and E)', 'Vitamin AND D₃ AND E'],
      ['Vitamin (A)', 'Vitamin'],
      [
        'An-Najah University Journal for Research - A (Natural Sciences)',
        'An-Najah AND University AND Journal AND Research AND Natural AND Sciences',
      ],
      ['Title (2025) A review', 'Title AND 2025 AND review'],
      ['Study: A (review)', 'Study: AND review'],
    ])(
      'emits parentheses and capital-A notices when capital A is not a clause opener in %s',
      (text, readAs) => {
        expect(parse(text)).toMatchObject({
          notices: [PARENTHESES_NOTICE, CAPITAL_A_NOTICE],
          readAs,
        });
      },
    );

    it('emits only pipe-OR notice for leading capital A followed by a word then pipe', () => {
      expect(parse('A study | B')).toMatchObject({
        notices: [PIPE_OR_NOTICE],
        readAs: 'study AND B',
      });
    });

    it.each([
      ['A study of malaria', 'study AND malaria'],
      ['A Study of Malaria', 'Study AND Malaria'],
      ['hepatitis a vaccine', 'hepatitis AND vaccine'],
      ['"hepatitis A" vaccine', '"hepatitis A" AND vaccine'],
      [
        'Microplastics in the marine environment: A review',
        'Microplastics AND marine AND environment: AND review',
      ],
      ['"Quote": A review', '"Quote" AND review'],
      ['Title? A study', 'Title? AND study'],
      ['Title. A review', 'Title. AND review'],
      ['Title! A review', 'Title! AND review'],
      ['Title; A systematic review', 'Title; AND systematic AND review'],
      ['Title： A review', 'Title： AND review'],
      ['Title？ A study', 'Title？ AND study'],
      ['Title！ A review', 'Title！ AND review'],
      ['Title； A review', 'Title； AND review'],
      ['Title - A review', 'Title AND review'],
      ['Title – A review', 'Title AND review'],
      ['Title — A review', 'Title AND review'],
      ['Students– A Comparative Study', 'Students– AND Comparative AND Study'],
      ['Challenges— A Narrative Review', 'Challenges— AND Narrative AND Review'],
      [
        'Per Linguam : A Journal of Language Learning',
        'Per AND Linguam AND Journal AND Language AND Learning',
      ],
      ['Title: A "novel" study', 'Title: AND "novel" AND study'],
      [
        'Visegrad Group: A “counterweight” within EU system',
        'Visegrad AND Group: AND "counterweight" AND within AND EU AND system',
      ],
      ['Part 1: A review: A study', 'Part AND 1: AND review: AND study'],
      ['Ti:sapphire laser: A review', 'Ti:sapphire AND laser: AND review'],
      ['Title: A near miss', 'Title: AND near AND miss'],
      ['Title: A Ti:sapphire laser', 'Title: AND Ti:sapphire AND laser'],
      ['Title: A not-for-profit review', 'Title: AND not-for-profit AND review'],
    ])('emits no capital-A notice for %s', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [], readAs });
    });

    it.each([
      ['Title (2025): A review', 'Title AND 2025 AND review'],
      ['Title (A comparative study)', 'Title AND comparative AND study'],
      ['Title: (A review)', 'Title: AND review'],
    ])('emits only parentheses notice for clause-opening capital A in %s', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [PARENTHESES_NOTICE], readAs });
    });

    it('returns undefined for A alone', () => {
      expect(parseQueryText('A')).toBeUndefined();
    });

    it.each<[string, string[]]>([
      ['Study: A or B', [LOWERCASE_NOTICE, CAPITAL_A_NOTICE]],
      ['Vitamin: A or D', [LOWERCASE_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A not B', [LOWERCASE_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A ANDNOT B', [ANDNOT_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A NEAR B', [PROXIMITY_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A NEAR/3 B', [PROXIMITY_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A W/2 B', [PROXIMITY_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A PRE/2 B', [PROXIMITY_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A ADJ/2 B', [PROXIMITY_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A ADJ2 B', [PROXIMITY_NOTICE, CAPITAL_A_NOTICE]],
      ['Study: A ti:malaria', [FIELD_TAG_NOTICE, CAPITAL_A_NOTICE]],
    ])('keeps capital-A notice before operator-like token in %s', (text, notices) => {
      expect(parse(text).notices).toEqual(notices);
    });

    it('keeps capital-A notice before literal and/or when literalAndOr is true', () => {
      expect(parseQueryText('Group: A and/or B', { literalAndOr: true })?.notices).toEqual([
        CAPITAL_A_NOTICE,
      ]);
    });
  });

  describe('unsupported search syntax notices (#21)', () => {
    it.each([
      ['ti:malaria', 'ti:malaria'],
      ['TI:malaria', 'TI:malaria'],
      ['title:malaria', 'title:malaria'],
      ['Title:malaria', 'Title:malaria'],
      ['Author:Smith', 'Author:Smith'],
      ['Tiab:malaria', 'Tiab:malaria'],
      ['au:smith', 'au:smith'],
      ['AU:smith', 'AU:smith'],
      ['pt:review', 'pt:review'],
      ['PT:review', 'PT:review'],
      ['ti:"malaria"', 'ti: AND "malaria"'],
      ['TI:"malaria"', 'TI: AND "malaria"'],
      ['ti:“malaria”', 'ti: AND "malaria"'],
      ['bibjson.title:malaria', 'bibjson.title:malaria'],
      ['Bibjson.Title:malaria', 'Bibjson.Title:malaria'],
      ['index.title:"malaria"', 'index.title: AND "malaria"'],
      ['INDEX.TITLE:"malaria"', 'INDEX.TITLE: AND "malaria"'],
      ['TS=malaria', 'TS=malaria'],
      ['TI="malaria"', 'TI= AND "malaria"'],
      ['ALL=covid', 'ALL=covid'],
      ['malaria[tiab]', 'malaria[tiab]'],
      ['"malaria"[MeSH Terms]', '"malaria" AND [MeSH AND Terms]'],
      ['“malaria”[MeSH Terms]', '"malaria" AND [MeSH AND Terms]'],
      ['malaria[Title/Abstract]', 'malaria[Title/Abstract]'],
      ['malaria[MeSH:noexp]', 'malaria[MeSH:noexp]'],
    ])('flags field tags in %s without changing readAs', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [FIELD_TAG_NOTICE], readAs });
    });

    it('emits both parentheses and field-tag notices for Scopus function tags and parenthesized tags', () => {
      expect(parse('TITLE-ABS-KEY(malaria)')).toMatchObject({
        notices: [PARENTHESES_NOTICE, FIELD_TAG_NOTICE],
        readAs: 'TITLE-ABS-KEY AND malaria',
      });
      expect(parse('(malaria OR dengue)[tiab]')).toMatchObject({
        notices: [PARENTHESES_NOTICE, FIELD_TAG_NOTICE],
        readAs: '(malaria OR dengue) AND [tiab]',
      });
      expect(parse('TS=(malaria OR dengue)')).toMatchObject({
        notices: [PARENTHESES_NOTICE, FIELD_TAG_NOTICE],
        readAs: 'TS= AND (malaria OR dengue)',
      });
      expect(parse('ti:(malaria)')).toMatchObject({
        notices: [PARENTHESES_NOTICE, FIELD_TAG_NOTICE],
        readAs: 'ti: AND malaria',
      });
      expect(parse('TI:(malaria)')).toMatchObject({
        notices: [PARENTHESES_NOTICE, FIELD_TAG_NOTICE],
        readAs: 'TI: AND malaria',
      });
    });

    it.each([
      ['Ti:sapphire laser', 'Ti:sapphire AND laser'],
      ['Au:Ag nanoparticles', 'Au:Ag AND nanoparticles'],
      ['Pt:Ru catalyst', 'Pt:Ru AND catalyst'],
      ['Ta:N thin film', 'Ta:N AND thin AND film'],
      ['Ab:Ag complex', 'Ab:Ag AND complex'],
      ['De:novo assembly', 'De:novo AND assembly'],
      ['Ti:"sapphire"', 'Ti: AND "sapphire"'],
      ['tI:sapphire laser', 'tI:sapphire AND laser'],
    ])('emits no field-tag notice for mixed-case two-letter prefix in %s', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [], readAs });
    });

    it('emits only parentheses notice for mixed-case two-letter prefix before (', () => {
      expect(parse('Ti:(sapphire)')).toMatchObject({
        notices: [PARENTHESES_NOTICE],
        readAs: 'Ti: AND sapphire',
      });
    });

    it.each([
      'ti',
      'ab',
      'au',
      'kw',
      'su',
      'de',
      'tx',
      'so',
      'jn',
      'ta',
      'ts',
      'ak',
      'kp',
      'mh',
      'sh',
      'pt',
      'tw',
    ])('restricts two-letter field prefix %s: to all-lowercase or all-uppercase', (tag) => {
      const [first = '', second = ''] = tag;
      const upper = tag.toUpperCase();
      const titleCase = `${first.toUpperCase()}${second}`;
      const invertCase = `${first}${second.toUpperCase()}`;
      expect(parse(`${tag}:malaria`).notices).toEqual([FIELD_TAG_NOTICE]);
      expect(parse(`${upper}:malaria`).notices).toEqual([FIELD_TAG_NOTICE]);
      expect(parse(`${titleCase}:malaria`).notices).toEqual([]);
      expect(parse(`${invertCase}:malaria`).notices).toEqual([]);
    });

    it.each([
      ['nurse NEAR/3 burnout', 'nurse AND NEAR/3 AND burnout'],
      ['nurse W/5 burnout', 'nurse AND W/5 AND burnout'],
      ['nurse PRE/3 burnout', 'nurse AND PRE/3 AND burnout'],
      ['nurse ADJ3 burnout', 'nurse AND ADJ3 AND burnout'],
      ['nurse ADJ/3 burnout', 'nurse AND ADJ/3 AND burnout'],
      ['nurse NEAR burnout', 'nurse AND NEAR AND burnout'],
      ['"nurse burnout"~3', '"nurse burnout" AND ~3'],
      ['“nurse burnout”~3', '"nurse burnout" AND ~3'],
      ['malaria~2', 'malaria~2'],
      ['malaria~', 'malaria~'],
    ])('flags proximity and fuzzy syntax in %s without changing readAs', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [PROXIMITY_NOTICE], readAs });
    });

    it('flags ANDNOT without changing readAs', () => {
      expect(parse('malaria ANDNOT vivax')).toMatchObject({
        notices: [ANDNOT_NOTICE],
        readAs: 'malaria AND ANDNOT AND vivax',
      });
    });

    it.each([
      ['malaria || dengue', 'malaria AND dengue'],
      ['malaria | dengue', 'malaria AND dengue'],
      ['"malaria" || "dengue"', '"malaria" AND "dengue"'],
    ])('flags pipe OR in %s without changing readAs', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [PIPE_OR_NOTICE], readAs });
    });

    it.each([
      ['nurs$', 'nurs$'],
      ['vaccin$', 'vaccin$'],
      ['NURS$', 'NURS$'],
      ['bio$', 'bio$'],
      ['behavio$r', 'behavio$r'],
      ['USD$a', 'USD$a'],
      ['USD$$', 'USD$$'],
      ['wom#n', 'wom#n'],
    ])('flags $ and # wildcards in %s without changing readAs', (text, readAs) => {
      expect(parse(text)).toMatchObject({ notices: [OTHER_WILDCARD_NOTICE], readAs });
    });

    it.each([
      '"ti:malaria"',
      '“ti:malaria”',
      '"malaria[tiab]"',
      '“malaria[tiab]”',
      '"TITLE-ABS-KEY(malaria)"',
      '"nurse NEAR/3 burnout"',
      '"malaria~2"',
      '"malaria ANDNOT vivax"',
      '"malaria || dengue"',
      '"nurs$ wom#n"',
      '“nurs$ wom#n”',
    ])('emits no notice inside quotes for %s', (text) => {
      expect(parse(text).notices).toEqual([]);
    });

    it.each([
      'Malaria: a review',
      'title: a review',
      'C#',
      '#MeToo',
      '$5 a day',
      'US$50',
      'cost in USD$ per patient',
      'CAD$',
      'AUD$',
      'EUR$',
      'NZD$',
      'HKD$',
      'cost in USD$, per patient',
      '$alpha$',
      '3-W/5-kg',
      'Near East',
      'NEAR East',
      'burnout NEAR',
      'https://example.org/foo',
      'doi:10.3390/bios13060619',
      '1:2 ratio',
      'CO2:O2',
      'DNA:RNA',
      'p=0.05',
      'OR=1.5',
      '~3 mg',
      '"nurse burnout" ~3',
      '10~20',
      'soil N2 fixation',
      'N95 respirator',
      'cancer N2 stage',
      'table [1]',
      '[Fe-S]',
      'malaria [tiab]',
      '| malaria',
      'malaria |',
      'depression and/or anxiety',
    ])('emits no notice on ordinary text %s', (text) => {
      expect(parse(text).notices).toEqual([]);
    });

    it('emits all notices once each in fixed order', () => {
      const parsed = parse(
        '(ti:malaria) or -vivax wom?n ti:dengue nurse NEAR/3 burnout malaria~2 ANDNOT pipe || dengue nurs$ wom#n vitamin A hepatitis A',
      );
      expect(parsed.notices).toEqual([
        PARENTHESES_NOTICE,
        LOWERCASE_NOTICE,
        WILDCARD_NOTICE,
        HYPHEN_NOTICE,
        FIELD_TAG_NOTICE,
        PROXIMITY_NOTICE,
        ANDNOT_NOTICE,
        PIPE_OR_NOTICE,
        OTHER_WILDCARD_NOTICE,
        CAPITAL_A_NOTICE,
      ]);
    });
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

  describe('spelling expansion in text queries (#30)', () => {
    it('expands apostrophes on bibjson.keywords only for journals and populates asGiven', () => {
      const straight = textCondition(parse("women's"), 'journals', 'query');
      const curly = textCondition(parse('women’s'), 'journals', 'query');
      expect(straight.anywhere).toBe(
        `(index.title:"women's" OR bibjson.keywords:"women's" OR bibjson.keywords:"women’s" OR index.classification:"women's")`,
      );
      expect(curly.anywhere).toBe(
        `(index.title:"women’s" OR bibjson.keywords:"women’s" OR bibjson.keywords:"women's" OR index.classification:"women’s")`,
      );
      expect(straight.titleTerms).toBe(`(index.title:"women's")`);
      expect(straight.asGiven).toEqual({
        anywhere: `(index.title:"women's" OR bibjson.keywords:"women's" OR index.classification:"women's")`,
        inTitle: `(index.title:"women's")`,
        input: 'query',
        titleTerms: `(index.title:"women's")`,
      });
    });

    it('expands apostrophes on bibjson.keywords only for articles', () => {
      const cond = textCondition(parse("women's"), 'articles', 'query');
      expect(cond.anywhere).toBe(
        `(bibjson.title:"women's" OR bibjson.abstract:"women's" OR bibjson.keywords:"women's" OR bibjson.keywords:"women’s")`,
      );
      expect(cond.titleTerms).toBe(`(bibjson.title:"women's")`);
      expect(cond.asGiven?.anywhere).toBe(
        `(bibjson.title:"women's" OR bibjson.abstract:"women's" OR bibjson.keywords:"women's")`,
      );
    });

    it('expands conjunctions across all fields, titleTerms, and NOT exclusions', () => {
      const cond = textCondition(
        parse('"research & development" NOT "health and care"'),
        'articles',
        'query',
      );
      expect(cond.titleTerms).toBe(
        '(bibjson.title:"research & development" OR bibjson.title:"research and development" OR bibjson.title:"research &amp; development")',
      );
      expect(cond.inTitle).toContain(
        'NOT (bibjson.title:"health and care" OR bibjson.title:"health & care" OR bibjson.title:"health &amp; care"',
      );
      expect(cond.asGiven).toEqual({
        anywhere:
          '(bibjson.title:"research & development" OR bibjson.abstract:"research & development" OR bibjson.keywords:"research & development") AND NOT (bibjson.title:"health and care" OR bibjson.abstract:"health and care" OR bibjson.keywords:"health and care")',
        inTitle:
          '(bibjson.title:"research & development") AND NOT (bibjson.title:"health and care" OR bibjson.abstract:"health and care" OR bibjson.keywords:"health and care")',
        input: 'query',
        titleTerms: '(bibjson.title:"research & development")',
      });
    });

    it('expands R&D across conjunction forms without duplicating R & D', () => {
      expect(composeQuery(parse('R&D'), ['bibjson.title'])).toBe(
        '(bibjson.title:"R&D" OR bibjson.title:"R and D" OR bibjson.title:"R &amp; D")',
      );
    });

    it('omits asGiven when no term expanded', () => {
      const plain = textCondition(parse('malaria and dengue'), 'articles', 'query');
      expect('asGiven' in plain).toBe(false);
      const okina = textCondition(parse('Hawai\u02bbi'), 'articles', 'query');
      expect('asGiven' in okina).toBe(false);
      const bothGiven = textCondition(parse("women's OR women’s"), 'journals', 'query');
      expect('asGiven' in bothGiven).toBe(false);
    });

    it('preserves left-curly and fullwidth apostrophes on keywords while adding straight and curly', () => {
      expect(composeQuery(parse('women‘s'), ['bibjson.keywords'])).toBe(
        `(bibjson.keywords:"women‘s" OR bibjson.keywords:"women's" OR bibjson.keywords:"women’s")`,
      );
      expect(composeQuery(parse('women＇s'), ['bibjson.keywords'])).toBe(
        `(bibjson.keywords:"women＇s" OR bibjson.keywords:"women's" OR bibjson.keywords:"women’s")`,
      );
    });

    it('expands combined apostrophe and conjunction terms with 3 forms on title and 6 on keywords', () => {
      const cond = textCondition(parse('"women\'s & health"'), 'articles', 'query');
      expect(cond.titleTerms).toBe(
        `(bibjson.title:"women's & health" OR bibjson.title:"women's and health" OR bibjson.title:"women's &amp; health")`,
      );
      expect(cond.anywhere).toContain('bibjson.keywords:"women’s & health"');
      expect(cond.anywhere).toContain('bibjson.keywords:"women’s and health"');
      expect(cond.anywhere).toContain('bibjson.keywords:"women’s &amp; health"');
      expect(cond.anywhere).not.toContain('bibjson.title:"women’s');
      expect(cond.asGiven?.anywhere).toBe(
        `(bibjson.title:"women's & health" OR bibjson.abstract:"women's & health" OR bibjson.keywords:"women's & health")`,
      );
    });

    it('builds QueryClause with asGiven via composeQueryClause for title', () => {
      const expanded = composeQueryClause(
        parse('"research & development"'),
        [TEXT_FIELDS.articles.title],
        'title',
      );
      expect(expanded).toEqual({
        asGiven: '(bibjson.title:"research & development")',
        clause:
          '(bibjson.title:"research & development" OR bibjson.title:"research and development" OR bibjson.title:"research &amp; development")',
        input: 'title',
      });

      const unexpanded = composeQueryClause(
        parse("women's"),
        [TEXT_FIELDS.articles.title],
        'title',
      );
      expect(unexpanded).toEqual({
        clause: `(bibjson.title:"women's")`,
        input: 'title',
      });
      expect('asGiven' in unexpanded).toBe(false);
    });

    it('combines new syntax notices, capital A, and/or, and spelling expansion cleanly', () => {
      const parsed = parse('ti:hepatitis A and/or "women\'s & care"');
      expect(parsed.readAs).toBe('(ti:hepatitis OR "women\'s & care")');
      expect(parsed.notices).toEqual([FIELD_TAG_NOTICE, CAPITAL_A_NOTICE]);
      const cond = textCondition(parsed, 'articles', 'query');
      expect(cond.anywhere).toContain('bibjson.keywords:"women’s and care"');
      expect(cond.asGiven?.anywhere).not.toContain('women’s');
    });
  });

  describe('the time it takes', () => {
    it.each<[name: string, build: (chars: number) => string]>([
      ['unclosed brackets', (chars) => 'a['.repeat(Math.ceil(chars / 2))],
      ['repeated field prefixes', (chars) => 'ti:'.repeat(Math.ceil(chars / 3))],
      ['repeated mixed-case field prefixes', (chars) => 'Ti:'.repeat(Math.ceil(chars / 3))],
      ['repeated WoS equals', (chars) => 'TS='.repeat(Math.ceil(chars / 3))],
      [
        'repeated clause-opening capital A runs',
        (chars) => 'x: A ; A — A (A '.repeat(Math.ceil(chars / 16)),
      ],
      [
        'long clause-opening punctuation run before capital A',
        (chars) => `${':;—('.repeat(Math.ceil(chars / 4))} A x`,
      ],
      ['long word ending in tilde', (chars) => `${'a'.repeat(chars)}~2`],
      ['long word with interior punctuation', (chars) => `a${'!'.repeat(chars)}a`],
      ['repeated dollar signs', (chars) => 'a$'.repeat(Math.ceil(chars / 2))],
      ['repeated hash signs', (chars) => 'a#'.repeat(Math.ceil(chars / 2))],
      ['repeated pipes', (chars) => 'a | '.repeat(Math.ceil(chars / 4))],
      ['repeated apostrophe words', (chars) => "women's ".repeat(Math.ceil(chars / 8))],
      ['repeated conjunction phrases', (chars) => '"a & b" '.repeat(Math.ceil(chars / 8))],
      ['long line ending in a break', (chars) => `${'§1 x'.repeat(Math.ceil(chars / 4))}\ny`],
      ['line breaks throughout', (chars) => `a${'  \r\n'.repeat(Math.ceil(chars / 4))}b`],
    ])(
      'grows linearly for %s',
      (_, build) => {
        expectLinear((chars) => {
          const text = build(chars);
          return () => {
            const parsed = parseQueryText(text);
            if (parsed) composeQuery(parsed, TEXT_FIELDS.articles.all);
          };
        });
      },
      0,
    );
  });
});
