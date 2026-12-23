/**
 * @fileoverview ISSN, DOI, and ORCID iD forms, with good and bad check digits.
 * @module tests/services/journals/identifiers.test
 */

import { describe, expect, it } from 'vitest';
import {
  isIssnShaped,
  issnsIn,
  normalizeDoi,
  normalizeIssn,
  normalizeOrcid,
  readDoi,
} from '@/services/journals/identifiers.js';

describe('normalizeIssn', () => {
  it.each([
    ['1932-6203', '1932-6203'],
    ['19326203', '1932-6203'],
    ['  1932-6203 ', '1932-6203'],
    ['1932 - 6203', '1932-6203'],
    ['1932\u20136203', '1932-6203'],
    ['1932\u20116203', '1932-6203'],
    ['1932\u22126203', '1932-6203'],
    ['ISSN 1932-6203', '1932-6203'],
    ['issn: 1932-6203', '1932-6203'],
    ['eISSN 1932-6203', '1932-6203'],
    ['e-ISSN: 1932-6203', '1932-6203'],
    ['pISSN 1932-6203', '1932-6203'],
    ['ISSN-L 1932-6203', '1932-6203'],
    ['1932-6203 (online)', '1932-6203'],
    ['1932-6203 (Print)', '1932-6203'],
    ['1932-6203 [electronic]', '1932-6203'],
    ['1932-6203 (eISSN)', '1932-6203'],
    ['ISSN: 1932-6203 online', '1932-6203'],
    ['ISSN (Online): 1932-6203', '1932-6203'],
    ['Online ISSN 1932-6203', '1932-6203'],
    ['https://portal.issn.org/resource/ISSN/1932-6203', '1932-6203'],
    ['https://portal.issn.org/resource/issn/1932-6203#', '1932-6203'],
    ['2749-988X', '2749-988X'],
    ['2749-988x', '2749-988X'],
    ['2749988x', '2749-988X'],
    // Weighted sum 110, so the check digit is 0.
    ['2075-2180', '2075-2180'],
  ])('reads %j', (text, issn) => {
    expect(normalizeIssn(text)).toBe(issn);
  });

  it.each([
    ['a wrong check digit', '1932-6204'],
    ['X where a digit belongs', '1932-620X'],
    ['a digit where X belongs', '2749-9880'],
    ['X inside the number', '193X-6203'],
    ['seven digits', '1932-620'],
    ['nine digits', '1932-62033'],
    ['two ISSNs', '1932-6203, 2045-2322'],
    ['words after it', '1932-6203 PLoS ONE'],
    ['an address elsewhere', 'https://example.org/1932-6203'],
    ['a title', 'PLoS ONE'],
    ['a blank', ''],
  ])('turns down %s', (_, text) => {
    expect(normalizeIssn(text)).toBeUndefined();
  });
});

describe('isIssnShaped', () => {
  it.each(['1932-6204', '19326203', 'ISSN 2749-988x'])('is true for %j', (text) => {
    expect(isIssnShaped(text)).toBe(true);
  });

  it.each(['1932', '2001 A Space Odyssey', '1932-62033', ''])('is false for %j', (text) => {
    expect(isIssnShaped(text)).toBe(false);
  });
});

describe('issnsIn', () => {
  it.each<[text: string, issns: string[]]>([
    [' ISSN 1932-6203 ', ['ISSN 1932-6203']],
    [
      'https://portal.issn.org/resource/ISSN/1932-6203',
      ['https://portal.issn.org/resource/ISSN/1932-6203'],
    ],
    ['1932-6203,2749-988X', ['1932-6203', '2749-988X']],
    ['19326203/2749988x', ['19326203', '2749988x']],
    ['1932-6203 (print) / 2749-988X (online)', ['1932-6203 (print)', '2749-988X (online)']],
    ['ISSN: 1932-6203 / eISSN: 2749-988X', ['ISSN: 1932-6203', 'eISSN: 2749-988X']],
    ['1932-6203 2749-988X | 2075-2180', ['1932-6203', '2749-988X', '2075-2180']],
    // The check digit is for the caller to judge.
    ['1932-6204; 2749-988X', ['1932-6204', '2749-988X']],
  ])('reads %j', (text, issns) => {
    expect(issnsIn(text)).toEqual(issns);
  });

  it.each([
    'PLoS ONE',
    'PLoS ONE / 1932-6203',
    '1932-6203, PLoS ONE',
    'Acta A/B',
    '2001 / 2010',
    ' , ',
    '',
  ])('turns down %j', (text) => {
    expect(issnsIn(text)).toBeUndefined();
  });

  // As much text as the longest input takes. Work that grows with the square of the length runs into the timeout.
  it.each([
    ['spaces', `1932-6203${' '.repeat(25_000)}x`],
    ['slashes', `1932-6203${' / '.repeat(8_000)}x`],
    ['digits', '1'.repeat(25_000)],
  ])('turns down a long run of %s in time', (_, text) => {
    for (let count = 0; count < 50; count++) expect(issnsIn(text)).toBeUndefined();
  });
});

describe('normalizeDoi', () => {
  it.each([
    ['10.1371/journal.pone.0185809', '10.1371/journal.pone.0185809'],
    ['10.1371/Journal.PONE.0185809', '10.1371/journal.pone.0185809'],
    [' doi:10.1000/182 ', '10.1000/182'],
    ['DOI: 10.1000/182', '10.1000/182'],
    ['https://doi.org/10.1000/182', '10.1000/182'],
    ['http://dx.doi.org/10.1000/182', '10.1000/182'],
    ['doi.org/10.1000/182', '10.1000/182'],
    [
      '10.1002/(sici)1096-8644(199601)99:1<1::aid-ajpa1>3.0.co;2-1',
      '10.1002/(sici)1096-8644(199601)99:1<1::aid-ajpa1>3.0.co;2-1',
    ],
    ['https://doi.org/10.1002/a%3C1::aid%3E3', '10.1002/a<1::aid>3'],
    ['10.1000/a%3Cb', '10.1000/a%3cb'],
    ['https://doi.org/10.1000/100%', '10.1000/100%'],
  ])('reads %j', (text, doi) => {
    expect(normalizeDoi(text)).toBe(doi);
  });

  it.each([
    ['no suffix', '10.1000/'],
    ['no prefix', 'journal.pone.0185809'],
    ['another registry', '11.1000/182'],
    ['a prefix of three digits', '10.100/182'],
    ['a space inside', '10.1000/1 82'],
    ['another site', 'https://example.org/10.1000/182'],
    ['a blank', ''],
  ])('turns down %s', (_, text) => {
    expect(normalizeDoi(text)).toBeUndefined();
  });
});

describe('readDoi', () => {
  it.each<[text: string, forms: string[] | undefined]>([
    ['10.1000/182', ['10.1000/182']],
    ['10.1000/182.', ['10.1000/182', '10.1000/182.']],
    ['10.1000/Alpha,', ['10.1000/alpha', '10.1000/alpha,']],
    ['10.1000/182;', ['10.1000/182', '10.1000/182;']],
    ['10.1000/182).', ['10.1000/182', '10.1000/182).']],
    ['10.1000/182"', ['10.1000/182', '10.1000/182"']],
    ['(10.1000/182)', ['10.1000/182']],
    ['[doi:10.1000/182].', ['10.1000/182']],
    ['<https://doi.org/10.1000/182>', ['10.1000/182']],
    ['doi.org/10.1000/182/', ['10.1000/182', '10.1000/182/']],
    ['https://doi.org/10.1000/182?utm_source=x', ['10.1000/182', '10.1000/182?utm_source=x']],
    ['https://doi.org/10.1000/182#abstract', ['10.1000/182', '10.1000/182#abstract']],
    // A question mark is part of a bare DOI, and an encoded one of any.
    ['10.1000/a?b', ['10.1000/a?b']],
    ['https://doi.org/10.1000/a%3Fb', ['10.1000/a?b']],
    // Brackets that close what the DOI itself opens belong to it.
    ['10.1016/S0140-6736(05)', ['10.1016/s0140-6736(05)']],
    ['10.1016/S0140-6736(05)).', ['10.1016/s0140-6736(05)', '10.1016/s0140-6736(05)).']],
    [
      '10.1002/(sici)1096-8644(199601)99:1<1::aid-ajpa1>3.0.co;2-1',
      ['10.1002/(sici)1096-8644(199601)99:1<1::aid-ajpa1>3.0.co;2-1'],
    ],
    // Nothing would be left of it.
    ['10.1000/.', ['10.1000/.']],
    ['Reef Fish Counts', undefined],
    ['(11.1000/182)', undefined],
    ['', undefined],
  ])('reads %j', (text, forms) => {
    expect(readDoi(text)).toEqual(forms);
  });

  // As many and as long as one call takes. Work that grows with the square of the length runs into the timeout.
  it.each([
    ['closing brackets', `10.5555/a${')'.repeat(2_030)}`, '10.5555/a'],
    [
      'slashes in a link',
      `https://doi.org/10.5555/a${'/'.repeat(2_000)}b`,
      `10.5555/a${'/'.repeat(2_000)}b`,
    ],
  ])('reads a thousand DOIs with a long run of %s', (_, text, likeliest) => {
    for (let count = 0; count < 1_000; count++) expect(readDoi(text)?.[0]).toBe(likeliest);
  });
});

describe('normalizeOrcid', () => {
  it.each([
    ['0000-0002-1825-0097', '0000-0002-1825-0097'],
    ['0000000218250097', '0000-0002-1825-0097'],
    [' https://orcid.org/0000-0002-1825-0097 ', '0000-0002-1825-0097'],
    ['http://orcid.org/0000-0002-1825-0097/', '0000-0002-1825-0097'],
    ['orcid.org/0000-0002-1825-0097', '0000-0002-1825-0097'],
    ['ORCID: 0000-0002-1825-0097', '0000-0002-1825-0097'],
    ['0000\u20130002\u20131825\u20130097', '0000-0002-1825-0097'],
    ['0000-0002-1694-233X', '0000-0002-1694-233X'],
    ['https://orcid.org/0000-0002-1694-233x', '0000-0002-1694-233X'],
  ])('reads %j', (text, orcid) => {
    expect(normalizeOrcid(text)).toBe(orcid);
  });

  it.each([
    ['a wrong check digit', '0000-0002-1825-0098'],
    ['a digit where X belongs', '0000-0002-1694-2330'],
    ['too few digits', '0000-0002-1825'],
    ['another site', 'https://example.org/0000-0002-1825-0097'],
    ['a name', 'Josiah Carberry'],
    ['a blank', ''],
  ])('turns down %s', (_, text) => {
    expect(normalizeOrcid(text)).toBeUndefined();
  });
});
