/**
 * @fileoverview `oajournals_check_journals`: whether journals are listed in
 * DOAJ, were withdrawn and why, or are on record there at all, up to 1,000 in
 * one call.
 * @module mcp-server/tools/definitions/check-journals
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { callDeadline } from '@/services/http/deadline.js';
import { getClock, getFileStore, getIndexService } from '@/services/init-services.js';
import {
  CHECK_SOURCES,
  checkJournals,
  DEFER_REASONS,
  ENTRIES_PROCESSED,
} from '@/services/journals/check.js';
import {
  HISTORY_SOURCES,
  JOURNAL_STATUSES,
  type JournalStatus,
  sourceNames,
} from '@/services/journals/check-decision.js';
import { issnsIn } from '@/services/journals/identifiers.js';
import {
  describedJournalLines,
  describedJournalSchema,
  journalDetailInput,
} from './_journal-row.js';
import { writeNotice } from './_notices.js';
import { blankAsUnset, listInput } from './_schemas.js';
import { addressLink, labeled, link, recorded, recordedList } from './_text.js';

const NAME = 'oajournals_check_journals';

const MAX_ENTRIES = 1_000;
const MAX_ISSNS = 4;

/** Splits the strings that list several ISSNs. Any other stays whole, to be reported as it was sent. */
function splitIssns(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.flatMap((entry) => (typeof entry === 'string' && issnsIn(entry)) || [entry]);
}

/**
 * Reads an entry sent as a bare string, and `issn` for `issns`. A string that
 * opens an object is left for the framework, which parses JSON sent as text.
 */
function asEntry(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('{')) return value;
    const issns = issnsIn(text);
    return issns ? { issns } : { title: text };
  }
  if (typeof value !== 'object' || value === null || !('issn' in value) || 'issns' in value) {
    return value;
  }
  const { issn, ...rest } = value;
  return { ...rest, issns: issn };
}

/**
 * Reads one entry sent without its list. A blank entry inside a list is kept,
 * unlike in other lists, so that `input_index` counts as the caller does.
 */
function asEntries(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = value.trim();
    if (text === '') return;
    return text.startsWith('[') ? value : [text];
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? [value] : value;
}

const entrySchema = z
  .preprocess(
    asEntry,
    z.strictObject({
      issns: listInput(
        z.preprocess(splitIssns, z.array(z.string()).max(MAX_ISSNS).optional()),
      ).describe(
        'Every ISSN known for the journal, print and electronic, such as 1932-6203. Any one of them can match.',
      ),
      title: blankAsUnset(z.string().max(500).optional()).describe(
        'Full journal title. Case, accents, punctuation, and a leading "the" are ignored; abbreviated titles are suggested as candidates rather than matched directly. When issns is omitted and no exact title matches, valid ISSNs written inside title are read automatically.',
      ),
    }),
  )
  .describe('One journal, by ISSN, title, or best both.');

const inputEchoSchema = z
  .object({
    issns: z.array(z.string()).optional().describe('ISSNs given.'),
    title: z.string().optional().describe('Title given.'),
  })
  .describe('The entry as given.');

const inputIndexSchema = z.number().describe('Position of the entry in journals, from 0.');

const candidateSchema = z
  .object({
    title: z.string().describe('Journal title.'),
    alternative_title: z
      .string()
      .optional()
      .describe('Second title. Absent when none is on record.'),
    issns: z
      .array(z.string())
      .describe('ISSNs on record. Empty when it is known only from a log entry without one.'),
    publisher: z
      .string()
      .optional()
      .describe(
        "Publisher's name. Absent when only the logs hold the journal, because they don't name one.",
      ),
    homepage: z
      .string()
      .optional()
      .describe(
        'Journal homepage URL. Absent when only the logs hold the journal, or when merged records disagree.',
      ),
    listed_now: z
      .boolean()
      .optional()
      .describe(
        'Whether DOAJ lists it now. Absent when a log entry has no valid ISSN, or when the live lookup for similar-title candidates could not finish or reached its 500-ISSN limit.',
      ),
    added_on: z
      .string()
      .optional()
      .describe('Date DOAJ last added it, YYYY-MM-DD. Absent when none is on record.'),
    withdrawn_on: z
      .string()
      .optional()
      .describe(
        'Date of its latest logged withdrawal, YYYY-MM-DD. Absent when listed_now is true, and when none with a date is logged. Where listed_now is absent, the journal can be listed again: check its ISSN.',
      ),
  })
  .describe('One journal.');

const withdrawalSchema = z
  .object({
    date: z
      .string()
      .optional()
      .describe("Date of withdrawal, YYYY-MM-DD. Absent when the log's date can't be read."),
    date_text: z
      .string()
      .optional()
      .describe("The log's own text for a date that can't be read. Absent when date is set."),
    reason: z.string().optional().describe("DOAJ's reason, verbatim. Absent when it gives none."),
    title: z
      .string()
      .optional()
      .describe('Journal title in the log. Absent when the log leaves it blank.'),
    issns: z.array(z.string()).describe('ISSNs in the log entry, often one of the two.'),
    source_name: z.string().describe('The DOAJ sheet that holds the entry, to credit.'),
    source_url: z.string().describe('Address of that sheet.'),
  })
  .describe('One log entry.');

const falseClaimSchema = z.object({
  title: z.string().optional().describe('Name on the list. Absent when the list leaves it blank.'),
  issns: z.array(z.string()).describe('ISSNs in the entry. Empty for about one entry in five.'),
  matched_by: z
    .enum(['issn', 'title'])
    .describe(
      "What connects the entry to this journal. title only when the entry has no ISSN, or the journal's own are not known.",
    ),
  list_updated: z
    .string()
    .optional()
    .describe('Date the list says it was last updated, YYYY-MM-DD. Absent when it states none.'),
  source_name: z.string().describe('The DOAJ list, to credit.'),
  source_url: z.string().describe('Address of the list.'),
});

const resultSchema = z
  .object({
    input_index: inputIndexSchema,
    input: inputEchoSchema,
    status: z
      .enum(JOURNAL_STATUSES)
      .describe(
        'listed: in DOAJ now. continued: a listed journal records this one as its predecessor. withdrawn: once listed, then withdrawn, with the date and reason in withdrawals. removed_no_reason: once listed and not now, with no logged withdrawal that explains it. not_listed: no record of the ISSN, now or in the logs since March 2014. title_unmatched: no journal on record has exactly this title. ambiguous: fits several journals, or its title is on record only under other ISSNs, so compare the one or more journals in candidates. undetermined: a source could not be read, so check again. invalid_input: no title and no valid ISSN.',
      ),
    matched_by: z
      .enum(['issn', 'title', 'predecessor_issn'])
      .optional()
      .describe(
        'What the status rests on. Present for listed, continued, withdrawn, and removed_no_reason.',
      ),
    journal: describedJournalSchema
      .optional()
      .describe(
        'The listed journal. For continued, the successor, or absent when candidates holds several. Absent for other statuses.',
      ),
    invalid_issns: z
      .array(z.string())
      .optional()
      .describe(
        'ISSNs given that are malformed or fail their check digit, and so were not looked up. Absent when all are valid.',
      ),
    unmatched_issns: z
      .array(z.string())
      .optional()
      .describe("Valid ISSNs given that are not on the listed journal's record. Absent when none."),
    title_matches: z
      .boolean()
      .optional()
      .describe(
        'For a listed journal checked with a title: whether that is its title or alternative title. Absent otherwise.',
      ),
    candidates: z
      .array(candidateSchema)
      .optional()
      .describe(
        'Journals the entry might mean. For title_unmatched and not_listed with similar titles, those recorded under the titles closest to the one given, five titles at most; otherwise all of them. Journals that share a title are separate candidates. Absent when there are none.',
      ),
    candidates_total: z
      .number()
      .optional()
      .describe(
        'For title_unmatched: how many titles on record contain every word given or, when none does, how many match in the way guidance describes. For not_listed when a similar or abbreviated title matches: how many match in the way guidance describes. It counts titles, and one title can have several journals in candidates. Absent otherwise.',
      ),
    withdrawals: z
      .array(withdrawalSchema)
      .optional()
      .describe(
        'Matching entries of the withdrawal log, newest first. Absent when there are none. A journal in candidates has its own under withdrawn_on.',
      ),
    added_on: z
      .string()
      .optional()
      .describe(
        'Latest date DOAJ is known to have added the journal checked, YYYY-MM-DD. Absent when journal or candidates holds it, and when unknown, which for a withdrawn or removed journal usually means it was added before the logs began in March 2014.',
      ),
    false_claim: falseClaimSchema
      .optional()
      .describe(
        "Entry on DOAJ's list of journals that claim, or once claimed, to be listed when they were not. Absent when there is none, or when sources shows the list unread.",
      ),
    unchecked: z
      .array(z.enum(HISTORY_SOURCES))
      .optional()
      .describe(
        'Sources that could not be read and might have added to this result. Absent when none.',
      ),
    guidance: z
      .string()
      .optional()
      .describe('How to read this result and what to do next. Absent when it needs no comment.'),
  })
  .describe('The result for one entry.');

type CheckResultOutput = z.infer<typeof resultSchema>;
type EntryEcho = z.infer<typeof inputEchoSchema>;

const countsSchema = z.object(
  Object.fromEntries(
    JOURNAL_STATUSES.map((status) => [status, z.number().describe(`Results that are ${status}.`)]),
  ) as Record<JournalStatus, z.ZodNumber>,
);

export const checkJournalsTool = tool(NAME, {
  title: 'Check journals against DOAJ',
  description:
    "Check whether journals are listed in the Directory of Open Access Journals (DOAJ), by ISSN or title, many at once. Each result is listed, continued under a successor, withdrawn with the date and stated reason, removed without a recorded reason, not listed, or needs a closer look, with the date DOAJ added the journal when one is recorded. A match on DOAJ's list of false claims is flagged beside it. Subscription and hybrid journals are never listed, so not_listed says nothing about quality. Give every ISSN known for a journal and its full title too (valid ISSNs written inside a title are also read when issns is omitted and no exact title matches): DOAJ's records often hold only one of its ISSNs, and abbreviated titles are only suggested as candidates, not treated as exact matches. Set detail to full for author instructions, fee pages, self-archiving, preservation, and other policies.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    journals: z
      .preprocess(asEntries, z.array(entrySchema).min(1).max(MAX_ENTRIES))
      .describe(
        `Journals to check, one entry for each, at most ${MAX_ENTRIES}. With detail full, one call processes ${ENTRIES_PROCESSED.full} and returns the rest in deferred.`,
      ),
    detail: journalDetailInput,
  }),

  output: z.object({
    results: z.array(resultSchema).describe('One result per processed entry, in input order.'),
    deferred: z
      .array(
        z
          .object({
            input_index: inputIndexSchema,
            input: inputEchoSchema,
            reason: z
              .enum(DEFER_REASONS)
              .describe(
                'over_cap: past the number one call processes. deadline: a live lookup it needs did not finish. title_index_unavailable: the journal file, needed to find a title, could not be read.',
              ),
          })
          .describe('One entry without a result.'),
      )
      .describe(
        'Entries not processed, in input order. Pass their input to this tool again. They are not misses.',
      ),
    counts: countsSchema.describe('Results by status.'),
    sources: z
      .array(
        z
          .object({
            name: z
              .enum(CHECK_SOURCES)
              .describe(
                "live_index: DOAJ's current list. predecessors: former journals named in it. withdrawal_log and added_log: DOAJ's change log. false_claims_list: journals that wrongly claim to be listed. journal_snapshot: DOAJ's file of all listed journals.",
              ),
            checked: z
              .boolean()
              .describe('Whether everything this call needed from the source was read.'),
            as_of: z
              .string()
              .optional()
              .describe(
                'Day the data describes, YYYY-MM-DD. Absent when the source was not read, had nothing to look up, or states no date.',
              ),
            url: z.string().optional().describe('Where to open the source.'),
          })
          .describe('One source.'),
      )
      .describe('What the results rest on.'),
  }),

  enrichment: {
    submitted: z.number().describe('Entries passed in.'),
    processed: z.number().describe('Entries with a result.'),
    notice: z.string().optional().describe('What is particular to this answer.'),
  },
  enrichmentTrailer: {
    submitted: { label: 'Submitted' },
    processed: { label: 'Processed' },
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
      when: 'No part of the live lookup was answered, or the answer was not usable.',
      retryable: true,
      thrownBy: 'service',
      recovery:
        'DOAJ did not answer, or its answer could not be used. Repeat the same call in a minute.',
    },
    {
      reason: 'upstream_rejected',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'DOAJ refused the lookup, or its search engine failed.',
      retryable: true,
      thrownBy: 'service',
      recovery: 'Repeat the call once. If it fails again, send fewer journals in one call.',
    },
    {
      reason: 'record_too_large',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A single DOAJ journal record exceeded the 16 MB answer limit.',
      retryable: false,
      thrownBy: 'service',
      recovery:
        'A single record exceeded the 16 MB limit. Send the other journals without that entry.',
    },
  ],

  async handler(input, ctx) {
    const { deferred, results, sources, unread } = await checkJournals(
      input.journals,
      input.detail,
      { files: getFileStore(), index: getIndexService() },
      { ctx, deadline: callDeadline(ctx, getClock()) },
    );

    const counts = Object.fromEntries(JOURNAL_STATUSES.map((status) => [status, 0])) as Record<
      JournalStatus,
      number
    >;
    for (const { status } of results) counts[status]++;

    ctx.enrich({ submitted: input.journals.length, processed: results.length });
    const claimsUnread = sources.some(
      ({ checked, name }) => name === 'false_claims_list' && !checked,
    );
    writeNotice(ctx, [
      deferred.length > 0 &&
        `Entries not processed: ${deferred.length}. Pass the inputs in deferred to ${NAME} again.`,
      unread.length > 0 &&
        `${sourceNames(unread)} could not be read. ${counts.undetermined > 0 ? `Results left undetermined: ${counts.undetermined}. Repeat the call for those in a minute.` : 'No result is undetermined because of it, and unchecked marks those it could have added to.'}`,
      claimsUnread && 'The false-claims list could not be read, so false claims were not checked.',
    ]);

    ctx.log.info('Checked journals', { ...counts, deferred: deferred.length });
    return { results, deferred, counts, sources };
  },

  format: ({ counts, deferred, results, sources }) => {
    const text = [
      labeled(
        'Results by status',
        JOURNAL_STATUSES.map((status) => `${status} ${counts[status]}`).join(', '),
      ),
      ...results.flatMap((result) => ['', ...resultLines(result)]),
      ...(deferred.length > 0 ? ['', '### Not processed', ''] : []),
      ...deferred.map(
        ({ input, input_index, reason }) =>
          `- ${labeled(`Input ${input_index}`, `${reason}. Given: ${givenText(input)}`)}`,
      ),
      '',
      '### Sources',
      '',
      ...sources.map(({ as_of, checked, name, url }) => {
        const state = checked ? 'checked' : 'could not be read in full';
        const day = as_of === undefined ? [] : [`as of ${recorded(as_of)}`];
        const link = url === undefined ? [] : [addressLink(url)];
        return `- ${labeled(name, [state, ...day, ...link].join(', '))}`;
      }),
    ];
    return [{ type: 'text', text: text.join('\n') }];
  },
});

function givenText({ issns, title }: EntryEcho): string {
  const parts = [
    ...(issns === undefined ? [] : [`ISSN ${recordedList(issns)}`]),
    ...(title === undefined ? [] : [`title ${recorded(title)}`]),
  ];
  return parts.join('; ') || 'nothing';
}

function resultLines(result: CheckResultOutput): string[] {
  const { false_claim: claim, journal, matched_by } = result;
  const items: readonly (readonly [label: string, text: string | undefined])[] = [
    ['Given', givenText(result.input)],
    ['Invalid ISSNs', listText(result.invalid_issns)],
    ["ISSNs not on the journal's record", listText(result.unmatched_issns)],
    [
      'Title matches',
      result.title_matches === undefined ? undefined : recorded(result.title_matches),
    ],
    ['Guidance', result.guidance && recorded(result.guidance)],
    ['Could not be read', listText(result.unchecked)],
    ['Added on', result.added_on && recorded(result.added_on)],
  ];
  return [
    `### Input ${result.input_index}: ${result.status}${matched_by ? ` by ${matched_by}` : ''}`,
    '',
    ...items.flatMap(([label, text]) => (text ? `- ${labeled(label, text)}` : [])),
    ...(journal ? describedJournalLines(journal) : []),
    ...nested('Withdrawals', result.withdrawals?.map(withdrawalText)),
    ...nested(
      result.candidates_total === undefined
        ? 'Candidates'
        : `Journals with a similar title (titles in all: ${result.candidates_total})`,
      result.candidates?.map(candidateText) ??
        (result.candidates_total === undefined ? undefined : []),
    ),
    ...(claim
      ? [
          `- ${labeled(
            'On the false-claims list',
            [
              `as ${recorded(claim.title)}`,
              `ISSN ${recordedList(claim.issns)}`,
              `matched by: ${claim.matched_by}`,
              `list updated: ${recorded(claim.list_updated)}`,
              link(claim.source_name, claim.source_url),
            ].join(' · '),
          )}`,
        ]
      : []),
  ];
}

function listText(values: readonly string[] | undefined): string | undefined {
  return values && recordedList(values);
}

function nested(label: string, items: readonly string[] | undefined): string[] {
  return items ? [`- **${label}**`, ...items.map((item) => `  - ${item}`)] : [];
}

function withdrawalText(entry: z.infer<typeof withdrawalSchema>): string {
  return [
    entry.date === undefined ? 'date not recorded' : `**${recorded(entry.date)}**`,
    ...(entry.date_text === undefined ? [] : [`date as written: ${recorded(entry.date_text)}`]),
    `reason: ${recorded(entry.reason)}`,
    `title: ${recorded(entry.title)}`,
    `ISSN ${recordedList(entry.issns)}`,
    link(entry.source_name, entry.source_url),
  ].join(' · ');
}

function candidateText(candidate: z.infer<typeof candidateSchema>): string {
  const {
    added_on,
    alternative_title,
    homepage,
    issns,
    listed_now,
    publisher,
    title,
    withdrawn_on,
  } = candidate;
  return [
    `**${recorded(title)}**`,
    ...(alternative_title === undefined
      ? []
      : [`alternative title: ${recorded(alternative_title)}`]),
    `ISSN ${recordedList(issns)}`,
    `publisher: ${recorded(publisher)}`,
    ...(homepage === undefined ? [] : [`homepage: ${addressLink(homepage)}`]),
    `listed now: ${listed_now === undefined ? 'not checked' : recorded(listed_now)}`,
    `added: ${recorded(added_on)}`,
    ...(withdrawn_on === undefined ? [] : [`withdrawn: ${recorded(withdrawn_on)}`]),
  ].join(' · ');
}
