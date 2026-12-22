/**
 * @fileoverview In-memory lookups over the source files: rows by an exact key,
 * and titles by the words they contain.
 * @module services/files/title-index
 */

import { titleKey } from '@/services/journals/title-key.js';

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

/** Which keys hold each word: one flat list, cut into a run of ascending key numbers per word. */
interface WordRuns {
  keys: readonly string[];
  members: Uint32Array;
  /** Where each word's run starts in `members`, with one extra entry for the end of the last run. */
  starts: Uint32Array;
  wordIds: ReadonlyMap<string, number>;
}

function indexWords(keys: readonly string[]): WordRuns {
  const wordIds = new Map<string, number>();
  const sizes: number[] = [];
  const lastKey: number[] = [];
  const pairs: number[] = [];
  keys.forEach((key, keyNumber) => {
    for (const word of key.split(' ')) {
      let id = wordIds.get(word);
      if (id === undefined) {
        id = wordIds.size;
        wordIds.set(word, id);
        sizes.push(0);
        lastKey.push(-1);
      }
      if (lastKey[id] === keyNumber) continue;
      lastKey[id] = keyNumber;
      sizes[id] = (sizes[id] ?? 0) + 1;
      pairs.push(id, keyNumber);
    }
  });

  const starts = new Uint32Array(sizes.length + 1);
  sizes.forEach((size, id) => {
    starts[id + 1] = (starts[id] ?? 0) + size;
  });
  const next = starts.slice();
  const members = new Uint32Array(pairs.length / 2);
  for (let i = 0; i < pairs.length; i += 2) {
    const id = pairs[i] as number;
    const slot = next[id] as number;
    members[slot] = pairs[i + 1] as number;
    next[id] = slot + 1;
  }
  return { keys, starts, members, wordIds };
}

/** Rows by title. Keys are `titleKey` forms, and a title without one is not indexed. */
export class TitleIndex<T> {
  readonly #rows = new RowIndex<T>();
  #words: WordRuns | undefined;

  add(title: string, row: T): void {
    const key = titleKey(title);
    if (key === '') return;
    this.#rows.add(key, row);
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
   * Keys that contain every one of `words`, in any order. The first call builds
   * the word index, so a session that never searches by word doesn't hold one.
   */
  keysWithWords(words: readonly string[]): string[] {
    this.#words ??= indexWords([...this.#rows.keys()]);
    const { keys, members, starts, wordIds } = this.#words;
    const runs: Uint32Array[] = [];
    for (const word of words) {
      const id = wordIds.get(word);
      if (id === undefined) return [];
      runs.push(members.subarray(starts[id], starts[id + 1]));
    }
    runs.sort((a, b) => a.length - b.length);
    const [shortest, ...others] = runs;
    if (!shortest) return [];
    let matches = shortest;
    for (const run of others) matches = intersect(matches, run);
    return Array.from(matches, (keyNumber) => keys[keyNumber] as string);
  }
}

/** Numbers in both ascending runs. Searches the longer run when it is much longer, and walks it otherwise. */
function intersect(short: Uint32Array, long: Uint32Array): Uint32Array {
  const shared = new Uint32Array(short.length);
  const walk = long.length < short.length * 16;
  let count = 0;
  let at = 0;
  for (const wanted of short) {
    if (walk) {
      while (at < long.length && (long[at] as number) < wanted) at++;
    } else {
      let end = long.length;
      while (at < end) {
        const middle = (at + end) >>> 1;
        if ((long[middle] as number) < wanted) at = middle + 1;
        else end = middle;
      }
    }
    if (long[at] === wanted) shared[count++] = wanted;
  }
  return shared.subarray(0, count);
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
