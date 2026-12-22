/**
 * @fileoverview Lookups by exact key and by the words of a title.
 * @module tests/services/files/title-index.test
 */

import { describe, expect, it } from 'vitest';
import { findTitlesContaining, RowIndex, TitleIndex } from '@/services/files/title-index.js';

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
