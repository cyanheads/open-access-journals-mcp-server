/**
 * @fileoverview The ways one name or text term is deposited, for the fields where
 * the index tells them apart: an apostrophe as `'`, `’`, or a space, and "and"
 * as `&` or, from a record that escaped it, `&amp;`.
 * @module services/index-api/name-spellings
 */

import { withoutInvisible } from './caller-text.js';

/** A mark between two letters. At the edge of a word the index ignores it. */
const APOSTROPHES = /(?<=[\p{L}\p{M}])['’‘‛ʼʻ´`′＇](?=\p{L})/gu;
const APOSTROPHE_SPELLINGS = ["'", '’', ' '] as const;

/** Inter-letter apostrophes remaining after `repairWords()`, expanded on `bibjson.keywords`. */
const KEYWORD_APOSTROPHES = /(?<=[\p{L}\p{M}])['’‘＇](?=\p{L})/gu;
const KEYWORD_APOSTROPHE_SPELLINGS = ["'", '’'] as const;

const CONJUNCTIONS = / ?(?:&amp;|[&＆]) ?| and /gi;
const CONJUNCTION_SPELLINGS = [' and ', ' & ', ' &amp; '] as const;

const APOSTROPHE_CHARS: ReadonlySet<string> = new Set(["'", '’', '‘', '＇']);

/** `ff`, `fi`, `fl`, `ffi`, `ffl`, and two forms of `st`, each as one character. */
const LIGATURES = /[\ufb00-\ufb06]/g;

/** Latin letters that Unicode NFD does not decompose into an ASCII base and marks. */
const UNDECOMPOSED: ReadonlyMap<string, string> = new Map([
  ['æ', 'ae'],
  ['œ', 'oe'],
  ['ø', 'o'],
  ['ł', 'l'],
  ['đ', 'd'],
  ['ð', 'd'],
  ['þ', 'th'],
  ['ß', 'ss'],
  ['ı', 'i'],
]);

/** A word token keeping interior apostrophe characters together. */
const INSTITUTION_TOKEN = /[\p{L}\p{M}\p{N}'’‘＇]+/gu;

interface LookalikePair {
  readonly alternate: string;
  readonly greek: string;
  readonly pattern: RegExp;
}

/** Exact-case bidirectional look-alike pairs that DOAJ's index treats as distinct. */
const BIDIRECTIONAL_LOOKALIKES: readonly LookalikePair[] = [
  { alternate: '\u00b5', greek: '\u03bc', pattern: /[\u00b5\u03bc]/g },
  { alternate: '\u03d5', greek: '\u03c6', pattern: /[\u03d5\u03c6]/g },
  { alternate: '\u03f5', greek: '\u03b5', pattern: /[\u03f5\u03b5]/g },
];

const LOOKALIKE_ANY = /[\u00b5\u03bc\u03d5\u03c6\u03f5\u03b5\u00df]/;
const LOWER_LETTER = /^\p{Ll}$/u;
const MAX_LOOKALIKE_VARIANTS = 8;

/**
 * Every name as given, each followed by its other spellings, at most nine. One
 * spelling of a mark is used throughout a name, and a spelling the index can't
 * tell from another in the list is left out.
 */
export function withSpellings(names: readonly string[]): string[] {
  return expand(names, otherSpellings);
}

/**
 * Every term as given, each followed by its straight and curly apostrophe
 * spellings (`'` and `’`) for `bibjson.keywords`, deduplicated by index form.
 */
export function withApostropheSpellings(terms: readonly string[]): string[] {
  return expand(terms, (term) =>
    /['’‘＇]/.test(term)
      ? respelled(term.replace(/\s+/g, ' '), KEYWORD_APOSTROPHES, KEYWORD_APOSTROPHE_SPELLINGS)
      : [],
  );
}

/**
 * Every term as given, each followed by its conjunction spellings (` and `,
 * ` & `, ` &amp; `), deduplicated by index form.
 */
export function withConjunctionSpellings(terms: readonly string[]): string[] {
  return expand(terms, (term) =>
    /[&＆]|\sand\s/i.test(term)
      ? respelled(term.replace(/\s+/g, ' '), CONJUNCTIONS, CONJUNCTION_SPELLINGS)
      : [],
  );
}

/**
 * Every term as given, each followed by its look-alike character spellings
 * (`µ`/`μ`, `ϕ`/`φ`, `ϵ`/`ε` bidirectionally, and `ß → β` when `ß` does not
 * follow a lowercase letter), using one spelling per pair per term and bounded
 * to at most 8 forms per term, deduplicated by index form.
 */
export function withLookalikeSpellings(terms: readonly string[]): string[] {
  return expand(terms, lookalikeSpellings);
}

interface InstitutionToken {
  readonly folded: string;
  readonly raw: string;
}

interface IndexedInstitution {
  /** Space-padded accent-folded text for fast substring rejection. */
  readonly folded: string;
  readonly raw: string;
  /** Tokenized lazily on the first phrase match against this entry. */
  tokens?: readonly InstitutionToken[];
}

const foldedPhrasesCache = new WeakMap<readonly string[], readonly string[]>();
const institutionIndexCache = new WeakMap<readonly string[], readonly IndexedInstitution[]>();

/**
 * Whether `text` contains any of `names` (or their {@link withSpellings}
 * variants) as a whole-word phrase, folding case, accents, and undecomposed
 * Latin while preserving interior apostrophes (`'`, `’`, `‘`, `＇`) and
 * ignoring word-edge apostrophes.
 */
export function containsInstitutionPhrases(text: string, names: readonly string[]): boolean {
  if (text === '' || names.length === 0) return false;
  const wanted = compiledFoldedPhrases(names);
  if (wanted.length === 0) return false;
  const haystack = foldedInstitutionForm(text);
  if (haystack === '') return false;
  const padded = ` ${haystack} `;
  return wanted.some((phrase) => padded.includes(phrase));
}

/**
 * Every institution name as given, each followed by its apostrophe/conjunction
 * spellings and any distinct accent/script phrase spellings matched in the
 * CSV's `Other organisation` list (in original CSV casing), deduplicated by
 * index form.
 */
export function expandInstitutionSpellings(
  names: readonly string[],
  institutions: readonly string[],
): string[] {
  if (names.length === 0) return [];
  if (institutions.length === 0) return withSpellings(names);
  const entries = indexedInstitutions(institutions);
  const seen = new Set(names.map(institutionIndexForm));
  const result: string[] = [];

  for (const name of names) {
    result.push(name);
    const baseSpellings = otherSpellings(name);
    const queryVariants = new Map<string, readonly string[]>();
    for (const variant of [name, ...baseSpellings]) {
      const tokens = tokenizeInstitution(variant).map((token) => token.folded);
      if (tokens.length === 0) continue;
      const key = tokens.join(' ');
      if (!queryVariants.has(key)) queryVariants.set(key, tokens);
    }

    const csvPhrases: string[] = [];
    for (const queryTokens of queryVariants.values()) {
      for (const phrase of extractMatchedPhrases(queryTokens, entries)) {
        csvPhrases.push(phrase, ...otherSpellings(phrase));
      }
    }

    for (const candidate of [...baseSpellings, ...csvPhrases]) {
      const form = institutionIndexForm(candidate);
      if (seen.has(form)) continue;
      seen.add(form);
      result.push(candidate);
    }
  }
  return result;
}

function compiledFoldedPhrases(names: readonly string[]): readonly string[] {
  const cached = foldedPhrasesCache.get(names);
  if (cached) return cached;
  const wanted = [
    ...new Set(
      withSpellings(names)
        .map(foldedInstitutionForm)
        .filter(Boolean)
        .map((phrase) => ` ${phrase} `),
    ),
  ];
  foldedPhrasesCache.set(names, wanted);
  return wanted;
}

function indexedInstitutions(institutions: readonly string[]): readonly IndexedInstitution[] {
  const cached = institutionIndexCache.get(institutions);
  if (cached) return cached;
  const entries: IndexedInstitution[] = [];
  for (const raw of institutions) {
    const folded = foldedInstitutionForm(raw);
    if (folded === '') continue;
    entries.push({ folded: ` ${folded} `, raw });
  }
  institutionIndexCache.set(institutions, entries);
  return entries;
}

function extractMatchedPhrases(
  queryTokens: readonly string[],
  entries: readonly IndexedInstitution[],
): string[] {
  const padded = ` ${queryTokens.join(' ')} `;
  const len = queryTokens.length;
  const found = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.folded.includes(padded)) continue;
    entry.tokens ??= tokenizeInstitution(entry.raw);
    const { tokens } = entry;
    for (let i = 0; i <= tokens.length - len; i++) {
      let matched = true;
      for (let j = 0; j < len; j++) {
        if (tokens[i + j]?.folded !== queryTokens[j]) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const phrase = capCombiningMarks(
        tokens
          .slice(i, i + len)
          .map((token) => token.raw)
          .join(' '),
      ).normalize('NFC');
      const key = institutionIndexForm(phrase);
      if (!found.has(key)) found.set(key, phrase);
    }
  }
  return [...found.values()];
}

function expand(names: readonly string[], spellingsOf: (name: string) => string[]): string[] {
  const candidates = names.map((name) => ({ name, spellings: spellingsOf(name) }));
  if (
    candidates.every(
      ({ name, spellings }) =>
        spellings.length === 0 || (spellings.length === 1 && spellings[0] === name),
    )
  ) {
    return [...names];
  }
  const seen = new Set(names.map(indexForm));
  return candidates.flatMap(({ name, spellings }) => [
    name,
    ...spellings.filter((spelling) => {
      const form = indexForm(spelling);
      const isNew = !seen.has(form);
      seen.add(form);
      return isNew;
    }),
  ]);
}

function otherSpellings(name: string): string[] {
  const spaced = name.replace(/\s+/g, ' ');
  return respelled(spaced, APOSTROPHES, APOSTROPHE_SPELLINGS).flatMap((text) =>
    respelled(text, CONJUNCTIONS, CONJUNCTION_SPELLINGS),
  );
}

/** The text once with each spelling in place of every mark, or as it is without a mark. */
function respelled(text: string, marks: RegExp, spellings: readonly string[]): string[] {
  return text.search(marks) < 0
    ? [text]
    : spellings.map((spelling) => text.replace(marks, spelling).trim());
}

function lookalikeSpellings(term: string): string[] {
  if (!LOOKALIKE_ANY.test(term)) return [];
  const activeBi = BIDIRECTIONAL_LOOKALIKES.filter(
    ({ alternate, greek }) => term.includes(alternate) || term.includes(greek),
  );
  const hasEszett = hasLookalikeEszett(term);
  const activeCount = activeBi.length + (hasEszett ? 1 : 0);
  if (activeCount === 0) return [];

  if (activeCount > 3) {
    let allGreek = term;
    let allAlternate = term;
    for (const { alternate, greek, pattern } of activeBi) {
      allGreek = allGreek.replace(pattern, greek);
      allAlternate = allAlternate.replace(pattern, alternate);
    }
    if (hasEszett) allGreek = replaceLookalikeEszett(allGreek);
    return [allGreek, allAlternate];
  }

  let forms = [term];
  for (const { alternate, greek, pattern } of activeBi) {
    forms = forms.flatMap((text) => [
      text.replace(pattern, greek),
      text.replace(pattern, alternate),
    ]);
  }
  if (hasEszett) {
    forms = forms.flatMap((text) => [replaceLookalikeEszett(text), text]);
  }

  // Keep canonical all-Greek and all-alternate endpoints first so the 8-variant bound never drops them.
  const first = forms[0];
  const last = forms.at(-1);
  const ordered =
    forms.length > 2 && first !== undefined && last !== undefined
      ? [first, last, ...forms.slice(1, -1)]
      : forms;
  const seenForms = new Set([indexForm(term)]);
  const unique: string[] = [];
  for (const candidate of ordered) {
    const form = indexForm(candidate);
    if (seenForms.has(form)) continue;
    seenForms.add(form);
    unique.push(candidate);
    if (unique.length === MAX_LOOKALIKE_VARIANTS - 1) break;
  }
  return unique;
}

function isPrecededByLowercase(text: string, index: number): boolean {
  if (index === 0) return false;
  const prevCode = text.charCodeAt(index - 1);
  const start = index >= 2 && prevCode >= 0xdc00 && prevCode <= 0xdfff ? index - 2 : index - 1;
  return LOWER_LETTER.test(text.slice(start, index));
}

function hasLookalikeEszett(text: string): boolean {
  let pos = text.indexOf('\u00df');
  while (pos >= 0) {
    if (!isPrecededByLowercase(text, pos)) return true;
    pos = text.indexOf('\u00df', pos + 1);
  }
  return false;
}

function replaceLookalikeEszett(text: string): string {
  let pos = text.indexOf('\u00df');
  if (pos < 0) return text;
  const parts: string[] = [];
  let cursor = 0;
  while (pos >= 0) {
    if (!isPrecededByLowercase(text, pos)) {
      if (pos > cursor) parts.push(text.slice(cursor, pos));
      parts.push('\u03b2');
      cursor = pos + 1;
    }
    pos = text.indexOf('\u00df', pos + 1);
  }
  if (cursor === 0) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.join('');
}

/** What the index makes of an unfolded name: words in any case, with only these marks kept inside one. */
function indexForm(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}'’‘＇]+/gu, ' ')
    .trim();
}

/** Removes invisible characters and expands typographic ligatures in linear time. */
function cleanInstitutionText(text: string): string {
  return withoutInvisible(text).replace(LIGATURES, (ligature) => ligature.normalize('NFKC'));
}

/** Bounds combining-mark runs to Unicode's stream-safe limit (30) before `.normalize()`. */
function capCombiningMarks(text: string): string {
  return text.replace(/\p{M}{31,}/gu, (run) => run.slice(0, 30));
}

/**
 * Folds case (first, preserving Final_Sigma context and turning Turkish `İ`
 * into `i\u0307`), strips Latin/Greek/Cyrillic combining marks before and after
 * stream-safe NFD, maps undecomposed Latin letters, and normalizes interior
 * apostrophes to `'`.
 */
function foldInstitutionToken(token: string): string {
  return capCombiningMarks(token.toLowerCase().replace(/[\u0300-\u036f]/g, ''))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[æœøłđðþßı]/g, (letter) => UNDECOMPOSED.get(letter) ?? letter)
    .replace(/[’‘＇]/g, "'");
}

function tokenizeInstitution(text: string): InstitutionToken[] {
  const clean = cleanInstitutionText(text);
  const tokens: InstitutionToken[] = [];
  for (const { 0: match } of clean.matchAll(INSTITUTION_TOKEN)) {
    const raw = trimEdgeApostrophes(match);
    if (raw === '') continue;
    const folded = foldInstitutionToken(raw);
    if (folded === '') continue;
    tokens.push({ folded, raw });
  }
  return tokens;
}

function foldedInstitutionForm(text: string): string {
  const tokens = tokenizeInstitution(text);
  return tokens.map((token) => token.folded).join(' ');
}

/**
 * Comparison key for deduplicating institution spellings as the index sees
 * them: stream-safe NFC, lowercase, interior apostrophes preserved, edge
 * apostrophes stripped. Never emitted into queries (preserves original CSV
 * casing such as `İstanbul` and `TÜBİTAK`).
 */
function institutionIndexForm(name: string): string {
  return capCombiningMarks(cleanInstitutionText(name))
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}'’‘＇]+/gu, ' ')
    .split(' ')
    .map(trimEdgeApostrophes)
    .filter(Boolean)
    .join(' ');
}

function trimEdgeApostrophes(word: string): string {
  let start = 0;
  let end = word.length;
  while (start < end && APOSTROPHE_CHARS.has(word.charAt(start))) start++;
  while (end > start && APOSTROPHE_CHARS.has(word.charAt(end - 1))) end--;
  return word.slice(start, end);
}
