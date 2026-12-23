/**
 * @fileoverview ISSN, DOI, and ORCID iD normalization. Each function returns the
 * canonical form, or `undefined` when the text isn't a valid identifier.
 * @module services/journals/identifiers
 */

const DASHES = /[\u00ad\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g;
/** The names of the two kinds of ISSN, as reference lists and publishers write them. */
const ISSN_MEDIUM = '(?:online|print|electronic|web|linking|[ep]-?issn|issn-l)';
const ISSN_PREFIX = new RegExp(
  `^(?:https?://portal\\.issn\\.org/resource/issn/|(?:${ISSN_MEDIUM}\\s*)?(?:issn(?:-l)?)?\\s*(?:[([]${ISSN_MEDIUM}[)\\]])?\\s*:?\\s*)`,
  'i',
);
const ISSN_SUFFIX = new RegExp(`(?:\\s*[([]?${ISSN_MEDIUM}[)\\]]?|#)$`, 'i');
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

/** `NNNN-NNNC` with an uppercase check digit. Rejects a wrong check digit. */
export function normalizeIssn(text: string): string | undefined {
  const parts = issnParts(text);
  if (!parts) return;
  const digits = `${parts[1]}${parts[2]}`.toUpperCase();
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += Number(digits[i]) * (8 - i);
  const check = (11 - (sum % 11)) % 11;
  if (digits[7] !== (check === 10 ? 'X' : String(check))) return;
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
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
