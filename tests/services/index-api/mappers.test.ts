/**
 * @fileoverview The rows callers see, from full and sparse index records. Rows
 * are compared strictly: a key set to `undefined` is not an absent key.
 * @module tests/services/index-api/mappers.test
 */

import { describe, expect, it } from 'vitest';
import {
  type ArticleRowOptions,
  type AuthorCriteria,
  recordDois,
  toArticleRow,
  toJournalPolicy,
  toJournalRow,
} from '@/services/index-api/mappers.js';
import { ArticleRecordSchema, JournalRecordSchema } from '@/services/index-api/records.js';
import { fixtureRecord, type RawRecord } from '../../helpers/fixtures.js';
import { sparseRecord } from '../../helpers/simulated-index.js';

const PLOS_ONE = 'index-api/journal-search-one-issn.json';
const DISCONTINUED = 'index-api/journal-search-discontinued.json';
const SUCCESSORS = 'index-api/journal-search-replaces.json';
const ORCID_PAIR = 'index-api/article-search-orcid-two-forms.json';
const TOPIC = 'index-api/article-search-topic-page.json';

const journalRow = (record: RawRecord) => toJournalRow(JournalRecordSchema.parse(record));
const journalPolicy = (record: RawRecord) => toJournalPolicy(JournalRecordSchema.parse(record));
const articleRow = (record: RawRecord, options?: ArticleRowOptions) =>
  toArticleRow(ArticleRecordSchema.parse(record), options);

describe('a journal row', () => {
  it('names every field of a full record', () => {
    expect(journalRow(fixtureRecord(PLOS_ONE))).toStrictEqual({
      added_on: '2007-03-30',
      alternative_title: 'PLOS ONE',
      author_keeps_copyright: true,
      country: 'United States',
      fees: {
        apc: true,
        apc_prices: [{ amount: 2477, currency: 'USD' }],
        other_charges: false,
        waiver: true,
      },
      homepage: 'https://journals.plos.org/plosone/',
      issns: { electronic: '1932-6203' },
      languages: ['English'],
      licenses: ['CC BY'],
      preserved: true,
      publisher: 'Public Library of Science (PLoS)',
      record_url: 'https://doaj.org/toc/2fdf1470373343b7bd4f825179c685f5',
      review_process: ['Single anonymous peer review'],
      subjects: ['Medicine', 'Science'],
      title: 'PLoS ONE',
      weeks_to_publication: 29,
    });
  });

  it('marks a discontinued journal, its successor, and its last review', () => {
    expect(journalRow(fixtureRecord(DISCONTINUED))).toMatchObject({
      added_on: '2016-02-03',
      discontinued_on: '2015-12-31',
      last_full_review: '2024-02-29',
      preserved: false,
      replaced_by: ['2525-7870'],
    });
  });

  it('quotes the highest charge in each currency, in the order of the record', () => {
    expect(journalRow(fixtureRecord(SUCCESSORS, 1)).fees.apc_prices).toEqual([
      { amount: 750, currency: 'EUR' },
      { amount: 3000, currency: 'PLN' },
    ]);
  });

  it('leaves out what a sparse record does not say, never as false or 0', () => {
    const record = sparseRecord('sparse', { title: 'Sparse Journal' }, '2021-05-06T23:59:59Z');
    expect(journalRow(record)).toStrictEqual({
      added_on: '2021-05-06',
      fees: { apc_prices: [] },
      issns: {},
      languages: [],
      licenses: [],
      record_url: `https://doaj.org/toc/${record.id}`,
      review_process: [],
      subjects: [],
      title: 'Sparse Journal',
    });
  });

  it('keeps a false and a 0 that the record does say', () => {
    expect(
      journalRow(
        sparseRecord('said', {
          apc: { has_apc: false },
          copyright: { author_retains: false },
          other_charges: { has_other_charges: false },
          preservation: { has_preservation: false },
          publication_time_weeks: 0,
          waiver: { has_waiver: false },
        }),
      ),
    ).toMatchObject({
      author_keeps_copyright: false,
      fees: { apc: false, other_charges: false, waiver: false },
      preserved: false,
      weeks_to_publication: 0,
    });
  });

  it.each([
    ['is false', { has_apc: false }],
    ['is not recorded', {}],
  ])('quotes no price when has_apc %s, even beside prices', (_, apc) => {
    const max = [{ currency: 'USD', price: 100 }];
    expect(journalRow(sparseRecord('no-apc', { apc: { ...apc, max } })).fees.apc_prices).toEqual(
      [],
    );
  });

  it('gives the highest price in each currency', () => {
    const max = [
      { currency: 'USD', price: 100 },
      { currency: 'EUR', price: 90 },
      { currency: 'USD', price: 250 },
      { currency: 'USD', price: 40 },
    ];
    expect(
      journalRow(sparseRecord('several', { apc: { has_apc: true, max } })).fees.apc_prices,
    ).toEqual([
      { amount: 250, currency: 'USD' },
      { amount: 90, currency: 'EUR' },
    ]);
  });

  it('leaves out a price without a currency or an amount, and keeps a price of 0', () => {
    const max = [
      { price: 100 },
      { currency: 'USD' },
      { currency: ' ', price: 5 },
      { currency: 'EUR', price: 0 },
    ];
    expect(
      journalRow(sparseRecord('half', { apc: { has_apc: true, max } })).fees.apc_prices,
    ).toEqual([{ amount: 0, currency: 'EUR' }]);
  });
});

describe('the policy block', () => {
  it('names every policy and link of a full record', () => {
    expect(journalPolicy(fixtureRecord(PLOS_ONE))).toStrictEqual({
      deposit_policy_directories: ['Open Policy Finder'],
      has_deposit_policy: true,
      keywords: [
        'science',
        'medicine',
        'engineering',
        'social sciences',
        'multidisciplinary sciences',
        'humanities',
      ],
      license_in_articles: true,
      open_access_since: 2006,
      persistent_identifiers: ['DOI'],
      plagiarism_screening: true,
      preservation_services: ['CLOCKSS', 'PMC'],
      urls: {
        aims_scope: 'https://journals.plos.org/plosone/s/journal-information',
        apc: 'https://plos.org/publish/fees/',
        author_instructions: 'https://journals.plos.org/plosone/s/submission-guidelines',
        copyright: 'https://journals.plos.org/plosone/s/licenses-and-copyright',
        deposit_policy: 'https://openpolicyfinder.jisc.ac.uk/id/publication/17599',
        editorial_board: 'https://journals.plos.org/plosone/static/editorial-board',
        license_terms: 'https://journals.plos.org/plosone/s/licenses-and-copyright',
        open_access_statement:
          'https://journals.plos.org/plosone/s/journal-information#loc-open-access',
        plagiarism:
          'https://journals.plos.org/plosone/s/ethical-publishing-practice#loc-plagiarism',
        preservation: 'https://portal.issn.org/resource/ISSN/1932-6203',
        review_process: 'https://journals.plos.org/plosone/s/editorial-and-peer-review-process',
        waiver: 'https://www.plos.org/fee-assistance',
      },
      uses_persistent_identifiers: true,
    });
  });

  it('keeps recorded false values for deposit policy, persistent identifiers, and license in articles', () => {
    expect(
      journalPolicy(
        sparseRecord('recorded-no', {
          article: { license_display: ['No'] },
          deposit_policy: { has_policy: false },
          pid_scheme: { has_pid_scheme: false },
        }),
      ),
    ).toStrictEqual({
      has_deposit_policy: false,
      keywords: [],
      license_in_articles: false,
      urls: {},
      uses_persistent_identifiers: false,
    });
  });

  it('leaves deposit policy, persistent identifiers, and license in articles absent on sparse records', () => {
    const policy = journalPolicy(sparseRecord('sparse-policy'));
    expect(policy).toStrictEqual({ keywords: [], urls: {} });
    expect(policy).not.toHaveProperty('has_deposit_policy');
    expect(policy).not.toHaveProperty('uses_persistent_identifiers');
    expect(policy).not.toHaveProperty('license_in_articles');
  });

  it.each<[string, string[] | undefined, boolean | undefined]>([
    ['Embed', ['Embed'], true],
    ['Display', ['Display'], true],
    ['Embed and Display', ['Embed', 'Display'], true],
    ['lowercase embed', ['embed'], true],
    ['mixed-case display', ['DISPLAY'], true],
    ['No alone', ['No'], false],
    ['lowercase no', ['no'], false],
    ['omitted', undefined, undefined],
    ['empty array', [], undefined],
    ['blank entry', ['  '], undefined],
    ['unrecognized value', ['Link'], undefined],
    ['contradictory Embed and No', ['Embed', 'No'], undefined],
    ['contradictory Display and No', ['Display', 'No'], undefined],
    ['Embed with unrecognized value', ['Embed', 'Link'], undefined],
  ])('maps article.license_display for %s', (_, license_display, expected) => {
    const policy = journalPolicy(
      sparseRecord('lic', license_display === undefined ? {} : { article: { license_display } }),
    );
    if (expected === undefined) {
      expect(policy).not.toHaveProperty('license_in_articles');
    } else {
      expect(policy.license_in_articles).toBe(expected);
    }
  });

  it('names an institution, its country, and the journals this one replaces', () => {
    expect(journalPolicy(fixtureRecord(SUCCESSORS))).toMatchObject({
      institution: { country: 'Italy', name: 'University of Milano, Italy' },
      plagiarism_screening: false,
      replaces: ['2039-926X'],
    });
  });

  it('names labels, national libraries, and other-charges links', () => {
    expect(
      journalPolicy(
        sparseRecord('labels', {
          labels: ['s2o', 'mirror'],
          other_charges: { has_other_charges: true, url: 'https://example.org/charges' },
          preservation: { national_library: ['Library of Examples'] },
        }),
      ),
    ).toStrictEqual({
      keywords: [],
      labels: ['s2o', 'mirror'],
      national_libraries: ['Library of Examples'],
      urls: { other_charges: 'https://example.org/charges' },
    });
  });

  it('keeps an institution without a country, and drops one without a name', () => {
    expect(
      journalPolicy(sparseRecord('a', { institution: { name: 'Uppsala University' } })),
    ).toStrictEqual({ institution: { name: 'Uppsala University' }, keywords: [], urls: {} });
    expect(journalPolicy(sparseRecord('b', { institution: { country: 'SE' } }))).toStrictEqual({
      keywords: [],
      urls: {},
    });
  });
});

describe('an article row', () => {
  it('names every field of a full record', () => {
    expect(
      articleRow(fixtureRecord(ORCID_PAIR), { include: ['abstract', 'authors', 'keywords'] }),
    ).toStrictEqual({
      abstract: 'Background: An invented abstract about teaching.\n\nResults: Invented as well.',
      affiliations: ['Department of Imaginary Studies, University of Example, Brazil'],
      author_count: 2,
      author_details: [
        { name: 'Marisol Quennell', orcid: '0000-0002-1825-0097' },
        {
          affiliation_numbers: [1],
          name: 'Tobias Ferrand-Oyelaran',
          orcid: '0000-0000-0000-0001',
        },
      ],
      authors: ['Marisol Quennell', 'Tobias Ferrand-Oyelaran'],
      doi: '10.5555/example.94491',
      full_text: [
        {
          content_type:
            "{'x': 'http://www.crossref.org/schema/5.3.1', 'j': 'http://www.ncbi.nlm.nih.gov/JATS1'}",
          url: 'https://example.org/2026/1/e94491',
        },
      ],
      journal: {
        issns: ['2369-3762'],
        pages: 'e94491',
        publisher: 'JMIR Publications',
        title: 'JMIR Medical Education',
        volume: '12',
      },
      month: 11,
      added_on: '2026-12-03',
      record_url: 'https://doaj.org/article/a0000000000000000000000000000001',
      title: 'An Invented Study of Medical Teaching',
      year: 2026,
    });
  });

  it('reads blank fields as absent', () => {
    expect(articleRow(fixtureRecord(TOPIC), { include: ['keywords'] })).toStrictEqual({
      author_count: 2,
      authors: ['Ilse Drummark', 'Pavel Montcrieff'],
      doi: '10.5555/j.example.2026.103506',
      full_text: [{ url: 'http://example.org/pii/EXAMPLE1' }],
      journal: {
        issns: ['2666-1543'],
        pages: '103506',
        publisher: 'Elsevier',
        title: 'Journal of Agriculture and Food Research',
        volume: '33',
      },
      keywords: ['Hyperspectral imaging', 'Plant diseases'],
      month: 2,
      added_on: '2026-12-16',
      record_url: 'https://doaj.org/article/a0000000000000000000000000000003',
      title: 'An invented review of crop disease detection',
      year: 2027,
    });
  });

  it('leaves out what a sparse record does not say', () => {
    const { created_date, id } = sparseRecord('sparse');
    expect(
      articleRow(
        { bibjson: {}, created_date, id },
        { include: ['abstract', 'authors', 'keywords'] },
      ),
    ).toStrictEqual({
      author_count: 0,
      author_details: [],
      authors: [],
      full_text: [],
      journal: { issns: [] },
      added_on: '2020-01-01',
      record_url: `https://doaj.org/article/${id}`,
    });
  });

  it('adds the abstract, authors, and keywords only when asked', () => {
    const row = articleRow(fixtureRecord(TOPIC));
    expect(row).not.toHaveProperty('abstract');
    expect(row).not.toHaveProperty('affiliations');
    expect(row).not.toHaveProperty('author_details');
    expect(row).not.toHaveProperty('keywords');
    expect(row).not.toHaveProperty('matched_authors');
  });

  it('deduplicates affiliations into a 1-based article list and omits it when none exist', () => {
    const author = [
      {
        affiliations: [
          'Texas A&amp;M University',
          'CERN, Geneva; University of Example',
          '<b>Texas A&M</b> University',
        ],
        name: 'First Author',
      },
      {
        affiliations: ['Texas A&amp;M University', '<p></p>'],
        name: 'Second Author',
      },
      {
        affiliations: ['<p></p>'],
        name: 'Third Author',
      },
    ];
    const row = articleRow(sparseRecord('dedup', { author }), { include: ['authors'] });
    expect(row.affiliations).toEqual([
      'Texas A&M University',
      'CERN, Geneva; University of Example',
    ]);
    expect(row.author_details).toStrictEqual([
      { affiliation_numbers: [1, 2], name: 'First Author' },
      { affiliation_numbers: [1], name: 'Second Author' },
      { name: 'Third Author' },
    ]);

    // Omitted when include omits authors.
    const withoutAuthors = articleRow(sparseRecord('dedup', { author }));
    expect(withoutAuthors).not.toHaveProperty('affiliations');
    expect(withoutAuthors).not.toHaveProperty('author_details');

    // Omitted when include has authors but no author has a non-empty cleaned affiliation.
    const onlyMarkup = articleRow(
      sparseRecord('empty-aff', { author: [{ affiliations: ['<p></p>'], name: 'Solo' }] }),
      { include: ['authors'] },
    );
    expect(onlyMarkup).not.toHaveProperty('affiliations');
    expect(onlyMarkup.author_details).toStrictEqual([{ name: 'Solo' }]);
  });

  it('deduplicates thousands of authors sharing 200 affiliations into compact numbers', () => {
    const pool = Array.from({ length: 200 }, (_, index) => `Institute ${index + 1}, Country`);
    const author = Array.from({ length: 2_538 }, (_, index) => ({
      affiliations: [pool[index % pool.length]!],
      name: `Author ${index + 1}`,
    }));
    const row = articleRow(sparseRecord('collab', { author }), { include: ['authors'] });
    expect(row.affiliations).toEqual(pool);
    expect(row.author_details).toHaveLength(2_538);
    expect(row.author_details?.[0]).toStrictEqual({
      affiliation_numbers: [1],
      name: 'Author 1',
    });
    expect(row.author_details?.[199]).toStrictEqual({
      affiliation_numbers: [200],
      name: 'Author 200',
    });
    expect(row.author_details?.[200]).toStrictEqual({
      affiliation_numbers: [1],
      name: 'Author 201',
    });
  });

  it('lists the first ten names and counts everyone', () => {
    const author = Array.from({ length: 12 }, (_, index) => ({ name: `Author ${index + 1}` }));
    const row = articleRow(sparseRecord('many', { author }), { include: ['authors'] });
    expect(row.author_count).toBe(12);
    expect(row.authors).toEqual(author.slice(0, 10).map(({ name }) => name));
    expect(row.author_details).toHaveLength(12);
  });

  it('fills the ten names past authors who have none, and still counts those', () => {
    const author = [
      { affiliations: ['Institute of Placeholder Research'] },
      ...Array.from({ length: 10 }, (_, index) => ({ name: `Author ${index + 1}` })),
    ];
    const row = articleRow(sparseRecord('nameless', { author }));
    expect(row.author_count).toBe(11);
    expect(row.authors).toEqual(Array.from({ length: 10 }, (_, index) => `Author ${index + 1}`));
  });

  it('keeps an ORCID iD it can not read as it was deposited', () => {
    const author = [{ name: 'Ngozi Halvorsen', orcid_id: 'https://orcid.org/0000-0002-1825-0098' }];
    expect(
      articleRow(sparseRecord('bad-orcid', { author }), { include: ['authors'] }).author_details,
    ).toEqual([{ name: 'Ngozi Halvorsen', orcid: 'https://orcid.org/0000-0002-1825-0098' }]);
  });

  it('links only the full text, and only where there is a URL', () => {
    const link = [
      { type: 'homepage', url: 'https://example.org/home' },
      { type: 'fulltext' },
      { content_type: '', type: 'fulltext', url: 'https://example.org/a.pdf' },
      { content_type: 'text/html', type: 'fulltext', url: 'https://example.org/a' },
    ];
    expect(articleRow(sparseRecord('links', { link })).full_text).toStrictEqual([
      { url: 'https://example.org/a.pdf' },
      { content_type: 'text/html', url: 'https://example.org/a' },
    ]);
  });

  it.each([
    ['06', 6],
    ['6', 6],
    ['12', 12],
    [' 1 ', 1],
    ['June', 6],
    ['june', 6],
    ['Sept.', 9],
    ['SEP', 9],
    ['Dec', 12],
    ['May', 5],
  ])('reads the month %j as %i', (month, number) => {
    expect(articleRow(sparseRecord('month', { month })).month).toBe(number);
  });

  it.each(['Fall', 'Summer', '0', '00', '13', 'Ju', 'M', 'Jan-Feb', '1.5', ''])(
    'has no month for %j',
    (month) => {
      expect(articleRow(sparseRecord('month', { month }))).not.toHaveProperty('month');
    },
  );

  it.each([
    ['2021', 2021],
    [' 1999 ', 1999],
  ])('reads the year %j as %i', (year, number) => {
    expect(articleRow(sparseRecord('year', { year })).year).toBe(number);
  });

  it.each(['21', '2021/22', 'n.d.', ''])('has no year for %j', (year) => {
    expect(articleRow(sparseRecord('year', { year }))).not.toHaveProperty('year');
  });

  it.each([
    ['both ends', { end_page: '752', start_page: '733' }, '733-752'],
    ['one page twice', { end_page: 'e9', start_page: 'e9' }, 'e9'],
    ['only a start', { start_page: '733' }, '733'],
    ['only an end', { end_page: '752' }, '752'],
  ])('writes the pages of a record with %s', (_, pages, text) => {
    expect(articleRow(sparseRecord('pages', pages)).journal.pages).toBe(text);
  });
});

describe('article text that holds markup', () => {
  const MARKED = {
    abstract: '<h4>Background</h4>Uptake at 10<sup>5</sup> &amp;#956;m.<p>Results</p>',
    author: [
      { affiliations: ['Texas A&amp;M University', '<p></p>'], name: 'Zo&euml; <b>Varga</b>' },
      { name: '<br/>' },
    ],
    journal: {
      issns: ['0000-0019'],
      publisher: 'Recherche &amp; R',
      title: 'Reef &amp; <i>Sea</i>',
    },
    keywords: ['<i>Penaeus</i>', '&nbsp;', 'R&amp;D'],
    link: [{ type: 'fulltext', url: 'https://example.org/a?x=1&amp;y=<i>2</i>' }],
    title: 'Prawn <br> (&lt;i&gt;Penaeus&lt;/i&gt;)',
  };
  const every = ['abstract', 'authors', 'keywords'] as const;

  it('comes back as plain text, and on one line but for the abstract', () => {
    const row = articleRow(sparseRecord('marked', MARKED), { include: every });
    expect(row).toMatchObject({
      abstract: 'Background\nUptake at 10^5 μm.\nResults',
      authors: ['Zoë Varga'],
      title: 'Prawn (Penaeus)',
    });
    expect(row.keywords).toEqual(['Penaeus', 'R&D']);
  });

  it('leaves what the cleaning empties absent, and still counts the author', () => {
    const row = articleRow(sparseRecord('marked', MARKED), { include: every });
    expect(row.affiliations).toEqual(['Texas A&M University']);
    expect(row.author_details).toStrictEqual([{ affiliation_numbers: [1], name: 'Zoë Varga' }, {}]);
    expect(row.author_count).toBe(2);
    const emptied = { abstract: '<p></p>', keywords: ['<br/>'], title: '<!-- a -->' };
    const bare = articleRow(sparseRecord('emptied', emptied), { include: every });
    expect(bare).not.toHaveProperty('abstract');
    expect(bare).not.toHaveProperty('keywords');
    expect(bare).not.toHaveProperty('title');
  });

  it('leaves the journal, its publisher, and links as they were deposited', () => {
    const row = articleRow(sparseRecord('marked', MARKED));
    expect(row.journal).toMatchObject({
      publisher: 'Recherche &amp; R',
      title: 'Reef &amp; <i>Sea</i>',
    });
    expect(row.full_text).toEqual([{ url: 'https://example.org/a?x=1&amp;y=<i>2</i>' }]);
  });

  it('fills the ten names past those the cleaning empties', () => {
    const author = [
      { name: '<i></i>' },
      ...Array.from({ length: 11 }, (_, index) => ({ name: `<b>Author</b> ${index + 1}` })),
    ];
    expect(articleRow(sparseRecord('names', { author })).authors).toEqual(
      Array.from({ length: 10 }, (_, index) => `Author ${index + 1}`),
    );
  });

  it('names the authors who match by their cleaned names, or by what stands in for one', () => {
    const named = (matching: AuthorCriteria) =>
      articleRow(sparseRecord('marked', MARKED), { matching }).matched_authors;
    expect(named({ affiliations: ['Texas A&amp;M University'] })).toEqual(['Zoë Varga']);
    expect(named({ name: 'br' })).toEqual(['(no name recorded)']);
  });

  it('preserves deposited image formulas as [image] and drops img-only fields to absent', () => {
    const row = articleRow(
      sparseRecord('image-formula', {
        abstract:
          '<p/> <p>We derive criteria for the <inline-formula><graphic file="i2.gif"/></inline-formula>-Laplacian and <inline-formula><tex-math>$\\phi $</tex-math><alternatives><graphic xlink:href="a.jpg"/><graphic xlink:href="a.png"/></alternatives></inline-formula>0.05 mm.</p><img src="oa.jpg" alt="Open Access" />',
        keywords: [
          '伴错<inline-formula><alternatives><inline-graphic specific-use="print" xlink:href="E006.jpg" /><inline-graphic specific-use="big" xlink:href="E006b.jpg" /></alternatives></inline-formula>畸形',
          '<img src="badge.jpg" alt="" />',
        ],
        title:
          'Eigenvalues of the <inline-formula><graphic file="i1.gif"/></inline-formula>-Laplacian',
      }),
      { include: every },
    );
    expect(row).toMatchObject({
      abstract: 'We derive criteria for the [image]-Laplacian and $\\phi $0.05 mm.',
      keywords: ['伴错[image]畸形'],
      title: 'Eigenvalues of the [image]-Laplacian',
    });

    const imgOnly = articleRow(
      sparseRecord('img-only', {
        abstract: '<img src="/public/site/images/marta/348.JPG" alt="" />',
        keywords: ['<img src="icon.png"/>'],
        title: '<p><img src="banner.png"/></p>',
      }),
      { include: every },
    );
    expect(imgOnly).not.toHaveProperty('abstract');
    expect(imgOnly).not.toHaveProperty('keywords');
    expect(imgOnly).not.toHaveProperty('title');
  });
});

describe('the DOIs of a record', () => {
  const doisOf = (...identifier: { id?: string; type?: string }[]) =>
    recordDois(ArticleRecordSchema.parse(sparseRecord('dois', { identifier })));

  it('lowercases them and drops a resolver prefix', () => {
    expect(
      doisOf(
        { id: '10.1094/PHYTOFR-03-26-0034-A', type: 'doi' },
        { id: 'https://doi.org/10.5555/B', type: 'doi' },
      ),
    ).toEqual(['10.1094/phytofr-03-26-0034-a', '10.5555/b']);
  });

  it('leaves out other identifiers and text that is not a DOI', () => {
    expect(
      doisOf(
        { id: '1932-6203', type: 'eissn' },
        { id: 'pending', type: 'doi' },
        { type: 'doi' },
        { id: '10.5555/untyped' },
      ),
    ).toEqual([]);
  });
});

describe('the authors who match a search', () => {
  const author = [
    {
      affiliations: ['Department of Botany, University of São Example, Brazil'],
      name: 'Quennell, Marisol A.',
      orcid_id: 'https://orcid.org/0000-0002-1825-0097',
    },
    {
      affiliations: ['Institute of Placeholder Research, Peru', 'Example Hospital, Chile'],
      name: 'Tobias Ferrand-Oyelaran',
    },
    { orcid_id: 'http://orcid.org/0000-0000-0000-0001' },
    { affiliations: ['Unit of Soils, Crops and Water'], name: 'Ilse Varga' },
    { affiliations: ['Centre for Tides & Coasts'], name: 'Omar Lindqvist' },
    { affiliations: ['Observatory of Example Island'] },
  ];
  const matched = (matching: AuthorCriteria) =>
    articleRow(sparseRecord('matching', { author }), { matching }).matched_authors;

  it.each<[string, AuthorCriteria, string[]]>([
    ['a name in any word order', { name: 'marisol quennell' }, ['Quennell, Marisol A.']],
    ['one word of a name', { name: 'Ferrand' }, ['Tobias Ferrand-Oyelaran']],
    [
      'a phrase in an affiliation, in any case',
      { affiliations: ['university of são example'] },
      ['Quennell, Marisol A.'],
    ],
    [
      'an affiliation without its accents',
      { affiliations: ['Sao Example'] },
      ['Quennell, Marisol A.'],
    ],
    [
      'any one of several affiliations',
      { affiliations: ['Peru', 'Brazil'] },
      ['Quennell, Marisol A.', 'Tobias Ferrand-Oyelaran'],
    ],
    ['a later affiliation of one author', { affiliations: ['Chile'] }, ['Tobias Ferrand-Oyelaran']],
    [
      'an ampersand where the record has a comma',
      { affiliations: ['Soils & Crops'] },
      ['Ilse Varga'],
    ],
    [
      'nothing where the record has an ampersand',
      { affiliations: ['Tides Coasts'] },
      ['Omar Lindqvist'],
    ],
    ['an https iD', { orcid: '0000-0002-1825-0097' }, ['Quennell, Marisol A.']],
    [
      'a name and an affiliation of one person',
      { affiliations: ['Brazil'], name: 'Quennell' },
      ['Quennell, Marisol A.'],
    ],
  ])('finds %s', (_, matching, expected) => {
    expect(matched(matching)).toEqual(expected);
  });

  it.each<[string, AuthorCriteria]>([
    [
      'the name and the affiliation belong to different people',
      { affiliations: ['Peru'], name: 'Quennell' },
    ],
    [
      'the name and the iD belong to different people',
      { name: 'Ferrand', orcid: '0000-0002-1825-0097' },
    ],
    ['the words of the name belong to different people', { name: 'Marisol Ferrand' }],
    ['only part of a word matches', { name: 'Quenn' }],
    ['the affiliation has the words in another order', { affiliations: ['Example University'] }],
    ['only part of an affiliation word matches', { affiliations: ['Per'] }],
    [
      'the phrase has "and" where the record has an ampersand',
      { affiliations: ['Tides and Coasts'] },
    ],
    ['a phrase spans two affiliations', { affiliations: ['Peru Example Hospital'] }],
  ])('is empty when %s', (_, matching) => {
    expect(matched(matching)).toEqual([]);
  });

  it('shows an author without a name by the iD alone', () => {
    expect(matched({ orcid: '0000-0000-0000-0001' })).toEqual(['0000-0000-0000-0001']);
  });

  it('says that an author matched when the record has neither a name nor an iD', () => {
    expect(matched({ affiliations: ['Example Island'] })).toEqual(['(no name recorded)']);
  });

  it('matches both stored forms of one iD', () => {
    const rows = [0, 1].map(
      (index) =>
        articleRow(fixtureRecord(ORCID_PAIR, index), {
          matching: { orcid: '0000-0002-1825-0097' },
        }).matched_authors,
    );
    expect(rows).toEqual([['Marisol Quennell'], ['M. Quennell']]);
  });

  it('compares text as it was deposited, character references included, as the index does', () => {
    const texan = {
      affiliations: ['Texas A&amp;M University, College Station'],
      name: 'Ilse Varga',
    };
    const named = (matching: AuthorCriteria) =>
      articleRow(sparseRecord('deposited', { author: [texan] }), { matching }).matched_authors;
    expect(named({ affiliations: ['Texas A&amp;M University'] })).toEqual(['Ilse Varga']);
    expect(named({ affiliations: ['Texas amp'] })).toEqual([]);
  });

  describe('multi-letter initials', () => {
    const deposited = [
      { name: 'John P. A. Ioannidis' },
      { name: 'John P.A. Ioannidis' },
      { name: 'John P A Ioannidis' },
      { name: 'John PA Ioannidis' },
      { name: 'John A. P. Ioannidis' },
      { name: 'John P. X. A. Ioannidis' },
      { name: 'John Paul Ioannidis' },
    ];
    const matchDeposited = (name: string) =>
      articleRow(sparseRecord('initials', { author: deposited }), { matching: { name } })
        .matched_authors;

    it.each([
      'John P. A. Ioannidis',
      'John P.A. Ioannidis',
      'John P.A Ioannidis',
      'John PA Ioannidis',
    ])(
      'matches all written initial forms for %j and rejects reversed, split, or prefix names',
      (query) => {
        expect(matchDeposited(query)).toEqual([
          'John P. A. Ioannidis',
          'John P.A. Ioannidis',
          'John P A Ioannidis',
          'John PA Ioannidis',
        ]);
      },
    );

    it.each(['J.P.A. Ioannidis', 'J. P. A. Ioannidis', 'J. P.A. Ioannidis', 'JPA Ioannidis'])(
      'matches three-letter initial groups for %j across forms',
      (query) => {
        const authors = [
          { name: 'J. P. A. Ioannidis' },
          { name: 'J.P.A. Ioannidis' },
          { name: 'J P A Ioannidis' },
          { name: 'JPA Ioannidis' },
          { name: 'Ioannidis, J. P. A.' },
          { name: 'Ioannidis, JPA' },
          { name: 'J. A. P. Ioannidis' },
          { name: 'J. P. Ioannidis' },
        ];
        expect(
          articleRow(sparseRecord('jpa', { author: authors }), { matching: { name: query } })
            .matched_authors,
        ).toEqual([
          'J. P. A. Ioannidis',
          'J.P.A. Ioannidis',
          'J P A Ioannidis',
          'JPA Ioannidis',
          'Ioannidis, J. P. A.',
          'Ioannidis, JPA',
        ]);
      },
    );

    it('matches accented Latin and Cyrillic initial groups across forms', () => {
      const latin = [
        { name: 'É. Á. García' },
        { name: 'E. A. Garcia' },
        { name: 'EA García' },
        { name: 'Á. É. García' },
      ];
      expect(
        articleRow(sparseRecord('accented', { author: latin }), {
          matching: { name: 'É. Á. García' },
        }).matched_authors,
      ).toEqual(['É. Á. García', 'E. A. Garcia', 'EA García']);

      const cyrillic = [
        { name: 'А. С. Пушкин' },
        { name: 'А.С. Пушкин' },
        { name: 'АС Пушкин' },
        { name: 'С. А. Пушкин' },
      ];
      expect(
        articleRow(sparseRecord('cyrillic', { author: cyrillic }), {
          matching: { name: 'А. С. Пушкин' },
        }).matched_authors,
      ).toEqual(['А. С. Пушкин', 'А.С. Пушкин', 'АС Пушкин']);
    });

    it('rejects initials split across two co-authors', () => {
      const split = [{ name: 'John P. Smith' }, { name: 'A. Ioannidis' }];
      expect(
        articleRow(sparseRecord('split', { author: split }), {
          matching: { name: 'John P. A. Ioannidis' },
        }).matched_authors,
      ).toEqual([]);
    });

    it('keeps a single initial as a single whole-word match', () => {
      const authors = [
        { name: 'John P. Ioannidis' },
        { name: 'John P. A. Ioannidis' },
        { name: 'John Paul Ioannidis' },
      ];
      expect(
        articleRow(sparseRecord('single', { author: authors }), {
          matching: { name: 'John P. Ioannidis' },
        }).matched_authors,
      ).toEqual(['John P. Ioannidis', 'John P. A. Ioannidis']);
    });
  });
});
