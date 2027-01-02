/**
 * @fileoverview `oajournals_summarize_journals`: counts, fee shares, and medians
 * for listed journals, grouped by one or two of their fields.
 * @module mcp-server/tools/definitions/summarize-journals
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { parentOf } from '@/services/files/subject-path.js';
import { callDeadline } from '@/services/http/deadline.js';
import { getClock, getFileStore } from '@/services/init-services.js';
import { resolvePolicyFilters } from '@/services/journals/filters.js';
import {
  DIMENSIONS,
  type Dimension,
  GROUP_ORDERS,
  type GroupOrder,
  MULTI_VALUED,
  NO_VALUE,
  summarizeJournals,
} from '@/services/journals/summary.js';
import { appliedFiltersSchema, appliedFiltersText } from './_applied-filters.js';
import { countLimit } from './_counts.js';
import { decodeCursor, encodeCursor, inputHash } from './_cursor.js';
import { writeNotice } from './_notices.js';
import { blankAsUnset, listInput, policyFilterShape } from './_schemas.js';
import { labeled, nextPage, recorded } from './_text.js';

const NAME = 'oajournals_summarize_journals';

const limit = countLimit({ cap: 5_000, default: 25 });

/** `k` groups are behind this page, of the journal file dated `d`. */
const positionSchema = z.strictObject({ k: z.int().min(1), d: z.string() });

const ORDER_TEXT: Record<GroupOrder, string> = {
  journals: 'Most journals first; equal groups by value.',
  no_fee_share:
    'Highest share of journals that charge authors nothing first; equal shares by number of journals.',
};

/** How each dimension with several values per journal reads in the counting rule. */
const PLURALS: Partial<Record<Dimension, string>> = {
  subject: 'subjects',
  license: 'licenses',
  review_process: 'peer-review types',
  language: 'languages',
  currency: 'currencies',
};

const figuresShape = {
  journals: z.number().describe('Journals counted.'),
  no_fees: z.number().describe('Journals that charge authors nothing of any kind.'),
  apc: z.number().describe('Journals that charge an article processing charge (APC).'),
  other_fees_only: z
    .number()
    .describe('Journals with no APC that charge something else, such as a submission fee.'),
  fees_not_recorded: z
    .number()
    .optional()
    .describe('Journals whose fees are not on record. Absent when there are none.'),
  no_fee_share: z
    .number()
    .optional()
    .describe(
      'no_fees as a share of the journals whose fees are recorded, from 0 to 1. Absent when none are.',
    ),
  median_weeks: z
    .number()
    .optional()
    .describe(
      'Median of the average weeks from submission to publication that journals report. Absent when none does.',
    ),
  median_apc: z
    .number()
    .optional()
    .describe(
      "Median of the highest APC each journal quotes, in apc_currency, or for a group made by currency in that group's own. Absent when none quotes one.",
    ),
  apc_journals: z.number().describe('Journals median_apc is taken over.'),
};

type Figures = z.infer<z.ZodObject<typeof figuresShape>>;

const DIMENSION_NOTES: Record<Dimension, string> = {
  country: "Publisher's country",
  subject:
    'Top-level subject area, or, with a subject filter, the full path of a subject directly under one of those given',
  license: 'License',
  review_process: 'Peer-review type',
  language: 'Language manuscripts are accepted in',
  publisher: 'Publisher',
  fees: `none, other_fees_only, or apc, or ${NO_VALUE}`,
  currency: 'Currency an APC is quoted in',
  year_added: 'Year DOAJ added the journal',
};

function dimensionValue(dimension: Dimension) {
  return z
    .string()
    .optional()
    .describe(`${DIMENSION_NOTES[dimension]}. Absent when not grouped by ${dimension}.`);
}

export const summarizeJournalsTool = tool(NAME, {
  title: 'Count and compare journals',
  description:
    "Count and compare journals listed in the Directory of Open Access Journals (DOAJ) by one or two of country, subject, license, review process, language, publisher, fees, APC currency, and year added. Each group gives its number of journals, how many charge authors nothing, how many charge an APC, and median weeks to publication and median APC. Group by currency to see fee levels in each currency journals quote. Figures are computed by this server from DOAJ's journal file, which can be a month old.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    group_by: listInput(
      z
        .array(z.enum(DIMENSIONS))
        .min(1)
        .max(2)
        .refine((names) => new Set(names).size === names.length, 'Give two different fields.'),
    ).describe(
      'One or two different fields to group by. subject gives the 20 top-level areas, or, with a subject filter, the subjects directly under those given.',
    ),
    ...policyFilterShape,
    sort: blankAsUnset(z.enum(GROUP_ORDERS).default('journals')).describe(
      'journals: largest groups first. no_fee_share: groups where most journals charge authors nothing first.',
    ),
    limit: limit.schema.describe('Most groups to return.'),
    cursor: blankAsUnset(z.string().optional()).describe(
      'next_cursor of the previous page, sent with the same inputs. limit may change.',
    ),
  }),

  output: z.object({
    groups: z
      .array(
        z
          .object({
            values: z
              .object({
                country: dimensionValue('country'),
                subject: dimensionValue('subject'),
                license: dimensionValue('license'),
                review_process: dimensionValue('review_process'),
                language: dimensionValue('language'),
                publisher: dimensionValue('publisher'),
                fees: dimensionValue('fees'),
                currency: dimensionValue('currency'),
                year_added: dimensionValue('year_added'),
              } satisfies Record<Dimension, z.ZodType>)
              .describe(
                `What the group's journals share. "${NO_VALUE}" stands for journals without the value.`,
              ),
            ...figuresShape,
          })
          .describe('One group.'),
      )
      .describe('Groups in the order order_applied states. Empty when no journal fits.'),
    overall: z
      .object(figuresShape)
      .describe('The same figures for every journal that fits the filters, each counted once.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
  }),

  enrichment: {
    total: z.number().describe('Groups, on all pages.'),
    snapshot_date: z
      .string()
      .describe('Date of the journal file the figures come from, YYYY-MM-DD.'),
    apc_currency: z
      .string()
      .describe(
        'Currency of median_apc in overall, and in the groups unless they are made by currency.',
      ),
    filters_applied: appliedFiltersSchema,
    order_applied: z.string().describe('Order of the groups.'),
    counting_rule: z.string().describe('How to add the groups up.'),
    notice: z.string().optional().describe('What is particular to this answer.'),
  },
  enrichmentTrailer: {
    total: { label: 'Groups in total' },
    snapshot_date: { label: 'Journal file dated' },
    apc_currency: { label: 'APC currency' },
    filters_applied: { render: appliedFiltersText },
    order_applied: { render: (text) => labeled('Order', recorded(text)) },
    counting_rule: { render: (text) => labeled('Counting', recorded(text)) },
  },

  errors: [
    {
      reason: 'files_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The journal file has never loaded.',
      retryable: true,
      recovery:
        "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.",
    },
    {
      reason: 'unknown_filter_value',
      code: JsonRpcErrorCode.ValidationError,
      when: "A country, language, or subject isn't recognized.",
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Call oajournals_list_reference with topic subjects, countries, or languages and part of the name in contains, then pass a returned value.',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A publisher or institution holds no letter or digit.',
      retryable: false,
      thrownBy: 'service',
      recovery: 'Give each publisher or institution as at least one word of its name.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed, belongs to other inputs, or the journal file has since changed.',
      retryable: false,
      recovery:
        'Repeat the call with exactly the inputs that returned the cursor, or drop cursor to start from the first page.',
    },
  ],

  async handler(input, ctx) {
    const { apc_currency: currency, cursor, group_by: groupBy, sort } = input;
    const page = limit.apply(input.limit, { input: 'limit', tool: NAME }, ctx);
    const hash = inputHash(NAME, input);
    const from = cursor
      ? decodeCursor(cursor, { hash, position: positionSchema }).position
      : undefined;

    const deadline = callDeadline(ctx, getClock());
    const file = await getFileStore().journals(ctx.signal, deadline.remainingMs());
    if (!file.loaded) {
      throw ctx.fail(
        'files_unavailable',
        file.reason === 'loading'
          ? 'The journal file is still loading.'
          : `The journal file has not loaded. ${file.failure?.message ?? ''}`.trimEnd(),
      );
    }
    const { date, institutions, rows, subjects } = file.data;
    if (from && from.d !== date) {
      throw ctx.fail(
        'invalid_cursor',
        'The journal file has been replaced since this cursor was returned.',
      );
    }

    const filters = resolvePolicyFilters(input, subjects, institutions);
    const { subjectPaths } = filters;
    const { groups, overall } = summarizeJournals(rows.filter(filters.matches), {
      currency,
      groupBy,
      order: sort,
      subjectPaths,
    });
    const start = from?.k ?? 0;
    const end = start + page.count;

    ctx.enrich({
      total: groups.length,
      snapshot_date: date,
      apc_currency: currency,
      filters_applied: filters.applied,
      order_applied: ORDER_TEXT[sort],
      counting_rule: countingRule(groupBy, groupBy.includes('subject') ? subjectPaths : undefined),
    });
    writeNotice(ctx, [
      page.notice,
      ...filters.notices,
      overall.journals === 0 &&
        `No listed journal meets every filter. Drop one of: ${filters.clauses.map((clause) => clause.input).join(', ')}.`,
      overall.journals === 0 &&
        input.publisher !== undefined &&
        input.institution === undefined &&
        'Universities and societies that publish through another publisher are recorded under institution rather than publisher. Try institution.',
      !groupBy.includes('currency') &&
        overall.apc_journals < overall.apc &&
        `Journals that charge an APC but quote no price in ${currency}: ${overall.apc - overall.apc_journals} of ${overall.apc}. The median leaves them out. Group by currency to see the others.`,
    ]);

    ctx.log.info('Summarized journals', { groupBy, groups: groups.length });
    return {
      groups: groups.slice(start, end),
      overall,
      ...(end < groups.length && {
        next_cursor: encodeCursor({ hash, position: { k: end, d: date }, total: groups.length }),
      }),
    };
  },

  format: ({ groups, next_cursor, overall }) => {
    const text = [
      ...(groups.length > 0
        ? groups.map(({ values, ...figures }) => {
            const names = DIMENSIONS.flatMap((name) => {
              const value = values[name];
              return value === undefined ? [] : [`${name} ${recorded(value)}`];
            });
            return `- **${names.join(', ')}:** ${figuresText(figures)}`;
          })
        : ['No groups.']),
      '',
      labeled('Overall', figuresText(overall)),
      ...nextPage(next_cursor),
    ];
    return [{ type: 'text', text: text.join('\n') }];
  },
});

/** States how the counts add up, for the dimensions grouped by. */
function countingRule(
  groupBy: readonly Dimension[],
  subjectPaths: readonly string[] | undefined,
): string {
  const several = groupBy.filter((name) => MULTI_VALUED.has(name)).map((name) => PLURALS[name]);
  // A subject given together with the one above it is also that one's child group, and holds everything below it.
  const direct = subjectPaths?.filter((path) => !subjectPaths.includes(parentOf(path) ?? ''));
  return [
    several.length > 0
      ? `A journal with several ${several.join(' or ')} is counted once in each, so groups do not add up to overall.`
      : 'Each journal is counted once.',
    ...(groupBy.includes('currency') ? ['Journals that quote no APC are in no group.'] : []),
    ...(direct?.length
      ? [`The group named ${direct.join(' or ')} holds only journals filed on that subject itself.`]
      : []),
  ].join(' ');
}

function figuresText(figures: Figures): string {
  return [
    `journals ${figures.journals}`,
    `no fees ${figures.no_fees}`,
    `APC ${figures.apc}`,
    `other fees only ${figures.other_fees_only}`,
    ...(figures.fees_not_recorded === undefined
      ? []
      : [`fees not recorded ${figures.fees_not_recorded}`]),
    `no-fee share ${recorded(figures.no_fee_share)}`,
    `median weeks ${recorded(figures.median_weeks)}`,
    `median APC ${recorded(figures.median_apc)}, quoted by ${figures.apc_journals}`,
  ].join('; ');
}
