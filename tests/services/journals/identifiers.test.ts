/**
 * @fileoverview ISSN, DOI, and ORCID iD forms, with good and bad check digits.
 * @module tests/services/journals/identifiers.test
 */

import { describe, expect, it } from 'vitest';
import {
  extractIssnsFromTitle,
  isIssnShaped,
  issnsIn,
  normalizeDoi,
  normalizeIssn,
  normalizeOrcid,
  readDoi,
} from '@/services/journals/identifiers.js';
import { expectLinear } from '../../helpers/cpu-time.js';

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
    ['ISSN (E): 2050-084X', '2050-084X'],
    ['ISSN(P) 2050-084X', '2050-084X'],
    ['ISSN (O): 2050-084X', '2050-084X'],
    ['ISSN (L): 2050-084X', '2050-084X'],
    ['ISSN [E]: 2050-084X', '2050-084X'],
    ['(E) ISSN: 2050-084X', '2050-084X'],
    ['[P] ISSN 2050-084X', '2050-084X'],
    ['ISSN-E: 2050-084X', '2050-084X'],
    ['ISSN-P 2050-084X', '2050-084X'],
    ['ISSN-O: 2050-084X', '2050-084X'],
    ['ISSN-L: 2050-084X', '2050-084X'],
    ['ISSN (e-ISSN): 2050-084X', '2050-084X'],
    ['2050-084X (E)', '2050-084X'],
    ['2050-084X [P]', '2050-084X'],
    ['2050-084X (O)', '2050-084X'],
    ['2050-084X (L)', '2050-084X'],
    ['2050-084X (ISSN-E)', '2050-084X'],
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
    ['bare single letter prefix', 'E 2050-084X'],
    ['bare single letter prefix with colon', 'P: 2050-084X'],
    ['parenthesized single letter without ISSN prefix', '(E) 2050-084X'],
    ['bracketed single letter without ISSN prefix', '[P] 2050-084X'],
    ['bare single letter suffix', '2050-084X E'],
    ['bare single letter suffix P', '2050-084X P'],
    ['mismatched brackets on suffix', '2050-084X (E]'],
    ['non-medium letter in suffix parens', '2050-084X (A)'],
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
    ['1932-6203 (P) / 2749-988X (E)', ['1932-6203 (P)', '2749-988X (E)']],
    ['ISSN-P: 1932-6203, ISSN-E: 2749-988X', ['ISSN-P: 1932-6203', 'ISSN-E: 2749-988X']],
    ['ISSN (P): 1932-6203; ISSN (E): 2749-988X', ['ISSN (P): 1932-6203', 'ISSN (E): 2749-988X']],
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
    '(e) 2010-2015',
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

describe('extractIssnsFromTitle', () => {
  it.each<[text: string, expected: { issns: string[]; title?: string }]>([
    [
      'Journal of Project Management, ISSN 2371-8374',
      { issns: ['2371-8374'], title: 'Journal of Project Management' },
    ],
    ['eLife 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife (ISSN: 2050-084X)', { issns: ['2050-084X'], title: 'eLife' }],
    [
      'Journal of Project Management, ISSN 2371-8366 (print), 2371-8374 (online)',
      { issns: ['2371-8366', '2371-8374'], title: 'Journal of Project Management' },
    ],
    ['eLife, ISSN 2050084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife (2050-084x).', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife — 2050\u2013084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife \u2212 2050\u2011084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife / 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife: 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife (e\u2013ISSN: 2050\u2212084x)', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife [ISSN-L: 2050-084X]', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN (E): 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN(E): 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN (P): 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN (O): 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN (L): 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN [E]: 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, (E) ISSN: 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, [P] ISSN 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN-E: 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    [
      'eLife, ISSN-P: 2371-8366, ISSN-E: 2371-8374',
      { issns: ['2371-8366', '2371-8374'], title: 'eLife' },
    ],
    ['eLife, ISSN-O: 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN-L: 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN (e-ISSN): 2050-084X', { issns: ['2050-084X'], title: 'eLife' }],
    [
      'eLife, ISSN (P): 2371-8366, (E): 2371-8374',
      { issns: ['2371-8366', '2371-8374'], title: 'eLife' },
    ],
    ['eLife 2050-084X (E)', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife 2050-084X [P]', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife 2050-084X (O)', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife 2050-084X (L)', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife, ISSN-E: 2050084X', { issns: ['2050-084X'], title: 'eLife' }],
    ['2050-084X E. Smith', { issns: ['2050-084X'], title: 'E. Smith' }],
    ['eLife 2050-084X P', { issns: ['2050-084X'], title: 'eLife P' }],
    ['Section (e) 2050-084X', { issns: ['2050-084X'], title: 'Section (e)' }],
    ['Annual Report, ISSN 2012-2012', { issns: ['2012-2012'], title: 'Annual Report' }],
    [
      'Journal of Phone Studies 2050-084X',
      { issns: ['2050-084X'], title: 'Journal of Phone Studies' },
    ],
    [
      'Journal of Issue Analysis 2050-084X',
      { issns: ['2050-084X'], title: 'Journal of Issue Analysis' },
    ],
    ['Journal of Phone 2050-084X', { issns: ['2050-084X'], title: 'Journal of Phone' }],
    ['Cell 2050-084X', { issns: ['2050-084X'], title: 'Cell' }],
    ['Journal of S.P. 2050-084X', { issns: ['2050-084X'], title: 'Journal of S.P.' }],
    [
      'eLife, Tel: (02) 1932-6203, ISSN 2050-084X',
      { issns: ['2050-084X'], title: 'eLife, Tel: (02) 1932-6203' },
    ],
    [
      'eLife (https://portal.issn.org/resource/issn/2050-084X#)',
      { issns: ['2050-084X'], title: 'eLife' },
    ],
    [
      'eLife, https://portal.issn.org/resource/ISSN/2050084x',
      { issns: ['2050-084X'], title: 'eLife' },
    ],
    ['PLoS ONE, e-ISSN 1932-6203 / p-ISSN 1932-6203', { issns: ['1932-6203'], title: 'PLoS ONE' }],
    ['Signo, ISSN 1982-2014', { issns: ['1982-2014'], title: 'Signo' }],
    [
      'Signo, ISSN 0101-8604 (print), 1982-2014 (online)',
      { issns: ['0101-8604', '1982-2014'], title: 'Signo' },
    ],
    [
      'Journal of Project Management, ISSN (Online): 2371-8374; Print ISSN: 2371-8366',
      { issns: ['2371-8374', '2371-8366'], title: 'Journal of Project Management' },
    ],
    ['eLife ((ISSN 2050-084X))', { issns: ['2050-084X'], title: 'eLife' }],
    ['eLife (Cambridge, ISSN 2050-084X)', { issns: ['2050-084X'], title: 'eLife (Cambridge)' }],
    ['ISSN 2050-084X: eLife', { issns: ['2050-084X'], title: 'eLife' }],
    ['[2050-084X] eLife', { issns: ['2050-084X'], title: 'eLife' }],
    ['(ISSN 2050-084X)', { issns: ['2050-084X'] }],
    ['ISSN 2050-084X.', { issns: ['2050-084X'] }],
    ['Fake Journal 2025-2021', { issns: ['2025-2021'], title: 'Fake Journal' }],
    ['Fake Journal (ISSN 1936-1939)', { issns: ['1936-1939'], title: 'Fake Journal' }],
    ['Journal of Web 2050-084X', { issns: ['2050-084X'], title: 'Journal of Web' }],
    ['2050-084X Online Journal', { issns: ['2050-084X'], title: 'Online Journal' }],
    ['eLife 2050-084X online', { issns: ['2050-084X'], title: 'eLife' }],
    ['PLoS ONE, ISSN 1932-6203, 1932-6204', { issns: ['1932-6203'], title: 'PLoS ONE, 1932-6204' }],
    [
      'Signo, ISSN 1932-6204 (print), 1982-2014 (online)',
      { issns: ['1982-2014'], title: 'Signo, ISSN 1932-6204 (print)' },
    ],
    [
      'Fake Journal, ISSN 1932-6203, 1932-6203, 2050-084X, 2045-2322, 2041-1723',
      {
        issns: ['1932-6203', '2050-084X', '2045-2322', '2041-1723'],
        title: 'Fake Journal',
      },
    ],
    [
      'Fake Journal, ISSN 1932-6203, 2050-084X, 2045-2322, 2041-1723, 1741-7015',
      {
        issns: ['1932-6203', '2050-084X', '2045-2322', '2041-1723'],
        title: 'Fake Journal, 1741-7015',
      },
    ],
  ])('extracts from %j', (text, expected) => {
    expect(extractIssnsFromTitle(text)).toEqual(expected);
  });

  it.each([
    ['bare rising year pair', 'Fake Journal (1936-1939)'],
    ['bare same-year pair (2012-2012)', 'Annual Report 2012-2012'],
    ['bare same-year pair (1994-1994)', 'Proceedings 1994-1994'],
    ['bare same-year pair (2007-2007)', 'Yearbook 2007-2007'],
    ['enumeration label before rising year pair', 'Section (e) 2010-2015'],
    ['enumeration label before compact number', 'Section (e) 2050084X'],
    ['ISBN prefix', 'Journal ISBN 1932-6203'],
    ['ISBN-13 prefix', 'Journal ISBN-13: 1932-6203'],
    ['ISBN-10 prefix', 'Journal ISBN-10 1932-6203'],
    ['ISMN prefix', 'Score ISMN: 1932-6203'],
    ['ISNI prefix', 'Author ISNI 1932-6203'],
    ['ORCID prefix', 'Author ORCID: 1932-6203'],
    ['OCLC prefix', 'Catalog OCLC #1932-6203'],
    ['LCCN prefix', 'Record LCCN: 1932-6203'],
    ['PMID prefix', 'Article PMID 1932-6203'],
    ['PMCID prefix', 'Article PMCID: 1932-6203'],
    ['arXiv prefix', 'Preprint arXiv:1932-6203'],
    ['Tel prefix with space', 'Office Tel 1932-6203'],
    ['Tel prefix with area code', 'Office Tel: (02) 1932-6203'],
    ['Telephone prefix with intl area code', 'Office Telephone: (+886-2) 1932-6203'],
    ['Tel prefix with country code', 'Office Tel +1 1932-6203'],
    ['Fax prefix with area code', 'Office Fax: (03) 1932-6203'],
    ['P.O. Box prefix', 'Publisher P.O. Box 1932-6203'],
    ['PO Box prefix with colon', 'Publisher PO Box: 1932-6203'],
    ['pp. prefix', 'Journal, pp. 1932-6203'],
    ['vol. prefix', 'Journal, vol. 1932-6203'],
    ['no. prefix', 'Journal, no. 1932-6203'],
    ['ext. prefix', 'Office, ext. 1932-6203'],
    ['Phone prefix with colon', 'Contact Phone: 1932-6203'],
    ['Phone prefix with parenthetical area code', 'Contact Phone (02) 1932-6203'],
    ['Phone prefix with intl parenthetical area code', 'Contact Phone (+886-2) 1932-6203'],
    ['Ph. prefix', 'Contact Ph. 1932-6203'],
    ['Mobile prefix with colon and area code', 'Contact Mobile: (555) 1932-6203'],
    ['Cell prefix with colon', 'Contact Cell: 1932-6203'],
    ['Pages prefix with colon', 'Review, Pages: 1932-6203'],
    ['Volume prefix with colon', 'Review, Volume: 1932-6203'],
    ['Number prefix with hash', 'Review, Number #1932-6203'],
    ['Issue prefix with hash', 'Review, Issue #1932-6203'],
    ['Zip prefix with colon', 'Address Zip: 1932-6203'],
    ['Box prefix with hash', 'Address Box #1932-6203'],
    ['p. prefix', 'Review, p. 1932-6203'],
    ['bare rising year pair matching a real ISSN', 'Signo 1982-2014'],
    ['bad check digit', 'Fake Journal, ISSN 1932-6204'],
    ['bare 8-digit number without label', 'eLife 2050084X'],
    ['unlabeled spaced dash', 'Report 2025 - 2021'],
    ['letter glued before digits', 'Code A2050-084X'],
    ['ORCID iD', 'Author 0000-0002-1825-0097'],
    ['hyphen-chained numbers', 'ISBN 978-2050-084X-1'],
    ['non-ISSN URL', 'Journal https://example.org/2050-084X'],
    ['colon-glued non-ISSN URL', 'eLife:https://example.org/2050-084X'],
    ['DOI containing ISSN-shaped digits', 'Article doi:10.1371/2050-084X'],
    ['bare DOI', 'Article 10.1371/2050-084X'],
    ['year range after an unrelated ISSN label', 'Fake Journal, ISSN 1932-6204 (1936-1939)'],
    ['plain title', 'PLoS ONE'],
    ['blank', '   '],
  ])('returns undefined for %s (%j)', (_, text) => {
    expect(extractIssnsFromTitle(text)).toBeUndefined();
  });

  it('handles 500-char adversarial titles cleanly', () => {
    const repeatedLabels = `${'ISSN (online): '.repeat(30)}eLife 2050-084X`.slice(0, 500);
    expect(extractIssnsFromTitle(repeatedLabels)?.issns).toEqual(['2050-084X']);
    const nestedOpeners = `${'('.repeat(240)}ISSN 2050-084X${')'.repeat(240)}`;
    expect(extractIssnsFromTitle(nestedOpeners)).toEqual({ issns: ['2050-084X'] });
  });

  const WORST_CASES: readonly (readonly [name: string, build: (chars: number) => string])[] = [
    ['repeated unclosed openers', (chars) => `${'('.repeat(chars - 15)}ISSN 2050-084X`],
    [
      'nested brackets around an ISSN',
      (chars) => `${'('.repeat((chars - 14) / 2)}ISSN 2050-084X${')'.repeat((chars - 14) / 2)}`,
    ],
    [
      'repeated ISSN labels',
      (chars) => `${'ISSN (online): '.repeat(Math.floor(chars / 15))}2050-084X`,
    ],
    [
      'repeated single-letter ISSN labels',
      (chars) => `${'ISSN (E): '.repeat(Math.floor(chars / 10))}2050-084X`,
    ],
    [
      'repeated phone prefixes',
      (chars) => `${'Tel: (+886-2) '.repeat(Math.floor(chars / 14))}1932-6203`,
    ],
    [
      'repeated invalid check digits',
      (chars) => `${'ISSN 1932-6204, '.repeat(Math.floor(chars / 16))}2050-084X`,
    ],
    ['repeated duplicate valid ISSNs', (chars) => '2050-084X, '.repeat(Math.floor(chars / 11))],
    ['overlapping bracket prefixes', (chars) => `${' (a '.repeat(Math.floor(chars / 4))}2050-084X`],
    ['long digit run', (chars) => `${'1'.repeat(chars - 10)} 2050-084X`],
    [
      'long line ending in a newline',
      (chars) => `${'eLife '.repeat(Math.floor(chars / 6))}\n2050-084X`,
    ],
    ['repeated CRLF lines', (chars) => `${'a\r\n'.repeat(Math.floor(chars / 3))}ISSN 2050-084X`],
  ];

  it.each(WORST_CASES)(
    'runs in linear time for %s',
    (_, build) => {
      expectLinear((chars) => {
        const text = build(chars);
        return () => extractIssnsFromTitle(text);
      });
    },
    0,
  );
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
