/**
 * @fileoverview Folding for comparing titles, terms, and names that differ only
 * in case, accents, or punctuation.
 * @module services/journals/title-key
 */

import { withoutInvisible } from '@/services/index-api/caller-text.js';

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
 * and with `&` read as "and". The apostrophes `ʻ` and `ʼ`, which Unicode counts
 * as letters, are punctuation here.
 *
 * Only the combining marks of Latin, Greek, and Cyrillic are dropped. In Indic
 * and Japanese text a mark changes the letter, so removing it would make
 * different titles compare equal.
 */
export function foldText(text: string): string {
  return withoutInvisible(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[æœøłđðþßı]/g, (letter) => UNDECOMPOSED.get(letter) ?? letter)
    .replaceAll('&', ' and ')
    .replace(/(?:[^\p{L}\p{N}\p{M}]|[ʻʼ])+/gu, ' ')
    .trim();
}

/**
 * Text as the search index compares it: {@link foldText}, except that the index
 * reads `&` as punctuation.
 */
export function foldPhrase(text: string): string {
  return foldText(text.replaceAll('&', ' '));
}

/**
 * A test for text that holds any one of `phrases`, whole words in order, both
 * folded as {@link foldPhrase} does.
 */
export function containsPhrases(phrases: readonly string[]): (text: string) => boolean {
  // Folding makes most spellings of a name one phrase.
  const wanted = [...new Set(phrases.map((phrase) => ` ${foldPhrase(phrase)} `))];
  return (text) => {
    const folded = ` ${foldPhrase(text)} `;
    return wanted.some((phrase) => folded.includes(phrase));
  };
}

/** The key two titles share when they are the same title. Empty when nothing is left to compare. */
export function titleKey(title: string): string {
  return foldText(title).replace(/^the /, '');
}

/** Articles, prepositions, and conjunctions of English, Spanish, Portuguese, French, German, and Indonesian. */
const SMALL_WORDS: ReadonlySet<string> = new Set(
  'a an and at by for from in of on the to with de del la las el los y e et en do da dos das du des le les und der die das dan'.split(
    ' ',
  ),
);

/**
 * A key without its small words, which titles are often cited without or with
 * others. The last word always counts, so that `Section A` is not `Section E`.
 */
export function withoutSmallWords(key: string): string {
  const words = key.split(' ');
  return words.filter((word, i) => i === words.length - 1 || !SMALL_WORDS.has(word)).join(' ');
}

/** What sets a subtitle, a parallel title, or a publisher apart from the title in front of it. */
const SEPARATOR = / ?[:/=,] ?| [-–] | ?— ?/g;
/** A bracketed part, which can hold another, and the full stop behind it. */
const BRACKETED = / ?(?:\([^()]*(?:\([^()]*\)[^()]*)*\)|\[[^[\]]*\])\.?/g;
/** Words that make what follows a comma the end of a list, as in `Genes, chromosomes & cancer`. */
const CONJUNCTIONS: ReadonlySet<string> = new Set(['and', 'et', 'y', 'e', 'und', 'i', 'dan', 've']);

/**
 * The keys of what is left of a title without the bracketed part that closes
 * it, or without what follows a separator, and so on from each result. The
 * longest comes first. Every one begins the title's own key.
 */
export function shorterTitleKeys(title: string): string[] {
  // NFKC turns the full-width marks of Chinese and Japanese text into the plain ones.
  const text = title.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const parts = [...text.matchAll(SEPARATOR), ...text.matchAll(BRACKETED)].sort(
    (a, b) => a.index - b.index,
  );
  // Each stretch is folded once and joined once at the end, so work stays linear in title length.
  const head = foldText(text.slice(0, parts[0]?.index));
  const foldedParts: string[] = head ? [head] : [];
  let foldedLen = head.length;
  const cuts = parts.map(({ 0: part, index }, i) => {
    const words = foldText(text.slice(index, parts[i + 1]?.index));
    const cut = { index, left: foldedLen, part, words: words.split(' ') };
    if (words) {
      foldedLen += (foldedLen > 0 ? 1 : 0) + words.length;
      foldedParts.push(words);
    }
    return cut;
  });
  const folded = foldedParts.join(' ');

  const start = folded.startsWith('the ') ? 4 : 0;
  const keys: string[] = [];
  /** Where the title ends after each cut made so far. */
  const ends = new Set([text.length]);
  /** Whether a conjunction stands between here and the nearest of `ends`. */
  let endsList = false;
  let shortest = folded.length;
  for (const { index, left, part, words } of cuts.reverse()) {
    endsList ||= words.some((word) => CONJUNCTIONS.has(word));
    const canCut = /[([]/.test(part)
      ? ends.has(index + part.length)
      : !(part.includes(',') && endsList);
    if (!canCut) continue;
    ends.add(index);
    endsList = false;
    if (left > start && left < shortest) keys.push(folded.slice(start, left));
    shortest = left;
  }
  return keys;
}

/**
 * `titleKey` of `title` without any trailing bracketed parts (`(...)` or
 * `[...]`, after NFKC normalization, matching {@link shorterTitleKeys}).
 */
export function unbracketedTitleKey(title: string): string {
  const text = title.normalize('NFKC').replace(/\s+/g, ' ').trim();
  let end = text.length;
  while (end > 0) {
    let i = end;
    if (text[i - 1] === '.') i--;
    const closer = i > 0 ? text[i - 1] : '';
    if (closer === ']') {
      let j = i - 2;
      while (j >= 0 && text[j] !== '[' && text[j] !== ']') j--;
      if (j < 0 || text[j] !== '[') break;
      end = j;
    } else if (closer === ')') {
      let depth = 1;
      let j = i - 2;
      while (j >= 0 && depth > 0) {
        if (text[j] === ')') {
          depth++;
          if (depth > 2) break;
        } else if (text[j] === '(') {
          depth--;
        }
        j--;
      }
      if (depth !== 0) break;
      end = j + 1;
    } else {
      break;
    }
    while (end > 0 && text[end - 1] === ' ') end--;
  }
  return titleKey(text.slice(0, end));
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
