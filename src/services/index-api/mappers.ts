/**
 * @fileoverview Turns index records into the rows the tools return. Field names
 * are the ones callers see. A key whose value is absent is left out.
 * @module services/index-api/mappers
 */

import { type AuthorNameTerm, parseAuthorTerms } from '@/services/journals/author-initials.js';
import { canonicalIssns, normalizeDoi, normalizeOrcid } from '@/services/journals/identifiers.js';
import { monthNumber } from '@/services/journals/month-name.js';
import { highestPrices } from '@/services/journals/prices.js';
import { containsPhrases, foldPhrase } from '@/services/journals/title-key.js';
import { countryName, languageName } from '@/services/journals/vocabulary.js';
import { plainText } from './markup.js';
import type { ArticleAuthor, ArticleRecord, JournalRecord } from './records.js';

export interface JournalRow {
  added_on: string;
  alternative_title?: string;
  author_keeps_copyright?: boolean;
  /** Named as the country filter accepts it, as `languages` are for theirs. */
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
  has_deposit_policy?: boolean;
  institution?: { country?: string; name: string };
  keywords: string[];
  labels?: string[];
  license_in_articles?: boolean;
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
  uses_persistent_identifiers?: boolean;
}

export interface ArticleRow {
  abstract?: string;
  /** The day of the first deposit. A changed or a returned record keeps it. */
  added_on: string;
  /** Distinct plain-text affiliations in order of first appearance. Absent unless `include` has `authors` and at least one exists. */
  affiliations?: string[];
  author_count: number;
  author_details?: { affiliation_numbers?: number[]; name?: string; orcid?: string }[];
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

/** What a search asks of one author. */
export interface AuthorCriteria {
  /** Any one of these phrases in one affiliation. Holds every spelling of a name. */
  affiliations?: readonly string[] | undefined;
  /** Every word in the name, in any order. */
  name?: string | undefined;
  /** Parsed name terms (words and initial groups). Derived from `name` when absent. */
  nameTerms?: readonly AuthorNameTerm[] | undefined;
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

export function toJournalRow(record: JournalRecord): JournalRow {
  const { bibjson } = record;
  const { apc, publisher } = bibjson;
  return {
    title: bibjson.title,
    ...compact({ alternative_title: bibjson.alternative_title }),
    issns: compact({ print: bibjson.pissn, electronic: bibjson.eissn }),
    ...compact({
      publisher: publisher?.name,
      country: publisher?.country && countryName(publisher.country),
    }),
    languages: bibjson.language.map(languageName),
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
export function toJournalPolicy({ bibjson }: JournalRecord): JournalPolicy {
  const { deposit_policy, institution, pid_scheme, preservation, ref } = bibjson;
  return {
    keywords: bibjson.keywords,
    ...(institution?.name && {
      institution: {
        name: institution.name,
        ...(institution.country && { country: countryName(institution.country) }),
      },
    }),
    ...compact({
      open_access_since: bibjson.oa_start,
      plagiarism_screening: bibjson.plagiarism?.detection,
      preservation_services: preservation?.service,
      national_libraries: preservation?.national_library,
      has_deposit_policy: deposit_policy?.has_policy,
      deposit_policy_directories: deposit_policy?.service,
      uses_persistent_identifiers: pid_scheme?.has_pid_scheme,
      persistent_identifiers: pid_scheme?.scheme,
      license_in_articles: licenseInArticles(bibjson.article?.license_display),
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
      deposit_policy: deposit_policy?.url,
    }),
  };
}

/** `Embed`/`Display` -> `true`, `No` alone -> `false`, empty/unknown/contradictory -> absent. */
function licenseInArticles(display: readonly string[] | undefined): boolean | undefined {
  if (!display?.length) return undefined;
  let hasYes = false;
  let hasNo = false;
  for (const entry of display) {
    const value = entry.trim().toLowerCase();
    if (value === 'embed' || value === 'display') hasYes = true;
    else if (value === 'no') hasNo = true;
    else return undefined;
  }
  if (hasYes === hasNo) return undefined;
  return hasYes;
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
      title: textOf(bibjson.title),
      year: yearOf(bibjson.year),
      month: monthOf(bibjson.month),
    }),
    author_count: authors.length,
    authors: firstNames(authors),
    ...(include.includes('authors') && mapAuthorDetails(authors)),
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
    added_on: dateOf(record.created_date),
    record_url: `https://doaj.org/article/${record.id}`,
    ...compact({
      abstract: include.includes('abstract') ? textOf(bibjson.abstract, '\n') : undefined,
      keywords: include.includes('keywords') ? linesOf(bibjson.keywords) : undefined,
    }),
  };
}

/** Deposited text as plain text. Markup can be all it holds, and it is then absent. */
function textOf(deposited: string | undefined, lineBreak: '\n' | ' ' = ' '): string | undefined {
  return (deposited && plainText(deposited, lineBreak)) || undefined;
}

function linesOf(deposited: readonly string[] | undefined): string[] | undefined {
  const lines = deposited?.flatMap((text) => textOf(text) ?? []);
  return lines?.length ? lines : undefined;
}

/** The first {@link LISTED_AUTHORS} names. Some papers list thousands, so the rest aren't read. */
function firstNames(authors: readonly ArticleAuthor[]): string[] {
  const names: string[] = [];
  for (const author of authors) {
    if (names.length === LISTED_AUTHORS) break;
    const name = textOf(author.name);
    if (name !== undefined) names.push(name);
  }
  return names;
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

function mapAuthorDetails(authors: readonly ArticleAuthor[]): {
  affiliations?: string[];
  author_details: NonNullable<ArticleRow['author_details']>;
} {
  const rawCache = new Map<string, string | undefined>();
  const numberByClean = new Map<string, number>();
  const affiliations: string[] = [];

  const cleanAffiliation = (raw: string): string | undefined => {
    if (rawCache.has(raw)) return rawCache.get(raw);
    const cleaned = textOf(raw);
    rawCache.set(raw, cleaned);
    return cleaned;
  };

  const numberFor = (raw: string): number | undefined => {
    const cleaned = cleanAffiliation(raw);
    if (cleaned === undefined) return;
    let number = numberByClean.get(cleaned);
    if (number === undefined) {
      affiliations.push(cleaned);
      number = affiliations.length;
      numberByClean.set(cleaned, number);
    }
    return number;
  };

  const author_details = authors.map((author) => toAuthorDetail(author, numberFor));
  return {
    ...(affiliations.length > 0 && { affiliations }),
    author_details,
  };
}

function toAuthorDetail(author: ArticleAuthor, numberFor: (raw: string) => number | undefined) {
  const seen = new Set<number>();
  const affiliationNumbers: number[] = [];
  for (const raw of author.affiliations ?? []) {
    const number = numberFor(raw);
    if (number !== undefined && !seen.has(number)) {
      seen.add(number);
      affiliationNumbers.push(number);
    }
  }
  return compact({
    name: textOf(author.name),
    orcid: bareOrcid(author),
    affiliation_numbers: affiliationNumbers.length > 0 ? affiliationNumbers : undefined,
  });
}

/** The iD without the resolver address records put before it, or the text as it stands. */
function bareOrcid({ orcid_id: orcid }: ArticleAuthor): string | undefined {
  return orcid && (normalizeOrcid(orcid) ?? orcid);
}

/** Stands for an author who matched and has neither a name nor an iD, so that the match still shows. */
const NAMELESS = '(no name recorded)';

type AuthorNameMatcher = (words: ReadonlySet<string>, padded: string) => boolean;

function authorNameMatchers(terms: readonly AuthorNameTerm[]): AuthorNameMatcher[] {
  return terms.flatMap((term): AuthorNameMatcher[] => {
    if (term.kind === 'word') {
      const wanted = foldPhrase(term.word).split(' ').filter(Boolean);
      return wanted.length > 0 ? [(words) => wanted.every((word) => words.has(word))] : [];
    }
    const spaced = ` ${foldPhrase(term.letters.join(' '))} `;
    const fused = ` ${foldPhrase(term.letters.join(''))} `;
    return [(_words, padded) => padded.includes(spaced) || padded.includes(fused)];
  });
}

/**
 * Authors who satisfy every criterion given, by name, or by ORCID iD where the
 * record has no name. The text is compared as deposited, as the index does:
 * whole words, any case, no accents; multi-letter initials match across dotted,
 * spaced, and joined forms contiguously within one author. Empty when the
 * matches are spread over several people.
 */
function matchedAuthors(
  authors: readonly ArticleAuthor[],
  { affiliations, name, nameTerms, orcid }: AuthorCriteria,
): string[] {
  const terms = nameTerms ?? (name ? parseAuthorTerms(name) : []);
  const matchName = authorNameMatchers(terms);
  const holdsAffiliation = affiliations && containsPhrases(affiliations);
  return authors.flatMap((author) => {
    const folded = foldPhrase(author.name ?? '');
    const words = new Set(folded ? folded.split(' ') : []);
    const padded = ` ${folded} `;
    const fits =
      matchName.every((matches) => matches(words, padded)) &&
      (!orcid || normalizeOrcid(author.orcid_id ?? '') === orcid) &&
      (!holdsAffiliation || author.affiliations?.some(holdsAffiliation));
    return fits ? (textOf(author.name) ?? bareOrcid(author) ?? NAMELESS) : [];
  });
}

function yearOf(text: string | undefined): number | undefined {
  const year = text?.trim();
  return year && /^\d{4}$/.test(year) ? Number(year) : undefined;
}

/** 1–12 from a number or an English name, whole or cut short: `06`, `6`, `June`, `Sept.` */
function monthOf(text = ''): number | undefined {
  const month = text.trim().replace(/\.$/, '');
  if (!/^\d{1,2}$/.test(month)) return monthNumber(month);
  const number = Number(month);
  return number >= 1 && number <= 12 ? number : undefined;
}

function pagesOf(start: string | undefined, end: string | undefined): string | undefined {
  if (start && end && start !== end) return `${start}-${end}`;
  return start ?? end;
}
