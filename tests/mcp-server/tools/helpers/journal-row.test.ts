/**
 * @fileoverview The journal row and the policy block: every field in the schema
 * and in text, and a missing value never read as "no" or 0.
 * @module tests/mcp-server/tools/helpers/journal-row.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  describedJournalLines,
  type JournalPolicyOutput,
  type JournalRowOutput,
  journalPolicyLines,
  journalPolicySchema,
  journalRowLines,
  journalRowSchema,
} from '@/mcp-server/tools/definitions/_journal-row.js';
import { textOfHtml as textOf, toHtml } from '../../../helpers/markdown.js';

const FULL_ROW: JournalRowOutput = {
  added_on: '2017-11-14',
  alternative_title: 'Upsala läkareförenings förhandlingar',
  author_keeps_copyright: true,
  country: 'Sweden',
  discontinued_on: '2027-01-31',
  fees: {
    apc: true,
    apc_prices: [
      { amount: 580, currency: 'SEK' },
      { amount: 65.5, currency: 'USD' },
    ],
    other_charges: false,
    waiver: true,
  },
  homepage: 'https://ujms.net/index.php/ujms',
  issns: { electronic: '2000-1967', print: '0300-9734' },
  languages: ['English', 'Swedish'],
  last_full_review: '2023-05-06',
  licenses: ['CC BY', 'CC BY-NC'],
  preserved: false,
  publisher: 'Upsala Medical Society',
  record_url: 'https://doaj.org/toc/0123456789abcdef0123456789abcdef',
  replaced_by: ['1932-6203', '2045-2322'],
  review_process: ['Single anonymous peer review', 'Open peer review'],
  subjects: ['Medicine', 'Nursing'],
  title: 'Upsala Journal of Medical Sciences',
  weeks_to_publication: 30,
};

const SPARSE_ROW: JournalRowOutput = {
  added_on: '2020-01-01',
  fees: { apc_prices: [] },
  issns: {},
  languages: [],
  licenses: [],
  record_url: 'https://doaj.org/toc/fedcba9876543210fedcba9876543210',
  review_process: [],
  subjects: [],
  title: 'Sparse Letters',
};

const FULL_POLICY: JournalPolicyOutput = {
  article_records: { count: 1204, latest_added: '2026-11-19', snapshot_date: '2026-11-21' },
  deposit_policy_directories: ['Open Policy Finder', 'Mir@bel'],
  has_deposit_policy: true,
  institution: { country: 'Sweden', name: 'Uppsala University' },
  keywords: ['medicine', 'public health'],
  labels: ['s2o', 'mirror'],
  license_in_articles: true,
  national_libraries: ['National Library of Sweden'],
  open_access_since: 2010,
  persistent_identifiers: ['DOI', 'ARK'],
  plagiarism_screening: false,
  preservation_services: ['CLOCKSS', 'PMC'],
  record_updated: { date: '2025-09-08', snapshot_date: '2026-11-21' },
  replaces: ['1304-9399'],
  urls: {
    aims_scope: 'https://ujms.net/aims',
    apc: 'https://ujms.net/apc',
    author_instructions: 'https://ujms.net/authors',
    copyright: 'https://ujms.net/copyright',
    deposit_policy: 'https://ujms.net/deposit',
    editorial_board: 'https://ujms.net/board',
    license_terms: 'https://ujms.net/license',
    open_access_statement: 'https://ujms.net/oa',
    other_charges: 'https://ujms.net/charges',
    plagiarism: 'https://ujms.net/plagiarism',
    preservation: 'https://ujms.net/preservation',
    review_process: 'https://ujms.net/review',
    waiver: 'https://ujms.net/waiver',
  },
  uses_persistent_identifiers: true,
};

const SPARSE_POLICY: JournalPolicyOutput = { keywords: [], urls: {} };

/** `label: text` of each nested item, by label. Fails on a label used twice or a line of another form. */
function fields(lines: readonly string[]): Record<string, string> {
  const found = new Map<string, string>();
  for (const line of lines) {
    const [, label, text] = /^ {2}- \*\*(.+?):\*\* (.*)$/s.exec(line) ?? [];
    if (label === undefined || text === undefined) throw new Error(`Not a nested item: ${line}`);
    if (found.has(label)) throw new Error(`Two items are labeled ${label}.`);
    found.set(label, text);
  }
  return Object.fromEntries(found);
}

/** Names of a schema's fields, nested ones as `parent.child`. */
function optionalFields(schema: z.ZodObject): string[] {
  return Object.entries(schema.shape).flatMap(([name, field]) => {
    const inner = field instanceof z.ZodOptional ? field.unwrap() : field;
    const own = field instanceof z.ZodOptional ? [name] : [];
    return inner instanceof z.ZodObject
      ? [...own, ...optionalFields(inner).map((child) => `${name}.${child}`)]
      : own;
  });
}

const has = (value: unknown, path: string) =>
  path
    .split('.')
    .reduce<unknown>((held, key) => (held as Record<string, unknown> | undefined)?.[key], value) !==
  undefined;

describe('the samples', () => {
  it.each([
    ['row', journalRowSchema, FULL_ROW, SPARSE_ROW],
    ['policy', journalPolicySchema, FULL_POLICY, SPARSE_POLICY],
  ] as const)('of a %s have every optional field, and none', (_, schema, full, sparse) => {
    expect(schema.parse(full)).toEqual(full);
    expect(schema.parse(sparse)).toEqual(sparse);
    const optional = optionalFields(schema);
    expect(optional.length).toBeGreaterThan(8);
    expect(optional.filter((path) => !has(full, path))).toEqual([]);
    expect(optional.filter((path) => has(sparse, path))).toEqual([]);
  });
});

describe('a journal row', () => {
  it('says everything it holds', () => {
    const [title, ...rest] = journalRowLines(FULL_ROW);
    expect(title).toBe('- **Upsala Journal of Medical Sciences**');
    expect(fields(rest)).toEqual({
      'Added on': '2017-11-14',
      'Alternative title': 'Upsala läkareförenings förhandlingar',
      'Authors keep copyright': 'yes',
      Country: 'Sweden',
      'DOAJ record':
        '[https://doaj.org/toc/0123456789abcdef0123456789abcdef](<https://doaj.org/toc/0123456789abcdef0123456789abcdef>)',
      'Discontinued on': '2027-01-31',
      Fees: 'APC yes, 580 SEK or 65.5 USD; other charges no; waiver policy yes',
      Homepage: '[https://ujms.net/index.php/ujms](<https://ujms.net/index.php/ujms>)',
      ISSN: 'print 0300-9734, electronic 2000-1967',
      Languages: 'English | Swedish',
      'Last full review': '2023-05-06',
      Licenses: 'CC BY | CC BY-NC',
      'Peer review': 'Single anonymous peer review | Open peer review',
      Preserved: 'no',
      Publisher: 'Upsala Medical Society',
      'Replaced by': '1932-6203 | 2045-2322',
      Subjects: 'Medicine | Nursing',
      'Weeks to publication': '30',
    });
  });

  it('says "not recorded" for what it lacks, and never "no" or 0', () => {
    const [title, ...rest] = journalRowLines(SPARSE_ROW);
    expect(title).toBe('- **Sparse Letters**');
    expect(fields(rest)).toEqual({
      'Added on': '2020-01-01',
      'Authors keep copyright': 'not recorded',
      Country: 'not recorded',
      'DOAJ record':
        '[https://doaj.org/toc/fedcba9876543210fedcba9876543210](<https://doaj.org/toc/fedcba9876543210fedcba9876543210>)',
      Fees: 'APC not recorded; other charges not recorded; waiver policy not recorded',
      Homepage: 'not recorded',
      ISSN: 'print not recorded, electronic not recorded',
      Languages: 'not recorded',
      'Last full review': 'not recorded',
      Licenses: 'not recorded',
      'Peer review': 'not recorded',
      Preserved: 'not recorded',
      Publisher: 'not recorded',
      Subjects: 'not recorded',
      'Weeks to publication': 'not recorded',
    });
  });

  it.each<[what: string, fees: JournalRowOutput['fees'], text: string]>([
    ['no APC', { apc: false, apc_prices: [], other_charges: true, waiver: false }, 'APC no'],
    ['an APC without a price', { apc: true, apc_prices: [] }, 'APC yes, price not recorded'],
    [
      'a price without a yes or no',
      { apc_prices: [{ amount: 0, currency: 'EUR' }] },
      'APC not recorded, 0 EUR',
    ],
  ])('states %s as such', (_, fees, text) => {
    const { Fees } = fields(journalRowLines({ ...SPARSE_ROW, fees }).slice(1));
    expect(Fees?.split(';')[0]).toBe(text);
  });

  it('tells 0 weeks and a "no" from a missing answer', () => {
    const row = { ...SPARSE_ROW, author_keeps_copyright: false, weeks_to_publication: 0 };
    expect(fields(journalRowLines(row).slice(1))).toMatchObject({
      'Authors keep copyright': 'no',
      'Weeks to publication': '0',
    });
  });

  it.each([
    ['print', { print: '0300-9734' }, 'print 0300-9734, electronic not recorded'],
    ['electronic', { electronic: '2000-1967' }, 'print not recorded, electronic 2000-1967'],
  ])('says which ISSN is missing when only the %s one is there', (_, issns, text) => {
    expect(fields(journalRowLines({ ...SPARSE_ROW, issns }).slice(1)).ISSN).toBe(text);
  });
});

describe('a policy block', () => {
  it('says everything it holds', () => {
    expect(fields(journalPolicyLines(FULL_POLICY))).toEqual({
      'Article records': '1204, latest added 2026-11-19, in the journal file of 2026-11-21',
      'Deposit policy': 'yes',
      'Deposit policy directories': 'Open Policy Finder | Mir@bel',
      Institution: 'Uppsala University, country Sweden',
      Keywords: 'medicine | public health',
      Labels: 's2o | mirror',
      'License in articles': 'yes',
      'National libraries': 'National Library of Sweden',
      'Open access since': '2010',
      'Persistent identifiers': 'DOI | ARK',
      'Plagiarism screening': 'no',
      'Policy pages':
        '[APC](<https://ujms.net/apc>), [other charges](<https://ujms.net/charges>), [fee waiver](<https://ujms.net/waiver>), [copyright](<https://ujms.net/copyright>), [review process](<https://ujms.net/review>), [editorial board](<https://ujms.net/board>), [aims and scope](<https://ujms.net/aims>), [author instructions](<https://ujms.net/authors>), [open access statement](<https://ujms.net/oa>), [license terms](<https://ujms.net/license>), [plagiarism policy](<https://ujms.net/plagiarism>), [preservation](<https://ujms.net/preservation>), [deposit policy](<https://ujms.net/deposit>)',
      'Preservation services': 'CLOCKSS | PMC',
      'Record last edited': '2025-09-08, in the journal file of 2026-11-21',
      Replaces: '1304-9399',
      'Uses persistent identifiers': 'yes',
    });
  });

  it('says "not recorded" for what it lacks, and never "no", "none", or 0', () => {
    expect(fields(journalPolicyLines(SPARSE_POLICY))).toEqual({
      'Article records': 'not recorded',
      'Deposit policy': 'not recorded',
      'Deposit policy directories': 'not recorded',
      Institution: 'not recorded',
      Keywords: 'not recorded',
      'License in articles': 'not recorded',
      'National libraries': 'not recorded',
      'Open access since': 'not recorded',
      'Persistent identifiers': 'not recorded',
      'Plagiarism screening': 'not recorded',
      'Policy pages not recorded':
        'APC, other charges, fee waiver, copyright, review process, editorial board, aims and scope, author instructions, open access statement, license terms, plagiarism policy, preservation, deposit policy',
      'Preservation services': 'not recorded',
      'Record last edited': 'not recorded',
      'Uses persistent identifiers': 'not recorded',
    });
  });

  it('renders absent lists as "none" when their governing boolean is false and "not recorded" otherwise', () => {
    // Recorded false on all flags (1699-7778 shape), via both journalPolicyLines and describedJournalLines
    const allNoPolicy: JournalPolicyOutput = {
      ...SPARSE_POLICY,
      has_deposit_policy: false,
      license_in_articles: false,
      uses_persistent_identifiers: false,
    };
    const expectedAllNo = {
      'Deposit policy': 'no',
      'Deposit policy directories': 'none',
      'License in articles': 'no',
      'National libraries': 'none',
      'Persistent identifiers': 'none',
      'Preservation services': 'none',
      'Uses persistent identifiers': 'no',
    };
    expect(fields(journalPolicyLines(allNoPolicy, { preserved: false }))).toMatchObject(
      expectedAllNo,
    );
    expect(
      fields(
        describedJournalLines({ ...SPARSE_ROW, policy: allNoPolicy, preserved: false }).slice(1),
      ),
    ).toMatchObject({ ...expectedAllNo, Preserved: 'no' });

    // Governing boolean true with absent lists still renders "not recorded" (e.g. preserved: true with only preservation_services)
    const trueAbsent = fields(
      describedJournalLines({
        ...SPARSE_ROW,
        policy: {
          ...SPARSE_POLICY,
          has_deposit_policy: true,
          preservation_services: ['CLOCKSS'],
          uses_persistent_identifiers: true,
        },
        preserved: true,
      }).slice(1),
    );
    expect(trueAbsent).toMatchObject({
      'Deposit policy': 'yes',
      'Deposit policy directories': 'not recorded',
      'National libraries': 'not recorded',
      'Persistent identifiers': 'not recorded',
      'Preservation services': 'CLOCKSS',
      Preserved: 'yes',
      'Uses persistent identifiers': 'yes',
    });

    // Non-empty list always renders its values even beside a false boolean (e.g. TIDAL fixture)
    const contradictory = fields(
      describedJournalLines({
        ...SPARSE_ROW,
        policy: {
          ...SPARSE_POLICY,
          deposit_policy_directories: ['Open Policy Finder'],
          has_deposit_policy: false,
          national_libraries: ['National Library of Nowhere'],
          persistent_identifiers: ['DOI'],
          uses_persistent_identifiers: false,
        },
        preserved: false,
      }).slice(1),
    );
    expect(contradictory).toMatchObject({
      'Deposit policy': 'no',
      'Deposit policy directories': 'Open Policy Finder',
      'National libraries': 'National Library of Nowhere',
      'Persistent identifiers': 'DOI',
      'Preservation services': 'none',
      Preserved: 'no',
      'Uses persistent identifiers': 'no',
    });
  });

  it('names the missing pages beside the ones there are', () => {
    const { apc, waiver } = FULL_POLICY.urls;
    const block = fields(
      journalPolicyLines({
        ...SPARSE_POLICY,
        urls: { apc: apc as string, waiver: waiver as string },
      }),
    );
    expect(block['Policy pages']).toBe(
      '[APC](<https://ujms.net/apc>), [fee waiver](<https://ujms.net/waiver>)',
    );
    const missing = block['Policy pages not recorded']?.split(', ');
    expect(missing).toHaveLength(11);
    expect(missing).not.toContain('APC');
    expect(missing).not.toContain('fee waiver');
  });

  it('states a count of 0 and what is missing beside it', () => {
    const block = fields(
      journalPolicyLines({
        ...SPARSE_POLICY,
        article_records: { count: 0, snapshot_date: '2026-11-21' },
        institution: { name: 'Uppsala University' },
      }),
    );
    expect(block['Article records']).toBe(
      '0, latest added not recorded, in the journal file of 2026-11-21',
    );
    expect(block.Institution).toBe('Uppsala University, country not recorded');
  });
});

describe('values that mean something in Markdown', () => {
  const HOSTILE = '- **A** | <b>B</b>\n# C [d](https://example.org/x) \\';
  const page = 'https://example.org/fees (all)/a_b*c*.html';
  const row: JournalRowOutput = {
    ...FULL_ROW,
    alternative_title: HOSTILE,
    country: HOSTILE,
    homepage: 'javascript:alert(1)',
    languages: [HOSTILE, 'English'],
    publisher: HOSTILE,
    review_process: [HOSTILE],
    subjects: [HOSTILE],
    title: HOSTILE,
  };
  const policy: JournalPolicyOutput = {
    ...FULL_POLICY,
    institution: { country: HOSTILE, name: HOSTILE },
    keywords: [HOSTILE],
    national_libraries: [HOSTILE],
    urls: { apc: page, waiver: 'data:text/html,<b>x</b>' },
  };
  const [html = ''] = toHtml([[...journalRowLines(row), ...journalPolicyLines(policy)].join('\n')]);

  it('read back unchanged, each in its own item', () => {
    const [, title, items = ''] =
      /^<ul>\n<li><strong>(.*?)<\/strong>\n<ul>\n(.*)<\/ul>\n<\/li>\n<\/ul>\n+$/s.exec(html) ?? [];
    expect(textOf(title ?? '')).toBe(HOSTILE);
    const read = Object.fromEntries(
      [...items.matchAll(/<li><strong>(.*?):<\/strong> (.*?)<\/li>\n/gs)].map(
        ([, label = '', text = '']) => [label, textOf(text)],
      ),
    );
    expect(read).toMatchObject({
      'Alternative title': HOSTILE,
      Country: HOSTILE,
      Homepage: 'javascript:alert(1) (javascript:alert(1))',
      Institution: `${HOSTILE}, country ${HOSTILE}`,
      Keywords: HOSTILE,
      Languages: `${HOSTILE} | English`,
      'National libraries': HOSTILE,
      'Peer review': HOSTILE,
      'Policy pages': 'APC, fee waiver (data:text/html,<b>x</b>)',
      Publisher: HOSTILE,
      Subjects: HOSTILE,
    });
    // 18 fields of the row and 17 of the policy, none of them split or swallowed.
    expect(items.match(/<li>/g)).toHaveLength(18 + 17);
  });

  it('become no link but the addresses of the record itself', () => {
    const targets = [...html.matchAll(/<a href="([^"]*)"/g)].map(([, href]) =>
      decodeURI(href ?? ''),
    );
    expect(targets).toEqual([FULL_ROW.record_url, page]);
    expect(html).not.toMatch(/<(?!\/?(?:a|br|li|strong|ul)\b)/);
  });
});
