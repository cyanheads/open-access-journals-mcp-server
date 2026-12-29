/**
 * @fileoverview Turns caller text into index queries. Every term is sent as a
 * quoted phrase, so nothing a caller writes can become query syntax.
 * @module services/index-api/query-text
 */

import { dropWildcards, repairWords } from './caller-text.js';
import { withApostropheSpellings, withConjunctionSpellings } from './name-spellings.js';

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

/** Fields where the index does not fold `'` and `’` together. */
const APOSTROPHE_FIELDS: ReadonlySet<string> = new Set(['bibjson.keywords']);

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

export interface ParseQueryOptions {
  /** Keep unquoted `and/or` as a literal term instead of reading it as `OR`. */
  literalAndOr?: boolean;
}

const PARENTHESES_NOTICE =
  'Parentheses are ignored. See query_read_as for how the words were combined.';
const LOWERCASE_NOTICE =
  'Lowercase or and not are searched as ordinary words. Write OR or NOT in capitals to combine terms.';
const WILDCARD_NOTICE =
  'Wildcards (* and ?) are not supported and were ignored. Join the variants with OR, as in antibiotic OR antibiotics.';
const HYPHEN_NOTICE =
  'A hyphen before a word does not exclude it. Write NOT in capitals instead, as in malaria NOT vivax.';
const FIELD_TAG_NOTICE =
  "Field tags such as ti: and [tiab] are not supported and were searched as words. Remove them and use the tool's separate filter inputs instead.";
const PROXIMITY_NOTICE =
  'Proximity and fuzzy operators such as NEAR/3 and ~3 are not supported and were searched as words. Put the words next to each other, or in quotes for an exact phrase.';
const ANDNOT_NOTICE =
  'ANDNOT is not supported and was searched as a word. Write NOT in capitals instead, as in malaria NOT vivax.';
const PIPE_OR_NOTICE =
  '| and || are not supported and were ignored, so the words were joined with AND. Write OR in capitals instead.';
const OTHER_WILDCARD_NOTICE =
  '$ and # are not supported as wildcards. Join the variants with OR, as in nurse OR nursing.';
const CAPITAL_A_NOTICE =
  'An unquoted A is ignored as a common word. Put it in a quoted phrase to search for it, as in "hepatitis A".';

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

/** Known database field prefixes before `:`. Two-letter tags match only all-lowercase or all-uppercase; 3+-letter tags are case-insensitive. */
const FIELD_PREFIX_TAGS: ReadonlySet<string> = new Set([
  'ti',
  'ab',
  'tiab',
  'au',
  'kw',
  'su',
  'de',
  'tx',
  'so',
  'jn',
  'ta',
  'ts',
  'ak',
  'kp',
  'mh',
  'sh',
  'pt',
  'tw',
  'title',
  'abstract',
  'author',
  'authors',
  'keyword',
  'keywords',
  'subject',
  'subjects',
  'journal',
  'publisher',
  'affiliation',
  'affiliations',
  'mesh',
  'fulltext',
  'abs',
  'auth',
  'srctitle',
  'title-abs-key',
  'title-abs',
]);

/** DOAJ internal field paths before `:` (case-insensitive). */
const DOAJ_FIELD_PREFIX = /^(?:bibjson|index)\.[a-z0-9_.]+$/;

/** Web of Science uppercase field codes before `=`. */
const WOS_FIELD_CODES: ReadonlySet<string> = new Set([
  'TS',
  'TI',
  'AB',
  'AU',
  'AK',
  'KP',
  'SO',
  'ALL',
]);

/** Scopus uppercase function tags immediately before `(`. */
const SCOPUS_FUNCTION_TAGS: ReadonlySet<string> = new Set([
  'TITLE-ABS-KEY',
  'TITLE-ABS',
  'TITLE',
  'ABS',
  'KEY',
  'AUTH',
  'SRCTITLE',
  'AFFIL',
]);

/** PubMed bracketed field tags attached to a word, closing quote, or `)` (case-insensitive). */
const PUBMED_BRACKET_TAGS: ReadonlySet<string> = new Set([
  'tiab',
  'ti',
  'tw',
  'ab',
  'au',
  'mh',
  'sh',
  'pt',
  'ta',
  'la',
  'dp',
  'all',
  'mesh',
  'mesh terms',
  'mesh:noexp',
  'title',
  'title/abstract',
  'abstract',
  'author',
  'journal',
  'text word',
  'publication type',
  'supplementary concept',
  'pharmacological action',
  'subheading',
  'majr',
]);

/** Upper bound on characters inside a recognized PubMed bracket tag (`pharmacological action` is 22). */
const MAX_PUBMED_TAG_CHARS = 32;

const PROXIMITY_TOKEN = /^(?:NEAR|W|PRE|ADJ)\/\d+$|^ADJ\d+$/;
const QUOTE_PROXIMITY = /^~\d+$/;
const WORD_FUZZY = /^[\p{L}\p{M}]{3,}~\d*$/u;
const DOLLAR_WILDCARD =
  /(?<=[\p{L}\p{M}]{3})\$(?=$|[^\p{L}\p{M}\p{N}])|(?<=[\p{L}\p{M}])\$(?=[\p{L}\p{M}])/u;
/** A bare 3-letter all-uppercase currency code with trailing `$`, such as `USD$` or `EUR$`. */
const CURRENCY_CODE_DOLLAR = /^[A-Z]{3}\$[,.;:!?]?$/;
const HASH_WILDCARD = /(?<=[\p{L}\p{M}])#(?=[\p{L}\p{M}])/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Trailing characters that open a subtitle or clause where a bare capital `A` is an article. */
const CLAUSE_OPENING_END: ReadonlySet<string> = new Set([
  ':',
  '?',
  '.',
  '!',
  ';',
  '：',
  '？',
  '！',
  '；',
  '–',
  '—',
]);

/**
 * Reads `words` and `"quoted phrases"` with uppercase `OR` and `NOT` (plus
 * `and/or` as `OR` unless `options.literalAndOr` is set). Returns `undefined`
 * when no term is left that a record must match.
 */
export function parseQueryText(text: string, options?: ParseQueryOptions): ParsedQuery | undefined {
  const literalAndOr = options?.literalAndOr ?? false;
  const isOrToken = (token: string) =>
    token === 'OR' || (!literalAndOr && /^and\/or$/i.test(token));

  const required: Term[][] = [];
  const excluded: Term[][] = [];
  let group: Term[] | undefined;
  let joinNext = false;
  let excludeNext = false;
  let hasParentheses = false;
  let hasLowercaseOperator = false;
  let hasWildcard = false;
  let hasLeadingHyphen = false;
  let hasFieldTag = false;
  let hasProximity = false;
  let hasAndNot = false;
  let hasPipeOr = false;
  let hasOtherWildcard = false;
  let hasDroppedCapitalA = false;
  /** Where a phrase starts that has a hyphen of its own right before it. */
  let hyphenatedAt: number | undefined;
  /** End index of a closed quoted phrase in `straightened`, for immediately attached `~N` or `[tag]`. */
  let closedQuoteEnd: number | undefined;
  /** Whether any searchable word (including a dropped function word) or phrase has been read. */
  let hasWordOrPhrase = false;
  /** A leading unquoted `A` was dropped; triggers the notice only if an OR operator follows immediately. */
  let pendingLeadingCapitalA = false;
  /** Whether the previous token ended with clause-opening punctuation (for mid-query bare `A`). */
  let afterClauseBoundary = false;
  /** A bare mid-query `A` right after clause-opening punctuation; fires unless a kept non-function term or quoted phrase follows immediately. */
  let pendingClauseCapitalA = false;
  /** A standalone `NEAR` followed a term; triggers the notice if another term follows. */
  let pendingNear = false;
  /** A standalone `|` or `||` followed a term; triggers the notice if another term follows. */
  let pendingPipe = false;

  const flushPendingClauseCapitalA = () => {
    if (pendingClauseCapitalA) {
      hasDroppedCapitalA = true;
      pendingClauseCapitalA = false;
    }
  };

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

  const noteTermAfterPending = () => {
    if (pendingNear) {
      hasProximity = true;
      pendingNear = false;
    }
    if (pendingPipe) {
      hasPipeOr = true;
      pendingPipe = false;
    }
  };

  const sendable = repairWords(text).replace(UNSENDABLE, ' ').replace(/[<>]/g, ' ');
  const straightened = straightenQuotes(sendable);
  // A quoted phrase, which an unbalanced quote runs to the end of the text; a parenthesis; a word.
  for (const { 0: token, 1: phraseText, index } of straightened.matchAll(
    /"([^"]*)"?|[()]|[^\s"()]+/g,
  )) {
    const couldExclude = group !== undefined && !excludeNext;
    const prevQuoteEnd = closedQuoteEnd;
    closedQuoteEnd = undefined;
    const wasPendingLeadingCapitalA = pendingLeadingCapitalA;
    pendingLeadingCapitalA = false;
    const wasAfterClauseBoundary = afterClauseBoundary;
    afterClauseBoundary = false;

    if (phraseText !== undefined) {
      if (token.length >= 2 && token.endsWith('"')) closedQuoteEnd = index + token.length;
      if (isSearchable(phraseText)) {
        pendingClauseCapitalA = false;
        noteTermAfterPending();
        hasWordOrPhrase = true;
        hasLeadingHyphen ||= couldExclude && index === hyphenatedAt;
        add({ quoted: true, text: withoutWildcards(phraseText).trim().replace(/\s+/g, ' ') });
      } else {
        flushPendingClauseCapitalA();
      }
    } else if (token === '(' || token === ')') {
      flushPendingClauseCapitalA();
      afterClauseBoundary = token === '(';
      hasParentheses = true;
    } else if (isOrToken(token)) {
      hasDroppedCapitalA ||= wasPendingLeadingCapitalA;
      flushPendingClauseCapitalA();
      pendingNear = false;
      pendingPipe = false;
      joinNext = true;
    } else if (token === 'NOT') {
      flushPendingClauseCapitalA();
      pendingNear = false;
      pendingPipe = false;
      excludeNext = true;
    } else if (token === 'AND') {
      flushPendingClauseCapitalA();
      pendingNear = false;
      pendingPipe = false;
    } else if (token === '|' || token === '||') {
      hasDroppedCapitalA ||= wasPendingLeadingCapitalA;
      flushPendingClauseCapitalA();
      if (hasWordOrPhrase) pendingPipe = true;
    } else {
      hasLowercaseOperator ||= token === 'or' || token === 'not';
      hasLeadingHyphen ||= couldExclude && LEADING_HYPHEN.test(token);
      if (token === '-') hyphenatedAt = index + 1;

      // Unsupported search syntax checks (outside quotes only; query itself is unchanged).
      const isTokenFieldTag = hasFieldTagSyntax(token, index, straightened, prevQuoteEnd);
      hasFieldTag ||= isTokenFieldTag;
      const isTokenProximity = PROXIMITY_TOKEN.test(token);
      if (
        isTokenProximity ||
        (index === prevQuoteEnd && QUOTE_PROXIMITY.test(token)) ||
        (token.includes('~') && WORD_FUZZY.test(token))
      ) {
        hasProximity = true;
      }
      if (token === 'ANDNOT') hasAndNot = true;
      if (hasOtherWildcardSyntax(token)) hasOtherWildcard = true;

      const word = withoutWildcards(token);
      if (isSearchable(word)) {
        const isStandaloneNear = token === 'NEAR';
        noteTermAfterPending();
        if (isStandaloneNear && hasWordOrPhrase) pendingNear = true;

        const bare = stripEdgePunctuation(word);
        if (FUNCTION_WORDS.has(bare.toLowerCase())) {
          flushPendingClauseCapitalA();
          if (bare === 'A') {
            if (!hasWordOrPhrase) pendingLeadingCapitalA = true;
            else if (wasAfterClauseBoundary && word === 'A') pendingClauseCapitalA = true;
            else hasDroppedCapitalA = true;
          }
        } else {
          const isOperatorLike =
            token === 'or' ||
            token === 'not' ||
            token === 'ANDNOT' ||
            isStandaloneNear ||
            isTokenProximity ||
            isTokenFieldTag ||
            /^and\/or$/i.test(token);
          if (isOperatorLike) flushPendingClauseCapitalA();
          else pendingClauseCapitalA = false;
          // The index reads a word that is split by a wildcard as a phrase.
          add({ quoted: word.includes(' '), text: word });
        }
        hasWordOrPhrase = true;
      } else {
        flushPendingClauseCapitalA();
      }
      afterClauseBoundary = opensClauseAfter(word);
    }
  }

  flushPendingClauseCapitalA();

  if (required.length === 0) return;
  return {
    excluded,
    notices: [
      ...(hasParentheses ? [PARENTHESES_NOTICE] : []),
      ...(hasLowercaseOperator ? [LOWERCASE_NOTICE] : []),
      ...(hasWildcard ? [WILDCARD_NOTICE] : []),
      ...(hasLeadingHyphen ? [HYPHEN_NOTICE] : []),
      ...(hasFieldTag ? [FIELD_TAG_NOTICE] : []),
      ...(hasProximity ? [PROXIMITY_NOTICE] : []),
      ...(hasAndNot ? [ANDNOT_NOTICE] : []),
      ...(hasPipeOr ? [PIPE_OR_NOTICE] : []),
      ...(hasOtherWildcard ? [OTHER_WILDCARD_NOTICE] : []),
      ...(hasDroppedCapitalA ? [CAPITAL_A_NOTICE] : []),
    ],
    readAs: [
      ...required.map(readGroup),
      ...excluded.map((terms) => `NOT ${readGroup(terms)}`),
    ].join(' AND '),
    required,
  };
}

function hasFieldTagSyntax(
  token: string,
  index: number,
  straightened: string,
  prevQuoteEnd: number | undefined,
): boolean {
  const nextChar = straightened[index + token.length] ?? '';

  // Known prefix tag before `:` + letter/quote/`(` (never `://`).
  const colon = token.indexOf(':');
  if (colon > 0 && token.slice(colon, colon + 3) !== '://') {
    const rawPrefix = token.slice(0, colon);
    const prefix = rawPrefix.toLowerCase();
    const isDoajField = DOAJ_FIELD_PREFIX.test(prefix);
    const isKnownPrefix =
      FIELD_PREFIX_TAGS.has(prefix) &&
      (prefix.length !== 2 || rawPrefix === prefix || rawPrefix === rawPrefix.toUpperCase());
    if (isKnownPrefix || isDoajField) {
      if (colon + 1 < token.length) {
        const after = token.slice(colon + 1);
        if (isDoajField ? /^[\p{L}\p{N}]/u.test(after) : /^\p{L}/u.test(after)) return true;
      } else if (nextChar === '"' || nextChar === '(') {
        return true;
      }
    }
  }

  // Web of Science uppercase field code before `=` + letter/quote/`(`.
  const eq = token.indexOf('=');
  if (eq > 0 && WOS_FIELD_CODES.has(token.slice(0, eq))) {
    if (eq + 1 < token.length) {
      if (/^\p{L}/u.test(token.slice(eq + 1))) return true;
    } else if (nextChar === '"' || nextChar === '(') {
      return true;
    }
  }

  // Scopus function tag immediately before `(`.
  if (nextChar === '(' && SCOPUS_FUNCTION_TAGS.has(token)) return true;

  // PubMed bracket tag attached to a word, closing quote, or `)`.
  if (token.includes('[')) {
    for (let offset = token.indexOf('['); offset >= 0; offset = token.indexOf('[', offset + 1)) {
      const bracketPos = index + offset;
      const attached =
        offset > 0
          ? WORD_CHAR.test(token.slice(Math.max(0, offset - 2), offset))
          : bracketPos === prevQuoteEnd || straightened[bracketPos - 1] === ')';
      if (!attached) continue;
      const window = straightened.slice(bracketPos + 1, bracketPos + 1 + MAX_PUBMED_TAG_CHARS + 1);
      const closeRel = window.indexOf(']');
      if (closeRel <= 0) continue;
      const inner = window.slice(0, closeRel);
      if (inner.includes('"') || inner.includes('[')) continue;
      const afterClose = straightened[bracketPos + 1 + closeRel + 1] ?? '';
      if (afterClose !== '' && WORD_CHAR.test(afterClose)) continue;
      const normalized = inner.toLowerCase().replace(/\s+/g, ' ').trim();
      if (PUBMED_BRACKET_TAGS.has(normalized)) return true;
    }
  }

  return false;
}

function opensClauseAfter(word: string): boolean {
  if (word === '-') return true;
  const last = word.at(-1);
  return last !== undefined && CLAUSE_OPENING_END.has(last);
}

function hasOtherWildcardSyntax(token: string): boolean {
  if (
    token.includes('$') &&
    !token.startsWith('$') &&
    !CURRENCY_CODE_DOLLAR.test(token) &&
    DOLLAR_WILDCARD.test(token)
  ) {
    return true;
  }
  if (token.includes('#') && HASH_WILDCARD.test(token)) return true;
  return false;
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
  return WORD_CHAR.test(text);
}

/** The index ignores punctuation at the edge of a term, so `the,` is `the` to it. Linear in word length. */
function stripEdgePunctuation(word: string): string {
  const first = word.search(WORD_CHAR);
  if (first < 0) return '';
  let end = word.length;
  while (end > first) {
    const code = word.charCodeAt(end - 1);
    const step = end >= 2 && code >= 0xdc00 && code <= 0xdfff ? 2 : 1;
    if (WORD_CHAR.test(word.slice(end - step, end))) break;
    end -= step;
  }
  return word.slice(first, end);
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
  return buildQuery(parsed, fields, true).clause;
}

/**
 * The parsed text matched against any of `fields`, as a {@link QueryClause}
 * whose `asGiven` is set when alternate spellings were added.
 */
export function composeQueryClause(
  parsed: ParsedQuery,
  fields: readonly string[],
  input: string,
): QueryClause {
  const { clause, expanded } = buildQuery(parsed, fields, true);
  return {
    ...(expanded && { asGiven: buildQuery(parsed, fields, false).clause }),
    clause,
    input,
  };
}

function buildQuery(
  parsed: ParsedQuery,
  fields: readonly string[],
  expand: boolean,
): { clause: string; expanded: boolean } {
  const required = buildGroups(parsed.required, fields, expand);
  const excluded = buildExcluded(parsed.excluded, fields, expand);
  return {
    clause: [required.clause, ...excluded.clauses].join(' AND '),
    expanded: required.expanded || excluded.expanded,
  };
}

function buildGroups(
  groups: readonly TermGroup[],
  fields: readonly string[],
  expand: boolean,
): { clause: string; expanded: boolean } {
  let expanded = false;
  const clauses = groups.map((terms) => {
    const built = anyOf(terms, fields, expand);
    expanded ||= built.expanded;
    return built.clause;
  });
  return { clause: clauses.join(' AND '), expanded };
}

function buildExcluded(
  groups: readonly TermGroup[],
  fields: readonly string[],
  expand: boolean,
): { clauses: string[]; expanded: boolean } {
  let expanded = false;
  const clauses = groups.map((terms) => {
    const built = anyOf(terms, fields, expand);
    expanded ||= built.expanded;
    return `NOT ${built.clause}`;
  });
  return { clauses, expanded };
}

function expandFieldTerms(texts: readonly string[], field: string): string[] {
  const withConjunctions = withConjunctionSpellings(texts);
  return APOSTROPHE_FIELDS.has(field)
    ? withApostropheSpellings(withConjunctions)
    : withConjunctions;
}

function anyOf(
  terms: TermGroup,
  fields: readonly string[],
  expand: boolean,
): { clause: string; expanded: boolean } {
  const plain = () => {
    const conditions = terms.flatMap((term) =>
      fields.map((field) => `${field}:${phrase(term.text)}`),
    );
    return { clause: `(${conditions.join(' OR ')})`, expanded: false };
  };
  if (!expand) return plain();
  const base = terms.map((term) => term.text);
  const perField = fields.map((field) => ({
    field,
    spellings: expandFieldTerms(base, field),
  }));
  if (!perField.some(({ spellings }) => spellings.length > base.length)) return plain();
  const conditions = perField.flatMap(({ field, spellings }) =>
    spellings.map((spelling) => `${field}:${phrase(spelling)}`),
  );
  return { clause: `(${conditions.join(' OR ')})`, expanded: true };
}

/** Caller text as the conditions the sort plans are built from. */
export interface TextCondition {
  /** Every term in some text field. */
  anywhere: string;
  /** The same condition without alternate spellings. Absent when none were added. */
  asGiven?: Omit<TextCondition, 'asGiven'>;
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
  const build = (expand: boolean) => {
    const allRequired = buildGroups(parsed.required, fields.all, expand);
    const allExcluded = buildExcluded(parsed.excluded, fields.all, expand);
    const titleRequired = buildGroups(parsed.required, [fields.title], expand);
    return {
      condition: {
        anywhere: [allRequired.clause, ...allExcluded.clauses].join(' AND '),
        inTitle: [titleRequired.clause, ...allExcluded.clauses].join(' AND '),
        input,
        titleTerms: titleRequired.clause,
      },
      expanded: allRequired.expanded || allExcluded.expanded || titleRequired.expanded,
    };
  };
  const { condition, expanded } = build(true);
  return expanded ? { ...condition, asGiven: build(false).condition } : condition;
}
