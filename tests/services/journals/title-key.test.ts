/**
 * @fileoverview Folding: which spellings compare equal, and which must not.
 * @module tests/services/journals/title-key.test
 */

import { describe, expect, it } from 'vitest';
import { containsWords, foldText, titleKey } from '@/services/journals/title-key.js';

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
