/**
 * @fileoverview `oajournals_find_venues`: journals that already publish on a
 * topic and fit an author's limits, from a sample of the newest matching
 * articles.
 * @module mcp-server/tools/definitions/find-venues
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { callDeadline } from '@/services/http/deadline.js';
import { WINDOW_ROWS } from '@/services/index-api/paging.js';
import {
  parsedForSentQuery,
  parseQueryText,
  textCondition,
} from '@/services/index-api/query-text.js';
import { getClock, getIndexService, getVenueSamples } from '@/services/init-services.js';
import { assertSearchableNames, resolvePolicyFilters } from '@/services/journals/filters.js';
import { findVenues, type InstitutionPreFilter } from '@/services/journals/venues.js';
import { appliedFiltersSchema, appliedFiltersText } from './_applied-filters.js';
import { countLimit } from './_counts.js';
import { decodeCursor, encodeCursor, inputHash } from './_cursor.js';
import { journalRowLines, journalRowSchema } from './_journal-row.js';
import { asGivenNotice, readJournalFile } from './_live-search.js';
import { writeNotice } from './_notices.js';
import { blankAsUnset, policyFilterShape } from './_schemas.js';
import { addressLink, labeled, nextPage, recorded } from './_text.js';

const NAME = 'oajournals_find_venues';

const limit = countLimit({ cap: 650, default: 10 });
const LIST = new Intl.ListFormat('en', { type: 'conjunction' });

/** The upstream shows no more than the newest 1,000 matches. */
const sample = countLimit({ cap: WINDOW_ROWS, default: 200 });

/** `k` venues are behind this page. */
const positionSchema = z.strictObject({ k: z.int().min(1) });

const exampleSchema = z
  .object({
    title: z
      .string()
      .optional()
      .describe('Article title as plain text. Absent when DOAJ has none.'),
    year: z.number().optional().describe('Year of publication. Absent when DOAJ has none.'),
    doi: z.string().optional().describe('DOI, without a resolver. Absent when DOAJ has none.'),
    record_url: z.string().describe("The article's page on doaj.org."),
  })
  .describe('One article.');

const venueSchema = journalRowSchema
  .extend({
    matching_articles: z
      .number()
      .describe(
        "Articles on the topic in this journal among those sampled. Not the journal's output on the topic, which can be larger.",
      ),
    example_articles: z
      .array(exampleSchema)
      .describe("The journal's two newest articles in the sample, or the only one."),
  })
  .describe('One journal, with its share of the sample.');

export const findVenuesTool = tool(NAME, {
  title: 'Find journals that publish on a topic',
  description:
    "Find journals that already publish on a specific research topic and fit the author's limits on fees, license, language, speed, and other policies. Reads the newest matching articles in the Directory of Open Access Journals (DOAJ), groups them by journal, and keeps the journals still publishing that pass the filters, most matching articles first, with example articles. Counts cover only the sampled articles, and about one listed journal in six has no article records and cannot appear. Conference proceedings series can show no author fees even though papers come through paid conferences.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    // A blank topic goes on to the handler, whose error says what to give instead.
    topic: z
      .string()
      .max(500)
      .describe(
        'Words the articles must hold in their title, abstract, or keywords, all of them, such as coral reef restoration. Put a phrase in quotes, join alternatives with OR, and exclude a word with NOT. There is no stemming, so join a plural with OR too. Accents count in keywords, so join accented forms with OR when they matter (saude OR saúde). Tags that publishers left in the text are indexed as words: write CO2 OR "CO sub 2" to find both spellings. About 30 words fit, fewer beside long filters or in a non-Latin script.',
      ),
    ...policyFilterShape,
    published_since: blankAsUnset(z.iso.date().optional()).describe(
      'Earliest publication date of the articles to read, as YYYY-MM-DD. Articles are dated by month, so that whole month counts, and one with only a year counts as January.',
    ),
    sample: sample.schema.describe(
      'Most articles to read, newest first. Only articles whose journal meets country, language, publisher, and subject are read — or all journal filters when institution is set and matches up to 150 still-publishing journals whose ISSNs fit in the query (otherwise institution is applied after sampling, with a notice). The other filters drop journals afterward, so with those a larger sample finds more. A larger sample takes longer.',
    ),
    limit: limit.schema.describe('Most journals to return.'),
    cursor: blankAsUnset(z.string().optional()).describe(
      'next_cursor of the previous page, sent with the same inputs. limit may change.',
    ),
  }),

  output: z.object({
    venues: z
      .array(venueSchema)
      .describe('Journals that fit, in the order order_applied states. Empty when none does.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
  }),

  enrichment: {
    total: z
      .number()
      .describe('Journals in the sample that fit the filters and still publish, on all pages.'),
    matching_total: z
      .number()
      .describe(
        'Articles in DOAJ that match the topic, sampled or not. With country, language, publisher, or subject set, only those whose journal meets them; with institution set (up to 150 matching journals whose ISSNs fit in the query), only those in the matching still-publishing journals (when more match, institution is applied after sampling instead).',
      ),
    sampled: z.number().describe('Articles read, the newest of those that match.'),
    journals_seen: z
      .number()
      .describe('Journals in the sample, before the filters are checked on each.'),
    order_applied: z.string().describe('Order of the journals.'),
    filters_applied: appliedFiltersSchema,
    query_read_as: z
      .string()
      .describe('The topic as it was searched, without the words that were left out.'),
    counting_rule: z.string().describe('What the counts cover.'),
    notice: z.string().optional().describe('What is particular to this answer.'),
  },
  enrichmentTrailer: {
    total: { label: 'Journals that fit' },
    matching_total: { label: 'Articles on the topic' },
    sampled: { label: 'Articles sampled' },
    journals_seen: { label: 'Journals in the sample, before the filters' },
    order_applied: { render: (text) => labeled('Order', recorded(text)) },
    filters_applied: { render: appliedFiltersText },
    query_read_as: { render: (text) => labeled('Topic read as', recorded(text)) },
    counting_rule: { render: (text) => labeled('Counting', recorded(text)) },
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
      when: 'DOAJ did not answer the article search or a part of the journal lookup, or its answer was not usable.',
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
      when: 'A single DOAJ article or journal record exceeded the 16 MB answer limit.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'A single record exceeded the 16 MB limit. Narrow the topic, published_since, or filters to skip past it.',
    },
    {
      reason: 'query_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The topic or the filters are longer than DOAJ accepts.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Shorten the input this error names: use a few distinctive words, or split a long list of values over several calls. Non-Latin letters take several characters each once encoded.',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The topic has no word to search for, or a publisher or institution holds no letter or digit.',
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
      when: 'A subject was given as a term while the journal file, which lists them, has never loaded.',
      retryable: true,
      thrownBy: 'service',
      recovery:
        "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.",
    },
  ],

  async handler(input, ctx) {
    const topic = parseQueryText(input.topic);
    if (!topic) {
      throw ctx.fail(
        'invalid_query',
        'topic has no word to search for. Punctuation, words such as "the" or "of", and words after NOT do not count.',
      );
    }
    const page = limit.apply(input.limit, { input: 'limit', tool: NAME }, ctx);
    const reading = sample.apply(input.sample, { input: 'sample', tool: NAME }, ctx);
    const hash = inputHash(NAME, input);
    const start = input.cursor
      ? decodeCursor(input.cursor, { hash, position: positionSchema }).position.k
      : 0;

    if (input.institution !== undefined) assertSearchableNames('institution', input.institution);
    const deadline = callDeadline(ctx, getClock());
    const journalFile =
      input.subject !== undefined || input.institution !== undefined
        ? await readJournalFile({ ctx, deadline })
        : undefined;
    const filters = resolvePolicyFilters(input, journalFile?.subjects, journalFile?.institutions);
    const since = input.published_since && `${input.published_since.slice(0, 7)}-01`;

    const search = await findVenues(
      {
        filters,
        sample: reading.count,
        topic: {
          clauses: [
            ...filters.articleClauses,
            ...(since
              ? [{ clause: `index.date:[${since} TO 2100-01-01]`, input: 'published_since' }]
              : []),
          ],
          text: textCondition(topic, 'articles', 'topic'),
        },
      },
      { index: getIndexService(), now: getClock(), samples: getVenueSamples() },
      { ctx, deadline },
    );
    const {
      articleFiltersDropped,
      asGivenInputs,
      cached,
      cutShort,
      institutionPreFilter,
      journalsSeen,
      matchingTotal,
      sampled,
      venues,
    } = search;
    const end = start + page.count;
    const topicShown = parsedForSentQuery(topic, asGivenInputs?.includes('topic') ?? false);

    ctx.enrich({
      total: venues.length,
      matching_total: matchingTotal,
      sampled,
      journals_seen: journalsSeen,
      order_applied: 'Most matching articles in the sample first, then the newest match.',
      filters_applied: { ...filters.applied, ...(since && { published_since: since }) },
      query_read_as: topicShown.readAs,
      counting_rule: `Counts cover only the articles sampled, ${sampled} of ${matchingTotal} that match, newest first. About one listed journal in six has no article records and cannot appear here.`,
    });
    const filterNames = filters.clauses.map((clause) => clause.input).join(', ');
    const preFiltered = institutionPreFilter?.kind === 'applied';
    const noMatchingJournals = institutionPreFilter?.kind === 'no_journals';
    const noArticles = !noMatchingJournals && matchingTotal === 0;
    const narrowing = (
      preFiltered ? filters.clauses : articleFiltersDropped ? [] : filters.articleClauses
    ).map((clause) => clause.input);
    const hasUnread = sampled < matchingTotal;
    const canReadMore = reading.count < WINDOW_ROWS;
    const wider = hasUnread ? `, or ${canReadMore ? 'raise sample' : 'narrow the topic'}` : '';
    const nothingFits = journalsSeen > 0 && venues.length === 0;
    const nothingPublishing = nothingFits && !filterNames;
    writeNotice(ctx, [
      page.notice,
      reading.notice,
      ...topicShown.notices,
      ...filters.notices,
      asGivenInputs && asGivenInputs.length > 0 && asGivenNotice(asGivenInputs),
      institutionNotice(
        institutionPreFilter,
        filterNames,
        filters.clauses.length,
        articleFiltersDropped,
      ),
      // With another condition the words may well match, and that one be in the way.
      noArticles && !since && narrowing.length === 0 && 'No article matches every word.',
      noArticles && 'Drop a word, or join alternatives and plurals with OR.',
      noArticles && since && 'An earlier published_since can help too.',
      noArticles &&
        narrowing.length > 0 &&
        `Only articles whose journal meets ${LIST.format(narrowing)} were counted, so relaxing ${narrowing.length > 1 ? 'one' : 'it'} can help too.`,
      sampled > 0 &&
        journalsSeen === 0 &&
        'None of the articles sampled records a journal ISSN, so no venue can be named.',
      nothingFits &&
        filterNames &&
        `No journal of the ${journalsSeen} found on this topic passes the filters. Relax one of: ${filterNames}${wider}.`,
      venues.length === 0 &&
        input.publisher !== undefined &&
        input.institution === undefined &&
        'Universities and societies that publish through another publisher are recorded under institution rather than publisher. Try institution.',
      nothingPublishing && 'DOAJ lists none of the journals in the sample as still publishing.',
      nothingPublishing &&
        hasUnread &&
        (canReadMore
          ? 'Raise sample to read older articles too.'
          : 'Narrow the topic: only its newest 1,000 articles can be read.'),
      cutShort && `Read ${sampled} of the ${reading.count} articles requested before time ran out.`,
      input.cursor &&
        !cached &&
        !noMatchingJournals &&
        'The sample was read again, so counts can differ from the earlier page.',
    ]);

    ctx.log.info('Found venues', { cached, cutShort, journalsSeen, sampled, total: venues.length });
    return {
      venues: venues.slice(start, end).map(({ articles, examples, journal }) => ({
        ...journal,
        matching_articles: articles,
        example_articles: examples,
      })),
      ...(end < venues.length && {
        next_cursor: encodeCursor({ hash, position: { k: end }, total: venues.length }),
      }),
    };
  },

  format: ({ next_cursor, venues }) => {
    const text = [
      ...(venues.length > 0
        ? venues.flatMap(({ example_articles, matching_articles, ...journal }) => [
            ...journalRowLines(journal),
            `  - ${labeled('Matching articles in the sample', recorded(matching_articles))}`,
            '  - **Newest of them:**',
            ...example_articles.map(
              ({ doi, record_url, title, year }) =>
                `    - year ${recorded(year)}: ${recorded(title)} · DOI ${recorded(doi)} · ${addressLink(record_url)}`,
            ),
          ])
        : ['No journals.']),
      ...nextPage(next_cursor),
    ];
    return [{ type: 'text', text: text.join('\n') }];
  },
});

function institutionNotice(
  preFilter: InstitutionPreFilter | undefined,
  filterNames: string,
  filterCount: number,
  articleFiltersDropped?: boolean,
): string | undefined {
  if (!preFilter) return;
  const deferredTarget = articleFiltersDropped ? 'the filters were' : 'institution was';
  switch (preFilter.kind) {
    case 'applied':
      return;
    case 'no_journals':
      return filterCount === 1
        ? 'No still-publishing journal in DOAJ meets institution. Check the spelling or relax it.'
        : `No still-publishing journal in DOAJ meets every filter. Relax one of: ${filterNames}.`;
    case 'overflow':
      return preFilter.reason === 'journal_cap'
        ? `${preFilter.matchedJournals} still-publishing journals match the filters (above the 150-journal limit for pre-filtering), so ${deferredTarget} applied after sampling. Use a more specific institution name or add another filter to narrow the sample.`
        : `${preFilter.matchedJournals} still-publishing ${preFilter.matchedJournals === 1 ? 'journal matches' : 'journals match'} the filters, whose ISSNs do not fit beside topic in one search, so ${deferredTarget} applied after sampling. Use a shorter topic, a more specific institution name, or another filter to narrow the sample.`;
    case 'incomplete':
      return `Could not finish listing the matching journals before sampling, so ${deferredTarget} applied after sampling.`;
    default:
      return preFilter satisfies never;
  }
}
