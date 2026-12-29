/**
 * @fileoverview Folding: which spellings compare equal, and which must not.
 * @module tests/services/journals/title-key.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  containsWords,
  foldText,
  shorterTitleKeys,
  titleKey,
  unbracketedTitleKey,
  withoutSmallWords,
} from '@/services/journals/title-key.js';
import { expectLinear } from '../../helpers/cpu-time.js';

describe('foldText', () => {
  it.each([
    ['case', 'PLoS ONE', 'plos one'],
    ['accents', 'Educación Superior', 'educacion superior'],
    ['letters no accent can be taken from', 'Łódź Straße Æther Øre', 'lodz strasse aether ore'],
    ['a dotted and a dotless i', 'İmgelem ısı', 'imgelem isi'],
    ['punctuation', 'Medicine: Nursing (General), etc.', 'medicine nursing general etc'],
    ['an ampersand', 'Medical&Dental', 'medical and dental'],
    ['spaces', '  a \t b\n', 'a b'],
    ['digits, kept', '16:9 Film', '16 9 film'],
    ['nothing but punctuation', '--- ! ---', ''],
  ])('folds %s', (_, text, folded) => {
    expect(foldText(text)).toBe(folded);
  });

  it('reads a composed and a decomposed accent alike', () => {
    expect(foldText('Me\u0301decine')).toBe(foldText('M\u00e9decine'));
  });

  it.each([
    ['a soft hyphen', 'de Geograf\u00ed\u00ada', 'de geografia'],
    ['a word joiner', 'Fin\u2060ance', 'finance'],
    ['a letter apostrophe', 'комп\u02bcютер', 'комп ютер'],
    ['an okina at the start of a word', 'al-\u02bbul\u016bm', 'al ulum'],
  ])('does not let %s make another word', (_, text, folded) => {
    expect(foldText(text)).toBe(folded);
  });

  it.each([
    ['Japanese voicing marks', 'ガ', 'カ'],
    ['Devanagari vowel signs', 'कि', 'क'],
  ])('keeps %s, which change the letter', (_, one, other) => {
    expect(foldText(one)).not.toBe(foldText(other));
  });
});

describe('titleKey', () => {
  it('drops a leading "the" and no other', () => {
    expect(titleKey('The Owl')).toBe('owl');
    expect(titleKey('THE Bulletin of the Society')).toBe('bulletin of the society');
    expect(titleKey('Theory')).toBe('theory');
  });

  it('reads "&" as "and"', () => {
    expect(titleKey('Law & Medicine')).toBe(titleKey('The Law and Medicine'));
  });

  it('is empty for a title with nothing to compare', () => {
    expect(titleKey(' … ')).toBe('');
  });
});

describe('withoutSmallWords', () => {
  it.each<[language: string, key: string, rest: string]>([
    ['English', 'journal of science in the study of an art', 'journal science study art'],
    [
      'Portuguese',
      'arquivos brasileiros de endocrinologia e metabologia',
      'arquivos brasileiros endocrinologia metabologia',
    ],
    ['Spanish', 'revista de la facultad y el museo', 'revista facultad museo'],
    ['French', 'annales des sciences du sport et les arts', 'annales sciences sport arts'],
    ['German', 'archiv der medizin und die geschichte', 'archiv medizin geschichte'],
    ['Indonesian', 'jurnal ilmu dan teknologi', 'jurnal ilmu teknologi'],
  ])('leaves out those of %s', (_, key, rest) => {
    expect(withoutSmallWords(key)).toBe(rest);
  });

  it.each([
    'acta crystallographica section a',
    'acta crystallographica section e',
    'journal y',
    'of',
    'office island',
    '',
  ])('changes nothing in %j, whose last word always counts', (key) => {
    expect(withoutSmallWords(key)).toBe(key);
  });
});

describe('shorterTitleKeys', () => {
  it.each<[title: string, keys: string[]]>([
    ['Genes', []],
    ['Genes (Basel)', ['genes']],
    ['Genes (Basel, Switzerland)', ['genes basel', 'genes']],
    ['The Genes: Cells / R&D', ['genes cells', 'genes']],
    ['Genes, Cells & Law: Letters', ['genes cells and law']],
    [
      'Genes [print] (Basel (Bern)) = Geni \u2013 A, B',
      [
        'genes print basel bern geni a',
        'genes print basel bern geni',
        'genes print basel bern',
        'genes print',
        'genes',
      ],
    ],
    // Marks with nothing between them leave the same title.
    ['Genes:, / (Basel)', ['genes']],
    ['Genes:', []],
    ['The (Basel)', []],
    ['(Basel)', []],
    ['', []],
  ])('of %j are %j', (title, keys) => {
    expect(shorterTitleKeys(title)).toEqual(keys);
  });

  it('are the keys of what stands in front of a cut, for any title', async () => {
    const piece = fc.constantFrom(
      ...['Genes', 'the', 'The', 'e', 'and', '&', '\u00c9tude', '\ufdfa', '\uff21', '\u0301', '2'],
      ...[
        ' ',
        ' ',
        '  ',
        '(',
        ')',
        '[',
        ']',
        ':',
        '/',
        '=',
        ',',
        '.',
        ' - ',
        '\u2014',
        '\uff08',
        '\uff09',
        '\uff1a',
      ],
    );
    await fc.assert(
      fc.property(fc.array(piece, { maxLength: 24 }), (pieces) => {
        const title = pieces.join('');
        const keys = shorterTitleKeys(title);
        const fronts = new Set(pieces.map((_, i) => titleKey(pieces.slice(0, i).join(''))));
        for (const [i, key] of keys.entries()) {
          expect(key).not.toBe('');
          expect(key.length).toBeLessThan(keys[i - 1]?.length ?? titleKey(title).length);
          expect(titleKey(title).startsWith(key)).toBe(true);
          expect(fronts).toContain(key);
        }
      }),
      { numRuns: 2_000 },
    );
  });
});

describe('containsWords', () => {
  it.each<[contains: string, text: string, found: boolean]>([
    ['educacion superior', 'Revista Cubana de Educación Superior', true],
    ['SUPERIOR educación', 'Revista Cubana de Educación Superior', true],
    ['law & medicine', 'Medicine and Law', true],
    ['nurs', 'Medicine: Nursing', true],
    ['nursing law', 'Medicine: Nursing', false],
    ['medicine', '', false],
  ])('looks for every word of %j in %j', (contains, text, found) => {
    expect(containsWords(contains)(text)).toBe(found);
  });

  it.each(['', '  ', '---'])('lets nothing pass for %j', (contains) => {
    expect(containsWords(contains)('---')).toBe(false);
  });
});

describe('unbracketedTitleKey', () => {
  it.each<[title: string, key: string]>([
    ['Int J Mol Sci (Basel)', 'int j mol sci'],
    ['J Med Internet Res (JMIR)', 'j med internet res'],
    ['Int J Mol Sci (Basel) (Online).', 'int j mol sci'],
    ['Int J Mol Sci [electronic resource](Basel)', 'int j mol sci'],
    ['Int J Mol Sci (Basel (Switzerland))', 'int j mol sci'],
    ['Int J Mol Sci (a (b) (c))', 'int j mol sci'],
    ['Int J Mol Sci\uff08Basel\uff09', 'int j mol sci'],
    ['Int J Mol Sci  \r\n (Basel)', 'int j mol sci'],
    ['The J Med (Basel)', 'j med'],
    ['J. Med. (Basel). (Online).', 'j med'],
    ['Int J Mol Sci: Basel', 'int j mol sci basel'],
    ['Genes (Basel) Reports', 'genes basel reports'],
    ['Genes (Basel', 'genes basel'],
    ['Genes Basel)', 'genes basel'],
    ['Genes (a (b (c)))', 'genes a b c'],
    ['Genes [a [b]]', 'genes a b'],
    ['Genes (Basel)..', 'genes basel'],
    ['The (Basel)', 'the'],
    ['(Basel)', ''],
    ['', ''],
  ])('of %j is %j', (title, key) => {
    expect(unbracketedTitleKey(title)).toBe(key);
  });

  const WORST_CASES: readonly (readonly [name: string, build: (chars: number) => string])[] = [
    ['repeated round openers without a closer', (chars) => '('.repeat(chars)],
    ['repeated square openers without a closer', (chars) => '['.repeat(chars)],
    ['nested round openers', (chars) => '(('.repeat(chars / 2)],
    ['deeply nested round brackets', (chars) => '('.repeat(chars / 2) + ')'.repeat(chars / 2)],
    ['overlapping round prefixes', (chars) => ' (a '.repeat(chars / 4)],
    ['overlapping square prefixes', (chars) => ' [a '.repeat(chars / 4)],
    ['unclosed opener with a long run', (chars) => `(${'a '.repeat(chars / 2)}`],
    ['repeated closers without an opener', (chars) => `a${')'.repeat(chars - 1)}`],
    ['long line ending in a newline', (chars) => `${'(a) '.repeat(chars / 4)}\ny`],
    ['line breaks throughout', (chars) => `a${'  \r\n'.repeat(chars / 4)}(b)`],
  ];

  it.each(WORST_CASES)(
    'unbracketedTitleKey runs in linear time for %s',
    (_, build) => {
      expectLinear((chars) => {
        const text = build(chars);
        return () => unbracketedTitleKey(text);
      });
    },
    0,
  );

  it.each(WORST_CASES)(
    'shorterTitleKeys runs in linear time for %s',
    (_, build) => {
      expectLinear((chars) => {
        const text = build(chars);
        return () => shorterTitleKeys(text);
      });
    },
    0,
  );
});
