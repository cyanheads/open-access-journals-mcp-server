/**
 * @fileoverview ISSN, DOI, and ORCID iD normalization. Each function returns the
 * canonical form, or `undefined` when the text isn't a valid identifier.
 * @module services/journals/identifiers
 */

import { titleKey } from './title-key.js';

const DASHES = /[\u00ad\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g;
/** Full-word medium qualifiers, as reference lists and publishers write them. */
const EXTRACT_MEDIUM = '(?:online|print|electronic|web|linking)';
/** Single-letter medium qualifiers, recognized only inside matched parens or brackets. */
const SINGLE_LETTER_QUAL = '(?:\\([epol]\\)|\\[[epol]\\])';
/** Medium and label words recognized in `normalizeIssn` prefixes and suffixes. */
const ISSN_MEDIUM = `${EXTRACT_MEDIUM}|[ep]-?issn|issn-[epol]`;
/** Matched parenthetical or bracketed medium qualifier (full word, ISSN variant, or single letter). */
const ISSN_PAREN_QUAL = `(?:\\((?:${ISSN_MEDIUM}|[epol])\\)|\\[(?:${ISSN_MEDIUM}|[epol])\\])`;
const ISSN_PREFIX = new RegExp(
  `^(?:https?://portal\\.issn\\.org/resource/issn/|(?:(?:${EXTRACT_MEDIUM}|${ISSN_PAREN_QUAL})\\s+)?(?:[ep]-?)?issn(?:-[epol])?(?:\\s*:?\\s*${ISSN_PAREN_QUAL}|\\s+${EXTRACT_MEDIUM})?\\s*:?\\s*|(?:${EXTRACT_MEDIUM}(?:\\s*:\\s*|\\s+)|(?:\\((?:${ISSN_MEDIUM})\\)|\\[(?:${ISSN_MEDIUM})\\])\\s*:?\\s*))`,
  'i',
);
const ISSN_SUFFIX = new RegExp(`(?:\\s*${ISSN_PAREN_QUAL}|\\s+(?:${ISSN_MEDIUM})|#)$`, 'i');
const ISSN_BODY = /^(\d{4})\s*-?\s*(\d{3}[\dXx])$/;
const DOI_PREFIX = /^(?:doi\s*:\s*|(?:https?:\/\/)?(?:dx\.|www\.)?doi\.org\/)/i;
const RESOLVER = /doi\.org\//i;
const DOI_BODY = /^10\.\d{4,9}\/\S+$/;
const ORCID_PREFIX = /^(?:orcid\s*:\s*)?(?:(?:https?:\/\/)?(?:www\.)?orcid\.org\/)?/i;
const ORCID_BODY = /^(\d{4})-?(\d{4})-?(\d{4})-?(\d{3}[\dXx])$/;

function issnParts(text: string): RegExpMatchArray | null {
  return (
    text
      .trim()
      // A long run of spaces would make the patterns below backtrack for seconds.
      .replace(/\s+/g, ' ')
      .replace(DASHES, '-')
      .replace(ISSN_PREFIX, '')
      .replace(ISSN_SUFFIX, '')
      .match(ISSN_BODY)
  );
}

/** Whether the text is laid out as an ISSN, whatever its check digit says. */
export function isIssnShaped(text: string): boolean {
  return issnParts(text) !== null;
}

/**
 * What stands between two ISSNs written as one text: a comma, semicolon, bar, or
 * spaced slash anywhere, and a tight slash or a space only between two numbers,
 * because an ISSN's own address holds slashes and its label can end in a space.
 */
const ISSN_SEPARATOR = /[,;|]|\s\/\s|(?<=[\dX])\s*\/\s*(?=\d)|(?<=-\d{3}[\dX])\s+(?=\d{4}-)/i;

/**
 * The ISSNs a text spells, as written: itself, or each part of a list of nothing
 * but ISSNs. `undefined` when it holds anything else.
 */
export function issnsIn(text: string): string[] | undefined {
  if (isIssnShaped(text)) return [text.trim()];
  const parts = text.split(ISSN_SEPARATOR).map((part) => part.trim());
  return parts.length > 1 && parts.every(isIssnShaped) ? parts : undefined;
}

function formatValidIssn(first4: string, last4: string): string | undefined {
  const digits = `${first4}${last4}`.toUpperCase();
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(digits[i]) * (8 - i);
  const check = (11 - (sum % 11)) % 11;
  if (digits[7] !== (check === 10 ? 'X' : String(check))) return;
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

/** `NNNN-NNNC` with an uppercase check digit. Rejects a wrong check digit. */
export function normalizeIssn(text: string): string | undefined {
  const parts = issnParts(text);
  return parts?.[1] !== undefined && parts[2] !== undefined
    ? formatValidIssn(parts[1], parts[2])
    : undefined;
}

export interface ExtractedTitleIssns {
  /** Distinct valid-checksum ISSNs found in the title, as `NNNN-NNNC`, capped at `maxIssns`. */
  issns: [string, ...string[]];
  /** Title with matched ISSNs, adjacent labels, empty brackets, and edge separators removed. Absent when empty. */
  title?: string;
}

const SUFFIX_MEDIUM = `${ISSN_MEDIUM}|issn`;
const PAREN_QUALIFIER = `(?:\\((?:${SUFFIX_MEDIUM}|[epol])\\)|\\[(?:${SUFFIX_MEDIUM}|[epol])\\])`;
const PORTAL_PREFIX = /^https?:\/\/portal\.issn\.org\/resource\/issn\//i;
const FOREIGN_URL_OR_DOI = /^(?:https?:\/\/|doi:|(?:dx\.|www\.)?doi\.org\/|10\.\d{4,9}\/)/i;
/** Bounded to at most 60 characters immediately before a candidate ISSN, so matching stays O(1). */
const EXPLICIT_ISSN_BEFORE = new RegExp(
  `(?:^|[^a-z0-9])((?:(?:${EXTRACT_MEDIUM}\\s+|${PAREN_QUALIFIER}\\s*)?(?:[ep]-?)?issns?(?:-[epol])?(?:\\s*:?\\s*${PAREN_QUALIFIER}|(?:\\s+|-)${EXTRACT_MEDIUM})?\\s*[:=-]?\\s*))$`,
  'i',
);
const MEDIUM_BEFORE = new RegExp(
  `(?:^|[^a-z0-9])((?:(?:\\(${EXTRACT_MEDIUM}\\)|\\[${EXTRACT_MEDIUM}\\])\\s*[:=-]?|${EXTRACT_MEDIUM}\\s*[:=])\\s*)$`,
  'i',
);
const MEDIUM_AFTER = new RegExp(
  `^(?:\\s*${PAREN_QUALIFIER}|\\s*,\\s*(?:${SUFFIX_MEDIUM})(?=$|[^a-z0-9])|\\s+(?:${SUFFIX_MEDIUM})(?=$|\\s*[,;/|)\\]]|\\s+and\\b))`,
  'i',
);
const LIST_BETWEEN = /^(?:\s*[,;/|&]\s*|\s+and\s+)$/i;
const LIST_BETWEEN_QUAL = new RegExp(
  `^(?:\\s*[,;/|&]\\s*|\\s+and\\s+)(${SINGLE_LETTER_QUAL}\\s*[:=-]?\\s*)$`,
  'i',
);
const SPAN_JOIN = /^(?:\s*[,;/|:&–—-]\s*|\s+and\s+|\s+)$/i;
/** Bounded to at most 30 characters immediately before an unlabeled candidate, so matching stays O(1). */
const UNAMBIGUOUS_NON_ISSN_PREFIX =
  /(?:^|[^a-z0-9.])(?:isbn(?:-1[03])?|ismn|isni|orcid|oclc|lccn|pmid|pmcid|arxiv|p\.?\s*o\.?\s*box)(?:\s*[:=.#]\s*|\s+)$/i;
const DIALING_AREA =
  '(?:(?:\\+\\d{1,4}(?:[\\s-]\\d{1,4})?\\s*)?\\([+\\d][\\d\\s-]{0,11}\\)(?:\\s*\\d{1,3})?[\\s-]*|\\+\\d{1,4}(?:[\\s-]\\d{1,4})?\\s+)';
const PHONE_UNAMBIGUOUS_PREFIX = new RegExp(
  `(?:^|[^a-z0-9.])(?:tel(?:ephone)?|fax)(?:\\.?\\s+no)?(?:\\s*[:=.#]\\s*|\\s+)(?:${DIALING_AREA}|\\d{1,4}\\s+)?$`,
  'i',
);
const PHONE_WORD_PREFIX = new RegExp(
  `(?:^|[^a-z0-9.])(?:phone|ph|mob(?:ile)?|cell)(?:\\.?\\s+no)?(?:\\s*[:=.#]\\s*(?:${DIALING_AREA}|\\d{1,4}\\s+)?|\\s+${DIALING_AREA})$`,
  'i',
);
const ORDINARY_NON_ISSN_PREFIX =
  /(?:^|[^a-z0-9.])(?:pages?|volume|number|issue|zip|box|ext|pp?|vol|no)\s*[:=.#]\s*$/i;

function hasNonIssnPrefix(before: string): boolean {
  const window = before.length > 30 ? before.slice(-30) : before;
  return (
    UNAMBIGUOUS_NON_ISSN_PREFIX.test(window) ||
    PHONE_UNAMBIGUOUS_PREFIX.test(window) ||
    PHONE_WORD_PREFIX.test(window) ||
    ORDINARY_NON_ISSN_PREFIX.test(window)
  );
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiAlnum(code: number): boolean {
  return isAsciiDigit(code) || isAsciiLetter(code);
}

function isCheckChar(code: number): boolean {
  return isAsciiDigit(code) || code === 88 || code === 120;
}

function isDigits(text: string, start: number, count: number): boolean {
  if (start + count > text.length) return false;
  for (let i = 0; i < count; i++) {
    if (!isAsciiDigit(text.charCodeAt(start + i))) return false;
  }
  return true;
}

function isYearPair(first4: string, last4: string): boolean {
  if (!isAsciiDigit(last4.charCodeAt(3))) return false;
  const first = Number(first4);
  const second = Number(last4);
  return first >= 1000 && second >= first && second <= 2099;
}

function isWordBoundaryBefore(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = text[index - 1];
  return (
    prev === ' ' ||
    prev === '(' ||
    prev === '[' ||
    prev === '{' ||
    prev === '<' ||
    prev === '"' ||
    prev === "'" ||
    prev === ',' ||
    prev === ';' ||
    prev === ':' ||
    prev === '/'
  );
}

function isTokenBreak(ch: string): boolean {
  return (
    ch === ' ' || ch === ')' || ch === ']' || ch === '}' || ch === '>' || ch === '"' || ch === "'"
  );
}

function hasValidRightBoundary(text: string, end: number): boolean {
  if (end >= text.length) return true;
  if (isAsciiAlnum(text.charCodeAt(end))) return false;
  return !(text[end] === '-' && end + 1 < text.length && isAsciiDigit(text.charCodeAt(end + 1)));
}

function matchIssnNumberAt(
  scan: string,
  index: number,
):
  | { end: number; first4: string; hadSpacedDash: boolean; isCompact: boolean; last4: string }
  | undefined {
  if (!isDigits(scan, index, 4)) return;
  let dashPos = index + 4;
  let hadSpacedDash = false;
  if (scan[dashPos] === ' ') {
    hadSpacedDash = true;
    dashPos++;
  }
  if (scan[dashPos] === '-') {
    let secondStart = dashPos + 1;
    if (scan[secondStart] === ' ') {
      hadSpacedDash = true;
      secondStart++;
    }
    if (
      isDigits(scan, secondStart, 3) &&
      secondStart + 3 < scan.length &&
      isCheckChar(scan.charCodeAt(secondStart + 3)) &&
      hasValidRightBoundary(scan, secondStart + 4)
    ) {
      return {
        end: secondStart + 4,
        first4: scan.slice(index, index + 4),
        hadSpacedDash,
        isCompact: false,
        last4: scan.slice(secondStart, secondStart + 4),
      };
    }
  }
  if (
    isDigits(scan, index, 7) &&
    index + 7 < scan.length &&
    isCheckChar(scan.charCodeAt(index + 7)) &&
    hasValidRightBoundary(scan, index + 8)
  ) {
    return {
      end: index + 8,
      first4: scan.slice(index, index + 4),
      hadSpacedDash: false,
      isCompact: true,
      last4: scan.slice(index + 4, index + 8),
    };
  }
  return;
}

function isDashCode(code: number): boolean {
  return (
    code === 45 ||
    code === 0x00ad ||
    (code >= 0x2010 && code <= 0x2015) ||
    code === 0x2212 ||
    code === 0xfe58 ||
    code === 0xfe63 ||
    code === 0xff0d
  );
}

function isSepChar(ch: string, includeDot: boolean): boolean {
  if (ch.length === 0) return false;
  return (
    ch === ' ' ||
    ch === ',' ||
    ch === ';' ||
    ch === ':' ||
    ch === '/' ||
    ch === '|' ||
    isDashCode(ch.charCodeAt(0)) ||
    (includeDot && ch === '.')
  );
}

function trimLeadingSep(text: string, includeDot: boolean): string {
  let start = 0;
  while (start < text.length && isSepChar(text[start] ?? '', includeDot)) start++;
  return text.slice(start);
}

function trimTrailingSep(text: string, includeDot: boolean): string {
  let end = text.length;
  while (end > 0 && isSepChar(text[end - 1] ?? '', includeDot)) end--;
  return text.slice(0, end);
}

function isPurePunctOrSpace(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (!isSepChar(ch, true) && ch !== '&') return false;
  }
  return true;
}

function endsWithSep(text: string): boolean {
  let end = text.length;
  while (end > 0 && text[end - 1] === ' ') end--;
  return end > 0 && isSepChar(text[end - 1] ?? '', false);
}

function startsWithSep(text: string): boolean {
  let start = 0;
  while (start < text.length && text[start] === ' ') start++;
  return start < text.length && isSepChar(text[start] ?? '', false);
}

function endsWithOpener(text: string): boolean {
  let end = text.length;
  while (end > 0 && text[end - 1] === ' ') end--;
  const ch = end > 0 ? text[end - 1] : '';
  return ch === '(' || ch === '[';
}

function startsWithCloser(text: string): boolean {
  let start = 0;
  while (start < text.length && text[start] === ' ') start++;
  const ch = start < text.length ? text[start] : '';
  return ch === ')' || ch === ']';
}

function stripSpans(
  collapsed: string,
  scan: string,
  spans: readonly { end: number; start: number }[],
): string {
  // Merge adjacent spans separated only by list punctuation or "and".
  const merged: { end: number; start: number }[] = [];
  for (const span of spans) {
    const prev = merged.at(-1);
    if (prev && span.start - prev.end <= 20 && SPAN_JOIN.test(scan.slice(prev.end, span.start))) {
      prev.end = span.end;
    } else {
      merged.push({ ...span });
    }
  }

  // Single-pass O(n) stack removing brackets emptied by stripped spans.
  const out: string[] = [];
  const frames: { closer: string; hasContent: boolean; hasRemoval: boolean; outIndex: number }[] =
    [];
  const markRemoval = () => {
    const top = frames.at(-1);
    if (top) top.hasRemoval = true;
    if (out.at(-1) !== '') out.push('');
  };
  let spanIdx = 0;
  let pos = 0;
  while (pos < collapsed.length) {
    const current = merged[spanIdx];
    if (current && pos === current.start) {
      markRemoval();
      pos = current.end;
      spanIdx++;
      continue;
    }
    const ch = collapsed[pos++] ?? '';
    if (ch === '(' || ch === '[') {
      frames.push({
        closer: ch === '(' ? ')' : ']',
        hasContent: false,
        hasRemoval: false,
        outIndex: out.length,
      });
      out.push(ch);
      continue;
    }
    if (ch === ')' || ch === ']') {
      const top = frames.at(-1);
      if (top && top.closer === ch) {
        frames.pop();
        if (top.hasRemoval && !top.hasContent) {
          out.length = top.outIndex;
          markRemoval();
          continue;
        }
        out.push(ch);
        const parent = frames.at(-1);
        if (parent) parent.hasContent = true;
        continue;
      }
    }
    out.push(ch);
    if (!isSepChar(ch, true) && ch !== '&') {
      const top = frames.at(-1);
      if (top) top.hasContent = true;
    }
  }

  // Split `out` into kept text segments separated by removal markers (`''`).
  const segments: string[] = [];
  const buf: string[] = [];
  for (const item of out) {
    if (item === '') {
      segments.push(buf.join(''));
      buf.length = 0;
    } else {
      buf.push(item);
    }
  }
  segments.push(buf.join(''));

  // Collapse adjacent removal markers whose intermediate segment is pure separator text.
  const collapsedSegments: string[] = [segments[0] ?? ''];
  for (let s = 1; s < segments.length; s++) {
    const seg = segments[s] ?? '';
    if (s < segments.length - 1 && (isPurePunctOrSpace(seg) || /^\s+and\s+$/i.test(seg))) {
      continue;
    }
    collapsedSegments.push(seg);
  }

  // Clean edge and boundary separators next to removed spans.
  let lastIdx = collapsedSegments.length - 1;
  if (lastIdx > 0 && collapsedSegments[0] === '') {
    collapsedSegments[1] = trimLeadingSep(collapsedSegments[1] ?? '', true);
  }
  if (lastIdx > 0) {
    const tail = collapsedSegments[lastIdx] ?? '';
    if (tail === '' || isPurePunctOrSpace(tail)) {
      collapsedSegments[lastIdx] = '';
      lastIdx--;
      collapsedSegments[lastIdx] = trimTrailingSep(collapsedSegments[lastIdx] ?? '', false);
    }
  }

  const joined: string[] = [];
  for (let s = 0; s <= lastIdx; s++) {
    let seg = collapsedSegments[s] ?? '';
    if (seg === '') continue;
    const prev = joined.at(-1);
    if (prev !== undefined) {
      if (endsWithOpener(prev)) {
        seg = trimLeadingSep(seg, false);
      } else if (startsWithCloser(seg)) {
        joined[joined.length - 1] = trimTrailingSep(prev, false);
      } else if (endsWithSep(prev) && startsWithSep(seg)) {
        seg = trimLeadingSep(seg, false);
      }
      if (seg === '') continue;
      const updatedPrev = joined.at(-1) ?? '';
      const needsSpace =
        updatedPrev.length > 0 &&
        !updatedPrev.endsWith(' ') &&
        !updatedPrev.endsWith('(') &&
        !updatedPrev.endsWith('[') &&
        !seg.startsWith(' ') &&
        !seg.startsWith(',') &&
        !seg.startsWith(';') &&
        !seg.startsWith(':') &&
        !seg.startsWith('.') &&
        !seg.startsWith(')') &&
        !seg.startsWith(']');
      if (needsSpace) joined.push(' ');
    }
    joined.push(seg);
  }

  return joined.join('').replace(/\s+/g, ' ').trim();
}

/**
 * Extracts up to `maxIssns` distinct valid-checksum ISSNs written inside a
 * journal title, and returns the title with matched ISSNs, adjacent labels,
 * empty brackets, and edge separators removed. Runs in linear time in `text.length`.
 */
export function extractIssnsFromTitle(text: string, maxIssns = 4): ExtractedTitleIssns | undefined {
  if (maxIssns <= 0) return;
  const collapsed = text.trim().replace(/\s+/g, ' ');
  if (collapsed === '') return;
  // Every character in DASHES is a single BMP code unit, so indices align 1-to-1 with `collapsed`.
  const scan = collapsed.replace(DASHES, '-');
  const len = scan.length;

  const extracted: string[] = [];
  const seen = new Set<string>();
  const spans: { end: number; start: number }[] = [];
  const recordMatch = (first4: string, last4: string, start: number, end: number): boolean => {
    const normalized = formatValidIssn(first4, last4);
    if (!normalized) return false;
    if (!seen.has(normalized)) {
      if (extracted.length >= maxIssns) return true;
      seen.add(normalized);
      extracted.push(normalized);
    }
    spans.push({ end, start });
    return true;
  };

  let floor = 0;
  let prevLabeledEnd = -1;
  let i = 0;
  while (i < len) {
    const code = scan.charCodeAt(i);

    if (
      isWordBoundaryBefore(scan, i) &&
      (code === 104 ||
        code === 72 ||
        code === 100 ||
        code === 68 ||
        code === 119 ||
        code === 87 ||
        code === 49)
    ) {
      const portalMatch = PORTAL_PREFIX.exec(scan.slice(i, i + 45));
      if (portalMatch) {
        const numStart = i + portalMatch[0].length;
        const candidate = matchIssnNumberAt(scan, numStart);
        if (candidate) {
          let spanEnd = candidate.end;
          if (scan[spanEnd] === '#') spanEnd++;
          const suffixMatch = MEDIUM_AFTER.exec(scan.slice(spanEnd, spanEnd + 25));
          if (suffixMatch) spanEnd += suffixMatch[0].length;
          recordMatch(candidate.first4, candidate.last4, i, spanEnd);
          prevLabeledEnd = spanEnd;
          floor = spanEnd;
          i = spanEnd;
          continue;
        }
        while (i < len && !isTokenBreak(scan[i] ?? '')) i++;
        continue;
      }
      if (FOREIGN_URL_OR_DOI.test(scan.slice(i, i + 25))) {
        while (i < len && !isTokenBreak(scan[i] ?? '')) i++;
        continue;
      }
    }

    if (!isAsciiDigit(code)) {
      i++;
      continue;
    }

    // Left boundary: skip interior digits and hyphen-chained numbers such as ORCIDs or ISBNs.
    if (
      (i > 0 && isAsciiDigit(scan.charCodeAt(i - 1))) ||
      (i >= 2 && scan[i - 1] === '-' && isAsciiDigit(scan.charCodeAt(i - 2)))
    ) {
      while (i < len && isAsciiDigit(scan.charCodeAt(i))) i++;
      continue;
    }

    const candidate = matchIssnNumberAt(scan, i);
    if (!candidate) {
      while (i < len && isAsciiDigit(scan.charCodeAt(i))) i++;
      continue;
    }

    const beforeStart = Math.max(floor, i - 60);
    const before = scan.slice(beforeStart, i);
    const explicitMatch = EXPLICIT_ISSN_BEFORE.exec(before);
    const mediumMatch = explicitMatch ? null : MEDIUM_BEFORE.exec(before);
    let prefixText = explicitMatch?.[1] ?? mediumMatch?.[1];
    let spanStart = prefixText !== undefined ? i - prefixText.length : i;
    const hasExplicitLabel = explicitMatch !== null;
    let inLabeledList =
      !hasExplicitLabel &&
      prevLabeledEnd !== -1 &&
      spanStart >= prevLabeledEnd &&
      spanStart - prevLabeledEnd <= 40 &&
      LIST_BETWEEN.test(scan.slice(prevLabeledEnd, spanStart));
    if (
      !hasExplicitLabel &&
      !mediumMatch &&
      !inLabeledList &&
      prevLabeledEnd !== -1 &&
      i > prevLabeledEnd &&
      i - prevLabeledEnd <= 40
    ) {
      const qualMatch = LIST_BETWEEN_QUAL.exec(scan.slice(prevLabeledEnd, i));
      if (qualMatch?.[1] !== undefined) {
        prefixText = qualMatch[1];
        spanStart = i - prefixText.length;
        inLabeledList = true;
      }
    }
    const labeled = hasExplicitLabel || inLabeledList;

    // A bare candidate immediately glued to a non-label letter (e.g. A2050-084X) is not an ISSN.
    if (!hasExplicitLabel && i > 0 && isAsciiLetter(scan.charCodeAt(i - 1))) {
      i = candidate.end;
      continue;
    }

    if (
      (candidate.isCompact && !labeled) ||
      (candidate.hadSpacedDash && !labeled) ||
      (!candidate.isCompact && !labeled && isYearPair(candidate.first4, candidate.last4)) ||
      (!labeled && hasNonIssnPrefix(before))
    ) {
      i = candidate.end;
      continue;
    }

    let spanEnd = candidate.end;
    const suffixMatch = MEDIUM_AFTER.exec(scan.slice(spanEnd, spanEnd + 25));
    if (suffixMatch) spanEnd += suffixMatch[0].length;

    if (recordMatch(candidate.first4, candidate.last4, spanStart, spanEnd)) {
      prevLabeledEnd = labeled ? spanEnd : -1;
      floor = spanEnd;
      i = spanEnd;
      continue;
    }

    // Invalid check digit stays untouched in the title; preserve labeled-list state for any following valid ISSN.
    if (labeled) prevLabeledEnd = spanEnd;
    floor = candidate.end;
    i = candidate.end;
  }

  const [first, ...rest] = extracted;
  if (first === undefined) return;

  const remaining = stripSpans(collapsed, scan, spans);
  return titleKey(remaining) !== ''
    ? { issns: [first, ...rest], title: remaining }
    : { issns: [first, ...rest] };
}

/** Each ISSN in the form {@link normalizeIssn} gives, and one it rejects as written. */
export function canonicalIssns(issns: readonly string[]): string[] {
  return issns.map((issn) => normalizeIssn(issn) ?? issn);
}

/** Lowercase DOI without a resolver or `doi:` prefix, the form the index matches. */
export function normalizeDoi(text: string): string | undefined {
  const trimmed = text.trim();
  const bare = trimmed.replace(DOI_PREFIX, '');
  // Only a resolver link percent-encodes; in a bare DOI `%` is part of the name.
  const doi = RESOLVER.test(trimmed) ? decodeOrKeep(bare) : bare;
  return DOI_BODY.test(doi) ? doi.toLowerCase() : undefined;
}

const OPENERS: ReadonlyMap<string, string> = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['>', '<'],
]);

/**
 * The DOIs a text can stand for, likeliest first: without the punctuation, and in
 * a link the query and the closing slash, that came along when it was copied, and
 * then as written, since a DOI can end in any of these itself. `undefined` when
 * it is no DOI either way.
 */
export function readDoi(text: string): readonly [string, ...string[]] | undefined {
  let bare = unwrapped(text);
  if (RESOLVER.test(bare)) {
    bare = unwrapped(bare.replace(/[?#].*$/s, ''));
    while (bare.endsWith('/')) bare = bare.slice(0, -1);
  }
  const [first, ...others] = new Set([bare, text].flatMap((form) => normalizeDoi(form) ?? []));
  return first === undefined ? undefined : [first, ...others];
}

/** Drops quotes, brackets, and stops from both ends. A bracket stays when the text itself opens it. */
function unwrapped(text: string): string {
  const bare = text.trim().replace(/^[([{<"'\u2018\u201c]+/, '');
  // Counted once for each kind of bracket, since text can end in thousands of them.
  const unopened = new Map<string, number>();
  let end = bare.length;
  for (; end > 0; end--) {
    const last = bare.charAt(end - 1);
    const opener = OPENERS.get(last);
    if (opener) {
      const surplus = unopened.get(last) ?? bare.split(last).length - bare.split(opener).length;
      if (surplus <= 0) break;
      unopened.set(last, surplus - 1);
    } else if (!/[.,;:"'\u2019\u201d]/.test(last)) {
      break;
    }
  }
  return bare.slice(0, end);
}

/** A stray `%` is legal in a DOI but makes `decodeURIComponent` throw, so such text is kept as sent. */
function decodeOrKeep(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** `dddd-dddd-dddd-dddC` without the `orcid.org` prefix. Rejects a wrong check digit. */
export function normalizeOrcid(text: string): string | undefined {
  const parts = text
    .trim()
    .replace(DASHES, '-')
    .replace(ORCID_PREFIX, '')
    .replace(/\/$/, '')
    .match(ORCID_BODY);
  if (!parts) return;
  const digits = parts.slice(1).join('').toUpperCase();
  let total = 0;
  for (const digit of digits.slice(0, 15)) total = (total + Number(digit)) * 2;
  const check = (12 - (total % 11)) % 11;
  if (digits[15] !== (check === 10 ? 'X' : String(check))) return;
  return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}-${digits.slice(12)}`;
}
