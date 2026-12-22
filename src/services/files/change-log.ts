/**
 * @fileoverview The change log: journals added and withdrawn since March 2014,
 * read from the current and the archived sheets and joined into one list each.
 * @module services/files/change-log
 */

import {
  type CsvRow,
  detach,
  readCsv,
  SourceFileError,
  TextPool,
} from '@/services/files/csv-bytes.js';
import { RowIndex, TitleIndex } from '@/services/files/title-index.js';

/** One tab of a public Google Sheet. */
export interface Sheet {
  readonly gid: number;
  readonly id: string;
  readonly name: string;
  /** The page a person can open. */
  readonly url: string;
}

export function sheet(name: string, id: string, gid: number): Sheet {
  return { gid, id, name, url: `https://docs.google.com/spreadsheets/d/${id}/edit#gid=${gid}` };
}

export type ChangeKind = 'added' | 'withdrawn';

export interface LogSheet extends Sheet {
  readonly change: ChangeKind;
  /** A sheet its owner no longer updates. */
  readonly frozen: boolean;
  /** `bulk_removal` is a list of journals that share one date and one reason, given in its heading. */
  readonly layout: 'dated' | 'bulk_removal';
}

const CURRENT_LOG = '1Kv3MbgFSgtSDnEGkA2JacrSjunRu0umHeZCtcMeqO5E';
const ARCHIVED_LOG = '183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM';

/** Every sheet of each log, the most recent first. */
export const LOG_SHEETS: Readonly<Record<ChangeKind, readonly LogSheet[]>> = {
  added: [
    {
      ...sheet('DOAJ change log, Added', CURRENT_LOG, 0),
      change: 'added',
      frozen: false,
      layout: 'dated',
    },
    {
      ...sheet('DOAJ archived change log, Added', ARCHIVED_LOG, 0),
      change: 'added',
      frozen: true,
      layout: 'dated',
    },
  ],
  withdrawn: [
    {
      ...sheet('DOAJ change log, Withdrawn', CURRENT_LOG, 2104690845),
      change: 'withdrawn',
      frozen: false,
      layout: 'dated',
    },
    {
      ...sheet('DOAJ archived change log, Withdrawn', ARCHIVED_LOG, 1650882189),
      change: 'withdrawn',
      frozen: true,
      layout: 'dated',
    },
    {
      ...sheet('DOAJ archived change log, 2016 removals', ARCHIVED_LOG, 1678073646),
      change: 'withdrawn',
      frozen: true,
      layout: 'bulk_removal',
    },
  ],
};

export interface ChangeEntry {
  change: ChangeKind;
  /** The added log's own column of that name. */
  continuation?: string;
  /** `YYYY-MM-DD`. Absent when the log's date can't be read. */
  date?: string;
  /** The log's text for a date that can't be read. Absent when `date` is set or the cell is blank. */
  dateText?: string;
  /**
   * Every ISSN in the row as `NNNN-NNNC`. A few carry a typo and fail the check
   * digit; they are kept as the log's own record.
   */
  issns: readonly string[];
  /** `date`, or for a row without one the date of the nearest dated row above it. */
  orderDate: string;
  /** Verbatim, surrounding space included. */
  reason?: string;
  sheet: Sheet;
  /** Absent when the log leaves it blank. */
  title?: string;
}

const LOG_START = '2014-03-19';
const BULK_REMOVAL_DATE = '2016-05-09';
/** The words of that sheet's own heading. */
const BULK_REMOVAL_REASON =
  'the publisher failed to submit a valid reapplication within the given time frame';

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const NAMED_MONTH = /^(\d{1,2})[-\s]+([a-z]{3,})[-\s]+(\d{4})$/i;
const NUMERIC = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISSN_IN_TEXT =
  /(?<!\d)(\d{4})\s*[-\u00ad\u2010-\u2015\u2212\ufe58\ufe63\uff0d]?\s*(\d{3}[\dXx])(?!\d)/g;

/** `YYYY-MM-DD` from text such as `21-December-2026`, `9 Aug 2016`, or `28/10/2016`. */
export function parseSheetDate(text: string): string | undefined {
  const trimmed = text.trim();
  const named = trimmed.match(NAMED_MONTH);
  if (named) {
    const [, day, name, year] = named as unknown as [string, string, string, string];
    const month = MONTHS.findIndex((full) => full.startsWith(name.toLowerCase())) + 1;
    return calendarDate(Number(year), month, Number(day));
  }
  const numeric = trimmed.match(NUMERIC);
  if (!numeric) return;
  const [first, second, year] = numeric.slice(1).map(Number) as [number, number, number];
  // The sheets mix day-first and month-first, so only a part above 12 tells which is the day.
  if (first > 12) return calendarDate(year, second, first);
  return second > 12 ? calendarDate(year, first, second) : undefined;
}

function calendarDate(year: number, month: number, day: number): string | undefined {
  const time = new Date(0);
  time.setUTCFullYear(year, month - 1, day);
  const matches = time.getUTCMonth() === month - 1 && time.getUTCDate() === day;
  return matches ? time.toISOString().slice(0, 10) : undefined;
}

/**
 * A log date, or `undefined` when it falls before the logs began or after
 * `today`: such a date is a slip, and taken as written it would order the entry
 * years out of place.
 */
export function parseLogDate(text: string, today: string): string | undefined {
  const date = parseSheetDate(text);
  return date !== undefined && date >= LOG_START && date <= today ? date : undefined;
}

/** Every distinct ISSN in a cell as `NNNN-NNNC`, whatever surrounds them. Check digits are not verified. */
export function issnsInText(text: string): string[] {
  const found = Array.from(
    text.matchAll(ISSN_IN_TEXT),
    ([, start, end]) => `${start}-${end?.toUpperCase()}`,
  );
  return [...new Set(found)];
}

/** Reads the rows below a sheet's header, which is the first row whose first cell is `firstColumn`. */
export function readSheet(
  bytes: Uint8Array,
  firstColumn: string,
  visit: {
    /** Called for each row above the header. */
    heading?: (row: CsvRow) => void;
    /** Called once. Returns what to do with each row that isn't blank. */
    header: (columnOf: (name: RegExp) => number) => (row: CsvRow) => void;
  },
): void {
  let onRow: ((row: CsvRow) => void) | undefined;
  readCsv(bytes, (row) => {
    if (onRow) {
      if (!isBlank(row)) onRow(row);
      return;
    }
    if (row.text(0).trim().toLowerCase() !== firstColumn.toLowerCase()) {
      visit.heading?.(row);
      return;
    }
    const names = Array.from({ length: row.length }, (_, i) => row.text(i).trim());
    onRow = visit.header((name) => names.findIndex((text) => name.test(text)));
  });
  if (!onRow) {
    throw new SourceFileError('columns_missing', `The sheet has no "${firstColumn}" header row.`);
  }
}

function isBlank(row: CsvRow): boolean {
  for (let i = 0; i < row.length; i++) if (row.text(i).trim() !== '') return false;
  return true;
}

/** The cell's text without surrounding space, or `undefined` when blank. */
export function cellText(row: CsvRow, column: number): string | undefined {
  const text = row.text(column).trim();
  return text === '' ? undefined : detach(text);
}

function requireColumns(columns: Readonly<Record<string, number>>): void {
  const missing = Object.keys(columns).filter((name) => columns[name] === -1);
  if (missing.length > 0) {
    throw new SourceFileError('columns_missing', `The sheet lacks its ${missing.join(' and ')}.`);
  }
}

/**
 * Entries of one log sheet, in the sheet's order. `today` is `YYYY-MM-DD`.
 * Throws a {@link SourceFileError} when the header isn't found or no row has a
 * date that can be read.
 */
export function parseLogSheet(bytes: Uint8Array, source: LogSheet, today: string): ChangeEntry[] {
  return source.layout === 'bulk_removal'
    ? parseBulkRemoval(bytes, source)
    : parseDatedSheet(bytes, source, today);
}

function parseBulkRemoval(bytes: Uint8Array, source: LogSheet): ChangeEntry[] {
  const entries: ChangeEntry[] = [];
  readSheet(bytes, 'Journal Name', {
    header: (columnOf) => {
      const print = columnOf(/^P-ISSN$/i);
      const electronic = columnOf(/^E-ISSN$/i);
      requireColumns({ 'P-ISSN column': print, 'E-ISSN column': electronic });
      return (row) => {
        const title = cellText(row, 0);
        entries.push({
          change: source.change,
          date: BULK_REMOVAL_DATE,
          issns: issnsInText(`${row.text(print)} / ${row.text(electronic)}`),
          orderDate: BULK_REMOVAL_DATE,
          reason: BULK_REMOVAL_REASON,
          sheet: source,
          ...(title && { title }),
        });
      };
    },
  });
  return entries;
}

function parseDatedSheet(bytes: Uint8Array, source: LogSheet, today: string): ChangeEntry[] {
  const pool = new TextPool();
  const entries: ChangeEntry[] = [];
  /** Entries above the first dated row, which have no dated row above them. */
  let undated: ChangeEntry[] = [];
  let latest: string | undefined;

  readSheet(bytes, 'Journal Title', {
    header: (columnOf) => {
      const issn = columnOf(/^ISSN$/i);
      const dated = columnOf(/^Date\b/i);
      const reasons = columnOf(/^Reason$/i);
      const continuations = columnOf(/^Continuation\b/i);
      requireColumns({
        'ISSN column': issn,
        'date column': dated,
        ...(source.change === 'withdrawn' && { 'Reason column': reasons }),
      });
      return (row) => {
        const written = row.text(dated).trim();
        const date = parseLogDate(written, today);
        const title = cellText(row, 0);
        const reason = reasons < 0 ? '' : row.text(reasons);
        const continuation = continuations < 0 ? '' : row.text(continuations).trim();
        if (date) latest = pool.keep(date);
        const entry: ChangeEntry = {
          change: source.change,
          issns: issnsInText(row.text(issn)),
          orderDate: latest ?? '',
          sheet: source,
          ...(date && latest && { date: latest }),
          ...(!date && written && { dateText: pool.keep(written) }),
          ...(title && { title }),
          ...(reason.trim() && { reason: pool.keep(reason) }),
          ...(continuation && { continuation: pool.keep(continuation) }),
        };
        entries.push(entry);
        if (!latest) undated.push(entry);
        else if (undated.length > 0) {
          for (const above of undated) above.orderDate = latest;
          undated = [];
        }
      };
    },
  });
  if (!latest) {
    throw new SourceFileError('malformed', 'No row of the sheet has a date that can be read.');
  }
  return entries;
}

/** One log across its sheets. */
export class ChangeLog {
  /**
   * Newest first by `orderDate`. Within a day the sheets' own order holds, in
   * which the newest row is on top.
   */
  readonly entries: readonly ChangeEntry[];
  /** Entries by ISSN, as `NNNN-NNNC`, newest first. */
  readonly issns = new RowIndex<ChangeEntry>();
  readonly sheets: readonly Sheet[];
  /** Date of the newest entry, which is how far the log reaches. */
  readonly through: string;
  /** Entries by title, newest first. */
  readonly titles = new TitleIndex<ChangeEntry>();

  /** `parts` holds the entries of each sheet, in the order of `sheets`. */
  constructor(sheets: readonly Sheet[], parts: readonly (readonly ChangeEntry[])[]) {
    this.sheets = sheets;
    this.entries = parts
      .flat()
      .sort((a, b) => (a.orderDate === b.orderDate ? 0 : a.orderDate < b.orderDate ? 1 : -1));
    this.through = this.entries[0]?.orderDate ?? '';
    for (const entry of this.entries) {
      for (const issn of entry.issns) this.issns.add(issn, entry);
      if (entry.title) this.titles.add(entry.title, entry);
    }
  }
}
