/**
 * @fileoverview The false-claims list: its rows, the date it states, and when it
 * is turned down.
 * @module tests/services/files/false-claims.test
 */

import { describe, expect, it } from 'vitest';
import { SourceFileError } from '@/services/files/csv-bytes.js';
import { parseFalseClaims } from '@/services/files/false-claims.js';
import { csv, sample, thrownBy } from './support.js';

describe('the false-claims list', () => {
  it('keeps its own order and reads its date from the banner', () => {
    const list = parseFalseClaims(sample('false-claims'));
    expect(list.updatedOn).toBe('2026-12-18');
    expect(list.entries.map(({ title, issns }) => [title, issns])).toEqual([
      ['aBIOTECH', ['2662-1738']],
      ['Abjad', ['3030-9522']],
      ['Al-Hikmah', []],
      [undefined, ['3165-4827']],
      ['Applied Research in Animal Reproduction', []],
      ['BONFRING', []],
      ['EPUB Solutions Private Limited (publisher)', []],
      ['Global Journal of Arts, Humanities and Social Sciences (GJAHSS)', []],
      ['IAEME Publication (publisher)', []],
      ['IJ Pharmaceutical Research', ['1726-6890']],
      ['Negotium', ['2790-6183']],
    ]);
  });

  it('leaves a blank title absent', () => {
    const [claim] = parseFalseClaims(sample('false-claims')).issns.get('3165-4827');
    expect(claim).toStrictEqual({ issns: ['3165-4827'] });
  });

  it('finds a claim by ISSN or by title', () => {
    const { issns, titles } = parseFalseClaims(sample('false-claims'));
    expect(issns.get('2790-6183')[0]?.title).toBe('Negotium');
    expect(titles.get('al hikmah')[0]?.title).toBe('Al-Hikmah');
    expect(titles.has('')).toBe(false);
  });

  it('links the published sheet', () => {
    expect(parseFalseClaims(sample('false-claims')).sheet.url).toBe(
      'https://docs.google.com/spreadsheets/d/1Y_Sza4rPDkf-NNX9kwiErGrKeNTM75md9B63A_gVpaQ/edit#gid=0',
    );
  });

  it.each([
    ['states no date', 'About this list'],
    ['states a date that cannot be read', 'Last updated: recently'],
  ])('has no date of its own when the banner %s', (_, banner) => {
    const list = parseFalseClaims(
      csv([
        [banner, ''],
        ['Journal Title', 'ISSN'],
        ['A', '1234-5679'],
      ]),
    );
    expect(list).not.toHaveProperty('updatedOn');
    expect(list.entries).toHaveLength(1);
  });

  it.each([
    ['no header row', csv([['Title', 'ISSN']]), /no "Journal Title" header/],
    ['no ISSN column', csv([['Journal Title', 'Publisher']]), /lacks its ISSN column/],
  ])('is turned down with %s', (_, bytes, message) => {
    const error = thrownBy(() => parseFalseClaims(bytes));
    expect(error).toBeInstanceOf(SourceFileError);
    expect(error).toMatchObject({
      message: expect.stringMatching(message),
      reason: 'columns_missing',
    });
  });
});
