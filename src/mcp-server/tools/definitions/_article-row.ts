/**
 * @fileoverview The article row that a search and a DOI lookup return: its
 * output schema and Markdown. The rows themselves come from `toArticleRow`.
 * @module mcp-server/tools/definitions/_article-row
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type ArticleRow, LISTED_AUTHORS } from '@/services/index-api/mappers.js';
import {
  addressLink,
  blockquote,
  NOT_RECORDED,
  nestedField,
  recorded,
  recordedList,
} from './_text.js';

const authorDetailSchema = z
  .object({
    name: z
      .string()
      .optional()
      .describe('Name in the form the publisher gave it. Absent when the record has none.'),
    orcid: z
      .string()
      .optional()
      .describe('ORCID iD without its URL prefix. Absent when the record has none.'),
    affiliation_numbers: z
      .array(z.number().int().positive())
      .optional()
      .describe(
        '1-based numbers into the article affiliations list. Absent when the record has none.',
      ),
  })
  .describe('One author.');

export const articleRowSchema = z.object({
  title: z
    .string()
    .optional()
    .describe(
      'Article title as plain text. A power of a number reads 10^5, other superscripts stay in line, as in m2, a MathML formula reads x^2 or 1/4, and a formula deposited as an image reads [image]. Absent on a few records.',
    ),
  year: z.number().optional().describe('Publication year. Absent when none can be read.'),
  month: z
    .number()
    .optional()
    .describe('Publication month, 1 to 12. Absent when none can be read.'),
  author_count: z.number().describe('Authors on the record.'),
  authors: z
    .array(z.string())
    .describe(
      `Names of the first ${LISTED_AUTHORS} authors, in the form the publisher gave them. include authors returns all of them.`,
    ),
  affiliations: z
    .array(z.string())
    .optional()
    .describe(
      'Distinct author affiliations in order of first appearance, numbered from 1 for author_details.affiliation_numbers. Absent unless include has authors and at least one author has an affiliation.',
    ),
  author_details: z
    .array(authorDetailSchema)
    .optional()
    .describe('Every author, in order. Absent unless include has authors.'),
  matched_authors: z
    .array(z.string())
    .optional()
    .describe(
      'Authors who meet every one of author, orcid, and affiliation that was given, by name, or by ORCID iD when the record has no name. Empty when no single author does, because the matches are spread over several people. Absent when none of the three was given.',
    ),
  journal: z
    .object({
      title: z.string().optional().describe('Journal title. Absent when the record has none.'),
      issns: z
        .array(z.string())
        .describe("The journal's ISSNs, for oajournals_check_journals. Empty when it has none."),
      publisher: z.string().optional().describe('Publisher. Absent when the record has none.'),
      volume: z.string().optional().describe('Volume. Absent when the record has none.'),
      issue: z.string().optional().describe('Issue. Absent when the record has none.'),
      pages: z
        .string()
        .optional()
        .describe('Pages, or the first one alone. Absent when the record has none.'),
    })
    .describe('Where the article appeared.'),
  doi: z
    .string()
    .optional()
    .describe(
      'DOI in lowercase, without a resolver prefix. In a lookup, the one asked for. Absent when the record has none.',
    ),
  full_text: z
    .array(
      z
        .object({
          url: z.string().describe('Address of the full text.'),
          content_type: z
            .string()
            .optional()
            .describe('Format as deposited, such as PDF or HTML. Absent when not stated.'),
        })
        .describe('One link.'),
    )
    .describe('Links to the free full text. Empty when the record has none.'),
  added_on: z
    .string()
    .describe(
      'Date the article was first added to DOAJ, as YYYY-MM-DD in UTC. An article whose record was changed, or that came back with its journal after a withdrawal, keeps its first date.',
    ),
  record_url: z.string().describe("The article's page on doaj.org, to cite as the source."),
  abstract: z
    .string()
    .optional()
    .describe(
      'Abstract as plain text, its paragraphs on lines of their own. A power of a number reads 10^5, other superscripts stay in line, as in m2, a MathML formula reads x^2 or 1/4, and a formula deposited as an image reads [image]. Absent unless include has abstract, or when the record has none.',
    ),
  keywords: z
    .array(z.string())
    .optional()
    .describe('Keywords. Absent unless include has keywords, or when the record has none.'),
} satisfies Record<keyof ArticleRow, z.ZodType>);

type ArticleRowOutput = z.infer<typeof articleRowSchema>;

/** A list item for the article, with its fields as nested items. */
export function articleRowLines(row: ArticleRowOutput): string[] {
  const { author_details: details, full_text: links, journal, matched_authors: matched } = row;
  return [
    `- **${recorded(row.title)}**`,
    nestedField('Published', `year ${recorded(row.year)}, month ${recorded(row.month)}`),
    nestedField(`Authors, ${row.author_count} in all`, recordedList(row.authors)),
    ...(matched === undefined
      ? []
      : [
          nestedField(
            'Matched authors',
            matched.length > 0 ? recordedList(matched) : 'no single author',
          ),
        ]),
    nestedField(
      'Journal',
      [
        recorded(journal.title),
        `ISSN ${recordedList(journal.issns)}`,
        `publisher ${recorded(journal.publisher)}`,
        `volume ${recorded(journal.volume)}`,
        `issue ${recorded(journal.issue)}`,
        `pages ${recorded(journal.pages)}`,
      ].join(' · '),
    ),
    nestedField('DOI', recorded(row.doi)),
    nestedField(
      'Full text',
      links
        .map(({ content_type, url }) =>
          content_type === undefined
            ? addressLink(url)
            : `${addressLink(url)} (${recorded(content_type)})`,
        )
        .join(', ') || NOT_RECORDED,
    ),
    nestedField('Added on', recorded(row.added_on)),
    nestedField('DOAJ record', addressLink(row.record_url)),
    ...(row.keywords === undefined ? [] : [nestedField('Keywords', recordedList(row.keywords))]),
    ...(row.affiliations === undefined ? [] : affiliationLines(row.affiliations)),
    ...(details === undefined ? [] : detailLines(details)),
    ...(row.abstract === undefined ? [] : ['  - **Abstract:**', ...nestedQuote(row.abstract)]),
  ];
}

function affiliationLines(affiliations: readonly string[]): string[] {
  if (affiliations.length === 0) return [nestedField('Affiliations', NOT_RECORDED)];
  return [
    '  - **Affiliations:**',
    ...affiliations.map((affiliation, index) => `    ${index + 1}. ${recorded(affiliation)}`),
  ];
}

function detailLines(details: NonNullable<ArticleRowOutput['author_details']>): string[] {
  if (details.length === 0) return [nestedField('Author details', NOT_RECORDED)];
  return [
    '  - **Author details:**',
    ...details.map(
      ({ affiliation_numbers: numbers, name, orcid }) =>
        `    - ${recorded(name)} · ORCID iD ${recorded(orcid)} · affiliations: ${numbers?.length ? numbers.join(', ') : NOT_RECORDED}`,
    ),
  ];
}

function nestedQuote(text: string): string[] {
  return blockquote(text)
    .split('\n')
    .map((line) => `    ${line}`);
}
