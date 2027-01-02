/**
 * @fileoverview `oajournals_search_articles`: a live search of the articles
 * deposited by listed journals, and a lookup of a list of DOIs.
 * @module mcp-server/tools/definitions/search-articles
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { callDeadline } from '@/services/http/deadline.js';
import type { IndexCall } from '@/services/index-api/index-service.js';
import { type ArticleInclude, toArticleRow } from '@/services/index-api/mappers.js';
import { PAGE_SIZE } from '@/services/index-api/paging.js';
import {
  composeQueryClause,
  parsedForSentQuery,
  parseQueryText,
  TEXT_FIELDS,
  textCondition,
} from '@/services/index-api/query-text.js';
import { getClock, getIndexService } from '@/services/init-services.js';
import { resolveArticleFilters } from '@/services/journals/filters.js';
import { readDoi } from '@/services/journals/identifiers.js';
import { appliedFiltersSchema, appliedFiltersText } from './_applied-filters.js';
import { articleRowLines, articleRowSchema } from './_article-row.js';
import { countLimit } from './_counts.js';
import { inputHash } from './_cursor.js';
import {
  chooseSort,
  nextCursor,
  planInSort,
  SHARED_ORDERS,
  startFrom,
  subjectsFor,
  WINDOW_NOTICE,
} from './_live-search.js';
import { writeNotice } from './_notices.js';
import {
  blankAsUnset,
  listInput,
  MAX_LIST_CHARS,
  namesInput,
  numberInput,
  policyFilterShape,
} from './_schemas.js';
import { labeled, nextPage, recorded, recordedList } from './_text.js';

const NAME = 'oajournals_search_articles';

const SORTS = ['best_match', 'newest', 'added_newest', 'id'] as const;

const INCLUDES = ['abstract', 'authors', 'keywords'] as const satisfies readonly ArticleInclude[];

const limit = countLimit({ cap: PAGE_SIZE, default: 10 });

/** Distinct DOIs one call looks up. The rest come back in `deferred_dois`. */
const LOOKUP_CAP = 200;

const ORDER_TEXT: Record<(typeof SORTS)[number], string> = {
  ...SHARED_ORDERS,
  best_match:
    'Articles with every term in the title first, then other matches; most recently added first in each group.',
  newest:
    'Latest publication month first, forthcoming issues included. Articles from the same month come in no fixed order, so pages can overlap or miss a few, and only the first 1,000 are reachable. Use sort id for a complete list.',
};

/** A search needs one of these. */
const CRITERIA = [
  'query',
  'title',
  'author',
  'orcid',
  'affiliation',
  'issns',
  'subject',
  'country',
] as const;

/** These narrow a search and are no search by themselves: one alone matches far too much. */
const DATES = ['year_from', 'year_to', 'added_since'] as const;

/** Conditions that a zero-hit answer can only suggest dropping. */
const PLAIN_CONDITIONS: ReadonlySet<string> = new Set(['subject', 'country', ...DATES]);

const yearInput = () =>
  numberInput(z.number().min(1000).max(2100).multipleOf(1, 'Expected a whole number.').optional());

export const searchArticlesTool = tool(NAME, {
  title: 'Search articles or look up DOIs',
  description:
    "Search articles in the Directory of Open Access Journals (DOAJ) by topic, title, author, ORCID iD, author affiliation, journal ISSN, subject, publisher country, year, and date added, or look up a list of DOIs, with links to the free full text. Depositing articles is optional for journals, so a missing DOI does not mean the article is paywalled or its journal unlisted; check the journal's ISSN with oajournals_check_journals. Retractions are not marked, so check a DOI with Crossref before relying on the article. Words are not stemmed: join variants with OR. A search states the exact query and time it ran, so it can be reported and repeated, and added_since finds what was added after it.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    query: blankAsUnset(z.string().max(500).optional()).describe(
      'Words to find in titles, abstracts, and keywords. Every word must match, whole words only. Put a phrase in quotes, join alternatives with OR, and exclude with NOT, both in capitals: "sea level" flood OR flooding NOT tsunami. Accents count in keywords, so join accented and plain spellings with OR for non-English terms (saude OR saúde). Tags that publishers left in the text are indexed as words, though results come without them: write CO2 OR "CO sub 2" to find both spellings, and expect a phrase to miss a text with a tag inside it, such as an italic species name. About 30 words fit, fewer beside long filters or in a non-Latin script.',
    ),
    title: blankAsUnset(z.string().max(500).optional()).describe(
      'Words to find in the article title alone, written as in query.',
    ),
    author: blankAsUnset(z.string().max(200).optional()).describe(
      "Author name. Every word must appear among the article's author names, in any order. Multi-letter initials match across dotted, spaced, and joined forms (P.A., P. A., P A, PA). When the words belong to different people, matched_authors is empty. Names are stored as deposited, often with initials, so a family name alone finds the most.",
    ),
    orcid: blankAsUnset(z.string().max(200).optional()).describe(
      "An author's ORCID iD, bare or as an orcid.org URL. Few articles record one.",
    ),
    affiliation: namesInput(200).describe(
      'Author affiliations, any of which may match: an institution, city, or country. Each is a phrase, words in order, any case. Accents count here, so give both spellings: ["Université de Montréal", "Universite de Montreal"]. Either apostrophe finds both, and so do & and "and". Quotes, OR, and NOT have no meaning.',
    ),
    issns: namesInput(MAX_LIST_CHARS).describe(
      'ISSNs of the journals to search, any of which may match, such as 1932-6203. One ISSN per journal is enough.',
    ),
    subject: policyFilterShape.subject,
    country: policyFilterShape.country.describe(
      "Countries of the journal's publisher, any of which may match, as two- or three-letter ISO 3166-1 codes (BR, BRA), dotted initialisms (U.S.A., U.K.), or English names and common aliases. For where the authors work, use affiliation.",
    ),
    year_from: yearInput().describe('Earliest publication year, that year included.'),
    year_to: yearInput().describe('Latest publication year, that year included.'),
    added_since: blankAsUnset(z.iso.date().optional()).describe(
      'Earliest date the article was first added to DOAJ, as YYYY-MM-DD, that day included. Days are UTC, as in searched_at. It narrows another filter and is not enough by itself. To update an earlier search, repeat its inputs with the date of its searched_at, and drop repeats by record_url. An article whose record was changed, or that came back with its journal after a withdrawal, keeps its first date, so it is not found again.',
    ),
    dois: listInput(z.array(z.string().max(2_048)).max(1_000).optional()).describe(
      `DOIs to look up, bare or as doi.org URLs. Combine only with include: limit and sort do not apply, and every match is returned in the order given. One call looks up ${LOOKUP_CAP} distinct DOIs and names the rest in deferred_dois.`,
    ),
    include: listInput(z.array(z.enum(INCLUDES)).optional()).describe(
      'More fields for each article. abstract and keywords: as plain text. authors: every author in author_details (with ORCID iD and 1-based affiliation_numbers) plus the distinct article-level affiliations list.',
    ),
    sort: blankAsUnset(z.enum(SORTS).optional()).describe(
      'best_match: articles with every term of query in the title first; the default with query. newest: latest publication month first, up to 1,000 articles; the default without. added_newest: newest in DOAJ first. id: a fixed order that reaches every match, for complete lists.',
    ),
    limit: limit.schema.describe('Most articles to return.'),
    cursor: blankAsUnset(z.string().optional()).describe(
      'next_cursor of the previous page, sent with the same inputs. limit and include may change.',
    ),
  }),

  output: z.object({
    articles: z
      .array(articleRowSchema.describe('One article.'))
      .describe('Articles in the order order_applied states. A DOI can have several records.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page and in a DOI lookup.'),
    unmatched_dois: z
      .array(z.string())
      .optional()
      .describe('DOIs looked up that have no article record, as given. Only in a DOI lookup.'),
    invalid_dois: z
      .array(z.string())
      .optional()
      .describe('Entries of dois that are not DOIs, as given. Only in a DOI lookup.'),
    deferred_dois: z
      .array(z.string())
      .optional()
      .describe('DOIs not looked up, as given, to pass as dois again. Only in a DOI lookup.'),
  }),

  enrichment: {
    total: z
      .number()
      .describe(
        'Articles that match, on all pages. With author, orcid, or affiliation, this count also includes articles where no single author meets every word or filter. In a DOI lookup, those found.',
      ),
    order_applied: z.string().describe('Order of the articles.'),
    filters_applied: appliedFiltersSchema,
    searched_at: z.string().describe('When the search ran, as an ISO 8601 UTC time.'),
    query_read_as: z
      .string()
      .optional()
      .describe(
        'How query was understood, ignored words left out, followed by title in the same form when it was given. Absent without either.',
      ),
    index_query: z
      .string()
      .optional()
      .describe(
        'The query sent to the DOAJ index, in Lucene syntax, without the parts that only page through it. Report it with searched_at to make the search repeatable. Absent in a DOI lookup.',
      ),
    notice: z.string().optional().describe('What is particular to this answer.'),
  },
  enrichmentTrailer: {
    total: { label: 'Total' },
    order_applied: { render: (text) => labeled('Order', recorded(text)) },
    filters_applied: { render: appliedFiltersText },
    searched_at: { label: 'Searched at' },
    query_read_as: { label: 'Query read as' },
    index_query: { label: 'Index query' },
  },

  errors: [
    {
      reason: 'missing_criteria',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No input says what to search for. Years and added_since alone do not count.',
      retryable: false,
      recovery:
        'Give at least one of query, title, author, orcid, affiliation, issns, subject, country, or dois.',
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'dois was given with another filter or a cursor.',
      retryable: false,
      recovery:
        'Look up dois on their own, with include if needed, and run a separate search for the other filters.',
    },
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An ISSN or the ORCID iD has the wrong form or check digit.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        "Check the ISSN or ORCID iD for a typo. To find a journal's ISSN, call oajournals_check_journals with its title.",
    },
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
      when: 'A single DOAJ article record exceeded the 16 MB answer limit.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'A single article record exceeded the 16 MB limit. Narrow the filters or choose another sort order to skip it; lowering limit will not help.',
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
      when: 'query or title has no word an article must hold, or an author or affiliation has no letter or digit.',
      retryable: false,
      recovery:
        'Give at least one distinctive word that is not excluded with NOT, and put a short word such as "the" in quotes if you need it.',
    },
    {
      reason: 'unknown_filter_value',
      code: JsonRpcErrorCode.ValidationError,
      when: "A country or subject isn't recognized.",
      retryable: false,
      thrownBy: 'service',
      recovery:
        'Call oajournals_list_reference with topic subjects or countries and part of the name in contains, then pass a returned value.',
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
    const { added_since, affiliation, author, cursor, dois, include, issns, orcid, subject } =
      input;
    const call = { ctx, deadline: callDeadline(ctx, getClock()) };
    const isGiven = (name: keyof typeof input) => input[name] !== undefined;

    if (dois) {
      const others = [...CRITERIA, ...DATES, 'cursor'] as const;
      const conflicts = others.filter(isGiven);
      if (conflicts.length > 0) {
        throw ctx.fail(
          'conflicting_filters',
          `dois can't be combined with ${conflicts.join(', ')}.`,
        );
      }
      const { notices, ...found } = await lookUp(dois, include, call);
      ctx.enrich({
        total: found.articles.length,
        order_applied: 'In the order the DOIs were given.',
        filters_applied: {},
        searched_at: ctx.timestamp,
      });
      writeNotice(ctx, notices);
      ctx.log.info('Looked up DOIs', { given: dois.length, found: found.articles.length });
      return found;
    }

    if (!CRITERIA.some(isGiven)) {
      throw ctx.fail('missing_criteria', 'Nothing to search for was given.');
    }
    const page = limit.apply(input.limit, { input: 'limit', tool: NAME }, ctx);
    const readText = (name: 'query' | 'title') => {
      const text = input[name];
      if (text === undefined) return;
      const parsed = parseQueryText(text, name === 'title' ? { literalAndOr: true } : undefined);
      if (parsed) return parsed;
      throw ctx.fail('invalid_query', `${name} "${text}" leaves no word to search for.`);
    };
    const query = readText('query');
    const title = readText('title');
    const chosen = chooseSort(input.sort, { fallback: 'newest', hasQuery: query !== undefined });

    const filters = resolveArticleFilters(input, await subjectsFor(subject, call));
    const clauses = [
      ...(title ? [composeQueryClause(title, [TEXT_FIELDS.articles.title], 'title')] : []),
      ...filters.clauses,
    ];
    const {
      asGivenInputs,
      notices: lengthNotices,
      plan,
      sort,
    } = planInSort(
      'articles',
      { clauses, text: query && textCondition(query, 'articles', 'query') },
      chosen.sort,
    );
    const hash = inputHash(NAME, input);
    const found = await getIndexService().search(
      plan,
      { from: startFrom(cursor, hash, plan), limit: page.count },
      call,
    );
    const { matching } = filters;
    const articles = found.records.map((record) => toArticleRow(record, { include, matching }));
    const unmatchedAuthors = matching
      ? articles.filter((article) => article.matched_authors?.length === 0).length
      : 0;
    const queryShown =
      query && parsedForSentQuery(query, asGivenInputs?.includes('query') ?? false);
    const titleShown =
      title && parsedForSentQuery(title, asGivenInputs?.includes('title') ?? false);
    const readAs = [queryShown?.readAs, titleShown && `title: ${titleShown.readAs}`]
      .filter(Boolean)
      .join('; ');
    ctx.enrich({
      total: found.total,
      order_applied: ORDER_TEXT[sort],
      filters_applied: filters.applied,
      searched_at: ctx.timestamp,
      ...(readAs && { query_read_as: readAs }),
      index_query: plan.indexQuery,
    });

    // The rest of a search that is updated has to stay as it was, so no other change is suggested.
    const noneAdded = found.total === 0 && added_since !== undefined;
    const isEmpty = found.total === 0 && !noneAdded;
    const conditions = [...CRITERIA, ...DATES].filter(isGiven);
    // Nothing can be said about rewording these, so the advice is to drop a condition.
    const plain = conditions.find((name) => PLAIN_CONDITIONS.has(name));
    const onlyWords = conditions.every((name) => name === 'query' || name === 'title');
    writeNotice(ctx, [
      page.notice,
      ...new Set([...(queryShown?.notices ?? []), ...(titleShown?.notices ?? [])]),
      ...filters.notices,
      chosen.notice,
      ...lengthNotices,
      noneAdded &&
        `No article that meets the other conditions was added to DOAJ on or after ${added_since}. Leave out added_since to see earlier ones.`,
      // With another condition the words may well match, and that one be in the way.
      isEmpty && onlyWords && 'No article matches every word.',
      isEmpty && (query ?? title) !== undefined && 'Drop a word, or join variants with OR.',
      isEmpty &&
        author !== undefined &&
        'Names are stored as deposited, often with initials. Try the family name alone, or orcid.',
      isEmpty &&
        affiliation !== undefined &&
        'Affiliations are stored as deposited, accents included, and about one article in seven has none. Try a shorter name, the spelling with or without accents, or put the place in query.',
      isEmpty &&
        issns !== undefined &&
        'These journals may have no article records. Call oajournals_check_journals with the ISSNs and detail full, which counts them.',
      isEmpty &&
        orcid !== undefined &&
        'Only about one article in eight records any ORCID iD. Try the name in author.',
      isEmpty &&
        plain !== undefined &&
        (conditions.length > 1
          ? `No article meets every condition. Drop one of: ${conditions.join(', ')}.`
          : `Call oajournals_search_journals with the same ${plain} to see which journals are listed there.`),
      unmatchedAuthors > 0 &&
        `${unmatchedAuthors} of ${articles.length} ${articles.length === 1 ? 'article' : 'articles'} on this page ${unmatchedAuthors === 1 ? 'has' : 'have'} no single author matching every word or filter (matched_authors is empty); total counts such articles too.`,
      found.stopped === 'deadline' &&
        `Returned ${articles.length} of ${page.count} articles requested before time ran out. Continue with next_cursor.`,
      found.stopped === 'window' && WINDOW_NOTICE,
    ]);

    ctx.log.info('Searched articles', {
      returned: articles.length,
      sort,
      total: found.total,
    });
    return {
      articles,
      ...nextCursor(hash, found),
    };
  },

  format: ({ articles, deferred_dois, invalid_dois, next_cursor, unmatched_dois }) => {
    const leftovers = [
      ['DOIs without an article record', unmatched_dois],
      ['Entries that are not DOIs', invalid_dois],
      ['DOIs not looked up', deferred_dois],
    ] as const;
    const text = [
      ...(articles.length > 0 ? articles.flatMap(articleRowLines) : ['No articles.']),
      ...leftovers.flatMap(([label, dois]) =>
        dois ? ['', labeled(label, dois.length > 0 ? recordedList(dois) : 'none')] : [],
      ),
      ...nextPage(next_cursor),
    ];
    return [{ type: 'text', text: text.join('\n') }];
  },
});

/**
 * Finds the articles of a list of DOIs, in the list's order. Whatever part of
 * the list has no article is named, in the caller's own spelling.
 */
async function lookUp(
  given: readonly string[],
  include: readonly ArticleInclude[] | undefined,
  call: IndexCall,
) {
  /** By the likeliest DOI of each text: every DOI it can stand for, and the first spelling given. */
  const asked = new Map<string, { forms: Set<string>; text: string }>();
  const invalid = new Set<string>();
  for (const text of given) {
    const forms = readDoi(text);
    if (!forms) {
      invalid.add(text);
      continue;
    }
    const known = asked.get(forms[0]);
    if (known) for (const form of forms) known.forms.add(form);
    else asked.set(forms[0], { forms: new Set(forms), text });
  }
  const distinct = [...asked.values()];
  const batch = distinct.slice(0, LOOKUP_CAP);
  const { failure, found, unread } = await getIndexService().findArticlesByDoi(
    batch.flatMap(({ forms }) => [...forms]),
    call,
  );

  const unmatched: string[] = [];
  const deferred = distinct.slice(LOOKUP_CAP).map(({ text }) => text);
  const failed = new Set(unread);
  const unanswered: string[] = [];
  // A record can hold several DOIs, so each row names the one it was asked for by.
  const articles = batch.flatMap(({ forms, text }) => {
    const doi = [...forms].find((form) => found.has(form));
    if (doi !== undefined) {
      return (found.get(doi) ?? []).map((record) => ({
        ...toArticleRow(record, { include }),
        doi,
      }));
    }
    ([...forms].some((form) => failed.has(form)) ? unanswered : unmatched).push(text);
    return [];
  });
  deferred.unshift(...unanswered);

  return {
    articles,
    unmatched_dois: unmatched,
    invalid_dois: [...invalid],
    deferred_dois: deferred,
    notices: [
      unmatched.length > 0 &&
        `DOIs without an article record: ${unmatched.length}. Depositing articles is optional, so this does not show closed access or an unlisted journal: pass the journal's ISSN to oajournals_check_journals.`,
      invalid.size > 0 &&
        `Entries that are not DOIs: ${invalid.size}, listed in invalid_dois. Search for those articles by title.`,
      deferred.length > 0 &&
        `DOIs not looked up: ${deferred.length}.${failure ? ` ${failure.message}` : ''} Pass deferred_dois as dois in another call.`,
    ],
  };
}
