/**
 * @fileoverview Lookups by exact key and by the words of a title.
 * @module tests/services/files/title-index.test
 */

import { describe, expect, it } from 'vitest';
import {
  findAbbreviatedTitles,
  findReducedTitles,
  findTitlesContaining,
  RowIndex,
  TitleIndex,
} from '@/services/files/title-index.js';
import { shorterTitleKeys, titleKey, unbracketedTitleKey } from '@/services/journals/title-key.js';

function titlesOf(...titles: string[]): TitleIndex<string> {
  const index = new TitleIndex<string>();
  for (const title of titles) index.add(title, title);
  return index;
}

describe('RowIndex', () => {
  it('returns every row of a key in the order added', () => {
    const index = new RowIndex<string>();
    index.add('k', 'one');
    index.add('other', 'x');
    index.add('k', 'two');
    index.add('k', 'three');
    expect(index.get('k')).toEqual(['one', 'two', 'three']);
    expect(index.get('other')).toEqual(['x']);
    expect([...index.keys()]).toEqual(['k', 'other']);
  });

  it('holds a row once when it is added twice under one key', () => {
    const index = new RowIndex<{ id: number }>();
    const [first, second] = [{ id: 1 }, { id: 2 }];
    for (const row of [first, first, second, second]) index.add('k', row);
    expect(index.get('k')).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it('answers a miss with no rows', () => {
    const index = new RowIndex<string>();
    expect(index.get('__proto__')).toEqual([]);
    expect(index.has('constructor')).toBe(false);
  });
});

describe('TitleIndex', () => {
  it('files titles that differ in case, accents, or a leading "the" together', () => {
    const index = titlesOf('The Médical Journal', 'MEDICAL JOURNAL', 'Medical Journals');
    expect(index.get('medical journal')).toEqual(['The Médical Journal', 'MEDICAL JOURNAL']);
  });

  it('leaves out a title with nothing to compare', () => {
    const index = titlesOf('---');
    expect(index.has('')).toBe(false);
    expect(index.keysWithWords(['journal'])).toEqual([]);
  });

  it('finds titles by all of the words, in any order', () => {
    const index = titlesOf(
      'Journal of Medicine',
      'Medicine Today',
      'Annals of the Journal Medicine',
    );
    expect(index.keysWithWords(['medicine', 'journal'])).toEqual([
      'journal of medicine',
      'annals of the journal medicine',
    ]);
    expect(index.keysWithWords(['medicine', 'physics'])).toEqual([]);
    expect(index.keysWithWords([])).toEqual([]);
  });

  it('matches whole words only', () => {
    expect(titlesOf('Biomedicine').keysWithWords(['medicine'])).toEqual([]);
  });

  it('sees a title added after the first search', () => {
    const index = titlesOf('Journal A');
    expect(index.keysWithWords(['journal'])).toEqual(['journal a']);
    index.add('Journal B', 'Journal B');
    expect(index.keysWithWords(['journal'])).toEqual(['journal a', 'journal b']);
  });

  it('finds titles that differ only in small words, also one added after the first search', () => {
    const index = titlesOf('Journal of Law', 'Journal for the Law', 'Law Journal', 'Journal Law A');
    expect(index.keysLike('journal in law')).toEqual(['journal of law', 'journal for the law']);
    expect(index.keysLike('journal law')).toEqual(['journal of law', 'journal for the law']);
    expect(index.keysLike('journal')).toEqual([]);
    expect(index.keysLike('')).toEqual([]);
    index.add('Journal Law', 'Journal Law');
    expect(index.keysLike('journal of law')).toEqual([
      'journal of law',
      'journal for the law',
      'journal law',
    ]);
  });

  it('pairs a rare word with one found in hundreds of titles', () => {
    const index = titlesOf(
      ...Array.from({ length: 400 }, (_, i) => `Journal ${i}${i % 150 === 0 ? ' zebra' : ''}`),
    );
    expect(index.keysWithWords(['journal', 'zebra'])).toEqual([
      'journal 0 zebra',
      'journal 150 zebra',
      'journal 300 zebra',
    ]);
  });
});

describe('findTitlesContaining', () => {
  const journals = titlesOf(
    'Medicine and Law',
    'Law',
    'International Review of Law and Medicine',
    'Medicine, Law',
    'Law & Medicine',
  );

  it('puts the shortest title first, then alphabetical order', () => {
    expect(findTitlesContaining('The medicine LAW', [journals], 5)).toEqual({
      keys: [
        'medicine law',
        'law and medicine',
        'medicine and law',
        'international review of law and medicine',
      ],
      total: 4,
    });
  });

  it('counts every match and returns the closest up to the limit', () => {
    expect(findTitlesContaining('law', [journals], 2)).toEqual({
      keys: ['law', 'medicine law'],
      total: 5,
    });
  });

  it('counts a title found in several indexes once', () => {
    const log = titlesOf('LAW', 'Law Reports', 'Law');
    expect(findTitlesContaining('law', [journals, log], 9)).toMatchObject({
      keys: expect.arrayContaining(['law', 'law reports']),
      total: 6,
    });
  });

  it('reads a word given twice as one', () => {
    expect(findTitlesContaining('law law', [journals], 1)).toEqual({ keys: ['law'], total: 5 });
  });

  it.each(['', '  ', '...', 'physics'])('finds nothing for %j', (title) => {
    expect(findTitlesContaining(title, [journals], 5)).toEqual({ keys: [], total: 0 });
  });
});

describe('findReducedTitles', () => {
  const recorded = titlesOf(
    'Acta Crystallographica Section E',
    'Annals of Prova',
    'Annals of Prova (Basel)',
    'Arquivos de Endocrinologia e Metabologia',
    'Frontiers in Psychology',
    'Genes',
    'Heliyon',
    'Law',
    'Law and Medicine',
    'Science of Sintering',
  );
  const reduce = (title: string, indexes: readonly TitleIndex<string>[] = [recorded], limit = 5) =>
    findReducedTitles(
      { key: titleKey(title), shorterKeys: shorterTitleKeys(title) },
      indexes,
      limit,
    );
  const found = (title: string) => reduce(title).keys;

  it.each<[title: string, key: string]>([
    ['Frontiers of Psychology', 'frontiers in psychology'],
    ['The Frontiers of the Psychology', 'frontiers in psychology'],
    ['Frontiers Psychology', 'frontiers in psychology'],
    ['Arquivos Endocrinologia & Metabologia', 'arquivos de endocrinologia e metabologia'],
    // Cut at the comma it would be "Law". Nothing is dropped this way, so it comes first.
    ['Law, Medicine', 'law and medicine'],
  ])('reads %j without its small words as %j', (title, key) => {
    expect(found(title)).toEqual([key]);
  });

  it.each([
    'Psychology in Frontiers',
    'Acta Crystallographica Section A',
    'Frontiers of Psychology and Law',
    'Frontiers of Psychology (Online)',
  ])('finds nothing like %j', (title) => {
    expect(found(title)).toEqual([]);
  });

  it('gives every title that differs only in small words, the shortest first and each once', () => {
    const file = titlesOf('Journal for the Law', 'Journal of Law', 'Journal of Law Reports');
    const log = titlesOf('Journal of Law', 'Journal in Law');
    expect(reduce('Journal on Law', [file, log])).toEqual({
      keys: ['journal in law', 'journal of law', 'journal for the law'],
      total: 3,
    });
  });

  it('keeps the closest titles up to the limit, and counts them all', () => {
    const file = titlesOf('Journal for the Law', 'Journal of Law', 'Journal in Law');
    expect(reduce('Journal on Law', [file], 2)).toEqual({
      keys: ['journal in law', 'journal of law'],
      total: 3,
    });
  });

  it.each<[what: string, title: string, key: string]>([
    ['round brackets', 'Genes (Switzerland)', 'genes'],
    ['square brackets', 'Genes [electronic resource]', 'genes'],
    ['brackets that hold a separator', 'Genes (Basel, Switzerland)', 'genes'],
    ['brackets in brackets', 'Genes (Basel (Switzerland))', 'genes'],
    ['two in a row', 'Genes (Basel) (Online)', 'genes'],
    ['two in a row, of both kinds', 'Genes [print](Basel)', 'genes'],
    ['a full stop behind them', 'Genes (Basel).', 'genes'],
    ['full-width brackets', 'Genes\uff08Basel\uff09', 'genes'],
    ['a line break in front', 'Genes  \r\n (Basel)', 'genes'],
    ['a colon', 'Genes: a journal of science', 'genes'],
    ['a spaced colon', 'Heliyon : HLY', 'heliyon'],
    ['a full-width colon', 'Heliyon\uff1aHLY', 'heliyon'],
    ['a slash', 'Genes / Gene', 'genes'],
    ['an equals sign', 'Genes = Gene = Geni', 'genes'],
    ['a comma', 'Heliyon, Elsevier', 'heliyon'],
    ['a spaced hyphen', 'Genes - A Journal', 'genes'],
    ['a spaced en dash', 'Genes \u2013 A Journal', 'genes'],
    ['an em dash', 'Genes\u2014A Journal', 'genes'],
    ['a separator with nothing behind it', 'Genes (Basel) /', 'genes'],
    ['a leading "the"', 'The Genes (Basel)', 'genes'],
  ])('takes off what %s closes or opens', (_, title, key) => {
    expect(found(title)).toEqual([key]);
  });

  it.each<[title: string, key: string]>([
    ['Genes (Basel), MDPI', 'genes'],
    ['Genes, MDPI (Basel, Switzerland)', 'genes'],
    ['Genes [electronic resource] : official journal / MDPI', 'genes'],
    ['Genes / Gene = Geni (Online) \u2013 MDPI, Basel', 'genes'],
    ['Genes, Basel, Switzerland: Journal (Online)', 'genes'],
  ])('takes off several parts of %j', (title, key) => {
    expect(found(title)).toEqual([key]);
  });

  it.each<[title: string, key: string]>([
    ['Annals of Prova, Basel: Letters', 'annals of prova basel'],
    ['Annals of Prova (Basel, Switzerland)', 'annals of prova basel'],
    ['Annals of Prova (Bern, Switzerland)', 'annals of prova'],
  ])('stops at the longest title on record in %j', (title, key) => {
    expect(found(title)).toEqual([key]);
  });

  it.each(['&', 'and', 'AND', 'et', 'y', 'e', 'und', 'i', 'dan', 've'])(
    'takes a comma before %j for part of a list',
    (word) => {
      expect(found(`Genes, chromosomes ${word} cancer`)).toEqual([]);
      expect(found(`Genes, chromosomes, cells ${word} cancer`)).toEqual([]);
      expect(found(`Genes, chromosomes ${word} cancer: reports`)).toEqual([]);
      expect(found(`Genes, chromosomes ${word} cancer (Basel)`)).toEqual([]);
      // Any other separator says that a new part begins.
      expect(found(`Genes: chromosomes ${word} cancer`)).toEqual(['genes']);
      expect(found(`Genes / chromosomes, cells ${word} cancer`)).toEqual(['genes']);
    },
  );

  it('reads a comma by what is left behind it', () => {
    expect(found('Heliyon, chromosomes&cancer')).toEqual([]);
    expect(found('Heliyon, Elsevier (Science and Technology)')).toEqual(['heliyon']);
    expect(found('Heliyon, Elsevier: Science and Technology')).toEqual(['heliyon']);
    expect(found('Heliyon, Elsevier Andes')).toEqual(['heliyon']);
  });

  it.each([
    'Genes Reports',
    'Genes. New Series',
    'Genes-Basel',
    'Genes\u2013Basel',
    'Genes (Basel) Reports',
    'Genes (Basel',
    'Genes Basel)',
    'Nature (London)',
    'Science of Sintering and Things',
    '(Switzerland)',
    ', Genes Reports',
    '(((',
    ' : / = ',
    '',
  ])('leaves %j as it is', (title) => {
    expect(reduce(title)).toEqual({ keys: [], total: 0 });
  });

  it('looks in every index', () => {
    const indexes = [titlesOf('Law'), titlesOf('Genes')];
    expect(reduce('Genes (Basel)', indexes)).toEqual({ keys: ['genes'], total: 1 });
    expect(reduce('Genes (Basel)', [])).toEqual({ keys: [], total: 0 });
  });
});

describe('findAbbreviatedTitles', () => {
  const recorded = titlesOf(
    'BMC Urology',
    'Journal of Korean Medical Science',
    'Anais da Academia Brasileira de Ciências',
    'International Journal of Molecular Sciences',
    'Journal of Medical Internet Research',
    'Japanese Clinical Medicine',
    'Journal of Clinical Medicine',
    'Journal of Section A',
    'Journal of Section E',
    'Alpha Medical',
    'Cell',
    'BMJ Open',
    'J',
  );
  const abbrev = (title: string, indexes: readonly TitleIndex<string>[] = [recorded], limit = 5) =>
    findAbbreviatedTitles(unbracketedTitleKey(title), indexes, limit);

  it.each<[title: string, keys: string[]]>([
    ['BMC Urol', ['bmc urology']],
    ['J Korean Med Sci', ['journal of korean medical science']],
    ['J. Korean Med. Sci.', ['journal of korean medical science']],
    ['J of Korean Med Sci', ['journal of korean medical science']],
    ['An Acad Bras Cienc', ['anais da academia brasileira de ciencias']],
    ['An. Acad. Bras. Cienc.', ['anais da academia brasileira de ciencias']],
    ['Int J Mol Sci (Basel)', ['international journal of molecular sciences']],
    ['J Med Internet Res (JMIR)', ['journal of medical internet research']],
    ['J Clin Med', ['japanese clinical medicine', 'journal of clinical medicine']],
    ['J Sect A', ['journal of section a']],
    ['J Sect E', ['journal of section e']],
  ])('matches %j as %j', (title, keys) => {
    expect(abbrev(title)).toEqual({ keys, total: keys.length });
  });

  it.each([
    'A M',
    'A of B',
    'Of Science',
    'Cell',
    'BMJ',
    'JAMA',
    'J (Basel)',
    'N Engl J Med',
    'Phys Rev Lett',
    'J Am Chem Soc',
    'Int J Mol Sci: Basel',
    '(Basel)',
    '---',
    '',
  ])('leaves %j unmatched', (title) => {
    expect(abbrev(title)).toEqual({ keys: [], total: 0 });
  });

  it('orders closest first, respects limit, and deduplicates across indexes', () => {
    const first = titlesOf('Journal of Clinical Medicine', 'Journal of Clinical Medicine Reports');
    const second = titlesOf('Japanese Clinical Medicine', 'Journal of Clinical Medicine');
    expect(abbrev('J Clin Med', [first, second], 2)).toEqual({
      keys: ['japanese clinical medicine', 'journal of clinical medicine'],
      total: 2,
    });
    expect(abbrev('J Clin Med', [first, second], 1)).toEqual({
      keys: ['japanese clinical medicine'],
      total: 2,
    });
  });

  it('tries verbatim words across all indexes before falling back to withoutSmallWords', () => {
    const first = titlesOf('Academia Brasileira de Ciências');
    const second = titlesOf('Anais da Academia Brasileira de Ciências');
    expect(abbrev('An Acad Bras Cienc', [first, second])).toEqual({
      keys: ['anais da academia brasileira de ciencias'],
      total: 1,
    });
  });

  it('sees a title added after the first abbreviation lookup', () => {
    const index = titlesOf('BMC Urology');
    expect(index.keysForAbbreviation(['bmc', 'urol'])).toEqual(['bmc urology']);
    index.add('BMC Urologica', 'BMC Urologica');
    expect(index.keysForAbbreviation(['bmc', 'urol'])).toEqual(['bmc urology', 'bmc urologica']);
    expect(index.keysForAbbreviation(['bmc'])).toEqual([]);
    expect(index.keysForAbbreviation(['b', 'u'])).toEqual([]);
  });
});
