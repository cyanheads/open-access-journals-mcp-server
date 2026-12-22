/**
 * @fileoverview Turns index records into the rows the tools return. Field names
 * are the ones callers see. A key whose value is absent is left out.
 * @module services/index-api/mappers
 */

import { canonicalIssns, normalizeDoi, normalizeOrcid } from '@/services/journals/identifiers.js';
import { highestPrices } from '@/services/journals/prices.js';
import { foldPhrase } from '@/services/journals/title-key.js';
import type { ArticleAuthor, ArticleRecord, JournalRecord } from './records.js';

/** Names for the codes in journal records, spelled as the tools' filters accept them. */
export interface CodeNames {
  countryName(code: string): string;
  languageName(code: string): string;
}

export interface JournalRow {
  added_on: string;
  alternative_title?: string;
  author_keeps_copyright?: boolean;
  country?: string;
  discontinued_on?: string;
  fees: {
    apc?: boolean;
    /** The highest charge quoted per currency. Empty unless `apc` is true. */
    apc_prices: { amount: number; currency: string }[];
    other_charges?: boolean;
    waiver?: boolean;
  };
  homepage?: string;
  issns: { electronic?: string; print?: string };
  languages: string[];
  last_full_review?: string;
  licenses: string[];
  preserved?: boolean;
  publisher?: string;
  record_url: string;
  replaced_by?: string[];
  review_process: string[];
  subjects: string[];
  title: string;
  weeks_to_publication?: number;
}

export interface JournalPolicy {
  deposit_policy_directories?: string[];
  institution?: { country?: string; name: string };
  keywords: string[];
  labels?: string[];
  national_libraries?: string[];
  open_access_since?: number;
  persistent_identifiers?: string[];
  plagiarism_screening?: boolean;
  preservation_services?: string[];
  replaces?: string[];
  urls: {
    aims_scope?: string;
    apc?: string;
    author_instructions?: string;
    copyright?: string;
    deposit_policy?: string;
    editorial_board?: string;
    license_terms?: string;
    open_access_statement?: string;
    other_charges?: string;
    plagiarism?: string;
    preservation?: string;
    review_process?: string;
    waiver?: string;
  };
}

export interface ArticleRow {
  abstract?: string;
  author_count: number;
  author_details?: { affiliations?: string[]; name?: string; orcid?: string }[];
  /** The first {@link LISTED_AUTHORS} names. */
  authors: string[];
  doi?: string;
  full_text: { content_type?: string; url: string }[];
  journal: {
    issns: string[];
    issue?: string;
    pages?: string;
    publisher?: string;
    title?: string;
    volume?: string;
  };
  keywords?: string[];
  matched_authors?: string[];
  month?: number;
  record_url: string;
  title?: string;
  year?: number;
}

export type ArticleInclude = 'abstract' | 'authors' | 'keywords';

/** What a search asked of an author, in the words the caller gave. */
export interface AuthorCriteria {
  /** Any one of these phrases in one affiliation. */
  affiliations?: readonly string[] | undefined;
  /** Every word in the name, in any order. */
  name?: string | undefined;
  /** Canonical form, without the resolver prefix. */
  orcid?: string | undefined;
}

export const LISTED_AUTHORS = 10;

type Compact<T> = { [K in keyof T]: Exclude<T[K], undefined> };

/** Drops the keys whose value is `undefined`, so an absent field is absent and not empty. */
function compact<T extends object>(fields: T): Partial<Compact<T>> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<Compact<T>>;
}

export function toJournalRow(record: JournalRecord, names: CodeNames): JournalRow {
  const { bibjson } = record;
  const { apc, publisher } = bibjson;
  return {
    title: bibjson.title,
    ...compact({ alternative_title: bibjson.alternative_title }),
    issns: compact({ print: bibjson.pissn, electronic: bibjson.eissn }),
    ...compact({
      publisher: publisher?.name,
      country: publisher?.country && names.countryName(publisher.country),
    }),
    languages: bibjson.language.map((code) => names.languageName(code)),
    subjects: bibjson.subject.flatMap(({ term }) => term ?? []),
    licenses: bibjson.license.flatMap(({ type }) => type ?? []),
    fees: {
      ...compact({ apc: apc?.has_apc }),
      apc_prices: apc?.has_apc
        ? highestPrices(
            apc.max.flatMap(({ price, currency }) =>
              price !== undefined && currency ? { amount: price, currency } : [],
            ),
          )
        : [],
      ...compact({
        other_charges: bibjson.other_charges?.has_other_charges,
        waiver: bibjson.waiver?.has_waiver,
      }),
    },
    review_process: bibjson.editorial?.review_process ?? [],
    ...compact({
      weeks_to_publication: bibjson.publication_time_weeks,
      author_keeps_copyright: bibjson.copyright?.author_retains,
      preserved: bibjson.preservation?.has_preservation,
    }),
    added_on: dateOf(record.created_date),
    ...compact({
      last_full_review: record.admin?.last_full_review && dateOf(record.admin.last_full_review),
      discontinued_on: bibjson.discontinued_date && dateOf(bibjson.discontinued_date),
      replaced_by: bibjson.is_replaced_by,
      homepage: bibjson.ref?.journal,
    }),
    record_url: `https://doaj.org/toc/${record.id}`,
  };
}

function dateOf(instant: string): string {
  return instant.slice(0, 10);
}

/** The policy block of a full journal record, without the article counts, which come from the CSV. */
export function toJournalPolicy({ bibjson }: JournalRecord, names: CodeNames): JournalPolicy {
  const { institution, preservation, ref } = bibjson;
  return {
    keywords: bibjson.keywords,
    ...(institution?.name && {
      institution: {
        name: institution.name,
        ...(institution.country && { country: names.countryName(institution.country) }),
      },
    }),
    ...compact({
      open_access_since: bibjson.oa_start,
      plagiarism_screening: bibjson.plagiarism?.detection,
      preservation_services: preservation?.service,
      national_libraries: preservation?.national_library,
      deposit_policy_directories: bibjson.deposit_policy?.service,
      persistent_identifiers: bibjson.pid_scheme?.scheme,
      replaces: bibjson.replaces,
      labels: bibjson.labels,
    }),
    urls: compact({
      apc: bibjson.apc?.url,
      other_charges: bibjson.other_charges?.url,
      waiver: bibjson.waiver?.url,
      copyright: bibjson.copyright?.url,
      review_process: bibjson.editorial?.review_url,
      editorial_board: bibjson.editorial?.board_url,
      aims_scope: ref?.aims_scope,
      author_instructions: ref?.author_instructions,
      open_access_statement: ref?.oa_statement,
      license_terms: ref?.license_terms,
      plagiarism: bibjson.plagiarism?.url,
      preservation: preservation?.url,
      deposit_policy: bibjson.deposit_policy?.url,
    }),
  };
}

export interface ArticleRowOptions {
  include?: readonly ArticleInclude[] | undefined;
  /** Set when the search named an author, an ORCID iD, or an affiliation. */
  matching?: AuthorCriteria | undefined;
}

export function toArticleRow(
  record: ArticleRecord,
  { include = [], matching }: ArticleRowOptions = {},
): ArticleRow {
  const { bibjson } = record;
  const { author: authors, journal } = bibjson;
  return {
    ...compact({
      title: bibjson.title,
      year: yearOf(bibjson.year),
      month: monthOf(bibjson.month),
    }),
    author_count: authors.length,
    authors: authors.flatMap(({ name }) => name ?? []).slice(0, LISTED_AUTHORS),
    ...(include.includes('authors') && { author_details: authors.map(toAuthorDetail) }),
    ...(matching && { matched_authors: matchedAuthors(authors, matching) }),
    journal: {
      ...compact({ title: journal.title }),
      issns: journal.issns,
      ...compact({
        publisher: journal.publisher,
        volume: journal.volume,
        issue: journal.number,
        pages: pagesOf(bibjson.start_page, bibjson.end_page),
      }),
    },
    ...compact({ doi: recordDois(record)[0] }),
    full_text: bibjson.link.flatMap(({ type, url, content_type }) =>
      type === 'fulltext' && url ? { url, ...compact({ content_type }) } : [],
    ),
    record_url: `https://doaj.org/article/${record.id}`,
    ...compact({
      abstract: include.includes('abstract') ? bibjson.abstract : undefined,
      keywords: include.includes('keywords') ? bibjson.keywords : undefined,
    }),
  };
}

/** Both ISSNs of a journal record, print first, in the form {@link canonicalIssns} gives. */
export function recordIssns({ bibjson: { eissn, pissn } }: JournalRecord): string[] {
  return canonicalIssns([pissn, eissn].flatMap((issn) => issn ?? []));
}

/** Every DOI on the record, in the form a lookup asks for. Text that isn't a DOI is left out. */
export function recordDois({ bibjson }: ArticleRecord): string[] {
  return bibjson.identifier.flatMap(({ type, id }) =>
    type === 'doi' && id ? (normalizeDoi(id) ?? []) : [],
  );
}

function toAuthorDetail(author: ArticleAuthor) {
  const { affiliations, name } = author;
  return compact({ name, orcid: bareOrcid(author), affiliations });
}

/** The iD without the resolver address records put before it, or the text as it stands. */
function bareOrcid({ orcid_id: orcid }: ArticleAuthor): string | undefined {
  return orcid && (normalizeOrcid(orcid) ?? orcid);
}

/** Stands for an author who matched and has neither a name nor an iD, so that the match still shows. */
const NAMELESS = '(no name recorded)';

/**
 * Authors who satisfy every criterion given, by name, or by ORCID iD where the
 * record has no name. Compared as the index does: whole words, any case, no
 * accents. Empty when the matches are spread over several people.
 */
function matchedAuthors(
  authors: readonly ArticleAuthor[],
  { affiliations, name, orcid }: AuthorCriteria,
): string[] {
  const nameWords = name ? foldPhrase(name).split(' ') : [];
  const phrases = affiliations?.map((text) => ` ${foldPhrase(text)} `);
  return authors.flatMap((author) => {
    const words = new Set(foldPhrase(author.name ?? '').split(' '));
    const fits =
      nameWords.every((word) => words.has(word)) &&
      (!orcid || normalizeOrcid(author.orcid_id ?? '') === orcid) &&
      (!phrases ||
        author.affiliations?.some((affiliation) =>
          phrases.some((text) => ` ${foldPhrase(affiliation)} `.includes(text)),
        ));
    return fits ? (author.name ?? bareOrcid(author) ?? NAMELESS) : [];
  });
}

function yearOf(text: string | undefined): number | undefined {
  const year = text?.trim();
  return year && /^\d{4}$/.test(year) ? Number(year) : undefined;
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** 1–12 from a number or an English name, whole or cut short: `06`, `6`, `June`, `Sept.` */
function monthOf(text: string | undefined): number | undefined {
  const month = text?.trim().toLowerCase().replace(/\.$/, '');
  if (!month) return;
  const number = /^\d{1,2}$/.test(month)
    ? Number(month)
    : month.length >= 3
      ? MONTHS.findIndex((name) => name.startsWith(month)) + 1
      : 0;
  return number >= 1 && number <= 12 ? number : undefined;
}

function pagesOf(start: string | undefined, end: string | undefined): string | undefined {
  if (start && end && start !== end) return `${start}-${end}`;
  return start ?? end;
}
