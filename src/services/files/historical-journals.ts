/**
 * @fileoverview Bundled historical DOAJ journal archive: lazily loaded from
 * `assets/historical-journals.json.gz`, providing ISSN pairing, title-verified
 * change-log joins with optional live-snapshot overlay, and an offline
 * `SubjectIndex` covering active and retired LCC paths.
 * @module services/files/historical-journals
 */

import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { TextPool } from '@/services/files/csv-bytes.js';
import type { JournalSnapshot } from '@/services/files/journal-snapshot.js';
import type { SnapshotRow, SubjectEntry, SubjectIndex } from '@/services/files/snapshot-types.js';
import { LEVEL_SEPARATOR, parentOf } from '@/services/files/subject-path.js';
import { RowIndex } from '@/services/files/title-index.js';
import { normalizeIssn } from '@/services/journals/identifiers.js';
import { foldText, titleKey } from '@/services/journals/title-key.js';
import { countryCode, countryName } from '@/services/journals/vocabulary.js';

const gunzipAsync = promisify(gunzip);

/** Default bundled archive path, resolving identically from `src/` and `dist/`. */
export const HISTORICAL_ARCHIVE_URL = new URL(
  '../../../assets/historical-journals.json.gz',
  import.meta.url,
);

/**
 * Compact serialized tuple for one archived journal:
 * `[title, altTitles, issns, publisherIdx, countryIdx, subjectIdxs, asOfIdx]`.
 * `-1` denotes an absent publisher or country.
 */
export type HistoricalJournalTuple = readonly [
  title: string,
  altTitles: readonly string[],
  issns: readonly string[],
  publisherIdx: number,
  countryIdx: number,
  subjectIdxs: readonly number[],
  asOfIdx: number,
];

/** On-disk JSON format stored gzipped in `assets/historical-journals.json.gz`. */
export interface HistoricalArchiveData {
  readonly asOf: string;
  readonly countries: readonly string[];
  readonly dates: readonly string[];
  readonly journals: readonly HistoricalJournalTuple[];
  readonly publishers: readonly string[];
  readonly snapshots: readonly string[];
  readonly subjectCodes: readonly (readonly [subjectIdx: number, code: string])[];
  readonly subjects: readonly string[];
  readonly v: 1;
}

/** One journal synthesized across historical DOAJ snapshots. */
export interface HistoricalJournalRecord {
  /** Latest snapshot date holding this journal, `YYYY-MM-DD`. */
  readonly asOf: string;
  /** Canonical country name from `vocabulary.ts`. Absent when unrecorded. */
  readonly country?: string;
  /** Two-letter ISO 3166-1 country code. Absent when unrecorded. */
  readonly countryCode?: string;
  /** Valid normalized ISSNs (`NNNN-NNNC`), print first when known. */
  readonly issns: readonly string[];
  /** Publisher name from the latest clean snapshot. Absent when unrecorded. */
  readonly publisher?: string;
  /** Known LCC codes matching `subjects`, in order. Absent when none are known. */
  readonly subjectCodes?: readonly string[];
  /** Full LCC subject paths, e.g. `Social Sciences: Commerce: Business`. */
  readonly subjects: readonly string[];
  /** Latest clean primary title. */
  readonly title: string;
  /** All distinct titles (primary, alternative, and historical), `title` first. */
  readonly titles: readonly string[];
}

/** Input shape for building an in-memory fixture archive in tests. */
export interface HistoricalJournalInput {
  readonly alternativeTitles?: readonly string[] | undefined;
  readonly asOf: string;
  readonly country?: string | undefined;
  readonly issns: readonly string[];
  readonly publisher?: string | undefined;
  readonly subjects?: readonly string[] | undefined;
  readonly title: string;
}

/** Metadata joined onto a `withdrawn` or `added` change-log entry. */
export interface HistoricalMatch {
  /** Date of the winning source (`YYYY-MM-DD`). */
  readonly asOf: string;
  readonly country?: string;
  readonly countryCode?: string;
  /** Normalized ISSNs of the matched journal. */
  readonly issns: readonly string[];
  readonly publisher?: string;
  /** Whether the winning fields came from the bundled archive or a newer live snapshot. */
  readonly source: 'archive' | 'live_snapshot';
  readonly subjectCodes?: readonly string[];
  readonly subjects: readonly string[];
  readonly title: string;
}

export interface HistoricalJournalsArchive {
  /** Latest snapshot date included in the archive, `YYYY-MM-DD`. */
  readonly asOf: string;
  /**
   * Join a change-log entry (`withdrawn` or `added`) strictly on a shared
   * normalized ISSN AND a matching `titleKey`. When `liveSnapshot` holds a
   * matching journal with a strictly newer `asOf`, the live snapshot wins.
   */
  matchLogEntry(
    issns: readonly string[],
    title: string | undefined,
    liveSnapshot?: JournalSnapshot,
  ): HistoricalMatch | undefined;
  /**
   * Archived journal records holding `issn` (normalized; empty when invalid or
   * absent). Callers check `record.titles` via `titleKey` before joining logs.
   */
  pairedIssnsFor(issn: string): readonly HistoricalJournalRecord[];
  /** Every archived journal record. */
  readonly records: readonly HistoricalJournalRecord[];
  /** Chronological snapshot dates merged into the archive. */
  readonly snapshots: readonly string[];
  /** Offline `SubjectIndex` covering every historical LCC subject path and code. */
  readonly subjects: SubjectIndex;
}

const titleKeysCache = new WeakMap<HistoricalJournalRecord, string | readonly string[]>();

function titleKeysOf(record: HistoricalJournalRecord): string | readonly string[] {
  const cached = titleKeysCache.get(record);
  if (cached !== undefined) return cached;
  if (record.titles.length === 1) {
    const key = titleKey(record.title);
    titleKeysCache.set(record, key);
    return key;
  }
  const keys: string[] = [];
  for (const candidate of record.titles) {
    const key = titleKey(candidate);
    if (key && !keys.includes(key)) keys.push(key);
  }
  const stored: string | readonly string[] = keys.length === 1 ? (keys[0] ?? '') : keys;
  titleKeysCache.set(record, stored);
  return stored;
}

function recordHasTitleKey(record: HistoricalJournalRecord, wantedKey: string): boolean {
  const keys = titleKeysOf(record);
  return typeof keys === 'string' ? keys !== '' && keys === wantedKey : keys.includes(wantedKey);
}

/** Whether `record` goes (or went) by a title with the same `titleKey` as `title`. */
export function recordMatchesTitle(
  record: Pick<HistoricalJournalRecord, 'titles'>,
  title: string | undefined,
): boolean {
  if (!title) return false;
  const key = titleKey(title);
  if (key === '') return false;
  return record.titles.some((candidate) => titleKey(candidate) === key);
}

/**
 * Builds `byCode`, `byKey`, and `byPath` over sorted `SubjectEntry` records,
 * matching `journal-snapshot.ts` lookup rules (unique terms resolve directly;
 * ambiguous terms require path or code; multi-level terms containing `: ` also
 * resolve by tail).
 */
function indexSubjectEntries(entries: readonly SubjectEntry[]): SubjectIndex {
  const byKey = new Map(entries.map((entry) => [foldText(entry.path), entry]));
  const byTerm = Map.groupBy(entries, (entry) => foldText(entry.term));
  for (const [term, [entry, ...others]] of byTerm) {
    if (entry && others.length === 0 && !byKey.has(term)) byKey.set(term, entry);
  }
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

function buildSubjectIndex(
  records: readonly HistoricalJournalRecord[],
  codeByPath: ReadonlyMap<string, string>,
  pool: TextPool,
): SubjectIndex {
  const journalsByPath = new Map<string, number>();
  const lineageByPath = new Map<string, readonly string[]>();
  const lineageOf = (path: string): readonly string[] => {
    let chain = lineageByPath.get(path);
    if (!chain) {
      const levels = path.split(LEVEL_SEPARATOR);
      const ancestors: string[] = [];
      for (let depth = 1; depth < levels.length; depth++) {
        ancestors.push(pool.keep(levels.slice(0, depth).join(LEVEL_SEPARATOR)));
      }
      ancestors.push(path);
      chain = ancestors;
      lineageByPath.set(path, chain);
    }
    return chain;
  };

  for (const record of records) {
    if (record.subjects.length === 0) continue;
    if (record.subjects.length === 1) {
      const only = record.subjects[0];
      if (only !== undefined) {
        for (const path of lineageOf(only)) {
          journalsByPath.set(path, (journalsByPath.get(path) ?? 0) + 1);
        }
      }
      continue;
    }
    const covered = new Set<string>();
    for (const path of record.subjects) {
      for (const ancestor of lineageOf(path)) covered.add(ancestor);
    }
    for (const path of covered) {
      journalsByPath.set(path, (journalsByPath.get(path) ?? 0) + 1);
    }
  }
  // Keep any coded path (and its ancestors) even if no journal is filed directly on it.
  for (const path of codeByPath.keys()) {
    let current: string | undefined = path;
    while (current !== undefined) {
      const kept = pool.keep(current);
      if (!journalsByPath.has(kept)) journalsByPath.set(kept, 0);
      current = parentOf(current);
    }
  }

  const entries = [...journalsByPath.keys()].sort().map((path): SubjectEntry => {
    const code = codeByPath.get(path);
    const parent = parentOf(path);
    return {
      journals: journalsByPath.get(path) ?? 0,
      path,
      term:
        parent === undefined ? path : pool.keep(path.slice(parent.length + LEVEL_SEPARATOR.length)),
      ...(code !== undefined && { code: pool.keep(code) }),
      ...(parent !== undefined && { parentPath: pool.keep(parent) }),
    };
  });
  return indexSubjectEntries(entries);
}

const mergedIndexCache = new WeakMap<SubjectIndex, WeakMap<SubjectIndex, SubjectIndex>>();

/**
 * Merges the bundled historical `SubjectIndex` with the live `JournalSnapshot`
 * subject index when loaded. Live entries win on shared paths (keeping current
 * counts and codes, inheriting a historical code if live lacks one), while
 * retired historical paths stay resolvable. Memoized per `(historical, live)`
 * pair so downstream `vocabulary.ts` WeakMap caches stay warm.
 */
export function mergeSubjectIndexes(historical: SubjectIndex, live?: SubjectIndex): SubjectIndex {
  if (!live) return historical;
  let byLive = mergedIndexCache.get(historical);
  const cached = byLive?.get(live);
  if (cached) return cached;

  const byPath = new Map<string, SubjectEntry>();
  for (const entry of live.entries) {
    if (entry.code !== undefined) {
      byPath.set(entry.path, entry);
      continue;
    }
    const histCode = historical.byPath.get(entry.path)?.code;
    byPath.set(entry.path, histCode ? { ...entry, code: histCode } : entry);
  }
  for (const entry of historical.entries) {
    if (!byPath.has(entry.path)) byPath.set(entry.path, entry);
  }

  const entries = [...byPath.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const merged = indexSubjectEntries(entries);
  if (!byLive) {
    byLive = new WeakMap();
    mergedIndexCache.set(historical, byLive);
  }
  byLive.set(live, merged);
  return merged;
}

function canonicalCountry(
  raw: string | undefined,
  pool: TextPool,
): { country?: string; countryCode?: string } {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const code = countryCode(trimmed);
  if (code) {
    return { country: pool.keep(countryName(code)), countryCode: pool.keep(code) };
  }
  return { country: pool.keep(trimmed) };
}

function snapshotRowMatchesKey(row: SnapshotRow, key: string): boolean {
  if (titleKey(row.title) === key) return true;
  return row.alternativeTitle !== undefined && titleKey(row.alternativeTitle) === key;
}

function snapshotRowToMatch(row: SnapshotRow, liveSnapshot: JournalSnapshot): HistoricalMatch {
  const code = row.country ? countryCode(row.country) : undefined;
  const country = code ? countryName(code) : row.country;
  const subjectCodes = row.subjectPaths
    .map((path) => liveSnapshot.subjects.byPath.get(path)?.code)
    .filter((value) => value !== undefined);
  return {
    asOf: liveSnapshot.date,
    ...(country !== undefined && { country }),
    ...(code !== undefined && { countryCode: code }),
    issns: [...row.issns],
    ...(row.publisher !== undefined && { publisher: row.publisher }),
    source: 'live_snapshot',
    ...(subjectCodes.length > 0 && { subjectCodes }),
    subjects: [...row.subjectPaths],
    title: row.title,
  };
}

function archiveRecordToMatch(record: HistoricalJournalRecord): HistoricalMatch {
  return {
    asOf: record.asOf,
    ...(record.country !== undefined && { country: record.country }),
    ...(record.countryCode !== undefined && { countryCode: record.countryCode }),
    issns: [...record.issns],
    ...(record.publisher !== undefined && { publisher: record.publisher }),
    source: 'archive',
    ...(record.subjectCodes !== undefined && { subjectCodes: [...record.subjectCodes] }),
    subjects: [...record.subjects],
    title: record.title,
  };
}

function pickBestArchiveRecord(
  matches: readonly HistoricalJournalRecord[],
): HistoricalJournalRecord | undefined {
  let best: HistoricalJournalRecord | undefined;
  for (const candidate of matches) {
    if (!best) {
      best = candidate;
      continue;
    }
    if (
      candidate.asOf > best.asOf ||
      (candidate.asOf === best.asOf && candidate.issns.length > best.issns.length) ||
      (candidate.asOf === best.asOf &&
        candidate.issns.length === best.issns.length &&
        candidate.subjects.length > best.subjects.length)
    ) {
      best = candidate;
    }
  }
  return best;
}

function buildArchive(
  asOf: string,
  snapshots: readonly string[],
  records: readonly HistoricalJournalRecord[],
  codeByPath: ReadonlyMap<string, string>,
  pool: TextPool,
): HistoricalJournalsArchive {
  const byIssn = new RowIndex<HistoricalJournalRecord>();
  for (const record of records) {
    for (const issn of record.issns) byIssn.add(issn, record);
  }
  const subjects = buildSubjectIndex(records, codeByPath, pool);

  const pairedIssnsFor = (issn: string): readonly HistoricalJournalRecord[] => {
    const normalized = byIssn.has(issn) ? issn : normalizeIssn(issn);
    return normalized ? byIssn.get(normalized) : [];
  };

  const matchLogEntry = (
    issns: readonly string[],
    title: string | undefined,
    liveSnapshot?: JournalSnapshot,
  ): HistoricalMatch | undefined => {
    if (!title || issns.length === 0) return;
    const entryTitleKey = titleKey(title);
    if (entryTitleKey === '') return;

    const normalizedIssns: string[] = [];
    for (const raw of issns) {
      const normalized = byIssn.has(raw) || liveSnapshot?.issns.has(raw) ? raw : normalizeIssn(raw);
      if (normalized && !normalizedIssns.includes(normalized)) normalizedIssns.push(normalized);
    }
    if (normalizedIssns.length === 0) return;

    const archiveHits: HistoricalJournalRecord[] = [];
    for (const issn of normalizedIssns) {
      for (const hit of byIssn.get(issn)) {
        if (recordHasTitleKey(hit, entryTitleKey) && !archiveHits.includes(hit)) {
          archiveHits.push(hit);
        }
      }
    }
    const bestArchive = pickBestArchiveRecord(archiveHits);

    let liveRow: SnapshotRow | undefined;
    if (liveSnapshot) {
      for (const issn of normalizedIssns) {
        for (const row of liveSnapshot.issns.get(issn)) {
          if (snapshotRowMatchesKey(row, entryTitleKey)) {
            liveRow = row;
            break;
          }
        }
        if (liveRow) break;
      }
      // If a log entry matched an older title in the archive, check whether the live snapshot
      // carries the same journal under any of its archived titles (e.g. after a title rename).
      if (!liveRow && bestArchive && liveSnapshot.date > bestArchive.asOf) {
        for (const issn of bestArchive.issns) {
          for (const row of liveSnapshot.issns.get(issn)) {
            if (
              recordHasTitleKey(bestArchive, titleKey(row.title)) ||
              (row.alternativeTitle !== undefined &&
                recordHasTitleKey(bestArchive, titleKey(row.alternativeTitle)))
            ) {
              liveRow = row;
              break;
            }
          }
          if (liveRow) break;
        }
      }
    }

    if (liveSnapshot && liveRow && (!bestArchive || liveSnapshot.date > bestArchive.asOf)) {
      return snapshotRowToMatch(liveRow, liveSnapshot);
    }
    return bestArchive ? archiveRecordToMatch(bestArchive) : undefined;
  };

  return {
    asOf,
    matchLogEntry,
    pairedIssnsFor,
    records,
    snapshots,
    subjects,
  };
}

/** Validates parsed JSON against the v1 {@link HistoricalArchiveData} envelope shape. */
export function isHistoricalArchiveData(value: unknown): value is HistoricalArchiveData {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.v === 1 &&
    typeof candidate.asOf === 'string' &&
    Array.isArray(candidate.snapshots) &&
    Array.isArray(candidate.dates) &&
    Array.isArray(candidate.countries) &&
    Array.isArray(candidate.publishers) &&
    Array.isArray(candidate.subjects) &&
    Array.isArray(candidate.subjectCodes) &&
    Array.isArray(candidate.journals)
  );
}

const EMPTY_STRINGS: readonly string[] = [];

/** Builds a {@link HistoricalJournalsArchive} synchronously from parsed archive JSON. */
export function parseHistoricalJournals(data: HistoricalArchiveData): HistoricalJournalsArchive {
  const pool = new TextPool();
  const dates = data.dates;
  const countries = data.countries.map((raw) => canonicalCountry(raw, pool));
  const publishers = data.publishers;
  const subjectPaths = data.subjects;

  const codeByPath = new Map<string, string>();
  const codeBySubjectIdx = new Map<number, string>();
  for (const [subjectIdx, code] of data.subjectCodes) {
    const path = subjectPaths[subjectIdx];
    if (path !== undefined && code) {
      codeByPath.set(path, code);
      codeBySubjectIdx.set(subjectIdx, code);
    }
  }

  const records: HistoricalJournalRecord[] = [];
  for (const tuple of data.journals) {
    const [title, rawAlts, issns, pubIdx, countryIdx, subjIdxs, asOfIdx] = tuple;
    const asOf = dates[asOfIdx] ?? data.asOf;
    const titles: readonly string[] =
      rawAlts.length === 0 ? [title] : [title, ...rawAlts.filter((alt) => alt && alt !== title)];
    const publisher = pubIdx >= 0 ? publishers[pubIdx] : undefined;
    const countryInfo = countryIdx >= 0 ? countries[countryIdx] : undefined;

    let subjects: readonly string[] = EMPTY_STRINGS;
    let subjectCodes: string[] | undefined;
    if (subjIdxs.length > 0) {
      const paths: string[] = [];
      for (const idx of subjIdxs) {
        const path = subjectPaths[idx];
        if (path === undefined) continue;
        paths.push(path);
        const code = codeBySubjectIdx.get(idx);
        if (code !== undefined) {
          subjectCodes ??= [];
          subjectCodes.push(code);
        }
      }
      subjects = paths;
    }

    records.push({
      asOf,
      ...(countryInfo?.country !== undefined && { country: countryInfo.country }),
      ...(countryInfo?.countryCode !== undefined && { countryCode: countryInfo.countryCode }),
      issns,
      ...(publisher !== undefined && { publisher }),
      ...(subjectCodes !== undefined && { subjectCodes }),
      subjects,
      title,
      titles,
    });
  }

  return buildArchive(data.asOf, data.snapshots, records, codeByPath, pool);
}

/**
 * Builds an in-memory {@link HistoricalJournalsArchive} from plain journal
 * records. Intended for unit tests and `ServiceOptions` fixtures.
 */
export function createHistoricalJournalsArchive(
  inputs: readonly HistoricalJournalInput[],
  options: {
    asOf?: string;
    snapshots?: readonly string[];
    subjectCodes?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  } = {},
): HistoricalJournalsArchive {
  const pool = new TextPool();
  const codeByPath = new Map<string, string>();
  if (options.subjectCodes instanceof Map) {
    for (const [path, code] of options.subjectCodes) {
      codeByPath.set(pool.keep(path), pool.keep(code));
    }
  } else if (options.subjectCodes) {
    for (const [path, code] of Object.entries(options.subjectCodes)) {
      codeByPath.set(pool.keep(path), pool.keep(code));
    }
  }

  const dates = new Set<string>();
  const records: HistoricalJournalRecord[] = [];
  for (const input of inputs) {
    const title = input.title.trim();
    const issns = [...new Set(input.issns.flatMap((raw) => normalizeIssn(raw) ?? []))];
    if (!title || issns.length === 0) continue;

    const titles: string[] = [title];
    for (const alt of input.alternativeTitles ?? []) {
      const clean = alt.trim();
      if (clean && !titles.includes(clean)) titles.push(clean);
    }

    const asOf = pool.keep(input.asOf);
    dates.add(asOf);
    const countryInfo = canonicalCountry(input.country, pool);
    const publisher = input.publisher?.trim() ? pool.keep(input.publisher.trim()) : undefined;
    const subjects = [
      ...new Set((input.subjects ?? []).map((path) => pool.keep(path.trim())).filter(Boolean)),
    ];
    const subjectCodes = subjects
      .map((path) => codeByPath.get(path))
      .filter((code) => code !== undefined);

    records.push({
      asOf,
      ...(countryInfo.country !== undefined && { country: countryInfo.country }),
      ...(countryInfo.countryCode !== undefined && { countryCode: countryInfo.countryCode }),
      issns,
      ...(publisher !== undefined && { publisher }),
      ...(subjectCodes.length > 0 && { subjectCodes }),
      subjects,
      title,
      titles,
    });
  }

  const sortedDates = [...dates].sort();
  const snapshots = options.snapshots
    ? options.snapshots.map((date) => pool.keep(date))
    : sortedDates;
  const asOf = pool.keep(options.asOf ?? snapshots.at(-1) ?? '');
  return buildArchive(asOf, snapshots, records, codeByPath, pool);
}

/** Decompresses and parses a gzipped historical-journals archive buffer. */
export async function parseHistoricalJournalsGzip(
  bytes: Uint8Array,
): Promise<HistoricalJournalsArchive> {
  const inflated = await gunzipAsync(bytes);
  const parsed: unknown = JSON.parse(inflated.toString('utf8'));
  if (!isHistoricalArchiveData(parsed)) {
    throw new Error('Historical journals archive is malformed or uses an unsupported version.');
  }
  return parseHistoricalJournals(parsed);
}

let defaultArchivePromise: Promise<HistoricalJournalsArchive> | undefined;

/**
 * Lazily loads the bundled `assets/historical-journals.json.gz` archive (zero
 * startup cost, zero runtime network requests). Concurrent callers share one
 * load, and a failure clears the cache so a later call may retry. Passing a
 * custom `fileUrl` loads that file directly without caching it as the default.
 */
export function loadHistoricalJournals(fileUrl?: URL): Promise<HistoricalJournalsArchive> {
  if (fileUrl !== undefined) {
    return readFile(fileUrl).then(parseHistoricalJournalsGzip);
  }
  if (!defaultArchivePromise) {
    defaultArchivePromise = readFile(HISTORICAL_ARCHIVE_URL)
      .then(parseHistoricalJournalsGzip)
      .catch((error: unknown) => {
        defaultArchivePromise = undefined;
        throw error;
      });
  }
  return defaultArchivePromise;
}
