/**
 * @fileoverview Folding: which spellings compare equal, and which must not.
 * @module tests/services/journals/title-key.test
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  containsWords,
  foldText,
  shorterTitleKeys,
  titleKey,
  withoutSmallWords,
} from '@/services/journals/title-key.js';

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

  it('are the keys of what stands in front of a cut, for any title', () => {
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
    fc.assert(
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
