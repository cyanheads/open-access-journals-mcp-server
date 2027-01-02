/**
 * @fileoverview `oajournals_list_changes`: journals withdrawn from or added to
 * the index, and journals that falsely claimed to be in it.
 * @module mcp-server/tools/definitions/list-changes
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  type ChangeEntry,
  type ChangeLog,
  type DaySpan,
  endsBefore,
} from '@/services/files/change-log.js';
import type { FalseClaimsList } from '@/services/files/false-claims.js';
import type { SourceRead } from '@/services/files/file-store.js';
import {
  type HistoricalJournalsArchive,
  type HistoricalMatch,
  mergeSubjectIndexes,
} from '@/services/files/historical-journals.js';
import type { JournalSnapshot } from '@/services/files/journal-snapshot.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import { callDeadline } from '@/services/http/deadline.js';
import type { IndexCall } from '@/services/index-api/index-service.js';
import { isSearchable } from '@/services/index-api/query-text.js';
import { getClock, getFileStore, getIndexService } from '@/services/init-services.js';
import {
  type AppliedFilters,
  type PolicyFilters,
  resolvePolicyFilters,
} from '@/services/journals/filters.js';
import { containsWords, foldText } from '@/services/journals/title-key.js';
import { appliedFiltersSchema, appliedFiltersText } from './_applied-filters.js';
import { countLimit } from './_counts.js';
import { decodeCursor, encodeCursor, inputHash } from './_cursor.js';
import { writeNotice } from './_notices.js';
import { blankAsUnset, policyFilterShape } from './_schemas.js';
import { labeled, NOT_RECORDED, nestedField, nextPage, recorded, recordedList } from './_text.js';

const NAME = 'oajournals_list_changes';

const CHANGES = ['withdrawn', 'added', 'false_claim'] as const;

type Change = (typeof CHANGES)[number];

const limit = countLimit({ cap: 1_000, default: 25 });

/** `r` entries of the list are left, counted from its end. New log entries land on top, so they don't shift it. */
const positionSchema = z.strictObject({ r: z.int().min(1) });

const SOURCE_NAMES: Record<Change, string> = {
  added: 'DOAJ change log and archived change log, added journals',
  false_claim: 'DOAJ false-claims list',
  withdrawn: 'DOAJ change log and archived change log, withdrawn journals',
};

/** An entry of a log, or a false claim, which has only ISSNs and a title. */
type ListEntry = Pick<ChangeEntry, 'issns'> & Partial<ChangeEntry>;

/** A log or the false-claims list, read the same way. */
interface List {
  /** From the oldest to the newest date of its entries. Absent when they have none. */
  dated?: DaySpan;
  /** In the order they are listed. */
  entries: readonly ListEntry[];
  /** Newest date the list covers. */
  through: string;
  urls: string[];
}

function fromLog({ entries, sheets, since, through }: ChangeLog): List {
  return {
    dated: { from: since, to: through },
    entries,
    through,
    urls: sheets.map(({ url }) => url),
  };
}

function fromClaims({ entries, sheet, updatedOn }: FalseClaimsList): List {
  return { entries, through: updatedOn ?? NOT_RECORDED, urls: [sheet.url] };
}

/** An entry as callers see it, before its live check and journal-file join. */
function toRow({ continuation, date, dateText, issns, reason, title }: ListEntry) {
  return {
    ...(title !== undefined && { title }),
    issns: [...issns],
    ...(date !== undefined && { date }),
    ...(dateText !== undefined && { date_text: dateText }),
    ...(reason !== undefined && { reason }),
    ...(continuation !== undefined && { continuation }),
  };
}

function toJournalFile(match: HistoricalMatch) {
  return {
    title: match.title,
    issns: [...match.issns],
    ...(match.publisher !== undefined && { publisher: match.publisher }),
    ...(match.country !== undefined && { country: match.country }),
    subjects: [...match.subjects],
    as_of: match.asOf,
  };
}

const EMPTY_LIST: readonly never[] = [];

/** Adapts a {@link HistoricalMatch} to the `SnapshotRow` fields read by country/publisher/subject filters. */
function asFilterRow(match: HistoricalMatch): SnapshotRow {
  return {
    addedAt: match.asOf,
    ...(match.country !== undefined && { country: match.country }),
    issns: match.issns,
    languages: EMPTY_LIST,
    licenses: EMPTY_LIST,
    preserved: false,
    prices: EMPTY_LIST,
    ...(match.publisher !== undefined && { publisher: match.publisher }),
    recordId: '',
    reviewProcess: EMPTY_LIST,
    subjectPaths: match.subjects,
    title: match.title,
  };
}

const journalFileSchema = z
  .object({
    title: z.string().describe('Journal title in the matched DOAJ journal file.'),
    issns: z
      .array(z.string())
      .describe('Normalized ISSNs recorded for the journal in the matched journal file.'),
    publisher: z
      .string()
      .optional()
      .describe("Publisher's name. Absent when the matched journal file does not state it."),
    country: z
      .string()
      .optional()
      .describe(
        "Publisher's country, named as the country filter accepts it. Absent when the matched journal file does not state it.",
      ),
    subjects: z
      .array(z.string())
      .describe(
        'Full Library of Congress subject paths from the matched journal file. Empty when none is recorded.',
      ),
    as_of: z
      .string()
      .describe('Date of the journal file edition these facts come from, YYYY-MM-DD.'),
  })
  .describe(
    "Facts from DOAJ's bundled historical journal file or live journal file, joined on a shared ISSN and matching title. Absent when unmatched, and never present on false_claim.",
  );

export const listChangesTool = tool(NAME, {
  title: 'List withdrawn and added journals',
  description:
    "List journals that the Directory of Open Access Journals (DOAJ) withdrew, with its stated reasons, or added, or that DOAJ says falsely claim to be listed. Withdrawals and additions run from March 2014 and can be filtered by date, title, country, publisher, and subject, and withdrawals by reason. Country, publisher, subject, and paired ISSNs are joined by ISSN and title from DOAJ's bundled historical journal files (credited to DOAJ) and the live journal file when loaded; unmatched rows are counted in notice when those filters are used. Each row with an ISSN says whether that ISSN is listed now, because many withdrawn journals return.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    change: blankAsUnset(z.enum(CHANGES).default('withdrawn')).describe(
      'withdrawn: journals DOAJ removed, with reasons. added: journals DOAJ accepted. false_claim: journals and publishers DOAJ says claim, or once claimed, to be listed when they were not.',
    ),
    since: blankAsUnset(z.iso.date().optional()).describe(
      'Earliest date of the change, YYYY-MM-DD, that day included. Not for false_claim, which has no dates.',
    ),
    until: blankAsUnset(z.iso.date().optional()).describe(
      'Latest date of the change, YYYY-MM-DD, that day included. Not for false_claim.',
    ),
    title_contains: blankAsUnset(z.string().max(500).optional()).describe(
      'Keep only rows whose title holds every one of these words. Part of a word counts, and case, accents, and punctuation are ignored.',
    ),
    reason_contains: blankAsUnset(z.string().max(500).optional()).describe(
      'Keep only withdrawals whose reason holds every one of these words, matched as in title_contains. oajournals_list_reference topic withdrawal_reasons lists the reasons.',
    ),
    country: policyFilterShape.country.describe(
      "Countries of the journal's publisher, any of which may match, as two- or three-letter ISO 3166-1 codes such as BR or BRA, dotted initialisms such as U.S.A. or U.K., or English names and common aliases. Only for withdrawn and added (matched via DOAJ's journal files); not for false_claim.",
    ),
    publisher: policyFilterShape.publisher.describe(
      'Publisher names, any of which may match. Each is a phrase found anywhere in the name: words in order, any case, so University Press finds every publisher with those words together. & and "and" find each other. Only for withdrawn and added (matched via DOAJ\'s journal files); not for false_claim.',
    ),
    subject: policyFilterShape.subject.describe(
      "Subjects, any of which may match, narrower subjects included. Each is a term such as Surgery, a path such as Medicine: Surgery, or a Library of Congress code such as R or QA1-939. oajournals_list_reference topic subjects lists them. Only for withdrawn and added (matched via DOAJ's journal files); not for false_claim.",
    ),
    limit: limit.schema.describe('Most rows to return.'),
    cursor: blankAsUnset(z.string().optional()).describe(
      'next_cursor of the previous page, sent with the same inputs. limit may change.',
    ),
  }),

  output: z.object({
    changes: z
      .array(
        z
          .object({
            title: z
              .string()
              .optional()
              .describe('Title as the source gives it. Absent when the row has none.'),
            issns: z
              .array(z.string())
              .describe(
                "ISSNs on the row, usually only one of the journal's two. Empty when the row has none. A few carry a typo in the source.",
              ),
            date: z
              .string()
              .optional()
              .describe(
                'Date of the change, YYYY-MM-DD. Absent when the source gives none that can be read.',
              ),
            date_text: z
              .string()
              .optional()
              .describe(
                "The source's own text for a date that can't be read for certain, such as Q1, 2014.",
              ),
            reason: z
              .string()
              .optional()
              .describe('Why DOAJ withdrew the journal, in its own words. Only on withdrawals.'),
            continuation: z
              .string()
              .optional()
              .describe(
                "The added log's own note on whether the journal continues another. Only on additions that have one.",
              ),
            listed_now: z
              .boolean()
              .optional()
              .describe(
                'Whether a journal with one of these ISSNs is listed today. false covers these ISSNs only: the journal can be listed under another one. Absent when the row has no ISSN or could not be checked.',
              ),
            journal_file: journalFileSchema.optional(),
          })
          .describe('One entry of the list.'),
      )
      .describe('Entries in the order order_applied states.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor for the next page. Absent on the last page.'),
  }),

  enrichment: {
    total: z.number().describe('Entries that match, on all pages.'),
    log_through: z
      .string()
      .describe(
        `How far the source reaches, YYYY-MM-DD: its newest entry, or the day the false-claims list was last updated. "${NOT_RECORDED}" when that list doesn't say.`,
      ),
    order_applied: z.string().describe('Order of the entries.'),
    filters_applied: appliedFiltersSchema,
    source_name: z.string().describe('The source to credit.'),
    source_urls: z.array(z.string()).describe('The public sheets the entries come from.'),
    listed_now_checked: z
      .boolean()
      .describe('Whether every returned row that has an ISSN was checked against the live index.'),
    notice: z.string().optional().describe('What is particular to this answer.'),
  },
  enrichmentTrailer: {
    total: { label: 'Total' },
    log_through: { label: 'Source reaches' },
    order_applied: { render: (text) => labeled('Order', recorded(text)) },
    filters_applied: { render: appliedFiltersText },
    source_name: { render: (text) => labeled('Source', recorded(text)) },
    // This server's own constants, so an autolink holds them as they are.
    source_urls: { render: (urls) => labeled('Sheets', urls.map((url) => `<${url}>`).join(' ')) },
    listed_now_checked: { label: 'Listing checked for every row' },
  },

  errors: [
    {
      reason: 'files_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'A sheet behind the list asked for has never loaded.',
      retryable: true,
      recovery:
        "A source file has not loaded yet. Repeat the call in a minute; oajournals_list_reference topic coverage shows each file's state.",
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A date, country, publisher, or subject was given with false_claim, or reason_contains without withdrawn.',
      retryable: false,
      recovery:
        'Use since, until, country, publisher, and subject only with withdrawn or added, and reason_contains only with withdrawn.',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'title_contains, reason_contains, or publisher holds no letter or digit.',
      retryable: false,
      recovery:
        'Give at least one letter or digit in title_contains, reason_contains, or publisher, or leave the filter out.',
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
  ],

  async handler(input, ctx) {
    const { change, country, cursor, publisher, reason_contains, subject, title_contains } = input;
    let { since, until } = input;
    if (change === 'false_claim' && (since ?? until) !== undefined) {
      throw ctx.fail('conflicting_filters', 'The false-claims list has no dates to filter by.');
    }
    if (change === 'false_claim' && (country ?? publisher ?? subject) !== undefined) {
      throw ctx.fail(
        'conflicting_filters',
        'The false-claims list cannot be filtered by country, publisher, or subject.',
      );
    }
    if (change !== 'withdrawn' && reason_contains !== undefined) {
      throw ctx.fail('conflicting_filters', 'Only withdrawals have a reason to filter by.');
    }
    if (title_contains !== undefined && !isSearchable(foldText(title_contains))) {
      throw ctx.fail(
        'invalid_query',
        `title_contains "${title_contains}" holds no letter or digit to search for.`,
      );
    }
    if (reason_contains !== undefined && !isSearchable(foldText(reason_contains))) {
      throw ctx.fail(
        'invalid_query',
        `reason_contains "${reason_contains}" holds no letter or digit to search for.`,
      );
    }
    const page = limit.apply(input.limit, { input: 'limit', tool: NAME }, ctx);
    const hash = inputHash(NAME, input);
    const from = cursor
      ? decodeCursor(cursor, { hash, position: positionSchema }).position
      : undefined;
    const notices: (string | false | undefined)[] = [page.notice];
    if (since !== undefined && until !== undefined && since > until) {
      notices.push(`since ${since} is after until ${until}, so the two were swapped.`);
      [since, until] = [until, since];
    }

    const hasJournalFilter = (country ?? publisher ?? subject) !== undefined;
    let journalFilters: PolicyFilters | undefined;
    // Validate country and publisher before any sheet fetch when subject does not need a SubjectIndex.
    if (change !== 'false_claim' && subject === undefined && hasJournalFilter) {
      journalFilters = resolvePolicyFilters({ apc_currency: 'USD', country, publisher }, undefined);
    }

    const deadline = callDeadline(ctx, getClock());
    let list: SourceRead<List>;
    let archive: HistoricalJournalsArchive | undefined;
    let liveSnapshot: JournalSnapshot | undefined;
    if (change === 'false_claim') {
      list = await readList(change, ctx.signal, deadline.remainingMs());
    } else {
      const files = getFileStore();
      const [listRead, loadedArchive, snapshotRead] = await Promise.all([
        readList(change, ctx.signal, deadline.remainingMs()),
        files.historicalJournals(ctx.signal),
        files.journals(ctx.signal, deadline.remainingMs()),
      ]);
      list = listRead;
      archive = loadedArchive;
      liveSnapshot = snapshotRead.loaded ? snapshotRead.data : undefined;
      if (subject !== undefined) {
        const mergedSubjects = mergeSubjectIndexes(archive.subjects, liveSnapshot?.subjects);
        journalFilters = resolvePolicyFilters(
          { apc_currency: 'USD', country, publisher, subject },
          mergedSubjects,
        );
      }
    }

    if (!list.loaded) {
      throw ctx.fail(
        'files_unavailable',
        list.reason === 'loading'
          ? `${SOURCE_NAMES[change]}: still loading.`
          : `${SOURCE_NAMES[change]}: not loaded. ${list.failure?.message ?? ''}`.trimEnd(),
      );
    }

    if (journalFilters) notices.push(...journalFilters.notices);

    const { dated = {}, entries, through, urls } = list.data;
    const titleFits = title_contains === undefined ? undefined : containsWords(title_contains);
    const reasonFits = reason_contains === undefined ? undefined : containsWords(reason_contains);
    const hasDates = (since ?? until) !== undefined;
    const window: DaySpan = { from: since, to: until };
    const matches: { entry: ListEntry; joined?: HistoricalMatch; remaining: number }[] = [];
    let undated = 0;
    let unjoined = 0;
    for (const [i, entry] of entries.entries()) {
      const { date, possibleDates = {}, reason = '', title = '' } = entry;
      if (titleFits && !titleFits(title)) continue;
      if (reasonFits && !reasonFits(reason)) continue;
      const days = date === undefined ? possibleDates : { from: date, to: date };
      if (endsBefore(days, window) || endsBefore(window, days)) continue;
      if (hasDates && date === undefined) {
        undated++;
        continue;
      }
      if (hasJournalFilter && archive && journalFilters) {
        const joined = archive.matchLogEntry(entry.issns, entry.title, liveSnapshot);
        if (!joined) {
          unjoined++;
          continue;
        }
        if (!journalFilters.matches(asFilterRow(joined))) continue;
        matches.push({ entry, joined, remaining: entries.length - i });
      } else {
        matches.push({ entry, remaining: entries.length - i });
      }
    }
    const start = from ? matches.findIndex(({ remaining }) => remaining <= from.r) : 0;
    const shown = start < 0 ? [] : matches.slice(start, start + page.count);
    const next = start < 0 ? undefined : matches[start + page.count];

    const live = await checkListings(
      shown.flatMap(({ entry }) => entry.issns),
      { ctx, deadline },
    );
    const changes = shown.map(({ entry, joined }) => {
      const match = joined ?? archive?.matchLogEntry(entry.issns, entry.title, liveSnapshot);
      return {
        ...toRow(entry),
        ...live(entry.issns),
        ...(match && { journal_file: toJournalFile(match) }),
      };
    });
    const checkable = changes.filter(({ issns }) => issns.length > 0);
    const checked = checkable.filter(({ listed_now }) => listed_now !== undefined).length;
    const filtersApplied: AppliedFilters = {
      ...(since !== undefined && { since }),
      ...(until !== undefined && { until }),
      ...(title_contains !== undefined && { title_contains }),
      ...(reason_contains !== undefined && { reason_contains }),
      ...(journalFilters?.applied ?? {}),
    };

    ctx.enrich({
      total: matches.length,
      log_through: through,
      order_applied: change === 'false_claim' ? "In the list's own order." : 'Newest first.',
      filters_applied: filtersApplied,
      source_name: SOURCE_NAMES[change],
      source_urls: urls,
      listed_now_checked: checked === checkable.length,
    });
    if (undated > 0) {
      notices.push(
        `Entries that could fall in this window, left out because their date could not be read: ${undated}.`,
      );
    }
    if (hasJournalFilter && unjoined > 0) {
      notices.push(
        `Entries left out because they could not be matched to a DOAJ journal file for country, publisher, or subject: ${unjoined}.`,
      );
    }
    if (checked < checkable.length) {
      notices.push(
        `Rows checked for listed_now: ${checked} of ${checkable.length}. Pass the other ISSNs to oajournals_check_journals.`,
      );
    }
    if (matches.length === 0) {
      const given = Object.entries({
        since,
        until,
        title_contains,
        reason_contains,
        country,
        publisher,
        subject,
      })
        .filter(([, value]) => value !== undefined)
        .map(([name]) => name);
      const isAfterLog = endsBefore(dated, window);
      const isBeforeLog = endsBefore(window, dated);
      // Outside the log's dates no title, reason, or journal-file filter could match.
      const isOutside = isAfterLog || isBeforeLog;
      notices.push(
        'No entry matches.',
        isAfterLog && `The newest dated entry is from ${dated.to}, before this window starts.`,
        isBeforeLog && `The oldest dated entry is from ${dated.from}, after this window ends.`,
        !isOutside && `Widen or drop: ${given.join(', ')}.`,
        title_contains && 'To look up one journal, call oajournals_check_journals.',
        reason_contains &&
          !isOutside &&
          'oajournals_list_reference topic withdrawal_reasons lists the reasons as written.',
      );
    }
    writeNotice(ctx, notices);

    ctx.log.info('Listed journal changes', { change, total: matches.length });
    return {
      changes,
      ...(next && {
        next_cursor: encodeCursor({
          hash,
          position: { r: next.remaining },
          total: matches.length,
        }),
      }),
    };
  },

  format: ({ changes, next_cursor }) => {
    const lines = changes.flatMap((row) => [
      [
        `- **${recorded(row.title)}**`,
        `ISSN ${recordedList(row.issns)}`,
        `date ${recorded(row.date)}`,
        ...(row.date_text === undefined ? [] : [`date as written: ${recorded(row.date_text)}`]),
        ...(row.reason === undefined ? [] : [`reason: ${recorded(row.reason)}`]),
        ...(row.continuation === undefined ? [] : [`continuation: ${recorded(row.continuation)}`]),
        `listed now: ${row.listed_now === undefined ? 'not checked' : recorded(row.listed_now)}`,
      ].join(' · '),
      ...(row.journal_file === undefined
        ? []
        : [
            nestedField(
              'Journal file',
              [
                `title: ${recorded(row.journal_file.title)}`,
                `ISSN ${recordedList(row.journal_file.issns)}`,
                `publisher: ${recorded(row.journal_file.publisher)}`,
                `country: ${recorded(row.journal_file.country)}`,
                `subjects: ${recordedList(row.journal_file.subjects)}`,
                `as of ${recorded(row.journal_file.as_of)}`,
              ].join(' · '),
            ),
          ]),
    ]);
    const text = [...(lines.length > 0 ? lines : ['No entries.']), ...nextPage(next_cursor)];
    return [{ type: 'text', text: text.join('\n') }];
  },
});

async function readList(
  change: Change,
  signal: AbortSignal,
  waitMs: number,
): Promise<SourceRead<List>> {
  const files = getFileStore();
  if (change === 'false_claim') {
    const read = await files.falseClaims(signal, waitMs);
    return read.loaded ? { ...read, data: fromClaims(read.data) } : read;
  }
  const read = await (change === 'added' ? files.addedLog : files.withdrawalLog)(signal, waitMs);
  return read.loaded ? { ...read, data: fromLog(read.data) } : read;
}

/**
 * Looks the ISSNs up in the live index and answers for each row's. A row counts
 * as not listed only when all its ISSNs were read.
 */
async function checkListings(
  issns: readonly string[],
  call: IndexCall,
): Promise<(rowIssns: readonly string[]) => { listed_now?: boolean }> {
  if (issns.length === 0) return () => ({});
  const { found, unread } = await getIndexService().findJournalsByIssn(issns, call, {
    sideRead: true,
  });
  const missed = new Set(unread);
  return (rowIssns) => {
    if (rowIssns.some((issn) => found.has(issn))) return { listed_now: true };
    if (rowIssns.length === 0 || rowIssns.some((issn) => missed.has(issn))) return {};
    return { listed_now: false };
  };
}
