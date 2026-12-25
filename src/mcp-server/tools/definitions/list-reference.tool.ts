/**
 * @fileoverview `oajournals_list_reference`: the values the other tools accept
 * or return, what they mean, and how current each source is.
 * @module mcp-server/tools/definitions/list-reference
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { callDeadline } from '@/services/http/deadline.js';
import { isSearchable } from '@/services/index-api/query-text.js';
import { getClock, getFileStore } from '@/services/init-services.js';
import { foldText } from '@/services/journals/title-key.js';
import {
  entriesContaining,
  NO_COUNTS,
  NOT_LOADED,
  REFERENCE_TOPICS,
  readTopic,
} from '@/services/reference/topics.js';
import { countLimit } from './_counts.js';
import { decodeCursor, encodeCursor, inputHash } from './_cursor.js';
import { writeNotice } from './_notices.js';
import { blankAsUnset } from './_schemas.js';
import { nextPage, recorded } from './_text.js';

const NAME = 'oajournals_list_reference';

const limit = countLimit({ cap: 1_000, default: 50 });

/** `k` entries are behind this page, in edition `d` of the list. */
const positionSchema = z.strictObject({ k: z.int().min(1), d: z.string() });

export const listReferenceTool = tool(NAME, {
  title: 'List journal reference values',
  description:
    'List the values the other oajournals tools accept or return: subjects with their Library of Congress codes, countries, languages, licenses, and peer-review types, each with its number of listed journals; what each journal status means; the reasons the Directory of Open Access Journals (DOAJ) gives for withdrawals; and how current each source is and what it cannot show.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    topic: blankAsUnset(z.enum(REFERENCE_TOPICS)).describe(
      'What to list. subjects, countries, languages, licenses, and review_types: values for the filters of the same kind. statuses: what each result of oajournals_check_journals means. withdrawal_reasons: the reasons in the withdrawal log. coverage: the state, date, size, and limits of each source.',
    ),
    contains: blankAsUnset(z.string().max(500).optional()).describe(
      'Keep only entries that hold every one of these words in their value, code, parent, or description. Part of a word counts, and case, accents, and punctuation are ignored. Any other name the filter takes finds its entry too, such as Turkey for Türkiye.',
    ),
    limit: limit.schema.describe('Most entries to return.'),
    cursor: blankAsUnset(z.string().optional()).describe(
      'next_cursor of the previous page, sent with the same topic and contains.',
    ),
  }),

  output: z.object({
    entries: z
      .array(
        z
          .object({
            value: z
              .string()
              .describe('The value as the tools accept or return it, or the name of a source.'),
            code: z
              .string()
              .optional()
              .describe(
                'Code accepted in place of the value: Library of Congress for a subject, two letters for a country or language. Absent for other topics, and for a subject DOAJ gives no code.',
              ),
            parent: z
              .string()
              .optional()
              .describe('Full path of the subject one level up. Absent at the top level.'),
            journals: z
              .number()
              .optional()
              .describe(
                'Listed journals with this value, narrower subjects included. For a withdrawal reason, log entries that give it. Absent for statuses and coverage, and while the journal file has not loaded.',
              ),
            description: z
              .string()
              .optional()
              .describe('What a status means, or the state and limits of a source.'),
          })
          .describe('One value.'),
      )
      .describe('Subjects by path, countries and languages by name, reasons by frequency.'),
    notes: z.array(z.string()).describe('How to use the values and read the counts.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
  }),

  enrichment: {
    total: z.number().describe('Entries that match, on all pages.'),
    counts_as_of: z
      .string()
      .describe(
        `Date of the file behind the counts, YYYY-MM-DD. "${NOT_LOADED}" when it could not be read, and "${NO_COUNTS}" for statuses and coverage.`,
      ),
    notice: z.string().optional().describe('What is particular to this answer.'),
  },
  enrichmentTrailer: {
    total: { label: 'Total' },
    counts_as_of: { label: 'Counts as of' },
  },

  errors: [
    {
      reason: 'files_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The file behind subjects or withdrawal_reasons has never loaded.',
      retryable: true,
      recovery:
        "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.",
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'contains holds no letter or digit.',
      retryable: false,
      recovery: 'Give at least one letter or digit in contains, or leave it out for the full list.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed, belongs to other inputs, or its list has since changed.',
      retryable: false,
      recovery:
        'Repeat the call with exactly the inputs that returned the cursor, or drop cursor to start from the first page.',
    },
  ],

  async handler(input, ctx) {
    const { contains, cursor, topic } = input;
    if (contains !== undefined && !isSearchable(foldText(contains))) {
      throw ctx.fail(
        'invalid_query',
        `contains "${contains}" holds no letter or digit to search for.`,
      );
    }
    const page = limit.apply(input.limit, { input: 'limit', tool: NAME }, ctx);
    const hash = inputHash(NAME, input);
    const from = cursor
      ? decodeCursor(cursor, { hash, position: positionSchema }).position
      : undefined;

    const deadline = callDeadline(ctx, getClock());
    const read = await readTopic(topic, getFileStore(), ctx.signal, deadline.remainingMs());
    if (!read.loaded) {
      throw ctx.fail(
        'files_unavailable',
        read.reason === 'loading'
          ? `The ${read.file} is still loading.`
          : `The ${read.file} has not loaded. ${read.failure?.message ?? ''}`.trimEnd(),
      );
    }

    const { countsAsOf, edition, entries, notes } = read.list;
    if (from && from.d !== edition) {
      throw ctx.fail('invalid_cursor', 'The list has changed since this cursor was returned.');
    }
    const matches = contains === undefined ? entries : entriesContaining(topic, entries, contains);
    const start = from?.k ?? 0;
    const end = start + page.count;

    ctx.enrich({ total: matches.length, counts_as_of: countsAsOf });
    writeNotice(ctx, [
      page.notice,
      countsAsOf === NOT_LOADED &&
        'Journal counts are missing, because the journal file has not loaded. Call again in a minute.',
      matches.length === 0 &&
        `Nothing in ${topic} contains those words. Call again with a shorter contains, or without it for the full list.`,
    ]);

    ctx.log.info('Listed reference values', { topic, total: matches.length });
    return {
      entries: matches.slice(start, end),
      notes: [...notes],
      ...(end < matches.length && {
        next_cursor: encodeCursor({
          hash,
          position: { k: end, d: edition },
          total: matches.length,
        }),
      }),
    };
  },

  format: ({ entries, next_cursor, notes }) => {
    const coded = entries.some((entry) => entry.code !== undefined);
    const lines = entries.map(({ code, description, journals, parent, value }) => {
      const facts = [
        `**${recorded(value)}**`,
        ...(coded ? [`code ${recorded(code)}`] : []),
        ...(parent === undefined ? [] : [`under ${recorded(parent)}`]),
        ...(journals === undefined ? [] : [`journals ${recorded(journals)}`]),
      ].join(' · ');
      return description === undefined ? `- ${facts}` : `- ${facts}: ${recorded(description)}`;
    });
    const text = [
      ...(lines.length > 0 ? lines : ['No entries.']),
      '',
      '**Notes**',
      '',
      ...notes.map((note) => `- ${recorded(note)}`),
      ...nextPage(next_cursor),
    ];
    return [{ type: 'text', text: text.join('\n') }];
  },
});
