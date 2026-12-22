/**
 * @fileoverview Folding for comparing titles, terms, and names that differ only
 * in case, accents, or punctuation.
 * @module services/journals/title-key
 */

/** Latin letters that Unicode doesn't decompose into a base letter and a mark. */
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

/**
 * Lowercase words separated by single spaces, without accents or punctuation,
 * and with `&` read as "and".
 *
 * Only the combining marks of Latin, Greek, and Cyrillic are dropped. In Indic
 * and Japanese text a mark changes the letter, so removing it would make
 * different titles compare equal.
 */
export function foldText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[æœøłđðþßı]/g, (letter) => UNDECOMPOSED.get(letter) ?? letter)
    .replaceAll('&', ' and ')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

/**
 * Text as the search index compares it: {@link foldText}, except that the index
 * reads `&` as punctuation.
 */
export function foldPhrase(text: string): string {
  return foldText(text.replaceAll('&', ' '));
}

/** The key two titles share when they are the same title. Empty when nothing is left to compare. */
export function titleKey(title: string): string {
  return foldText(title).replace(/^the /, '');
}

/**
 * A test for text that holds every word of `contains`, folded as
 * {@link foldText} does. Part of a word counts. Without a letter or digit to
 * look for, nothing passes.
 */
export function containsWords(contains: string): (text: string) => boolean {
  const wanted = foldText(contains);
  if (wanted === '') return () => false;
  const words = wanted.split(' ');
  return (text) => {
    const folded = foldText(text);
    return words.every((word) => folded.includes(word));
  };
}
