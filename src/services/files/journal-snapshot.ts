/**
 * @fileoverview The journal CSV, parsed: one row per listed journal, with
 * lookups by ISSN and title and the subject tree the rows spell out.
 * @module services/files/journal-snapshot
 */

import {
  type CsvRow,
  detach,
  readCsv,
  SourceFileError,
  TextPool,
} from '@/services/files/csv-bytes.js';
import type { SnapshotRow, SubjectEntry, SubjectIndex } from '@/services/files/snapshot-types.js';
import { isWithin, LEVEL_SEPARATOR, parentOf } from '@/services/files/subject-path.js';
import { RowIndex, TitleIndex } from '@/services/files/title-index.js';
import { normalizeIssn } from '@/services/journals/identifiers.js';
import { highestPrices, type Price } from '@/services/journals/prices.js';
import { foldText } from '@/services/journals/title-key.js';

export interface JournalSnapshot {
  /** Day the source generated the file, `YYYY-MM-DD`, from the file's name. */
  readonly date: string;
  /** Tells one edition of the file from the next. */
  readonly fileName: string;
  /** Distinct `Other organisation` values recorded in the file. */
  readonly institutions: readonly string[];
  /** Rows by ISSN, as `NNNN-NNNC`. Two journals share one in rare cases. */
  readonly issns: RowIndex<SnapshotRow>;
  readonly rows: readonly SnapshotRow[];
  readonly subjects: SubjectIndex;
  /** Titles and alternative titles. */
  readonly titles: TitleIndex<SnapshotRow>;
}

/** The columns read, by the name in the file's header row. */
const COLUMNS = {
  title: 'Journal title',
  homepage: 'Journal URL',
  recordUrl: 'URL in DOAJ',
  alternativeTitle: 'Alternative title',
  printIssn: 'Journal ISSN (print version)',
  electronicIssn: 'Journal EISSN (online version)',
  languages: 'Languages in which the journal accepts manuscripts',
  publisher: 'Publisher',
  country: 'Country of publisher',
  institution: 'Other organisation',
  licenses: 'Journal license',
  authorKeepsCopyright: 'Author holds copyright without restrictions',
  reviewProcess: 'Review process',
  weeksToPublication: 'Average number of weeks between article submission and publication',
  hasApc: 'APC',
  apcAmount: 'APC amount',
  hasWaiver: 'Journal waiver policy (for developing country authors etc)',
  hasOtherCharges: 'Has other fees',
  preservationServices: 'Preservation Services',
  preservationLibrary: 'Preservation Service: national library',
  subjectCodes: 'LCC Codes',
  subjects: 'Subjects',
  addedAt: 'Added on Date',
  updatedAt: 'Last updated Date',
  articleRecords: 'Number of Article Records',
  latestArticleAdded: 'Most Recent Article Added',
} as const;

type Column = keyof typeof COLUMNS;

const FILE_DATE = /_(\d{4})(\d{2})(\d{2})_/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const PRICE = /^(\d+(?:\.\d+)?) ([A-Z]{3})$/;

/** Above this share of rows, values a column can't hold mean its format changed. */
const UNREADABLE_SHARE = 0.01;

/** `YYYY-MM-DD` from a name such as `doaj_journalcsv_20261121_2320_utf8.csv`. */
function dateInFileName(fileName: string): string {
  const [, year, month, day] = fileName.match(FILE_DATE) ?? [];
  const date = `${year}-${month}-${day}`;
  if (Number.isNaN(Date.parse(date))) {
    throw new SourceFileError('malformed', "The journal file's name holds no date.");
  }
  return date;
}

/**
 * Reads one record's fields by column. A blank or unreadable value is absent,
 * except in the columns that identify the journal, where it rejects the file.
 */
class JournalFields {
  readonly #columns: ReadonlyMap<Column, number>;
  readonly #row: CsvRow;
  readonly #unreadable = new Map<Column, number>();

  /** `row` must hold the header record now. The reader reuses that object for every later record. */
  constructor(row: CsvRow) {
    const positions = new Map<string, number>();
    for (let i = 0; i < row.length; i++) positions.set(row.text(i).trim(), i);
    const columns = new Map<Column, number>();
    const missing: string[] = [];
    for (const [column, name] of Object.entries(COLUMNS) as [Column, string][]) {
      const position = positions.get(name);
      if (position === undefined) missing.push(name);
      else columns.set(column, position);
    }
    if (missing.length > 0) {
      throw new SourceFileError(
        'columns_missing',
        missing.length === Object.keys(COLUMNS).length
          ? 'The answer is not the journal CSV: none of its columns are there.'
          : `The journal CSV lacks columns this server reads: ${missing.join('; ')}.`,
      );
    }
    this.#columns = columns;
    this.#row = row;
  }

  /** The field without surrounding space. Empty when blank. */
  text(column: Column): string {
    return this.#row.text(this.#columns.get(column) as number).trim();
  }

  required(column: Column): string {
    const text = this.text(column);
    if (text === '') throw this.#unexpected(column);
    return text;
  }

  matching(column: Column, pattern: RegExp): string {
    const text = this.text(column);
    if (!pattern.test(text)) throw this.#unexpected(column);
    return text;
  }

  count(column: Column): number | undefined {
    const text = this.text(column);
    if (/^\d+$/.test(text)) return Number(text);
    if (text !== '') this.#skip(column);
    return;
  }

  flag(column: Column): boolean | undefined {
    const text = this.text(column);
    if (text === 'Yes' || text === 'No') return text === 'Yes';
    if (text !== '') this.#skip(column);
    return;
  }

  issn(column: Column): string | undefined {
    const text = this.text(column);
    const issn = normalizeIssn(text);
    if (issn === undefined && text !== '') this.#skip(column);
    return issn;
  }

  instant(column: Column): string | undefined {
    const text = this.text(column);
    if (INSTANT.test(text)) return text;
    if (text !== '') this.#skip(column);
    return;
  }

  /** The highest price per currency in a cell such as `200 USD; 60000 SYP`. */
  prices(cache: Map<string, PriceCell>): readonly Price[] {
    const cell = this.text('apcAmount');
    let held = cache.get(cell);
    if (!held) {
      held = readPrices(cell);
      cache.set(cell, held);
    }
    if (!held.readable) this.#skip('apcAmount');
    return held.prices;
  }

  /** Rejects the file when a column held too many unreadable values over `rows` records. */
  checkFormat(rows: number): void {
    for (const [column, count] of this.#unreadable) {
      if (count > rows * UNREADABLE_SHARE) {
        throw new SourceFileError(
          'malformed',
          `The journal CSV holds ${count} values that can't be read under "${COLUMNS[column]}".`,
        );
      }
    }
  }

  #skip(column: Column): void {
    this.#unreadable.set(column, (this.#unreadable.get(column) ?? 0) + 1);
  }

  #unexpected(column: Column): SourceFileError {
    return new SourceFileError(
      'malformed',
      `Record ${this.#row.index + 1} of the journal CSV holds an unexpected value under "${COLUMNS[column]}".`,
    );
  }
}

interface PriceCell {
  prices: readonly Price[];
  readable: boolean;
}

function readPrices(cell: string): PriceCell {
  const quoted: Price[] = [];
  let readable = true;
  for (const quote of cell === '' ? [] : cell.split(/\s*;\s*/)) {
    const [, amount, currency] = quote.match(PRICE) ?? [];
    if (currency) quoted.push({ amount: Number(amount), currency });
    else readable = false;
  }
  return {
    prices: highestPrices(quoted).map(({ amount, currency }) => ({
      amount,
      currency: detach(currency),
    })),
    readable,
  };
}

/** One distinct pair of subject columns, shared by the journals filed that way. */
interface Filing {
  codes: readonly string[];
  journals: number;
  /** The rows' own `subjectPaths` array. */
  paths: string[];
}

/**
 * Codes are learned from the filings whose two columns have equal length, where
 * they line up one to one. The path column omits a subject whose name is part of
 * another path beside it, such as "Science" next to "Social Sciences", so a
 * known code that no path covers puts its path back.
 */
function buildSubjects(filings: Iterable<Filing>, pool: TextPool): SubjectIndex {
  const all = [...filings];
  const pathByCode = new Map<string, string>();
  const codeByPath = new Map<string, string>();
  for (const { codes, paths } of all) {
    if (codes.length !== paths.length) continue;
    paths.forEach((path, i) => {
      const code = codes[i] as string;
      pathByCode.set(code, path);
      codeByPath.set(path, code);
    });
  }

  const journalsByPath = new Map<string, number>();
  for (const { codes, journals, paths } of all) {
    for (const code of codes) {
      const path = pathByCode.get(code);
      if (path && !paths.some((held) => isWithin(held, path))) paths.push(path);
    }
    const covered = new Set<string>();
    for (const path of paths) {
      const levels = path.split(LEVEL_SEPARATOR);
      for (let depth = 1; depth < levels.length; depth++) {
        covered.add(pool.keep(levels.slice(0, depth).join(LEVEL_SEPARATOR)));
      }
      covered.add(path);
    }
    for (const path of covered) {
      journalsByPath.set(path, (journalsByPath.get(path) ?? 0) + journals);
    }
  }

  const entries = [...journalsByPath.keys()].sort().map((path): SubjectEntry => {
    const code = codeByPath.get(path);
    const parent = parentOf(path);
    return {
      journals: journalsByPath.get(path) as number,
      path,
      term:
        parent === undefined ? path : detach(path.slice(parent.length + LEVEL_SEPARATOR.length)),
      ...(code !== undefined && { code }),
      ...(parent !== undefined && { parentPath: pool.keep(parent) }),
    };
  });

  const byKey = new Map(entries.map((entry) => [foldText(entry.path), entry]));
  const byTerm = Map.groupBy(entries, (entry) => foldText(entry.term));
  for (const [term, [entry, ...others]] of byTerm) {
    // A term on two paths names neither, so only its path or code finds it.
    if (entry && others.length === 0 && !byKey.has(term)) byKey.set(term, entry);
  }
  // A term can hold the separator itself, as "Societies: secret, benevolent, etc." does.
  for (const entry of entries) {
    const levels = entry.path.split(LEVEL_SEPARATOR);
    for (let depth = 1; depth < levels.length - 1; depth++) {
      const tail = foldText(levels.slice(depth).join(LEVEL_SEPARATOR));
      if (!byKey.has(tail)) byKey.set(tail, entry);
    }
  }
  return {
    byCode: new Map(entries.flatMap((entry) => (entry.code ? [[entry.code, entry]] : []))),
    byKey,
    byPath: new Map(entries.map((entry) => [entry.path, entry])),
    entries,
  };
}

/**
 * Parses the journal CSV. Throws a {@link SourceFileError} when a column the
 * server reads is missing or changed format, or a row has no title, page URL, or
 * date added. No row is skipped: a listed journal would look unlisted.
 */
export function parseJournalCsv(bytes: Uint8Array, fileName: string): JournalSnapshot {
  const date = dateInFileName(fileName);
  const pool = new TextPool();
  const filings = new Map<string, Filing>();
  const lists = new Map<string, readonly string[]>();
  const prices = new Map<string, PriceCell>();
  const rows: SnapshotRow[] = [];
  const institutions = new Set<string>();
  const issns = new RowIndex<SnapshotRow>();
  const titles = new TitleIndex<SnapshotRow>();
  const noPrices: readonly Price[] = [];

  const list = (cell: string): readonly string[] => {
    let items = lists.get(cell);
    if (!items) {
      items = cell ? cell.split(', ').map((item) => pool.keep(item)) : [];
      lists.set(cell, items);
    }
    return items;
  };

  const readRow = (fields: JournalFields): SnapshotRow => {
    const codesCell = fields.text('subjectCodes');
    const subjectsCell = fields.text('subjects');
    const filingKey = `${codesCell}\n${subjectsCell}`;
    let filing = filings.get(filingKey);
    if (!filing) {
      filing = {
        codes: codesCell.split('|').flatMap((code) => (code ? [pool.keep(code.trim())] : [])),
        journals: 0,
        paths: subjectsCell ? subjectsCell.split(' | ').map((path) => pool.keep(path)) : [],
      };
      filings.set(filingKey, filing);
    }
    filing.journals++;

    const hasApc = fields.flag('hasApc');
    const quoted = hasApc ? fields.prices(prices) : noPrices;

    const alternativeTitle = fields.text('alternativeTitle');
    const articles = fields.count('articleRecords');
    const authorKeepsCopyright = fields.flag('authorKeepsCopyright');
    const country = fields.text('country');
    const hasOtherCharges = fields.flag('hasOtherCharges');
    const hasWaiver = fields.flag('hasWaiver');
    const homepage = fields.text('homepage');
    const institution = fields.text('institution');
    const latestAdded = fields.instant('latestArticleAdded');
    const publisher = fields.text('publisher');
    const updatedAt = fields.instant('updatedAt');
    const weeksToPublication = fields.count('weeksToPublication');
    const recordUrl = fields.matching('recordUrl', /\/[^/]+$/);
    return {
      addedAt: detach(fields.matching('addedAt', INSTANT)),
      issns: [fields.issn('printIssn') ?? [], fields.issn('electronicIssn') ?? []].flat(),
      languages: list(fields.text('languages')),
      licenses: list(fields.text('licenses')),
      preserved:
        fields.text('preservationServices') !== '' || fields.text('preservationLibrary') !== '',
      prices: quoted,
      recordId: detach(recordUrl.slice(recordUrl.lastIndexOf('/') + 1)),
      reviewProcess: list(fields.text('reviewProcess')),
      subjectPaths: filing.paths,
      title: detach(fields.required('title')),
      ...(alternativeTitle && { alternativeTitle: detach(alternativeTitle) }),
      ...(articles !== undefined && {
        articleRecords: {
          count: articles,
          ...(latestAdded && { latestAdded: detach(latestAdded) }),
        },
      }),
      ...(authorKeepsCopyright !== undefined && { authorKeepsCopyright }),
      ...(country && { country: pool.keep(country) }),
      ...(hasApc !== undefined && { hasApc }),
      ...(hasOtherCharges !== undefined && { hasOtherCharges }),
      ...(hasWaiver !== undefined && { hasWaiver }),
      ...(homepage && { homepage: detach(homepage) }),
      ...(institution && { institution: pool.keep(institution) }),
      ...(publisher && { publisher: pool.keep(publisher) }),
      ...(updatedAt && { updatedOn: pool.keep(updatedAt.slice(0, 10)) }),
      ...(weeksToPublication !== undefined && { weeksToPublication }),
    };
  };

  let fields: JournalFields | undefined;
  readCsv(bytes, (record) => {
    if (!fields) {
      fields = new JournalFields(record);
      return;
    }
    if (record.length === 1 && record.text(0) === '') return;
    const row = readRow(fields);
    rows.push(row);
    if (row.institution) institutions.add(row.institution);
    for (const issn of row.issns) issns.add(issn, row);
    titles.add(row.title, row);
    if (row.alternativeTitle) titles.add(row.alternativeTitle, row);
  });
  fields?.checkFormat(rows.length);

  return {
    // Fields only: a closure made in this scope would hold the reader, and with it the file's bytes.
    date,
    fileName: detach(fileName),
    institutions: [...institutions],
    issns,
    rows,
    subjects: buildSubjects(filings.values(), pool),
    titles,
  };
}
