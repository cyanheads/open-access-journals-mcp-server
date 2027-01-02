/**
 * @fileoverview What is kept, dropped, and required of an upstream record.
 * @module tests/services/index-api/records.test
 */

import { describe, expect, it } from 'vitest';
import {
  ArticleRecordSchema,
  JournalRecordSchema,
  SearchEnvelopeSchema,
} from '@/services/index-api/records.js';
import { fixtureJson, fixtureRecord, type SearchAnswer } from '../../helpers/fixtures.js';
import { sparseRecord } from '../../helpers/simulated-index.js';

const JOURNAL_ANSWERS = [
  'index-api/journal-search-one-issn.json',
  'index-api/journal-search-discontinued.json',
  'index-api/journal-search-replaces.json',
];
const ARTICLE_ANSWERS = [
  'index-api/article-search-orcid-two-forms.json',
  'index-api/article-search-topic-page.json',
];

describe('captured answers', () => {
  it.each([
    ...JOURNAL_ANSWERS.map((path) => [path, JournalRecordSchema] as const),
    ...ARTICLE_ANSWERS.map((path) => [path, ArticleRecordSchema] as const),
  ])('reads every record of %s', (path, schema) => {
    const answer = fixtureJson<SearchAnswer>(path);
    const envelope = SearchEnvelopeSchema.parse(answer);
    expect(envelope.total).toBe(answer.total);
    expect(envelope.results.map((record) => schema.parse(record).id)).toEqual(
      answer.results.map(({ id }) => id),
    );
  });
});

describe('the envelope', () => {
  it.each([
    ['no total', { results: [] }],
    ['no results', { total: 0 }],
    ['a negative total', { results: [], total: -1 }],
    ['a total as text', { results: [], total: '3' }],
    ['an error body', { error: 'x', status: 'bad_request' }],
    ['a list', []],
    ['null', null],
  ])('is not one with %s', (_, answer) => {
    expect(SearchEnvelopeSchema.safeParse(answer).success).toBe(false);
  });
});

describe('what a record must have', () => {
  it('reads a journal with only an ID, a creation time, and a title', () => {
    expect(JournalRecordSchema.safeParse(sparseRecord('journal')).success).toBe(true);
  });

  it('reads an article with only an ID and a creation time', () => {
    const { created_date, id } = sparseRecord('article');
    expect(ArticleRecordSchema.safeParse({ bibjson: {}, created_date, id }).success).toBe(true);
  });

  const journal = sparseRecord('journal');
  it.each<[string, Record<string, unknown>]>([
    ['no ID', { id: undefined }],
    ['an ID in another form', { id: 'g'.repeat(32) }],
    ['query syntax in the ID', { id: `${'0'.repeat(31)}"` }],
    ['no creation time', { created_date: undefined }],
    ['a creation date without a time', { created_date: '2020-01-01' }],
    ['no bibjson', { bibjson: undefined }],
    ['no title', { bibjson: {} }],
    ['a blank title', { bibjson: { title: ' \t ' } }],
  ])('refuses a journal with %s', (_, change) => {
    expect(JournalRecordSchema.safeParse({ ...journal, ...change }).success).toBe(false);
  });
});

describe('contact details', () => {
  it('keeps only the name, ORCID iD, and affiliations of an author', () => {
    const record = fixtureRecord('index-api/article-search-topic-page.json');
    record.bibjson.author = [
      {
        affiliations: ['Faculty of Fictional Agronomy'],
        email: 'ilse@example.org',
        name: 'Ilse Drummark',
        orcid_id: 'https://orcid.org/0000-0002-1825-0097',
        phone: '555-0100',
      },
    ];
    expect(ArticleRecordSchema.parse(record).bibjson.author).toStrictEqual([
      {
        affiliations: ['Faculty of Fictional Agronomy'],
        name: 'Ilse Drummark',
        orcid_id: 'https://orcid.org/0000-0002-1825-0097',
      },
    ]);
  });

  it('drops the owner and contact of a journal record', () => {
    const record = fixtureRecord('index-api/journal-search-one-issn.json');
    record.admin = { contact: { email: 'editor@example.org' }, owner: 'account-1' };
    expect(JSON.stringify(JournalRecordSchema.parse(record))).not.toMatch(/example\.org|account-1/);
  });

  it('reads deposit_policy.has_policy, pid_scheme.has_pid_scheme, and article.license_display while stripping other article keys', () => {
    const plos = JournalRecordSchema.parse(fixtureRecord('index-api/journal-search-one-issn.json'));
    expect(plos.bibjson.deposit_policy?.has_policy).toBe(true);
    expect(plos.bibjson.pid_scheme?.has_pid_scheme).toBe(true);
    expect(plos.bibjson.article).toStrictEqual({ license_display: ['Embed'] });
    expect(JSON.stringify(plos)).not.toContain('license_display_example_url');

    const recordedNo = JournalRecordSchema.parse(
      sparseRecord('recorded-no', {
        article: {
          i4oc_open_citations: true,
          license_display: ['No'],
          license_display_example_url: 'https://example.org/article/1',
          orcid: false,
        },
        deposit_policy: { has_policy: false },
        pid_scheme: { has_pid_scheme: false },
      }),
    );
    expect(recordedNo.bibjson.deposit_policy).toEqual({ has_policy: false, service: undefined });
    expect(recordedNo.bibjson.pid_scheme).toEqual({ has_pid_scheme: false, scheme: undefined });
    expect(recordedNo.bibjson.article).toStrictEqual({ license_display: ['No'] });
    expect(Object.keys(recordedNo.bibjson.article ?? {})).toEqual(['license_display']);

    const sparse = JournalRecordSchema.parse(sparseRecord('no-policy-flags'));
    expect(sparse.bibjson.deposit_policy).toBeUndefined();
    expect(sparse.bibjson.pid_scheme).toBeUndefined();
    expect(sparse.bibjson.article).toBeUndefined();
  });
});

describe('blank values', () => {
  it('reads blank text as absent and drops blank list entries', () => {
    const { bibjson } = JournalRecordSchema.parse(
      sparseRecord('blank', {
        alternative_title: ' ',
        eissn: '',
        keywords: ['', 'soil', '  '],
        labels: [' '],
        language: [''],
        pissn: '1932-6203',
        ref: { journal: '' },
      }),
    );
    expect(bibjson).toMatchObject({ keywords: ['soil'], language: [], pissn: '1932-6203' });
    expect(bibjson.alternative_title).toBeUndefined();
    expect(bibjson.eissn).toBeUndefined();
    expect(bibjson.labels).toBeUndefined();
    expect(bibjson.ref?.journal).toBeUndefined();
  });

  it('drops the white space around text, and keeps what is inside it', () => {
    const { bibjson } = ArticleRecordSchema.parse(
      sparseRecord('padded', {
        abstract: '\n  Background: tides.\n\nMethods: gauges. \n',
        author: [{ affiliations: ['Institute of Placeholder Research\r\n'], name: 'Ilse Varga ' }],
        keywords: [' Tides', 'sea  level'],
        link: [{ type: 'fulltext', url: '\nhttps://example.org/a.pdf\n' }],
        title: '\tTides ',
      }),
    );
    expect(bibjson).toMatchObject({
      abstract: 'Background: tides.\n\nMethods: gauges.',
      author: [{ affiliations: ['Institute of Placeholder Research'], name: 'Ilse Varga' }],
      keywords: ['Tides', 'sea  level'],
      link: [{ url: 'https://example.org/a.pdf' }],
      title: 'Tides',
    });
    const journal = JournalRecordSchema.parse(sparseRecord('padded', { title: ' Tides\n' }));
    expect(journal.bibjson.title).toBe('Tides');
  });

  it('drops an author with nothing filled in, and keeps one known only by iD or affiliation', () => {
    const { bibjson } = ArticleRecordSchema.parse(
      sparseRecord('authors', {
        author: [
          {},
          { affiliations: ['  '], name: ' ' },
          { orcid_id: 'https://orcid.org/0000-0002-1825-0097' },
          { affiliations: ['', 'Institute of Placeholder Research'], name: '' },
        ],
      }),
    );
    expect(bibjson.author).toEqual([
      { orcid_id: 'https://orcid.org/0000-0002-1825-0097' },
      { affiliations: ['Institute of Placeholder Research'] },
    ]);
  });
});
