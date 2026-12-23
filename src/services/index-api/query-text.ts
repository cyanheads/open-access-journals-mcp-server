/**
 * @fileoverview Turns caller text into index queries. Every term is sent as a
 * quoted phrase, so nothing a caller writes can become query syntax.
 * @module services/index-api/query-text
 */

import { dropWildcards, repairWords } from './caller-text.js';

/** One condition of a search, with the tool input it came from. */
export interface QueryClause {
  /** `clause` with each name only as given. Absent when `clause` holds no other spelling. */
  asGiven?: string;
  /** Lucene text that can stand beside `AND`, so a top-level `OR` is in parentheses. */
  clause: string;
  /** Input named when the query is too long to send. */
  input: string;
}

/** The fields caller text is matched against. `title` is the one `best_match` puts first. */
export const TEXT_FIELDS = {
  articles: {
    all: ['bibjson.title', 'bibjson.abstract', 'bibjson.keywords'],
    title: 'bibjson.title',
  },
  journals: {
    all: ['index.title', 'bibjson.keywords', 'index.classification'],
    title: 'index.title',
  },
} as const;

export type SearchTarget = keyof typeof TEXT_FIELDS;

interface Term {
  quoted: boolean;
  text: string;
}

/** Alternatives: a record matches when any one term does. */
type TermGroup = readonly Term[];

export interface ParsedQuery {
  excluded: readonly TermGroup[];
  /** Advice on how the text was read, in the order it is shown. */
  notices: readonly string[];
  /** The parsed form, such as `malaria AND (brazil OR peru) AND NOT vivax`. */
  readAs: string;
  /** Never empty. */
  required: readonly TermGroup[];
}

const PARENTHESES_NOTICE =
  'Parentheses are ignored. See query_read_as for how the words were combined.';
const LOWERCASE_NOTICE =
  'Lowercase or and not are searched as ordinary words. Write OR or NOT in capitals to combine terms.';
const WILDCARD_NOTICE =
  'Wildcards (* and ?) are not supported and were ignored. Join the variants with OR, as in antibiotic OR antibiotics.';
const HYPHEN_NOTICE =
  'A hyphen before a word does not exclude it. Write NOT in capitals instead, as in malaria NOT vivax.';

/** Words the index would require of every record, although callers write them as grammar. */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  'a an and by for from in of on the to with'.split(' '),
);

/** Control characters and unpaired surrogates. */
const UNSENDABLE = /[\p{Cc}\p{Cs}]/gu;

/** A double quote of any kind, with the word character right before it and right after it, if any. */
const DOUBLE_QUOTE = /(?:(?<=([\p{L}\p{M}\p{N}]))|)["“”„‟«»＂](?:(?=([\p{L}\p{M}\p{N}]))|)/gu;

/** A minus sign in front of a word, as search engines take it for `NOT`. */
const LEADING_HYPHEN = /^-[\p{L}\p{M}]{3}/u;

/**
 * Reads `words` and `"quoted phrases"` with uppercase `OR` and `NOT`. Returns
 * `undefined` when no term is left that a record must match.
 */
export function parseQueryText(text: string): ParsedQuery | undefined {
  const required: Term[][] = [];
  const excluded: Term[][] = [];
  let group: Term[] | undefined;
  let joinNext = false;
  let excludeNext = false;
  let hasParentheses = false;
  let hasLowercaseOperator = false;
  let hasWildcard = false;
  let hasLeadingHyphen = false;
  /** Where a phrase starts that has a hyphen of its own right before it. */
  let hyphenatedAt: number | undefined;

  const withoutWildcards = (written: string): string => {
    const { dropped, text: bare } = dropWildcards(written);
    hasWildcard ||= dropped;
    return bare;
  };

  const add = (term: Term) => {
    // `a OR NOT b` starts an exclusion of its own, since b can't be both.
    if (joinNext && group && !excludeNext) {
      group.push(term);
    } else {
      group = [term];
      (excludeNext ? excluded : required).push(group);
    }
    joinNext = false;
    excludeNext = false;
  };

  const sendable = repairWords(text).replace(UNSENDABLE, ' ').replace(/[<>]/g, ' ');
  // A quoted phrase, which an unbalanced quote runs to the end of the text; a parenthesis; a word.
  for (const { 0: token, 1: phraseText, index } of straightenQuotes(sendable).matchAll(
    /"([^"]*)"?|[()]|[^\s"()]+/g,
  )) {
    const couldExclude = group !== undefined && !excludeNext;
    if (phraseText !== undefined) {
      if (isSearchable(phraseText)) {
        hasLeadingHyphen ||= couldExclude && index === hyphenatedAt;
        add({ quoted: true, text: withoutWildcards(phraseText).trim().replace(/\s+/g, ' ') });
      }
    } else if (token === '(' || token === ')') {
      hasParentheses = true;
    } else if (token === 'OR') {
      joinNext = true;
    } else if (token === 'NOT') {
      excludeNext = true;
    } else if (token !== 'AND') {
      hasLowercaseOperator ||= token === 'or' || token === 'not';
      hasLeadingHyphen ||= couldExclude && LEADING_HYPHEN.test(token);
      if (token === '-') hyphenatedAt = index + 1;
      const word = withoutWildcards(token);
      // The index reads a word that is split by a wildcard as a phrase.
      if (isSearchable(word) && !isFunctionWord(word)) {
        add({ quoted: word.includes(' '), text: word });
      }
    }
  }

  if (required.length === 0) return;
  return {
    excluded,
    notices: [
      ...(hasParentheses ? [PARENTHESES_NOTICE] : []),
      ...(hasLowercaseOperator ? [LOWERCASE_NOTICE] : []),
      ...(hasWildcard ? [WILDCARD_NOTICE] : []),
      ...(hasLeadingHyphen ? [HYPHEN_NOTICE] : []),
    ],
    readAs: [
      ...required.map(readGroup),
      ...excluded.map((terms) => `NOT ${readGroup(terms)}`),
    ].join(' AND '),
    required,
  };
}

/** The text with every phrase in straight quotes. What already is in them is read first. */
function straightenQuotes(text: string): string {
  return text
    .split(/("[^"]*")/)
    .map((part, index) => (index % 2 === 0 ? straightenPairs(part) : part))
    .join('');
}

/**
 * Puts curly, low, angle, and full-width quotes that hold a phrase as straight
 * ones. They pair in any direction, since languages differ in it. One opens only
 * where no word ends and closes only where none starts, so a mark of inches or a
 * Hebrew acronym stays text, as does a quote without a partner.
 * @param text holds at most one straight quote. It can close a phrase, and else
 * opens one that runs to the end.
 */
function straightenPairs(text: string): string {
  let read = '';
  let readTo = 0;
  let opener: number | undefined;
  for (const { 0: quote, 1: before, 2: after, index } of text.matchAll(DOUBLE_QUOTE)) {
    if (opener !== undefined && after === undefined) {
      read += `${text.slice(readTo, opener)}"${text.slice(opener + 1, index)}"`;
      readTo = index + 1;
      opener = undefined;
    } else if (quote === '"') {
      break;
    } else if (before === undefined) {
      // One that can only open says that the quote still waiting has no partner.
      opener = index;
    }
  }
  return read + text.slice(readTo);
}

/** Whether the index has anything to match in the text: a letter or a digit. */
export function isSearchable(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/** The index ignores punctuation at the edge of a term, so `the,` is `the` to it. */
function isFunctionWord(word: string): boolean {
  const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  return FUNCTION_WORDS.has(bare.toLowerCase());
}

function readGroup(terms: TermGroup): string {
  const read = terms.map((term) => (term.quoted ? `"${term.text}"` : term.text)).join(' OR ');
  return terms.length > 1 ? `(${read})` : read;
}

/**
 * The text as one index phrase: words in order, any case. Safe for any input.
 * The upstream escapes `/` itself. `<` and `>` stay, because some DOIs hold them.
 */
export function phrase(text: string): string {
  return `"${text.replace(UNSENDABLE, ' ').replace(/[\\"*?~:]/g, '\\$&')}"`;
}

/** The parsed text matched against any of `fields`, as a clause that can stand beside `AND`. */
export function composeQuery(parsed: ParsedQuery, fields: readonly string[]): string {
  return [requiredTerms(parsed, fields), ...excludedTerms(parsed, fields)].join(' AND ');
}

function requiredTerms(parsed: ParsedQuery, fields: readonly string[]): string {
  return parsed.required.map((terms) => anyOf(terms, fields)).join(' AND ');
}

function excludedTerms(parsed: ParsedQuery, fields: readonly string[]): string[] {
  return parsed.excluded.map((terms) => `NOT ${anyOf(terms, fields)}`);
}

function anyOf(terms: TermGroup, fields: readonly string[]): string {
  const conditions = terms.flatMap((term) =>
    fields.map((field) => `${field}:${phrase(term.text)}`),
  );
  return `(${conditions.join(' OR ')})`;
}

/** Caller text as the conditions the sort plans are built from. */
export interface TextCondition {
  /** Every term in some text field. */
  anywhere: string;
  /** Tool input the text came from. */
  input: string;
  /** Every term in the title, and nothing excluded in any text field. */
  inTitle: string;
  /** Every term in the title, exclusions left out, so that `NOT` can be put before it. */
  titleTerms: string;
}

export function textCondition(
  parsed: ParsedQuery,
  target: SearchTarget,
  input: string,
): TextCondition {
  const fields = TEXT_FIELDS[target];
  const titleTerms = requiredTerms(parsed, [fields.title]);
  return {
    anywhere: composeQuery(parsed, fields.all),
    inTitle: [titleTerms, ...excludedTerms(parsed, fields.all)].join(' AND '),
    input,
    titleTerms,
  };
}
