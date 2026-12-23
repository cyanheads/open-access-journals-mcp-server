/**
 * @fileoverview The ways one name is deposited, for the fields where the index
 * tells them apart: an apostrophe as `'`, `’`, or a space, and "and" as `&` or,
 * from a record that escaped it, `&amp;`.
 * @module services/index-api/name-spellings
 */

/** A mark between two letters. At the edge of a word the index ignores it. */
const APOSTROPHES = /(?<=[\p{L}\p{M}])['’‘‛ʼʻ´`′＇](?=\p{L})/gu;
const APOSTROPHE_SPELLINGS = ["'", '’', ' '];

const CONJUNCTIONS = / ?(?:&amp;|[&＆]) ?| and /gi;
const CONJUNCTION_SPELLINGS = [' and ', ' & ', ' &amp; '];

/**
 * Every name as given, each followed by its other spellings, at most nine. One
 * spelling of a mark is used throughout a name, and a spelling the index can't
 * tell from another in the list is left out.
 */
export function withSpellings(names: readonly string[]): string[] {
  const seen = new Set(names.map(indexForm));
  return names.flatMap((name) => [
    name,
    ...otherSpellings(name).filter((spelling) => {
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
    : spellings.map((spelling) => text.replace(marks, spelling));
}

/** What the index makes of an unfolded name: words in any case, with only these marks kept inside one. */
function indexForm(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}'’‘＇]+/gu, ' ')
    .trim();
}
