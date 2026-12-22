/**
 * @fileoverview The CSV reader over raw bytes: field syntax, record ends, and
 * the errors that turn a damaged file down.
 * @module tests/services/files/csv-bytes.test
 */

import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { detach, readCsv, SourceFileError, TextPool } from '@/services/files/csv-bytes.js';
import { thrownBy } from './support.js';

function recordsOf(input: string | Uint8Array): string[][] {
  const records: string[][] = [];
  readCsv(typeof input === 'string' ? Buffer.from(input) : input, (row) => {
    records.push(Array.from({ length: row.length }, (_, column) => row.text(column)));
  });
  return records;
}

describe('readCsv', () => {
  it.each<[what: string, input: string, records: string[][]]>([
    ['plain fields', 'a,b,c\n', [['a', 'b', 'c']]],
    ['a comma inside quotes', '"a, b",c\n', [['a, b', 'c']]],
    ['a doubled quote', '"say ""hi""",c\n', [['say "hi"', 'c']]],
    ['a field of one doubled quote', '"""",c\n', [['"', 'c']]],
    ['a line break inside quotes', '"one\r\ntwo\nthree",c\r\n', [['one\r\ntwo\nthree', 'c']]],
    ['an empty quoted field', '"",c\n', [['', 'c']]],
    ['a quote inside a plain field', 'a "b" c,d\n', [['a "b" c', 'd']]],
    ['empty fields at both ends', ',b,\n', [['', 'b', '']]],
    ['multi-byte text', 'Åland,"پژوهش, 研究",é\n', [['Åland', 'پژوهش, 研究', 'é']]],
    ['a carriage return inside a plain field', 'a\rb,c\r\n', [['a\rb', 'c']]],
  ])('reads %s', (_, input, records) => {
    expect(recordsOf(input)).toEqual(records);
  });

  it.each([
    ['line feeds', 'a,b\nc,"d"\n'],
    ['carriage returns and line feeds', 'a,b\r\nc,"d"\r\n'],
    ['no line end after the last record', 'a,b\r\nc,"d"'],
  ])('ends records at %s', (_, input) => {
    expect(recordsOf(input)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('drops a byte-order mark at the start and keeps one anywhere else', () => {
    expect(recordsOf('\ufeffname,x\n1234-5679\ufeff,y\n')).toEqual([
      ['name', 'x'],
      ['1234-5679\ufeff', 'y'],
    ]);
  });

  it('drops a byte-order mark in front of a quoted field', () => {
    expect(recordsOf('\ufeff"a, b",c\n')).toEqual([['a, b', 'c']]);
  });

  it('reports a blank line as a record of one empty field', () => {
    expect(recordsOf('a\n\nb\n')).toEqual([['a'], [''], ['b']]);
  });

  it('finds no record in an empty file', () => {
    expect(recordsOf('')).toEqual([]);
  });

  it('numbers records from zero', () => {
    const indexes: number[] = [];
    readCsv(Buffer.from('h\n\nx\n'), (row) => indexes.push(row.index));
    expect(indexes).toEqual([0, 1, 2]);
  });

  it('answers an empty string for a column past the end of a short record', () => {
    const cells: string[] = [];
    readCsv(Buffer.from('a,b,c\nd\n'), (row) => cells.push(row.text(2)));
    expect(cells).toEqual(['c', '']);
  });

  it('reads only the bytes it was handed when they sit inside a larger buffer', () => {
    const whole = new TextEncoder().encode('skip,a,b\nskip');
    expect(recordsOf(whole.subarray(5, 9))).toEqual([['a', 'b']]);
  });

  it.each([
    ['a quote that never closes', 'a,b\nc,"d\ne,f\n', /^Record 2 opens a quote/],
    ['a file cut off just after an opening quote', 'a,"', /^Record 1 opens a quote/],
    ['text after a closing quote', 'a,b\n"c"d,e\n', /^Record 2 has text after a closing quote/],
  ])('turns down %s, naming the record', (_, input, message) => {
    const error = thrownBy(() => recordsOf(input));
    expect(error).toBeInstanceOf(SourceFileError);
    expect(error).toMatchObject({
      message: expect.stringMatching(message),
      name: 'SourceFileError',
      reason: 'malformed',
    });
  });
});

describe('kept strings', () => {
  it('come back equal, multi-byte text included', () => {
    expect(detach('پژوهش é 𝒜')).toBe('پژوهش é 𝒜');
  });

  it('are pooled by value', () => {
    const pool = new TextPool();
    expect([pool.keep('CC BY'), pool.keep('CC BY-NC'), pool.keep('CC BY'), pool.keep('')]).toEqual([
      'CC BY',
      'CC BY-NC',
      'CC BY',
      '',
    ]);
  });
});
