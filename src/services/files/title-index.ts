/**
 * @fileoverview In-memory lookups over the source files: rows by an exact key,
 * and titles by the words they contain.
 * @module services/files/title-index
 */

import { titleKey, withoutSmallWords } from '@/services/journals/title-key.js';

/** Rows by exact key. A key can hold several rows, returned in the order they were added. */
export class RowIndex<T> {
  readonly #first = new Map<string, T>();
  /** Every row of the few keys that hold more than one, so most keys cost no array. */
  readonly #several = new Map<string, T[]>();

  add(key: string, row: T): void {
    const first = this.#first.get(key);
    if (first === undefined) {
      this.#first.set(key, row);
      return;
    }
    const several = this.#several.get(key);
    if (several) {
      if (several.at(-1) !== row) several.push(row);
    } else if (first !== row) {
      this.#several.set(key, [first, row]);
    }
  }

  get(key: string): readonly T[] {
    const several = this.#several.get(key);
    if (several) return several;
    const first = this.#first.get(key);
    return first === undefined ? [] : [first];
  }

  has(key: string): boolean {
    return this.#first.has(key);
  }

  keys(): MapIterator<string> {
    return this.#first.keys();
  }
}

/** The keys that hold each word, in the order given. */
function indexWords(keys: Iterable<string>): ReadonlyMap<string, readonly string[]> {
  const holders = new Map<string, string[]>();
  for (const key of keys) {
    for (const word of new Set(key.split(' '))) {
      const held = holders.get(word);
      if (held) held.push(key);
      else holders.set(word, [key]);
    }
  }
  return holders;
}

/** Rows by title. Keys are `titleKey` forms, and a title without one is not indexed. */
export class TitleIndex<T> {
  /** Keys by what is left of them without small words. */
  #loose: RowIndex<string> | undefined;
  readonly #rows = new RowIndex<T>();
  #words: ReadonlyMap<string, readonly string[]> | undefined;

  add(title: string, row: T): void {
    const key = titleKey(title);
    if (key === '') return;
    this.#rows.add(key, row);
    this.#loose = undefined;
    this.#words = undefined;
  }

  /** Rows whose title has exactly this key. */
  get(key: string): readonly T[] {
    return this.#rows.get(key);
  }

  has(key: string): boolean {
    return this.#rows.has(key);
  }

  /**
   * Keys that equal `key` once the small words of both are left out. The first
   * call builds the index for it.
   */
  keysLike(key: string): readonly string[] {
    if (!this.#loose) {
      this.#loose = new RowIndex();
      for (const held of this.#rows.keys()) this.#loose.add(withoutSmallWords(held), held);
    }
    return this.#loose.get(withoutSmallWords(key));
  }

  /**
   * Keys that contain every one of `words`, in any order. The first call builds
   * the word index, so a session that never searches by word doesn't hold one.
   */
  keysWithWords(words: readonly string[]): string[] {
    this.#words ??= indexWords(this.#rows.keys());
    const holders = this.#words;
    // The rarest word leaves the fewest keys to test for the others.
    const [fewest = []] = words
      .map((word) => holders.get(word) ?? [])
      .sort((a, b) => a.length - b.length);
    const wanted = words.map((word) => ` ${word} `);
    return fewest.filter((key) => {
      const spaced = ` ${key} `;
      return wanted.every((word) => spaced.includes(word));
    });
  }
}

export interface TitleMatches {
  /**
   * Keys of the closest titles, up to the limit asked for. Every match holds all
   * the words, so the shortest has the least besides them and comes first; equal
   * lengths are in alphabetical order.
   */
  keys: readonly string[];
  /** Distinct titles that match, across all the indexes. */
  total: number;
}

/**
 * Titles holding every word of `title`, ignoring order, case, accents, and
 * punctuation. A title found in several indexes counts once. Look each returned
 * key up with `get` on every index to reach its rows.
 */
export function findTitlesContaining(
  title: string,
  indexes: readonly TitleIndex<unknown>[],
  limit: number,
): TitleMatches {
  const key = titleKey(title);
  if (key === '') return { keys: [], total: 0 };
  const words = [...new Set(key.split(' '))];
  const closest: string[] = [];
  let total = 0;
  indexes.forEach((index, position) => {
    const earlier = indexes.slice(0, position);
    for (const match of index.keysWithWords(words)) {
      if (earlier.some((other) => other.has(match))) continue;
      total++;
      const slot = closest.findIndex((held) => isCloser(match, held));
      if (slot >= 0) closest.splice(slot, 0, match);
      else if (closest.length < limit) closest.push(match);
      if (closest.length > limit) closest.pop();
    }
  });
  return { keys: closest, total };
}

function isCloser(a: string, b: string): boolean {
  return a.length === b.length ? a < b : a.length < b.length;
}

/**
 * Titles on record that a longer or looser title could stand for: those that
 * differ from `key` only in small words or, when there are none, the first of
 * `shorterKeys` that is on record.
 */
export function findReducedTitles(
  { key, shorterKeys }: { key: string; shorterKeys: readonly string[] },
  indexes: readonly TitleIndex<unknown>[],
  limit: number,
): TitleMatches {
  const loose = new Set(indexes.flatMap((index) => index.keysLike(key)));
  const shorter = shorterKeys.find((left) => indexes.some((index) => index.has(left)));
  const keys =
    loose.size > 0
      ? [...loose].sort((a, b) => (isCloser(a, b) ? -1 : 1))
      : shorter === undefined
        ? []
        : [shorter];
  return { keys: keys.slice(0, limit), total: keys.length };
}
