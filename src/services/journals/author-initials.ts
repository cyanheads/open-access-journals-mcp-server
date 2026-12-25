/**
 * @fileoverview Recognizes multi-letter author initials and expands them into
 * the dotted, spaced, and joined forms DOAJ's index stores separately.
 * @module services/journals/author-initials
 */

import { dropWildcards } from '@/services/index-api/caller-text.js';
import { isSearchable, phrase } from '@/services/index-api/query-text.js';

/** One parsed piece of an author name: an ordinary word or a multi-letter initial group. */
export type AuthorNameTerm =
  { kind: 'word'; word: string } | { kind: 'initials'; letters: readonly string[] };

/** One uppercase Unicode letter (`\p{Lu}`), e.g. `P`, `É`, `А`. */
const UPPER_LETTER = /^\p{Lu}$/u;
/** One uppercase initial with an optional trailing period, such as `P` or `P.`. */
const SINGLE_INITIAL = /^\p{Lu}\.?$/u;
/** Two or three fused uppercase letters (`PA`, `JPA`), expanded only beside a lowercase letter. */
const FUSED_INITIALS = /^\p{Lu}{2,3}$/u;
const HAS_LOWER = /\p{Ll}/u;

/**
 * Parses two or more uppercase initials joined by periods, with an optional
 * trailing period (`P.A.`, `P.A`, `J.P.A.`). Written as a linear scan rather
 * than a quantified regex group so large inputs never trigger regex backtracking.
 */
function parseDottedInitials(token: string): string[] | undefined {
  if (!token.includes('.')) return;
  const trimmed = token.endsWith('.') ? token.slice(0, -1) : token;
  const parts = trimmed.split('.');
  if (parts.length < 2) return;
  for (const part of parts) {
    if (part.length === 0 || part.length > 2 || !UPPER_LETTER.test(part)) return;
  }
  return parts;
}

/**
 * Splits a repaired author name into ordinary words and multi-letter initial
 * groups. Splits on `,` and `;` before merging adjacent single-capital or
 * dotted atoms so initials never merge across comma/semicolon boundaries.
 * Fused 2–3 uppercase tokens expand only when another word holds a lowercase
 * letter (`\p{Ll}`).
 */
export function parseAuthorTerms(repairedName: string): AuthorNameTerm[] {
  const hasLower = HAS_LOWER.test(repairedName);
  const terms: AuthorNameTerm[] = [];

  for (const segment of repairedName.split(/[,;]+/)) {
    let soleToken: string | undefined;
    let pendingLetters: string[] = [];

    const flushPending = () => {
      if (pendingLetters.length >= 2) {
        terms.push({ kind: 'initials', letters: pendingLetters });
      } else if (soleToken !== undefined) {
        terms.push({ kind: 'word', word: soleToken });
      }
      soleToken = undefined;
      pendingLetters = [];
    };

    for (const raw of segment.split(/\s+/)) {
      if (raw.length === 0) continue;
      const token = raw.includes('*') || raw.includes('?') ? dropWildcards(raw).text : raw;
      if (!isSearchable(token)) continue;
      if (token.length <= 3 && SINGLE_INITIAL.test(token)) {
        if (pendingLetters.length === 0) soleToken = token;
        pendingLetters.push(token.endsWith('.') ? token.slice(0, -1) : token);
        continue;
      }
      const dotted = parseDottedInitials(token);
      if (dotted !== undefined) {
        for (const letter of dotted) pendingLetters.push(letter);
        continue;
      }
      flushPending();
      if (hasLower && token.length <= 6 && FUSED_INITIALS.test(token)) {
        terms.push({ kind: 'initials', letters: [...token] });
      } else {
        terms.push({ kind: 'word', word: token });
      }
    }
    flushPending();
  }
  return terms;
}

/**
 * Builds the Lucene `bibjson.author.name:(...)` clause for a repaired author
 * name or pre-parsed {@link AuthorNameTerm} list, expanding each initial group
 * into its dotted, spaced, and fused forms.
 */
export function authorClause(repairedName: string | readonly AuthorNameTerm[]): string {
  const terms = typeof repairedName === 'string' ? parseAuthorTerms(repairedName) : repairedName;
  const parts = terms.map((term) => {
    if (term.kind === 'word') return phrase(term.word);
    const dotted = `${term.letters.join('.')}.`;
    const spaced = term.letters.join(' ');
    const fused = term.letters.join('');
    return `(${[dotted, spaced, fused].map(phrase).join(' OR ')})`;
  });
  return `bibjson.author.name:(${parts.join(' AND ')})`;
}
