/**
 * @fileoverview Repairs to the text a caller searches for, before it is parsed
 * or sent: characters that look right on screen and match nothing in the index,
 * and wildcards, which it refuses. Identifiers don't pass through here, because
 * a DOI matches only as it was deposited.
 * @module services/index-api/caller-text
 */

/**
 * Characters that show nothing and end or change the word they stand in. A
 * zero-width space stays beside the scripts that part words with it.
 */
const INVISIBLE =
  /[\u00ad\u2060\ufeff]|(?<![\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}])\u200b(?![\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}])/gu;

/** `ff`, `fi`, `fl`, `ffi`, `ffl`, and two forms of `st`, each as one character. */
const LIGATURES = /[\ufb00-\ufb06]/g;

/** Mathematical increment `∆` (U+2206), which DOAJ's analyzer strips completely; rewrite one-way to Greek `Δ` (U+0394). */
const INCREMENT_SIGN = /\u2206/g;

/** Marks typed for an apostrophe that the index reads as a break or as a letter. `’` it folds itself. */
const LOOKALIKE_APOSTROPHES = /(?<=[\p{L}\p{M}])[\u00b4`\u2032\u201b\u02bc](?=\p{L})/gu;

/** The text without characters that show nothing. */
export function withoutInvisible(text: string): string {
  return text.replace(INVISIBLE, '');
}

/**
 * The text as the index holds it: composed accents (NFC), ligatures as letters,
 * mathematical increment `∆` (U+2206) as Greek `Δ` (U+0394) since DOAJ strips
 * `∆` completely, and nothing invisible. Not NFKC, because NFKC would collapse
 * other compatibility forms (`µ`, `10⁶`, full-width letters); DOAJ drops script
 * digits (`CO₂` is indexed as `CO`), which `query-text.ts` expands instead.
 */
export function repairText(text: string): string {
  return withoutInvisible(text)
    .replace(LIGATURES, (ligature) => ligature.normalize('NFKC'))
    .replace(INCREMENT_SIGN, '\u0394')
    .normalize('NFC');
}

/** {@link repairText}, with every mark that stands for an apostrophe as `'`, for fields that fold `’`. */
export function repairWords(text: string): string {
  return repairText(text).replace(LOOKALIKE_APOSTROPHES, "'");
}

/** As many characters beside a mark as {@link isWildcard} looks at, with room for letters of two units. */
const CONTEXT_UNITS = 8;

/**
 * The text without its wildcards. One inside a word leaves a space, since the
 * index splits the word there. Any other `*` or `?` stays.
 */
export function dropWildcards(text: string): { dropped: boolean; text: string } {
  let dropped = false;
  const bare = text.replace(/[*?]+/g, (marks, at: number) => {
    const before = text.slice(Math.max(0, at - CONTEXT_UNITS), at);
    const after = text.slice(at + marks.length, at + marks.length + CONTEXT_UNITS);
    if (!isWildcard(before, marks, after)) return marks;
    dropped = true;
    return /(?<=[\p{L}\p{M}\p{N}])$/u.test(before) && /^[\p{L}\p{N}]/u.test(after) ? ' ' : '';
  });
  return { dropped, text: bare };
}

/**
 * Whether marks stand where a database search puts a wildcard. A `*` has to
 * touch three letters, and `C*-algebra`, `TPMT*3A`, and the German
 * `Lehrer*innen` keep theirs. A `?` has to stand inside a word, so that
 * `cancer?` and `effective?A review` keep theirs.
 *
 * The ends are matched by lookbehind, because `[\p{L}\p{M}]$` misses a letter of
 * two units on Node.
 */
function isWildcard(before: string, marks: string, after: string): boolean {
  if (marks.includes('*')) {
    return (
      (/(?<=[\p{L}\p{M}]{3})$/u.test(before) || /^[\p{L}\p{M}]{3}/u.test(after)) &&
      !/^(?:[\p{N}\p{Pd}]|in(?:nen|(?![\p{L}\p{M}])))/iu.test(after)
    );
  }
  return (
    (/(?<=[\p{L}\p{M}])$/u.test(before) && /^\p{Ll}/u.test(after)) ||
    (/(?<=\p{Lu})$/u.test(before) && /^\p{Lu}/u.test(after))
  );
}
