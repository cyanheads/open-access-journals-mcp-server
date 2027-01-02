/**
 * @fileoverview The policy filters journals are chosen by and the filters
 * articles are chosen by. Each policy filter is one entry holding its live query
 * clause and its predicate over a CSV row, so the two meanings sit side by side.
 * @module services/journals/filters
 */

import { serviceUnavailable, validationError } from '@cyanheads/mcp-ts-core/errors';
import type { SnapshotRow, SubjectEntry, SubjectIndex } from '@/services/files/snapshot-types.js';
import { isWithin } from '@/services/files/subject-path.js';
import { ISSN_FIELD } from '@/services/index-api/batches.js';
import { dropWildcards, repairText, repairWords } from '@/services/index-api/caller-text.js';
import type { AuthorCriteria } from '@/services/index-api/mappers.js';
import {
  containsInstitutionPhrases,
  expandInstitutionSpellings,
  withSpellings,
} from '@/services/index-api/name-spellings.js';
import { isSearchable, phrase, type QueryClause } from '@/services/index-api/query-text.js';
import { authorClause, parseAuthorTerms } from './author-initials.js';
import { issnsIn, normalizeIssn, normalizeOrcid } from './identifiers.js';
import { containsPhrases } from './title-key.js';
import {
  type CodedName,
  countryCode,
  type License,
  languageCode,
  type ReviewType,
  resolveCountries,
  resolveLanguages,
  resolveList,
  resolveSubjects,
  type SubjectResolution,
  type UnknownValue,
} from './vocabulary.js';

export const FEES = ['none', 'no_apc', 'apc'] as const;

/** `none` charges authors nothing, `no_apc` may still charge something else, `apc` charges an APC. */
export type Fees = (typeof FEES)[number];

/** The policy-filter inputs as parsed. Blank strings and empty lists are already `undefined`. */
export interface PolicyFilterInput {
  /** `YYYY-MM-DD`. */
  added_since?: string | undefined;
  /** Uppercase ISO 4217 code. Filters nothing without `max_apc`. */
  apc_currency: string;
  author_keeps_copyright?: boolean | undefined;
  country?: readonly string[] | undefined;
  fees?: Fees | undefined;
  institution?: readonly string[] | undefined;
  language?: readonly string[] | undefined;
  license?: readonly License[] | undefined;
  max_apc?: number | undefined;
  max_weeks?: number | undefined;
  preserved?: boolean | undefined;
  publisher?: readonly string[] | undefined;
  review_process?: readonly ReviewType[] | undefined;
  subject?: readonly string[] | undefined;
  waiver?: boolean | undefined;
}

/** The article-filter inputs as parsed, without the text inputs and `dois`. */
export interface ArticleFilterInput {
  /** `YYYY-MM-DD`. Compared with the day an article was first added. */
  added_since?: string | undefined;
  affiliation?: readonly string[] | undefined;
  author?: string | undefined;
  country?: readonly string[] | undefined;
  issns?: readonly string[] | undefined;
  orcid?: string | undefined;
  subject?: readonly string[] | undefined;
  year_from?: number | undefined;
  year_to?: number | undefined;
}

/** Each filter as it was resolved, keyed by input name. Empty when none was given. */
export type AppliedFilters = Record<string, boolean | number | string | string[]>;

/** The fees of a live journal row, as far as `max_apc` reads them. */
export interface LiveFeeRow {
  fees: { apc?: boolean; apc_prices: readonly { amount: number; currency: string }[] };
}

interface ResolvedFilters {
  applied: AppliedFilters;
  /** Joined with `AND`. Each `input` is the one to drop or change to relax its clause. */
  clauses: readonly QueryClause[];
  notices: readonly string[];
}

export interface ArticleFilters extends ResolvedFilters {
  /** What one author has to meet. Absent when no filter is about an author. */
  matching?: AuthorCriteria;
}

export interface PolicyFilters extends ResolvedFilters {
  /**
   * The filters that an article record can answer from its copy of the journal's
   * data, as conditions on articles. The copy can lag the journal, so articles
   * chosen by them still need their journal checked against `clauses`.
   */
  articleClauses: readonly QueryClause[];
  /**
   * Whether a live row's own prices meet `max_apc`. Absent without `max_apc`,
   * when the clauses alone are exact. The index holds prices and currencies as
   * separate lists, so it also returns journals that meet the number in another
   * currency.
   */
  liveRowFits?: (row: LiveFeeRow) => boolean;
  /**
   * Whether a CSV row passes every filter. Throws when subjects were resolved
   * without a `SubjectIndex`, because their codes name no path to compare.
   */
  matches(row: SnapshotRow): boolean;
  /** Full paths of the subjects filtered by. Absent without a subject. */
  subjectPaths?: readonly string[];
}

interface FilterClauses {
  /** The condition on an article's copy of the journal's data, where that has the field. */
  articleClause?: string;
  clause: string;
}

/** One filter in both of its meanings. */
interface FilterTest extends FilterClauses {
  applied: AppliedFilters;
  /** The clauses with each name only as given, when they hold other spellings too. */
  asGiven?: FilterClauses;
  matches(row: SnapshotRow): boolean;
}

/** Filter values once names are resolved, keyed by the input that names the filter. */
interface PolicyFilterValues {
  added_since: string;
  author_keeps_copyright: boolean;
  country: readonly CodedName[];
  fees: Fees;
  institution: {
    institutions: readonly string[] | undefined;
    names: readonly string[];
  };
  language: readonly CodedName[];
  license: readonly License[];
  max_apc: { amount: number; currency: string };
  max_weeks: number;
  preserved: boolean;
  publisher: readonly string[];
  review_process: readonly ReviewType[];
  subject: SubjectTest;
  waiver: boolean;
}

type PolicyFilterName = keyof PolicyFilterValues;

/** The later bound of an open-ended date range; the index refuses `*`. */
const LAST_DATE = '2100-01-01';

/** Added on that day, in UTC, or after it. Journal and article records date it in the same field. */
function addedSince(date: string): string {
  return `created_date:[${date} TO ${LAST_DATE}]`;
}

const ARTICLE_COUNTRY = 'bibjson.journal.country.exact';

const FEE_TESTS: Record<Fees, Pick<FilterTest, 'clause' | 'matches'>> = {
  none: {
    clause: 'bibjson.apc.has_apc:false AND bibjson.other_charges.has_other_charges:false',
    matches: (row) => row.hasApc === false && row.hasOtherCharges === false,
  },
  no_apc: {
    clause: 'bibjson.apc.has_apc:false',
    matches: (row) => row.hasApc === false,
  },
  apc: {
    clause: 'bibjson.apc.has_apc:true',
    matches: (row) => row.hasApc === true,
  },
};

const POLICY_FILTERS: {
  [Name in PolicyFilterName]: (value: PolicyFilterValues[Name]) => FilterTest;
} = {
  fees: (fees) => ({ applied: { fees }, ...FEE_TESTS[fees] }),
  max_apc: ({ amount, currency }) => ({
    applied: { apc_currency: currency, max_apc: amount },
    clause: `(bibjson.apc.has_apc:false OR (bibjson.apc.max.currency.exact:${phrase(currency)} AND bibjson.apc.max.price:[0 TO ${wholeBound(amount)}]))`,
    matches: (row) => apcFits(row.hasApc, row.prices, amount, currency),
  }),
  subject: ({ clause, matches, terms }) => ({
    applied: { subject: terms },
    articleClause: clause,
    clause,
    matches,
  }),
  country: (countries) => {
    const codes = new Set(countries.map(({ code }) => code));
    return {
      applied: { country: countries.map(({ name }) => name) },
      articleClause: anyOf(ARTICLE_COUNTRY, codes),
      clause: anyOf('bibjson.publisher.country.exact', codes),
      matches: (row) => row.country !== undefined && codes.has(countryCode(row.country) ?? ''),
    };
  },
  language: (languages) => {
    const codes = new Set(languages.map(({ code }) => code));
    return {
      applied: { language: languages.map(({ name }) => name) },
      articleClause: anyOf('bibjson.journal.language.exact', codes),
      clause: anyOf('bibjson.language.exact', codes),
      matches: (row) => row.languages.some((name) => codes.has(languageCode(name) ?? '')),
    };
  },
  license: (licenses) => {
    const wanted = new Set<string>(licenses);
    return {
      applied: { license: [...wanted] },
      clause: anyOf('index.license.exact', wanted),
      matches: (row) => row.licenses.some((license) => wanted.has(license)),
    };
  },
  review_process: (types) => {
    const wanted = new Set<string>(types);
    return {
      applied: { review_process: [...wanted] },
      clause: anyOf('bibjson.editorial.review_process.exact', wanted),
      matches: (row) => row.reviewProcess.some((type) => wanted.has(type)),
    };
  },
  max_weeks: (weeks) => ({
    applied: { max_weeks: weeks },
    clause: `bibjson.publication_time_weeks:[0 TO ${wholeBound(weeks)}]`,
    matches: (row) => row.weeksToPublication !== undefined && row.weeksToPublication <= weeks,
  }),
  author_keeps_copyright: (keeps) => ({
    applied: { author_keeps_copyright: keeps },
    clause: `bibjson.copyright.author_retains:${keeps}`,
    matches: (row) => row.authorKeepsCopyright === keeps,
  }),
  preserved: (preserved) => ({
    applied: { preserved },
    clause: `bibjson.preservation.has_preservation:${preserved}`,
    matches: (row) => row.preserved === preserved,
  }),
  waiver: (waiver) => ({
    applied: { waiver },
    clause: `bibjson.waiver.has_waiver:${waiver}`,
    matches: (row) => row.hasWaiver === waiver,
  }),
  publisher: (names) => {
    const spellings = withSpellings(names);
    const holdsName = containsPhrases(spellings);
    const clausesFor = (terms: readonly string[]): FilterClauses => ({
      articleClause: anyOf('bibjson.journal.publisher', terms),
      clause: anyOf('bibjson.publisher.name', terms),
    });
    return {
      applied: { publisher: [...names] },
      ...clausesFor(spellings),
      ...(spellings.length > names.length && { asGiven: clausesFor(names) }),
      matches: (row) => holdsName(row.publisher ?? ''),
    };
  },
  institution: ({ institutions, names }) => {
    const spellings =
      institutions !== undefined
        ? expandInstitutionSpellings(names, institutions)
        : withSpellings(names);
    const clauseFor = (terms: readonly string[]) => anyOf('bibjson.institution.name', terms);
    return {
      applied: { institution: [...names] },
      clause: clauseFor(spellings),
      ...(spellings.length > names.length && { asGiven: { clause: clauseFor(names) } }),
      matches: (row) =>
        row.institution !== undefined && containsInstitutionPhrases(row.institution, names),
    };
  },
  added_since: (date) => ({
    applied: { added_since: date },
    clause: addedSince(date),
    matches: (row) => row.addedAt.slice(0, 10) >= date,
  }),
};

/**
 * Resolves the policy filters. Without `subjects`, a subject given as an LCC
 * code is sent unchecked, with a notice. Without `institutions`, an institution
 * filter is sent as given (with apostrophe and conjunction spellings only),
 * with a notice that accents count.
 *
 * Throws `unknown_filter_value` naming every country, language, and subject that
 * isn't recognized, `files_unavailable` for a subject term without `subjects`,
 * and `invalid_query` for a publisher or institution with no letter or digit.
 */
export function resolvePolicyFilters(
  input: PolicyFilterInput,
  subjects: SubjectIndex | undefined,
  institutions?: readonly string[] | undefined,
): PolicyFilters {
  const { country, language, subject } = resolveNames(input, subjects);
  const { apc_currency: currency, max_apc: amount } = input;
  const publisher = input.publisher && readNames('publisher', input.publisher);
  const institution = input.institution && readNames('institution', input.institution);
  const values: { [Name in PolicyFilterName]?: PolicyFilterValues[Name] | undefined } = {
    ...input,
    country,
    institution: institution && { institutions, names: institution.names },
    language,
    max_apc: amount === undefined ? undefined : { amount, currency },
    publisher: publisher?.names,
    subject,
  };

  const articleClauses: QueryClause[] = [];
  const clauses: QueryClause[] = [];
  const tests: FilterTest[] = [];
  const add = <Name extends PolicyFilterName>(name: Name) => {
    const value = values[name];
    if (value === undefined) return;
    const test = POLICY_FILTERS[name](value);
    const { articleClause, asGiven, clause } = test;
    tests.push(test);
    clauses.push(queryClause(name, clause, asGiven?.clause));
    if (articleClause) {
      articleClauses.push(queryClause(name, articleClause, asGiven?.articleClause));
    }
  };
  for (const name of Object.keys(POLICY_FILTERS) as PolicyFilterName[]) add(name);

  const notices: string[] = [];
  if (amount !== undefined && input.fees === undefined) {
    notices.push(
      `Journals with no APC are included. Those that charge one but quote no price in ${currency} are left out.`,
    );
  }
  const withWildcards = [
    ...(publisher?.hasWildcard ? ['publisher'] : []),
    ...(institution?.hasWildcard ? ['institution'] : []),
  ];
  if (withWildcards.length > 0) notices.push(wildcardNotice(withWildcards));
  if (subject?.notice) notices.push(subject.notice);
  if (institution && institutions === undefined) {
    notices.push('The journal file could not be read in time, so accents count in institution.');
  }

  return {
    applied: Object.assign({}, ...tests.map((test) => test.applied)),
    articleClauses,
    clauses,
    ...(amount !== undefined && {
      liveRowFits: ({ fees }: LiveFeeRow) => apcFits(fees.apc, fees.apc_prices, amount, currency),
    }),
    matches: (row) => tests.every((test) => test.matches(row)),
    notices,
    ...(subject && { subjectPaths: subject.paths }),
  };
}

/**
 * Resolves the article filters. Subjects match by code, as for journals, because
 * an article record doesn't carry the parents of its subjects.
 *
 * Throws as {@link resolvePolicyFilters} does, `invalid_query` for an author or
 * affiliation with no letter or digit, and `invalid_identifier` naming every bad
 * ISSN or ORCID iD.
 */
export function resolveArticleFilters(
  input: ArticleFilterInput,
  subjects: SubjectIndex | undefined,
): ArticleFilters {
  const { country, subject } = resolveNames(input, subjects);
  const { issns, orcid } = resolveIdentifiers(input);
  const applied: AppliedFilters = {};
  const clauses: QueryClause[] = [];
  const notices: string[] = [];
  const matching: AuthorCriteria = {};
  const withWildcards: string[] = [];

  if (input.author !== undefined) {
    const author = repairWords(input.author);
    const terms = parseAuthorTerms(author);
    if (terms.length === 0) throw nothingToSearch('author', input.author);
    const { dropped, text } = dropWildcards(author);
    if (dropped) withWildcards.push('author');
    applied.author = text;
    matching.name = text;
    matching.nameTerms = terms;
    clauses.push({
      clause: authorClause(terms),
      input: 'author',
    });
  }
  if (orcid !== undefined) {
    applied.orcid = orcid;
    matching.orcid = orcid;
    // Records hold the iD as an https or an http URL, and each form misses the other.
    const forms = [`https://orcid.org/${orcid}`, `http://orcid.org/${orcid}`];
    clauses.push({ clause: anyOf('bibjson.author.orcid_id.exact', forms), input: 'orcid' });
  }
  if (input.affiliation) {
    const { hasWildcard, names } = readNames('affiliation', input.affiliation);
    if (hasWildcard) withWildcards.push('affiliation');
    const spellings = withSpellings(names);
    const clauseFor = (terms: readonly string[]) => anyOf('bibjson.author.affiliations', terms);
    applied.affiliation = names;
    matching.affiliations = spellings;
    clauses.push(
      queryClause(
        'affiliation',
        clauseFor(spellings),
        spellings.length > names.length ? clauseFor(names) : undefined,
      ),
    );
  }
  if (withWildcards.length > 0) notices.push(wildcardNotice(withWildcards));
  if (issns) {
    applied.issns = issns;
    clauses.push({ clause: anyOf(ISSN_FIELD, issns), input: 'issns' });
  }
  if (subject) {
    applied.subject = subject.terms;
    clauses.push({ clause: subject.clause, input: 'subject' });
    if (subject.notice) notices.push(subject.notice);
  }
  if (country) {
    applied.country = country.map(({ name }) => name);
    const codes = country.map(({ code }) => code);
    clauses.push({ clause: anyOf(ARTICLE_COUNTRY, codes), input: 'country' });
  }
  let { year_from: from, year_to: to } = input;
  if (from !== undefined || to !== undefined) {
    if (from !== undefined && to !== undefined && from > to) {
      notices.push(`year_from ${from} is after year_to ${to}, so the two were swapped.`);
      [from, to] = [to, from];
    }
    if (from !== undefined) applied.year_from = from;
    if (to !== undefined) applied.year_to = to;
    clauses.push({
      clause: `bibjson.year:[${from ?? 1000} TO ${to ?? 2100}]`,
      input: from === undefined ? 'year_to' : 'year_from',
    });
  }
  if (input.added_since !== undefined) {
    applied.added_since = input.added_since;
    clauses.push({ clause: addedSince(input.added_since), input: 'added_since' });
  }
  return {
    applied,
    clauses,
    ...(Object.keys(matching).length > 0 && { matching }),
    notices,
  };
}

/** Subjects as one group of codes and terms, and as the paths they cover. */
interface SubjectTest {
  clause: string;
  matches(row: SnapshotRow): boolean;
  /** Set when a code went out without a list to check it against. */
  notice?: string;
  /** Full paths of the resolved subjects. */
  paths: string[];
  /** Resolved terms, and unchecked codes as sent. */
  terms: string[];
}

function subjectTest(
  resolved: SubjectResolution['resolved'],
  subjects: SubjectIndex | undefined,
): SubjectTest {
  const entries = resolved.flatMap((value) => (value.kind === 'listed' ? [value.entry] : []));
  const unchecked = resolved.flatMap((value) => (value.kind === 'unchecked' ? [value.code] : []));
  const codes = new Set(unchecked);
  const codeless = new Set<string>();
  const cover = (entry: SubjectEntry) => {
    if (entry.code !== undefined) {
      codes.add(entry.code);
      return;
    }
    // Its term finds journals filed right on it; the ones below need their own codes.
    codeless.add(entry.term);
    for (const child of subjects?.entries ?? []) if (child.parentPath === entry.path) cover(child);
  };
  entries.forEach(cover);

  const groups = [
    codes.size > 0 &&
      anyOf(
        'index.schema_codes_tree.exact',
        [...codes].map((code) => `LCC:${code}`),
      ),
    codeless.size > 0 && anyOf('index.classification.exact', codeless),
  ].filter((group) => group !== false);
  const paths = entries.map(({ path }) => path);
  const [verb, noun] = unchecked.length === 1 ? ['was', 'Subject'] : ['were', 'Subjects'];

  return {
    clause: groups.length === 1 ? (groups[0] as string) : `(${groups.join(' OR ')})`,
    matches: (row) => {
      if (unchecked.length > 0) {
        throw new Error('Subjects resolved without a subject index cannot be matched to CSV rows.');
      }
      return row.subjectPaths.some((filed) => paths.some((path) => isWithin(filed, path)));
    },
    ...(unchecked.length > 0 && {
      notice: `${noun} ${unchecked.join(', ')} ${verb} sent unchecked, because the subject list has not loaded. A mistyped code finds nothing.`,
    }),
    paths,
    terms: [...entries.map(({ term }) => term), ...unchecked],
  };
}

/** Resolves every named filter before failing, so one error names every unrecognized value. */
function resolveNames(
  input: Pick<PolicyFilterInput, 'country' | 'language' | 'subject'>,
  subjects: SubjectIndex | undefined,
) {
  const country = input.country && resolveCountries(input.country);
  const language = input.language && resolveLanguages(input.language);
  const subject = input.subject && resolveSubjects(input.subject, subjects);

  const unknown = Object.entries({ country, language, subject }).flatMap(([filter, resolution]) =>
    (resolution?.unknown ?? []).map((value) => ({ filter, ...value })),
  );
  if (unknown.length > 0) {
    throw validationError(`Not recognized: ${unknown.map(describeUnknown).join('; ')}.`, {
      reason: 'unknown_filter_value',
      unknown,
    });
  }
  if (subject && subject.unlisted.length > 0) {
    throw serviceUnavailable(
      `The subject list has not loaded, so these terms can't be looked up: ${quoteEach(subject.unlisted)}. Library of Congress codes such as R or QA1-939 work without it.`,
      { reason: 'files_unavailable' },
    );
  }
  return {
    country: country?.resolved,
    language: language?.resolved,
    subject: subject && subjectTest(subject.resolved, subjects),
  };
}

function describeUnknown({ filter, suggestions, value }: UnknownValue & { filter: string }) {
  const close = suggestions.length > 0 ? `close: ${quoteEach(suggestions)}` : 'no close term';
  return `${filter} "${value}" (${close})`;
}

function resolveIdentifiers(input: Pick<ArticleFilterInput, 'issns' | 'orcid'>) {
  const issns =
    input.issns &&
    resolveList(
      input.issns.flatMap((text) => issnsIn(text) ?? text),
      normalizeIssn,
    );
  const orcid = input.orcid === undefined ? undefined : normalizeOrcid(input.orcid);
  const problems: string[] = [];
  if (issns && issns.missed.length > 0) problems.push(`ISSN ${quoteEach(issns.missed)}`);
  if (input.orcid !== undefined && !orcid) problems.push(`ORCID iD ${quoteEach([input.orcid])}`);
  if (problems.length > 0) {
    throw validationError(`Wrong form or check digit: ${problems.join('; ')}.`, {
      reason: 'invalid_identifier',
    });
  }
  return { issns: issns?.resolved, orcid };
}

function quoteEach(values: readonly string[]): string {
  return values.map((value) => `"${value}"`).join(', ');
}

function nothingToSearch(input: string, value: string) {
  return validationError(`${input} "${value}" holds no letter or digit to search for.`, {
    reason: 'invalid_query',
  });
}

/** Throws `invalid_query` when any entry holds no letter or digit to search for. */
export function assertSearchableNames(input: string, given: readonly string[]): void {
  const empty = given.find((name) => !isSearchable(name));
  if (empty !== undefined) throw nothingToSearch(input, empty);
}

/** Names repaired and without wildcards. One of punctuation alone is turned down, since it would match nothing. */
function readNames(input: string, given: readonly string[]) {
  assertSearchableNames(input, given);
  const read = given.map((name) => dropWildcards(repairText(name)));
  return { hasWildcard: read.some(({ dropped }) => dropped), names: read.map(({ text }) => text) };
}

function wildcardNotice(inputs: readonly string[]): string {
  return `Wildcards (* and ?) in ${inputs.join(' and ')} were ignored. Only whole words match there.`;
}

function queryClause(input: string, clause: string, asGiven: string | undefined): QueryClause {
  return { clause, input, ...(asGiven !== undefined && { asGiven }) };
}

/** Whether the highest APC quoted in `currency` is within `amount`. No APC always is. */
function apcFits(
  hasApc: boolean | undefined,
  prices: LiveFeeRow['fees']['apc_prices'],
  amount: number,
  currency: string,
): boolean {
  return (
    hasApc === false ||
    prices.some((price) => price.currency === currency && price.amount <= amount)
  );
}

/** A range bound for a whole-number field, without the exponent a large number prints with. */
function wholeBound(value: number): number {
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

function anyOf(field: string, values: Iterable<string>): string {
  return `${field}:(${Array.from(values, phrase).join(' OR ')})`;
}
