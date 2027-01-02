/**
 * @fileoverview Which spellings of a name are searched beside the one given.
 * @module tests/services/index-api/name-spellings.test
 */

import { describe, expect, it } from 'vitest';
import {
  containsInstitutionPhrases,
  expandInstitutionSpellings,
  withApostropheSpellings,
  withConjunctionSpellings,
  withLookalikeSpellings,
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

describe('withLookalikeSpellings', () => {
  it.each<[term: string, expected: string[]]>([
    ['\u00b5CT', ['\u00b5CT', '\u03bcCT']],
    ['\u03bcCT', ['\u03bcCT', '\u00b5CT']],
    ['\u03d5', ['\u03d5', '\u03c6']],
    ['\u03c6', ['\u03c6', '\u03d5']],
    ['\u03f5', ['\u03f5', '\u03b5']],
    ['\u03b5', ['\u03b5', '\u03f5']],
    ['\u00df-catenin', ['\u00df-catenin', '\u03b2-catenin']],
    ['TGF-\u00df', ['TGF-\u00df', 'TGF-\u03b2']],
    ['IL-1\u00df', ['IL-1\u00df', 'IL-1\u03b2']],
    ['A\u00df', ['A\u00df', 'A\u03b2']],
    ['amyloid-\u00df', ['amyloid-\u00df', 'amyloid-\u03b2']],
    ['\u03b1,\u00df-unsaturated', ['\u03b1,\u00df-unsaturated', '\u03b1,\u03b2-unsaturated']],
    [
      '5 \u00b5g/mL to 10 \u00b5g/mL',
      ['5 \u00b5g/mL to 10 \u00b5g/mL', '5 \u03bcg/mL to 10 \u03bcg/mL'],
    ],
    ['Stra\u00dfe \u00df-catenin', ['Stra\u00dfe \u00df-catenin', 'Stra\u00dfe \u03b2-catenin']],
  ])('%s', (term, expected) => {
    expect(withLookalikeSpellings([term])).toEqual(expected);
  });

  it.each([
    '\u0394',
    '\u0394G',
    '\u0394T',
    '\u0394A',
    '\u0394F508',
    '\u2206',
    '\u2206F508',
    '\u03b413C',
    'Stra\u00dfe',
    'Gro\u00df',
    'Ma\u00df',
    'Fu\u00df',
    'Wei\u00df',
    'hei\u00dfen',
    '\u03b2-catenin',
    'A\u03b2',
    'TGF-\u03b2',
    '\u03b2-sheet',
    '\u2126',
    '\u03a9',
    '\u212b',
    '\u00c5',
    '\u221220',
    'mu',
    'beta',
    '\u03c2',
    '\u03c3',
    '\u03d1',
    '\u03f0',
    '\u03f1',
    '\u03d6',
    'malaria',
  ])('leaves %s single-form', (term) => {
    expect(withLookalikeSpellings([term])).toEqual([term]);
  });

  it('deduplicates when both variants are already in the input list', () => {
    expect(withLookalikeSpellings(['\u00b5CT', '\u03bcCT'])).toEqual(['\u00b5CT', '\u03bcCT']);
    expect(withLookalikeSpellings(['\u00df-catenin', '\u03b2-catenin'])).toEqual([
      '\u00df-catenin',
      '\u03b2-catenin',
    ]);
  });

  it('bounds multi-pair expansion to ≤8 variants (full product for ≤3 pairs, canonical endpoints above)', () => {
    expect(withLookalikeSpellings(['\u00b5 \u03d5'])).toHaveLength(4);
    expect(withLookalikeSpellings(['\u00b5 \u03d5 \u03b5'])).toHaveLength(8);
    expect(withLookalikeSpellings(['\u00b5 \u03bc \u03d5 \u03b5']).length).toBeLessThanOrEqual(8);
    expect(withLookalikeSpellings(['\u00b5 \u03d5 \u03b5 \u00df'])).toEqual([
      '\u00b5 \u03d5 \u03b5 \u00df',
      '\u03bc \u03c6 \u03b5 \u03b2',
      '\u00b5 \u03d5 \u03f5 \u00df',
    ]);
  });

  it.each<[name: string, build: (chars: number) => string]>([
    ['repeated micro signs', (chars) => '\u00b5'.repeat(chars)],
    ['repeated lowercase-preceded ß', (chars) => 'a\u00df'.repeat(Math.ceil(chars / 2))],
    ['repeated non-lowercase-preceded ß', (chars) => 'A\u00df'.repeat(Math.ceil(chars / 2))],
    [
      'all four look-alike pairs repeated',
      (chars) => '\u00b5\u03d5\u03b5\u00df'.repeat(Math.ceil(chars / 4)),
    ],
    [
      'long line ending in a break',
      (chars) => `${'\u00b5CT \u00df-catenin '.repeat(Math.ceil(chars / 14))}\ny`,
    ],
    [
      'line breaks throughout',
      (chars) => `\u00b5${' \u00df\r\n'.repeat(Math.ceil(chars / 4))}\u03d5`,
    ],
  ])(
    'runs in linear time for %s',
    (_, build) => {
      expectLinear((chars) => {
        const text = build(chars);
        return () => withLookalikeSpellings([text]);
      });
    },
    0,
  );
});

describe('containsInstitutionPhrases', () => {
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
      'accent-folded (accented text, plain query)',
      'Universidade de São Paulo',
      ['Universidade de Sao Paulo'],
    ],
    [
      'accent-folded (plain text, accented query)',
      'Universidade de Sao Paulo',
      ['Universidade de São Paulo'],
    ],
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
    ['Turkish İ matches ASCII I', 'Borsa İstanbul Anonim Sirketi', ['Borsa Istanbul']],
    ['Turkish TÜBİTAK matches ASCII TUBITAK', 'TÜBİTAK ULAKBİM', ['TUBITAK']],
    ['Turkish dotless ı matches i', 'Kütahya Dumlupınar Üniversitesi', ['Dumlupinar']],
    ['Polish ł matches l', 'Uniwersytet Mikołaja Kopernika w Toruniu', ['Mikolaja Kopernika']],
    ['Polish Ł matches L', 'Uniwersytet Łódzki', ['Lodzki']],
    ['Nordic ø matches o', 'Høgskolen i Innlandet', ['Hogskolen i Innlandet']],
    ['German ß matches ss', 'Stiftung Preußischer Kulturbesitz', ['Preussischer Kulturbesitz']],
    ['Vietnamese Đ and stacked marks match ASCII', 'Trường Đại học Vinh', ['Dai hoc Vinh']],
    ['Latin ligatures æ, œ, ð, þ fold', 'Ægir Œuvre Ðorđe Þór', ['Aegir Oeuvre Dorde Thor']],
    ['invisible char stripped', 'Universidade de São\u00ad Paulo', ['Universidade de Sao Paulo']],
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
      'interior left single quote vs straight apostrophe',
      'University of Hawai‘i at Mānoa',
      ["University of Hawai'i at Manoa"],
    ],
    [
      'interior apostrophe vs space',
      'Allameh Tabataba i University',
      ["Allameh Tabataba'i University"],
    ],
    ['word-edge apostrophe ignored', 'Università Ca’ Foscari', ["Universita Ca' Foscari"]],
    ['quoted name edge apostrophes ignored', "'Marin Drăcea' Institute", ['Marin Dracea']],
    ['ampersand vs and', 'Science & Technology Press', ['Science and Technology']],
    ['and vs ampersand', 'Science and Technology Press', ['Science & Technology']],
    ['escaped &amp; vs and', 'Science &amp; Technology Press', ['Science and Technology']],
    [
      'accented word with interior apostrophe folded',
      "L'École Normale Supérieure",
      ["l'Ecole Normale"],
    ],
    [
      'curly interior apostrophe beside accent folded',
      'Presses de l’Université de Kinshasa',
      ["l'Universite"],
    ],
  ])('matches: %s', (_, text, names) => {
    expect(containsInstitutionPhrases(text, names)).toBe(true);
  });

  it.each<[label: string, text: string, names: string[]]>([
    ['partial word does not match', 'Warsawer Institute', ['Warsaw']],
    [
      'interior apostrophe keeps word whole (Tabataba)',
      "Allameh Tabataba'i University",
      ['Tabataba'],
    ],
    [
      'interior apostrophe keeps word whole (Universite vs l’Université)',
      "Faculté de Droit de l'Université Laval",
      ['Universite'],
    ],
    [
      'missing apostrophe does not match interior apostrophe',
      "Allameh Tabataba'i University",
      ['Allameh Tabatabai University'],
    ],
    ['Japanese dakuten voicing mark stays distinct', 'かがく学会', ['かかく']],
    ['empty text', '', ['University of Warsaw']],
    ['empty names', 'University of Warsaw', []],
    ['punctuation-only names', 'University of Warsaw', ['---', "'''"]],
    ['punctuation-only text', "'''", ['University']],
  ])('does not match: %s', (_, text, names) => {
    expect(containsInstitutionPhrases(text, names)).toBe(false);
  });

  it('reuses cached phrases across repeated calls with the same names array', () => {
    const names = ['Universidade de Sao Paulo', "Allameh Tabataba'i University"];
    expect(containsInstitutionPhrases('Universidade de São Paulo', names)).toBe(true);
    expect(containsInstitutionPhrases('Allameh Tabataba’i University', names)).toBe(true);
    expect(containsInstitutionPhrases("Faculté de l'Université", names)).toBe(false);
  });

  it.each<[name: string, build: (chars: number) => string]>([
    ['repeated apostrophes inside a word', (chars) => `x${"'".repeat(chars)}x`],
    ['repeated edge apostrophes', (chars) => `${"'".repeat(chars)}x`],
    [
      'unsorted Latin combining marks',
      (chars) => `a${'\u0301\u0302'.repeat(Math.ceil(chars / 2))}`,
    ],
    [
      'unsorted non-Latin combining marks',
      (chars) => `a${'\u0591\u0592'.repeat(Math.ceil(chars / 2))}`,
    ],
    ['long line ending in a break', (chars) => `${'§1 x'.repeat(Math.ceil(chars / 4))}\ny`],
    ['line breaks throughout', (chars) => '  \r\n'.repeat(Math.ceil(chars / 4))],
  ])(
    'runs in linear time for %s',
    (_, build) => {
      const names = ['Universidade de Sao Paulo', "Allameh Tabataba'i University"];
      expectLinear((chars) => {
        const text = build(chars);
        return () => containsInstitutionPhrases(text, names);
      });
    },
    0,
  );
});

describe('expandInstitutionSpellings', () => {
  const CATALOG = [
    'Faculdade de Medicina da Universidade de São Paulo',
    'Escola Politécnica da Universidade de São Paulo',
    'UNIVERSIDADE DE SÃO PAULO',
    'Universidade de Sao Paulo',
    'Instituto de Física, Universidad Nacional Autónoma de México',
    'Universidade Federal do Paraná',
    'Universitat Autònoma de Barcelona',
    'Universitat Autonoma de Barcelona',
    'Universidad de Buenos Aires',
    'Universidad Complutense de Madrid',
    'Borsa İstanbul Anonim Sirketi',
    'TÜBİTAK ULAKBİM',
    'Uniwersytet Mikołaja Kopernika w Toruniu',
    'Høgskolen i Innlandet',
    'Stiftung Preußischer Kulturbesitz',
    'Trường Đại học Vinh',
    "Faculté de Droit de l'Université Laval",
    'Presses de l’Université de Kinshasa',
    'Université Paris Cité',
    "Allameh Tabataba'i University",
    'University of Hawai‘i at Mānoa',
    'Orient & Méditerranée',
  ];

  it('extracts only distinct matched phrase substrings, never full institution names', () => {
    const plain = expandInstitutionSpellings(['Universidade de Sao Paulo'], CATALOG);
    const accented = expandInstitutionSpellings(['Universidade de São Paulo'], CATALOG);
    expect(plain).toEqual(['Universidade de Sao Paulo', 'Universidade de São Paulo']);
    expect(accented).toEqual(['Universidade de São Paulo', 'Universidade de Sao Paulo']);
    expect(new Set(plain)).toEqual(new Set(accented));

    expect(
      expandInstitutionSpellings(['Universidad Nacional Autonoma de Mexico'], CATALOG),
    ).toEqual([
      'Universidad Nacional Autonoma de Mexico',
      'Universidad Nacional Autónoma de México',
    ]);
    expect(expandInstitutionSpellings(['Universidade Federal do Parana'], CATALOG)).toEqual([
      'Universidade Federal do Parana',
      'Universidade Federal do Paraná',
    ]);
    expect(expandInstitutionSpellings(['Universitat Autonoma de Barcelona'], CATALOG)).toEqual([
      'Universitat Autonoma de Barcelona',
      'Universitat Autònoma de Barcelona',
    ]);
  });

  it('matches conjunction + accent spellings for Orient & Méditerranée', () => {
    expect(containsInstitutionPhrases('Orient & Méditerranée', ['Orient and Mediterranee'])).toBe(
      true,
    );
    expect(expandInstitutionSpellings(['Orient and Mediterranee'], CATALOG)).toEqual([
      'Orient and Mediterranee',
      'Orient & Mediterranee',
      'Orient &amp; Mediterranee',
      'Orient Méditerranée',
    ]);
    expect(expandInstitutionSpellings(['Orient & Mediterranee'], CATALOG)).toEqual([
      'Orient & Mediterranee',
      'Orient and Mediterranee',
      'Orient &amp; Mediterranee',
      'Orient Méditerranée',
    ]);
  });

  it('adds no extra spellings for broad terms whose CSV matches share the same index form', () => {
    expect(expandInstitutionSpellings(['Universidad'], CATALOG)).toEqual(['Universidad']);
  });

  it.each<[given: string, expectedAdded: string]>([
    ['Borsa Istanbul', 'Borsa İstanbul'],
    ['TUBITAK', 'TÜBİTAK'],
    ['Mikolaja Kopernika', 'Mikołaja Kopernika'],
    ['Hogskolen i Innlandet', 'Høgskolen i Innlandet'],
    ['Preussischer Kulturbesitz', 'Preußischer Kulturbesitz'],
    ['Dai hoc Vinh', 'Đại học Vinh'],
  ])('preserves original CSV casing for non-NFD Latin and Turkish İ: %s -> %s', (given, added) => {
    const expanded = expandInstitutionSpellings([given], CATALOG);
    expect(expanded).toEqual([given, added]);
    expect(expanded.join('|')).not.toContain('i\u0307');
  });

  it('preserves interior apostrophes when matching and expanding', () => {
    expect(expandInstitutionSpellings(['Universite'], CATALOG)).toEqual([
      'Universite',
      'Université',
    ]);
    expect(expandInstitutionSpellings(["l'Universite"], CATALOG)).toEqual([
      "l'Universite",
      'l’Universite',
      'l Universite',
      "l'Université",
      'l’Université',
      'l Université',
    ]);
    expect(expandInstitutionSpellings(['Tabataba'], CATALOG)).toEqual(['Tabataba']);
    expect(expandInstitutionSpellings(["Allameh Tabataba'i University"], CATALOG)).toEqual([
      "Allameh Tabataba'i University",
      'Allameh Tabataba’i University',
      'Allameh Tabataba i University',
    ]);
    expect(expandInstitutionSpellings(["University of Hawai'i at Manoa"], CATALOG)).toEqual([
      "University of Hawai'i at Manoa",
      'University of Hawai’i at Manoa',
      'University of Hawai i at Manoa',
      'University of Hawai‘i at Mānoa',
      "University of Hawai'i at Mānoa",
      'University of Hawai’i at Mānoa',
      'University of Hawai i at Mānoa',
    ]);
  });

  it('falls back to withSpellings when institutions is empty and handles empty names', () => {
    expect(expandInstitutionSpellings([], CATALOG)).toEqual([]);
    expect(expandInstitutionSpellings(["Allameh Tabataba'i University"], [])).toEqual([
      "Allameh Tabataba'i University",
      'Allameh Tabataba’i University',
      'Allameh Tabataba i University',
    ]);
  });

  it.each<[name: string, build: (chars: number) => string]>([
    [
      'unsorted Latin combining marks',
      (chars) => `a${'\u0301\u0302'.repeat(Math.ceil(chars / 2))}`,
    ],
    [
      'unsorted non-Latin combining marks',
      (chars) => `a${'\u0591\u0592'.repeat(Math.ceil(chars / 2))}`,
    ],
  ])(
    'runs in linear time for %s',
    (_, build) => {
      expectLinear((chars) => {
        const text = build(chars);
        return () => expandInstitutionSpellings([text], CATALOG);
      });
    },
    0,
  );
});
