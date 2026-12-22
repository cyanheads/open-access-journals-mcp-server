/**
 * @fileoverview `oajournals_list_changes`: journals withdrawn from or added to
 * the index, and journals that falsely claimed to be in it.
 * @module mcp-server/tools/definitions/list-changes
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { ChangeLog } from '@/services/files/change-log.js';
import type { FalseClaimsList } from '@/services/files/false-claims.js';
import type { SourceRead } from '@/services/files/file-store.js';
import { callDeadline } from '@/services/http/deadline.js';
import { getClock, getFileStore, getIndexService } from '@/services/init-services.js';
import { containsWords } from '@/services/journals/title-key.js';
import { countLimit } from './_counts.js';
import { decodeCursor, encodeCursor, inputHash } from './_cursor.js';
import { blankAsUnset } from './_schemas.js';
import { labeled, NOT_RECORDED, nextPage, recorded, recordedList } from './_text.js';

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

/** A row before its live check. */
interface Row {
  continuation?: string;
  date?: string;
  date_text?: string;
  issns: string[];
  reason?: string;
  title?: string;
}

/** A log or the false-claims list, read the same way. */
interface List {
  /** In the order they are listed. */
  rows: readonly Row[];
  /** Newest date the list covers. */
  through: string;
  urls: string[];
}

function fromLog(log: ChangeLog): List {
  return {
    rows: log.entries.map(({ continuation, date, dateText, issns, reason, title }) => ({
      ...(title !== undefined && { title }),
      issns: [...issns],
      ...(date !== undefined && { date }),
      ...(dateText !== undefined && { date_text: dateText }),
      ...(reason !== undefined && { reason }),
      ...(continuation !== undefined && { continuation }),
    })),
    through: log.through,
    urls: log.sheets.map(({ url }) => url),
  };
}

function fromClaims({ entries, sheet, updatedOn }: FalseClaimsList): List {
  return {
    rows: entries.map(({ issns, title }) => ({
      ...(title !== undefined && { title }),
      issns: [...issns],
    })),
    through: updatedOn ?? NOT_RECORDED,
    urls: [sheet.url],
  };
}

export const listChangesTool = tool(NAME, {
  title: 'List withdrawn and added journals',
  description:
    'List journals that the Directory of Open Access Journals (DOAJ) withdrew, with its stated reasons, or added, or that DOAJ says falsely claim to be listed. Withdrawals and additions run from March 2014 and can be filtered by date and title, and withdrawals by reason. Each row says whether the journal is listed now, because many withdrawn journals return. The logs record no country, subject, or publisher: for additions by country or subject that are still listed, call oajournals_search_journals with those filters and added_since. Withdrawals cannot be split that way.',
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
                "The source's own text for a date that can't be read for certain, such as 5/6/2016.",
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
      when: 'A date was given with false_claim, or reason_contains without withdrawn.',
      retryable: false,
      recovery:
        'Use since and until only with withdrawn or added, and reason_contains only with withdrawn.',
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
    const { change, cursor, reason_contains, title_contains } = input;
    let { since, until } = input;
    if (change === 'false_claim' && (since ?? until) !== undefined) {
      throw ctx.fail('conflicting_filters', 'The false-claims list has no dates to filter by.');
    }
    if (change !== 'withdrawn' && reason_contains !== undefined) {
      throw ctx.fail('conflicting_filters', 'Only withdrawals have a reason to filter by.');
    }
    const page = limit.apply(input.limit, { input: 'limit', tool: NAME }, ctx);
    const hash = inputHash(NAME, input);
    const from = cursor
      ? decodeCursor(cursor, { hash, position: positionSchema }).position
      : undefined;
    const notices = [page.notice];
    if (since !== undefined && until !== undefined && since > until) {
      notices.push(`since ${since} is after until ${until}, so the two were swapped.`);
      [since, until] = [until, since];
    }

    const deadline = callDeadline(ctx, getClock());
    const list = await readList(change, ctx.signal, deadline.remainingMs());
    if (!list.loaded) {
      throw ctx.fail(
        'files_unavailable',
        list.reason === 'loading'
          ? `${SOURCE_NAMES[change]}: still loading.`
          : `${SOURCE_NAMES[change]}: not loaded. ${list.failure?.message ?? ''}`.trimEnd(),
      );
    }

    const { rows, through, urls } = list.data;
    const titleFits = title_contains === undefined ? undefined : containsWords(title_contains);
    const reasonFits = reason_contains === undefined ? undefined : containsWords(reason_contains);
    const hasDates = (since ?? until) !== undefined;
    const matches: { row: Row; remaining: number }[] = [];
    let undated = 0;
    for (const [i, row] of rows.entries()) {
      if (titleFits && !titleFits(row.title ?? '')) continue;
      if (reasonFits && !reasonFits(row.reason ?? '')) continue;
      if (hasDates && row.date === undefined) {
        undated++;
        continue;
      }
      if (since !== undefined && (row.date as string) < since) continue;
      if (until !== undefined && (row.date as string) > until) continue;
      matches.push({ row, remaining: rows.length - i });
    }
    const start = from ? matches.findIndex(({ remaining }) => remaining <= from.r) : 0;
    const shown = start < 0 ? [] : matches.slice(start, start + page.count);
    const next = start < 0 ? undefined : matches[start + page.count];

    const live = await checkListings(
      shown.flatMap(({ row }) => row.issns),
      { ctx, deadline },
    );
    const changes = shown.map(({ row }) => ({ ...row, ...live(row.issns) }));
    const checkable = changes.filter(({ issns }) => issns.length > 0);
    const checked = checkable.filter(({ listed_now }) => listed_now !== undefined).length;

    ctx.enrich({
      total: matches.length,
      log_through: through,
      order_applied: change === 'false_claim' ? "In the list's own order." : 'Newest first.',
      source_name: SOURCE_NAMES[change],
      source_urls: urls,
      listed_now_checked: checked === checkable.length,
    });
    if (undated > 0) {
      notices.push(
        `Entries left out by the date filter because their date could not be read: ${undated}.`,
      );
    }
    if (checked < checkable.length) {
      notices.push(
        `Rows checked for listed_now: ${checked} of ${checkable.length}. Pass the other ISSNs to oajournals_check_journals.`,
      );
    }
    if (matches.length === 0) {
      const given = Object.entries({ since, until, title_contains, reason_contains })
        .filter(([, value]) => value !== undefined)
        .map(([name]) => name);
      notices.push(
        `No entry matches. Widen or drop: ${given.join(', ')}.`,
        title_contains && 'To look up one journal, call oajournals_check_journals.',
        reason_contains &&
          'oajournals_list_reference topic withdrawal_reasons lists the reasons as written.',
      );
    }
    const notice = notices.filter((text) => text !== undefined).join(' ');
    if (notice) ctx.enrich.notice(notice);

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
    const lines = changes.map((row) =>
      [
        `- **${recorded(row.title)}**`,
        `ISSN ${recordedList(row.issns)}`,
        `date ${recorded(row.date)}`,
        ...(row.date_text === undefined ? [] : [`date as written: ${recorded(row.date_text)}`]),
        ...(row.reason === undefined ? [] : [`reason: ${recorded(row.reason)}`]),
        ...(row.continuation === undefined ? [] : [`continuation: ${recorded(row.continuation)}`]),
        `listed now: ${row.listed_now === undefined ? 'not checked' : recorded(row.listed_now)}`,
      ].join(' · '),
    );
    const text = [
      ...(lines.length > 0 ? lines : ['No entries.']),
      ...nextPage(next_cursor).flatMap((line) => ['', line]),
    ];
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

type IndexCall = Parameters<ReturnType<typeof getIndexService>['findJournalsByIssn']>[1];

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
