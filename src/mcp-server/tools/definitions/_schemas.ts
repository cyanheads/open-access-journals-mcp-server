/**
 * @fileoverview Input-schema helpers shared by the tools, and the policy-filter
 * inputs. Each helper accepts what form clients and models send in place of the
 * advertised type: a blank for an unset field, `"25"` for 25, a lone string for
 * a list.
 * @module mcp-server/tools/definitions/_schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { FEES, type PolicyFilterInput } from '@/services/journals/filters.js';
import {
  findLicense,
  findReviewType,
  LICENSES,
  MAX_LIST_VALUES,
  REVIEW_TYPES,
  resolveList,
} from '@/services/journals/vocabulary.js';

/** Well past the longest publisher name (234 characters) and subject path (204). */
const MAX_NAME_CHARS = 500;

function trimmed(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() || undefined : value;
}

/**
 * Trims a string and reads a blank one as unset, so `schema` needs its own
 * `.optional()` or `.default()`. For a number or boolean use {@link numberInput}
 * or {@link booleanInput}: behind a preprocess step the framework no longer
 * repairs `"25"` or `"true"`.
 */
export function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess(trimmed, schema);
}

/** {@link blankAsUnset} for a number, which may arrive as the text that spells it. */
export function numberInput<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => {
    const text = trimmed(value);
    // Only text that prints back the same, so "01" and "1e3" stay rejected.
    return typeof text === 'string' && String(Number(text)) === text ? Number(text) : text;
  }, schema);
}

/** An optional boolean, which may arrive as `"true"` or `"false"`. */
export function booleanInput() {
  return z.preprocess((value) => {
    const text = trimmed(value);
    return text === 'true' ? true : text === 'false' ? false : text;
  }, z.boolean().optional());
}

/**
 * Trims entries and drops blank ones, and reads a list left empty as unset. A
 * lone string is a list of one, or the list it spells as JSON.
 */
function asList(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = value.trim();
    return asList((text.startsWith('[') && parsedArray(text)) || [text]);
  }
  if (!Array.isArray(value)) return value;
  const entries = value.map(trimmed).filter((entry) => entry !== undefined);
  return entries.length > 0 ? entries : undefined;
}

function parsedArray(text: string): unknown[] | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    // A name can start with a bracket, so text that isn't JSON is a value as it stands.
    return;
  }
}

/** Wraps an array schema, which needs its own `.optional()` when the list may be left out. */
export function listInput<T extends z.ZodType>(schema: T) {
  return z.preprocess(asList, schema);
}

/** For `namesInput` where one string may hold a whole comma-separated list. */
export const MAX_LIST_CHARS = MAX_LIST_VALUES * MAX_NAME_CHARS;

/** An optional list of names, at most 50. */
export function namesInput(maxChars = MAX_NAME_CHARS) {
  return listInput(z.array(z.string().max(maxChars)).max(MAX_LIST_VALUES).optional());
}

/**
 * An optional list from a fixed set. Known spellings become the listed value
 * first, and one that isn't known is left for the enum to reject.
 */
function vocabularyInput<const T extends readonly [string, ...string[]]>(
  values: T,
  find: (spelling: string) => T[number] | undefined,
) {
  return z.preprocess((value) => {
    const list = asList(value);
    if (!Array.isArray(list) || !list.every((entry) => typeof entry === 'string')) return list;
    const { missed, resolved } = resolveList(list, find);
    return [...resolved, ...missed];
  }, z.array(z.enum(values)).max(MAX_LIST_VALUES).optional());
}

/** The policy filters `search_journals`, `find_venues`, and `summarize_journals` share. */
export const policyFilterShape = {
  fees: blankAsUnset(z.enum(FEES).optional()).describe(
    'What authors pay. none: no charge of any kind. no_apc: no article processing charge (APC), though the journal may charge something else, such as a submission fee. apc: the journal charges an APC.',
  ),
  max_apc: numberInput(z.number().min(0).optional()).describe(
    'The most an author would pay as an APC, in apc_currency. Keeps journals with no APC as well as those at or under this price; add fees apc for charging journals only. A journal that quotes no price in that currency is left out, because prices are not converted.',
  ),
  apc_currency: z
    .preprocess(
      (value) => {
        const text = trimmed(value);
        return typeof text === 'string' ? text.toUpperCase() : text;
      },
      z
        .string()
        .regex(/^[A-Za-z]{3}$/, 'Expected a three-letter currency code such as EUR.')
        .default('USD'),
    )
    .describe(
      'Three-letter code of the currency for max_apc and for median APCs, such as EUR, GBP, or IDR. It filters nothing by itself. Most journals quote USD, EUR, or GBP.',
    ),
  subject: namesInput(MAX_LIST_CHARS).describe(
    'Subjects, any of which may match, narrower subjects included. Each is a term such as Surgery, a path such as Medicine: Surgery, or a Library of Congress code such as R or QA1-939. oajournals_list_reference topic subjects lists them.',
  ),
  country: namesInput(MAX_LIST_CHARS).describe(
    "Countries of the journal's publisher, any of which may match, as two- or three-letter ISO 3166-1 codes such as BR or BRA, dotted initialisms such as U.S.A. or U.K., or English names and common aliases.",
  ),
  language: namesInput(MAX_LIST_CHARS).describe(
    'Languages the journal accepts manuscripts in, any of which may match, as two- or three-letter codes such as es or por, English names, or regional/script tags such as pt-BR or zh-Hans (a region tag matches the language, not the publisher country).',
  ),
  license: vocabularyInput(LICENSES, findLicense).describe(
    'Licenses the journal publishes under, any of which may match. Many journals offer several.',
  ),
  review_process: vocabularyInput(REVIEW_TYPES, findReviewType).describe(
    'Peer-review types, any of which may match. Double anonymous is also called double-blind.',
  ),
  max_weeks: numberInput(
    z.number().min(1).multipleOf(1, 'Expected a whole number.').optional(),
  ).describe('The most weeks from submission to publication, by the average the journal reports.'),
  author_keeps_copyright: booleanInput().describe(
    'true: authors keep copyright without restrictions. false: they do not.',
  ),
  preserved: booleanInput().describe(
    'true: the journal deposits its content in a long-term archive or national library. false: it reports none.',
  ),
  waiver: booleanInput().describe(
    'true: the journal has a fee-waiver policy, for example for authors from low-income countries. false: it has none.',
  ),
  publisher: namesInput().describe(
    'Publisher names, any of which may match. Each is a phrase found anywhere in the name: words in order, any case, so University Press finds every publisher with those words together. & and "and" find each other.',
  ),
  institution: namesInput().describe(
    'Society or institution names recorded on the journal, any of which may match. Each is a phrase found anywhere in the name: words in order, any case, and accents count (Universidade de São Paulo differs from Universidade de Sao Paulo). Either apostrophe finds both, and so do & and "and".',
  ),
  added_since: blankAsUnset(z.iso.date().optional()).describe(
    'Earliest date the journal was added to DOAJ, as YYYY-MM-DD. Can miss a journal that came back after a withdrawal, which can keep its first date.',
  ),
} satisfies { [Name in keyof PolicyFilterInput]-?: z.ZodType<PolicyFilterInput[Name]> };
