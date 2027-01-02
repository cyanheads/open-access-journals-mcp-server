/**
 * @fileoverview `oajournals_search_journals`: a live search of the listed
 * journals by topic words and by what they charge, accept, and promise.
 * @module mcp-server/tools/definitions/search-journals
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { callDeadline } from '@/services/http/deadline.js';
import { toJournalRow } from '@/services/index-api/mappers.js';
import { PAGE_SIZE } from '@/services/index-api/paging.js';
import {
  parsedForSentQuery,
  parseQueryText,
  textCondition,
} from '@/services/index-api/query-text.js';
import { getClock, getIndexService } from '@/services/init-services.js';
import { describeJournal } from '@/services/journals/describe-journal.js';
import { assertSearchableNames, resolvePolicyFilters } from '@/services/journals/filters.js';
import { appliedFiltersSchema, appliedFiltersText } from './_applied-filters.js';
import { countLimit } from './_counts.js';
import { inputHash } from './_cursor.js';
import {
  describedJournalLines,
  describedJournalSchema,
  journalDetailInput,
} from './_journal-row.js';
import {
  chooseSort,
  nextCursor,
  planInSort,
  readJournalFile,
  SHARED_ORDERS,
  startFrom,
  WINDOW_NOTICE,
} from './_live-search.js';
import { writeNotice } from './_notices.js';
import { blankAsUnset, policyFilterShape } from './_schemas.js';
import { labeled, nextPage, recorded } from './_text.js';

const NAME = 'oajournals_search_journals';

const SORTS = ['best_match', 'added_newest', 'fastest', 'id'] as const;

const limit = countLimit({ cap: PAGE_SIZE, default: 25 });

const ORDER_TEXT: Record<(typeof SORTS)[number], string> = {
  ...SHARED_ORDERS,
  best_match:
    'Journals with every term in the title first, then other matches; most recently added first in each group.',
  fastest:
    'Fewest weeks to publication first. Journals with equal weeks come in no fixed order, so pages can overlap or miss a few, and only the first 1,000 are reachable. Use sort id for a complete list.',
};

export const searchJournalsTool = tool(NAME, {
  title: 'Search listed journals',
  description:
    "Search journals listed in the Directory of Open Access Journals (DOAJ) by topic words, author fees, subject, country, language, license, peer-review type, publication speed, date added, and other policies. fees none finds journals that charge authors nothing at all; no_apc allows other charges; max_apc keeps journals with no APC as well as those at or under the price. Topic words match titles, keywords, and broad subjects only, so for a specific research topic use oajournals_find_venues, which looks at what journals publish. Set detail to full for each journal's author instructions, fee pages, self-archiving, preservation, and other policies.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    query: blankAsUnset(z.string().max(500).optional()).describe(
      'Words to find in journal titles, keywords, and broad subjects. Every word must match, whole words only. Put a phrase in quotes, join alternatives with OR, and exclude with NOT, both in capitals: "public health" OR epidemiology NOT veterinary. Accents count in keywords, so join accented forms with OR when they matter (saude OR saúde). About 30 words fit, fewer beside long filters or in a non-Latin script.',
    ),
    ...policyFilterShape,
    sort: blankAsUnset(z.enum(SORTS).optional()).describe(
      'best_match: journals with every term in the title first; the default with query. added_newest: newest in DOAJ first; the default without. fastest: fewest weeks to publication first, up to 1,000 journals. id: a fixed order that reaches every match, for complete lists.',
    ),
    detail: journalDetailInput,
    limit: limit.schema.describe('Most journals to return.'),
    cursor: blankAsUnset(z.string().optional()).describe(
      'next_cursor of the previous page, sent with the same inputs. limit and detail may change.',
    ),
  }),

  output: z.object({
    journals: z
      .array(describedJournalSchema.describe('One journal.'))
      .describe(
        'Journals in the order order_applied states. Discontinued ones are included, with discontinued_on set.',
      ),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
  }),

  enrichment: {
    total: z
      .number()
      .describe(
        'Journals that match, on all pages, or the most that can when it is an upper bound.',
      ),
    total_is_upper_bound: z
      .boolean()
      .describe(
        'true when total can be too high, which happens only with max_apc: prices are checked page by page, and this call did not read the whole list.',
      ),
    order_applied: z.string().describe('Order of the journals.'),
    filters_applied: appliedFiltersSchema,
    index_query: z
      .string()
      .describe(
        'The query sent to the DOAJ index, in Lucene syntax, without the parts that only page through it. Report it with searched_at to make the search repeatable. With max_apc it also finds journals that meet the price in another currency only, which this tool then drops.',
      ),
    searched_at: z.string().describe('When the search ran, as an ISO 8601 UTC time.'),
    query_read_as: z
      .string()
      .optional()
      .describe('How query was understood, ignored words left out. Absent without query.'),
    upstream_rows_read: z
      .number()
      .optional()
      .describe('Candidates read and checked against max_apc for this page. Only with max_apc.'),
    notice: z.string().optional().describe('What is particular to this answer.'),
  },
  enrichmentTrailer: {
    total: { label: 'Total' },
    total_is_upper_bound: { label: 'Total is an upper bound' },
    order_applied: { render: (text) => labeled('Order', recorded(text)) },
    filters_applied: { render: appliedFiltersText },
    index_query: { label: 'Index query' },
    searched_at: { label: 'Searched at' },
    query_read_as: { label: 'Query read as' },
    upstream_rows_read: { label: 'Candidates read' },
  },

  errors: [
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'DOAJ answered 429, or the request queue is too long to start in time.',
      retryable: true,
      thrownBy: 'service',
      recovery: 'Wait the number of seconds this error states, then repeat the same call.',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'DOAJ could not be reached, or its answer was not usable.',
      retryable: true,
      thrownBy: 'service',
      recovery:
        'DOAJ did not answer, or its answer could not be used. Repeat the same call in a minute.',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'DOAJ refused the query, or its search engine failed.',
      retryable: true,
      thrownBy: 'service',
      recovery:
        'Repeat the call once. If it fails again, use fewer or simpler words in the text inputs.',
    },
    {
      reason: 'record_too_large',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A single DOAJ journal record exceeded the 16 MB answer limit.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'A single record exceeded the 16 MB limit. Narrow the filters or use another sort order to skip past it.',
    },
    {
      reason: 'query_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The inputs together make a longer query than DOAJ accepts.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Shorten the input this error names: use a few distinctive words, or split a long list of values over several calls. Non-Latin letters take several characters each once encoded.',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'query has no word a journal must hold, or a publisher or institution has no letter or digit.',
      retryable: false,
      recovery:
        'Give at least one distinctive word that is not excluded with NOT, and put a short word such as "the" in quotes if you need it.',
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
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The cursor is malformed or belongs to other inputs.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Repeat the call with exactly the inputs that returned the cursor, or drop cursor to start from the first page.',
    },
    {
      reason: 'files_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A subject was given by name, and the journal file that lists subjects has never loaded.',
      retryable: true,
      thrownBy: 'service',
      recovery:
        "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.",
    },
  ],

  async handler(input, ctx) {
    const {
      apc_currency: currency,
      cursor,
      detail,
      fees,
      institution,
      max_apc: maxApc,
      query,
      subject,
    } = input;
    const page = limit.apply(input.limit, { input: 'limit', tool: NAME }, ctx);
    const parsed = query === undefined ? undefined : parseQueryText(query);
    if (query !== undefined && !parsed) {
      throw ctx.fail('invalid_query', `query "${query}" leaves no word to search for.`);
    }
    if (institution !== undefined) assertSearchableNames('institution', institution);
    const chosen = chooseSort(input.sort, {
      fallback: 'added_newest',
      hasQuery: parsed !== undefined,
    });

    const call = { ctx, deadline: callDeadline(ctx, getClock()) };
    const needsJournalFile = subject !== undefined || institution !== undefined;
    const preloadedFile = needsJournalFile ? await readJournalFile(call) : undefined;
    const filters = resolvePolicyFilters(
      input,
      preloadedFile?.subjects,
      preloadedFile?.institutions,
    );
    const {
      asGivenInputs,
      notices: lengthNotices,
      plan,
      sort,
    } = planInSort(
      'journals',
      {
        clauses: filters.clauses,
        text: parsed && textCondition(parsed, 'journals', 'query'),
      },
      chosen.sort,
    );
    const hash = inputHash(NAME, input);
    const { liveRowFits } = filters;
    const isFull = detail === 'full';
    const [found, journalFile] = await Promise.all([
      getIndexService().search(
        plan,
        {
          check: liveRowFits && ((record) => liveRowFits(toJournalRow(record))),
          from: startFrom(cursor, hash, plan),
          limit: page.count,
        },
        call,
      ),
      // A subject or institution has waited for the file already, and waiting again could take as long.
      isFull && !needsJournalFile ? readJournalFile(call) : preloadedFile,
    ]);
    const journals = found.records.map((record) => describeJournal(record, journalFile, detail));
    const queryShown =
      parsed && parsedForSentQuery(parsed, asGivenInputs?.includes('query') ?? false);

    ctx.enrich({
      total: found.total,
      total_is_upper_bound: found.totalIsUpperBound,
      order_applied: ORDER_TEXT[sort],
      filters_applied: filters.applied,
      index_query: plan.indexQuery,
      searched_at: ctx.timestamp,
      ...(queryShown && { query_read_as: queryShown.readAs }),
      ...(liveRowFits && { upstream_rows_read: found.rowsRead }),
    });

    const isEmpty = found.total === 0;
    const filterNames = filters.clauses.map((clause) => clause.input);
    const words = parsed?.required.flat().flatMap(({ text }) => text.split(' ')).length ?? 0;
    writeNotice(ctx, [
      page.notice,
      ...(queryShown?.notices ?? []),
      ...filters.notices,
      chosen.notice,
      ...lengthNotices,
      // One word alone gets it too, because no filter is left to blame.
      isEmpty &&
        (words > 1 || (words === 1 && filterNames.length === 0)) &&
        'Journal records hold only a title, a few keywords, and broad subjects. For a specific topic call oajournals_find_venues.',
      isEmpty &&
        filterNames.length > 0 &&
        `No listed journal meets every filter. Drop one of: ${[...(parsed ? ['query'] : []), ...filterNames].join(', ')}.`,
      isEmpty &&
        input.publisher !== undefined &&
        input.institution === undefined &&
        'Universities and societies that publish through another publisher are recorded under institution rather than publisher. Try institution.',
      isEmpty &&
        maxApc !== undefined &&
        fees === 'apc' &&
        `No journal that fits the other filters quotes an APC in ${currency} at or below ${maxApc}. Most journals quote USD, EUR, or GBP: try another apc_currency.`,
      found.stopped === 'read_limit' &&
        `Read ${found.rowsRead} candidates and kept ${journals.length}. Continue with next_cursor.`,
      found.stopped === 'deadline' &&
        `Returned ${journals.length} of ${page.count} journals requested before time ran out. Continue with next_cursor.`,
      found.stopped === 'window' && WINDOW_NOTICE,
      // Only max_apc can leave a last page empty: what was left to read fits none of it.
      found.stopped === 'end' && !isEmpty && journals.length === 0 && 'No further journal matches.',
      isFull &&
        !journalFile &&
        journals.length > 0 &&
        'The journal file could not be read, so policy lacks article_records and record_updated. Repeat the call in a minute to get them.',
    ]);

    ctx.log.info('Searched journals', {
      detail,
      returned: journals.length,
      sort,
      total: found.total,
    });
    return { journals, ...nextCursor(hash, found) };
  },

  format: ({ journals, next_cursor }) => {
    const text = [
      ...(journals.length > 0 ? journals.flatMap(describedJournalLines) : ['No journals.']),
      ...nextPage(next_cursor),
    ];
    return [{ type: 'text', text: text.join('\n') }];
  },
});
