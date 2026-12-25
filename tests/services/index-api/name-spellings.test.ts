/**
 * @fileoverview Which spellings of a name are searched beside the one given.
 * @module tests/services/index-api/name-spellings.test
 */

import { describe, expect, it } from 'vitest';
import {
  containsExactAccentPhrases,
  withApostropheSpellings,
  withConjunctionSpellings,
  withSpellings,
} from '@/services/index-api/name-spellings.js';
import { expectLinear } from '../../helpers/cpu-time.js';

describe('the spellings of a name', () => {
  it.each<[name: string, others: string[]]>([
    ["King's College London", ['King’s College London', 'King s College London']],
    ['King’s College London', ["King's College London", 'King s College London']],
    ['King‘s College', ["King's College", 'King’s College', 'King s College']],
    ['Kingʼs College', ["King's College", 'King’s College', 'King s College']],
    ['King＇s College', ["King's College", 'King’s College', 'King s College']],
    ['Hawaiʻi', ["Hawai'i", 'Hawai’i', 'Hawai i']],
    // The index reads these marks as a space, so that spelling is the one given.
    ['King´s College', ["King's College", 'King’s College']],
    ['King`s College', ["King's College", 'King’s College']],
    ['King′s College', ["King's College", 'King’s College']],
    ['King‛s College', ["King's College", 'King’s College']],
    ['Taylor & Francis', ['Taylor and Francis', 'Taylor &amp; Francis']],
    ['Taylor and Francis', ['Taylor & Francis', 'Taylor &amp; Francis']],
    ['Taylor &amp; Francis', ['Taylor and Francis', 'Taylor & Francis']],
    ['Taylor ＆ Francis', ['Taylor and Francis', 'Taylor &amp; Francis']],
    ['TAYLOR AND FRANCIS', ['TAYLOR & FRANCIS', 'TAYLOR &amp; FRANCIS']],
    ['Texas A&M University', ['Texas A and M University', 'Texas A &amp; M University']],
    ['Soils, and  Water', ['Soils, & Water', 'Soils, &amp; Water']],
    ['Law and Order and Peace', ['Law & Order & Peace', 'Law &amp; Order &amp; Peace']],
    [
      "Brigham and Women's Hospital",
      [
        "Brigham & Women's Hospital",
        "Brigham &amp; Women's Hospital",
        'Brigham and Women’s Hospital',
        'Brigham & Women’s Hospital',
        'Brigham &amp; Women’s Hospital',
        'Brigham and Women s Hospital',
        'Brigham & Women s Hospital',
        'Brigham &amp; Women s Hospital',
      ],
    ],
  ])('%s', (name, others) => {
    expect(withSpellings([name])).toEqual([name, ...others]);
  });

  it('are at most nine beside a name that mixes them', () => {
    const name = "Women's, Children’s & Mothers and Fathers";
    const spellings = withSpellings([name]);
    expect(spellings).toHaveLength(10);
    expect(new Set(spellings).size).toBe(10);
    expect(spellings[0]).toBe(name);
  });

  it.each([
    'University of Washington',
    'Kings College London',
    'Università Ca’ Foscari',
    "Teachers' College",
    "'Marin Drăcea' Institute",
    'Arts et Métiers',
    'Forschung und Lehre',
    'Ciencia y Tecnología',
    'Ricerca e Sviluppo',
    'Anderson Rand',
    'Sand-and-gravel',
    "Unit 5'3",
  ])('are none for %s', (name) => {
    expect(withSpellings([name])).toEqual([name]);
  });
});

describe('the spellings of a list', () => {
  it('follow their name, and one that is there already is not repeated', () => {
    expect(withSpellings(['Science & Art', 'Paris', 'Science and Art', "l'Eau"])).toEqual([
      'Science & Art',
      'Science &amp; Art',
      'Paris',
      'Science and Art',
      "l'Eau",
      'l’Eau',
      'l Eau',
    ]);
  });

  it('leave the names given as they are, repeats included', () => {
    const names = ['Paris', 'paris', 'Paris'];
    expect(withSpellings(names)).toEqual(names);
    expect(withSpellings([])).toEqual([]);
  });
});

describe('withApostropheSpellings', () => {
  it.each<[term: string, expected: string[]]>([
    ["women's", ["women's", 'women’s']],
    ['women’s', ['women’s', "women's"]],
    ['women‘s', ['women‘s', "women's", 'women’s']],
    ['women＇s', ['women＇s', "women's", 'women’s']],
    ['Hawaiʻi', ['Hawaiʻi']],
    ["Teachers' College", ["Teachers' College"]],
    ['malaria', ['malaria']],
  ])('%s', (term, expected) => {
    expect(withApostropheSpellings([term])).toEqual(expected);
  });

  it('deduplicates when both forms are already present', () => {
    expect(withApostropheSpellings(["women's", 'women’s'])).toEqual(["women's", 'women’s']);
  });
});

describe('withConjunctionSpellings', () => {
  it.each<[term: string, expected: string[]]>([
    [
      'research & development',
      ['research & development', 'research and development', 'research &amp; development'],
    ],
    [
      'research and development',
      ['research and development', 'research & development', 'research &amp; development'],
    ],
    [
      'research &amp; development',
      ['research &amp; development', 'research and development', 'research & development'],
    ],
    [
      'research ＆ development',
      ['research ＆ development', 'research and development', 'research &amp; development'],
    ],
    ['R&D', ['R&D', 'R and D', 'R &amp; D']],
    ['and', ['and']],
    ['malaria', ['malaria']],
  ])('%s', (term, expected) => {
    expect(withConjunctionSpellings([term])).toEqual(expected);
  });

  it('deduplicates overlapping spellings across a list', () => {
    expect(
      withConjunctionSpellings(['research & development', 'research and development']),
    ).toEqual(['research & development', 'research &amp; development', 'research and development']);
  });
});

describe('containsExactAccentPhrases', () => {
  it.each<[label: string, text: string, names: string[]]>([
    [
      'case-insensitive exact match',
      'Chinese Academy of Sciences',
      ['chinese academy of sciences'],
    ],
    [
      'whole-word phrase inside longer name',
      'University of Warsaw Press',
      ['University of Warsaw'],
    ],
    ['accented exact match', 'Universidade de São Paulo', ['Universidade de São Paulo']],
    [
      'NFD text matches NFC query',
      'Universidade de Sa\u0303o Paulo',
      ['Universidade de São Paulo'],
    ],
    [
      'NFC text matches NFD query',
      'Universidade de São Paulo',
      ['Universidade de Sa\u0303o Paulo'],
    ],
    ['invisible char stripped', 'Universidade de São\u00ad Paulo', ['Universidade de São Paulo']],
    ['ligature repaired', 'Scienti\ufb01c Society', ['Scientific Society']],
    [
      'interior straight vs curly apostrophe',
      "Allameh Tabataba'i University",
      ['Allameh Tabataba’i University'],
    ],
    [
      'interior curly vs straight apostrophe',
      'Allameh Tabataba’i University',
      ["Allameh Tabataba'i University"],
    ],
    [
      'interior apostrophe vs space',
      'Allameh Tabataba i University',
      ["Allameh Tabataba'i University"],
    ],
    ['word-edge apostrophe ignored', 'Università Ca’ Foscari', ["Ca' Foscari"]],
    ['quoted name edge apostrophes ignored', "'Marin Drăcea' Institute", ['Marin Drăcea']],
    ['ampersand vs and', 'Science & Technology Press', ['Science and Technology']],
    ['and vs ampersand', 'Science and Technology Press', ['Science & Technology']],
    ['escaped &amp; vs and', 'Science &amp; Technology Press', ['Science and Technology']],
    ['accented word with interior apostrophe', "L'École Normale Supérieure", ['L’École Normale']],
  ])('matches: %s', (_, text, names) => {
    expect(containsExactAccentPhrases(text, names)).toBe(true);
  });

  it.each<[label: string, text: string, names: string[]]>([
    [
      'accent mismatch (accented text, plain query)',
      'Universidade de São Paulo',
      ['Universidade de Sao Paulo'],
    ],
    [
      'accent mismatch (plain text, accented query)',
      'Universidade de Sao Paulo',
      ['Universidade de São Paulo'],
    ],
    ['accent mismatch beside apostrophe', "L'Ecole Normale", ['L’École Normale']],
    ['partial word does not match', 'Warsawer Institute', ['Warsaw']],
    ['interior apostrophe keeps word whole', "Allameh Tabataba'i University", ['Tabataba']],
    ['empty text', '', ['University of Warsaw']],
    ['empty names', 'University of Warsaw', []],
    ['punctuation-only names', 'University of Warsaw', ['---', "'''"]],
    ['punctuation-only text', "'''", ['University']],
  ])('does not match: %s', (_, text, names) => {
    expect(containsExactAccentPhrases(text, names)).toBe(false);
  });

  it('reuses cached phrases across repeated calls with the same names array', () => {
    const names = ['Universidade de São Paulo', "Allameh Tabataba'i University"];
    expect(containsExactAccentPhrases('Universidade de São Paulo', names)).toBe(true);
    expect(containsExactAccentPhrases('Allameh Tabataba’i University', names)).toBe(true);
    expect(containsExactAccentPhrases('Universidade de Sao Paulo', names)).toBe(false);
  });

  it.each<[name: string, build: (chars: number) => string]>([
    ['repeated apostrophes inside a word', (chars) => `x${"'".repeat(chars)}x`],
    ['repeated edge apostrophes', (chars) => `${"'".repeat(chars)}x`],
    ['long line ending in a break', (chars) => `${'§1 x'.repeat(Math.ceil(chars / 4))}\ny`],
    ['line breaks throughout', (chars) => '  \r\n'.repeat(Math.ceil(chars / 4))],
  ])(
    'runs in linear time for %s',
    (_, build) => {
      const names = ['Universidade de São Paulo', "Allameh Tabataba'i University"];
      expectLinear((chars) => {
        const text = build(chars);
        return () => containsExactAccentPhrases(text, names);
      });
    },
    0,
  );
});
