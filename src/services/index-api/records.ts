/**
 * @fileoverview Schemas for what the live index returns. Each one is an
 * allow-list: a field not named here is dropped, contact details included.
 * Deposited text often has white space around it, which is dropped, and a blank
 * string is read as absent. Only what identifies a record is required, so
 * one sparse record doesn't fail the page it is on.
 * @module services/index-api/records
 */

import { z } from '@cyanheads/mcp-ts-core';

const filled = z.string().trim().min(1);

const text = z
  .string()
  .transform((value) => value.trim() || undefined)
  .optional();

const texts = z
  .array(z.string().trim())
  .default([])
  .transform((values) => values.filter(Boolean));

const optionalTexts = texts.transform((values) => (values.length > 0 ? values : undefined));

const flag = z.boolean().optional();

/** Record IDs and creation times are written back into later queries, so their shape is fixed. */
const recordId = z.string().regex(/^[0-9a-f]{32}$/);
const instant = z.iso.datetime();

/** The answer to any search, before its records are read. */
export const SearchEnvelopeSchema = z.object({
  total: z.number().int().nonnegative(),
  results: z.array(z.unknown()),
});

export const JournalRecordSchema = z.object({
  id: recordId,
  created_date: instant,
  admin: z.object({ last_full_review: text }).optional(),
  bibjson: z.object({
    title: filled,
    alternative_title: text,
    pissn: text,
    eissn: text,
    publisher: z.object({ name: text, country: text }).optional(),
    institution: z.object({ name: text, country: text }).optional(),
    language: texts,
    subject: z.array(z.object({ term: text })).default([]),
    keywords: texts,
    license: z.array(z.object({ type: text })).default([]),
    apc: z
      .object({
        has_apc: flag,
        max: z.array(z.object({ price: z.number().optional(), currency: text })).default([]),
        url: text,
      })
      .optional(),
    other_charges: z.object({ has_other_charges: flag, url: text }).optional(),
    waiver: z.object({ has_waiver: flag, url: text }).optional(),
    editorial: z.object({ review_process: texts, review_url: text, board_url: text }).optional(),
    publication_time_weeks: z.number().optional(),
    copyright: z.object({ author_retains: flag, url: text }).optional(),
    preservation: z
      .object({
        has_preservation: flag,
        service: optionalTexts,
        national_library: optionalTexts,
        url: text,
      })
      .optional(),
    plagiarism: z.object({ detection: flag, url: text }).optional(),
    deposit_policy: z.object({ has_policy: flag, service: optionalTexts, url: text }).optional(),
    pid_scheme: z.object({ has_pid_scheme: flag, scheme: optionalTexts }).optional(),
    article: z.object({ license_display: optionalTexts }).optional(),
    oa_start: z.number().int().optional(),
    ref: z
      .object({
        journal: text,
        aims_scope: text,
        author_instructions: text,
        license_terms: text,
        oa_statement: text,
      })
      .optional(),
    labels: optionalTexts,
    replaces: optionalTexts,
    is_replaced_by: optionalTexts,
    discontinued_date: text,
  }),
});

export type JournalRecord = z.infer<typeof JournalRecordSchema>;

export const ArticleRecordSchema = z.object({
  id: recordId,
  created_date: instant,
  bibjson: z.object({
    title: text,
    abstract: text,
    keywords: optionalTexts,
    year: text,
    month: text,
    start_page: text,
    end_page: text,
    author: z
      .array(z.object({ name: text, orcid_id: text, affiliations: optionalTexts }))
      .transform((authors) =>
        authors.filter((author) => author.name ?? author.orcid_id ?? author.affiliations),
      )
      .default([]),
    identifier: z.array(z.object({ type: text, id: text })).default([]),
    journal: z
      .object({ title: text, issns: texts, publisher: text, volume: text, number: text })
      .prefault({}),
    link: z.array(z.object({ type: text, url: text, content_type: text })).default([]),
  }),
});

export type ArticleRecord = z.infer<typeof ArticleRecordSchema>;
export type ArticleAuthor = ArticleRecord['bibjson']['author'][number];
