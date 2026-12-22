/**
 * @fileoverview The journal row that searches and checks return, and the policy
 * block of a full check: output schemas and Markdown. The rows themselves come
 * from `toJournalRow` and `toJournalPolicy`.
 * @module mcp-server/tools/definitions/_journal-row
 */

import { z } from '@cyanheads/mcp-ts-core';
import { markdownLink } from '@cyanheads/mcp-ts-core/utils';
import type { JournalPolicy, JournalRow } from '@/services/index-api/mappers.js';
import { addressLink, NOT_RECORDED, nestedField, recorded, recordedList } from './_text.js';

/** `T` without the `undefined` Zod infers beside `?`. */
type Plain<T> = T extends readonly (infer Item)[]
  ? Plain<Item>[]
  : T extends object
    ? { [K in keyof T]: Plain<Exclude<T[K], undefined>> }
    : T;

/** True only for types with the same keys, each required or optional in both. */
type Same<A, B> =
  (<T>() => T extends Plain<A> ? 1 : 2) extends <T>() => T extends Plain<B> ? 1 : 2 ? true : false;

/** `Output`, as long as the schema it was inferred from describes `Row` exactly. */
type InStep<Output, Row> =
  Same<Output, Row> extends true ? Output : 'The schema and the row type differ.';

export const journalRowSchema = z.object({
  title: z.string().describe('Journal title, as DOAJ records it.'),
  alternative_title: z
    .string()
    .optional()
    .describe('Second title, often a translation or a former name. Absent when DOAJ has none.'),
  issns: z
    .object({
      print: z.string().optional().describe('Print ISSN. Absent when DOAJ records none.'),
      electronic: z.string().optional().describe('Electronic ISSN. Absent when DOAJ records none.'),
    })
    .describe('ISSNs on the DOAJ record. Many journals have only one of the two there.'),
  publisher: z.string().optional().describe("Publisher's name. Absent when DOAJ doesn't state it."),
  country: z
    .string()
    .optional()
    .describe(
      "Publisher's country, named as the country filter accepts it. Absent when DOAJ doesn't state it.",
    ),
  languages: z
    .array(z.string())
    .describe(
      "Languages the journal accepts manuscripts in, named as the language filter accepts them. Empty when DOAJ doesn't state any.",
    ),
  subjects: z
    .array(z.string())
    .describe(
      'Library of Congress subject terms the journal is filed under, as the subject filter accepts them. Empty when DOAJ gives none.',
    ),
  licenses: z
    .array(z.string())
    .describe(
      "Licenses the journal offers, as the license filter accepts them. Empty when DOAJ doesn't state any.",
    ),
  fees: z
    .object({
      apc: z
        .boolean()
        .optional()
        .describe(
          "Whether the journal charges an article processing charge (APC). Absent when DOAJ doesn't state it, which is not the same as no charge.",
        ),
      apc_prices: z
        .array(
          z
            .object({
              amount: z.number().describe('Highest APC quoted in this currency, such as 1200.'),
              currency: z.string().describe('Three-letter currency code.'),
            })
            .describe('The APC in one currency.'),
        )
        .describe(
          'The highest APC in each currency the journal quotes. Empty when it charges none, or when DOAJ has no price.',
        ),
      other_charges: z
        .boolean()
        .optional()
        .describe(
          "Whether authors can be charged anything besides an APC, such as a submission fee. Absent when DOAJ doesn't state it.",
        ),
      waiver: z
        .boolean()
        .optional()
        .describe(
          "Whether the journal has a fee-waiver policy. Absent when DOAJ doesn't state it.",
        ),
    })
    .describe('What authors pay.'),
  review_process: z
    .array(z.string())
    .describe(
      "Peer-review types. All but a few journals use the values the review_process filter accepts; the rest have wording of their own. Empty when DOAJ doesn't state any.",
    ),
  weeks_to_publication: z
    .number()
    .optional()
    .describe(
      "Average weeks from submission to publication, as the journal reports it. Absent when DOAJ doesn't state it.",
    ),
  author_keeps_copyright: z
    .boolean()
    .optional()
    .describe(
      "Whether authors keep copyright without restrictions. Absent when DOAJ doesn't state it.",
    ),
  preserved: z
    .boolean()
    .optional()
    .describe(
      "Whether the journal deposits its content in a long-term archive or a national library. Absent when DOAJ doesn't state it.",
    ),
  added_on: z.string().describe('Date DOAJ added the journal, YYYY-MM-DD.'),
  last_full_review: z
    .string()
    .optional()
    .describe(
      'Date DOAJ last reviewed the journal in full, YYYY-MM-DD. Absent when none is on record.',
    ),
  discontinued_on: z
    .string()
    .optional()
    .describe(
      'Date the journal stopped or stops publishing under this title, YYYY-MM-DD. Absent when DOAJ records none.',
    ),
  replaced_by: z
    .array(z.string())
    .optional()
    .describe('ISSNs of the journals that continue this one. Absent when DOAJ records none.'),
  homepage: z.string().optional().describe("The journal's website. Absent when DOAJ has none."),
  record_url: z.string().describe("The journal's page on doaj.org, to cite as the source."),
});

/** A journal row as `format()` receives it. */
export type JournalRowOutput = InStep<z.infer<typeof journalRowSchema>, JournalRow>;

/** The policy pages, with the name each has in text. */
const POLICY_PAGES = {
  apc: 'APC',
  other_charges: 'other charges',
  waiver: 'fee waiver',
  copyright: 'copyright',
  review_process: 'review process',
  editorial_board: 'editorial board',
  aims_scope: 'aims and scope',
  author_instructions: 'author instructions',
  open_access_statement: 'open access statement',
  license_terms: 'license terms',
  plagiarism: 'plagiarism policy',
  preservation: 'preservation',
  deposit_policy: 'deposit policy',
} as const satisfies Record<keyof JournalPolicy['urls'], string>;

function pageUrl(page: string) {
  return z.string().optional().describe(`${page}. Absent when DOAJ has no link.`);
}

/** Article counts of one journal, which come from the journal file and not from its live record. */
const articleRecordsSchema = z.object({
  count: z.number().describe('Article records DOAJ holds for the journal.'),
  latest_added: z
    .string()
    .optional()
    .describe('Date the newest was added to DOAJ, YYYY-MM-DD. Absent when there are none.'),
  snapshot_date: z.string().describe('Date of the journal file the count comes from, YYYY-MM-DD.'),
});

export const journalPolicySchema = z.object({
  keywords: z
    .array(z.string())
    .describe("The journal's own keywords. Empty when DOAJ doesn't state any."),
  institution: z
    .object({
      name: z.string().describe("The institution's name."),
      country: z
        .string()
        .optional()
        .describe("The institution's country. Absent when DOAJ doesn't state it."),
    })
    .optional()
    .describe('Society or institution behind the journal. Absent when DOAJ records none.'),
  open_access_since: z
    .number()
    .optional()
    .describe(
      "Year from which all of the journal's content is open access. Absent when DOAJ doesn't state it.",
    ),
  plagiarism_screening: z
    .boolean()
    .optional()
    .describe(
      "Whether submissions are screened for plagiarism. Absent when DOAJ doesn't state it.",
    ),
  preservation_services: z
    .array(z.string())
    .optional()
    .describe(
      'Long-term archives that hold the content, such as CLOCKSS. Absent when none is recorded.',
    ),
  national_libraries: z
    .array(z.string())
    .optional()
    .describe('National libraries that hold the content. Absent when none is recorded.'),
  deposit_policy_directories: z
    .array(z.string())
    .optional()
    .describe(
      "Directories where the journal's self-archiving policy is registered, such as Open Policy Finder. Absent when none is recorded.",
    ),
  persistent_identifiers: z
    .array(z.string())
    .optional()
    .describe(
      'Persistent identifiers given to articles, such as DOI. Absent when none is recorded.',
    ),
  replaces: z
    .array(z.string())
    .optional()
    .describe('ISSNs of the journals this one continues. Absent when DOAJ records none.'),
  labels: z
    .array(z.string())
    .optional()
    .describe(
      'Schemes the journal takes part in: s2o (Subscribe to Open), mirror (an open-access copy of a subscription journal), ojc (Open Journals Collective). Absent when none is recorded.',
    ),
  article_records: articleRecordsSchema
    .optional()
    .describe(
      "The journal's article records. Absent when the journal file could not be read or doesn't hold this journal.",
    ),
  urls: z
    .object({
      apc: pageUrl('Page on the APC'),
      other_charges: pageUrl('Page on charges besides the APC'),
      waiver: pageUrl('Page on fee waivers'),
      copyright: pageUrl('Page on copyright'),
      review_process: pageUrl('Page on peer review'),
      editorial_board: pageUrl('Editorial board page'),
      aims_scope: pageUrl('Aims and scope page'),
      author_instructions: pageUrl('Instructions for authors'),
      open_access_statement: pageUrl('Open access statement'),
      license_terms: pageUrl('Page on license terms'),
      plagiarism: pageUrl('Page on plagiarism screening'),
      preservation: pageUrl('Page on long-term preservation'),
      deposit_policy: pageUrl('Page on self-archiving'),
    })
    .describe("Links to the journal's policy pages."),
});

/** The policy block: the live record's policies and, where known, its article counts. */
export type JournalPolicyOutput = InStep<
  z.infer<typeof journalPolicySchema>,
  JournalPolicy & { article_records?: z.infer<typeof articleRecordsSchema> }
>;

/** A list item for the journal, with its fields as nested items. A tool adds its own fields after them. */
export function journalRowLines(row: JournalRowOutput): string[] {
  const { fees } = row;
  const prices = fees.apc_prices.map(({ amount, currency }) => recorded(`${amount} ${currency}`));
  const apc = [
    recorded(fees.apc),
    ...(fees.apc || prices.length > 0
      ? [prices.join(' or ') || `price ${recorded(undefined)}`]
      : []),
  ].join(', ');
  return [
    `- **${recorded(row.title)}**`,
    ...(row.alternative_title === undefined
      ? []
      : [nestedField('Alternative title', recorded(row.alternative_title))]),
    nestedField(
      'ISSN',
      `print ${recorded(row.issns.print)}, electronic ${recorded(row.issns.electronic)}`,
    ),
    nestedField('Publisher', recorded(row.publisher)),
    nestedField('Country', recorded(row.country)),
    nestedField('Languages', recordedList(row.languages)),
    nestedField('Subjects', recordedList(row.subjects)),
    nestedField('Licenses', recordedList(row.licenses)),
    nestedField(
      'Fees',
      `APC ${apc}; other charges ${recorded(fees.other_charges)}; waiver policy ${recorded(fees.waiver)}`,
    ),
    nestedField('Peer review', recordedList(row.review_process)),
    nestedField('Weeks to publication', recorded(row.weeks_to_publication)),
    nestedField('Authors keep copyright', recorded(row.author_keeps_copyright)),
    nestedField('Preserved', recorded(row.preserved)),
    nestedField('Added on', recorded(row.added_on)),
    nestedField('Last full review', recorded(row.last_full_review)),
    ...(row.discontinued_on === undefined
      ? []
      : [nestedField('Discontinued on', recorded(row.discontinued_on))]),
    ...(row.replaced_by === undefined
      ? []
      : [nestedField('Replaced by', recordedList(row.replaced_by))]),
    nestedField(
      'Homepage',
      row.homepage === undefined ? recorded(undefined) : addressLink(row.homepage),
    ),
    nestedField('DOAJ record', addressLink(row.record_url)),
  ];
}

/** Nested items that continue a journal's list item with its policy block. */
export function journalPolicyLines(policy: JournalPolicyOutput): string[] {
  const { article_records: articles, institution, urls } = policy;
  const pages = Object.entries(POLICY_PAGES) as [keyof typeof POLICY_PAGES, string][];
  const missing = pages.filter(([page]) => urls[page] === undefined).map(([, name]) => name);
  const links = pages.flatMap(([page, name]) => {
    const url = urls[page];
    return url === undefined ? [] : [markdownLink(name, url)];
  });
  return [
    nestedField('Keywords', recordedList(policy.keywords)),
    nestedField(
      'Institution',
      institution
        ? `${recorded(institution.name)}, country ${recorded(institution.country)}`
        : recorded(undefined),
    ),
    nestedField('Open access since', recorded(policy.open_access_since)),
    nestedField('Plagiarism screening', recorded(policy.plagiarism_screening)),
    nestedField('Preservation services', recordedList(policy.preservation_services)),
    nestedField('National libraries', recordedList(policy.national_libraries)),
    nestedField('Deposit policy directories', recordedList(policy.deposit_policy_directories)),
    nestedField('Persistent identifiers', recordedList(policy.persistent_identifiers)),
    ...(policy.replaces === undefined
      ? []
      : [nestedField('Replaces', recordedList(policy.replaces))]),
    ...(policy.labels === undefined ? [] : [nestedField('Labels', recordedList(policy.labels))]),
    nestedField(
      'Article records',
      articles
        ? `${articles.count}, latest added ${recorded(articles.latest_added)}, in the journal file of ${recorded(articles.snapshot_date)}`
        : recorded(undefined),
    ),
    ...(links.length > 0 ? [nestedField('Policy pages', links.join(', '))] : []),
    ...(missing.length > 0
      ? [nestedField(`Policy pages ${NOT_RECORDED}`, missing.join(', '))]
      : []),
  ];
}
