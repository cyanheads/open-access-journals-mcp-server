/**
 * @fileoverview Packs identifiers into as few lookup URLs as the upstream
 * accepts, and names the control ISSNs that show a lookup was understood.
 * @module services/index-api/batches
 */

import { LAST_PAGE, MAX_URL_CHARS, searchUrl } from './paging.js';
import { phrase, type SearchTarget } from './query-text.js';

/**
 * The upstream answers an unknown or renamed field with 200 and no results,
 * which would read as "not listed" for every journal. A lookup therefore also
 * asks for records known to be there, and an answer without any is not trusted.
 */
export const CONTROL_ISSNS = ['1932-6203', '2045-2322'] as const;
export const CONTROL_PREDECESSOR_ISSNS = ['1304-9399', '2333-7931'] as const;

export const LOOKUP_SORT = 'id.exact:asc';

/** Both ISSNs of a journal, on journal and article records alike. */
export const ISSN_FIELD = 'index.issn.exact';

export interface KeyQuery {
  /** Identifiers asked for in every batch. */
  always: readonly string[];
  /** Lucene conditions every record must also meet. */
  clauses: readonly string[];
  field: string;
  target: SearchTarget;
}

/** An ISSN needs no quotes, and leaving them out fits a third more into a URL. */
function keyTerm(key: string): string {
  return /^[\dX-]+$/.test(key) ? key : phrase(key);
}

/** The query that finds every record holding one of `keys`, plus the ones always asked for. */
export function lookupQuery({ always, clauses, field }: KeyQuery, keys: readonly string[]): string {
  const terms = [...new Set([...always, ...keys])].map(keyTerm).join(' OR ');
  return [`${field}:(${terms})`, ...clauses].join(' AND ');
}

/**
 * Splits distinct keys into batches whose URLs fit, in order. `undefined` when
 * a single key doesn't fit beside the clauses.
 */
export function packKeys(query: KeyQuery, keys: readonly string[]): string[][] | undefined {
  const encodedChars = (text: string) => encodeURIComponent(text.toWellFormed()).length;
  const emptyChars = searchUrl(query.target, lookupQuery(query, []), LOOKUP_SORT, LAST_PAGE).length;
  const joinChars = encodedChars(' OR ');
  const batches: string[][] = [];
  let batch: string[] = [];
  let chars = emptyChars;
  for (const key of keys) {
    const keyChars = encodedChars(keyTerm(key));
    const firstChars = query.always.length > 0 ? joinChars + keyChars : keyChars;
    if (emptyChars + firstChars > MAX_URL_CHARS) return;
    if (batch.length > 0 && chars + joinChars + keyChars > MAX_URL_CHARS) {
      batches.push(batch);
      batch = [];
      chars = emptyChars;
    }
    chars += batch.length > 0 ? joinChars + keyChars : firstChars;
    batch.push(key);
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}
