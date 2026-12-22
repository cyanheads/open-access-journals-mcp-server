/**
 * @fileoverview ISSN, DOI, and ORCID iD normalization. Each function returns the
 * canonical form, or `undefined` when the text isn't a valid identifier.
 * @module services/journals/identifiers
 */

const DASHES = /[\u00ad\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g;
const ISSN_PREFIX = /^(?:[ep]-?)?issn(?:-l)?\s*:?\s*/i;
const ISSN_BODY = /^(\d{4})\s*-?\s*(\d{3}[\dXx])$/;
const DOI_PREFIX = /^(?:doi\s*:\s*|(?:https?:\/\/)?(?:dx\.|www\.)?doi\.org\/)/i;
const DOI_BODY = /^10\.\d{4,9}\/\S+$/;
const ORCID_PREFIX = /^(?:orcid\s*:\s*)?(?:(?:https?:\/\/)?(?:www\.)?orcid\.org\/)?/i;
const ORCID_BODY = /^(\d{4})-?(\d{4})-?(\d{4})-?(\d{3}[\dXx])$/;

function issnParts(text: string): RegExpMatchArray | null {
  return text.trim().replace(DASHES, '-').replace(ISSN_PREFIX, '').trim().match(ISSN_BODY);
}

/** Whether the text is laid out as an ISSN, whatever its check digit says. */
export function isIssnShaped(text: string): boolean {
  return issnParts(text) !== null;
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

/** Lowercase DOI without a resolver or `doi:` prefix, the form the index matches. */
export function normalizeDoi(text: string): string | undefined {
  const trimmed = text.trim();
  const bare = trimmed.replace(DOI_PREFIX, '');
  // Only a resolver link percent-encodes; in a bare DOI `%` is part of the name.
  const doi = /doi\.org\//i.test(trimmed) ? decodeOrKeep(bare) : bare;
  return DOI_BODY.test(doi) ? doi.toLowerCase() : undefined;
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
