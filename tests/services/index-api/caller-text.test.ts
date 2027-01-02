/**
 * @fileoverview Repairs to caller text: what is changed, what has to stay, and
 * which marks count as wildcards. How a query shows them is tested with the
 * parser.
 * @module tests/services/index-api/caller-text.test
 */

import { describe, expect, it } from 'vitest';
import {
  dropWildcards,
  repairText,
  repairWords,
  withoutInvisible,
} from '@/services/index-api/caller-text.js';

describe('repairText', () => {
  it.each([
    ['composes accents', 'Universite\u0301 de Montre\u0301al', 'Universit\u00e9 de Montr\u00e9al'],
    ['writes ligatures as letters', 'Scienti\ufb01c', 'Scientific'],
    [
      'writes each ligature with its own letters',
      '\ufb00|\ufb01|\ufb02|\ufb03|\ufb04|\ufb05|\ufb06',
      'ff|fi|fl|ffi|ffl|st|st',
    ],
    ['removes what shows nothing', 'Insti\u00adtu\u2060to\ufeff', 'Instituto'],
    ['removes a zero-width space between letters', 'Insti\u200btuto', 'Instituto'],
    ['composes an accent that stood behind a hidden character', 'e\u00ad\u0301', '\u00e9'],
    [
      'rewrites mathematical increment ∆ to Greek Δ',
      '\u2206 \u2206A \u2206G \u2206F508',
      '\u0394 \u0394A \u0394G \u0394F508',
    ],
  ])('%s', (_, text, repaired) => {
    expect(repairText(text)).toBe(repaired);
  });

  it.each([
    ['apostrophes, whose spellings are searched side by side', "King\u00b4s d'\u2019`\u02bc"],
    ['compatibility characters', 'CO\u2082 \u00b5g \uff21 \u2460'],
    ['joiners', '\u0645\u06cc\u200c\u062e \u0915\u094d\u200d\u0937'],
    ['a zero-width space after a Khmer word', '\u1781\u17d2\u1798\u17c2\u179a\u200babc'],
    ['a zero-width space before a Thai word', 'abc\u200b\u0e44\u0e17\u0e22'],
    ['punctuation, case, and space', '  A&M, (x)  Y.\t'],
    ['Greek capital delta Δ', '\u0394 \u0394G \u0394T \u0394A'],
  ])('leaves %s', (_, text) => {
    expect(repairText(text)).toBe(text);
  });
});

describe('repairWords', () => {
  it('writes a mark between two letters as an apostrophe, and no other', () => {
    expect(repairWords('O\u00b4Brien O`Neil l\u2032eau d\u201bor п\u02bcять')).toBe(
      "O'Brien O'Neil l'eau d'or п'ять",
    );
    const others = '5\u2032 `x` \u00b4a a\u00b4 \u02bb a\u02bbb d’or d‘or';
    expect(repairWords(others)).toBe(others);
    expect(repairWords('\u2206F508 O\u00b4Brien')).toBe("\u0394F508 O'Brien");
  });
});

describe('withoutInvisible', () => {
  it('changes nothing else', () => {
    expect(withoutInvisible('e\u0301\ufb01\u00ad\u00b4s')).toBe('e\u0301\ufb01\u00b4s');
  });
});

describe('dropWildcards', () => {
  it.each([
    ['garc*', 'garc'],
    ['*berg', 'berg'],
    ['smith*, j*', 'smith, j*'],
    ['Univ* of Wash*ton', 'Univ of Wash ton'],
    ['Hernand?z', 'Hernand z'],
    ['GARC?A', 'GARC A'],
    ['garc**', 'garc'],
    ['garc*?', 'garc'],
    ['(garc*)', '(garc)'],
    ['कमल*', 'कमल'],
    ['𝒳𝒳𝒳*', '𝒳𝒳𝒳'],
    ['𝐱?𝐱', '𝐱 𝐱'],
  ])('drops them from %s', (text, bare) => {
    expect(dropWildcards(text)).toEqual({ dropped: true, text: bare });
  });

  it.each([
    ['no mark', 'garcia'],
    ['a stem of two letters', 'li*'],
    ['a mark on its own', 'soil * rot ?'],
    ['a question', 'cancer?'],
    ['a question mark without a space after it', 'effective?A review'],
    ['a question mark at the start of a word', '?que'],
    ['a star allele', 'HLA-B*27 TPMT*3A CYP2C19*17'],
    ['a star before a hyphen', 'C*-algebra soil*-based soil**-based soil*\u2011based'],
    ['a German gender star', 'Lehrer*innen Forscher*in LEHRER*INNEN Lehrer*innenbildung'],
  ])('keeps %s', (_, text) => {
    expect(dropWildcards(text)).toEqual({ dropped: false, text });
  });
});
