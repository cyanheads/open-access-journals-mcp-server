/**
 * @fileoverview The input helpers and the shared policy filters: blanks, values
 * sent as text, lists, and what is turned down.
 * @module tests/mcp-server/tools/helpers/schemas.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  blankAsUnset,
  booleanInput,
  listInput,
  namesInput,
  numberInput,
  policyFilterShape,
} from '@/mcp-server/tools/definitions/_schemas.js';
import { resolveCountries, STATIC_ENTRIES } from '@/services/journals/vocabulary.js';

const filters = z.object(policyFilterShape);

describe('blankAsUnset', () => {
  const schema = blankAsUnset(z.string().max(5).optional());

  it.each([
    ['', undefined],
    [' \t\n', undefined],
    [undefined, undefined],
    ['  abc ', 'abc'],
  ])('reads %j as %j', (given, value) => {
    expect(schema.parse(given)).toBe(value);
  });

  it('measures the text without the space around it', () => {
    expect(schema.parse('  abcde  ')).toBe('abcde');
    expect(schema.safeParse('abcdef').success).toBe(false);
  });

  it('lets a default stand in for a blank', () => {
    expect(blankAsUnset(z.enum(['a', 'b']).default('b')).parse(' ')).toBe('b');
  });
});

describe('numberInput', () => {
  const schema = numberInput(z.number().optional());

  it.each([
    ['25', 25],
    [' 12 ', 12],
    ['99.5', 99.5],
    ['-3', -3],
    ['', undefined],
    [7, 7],
  ])('reads %j as %j', (given, value) => {
    expect(schema.parse(given)).toBe(value);
  });

  it.each(['01', '1e3', '1,200', '0x10', 'ten', 'NaN', 'Infinity'])('turns down %j', (given) => {
    expect(schema.safeParse(given).success).toBe(false);
  });
});

describe('booleanInput', () => {
  it.each([
    [true, true],
    ['true', true],
    [' false ', false],
    ['', undefined],
    [undefined, undefined],
  ])('reads %j as %j', (given, value) => {
    expect(booleanInput().parse(given)).toBe(value);
  });

  it.each(['yes', 'maybe', 1, 0])('turns down %j', (given) => {
    expect(booleanInput().safeParse(given).success).toBe(false);
  });
});

describe('listInput', () => {
  const schema = listInput(z.array(z.string()).optional());

  it.each<[given: unknown, list: string[] | undefined]>([
    [
      ['BR', ' ar '],
      ['BR', 'ar'],
    ],
    [['BR', '', '  '], ['BR']],
    [['', ' '], undefined],
    [[], undefined],
    ['', undefined],
    [undefined, undefined],
    ['Brazil', ['Brazil']],
    ['["es", "pt", ""]', ['es', 'pt']],
    ['[]', undefined],
    ['[Zeitschrift', ['[Zeitschrift']],
  ])('reads %j as %j', (given, list) => {
    expect(schema.parse(given)).toEqual(list);
  });

  it.each([5, { a: 1 }, [5]])('turns down %j', (given) => {
    expect(schema.safeParse(given).success).toBe(false);
  });
});

describe('namesInput', () => {
  it('leaves a comma-separated string whole for the vocabulary to split', () => {
    expect(namesInput().parse('Iran, Islamic Republic of, TR')).toEqual([
      'Iran, Islamic Republic of, TR',
    ]);
  });

  it('takes 50 entries, blank ones not counted, and turns down 51', () => {
    const entries = (count: number) => Array.from({ length: count }, (_, i) => `Name ${i}`);
    expect(namesInput().parse([...entries(50), ''])).toHaveLength(50);
    expect(namesInput().safeParse(entries(51)).success).toBe(false);
  });

  it('holds each entry to the length it is given', () => {
    expect(namesInput(5).safeParse(['abcde']).success).toBe(true);
    expect(namesInput(5).safeParse(['abcdef']).success).toBe(false);
  });
});

describe('the policy filters', () => {
  it('are all optional, with USD as the currency', () => {
    expect(filters.parse({})).toEqual({ apc_currency: 'USD' });
  });

  it('read a form with every field blank as no filter', () => {
    const blank = Object.fromEntries(Object.keys(policyFilterShape).map((name) => [name, '']));
    expect(filters.parse(blank)).toEqual({ apc_currency: 'USD' });
    const spaces = Object.fromEntries(Object.keys(policyFilterShape).map((name) => [name, '  ']));
    expect(filters.parse(spaces)).toEqual({ apc_currency: 'USD' });
  });

  it('take each value in the form its type promises, or as text', () => {
    const parsed = {
      added_since: '2024-02-29',
      apc_currency: 'EUR',
      author_keeps_copyright: true,
      country: ['BR', 'AR'],
      fees: 'none',
      institution: ['Chinese Academy of Sciences'],
      language: ['es'],
      license: ['CC BY', 'CC0'],
      max_apc: 500,
      max_weeks: 12,
      preserved: false,
      publisher: ['Elsevier'],
      review_process: ['Double anonymous peer review'],
      subject: ['Medicine'],
      waiver: true,
    };
    expect(filters.parse(parsed)).toEqual(parsed);
    expect(
      filters.parse({
        added_since: ' 2024-02-29 ',
        apc_currency: 'eur',
        author_keeps_copyright: 'true',
        country: '["BR","AR"]',
        fees: ' none',
        institution: 'Chinese Academy of Sciences',
        language: 'es',
        license: 'cc-by, CC0 1.0',
        max_apc: '500',
        max_weeks: '12',
        preserved: 'false',
        publisher: 'Elsevier',
        review_process: ['Double-blind', 'double anonymous'],
        subject: ['Medicine', ''],
        waiver: 'true',
      }),
    ).toEqual(parsed);
  });

  it.each([
    { fees: 'free' },
    { max_apc: -1 },
    { max_apc: '500 USD' },
    { apc_currency: 'EURO' },
    { apc_currency: '€' },
    { license: ['CC BY', 'MIT'] },
    { review_process: 'triple blind' },
    { max_weeks: 0 },
    { max_weeks: 1.5 },
    { waiver: 'yes' },
    { added_since: '2026-02-30' },
    { added_since: '2024' },
    { added_since: 'last year' },
  ])('turn down %j', (input) => {
    expect(filters.safeParse(input).success).toBe(false);
  });

  it('take a comma-separated string of 50 names, as they take a list of 50', () => {
    const names = STATIC_ENTRIES.countries.slice(0, 50).map(({ value }) => value);
    const { country } = filters.parse({ country: names.join(', ') });
    expect(resolveCountries(country ?? []).resolved).toHaveLength(50);
  });

  it('turn down more than 50 licenses in one string', () => {
    const list = Array.from({ length: 51 }, (_, i) => `License ${i}`).join(', ');
    expect(() => filters.parse({ license: list })).toThrow();
  });

  it('advertise a description for every input and none as required', () => {
    const { properties, required } = z.toJSONSchema(filters, { io: 'input' });
    expect(required ?? []).toEqual([]);
    for (const name of Object.keys(policyFilterShape)) {
      expect(properties?.[name], name).toMatchObject({ description: expect.stringMatching(/\w/) });
    }
    expect(properties?.apc_currency).toMatchObject({ default: 'USD' });
    expect(properties?.institution).toMatchObject({
      description: expect.stringMatching(/accents folded.*Sao Paulo.*São Paulo/i),
    });
    expect(properties?.institution).not.toMatchObject({
      description: expect.stringMatching(/accents count/i),
    });
    expect(properties?.country).toMatchObject({
      description: expect.stringMatching(/three-letter.*U\.S\.A\..*aliases/i),
    });
    expect(properties?.language).toMatchObject({
      description: expect.stringMatching(/pt-BR.*zh-Hans.*not the publisher country/i),
    });
  });

  it('read institution as a list without splitting commas and cap it at 50', () => {
    expect(filters.parse({ institution: 'Universidade de São Paulo, Campus' })).toMatchObject({
      institution: ['Universidade de São Paulo, Campus'],
    });
    expect(
      filters.parse({ institution: '["Chinese Academy of Sciences", "University of Warsaw"]' }),
    ).toMatchObject({
      institution: ['Chinese Academy of Sciences', 'University of Warsaw'],
    });
    expect(filters.parse({ institution: '' })).toEqual({ apc_currency: 'USD' });
    const fifty = Array.from({ length: 50 }, (_, i) => `Society ${i}`);
    expect(filters.parse({ institution: fifty }).institution).toHaveLength(50);
    expect(filters.safeParse({ institution: [...fifty, 'Society 50'] }).success).toBe(false);
  });
});
