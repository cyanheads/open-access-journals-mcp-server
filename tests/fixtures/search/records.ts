/**
 * @fileoverview Journals and articles for the live searches: one of each that
 * fills every field, one that holds only what the upstream always sends, and
 * builders for the rest. People and texts are invented, under ISSNs, DOIs, and
 * ORCID iDs that nobody holds.
 * @module tests/fixtures/search/records
 */

import type { RawRecord } from '../../helpers/fixtures.js';
import { recordId, sparseRecord } from '../../helpers/simulated-index.js';

/** Valid ORCID iDs below the range that is assigned. */
export const ORCID = {
  amara: '0000-0000-1000-0021',
  ilse: '0000-0000-1000-0013',
  nobody: '0000-0000-1000-0048',
  teodor: '0000-0000-1000-003X',
} as const;

/** Midnight on a day of 2025, counted from 1. A later day is added later. */
export function onDay(day: number): string {
  return new Date(Date.UTC(2025, 0, day)).toISOString().replace('.000', '');
}

/** An article with one DOI. */
export function withDoi(seed: string, ...dois: string[]): RawRecord {
  return sparseRecord(seed, {
    identifier: dois.map((id) => ({ id, type: 'doi' })),
    title: seed,
  });
}

/** Files a record under subject codes, the ones above them included, as the index does. */
export function filedUnder(record: RawRecord, ...codes: string[]): RawRecord {
  return { ...record, index: { schema_codes_tree: codes.map((code) => `LCC:${code}`) } };
}

/** An APC with the highest price in each currency. */
export function charging(...max: (readonly [price: number, currency: string])[]) {
  return { apc: { has_apc: true, max: max.map(([price, currency]) => ({ currency, price })) } };
}

/** The ISSNs its article carries too. Its end date is still to come. */
export const RICH_JOURNAL: RawRecord = {
  ...sparseRecord(
    'rich journal',
    {
      alternative_title: 'Tidvattensbrev',
      apc: {
        has_apc: true,
        max: [
          { currency: 'USD', price: 1_250 },
          { currency: 'EUR', price: 1_140 },
        ],
      },
      copyright: { author_retains: true },
      discontinued_date: '2027-01-31',
      editorial: { review_process: ['Double anonymous peer review', 'Open peer review'] },
      eissn: '0000-0027',
      is_replaced_by: ['0000-0035'],
      keywords: ['reef'],
      language: ['EN', 'SV'],
      license: [{ type: 'CC BY' }, { type: 'CC BY-NC' }],
      other_charges: { has_other_charges: false },
      pissn: '0000-0019',
      preservation: { has_preservation: false },
      publication_time_weeks: 17,
      publisher: { country: 'SE', name: 'Skerry Academic Society' },
      ref: { journal: 'https://tidal.example.org/' },
      subject: [
        { code: 'GC1-1581', scheme: 'LCC', term: 'Oceanography' },
        { code: 'QL1-991', scheme: 'LCC', term: 'Zoology' },
      ],
      title: 'Tidal Letters',
      waiver: { has_waiver: true },
    },
    '2019-03-07T08:09:10Z',
  ),
  admin: { last_full_review: '2024-05-16T00:00:00Z' },
};

export const RICH_JOURNAL_ROW = {
  added_on: '2019-03-07',
  alternative_title: 'Tidvattensbrev',
  author_keeps_copyright: true,
  country: 'Sweden',
  discontinued_on: '2027-01-31',
  fees: {
    apc: true,
    apc_prices: [
      { amount: 1_250, currency: 'USD' },
      { amount: 1_140, currency: 'EUR' },
    ],
    other_charges: false,
    waiver: true,
  },
  homepage: 'https://tidal.example.org/',
  issns: { electronic: '0000-0027', print: '0000-0019' },
  languages: ['English', 'Swedish'],
  last_full_review: '2024-05-16',
  licenses: ['CC BY', 'CC BY-NC'],
  preserved: false,
  publisher: 'Skerry Academic Society',
  record_url: `https://doaj.org/toc/${recordId('rich journal')}`,
  replaced_by: ['0000-0035'],
  review_process: ['Double anonymous peer review', 'Open peer review'],
  subjects: ['Oceanography', 'Zoology'],
  title: 'Tidal Letters',
  weeks_to_publication: 17,
};

/** A record of only a title and one ISSN, which is the least a journal has. */
export const SPARSE_JOURNAL = sparseRecord(
  'sparse journal',
  { eissn: '0000-0043', title: 'Reef Notes' },
  '2020-04-05T00:00:00Z',
);

export const SPARSE_JOURNAL_ROW = {
  added_on: '2020-04-05',
  fees: { apc_prices: [] },
  issns: { electronic: '0000-0043' },
  languages: [],
  licenses: [],
  record_url: `https://doaj.org/toc/${recordId('sparse journal')}`,
  review_process: [],
  subjects: [],
  title: 'Reef Notes',
};

/** What a sparse journal's row says, by label. */
export const SPARSE_JOURNAL_TEXT = {
  'Authors keep copyright': 'not recorded',
  Country: 'not recorded',
  Fees: 'APC not recorded; other charges not recorded; waiver policy not recorded',
  Homepage: 'not recorded',
  ISSN: 'print not recorded, electronic 0000-0043',
  Languages: 'not recorded',
  'Last full review': 'not recorded',
  Licenses: 'not recorded',
  'Peer review': 'not recorded',
  Preserved: 'not recorded',
  Publisher: 'not recorded',
  Subjects: 'not recorded',
  'Weeks to publication': 'not recorded',
};

/** The authors after the first two, who have a name and nothing else. */
const CREW = [
  'Oskar Lindqvane',
  'Petra Saltmarsh',
  'Quill Anders-Bay',
  'Ruben Tidemark',
  'Sunniva Kelp',
  'Tarek Shoalwater',
  'Ursa Brinefield',
  'Viggo Estuarson',
  'Wilma Driftwood',
  'Xenia Harbourne',
];

export const TWELVE_AUTHORS = ['Ilse Varnholt', 'Teodor Maskelund', ...CREW];

/** Twelve authors, one ORCID iD in each of the two forms the index holds. */
export const RICH_ARTICLE = sparseRecord(
  'rich article',
  {
    abstract: 'Background: an invented survey.\n\nResults: 341 invented corals.',
    author: [
      {
        affiliations: ['Skerry Marine Station, Sweden', 'University of Example'],
        name: 'Ilse Varnholt',
        orcid_id: `https://orcid.org/${ORCID.ilse}`,
      },
      { name: 'Teodor Maskelund', orcid_id: `http://orcid.org/${ORCID.teodor}` },
      ...CREW.map((name) => ({ name })),
    ],
    end_page: '877',
    identifier: [
      { id: '0000-0027', type: 'eissn' },
      { id: '10.5555/Tidal.2026.0042', type: 'doi' },
    ],
    journal: {
      country: 'SE',
      issns: ['0000-0019', '0000-0027'],
      number: '9',
      publisher: 'Skerry Academic Society',
      title: 'Tidal Letters',
      volume: '53',
    },
    keywords: ['reef', 'cold water'],
    link: [
      {
        content_type: 'application/pdf',
        type: 'fulltext',
        url: 'https://tidal.example.org/42.pdf',
      },
      { type: 'fulltext', url: 'https://tidal.example.org/42' },
    ],
    month: '11',
    start_page: '866',
    title: 'Corals of a Cold Reef',
    year: '2026',
  },
  '2026-11-20T00:00:00Z',
);

/** The row as every search returns it. `include` and author criteria add to it. */
export const RICH_ARTICLE_ROW = {
  author_count: 12,
  authors: TWELVE_AUTHORS.slice(0, 10),
  added_on: '2026-11-20',
  doi: '10.5555/tidal.2026.0042',
  full_text: [
    { content_type: 'application/pdf', url: 'https://tidal.example.org/42.pdf' },
    { url: 'https://tidal.example.org/42' },
  ],
  journal: {
    issns: ['0000-0019', '0000-0027'],
    issue: '9',
    pages: '866-877',
    publisher: 'Skerry Academic Society',
    title: 'Tidal Letters',
    volume: '53',
  },
  month: 11,
  record_url: `https://doaj.org/article/${recordId('rich article')}`,
  title: 'Corals of a Cold Reef',
  year: 2026,
};

export const RICH_ARTICLE_EXTRAS = {
  abstract: 'Background: an invented survey.\n\nResults: 341 invented corals.',
  affiliations: ['Skerry Marine Station, Sweden', 'University of Example'],
  author_details: [
    {
      affiliation_numbers: [1, 2],
      name: 'Ilse Varnholt',
      orcid: ORCID.ilse,
    },
    { name: 'Teodor Maskelund', orcid: ORCID.teodor },
    ...CREW.map((name) => ({ name })),
  ],
  keywords: ['reef', 'cold water'],
};

/** An article with its own ID and creation time, and one keyword to find it by. */
export const SPARSE_ARTICLE: RawRecord = {
  bibjson: { keywords: ['reef'] },
  created_date: '2020-04-05T00:00:00Z',
  id: recordId('sparse article'),
};

export const SPARSE_ARTICLE_ROW = {
  added_on: '2020-04-05',
  author_count: 0,
  authors: [],
  full_text: [],
  journal: { issns: [] },
  record_url: `https://doaj.org/article/${recordId('sparse article')}`,
};
