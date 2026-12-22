/**
 * @fileoverview Turns caller text into index queries. Every term is sent as a
 * quoted phrase, so nothing a caller writes can become query syntax.
 * @module services/index-api/query-text
 */

/** One condition of a search, with the tool input it came from. */
export interface QueryClause {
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

/** Words the index would require of every record, although callers write them as grammar. */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  'a an and by for from in of on the to with'.split(' '),
);

/** Control characters and unpaired surrogates. */
const UNSENDABLE = /[\p{Cc}\p{Cs}]/gu;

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

  // A quoted phrase, which an unbalanced quote runs to the end of the text; a parenthesis; a word.
  for (const [token, phraseText] of text
    .replace(UNSENDABLE, ' ')
    .replace(/[<>]/g, ' ')
    .matchAll(/"([^"]*)"?|[()]|[^\s"()]+/g)) {
    if (phraseText !== undefined) {
      if (isSearchable(phraseText)) {
        add({ quoted: true, text: phraseText.trim().replace(/\s+/g, ' ') });
      }
    } else if (token === '(' || token === ')') {
      hasParentheses = true;
    } else if (token === 'OR') {
      joinNext = true;
    } else if (token === 'NOT') {
      excludeNext = true;
    } else if (token !== 'AND') {
      hasLowercaseOperator ||= token === 'or' || token === 'not';
      if (isSearchable(token) && !isFunctionWord(token)) add({ quoted: false, text: token });
    }
  }

  if (required.length === 0) return;
  return {
    excluded,
    notices: [
      ...(hasParentheses ? [PARENTHESES_NOTICE] : []),
      ...(hasLowercaseOperator ? [LOWERCASE_NOTICE] : []),
    ],
    readAs: [
      ...required.map(readGroup),
      ...excluded.map((terms) => `NOT ${readGroup(terms)}`),
    ].join(' AND '),
    required,
  };
}

function isSearchable(text: string): boolean {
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
