/**
 * @fileoverview The ways one name or text term is deposited, for the fields where
 * the index tells them apart: an apostrophe as `'`, `’`, or a space, and "and"
 * as `&` or, from a record that escaped it, `&amp;`.
 * @module services/index-api/name-spellings
 */

import { repairText } from './caller-text.js';

/** A mark between two letters. At the edge of a word the index ignores it. */
const APOSTROPHES = /(?<=[\p{L}\p{M}])['’‘‛ʼʻ´`′＇](?=\p{L})/gu;
const APOSTROPHE_SPELLINGS = ["'", '’', ' '] as const;

/** Inter-letter apostrophes remaining after `repairWords()`, expanded on `bibjson.keywords`. */
const KEYWORD_APOSTROPHES = /(?<=[\p{L}\p{M}])['’‘＇](?=\p{L})/gu;
const KEYWORD_APOSTROPHE_SPELLINGS = ["'", '’'] as const;

const CONJUNCTIONS = / ?(?:&amp;|[&＆]) ?| and /gi;
const CONJUNCTION_SPELLINGS = [' and ', ' & ', ' &amp; '] as const;

const APOSTROPHE_CHARS: ReadonlySet<string> = new Set(["'", '’', '‘', '＇']);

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
    respelled(term.replace(/\s+/g, ' '), KEYWORD_APOSTROPHES, KEYWORD_APOSTROPHE_SPELLINGS),
  );
}

/**
 * Every term as given, each followed by its conjunction spellings (` and `,
 * ` & `, ` &amp; `), deduplicated by index form.
 */
export function withConjunctionSpellings(terms: readonly string[]): string[] {
  return expand(terms, (term) =>
    respelled(term.replace(/\s+/g, ' '), CONJUNCTIONS, CONJUNCTION_SPELLINGS),
  );
}

const exactPhrasesCache = new WeakMap<readonly string[], readonly string[]>();

/**
 * Whether `text` contains any of `names` (or their {@link withSpellings}
 * variants) as a whole-word phrase, case-insensitively while preserving accents
 * and interior apostrophes (`'`, `’`, `‘`, `＇`) and ignoring word-edge
 * apostrophes.
 */
export function containsExactAccentPhrases(text: string, names: readonly string[]): boolean {
  if (text === '' || names.length === 0) return false;
  const wanted = compiledExactPhrases(names);
  if (wanted.length === 0) return false;
  const haystack = exactAccentForm(text);
  if (haystack === '') return false;
  const padded = ` ${haystack} `;
  return wanted.some((phrase) => padded.includes(phrase));
}

function compiledExactPhrases(names: readonly string[]): readonly string[] {
  const cached = exactPhrasesCache.get(names);
  if (cached) return cached;
  const wanted = [
    ...new Set(
      withSpellings(names)
        .map(exactAccentForm)
        .filter(Boolean)
        .map((phrase) => ` ${phrase} `),
    ),
  ];
  exactPhrasesCache.set(names, wanted);
  return wanted;
}

function expand(names: readonly string[], spellingsOf: (name: string) => string[]): string[] {
  const seen = new Set(names.map(indexForm));
  return names.flatMap((name) => [
    name,
    ...spellingsOf(name).filter((spelling) => {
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

/** What the index makes of an unfolded name: words in any case, with only these marks kept inside one. */
function indexForm(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}'’‘＇]+/gu, ' ')
    .trim();
}

/**
 * Accent-preserving lowercase form with invisible characters, ligatures, and
 * NFD accents repaired, interior apostrophes kept, and word-edge apostrophes
 * stripped in linear time.
 */
function exactAccentForm(text: string): string {
  return repairText(text)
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
  while (start < end && APOSTROPHE_CHARS.has(word[start] as string)) start++;
  while (end > start && APOSTROPHE_CHARS.has(word[end - 1] as string)) end--;
  return word.slice(start, end);
}
