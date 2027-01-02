/**
 * @fileoverview The filters: each one's live clause beside its predicate over a
 * CSV row, how they combine, and every reason they are turned down.
 * @module tests/services/journals/filters.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { parseJournalCsv } from '@/services/files/journal-snapshot.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import {
  type ArticleFilterInput,
  assertSearchableNames,
  type PolicyFilterInput,
  resolveArticleFilters,
  resolvePolicyFilters,
} from '@/services/journals/filters.js';
import { CSV_NAME, sample, snapshotRow, thrownBy } from '../files/support.js';

const snapshot = parseJournalCsv(sample('journals'), CSV_NAME);
const { subjects } = snapshot;

const row = (values: Partial<SnapshotRow> = {}) =>
  snapshotRow({ issns: ['1932-6203'], recordId: 'r1', title: 'A Journal', ...values });

const policy = (
  input: Partial<PolicyFilterInput>,
  index = subjects,
  institutions: readonly string[] | undefined = snapshot.institutions,
) => resolvePolicyFilters({ apc_currency: 'USD', ...input }, index, institutions);
const withoutSubjects = (input: Partial<PolicyFilterInput>) =>
  resolvePolicyFilters({ apc_currency: 'USD', ...input }, undefined, undefined);
const article = (input: ArticleFilterInput) => resolveArticleFilters(input, subjects);

const usd = (amount: number) => ({ amount, currency: 'USD' });
const eur = (amount: number) => ({ amount, currency: 'EUR' });

interface FilterCase {
  clause: string;
  fails: Partial<SnapshotRow>[];
  input: Partial<PolicyFilterInput>;
  passes: Partial<SnapshotRow>[];
}

describe('each policy filter, live and over the CSV', () => {
  it.each<[name: string, FilterCase]>([
    [
      'fees none',
      {
        input: { fees: 'none' },
        clause: 'bibjson.apc.has_apc:false AND bibjson.other_charges.has_other_charges:false',
        passes: [{ hasApc: false, hasOtherCharges: false }],
        fails: [
          { hasApc: false, hasOtherCharges: true },
          { hasApc: true, hasOtherCharges: false },
          { hasApc: false },
          { hasOtherCharges: false },
          {},
        ],
      },
    ],
    [
      'fees no_apc',
      {
        input: { fees: 'no_apc' },
        clause: 'bibjson.apc.has_apc:false',
        passes: [{ hasApc: false }, { hasApc: false, hasOtherCharges: true }],
        fails: [{ hasApc: true }, {}],
      },
    ],
    [
      'fees apc',
      {
        input: { fees: 'apc' },
        clause: 'bibjson.apc.has_apc:true',
        passes: [{ hasApc: true }],
        fails: [{ hasApc: false }, {}],
      },
    ],
    [
      'max_apc',
      {
        input: { max_apc: 500 },
        clause:
          '(bibjson.apc.has_apc:false OR (bibjson.apc.max.currency.exact:"USD" AND bibjson.apc.max.price:[0 TO 500]))',
        passes: [
          { hasApc: false },
          { hasApc: true, prices: [usd(500)] },
          { hasApc: true, prices: [eur(900), usd(300)] },
        ],
        fails: [
          { hasApc: true, prices: [usd(501)] },
          { hasApc: true, prices: [eur(300)] },
          { hasApc: true, prices: [eur(300), usd(900)] },
          { hasApc: true },
          {},
        ],
      },
    ],
    [
      'max_apc of 0 in another currency',
      {
        input: { apc_currency: 'EUR', max_apc: 0 },
        clause:
          '(bibjson.apc.has_apc:false OR (bibjson.apc.max.currency.exact:"EUR" AND bibjson.apc.max.price:[0 TO 0]))',
        passes: [{ hasApc: false }, { hasApc: true, prices: [eur(0)] }],
        fails: [
          { hasApc: true, prices: [usd(0)] },
          { hasApc: true, prices: [eur(1)] },
        ],
      },
    ],
    [
      'subject by code or term',
      {
        input: { subject: ['Nursing', 'q'] },
        clause: 'index.schema_codes_tree.exact:("LCC\\:RT1-120" OR "LCC\\:Q")',
        passes: [
          { subjectPaths: ['Medicine: Nursing'] },
          { subjectPaths: ['Science'] },
          { subjectPaths: ['Law', 'Science: Mathematics'] },
        ],
        fails: [{ subjectPaths: ['Medicine'] }, { subjectPaths: ['Science fiction'] }, {}],
      },
    ],
    [
      'subject without a code',
      {
        input: { subject: ['Bibliography'] },
        clause: 'index.classification.exact:("Bibliography")',
        passes: [
          {
            subjectPaths: ['Bibliography. Library science. Information resources: Bibliography'],
          },
        ],
        fails: [{ subjectPaths: ['Bibliography. Library science. Information resources'] }, {}],
      },
    ],
    [
      'subject without a code whose child has one',
      {
        input: { subject: ['Societies'] },
        clause:
          '(index.schema_codes_tree.exact:("LCC\\:HS1-3371") OR index.classification.exact:("Societies"))',
        passes: [
          { subjectPaths: ['Social Sciences: Societies'] },
          { subjectPaths: ['Social Sciences: Societies: secret, benevolent, etc.'] },
        ],
        fails: [{ subjectPaths: ['Social Sciences'] }, {}],
      },
    ],
    [
      'country',
      {
        input: { country: ['br', 'Iran'] },
        clause: 'bibjson.publisher.country.exact:("BR" OR "IR")',
        passes: [{ country: 'Brazil' }, { country: 'Iran, Islamic Republic of' }],
        fails: [{ country: 'Chile' }, {}],
      },
    ],
    [
      'language',
      {
        input: { language: ['es', 'Farsi'] },
        clause: 'bibjson.language.exact:("ES" OR "FA")',
        passes: [{ languages: ['English', 'Spanish'] }, { languages: ['Persian'] }],
        fails: [{ languages: ['English'] }, {}],
      },
    ],
    [
      'license',
      {
        input: { license: ['CC BY', "Publisher's own license"] },
        clause: 'index.license.exact:("CC BY" OR "Publisher\'s own license")',
        passes: [{ licenses: ['CC BY-NC', 'CC BY'] }, { licenses: ["Publisher's own license"] }],
        fails: [{ licenses: ['CC BY-NC'] }, {}],
      },
    ],
    [
      'review_process',
      {
        input: { review_process: ['Open peer review', 'Editorial review'] },
        clause: 'bibjson.editorial.review_process.exact:("Open peer review" OR "Editorial review")',
        passes: [{ reviewProcess: ['Double anonymous peer review', 'Open peer review'] }],
        fails: [{ reviewProcess: ['Double anonymous peer review'] }, {}],
      },
    ],
    [
      'max_weeks',
      {
        input: { max_weeks: 12 },
        clause: 'bibjson.publication_time_weeks:[0 TO 12]',
        passes: [{ weeksToPublication: 12 }, { weeksToPublication: 0 }],
        fails: [{ weeksToPublication: 13 }, {}],
      },
    ],
    [
      'author_keeps_copyright true',
      {
        input: { author_keeps_copyright: true },
        clause: 'bibjson.copyright.author_retains:true',
        passes: [{ authorKeepsCopyright: true }],
        fails: [{ authorKeepsCopyright: false }, {}],
      },
    ],
    [
      'author_keeps_copyright false',
      {
        input: { author_keeps_copyright: false },
        clause: 'bibjson.copyright.author_retains:false',
        passes: [{ authorKeepsCopyright: false }],
        fails: [{ authorKeepsCopyright: true }, {}],
      },
    ],
    [
      'preserved true',
      {
        input: { preserved: true },
        clause: 'bibjson.preservation.has_preservation:true',
        passes: [{ preserved: true }],
        fails: [{ preserved: false }],
      },
    ],
    [
      'preserved false',
      {
        input: { preserved: false },
        clause: 'bibjson.preservation.has_preservation:false',
        passes: [{ preserved: false }],
        fails: [{ preserved: true }],
      },
    ],
    [
      'waiver true',
      {
        input: { waiver: true },
        clause: 'bibjson.waiver.has_waiver:true',
        passes: [{ hasWaiver: true }],
        fails: [{ hasWaiver: false }, {}],
      },
    ],
    [
      'waiver false',
      {
        input: { waiver: false },
        clause: 'bibjson.waiver.has_waiver:false',
        passes: [{ hasWaiver: false }],
        fails: [{ hasWaiver: true }, {}],
      },
    ],
    [
      'publisher',
      {
        input: { publisher: ['University Press', 'Taylor & Francis'] },
        clause:
          'bibjson.publisher.name:("University Press" OR "Taylor & Francis" OR "Taylor and Francis" OR "Taylor &amp; Francis")',
        passes: [
          { publisher: 'Oxford University Press' },
          { publisher: 'UNIVERSITY PRESS OF LIÈGE' },
          { publisher: 'Taylor & Francis Group' },
          { publisher: 'Taylor and Francis' },
          { publisher: 'Taylor &amp; Francis' },
        ],
        fails: [
          { publisher: 'Press University' },
          { publisher: 'University of Liège Press' },
          { publisher: 'University Pressing' },
          {},
        ],
      },
    ],
    [
      'publisher with "and" and an apostrophe',
      {
        input: { publisher: ["Women and Children's Press"] },
        clause:
          'bibjson.publisher.name:("Women and Children\'s Press" OR "Women & Children\'s Press" OR "Women &amp; Children\'s Press" OR "Women and Children’s Press" OR "Women & Children’s Press" OR "Women &amp; Children’s Press" OR "Women and Children s Press" OR "Women & Children s Press" OR "Women &amp; Children s Press")',
        passes: [
          { publisher: 'Women & Children’s Press' },
          { publisher: 'Women and Children´s Press' },
          { publisher: 'Women &amp; Children‘s Press' },
        ],
        fails: [
          { publisher: 'Women and Childrens Press' },
          { publisher: 'Women et Children’s Press' },
        ],
      },
    ],
    [
      'publisher with a comma, which is never split',
      {
        input: { publisher: ['Educação, Cultura'] },
        clause: 'bibjson.publisher.name:("Educação, Cultura")',
        passes: [{ publisher: 'Instituto de Educacao Cultura' }],
        fails: [{ publisher: 'Educação' }, { publisher: 'Cultura' }],
      },
    ],
    [
      'institution, whole-word phrase with conjunction spellings',
      {
        input: { institution: ['Chinese Academy of Sciences', 'Science & Technology'] },
        clause:
          'bibjson.institution.name:("Chinese Academy of Sciences" OR "Science & Technology" OR "Science and Technology" OR "Science &amp; Technology")',
        passes: [
          { institution: 'Institute of Botany, Chinese Academy of Sciences' },
          { institution: 'chinese academy of sciences' },
          { institution: 'University of Science & Technology' },
          { institution: 'University of Science and Technology' },
          { institution: 'University of Science &amp; Technology' },
        ],
        fails: [
          { institution: 'Chinese Academy of Science' },
          { institution: 'Sciences of Chinese Academy' },
          { institution: 'University of Science et Technology' },
          {},
        ],
      },
    ],
    [
      'institution, accent-insensitive and apostrophe-aware',
      {
        input: {
          institution: [
            'Universidade de Sao Paulo',
            "Allameh Tabataba'i University",
            "Universita Ca' Foscari",
          ],
        },
        clause:
          'bibjson.institution.name:("Universidade de Sao Paulo" OR "Allameh Tabataba\'i University" OR "Allameh Tabataba’i University" OR "Allameh Tabataba i University" OR "Universita Ca\' Foscari")',
        passes: [
          { institution: 'Universidade de São Paulo' },
          { institution: 'Universidade de Sao Paulo' },
          { institution: 'universidade de são paulo (USP)' },
          { institution: "Allameh Tabataba'i University" },
          { institution: 'Allameh Tabataba’i University' },
          { institution: 'Allameh Tabataba i University' },
          { institution: 'Università Ca’ Foscari Venezia' },
          { institution: "Università Ca' Foscari Venezia" },
          { institution: 'Università Ca Foscari Venezia' },
          { institution: 'Universita Ca’ Foscari Venezia' },
        ],
        fails: [{ institution: 'Allameh Tabatabai University' }, {}],
      },
    ],
    [
      'institution with a comma, which is never split',
      {
        input: { institution: ['Educação, Cultura'] },
        clause: 'bibjson.institution.name:("Educação, Cultura")',
        passes: [
          { institution: 'Instituto de Educação, Cultura e Arte' },
          { institution: 'Instituto de Educacao, Cultura e Arte' },
        ],
        fails: [{ institution: 'Educação' }, { institution: 'Cultura' }],
      },
    ],
    [
      'added_since',
      {
        input: { added_since: '2024-01-01' },
        clause: 'created_date:[2024-01-01 TO 2100-01-01]',
        passes: [{ addedAt: '2024-01-01T00:00:00Z' }, { addedAt: '2026-11-21T05:35:11Z' }],
        fails: [{ addedAt: '2023-12-31T23:59:59Z' }],
      },
    ],
  ])('%s', (_, { input, clause, passes, fails }) => {
    const filters = policy(input);
    expect(filters.clauses.map((part) => part.clause)).toEqual([clause]);
    expect(passes.filter((values) => !filters.matches(row(values)))).toEqual([]);
    expect(fails.filter((values) => filters.matches(row(values)))).toEqual([]);
  });

  it('agrees with the sampled journals', () => {
    const titles = (input: Partial<PolicyFilterInput>) =>
      snapshot.rows.filter(policy(input).matches).map(({ title }) => title);
    expect(titles({ fees: 'no_apc', waiver: false, country: ['HK'] })).toEqual([
      'Hong Kong Medical Journal',
    ]);
    expect(titles({ max_apc: 100, fees: 'apc' })).toEqual(['Upsala Journal of Medical Sciences']);
    expect(titles({ max_apc: 900, apc_currency: 'GBP', fees: 'apc' })).toEqual([
      'Journal of Artificial Societies and Social Simulation',
    ]);
    // The Owl's paths leave out Science, which its codes hold.
    expect(titles({ subject: ['Q'], license: ['CC BY-NC-SA'] })).toEqual(['The Owl']);
  });
});

describe('policy filters together', () => {
  it('are none without an input, and pass every row', () => {
    const filters = policy({});
    expect(filters).toMatchObject({ applied: {}, clauses: [], notices: [] });
    expect(filters).not.toHaveProperty('liveRowFits');
    expect(filters.matches(row())).toBe(true);
  });

  it('combine with AND, each clause under the input to relax', () => {
    const filters = policy({ country: ['BR'], fees: 'no_apc', max_weeks: 10 });
    expect(filters.clauses.map(({ input }) => input).toSorted()).toEqual([
      'country',
      'fees',
      'max_weeks',
    ]);
    const passing = { country: 'Brazil', hasApc: false, weeksToPublication: 10 };
    expect(filters.matches(row(passing))).toBe(true);
    expect(filters.matches(row({ ...passing, country: 'Chile' }))).toBe(false);
    expect(filters.matches(row({ ...passing, hasApc: true }))).toBe(false);
    expect(filters.matches(row({ ...passing, weeksToPublication: 11 }))).toBe(false);
  });

  it('hold apart what an article record can answer, in its own fields', () => {
    const filters = policy({
      country: ['BR'],
      fees: 'none',
      institution: ['Chinese Academy of Sciences'],
      language: ['Portuguese'],
      max_weeks: 10,
      publisher: ['Universidade Federal'],
      subject: ['Nursing'],
    });
    expect(filters.articleClauses.toSorted((a, b) => a.input.localeCompare(b.input))).toEqual([
      { clause: 'bibjson.journal.country.exact:("BR")', input: 'country' },
      { clause: 'bibjson.journal.language.exact:("PT")', input: 'language' },
      { clause: 'bibjson.journal.publisher:("Universidade Federal")', input: 'publisher' },
      { clause: 'index.schema_codes_tree.exact:("LCC\\:RT1-120")', input: 'subject' },
    ]);
    expect(filters.clauses.map(({ input }) => input)).toContain('institution');
    expect(
      policy({
        fees: 'none',
        institution: ['Chinese Academy of Sciences'],
        max_weeks: 10,
        waiver: true,
      }).articleClauses,
    ).toEqual([]);
  });

  it('report each filter as it was resolved', () => {
    const filters = policy({
      added_since: '2024-01-01',
      apc_currency: 'EUR',
      country: ['uk, Turkey'],
      fees: 'none',
      institution: ['Chinese Academy of Sciences'],
      language: ['ger'],
      license: ['CC0'],
      max_apc: 800,
      preserved: false,
      publisher: ['Elsevier'],
      subject: ['rt1-120'],
    });
    expect(filters.applied).toEqual({
      added_since: '2024-01-01',
      apc_currency: 'EUR',
      country: ['United Kingdom', 'Türkiye'],
      fees: 'none',
      institution: ['Chinese Academy of Sciences'],
      language: ['German'],
      license: ['CC0'],
      max_apc: 800,
      preserved: false,
      publisher: ['Elsevier'],
      subject: ['Nursing'],
    });
  });

  it('say nothing of a currency without max_apc', () => {
    expect(policy({ apc_currency: 'EUR' })).toMatchObject({ applied: {}, clauses: [] });
  });

  it('split a comma-separated string, and leave a value that holds a comma whole', () => {
    expect(policy({ country: ['Iran, Islamic Republic of, TR'] }).clauses[0]?.clause).toBe(
      'bibjson.publisher.country.exact:("IR" OR "TR")',
    );
    expect(policy({ subject: ['Medicine, Nursing'] }).clauses[0]?.clause).toBe(
      'index.schema_codes_tree.exact:("LCC\\:R" OR "LCC\\:RT1-120")',
    );
  });
});

describe('max_apc', () => {
  const live = (apc: boolean | undefined, ...prices: { amount: number; currency: string }[]) => ({
    fees: { apc_prices: prices, ...(apc !== undefined && { apc }) },
  });

  it('checks a live row against its own prices', () => {
    const { liveRowFits } = policy({ max_apc: 500 });
    expect(liveRowFits?.(live(false))).toBe(true);
    expect(liveRowFits?.(live(true, usd(500)))).toBe(true);
    // The index returns this one: 300 is within the limit and USD is quoted.
    expect(liveRowFits?.(live(true, eur(300), usd(900)))).toBe(false);
    expect(liveRowFits?.(live(true))).toBe(false);
    expect(liveRowFits?.(live(undefined))).toBe(false);
  });

  it('keeps only charging journals with fees apc', () => {
    const { clauses, matches, notices } = policy({ fees: 'apc', max_apc: 500 });
    expect(clauses.map(({ clause }) => clause)).toContain('bibjson.apc.has_apc:true');
    expect(matches(row({ hasApc: false }))).toBe(false);
    expect(matches(row({ hasApc: true, prices: [usd(400)] }))).toBe(true);
    expect(notices).toEqual([]);
  });

  it('says that journals without an APC are included when fees is not set', () => {
    expect(policy({ apc_currency: 'GBP', max_apc: 500 }).notices).toEqual([
      'Journals with no APC are included. Those that charge one but quote no price in GBP are left out.',
    ]);
  });

  it.each([99.5, 1e21, 1e300])('sends %s as a plain whole number', (amount) => {
    expect(policy({ max_apc: amount }).clauses[0]?.clause).toMatch(/price:\[0 TO \d+\]\)\)$/);
  });
});

describe('a name that is not recognized', () => {
  it('fails with every such value of every filter and terms close to each', () => {
    const error = thrownBy(() =>
      policy({
        country: ['Brasil, Narnia', 'BR'],
        language: ['Portugese'],
        subject: ['Nursin', 'Medicine'],
      }),
    );
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unknown_filter_value' },
    });
    const { message } = error as Error;
    expect(message).toMatch(/country "Brasil" \(close: "Brazil"/);
    expect(message).toMatch(/country "Narnia"/);
    expect(message).toMatch(/language "Portugese" \(close: "Portuguese"/);
    expect(message).toMatch(/subject "Nursin" \(close: "Nursing"/);
    expect(message).not.toMatch(/"BR"|"Medicine" \(/);
  });

  it('says so when no term is close', () => {
    expect(thrownBy(() => policy({ country: ['Qwxzptk'] }))).toMatchObject({
      message: expect.stringContaining('country "Qwxzptk" (no close term)'),
    });
  });

  it('fails for article filters the same way', () => {
    expect(thrownBy(() => article({ country: ['Narnia'], subject: ['Astrology'] }))).toMatchObject({
      data: { reason: 'unknown_filter_value' },
      message: expect.stringMatching(/"Narnia".*"Astrology"/),
    });
  });

  it('does not turn a list of commas into an empty group', () => {
    expect(thrownBy(() => policy({ country: [' , '] }))).toMatchObject({
      data: { reason: 'unknown_filter_value' },
    });
  });
});

describe('a subject while the subject list has never loaded', () => {
  it('goes out as given when it is a code, with a notice', () => {
    const filters = withoutSubjects({ subject: ['qa1-939'] });
    expect(filters.clauses).toEqual([
      { clause: 'index.schema_codes_tree.exact:("LCC\\:QA1-939")', input: 'subject' },
    ]);
    expect(filters.applied).toEqual({ subject: ['QA1-939'] });
    expect(filters.notices).toEqual([
      'Subject QA1-939 was sent unchecked, because the subject list has not loaded. A mistyped code finds nothing.',
    ]);
  });

  it('names every code sent unchecked', () => {
    const { clauses, notices } = withoutSubjects({ subject: ['R', 'LCC:QA1-939'] });
    expect(clauses[0]?.clause).toBe('index.schema_codes_tree.exact:("LCC\\:R" OR "LCC\\:QA1-939")');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/R, QA1-939 .*unchecked/);
  });

  it('fails when it is a term, naming each one', () => {
    expect(thrownBy(() => withoutSubjects({ subject: ['R', 'Nursing', 'Law'] }))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'files_unavailable' },
      message: expect.stringMatching(/"Nursing", "Law"/),
    });
  });

  it('gives way to a value the caller has to correct', () => {
    expect(
      thrownBy(() => withoutSubjects({ country: ['Narnia'], subject: ['Nursing'] })),
    ).toMatchObject({ data: { reason: 'unknown_filter_value' } });
  });

  it('cannot be matched against CSV rows', () => {
    const { matches } = withoutSubjects({ subject: ['R'] });
    expect(() => matches(row({ subjectPaths: ['Medicine'] }))).toThrow(/subject index/);
  });

  it('does not hold back the other filters', () => {
    const { clauses, matches, notices } = withoutSubjects({ country: ['BR'] });
    expect(clauses).toHaveLength(1);
    expect(notices).toEqual([]);
    expect(matches(row({ country: 'Brazil' }))).toBe(true);
  });
});

describe('text sent to the index', () => {
  it.each([
    [
      'a query of its own',
      'x") OR created_date:[1990-01-01 TO 2100-01-01]',
      'x\\") OR created_date\\:[1990-01-01 TO 2100-01-01]',
    ],
    ['a trailing backslash', 'x\\', 'x\\\\'],
    ['marks that are no wildcards', 'a*b? c~2', 'a\\*b\\? c\\~2'],
    ['a slash and parentheses', 'a/b (c)', 'a/b (c)'],
  ])('stays inside its quotes with %s', (_, text, sent) => {
    expect(policy({ publisher: [text] }).clauses[0]?.clause).toBe(
      `bibjson.publisher.name:("${sent}")`,
    );
    expect(policy({ institution: [text] }).clauses[0]?.clause).toBe(
      `bibjson.institution.name:("${sent}")`,
    );
    expect(article({ affiliation: [text] }).clauses[0]?.clause).toBe(
      `bibjson.author.affiliations:("${sent}")`,
    );
  });

  it.each<[input: string, run: () => unknown]>([
    ['publisher', () => policy({ publisher: ['Elsevier', '---'] })],
    ['institution', () => policy({ institution: ['Chinese Academy of Sciences', '---'] })],
    ['affiliation', () => article({ affiliation: ['...'] })],
    ['author', () => article({ author: ' -, . ' })],
  ])('needs a letter or a digit in %s', (input, run) => {
    expect(thrownBy(run)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_query' },
      message: expect.stringContaining(input),
    });
  });
});

describe('names written another way than the index holds them', () => {
  it.each<[what: string, given: string, sent: string]>([
    ['decomposed accents', 'Sa\u0303o Paulo', 'S\u00e3o Paulo'],
    ['a soft hyphen', 'Insti\u00adtuto', 'Instituto'],
    ['a ligature', 'Scienti\ufb01c Press', 'Scientific Press'],
  ])('are repaired, and shown as they are sent: %s', (_, given, sent) => {
    const journals = policy({ publisher: [given] });
    expect(journals.clauses[0]?.clause).toBe(`bibjson.publisher.name:("${sent}")`);
    expect(journals.articleClauses[0]?.clause).toBe(`bibjson.journal.publisher:("${sent}")`);
    expect(journals.applied).toEqual({ publisher: [sent] });
    expect(journals.matches(row({ publisher: sent }))).toBe(true);

    const institutions = policy({ institution: [given] });
    expect(institutions.clauses[0]?.clause).toBe(`bibjson.institution.name:("${sent}")`);
    expect(institutions.articleClauses).toEqual([]);
    expect(institutions.applied).toEqual({ institution: [sent] });
    expect(institutions.matches(row({ institution: sent }))).toBe(true);
    expect(institutions.matches(row({ institution: given }))).toBe(true);

    const articles = article({ affiliation: [given] });
    expect(articles.clauses[0]?.clause).toBe(`bibjson.author.affiliations:("${sent}")`);
    expect(articles.applied).toEqual({ affiliation: [sent] });
  });

  it.each<[given: string, clause: string, applied: string]>([
    ['Mu\u0308ller', '"M\u00fcller"', 'M\u00fcller'],
    ['O\u00b4Brien, J\u00adane', '"O\'Brien" AND "Jane"', "O'Brien, Jane"],
    ['O’Brien', '"O’Brien"', 'O’Brien'],
  ])('are repaired in author too: %s', (given, clause, applied) => {
    const filters = article({ author: given });
    expect(filters.clauses[0]?.clause).toBe(`bibjson.author.name:(${clause})`);
    expect(filters.applied).toEqual({ author: applied });
    expect(filters.matching?.name).toBe(applied);
  });

  it.each([
    'John P. A. Ioannidis',
    'John P.A. Ioannidis',
    'John P.A Ioannidis',
    'John PA Ioannidis',
  ])('expands multi-letter author initials across all three index forms: %s', (given) => {
    const filters = article({ author: given });
    expect(filters.clauses[0]?.clause).toBe(
      'bibjson.author.name:("John" AND ("P.A." OR "P A" OR "PA") AND "Ioannidis")',
    );
    expect(filters.applied.author).toBe(given);
    expect(filters.matching?.nameTerms).toEqual([
      { kind: 'word', word: 'John' },
      { kind: 'initials', letters: ['P', 'A'] },
      { kind: 'word', word: 'Ioannidis' },
    ]);
  });

  it('keeps single initials, hyphenated initials, and all-caps names unexpanded in author', () => {
    expect(article({ author: 'John P. Ioannidis' }).clauses[0]?.clause).toBe(
      'bibjson.author.name:("John" AND "P." AND "Ioannidis")',
    );
    expect(article({ author: 'J.-P. Sartre' }).clauses[0]?.clause).toBe(
      'bibjson.author.name:("J.-P." AND "Sartre")',
    );
    expect(article({ author: 'JOHN PA IOANNIDIS' }).clauses[0]?.clause).toBe(
      'bibjson.author.name:("JOHN" AND "PA" AND "IOANNIDIS")',
    );
    expect(article({ author: 'J., P. Smith' }).clauses[0]?.clause).toBe(
      'bibjson.author.name:("J." AND "P." AND "Smith")',
    );
  });
});

describe('the spellings of a name', () => {
  const ALL =
    '("Xi\'an Medical University" OR "Xi’an Medical University" OR "Xi an Medical University")';
  const ALONE = '("Xi\'an Medical University")';
  const NAMES = ["Xi'an Medical University"];

  it('are all sent, with the names as given kept for when they do not fit', () => {
    expect(article({ affiliation: NAMES })).toEqual({
      applied: { affiliation: NAMES },
      clauses: [
        {
          asGiven: `bibjson.author.affiliations:${ALONE}`,
          clause: `bibjson.author.affiliations:${ALL}`,
          input: 'affiliation',
        },
      ],
      matching: {
        affiliations: [
          "Xi'an Medical University",
          'Xi’an Medical University',
          'Xi an Medical University',
        ],
      },
      notices: [],
    });
    expect(policy({ publisher: NAMES })).toMatchObject({
      applied: { publisher: NAMES },
      articleClauses: [
        {
          asGiven: `bibjson.journal.publisher:${ALONE}`,
          clause: `bibjson.journal.publisher:${ALL}`,
        },
      ],
      clauses: [
        { asGiven: `bibjson.publisher.name:${ALONE}`, clause: `bibjson.publisher.name:${ALL}` },
      ],
      notices: [],
    });
    expect(policy({ institution: NAMES })).toMatchObject({
      applied: { institution: NAMES },
      articleClauses: [],
      clauses: [
        {
          asGiven: `bibjson.institution.name:${ALONE}`,
          clause: `bibjson.institution.name:${ALL}`,
        },
      ],
      notices: [],
    });
  });

  it('are not kept apart for names that have no other', () => {
    const plain = ['University of Washington', 'Paris'];
    for (const { articleClauses = [], clauses } of [
      article({ affiliation: plain }) as Partial<ReturnType<typeof policy>>,
      policy({ publisher: plain }),
      policy({ institution: plain }),
    ]) {
      expect([...(clauses ?? []), ...articleClauses].flatMap(Object.keys)).not.toContain('asGiven');
    }
  });

  it('are looked for in one author, beside the name and the iD', () => {
    const { matching } = article({
      affiliation: ['A&M'],
      author: 'Smith',
      orcid: 'https://orcid.org/0000-0002-1825-0097',
    });
    expect(matching).toEqual({
      affiliations: ['A&M', 'A and M', 'A &amp; M'],
      name: 'Smith',
      nameTerms: [{ kind: 'word', word: 'Smith' }],
      orcid: '0000-0002-1825-0097',
    });
    expect(article({ issns: ['1932-6203'], year_to: 2020 })).not.toHaveProperty('matching');
  });
});

describe('wildcards in a name', () => {
  const ignored = (inputs: string) =>
    `Wildcards (* and ?) in ${inputs} were ignored. Only whole words match there.`;

  it('are dropped from publisher and institution, with one combined notice', () => {
    const both = policy({
      institution: ['Acad* Sciences'],
      publisher: ['Univ* Press', 'Elsevier'],
    });
    expect(both.clauses.map(({ clause }) => clause)).toEqual([
      'bibjson.publisher.name:("Univ Press" OR "Elsevier")',
      'bibjson.institution.name:("Acad Sciences")',
    ]);
    expect(both.applied).toEqual({
      institution: ['Acad Sciences'],
      publisher: ['Univ Press', 'Elsevier'],
    });
    expect(both.notices).toEqual([ignored('publisher and institution')]);
    expect(policy({ publisher: ['Univ* Press'] }).notices).toEqual([ignored('publisher')]);
    expect(policy({ institution: ['Acad* Sciences'] }).notices).toEqual([ignored('institution')]);
  });

  it('are dropped from author and affiliation, with one notice', () => {
    const filters = article({ affiliation: ['Hospital*'], author: 'garc?a, J.' });
    expect(filters.clauses.map(({ clause }) => clause)).toEqual([
      // The index splits a word at the mark, so its parts stay in order.
      'bibjson.author.name:("garc a" AND "J.")',
      'bibjson.author.affiliations:("Hospital")',
    ]);
    expect(filters.applied).toEqual({ affiliation: ['Hospital'], author: 'garc a, J.' });
    expect(filters.notices).toEqual([ignored('author and affiliation')]);
    expect(article({ author: 'garc*' }).notices).toEqual([ignored('author')]);
    expect(article({ affiliation: ['garc*'] }).notices).toEqual([ignored('affiliation')]);
  });

  it('come after the notice of max_apc and before that of a subject', () => {
    const { notices } = resolvePolicyFilters(
      { apc_currency: 'USD', max_apc: 5, publisher: ['Univ*'], subject: ['R'] },
      undefined,
    );
    expect(notices.map((notice) => notice.split(' ')[0])).toEqual([
      'Journals',
      'Wildcards',
      'Subject',
    ]);
  });

  it('are not seen in marks that belong to the name', () => {
    const names = ['Where to?', 'Lehrer*innen', 'A* Press'];
    const filters = policy({ publisher: names });
    expect(filters).toMatchObject({ applied: { publisher: names }, notices: [] });
    expect(article({ affiliation: names, author: 'Li*' }).notices).toEqual([]);
  });
});

describe('each article filter', () => {
  it.each<[name: string, input: ArticleFilterInput, clause: string, applied: object]>([
    [
      'author, every word in any order',
      { author: 'Smith, J.' },
      'bibjson.author.name:("Smith" AND "J.")',
      { author: 'Smith, J.' },
    ],
    [
      'orcid, in both stored forms',
      { orcid: '0000-0002-1694-233x' },
      'bibjson.author.orcid_id.exact:("https\\://orcid.org/0000-0002-1694-233X" OR "http\\://orcid.org/0000-0002-1694-233X")',
      { orcid: '0000-0002-1694-233X' },
    ],
    [
      'orcid, given as a URL',
      { orcid: 'https://orcid.org/0000-0002-1825-0097' },
      'bibjson.author.orcid_id.exact:("https\\://orcid.org/0000-0002-1825-0097" OR "http\\://orcid.org/0000-0002-1825-0097")',
      { orcid: '0000-0002-1825-0097' },
    ],
    [
      'affiliation, each value a phrase that is never split',
      { affiliation: ['University of Washington', 'Seattle, WA'] },
      'bibjson.author.affiliations:("University of Washington" OR "Seattle, WA")',
      { affiliation: ['University of Washington', 'Seattle, WA'] },
    ],
    [
      'issns, normalized and split',
      { issns: ['19326203, 2749-988x', 'ISSN 1932-6203'] },
      'index.issn.exact:("1932-6203" OR "2749-988X")',
      { issns: ['1932-6203', '2749-988X'] },
    ],
    [
      'issns, print and electronic in one text',
      { issns: ['1932-6203 (print) / 2749-988X (online)'] },
      'index.issn.exact:("1932-6203" OR "2749-988X")',
      { issns: ['1932-6203', '2749-988X'] },
    ],
    [
      'subject, by code',
      { subject: ['Nursing'] },
      'index.schema_codes_tree.exact:("LCC\\:RT1-120")',
      { subject: ['Nursing'] },
    ],
    [
      "country, the journal publisher's",
      { country: ['br', 'uk'] },
      'bibjson.journal.country.exact:("BR" OR "GB")',
      { country: ['Brazil', 'United Kingdom'] },
    ],
    [
      'both years',
      { year_from: 2020, year_to: 2021 },
      'bibjson.year:[2020 TO 2021]',
      { year_from: 2020, year_to: 2021 },
    ],
    [
      'one year',
      { year_from: 2024, year_to: 2024 },
      'bibjson.year:[2024 TO 2024]',
      { year_from: 2024, year_to: 2024 },
    ],
    ['a first year alone', { year_from: 2020 }, 'bibjson.year:[2020 TO 2100]', { year_from: 2020 }],
    ['a last year alone', { year_to: 2020 }, 'bibjson.year:[1000 TO 2020]', { year_to: 2020 }],
    [
      'added_since, in the clause journals have',
      { added_since: '2026-06-01' },
      'created_date:[2026-06-01 TO 2100-01-01]',
      { added_since: '2026-06-01' },
    ],
  ])('%s', (_, input, clause, applied) => {
    const filters = article(input);
    expect(filters.clauses.map((part) => part.clause)).toEqual([clause]);
    expect(filters.applied).toEqual(applied);
    expect(filters.notices).toEqual([]);
  });

  it('are none without an input', () => {
    expect(article({})).toEqual({ applied: {}, clauses: [], notices: [] });
  });

  it('swap years given the wrong way round, and say so', () => {
    const filters = article({ year_from: 2025, year_to: 2020 });
    expect(filters.clauses[0]?.clause).toBe('bibjson.year:[2020 TO 2025]');
    expect(filters.applied).toEqual({ year_from: 2020, year_to: 2025 });
    expect(filters.notices).toEqual([
      'year_from 2025 is after year_to 2020, so the two were swapped.',
    ]);
  });

  it('carry the notice of a subject sent unchecked', () => {
    expect(resolveArticleFilters({ subject: ['LCC:R'] }, undefined).notices).toEqual([
      'Subject R was sent unchecked, because the subject list has not loaded. A mistyped code finds nothing.',
    ]);
  });

  it('fail on a bad ISSN or ORCID iD, naming every one', () => {
    expect(
      thrownBy(() =>
        article({ issns: ['1932-6203', '1932-6204, 0000'], orcid: '0000-0002-1825-0098' }),
      ),
    ).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_identifier' },
      message: expect.stringMatching(/"1932-6204", "0000".*"0000-0002-1825-0098"/),
    });
  });

  it.each<[what: string, input: ArticleFilterInput]>([
    ['an ISSN alone', { issns: ['2749-9880'] }],
    ['an ORCID iD alone', { orcid: 'Josiah Carberry' }],
    ['a list of commas', { issns: [' , '] }],
  ])('fail on %s', (_, input) => {
    expect(thrownBy(() => article(input))).toMatchObject({
      data: { reason: 'invalid_identifier' },
    });
  });
});

describe('institution accent expansion from the journal file (#51)', () => {
  const CATALOG = [
    'Faculdade de Medicina da Universidade de São Paulo',
    'Escola Politécnica da Universidade de São Paulo',
    'Universidade de Sao Paulo',
    'Instituto de Física, Universidad Nacional Autónoma de México',
    'Universidade Federal do Paraná',
    'Universitat Autònoma de Barcelona',
    'Universitat Autonoma de Barcelona',
    'Universidad de Buenos Aires',
    'Borsa İstanbul Anonim Sirketi',
    'TÜBİTAK ULAKBİM',
    'Uniwersytet Mikołaja Kopernika w Toruniu',
    'Høgskolen i Innlandet',
    'Stiftung Preußischer Kulturbesitz',
    'Trường Đại học Vinh',
    "Faculté de Droit de l'Université Laval",
    'Presses de l’Université de Kinshasa',
    'Université Paris Cité',
    "Allameh Tabataba'i University",
  ];

  it('expands plain and accented USP identically to 2 phrases, keeping applied as given and setting asGiven', () => {
    const plain = policy({ institution: ['Universidade de Sao Paulo'] }, subjects, CATALOG);
    const accented = policy({ institution: ['Universidade de São Paulo'] }, subjects, CATALOG);
    expect(plain.applied).toEqual({ institution: ['Universidade de Sao Paulo'] });
    expect(accented.applied).toEqual({ institution: ['Universidade de São Paulo'] });
    expect(plain.clauses).toEqual([
      {
        asGiven: 'bibjson.institution.name:("Universidade de Sao Paulo")',
        clause:
          'bibjson.institution.name:("Universidade de Sao Paulo" OR "Universidade de São Paulo")',
        input: 'institution',
      },
    ]);
    expect(accented.clauses).toEqual([
      {
        asGiven: 'bibjson.institution.name:("Universidade de São Paulo")',
        clause:
          'bibjson.institution.name:("Universidade de São Paulo" OR "Universidade de Sao Paulo")',
        input: 'institution',
      },
    ]);
    expect(plain.notices).toEqual([]);
    expect(plain.matches(row({ institution: 'Universidade de São Paulo' }))).toBe(true);
    expect(plain.matches(row({ institution: 'Universidade de Sao Paulo' }))).toBe(true);
  });

  it('preserves original CSV casing for non-NFD Latin and Turkish İ and adds nothing for broad terms', () => {
    for (const [given, added] of [
      ['Borsa Istanbul', 'Borsa İstanbul'],
      ['TUBITAK', 'TÜBİTAK'],
      ['Mikolaja Kopernika', 'Mikołaja Kopernika'],
      ['Hogskolen i Innlandet', 'Høgskolen i Innlandet'],
      ['Preussischer Kulturbesitz', 'Preußischer Kulturbesitz'],
      ['Dai hoc Vinh', 'Đại học Vinh'],
    ] as const) {
      const resolved = policy({ institution: [given] }, subjects, CATALOG);
      expect(resolved.clauses[0]).toEqual({
        asGiven: `bibjson.institution.name:("${given}")`,
        clause: `bibjson.institution.name:("${given}" OR "${added}")`,
        input: 'institution',
      });
      expect(resolved.clauses[0]?.clause).not.toContain('i\u0307');
    }

    const broad = policy({ institution: ['Universidad'] }, subjects, CATALOG);
    expect(broad.clauses).toEqual([
      { clause: 'bibjson.institution.name:("Universidad")', input: 'institution' },
    ]);
    expect(broad.notices).toEqual([]);
  });

  it('keeps interior apostrophes intact across both clause expansion and CSV matching', () => {
    const univ = policy({ institution: ['Universite'] }, subjects, CATALOG);
    expect(univ.clauses[0]?.clause).toBe('bibjson.institution.name:("Universite" OR "Université")');
    expect(univ.matches(row({ institution: 'Université Paris Cité' }))).toBe(true);
    expect(univ.matches(row({ institution: "Faculté de Droit de l'Université Laval" }))).toBe(
      false,
    );

    const lUniv = policy({ institution: ["l'Universite"] }, subjects, CATALOG);
    expect(lUniv.clauses[0]?.clause).toBe(
      'bibjson.institution.name:("l\'Universite" OR "l’Universite" OR "l Universite" OR "l\'Université" OR "l’Université" OR "l Université")',
    );
    expect(lUniv.matches(row({ institution: "Faculté de Droit de l'Université Laval" }))).toBe(
      true,
    );
    expect(lUniv.matches(row({ institution: 'Presses de l’Université de Kinshasa' }))).toBe(true);

    const tabataba = policy({ institution: ['Tabataba'] }, subjects, CATALOG);
    expect(tabataba.clauses[0]?.clause).toBe('bibjson.institution.name:("Tabataba")');
    expect(tabataba.matches(row({ institution: "Allameh Tabataba'i University" }))).toBe(false);
  });

  it('falls back to withSpellings with an accents-count notice when institutions is unavailable', () => {
    const unavailable = withoutSubjects({ institution: ["Allameh Tabataba'i University"] });
    expect(unavailable.clauses).toEqual([
      {
        asGiven: 'bibjson.institution.name:("Allameh Tabataba\'i University")',
        clause:
          'bibjson.institution.name:("Allameh Tabataba\'i University" OR "Allameh Tabataba’i University" OR "Allameh Tabataba i University")',
        input: 'institution',
      },
    ]);
    expect(unavailable.notices).toEqual([
      'The journal file could not be read in time, so accents count in institution.',
    ]);

    const combined = withoutSubjects({
      institution: ['Universidade de Sao Paulo'],
      subject: ['R'],
    });
    expect(combined.notices).toEqual([
      'Subject R was sent unchecked, because the subject list has not loaded. A mistyped code finds nothing.',
      'The journal file could not be read in time, so accents count in institution.',
    ]);
  });

  it('validates searchable institution names ahead of file loading via assertSearchableNames', () => {
    expect(() => assertSearchableNames('institution', ['Universidade de Sao Paulo'])).not.toThrow();
    expect(thrownBy(() => assertSearchableNames('institution', ['---']))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_query' },
    });
  });
});
