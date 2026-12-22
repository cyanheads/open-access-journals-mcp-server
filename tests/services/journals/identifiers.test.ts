/**
 * @fileoverview ISSN, DOI, and ORCID iD forms, with good and bad check digits.
 * @module tests/services/journals/identifiers.test
 */

import { describe, expect, it } from 'vitest';
import {
  isIssnShaped,
  normalizeDoi,
  normalizeIssn,
  normalizeOrcid,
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
