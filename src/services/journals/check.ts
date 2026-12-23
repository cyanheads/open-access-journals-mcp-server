/**
 * @fileoverview Checks a batch of journals: gathers what the live index, the
 * change logs, and the journal file hold about each, and puts the decision into
 * the shape callers see. Entries that ask the same share one answer, and every
 * live lookup covers the whole batch.
 * @module services/journals/check
 */

import { setImmediate } from 'node:timers/promises';
import {
  type ChangeEntry,
  type ChangeKind,
  type ChangeLog,
  LOG_SHEETS,
  newestFirst,
} from '@/services/files/change-log.js';
import { FALSE_CLAIMS_SHEET, type FalseClaimsList } from '@/services/files/false-claims.js';
import { type FileStore, JOURNAL_CSV_URL, type SourceRead } from '@/services/files/file-store.js';
import type { JournalSnapshot } from '@/services/files/journal-snapshot.js';
import {
  findReducedTitles,
  findTitlesContaining,
  TitleIndex,
} from '@/services/files/title-index.js';
import type { IndexCall, IndexService, KeyLookup } from '@/services/index-api/index-service.js';
import { recordIssns } from '@/services/index-api/mappers.js';
import type { JournalRecord } from '@/services/index-api/records.js';
import {
  type Candidate,
  decide,
  type Evidence,
  guidanceFor,
  type HistorySource,
  type JournalStatus,
  type MatchedBy,
  needsPredecessors,
  type RecordedRows,
  titleCandidates,
  type Verdict,
} from '@/services/journals/check-decision.js';
import {
  type DescribedJournal,
  describeJournal,
  type JournalDetail,
} from '@/services/journals/describe-journal.js';
import { normalizeIssn } from '@/services/journals/identifiers.js';
import { shorterTitleKeys, titleKey } from '@/services/journals/title-key.js';

/** The most entries one call answers. A full result is about three times as long as a summary. */
export const ENTRIES_PROCESSED = {
  full: 375,
  summary: 1_000,
} as const satisfies Record<JournalDetail, number>;

/** Every source a check reads, by the name its results use. */
export const CHECK_SOURCES = [
  'live_index',
  'predecessors',
  'withdrawal_log',
  'added_log',
  'false_claims_list',
  'journal_snapshot',
] as const;

export const DEFER_REASONS = ['over_cap', 'deadline', 'title_index_unavailable'] as const;

export type DeferReason = (typeof DEFER_REASONS)[number];

/** Titles suggested when no journal has exactly the one given. */
const SIMILAR_TITLES = 5;
/** Entries read, and later answered, before other calls get a turn. */
const ENTRIES_PER_TURN = 20;

const JOURNAL_SEARCH_URL = 'https://doaj.org/search/journals';

/** One journal to check, as the caller wrote it. */
export interface CheckEntry {
  issns?: string[] | undefined;
  title?: string | undefined;
}

export interface CheckedWithdrawal {
  date?: string;
  date_text?: string;
  issns: string[];
  reason?: string;
  source_name: string;
  source_url: string;
  title?: string;
}

export interface CheckedFalseClaim {
  issns: string[];
  list_updated?: string;
  matched_by: 'issn' | 'title';
  source_name: string;
  source_url: string;
  title?: string;
}

/** What every entry that asks the same is told. */
interface Answer {
  added_on?: string;
  candidates?: Candidate[];
  candidates_total?: number;
  false_claim?: CheckedFalseClaim;
  guidance?: string;
  journal?: DescribedJournal;
  matched_by?: MatchedBy;
  status: JournalStatus;
  title_matches?: boolean;
  unchecked?: HistorySource[];
  unmatched_issns?: string[];
  withdrawals?: CheckedWithdrawal[];
}

export interface CheckResult extends Answer {
  input: { issns?: string[]; title?: string };
  /** Position in the list passed in, from 0. */
  input_index: number;
  invalid_issns?: string[];
}

export interface DeferredEntry extends Pick<CheckResult, 'input' | 'input_index'> {
  reason: DeferReason;
}

export interface SourceCheck {
  as_of?: string;
  /** Whether all that this call needed of the source was read. */
  checked: boolean;
  name: (typeof CHECK_SOURCES)[number];
  url?: string;
}

export interface CheckReport {
  /** In input order, like `results`. */
  deferred: DeferredEntry[];
  results: CheckResult[];
  sources: SourceCheck[];
  /** The history sources that could not be read, for any entry. */
  unread: HistorySource[];
}

/** What an entry asks, in the form it is looked up. */
interface Question {
  /** `titleKey` of the title. Absent when there is none, or nothing in it to compare. */
  givenTitle?: string;
  issns: readonly string[];
  /** `shorterTitleKeys` of a title given without a valid ISSN. */
  shorterKeys: readonly string[];
}

/** A question with what the files hold about it. */
interface Case extends Question {
  addedUnderTitles: readonly ChangeEntry[];
  forIssns: RecordedRows;
  forTitle: RecordedRows;
  recordedTitles: ReadonlySet<string>;
  /** ISSNs recorded under any title of {@link titlesOf}. */
  titleIssns: readonly string[];
  /** The entry's own withdrawals included. */
  withdrawnUnderTitles: readonly ChangeEntry[];
}

/** The live records one call has read. */
interface Listed {
  lookup: KeyLookup<JournalRecord>;
  /** By the titles the records themselves give. */
  titles: TitleIndex<JournalRecord>;
  unread: ReadonlySet<string>;
}

/** All the evidence but the successors, which are asked for only when they could matter. */
type UndecidedEvidence = Omit<Evidence, 'successors'>;

type Outcome = { answer: Answer } | { deferred: DeferReason };

/**
 * Checks at most `ENTRIES_PROCESSED[detail]` entries and defers the rest. An
 * entry whose live lookups were not all answered is deferred too, and never
 * reported as missing.
 * @throws when no part of the live lookup could be read
 */
export async function checkJournals(
  entries: readonly CheckEntry[],
  detail: JournalDetail,
  { files, index }: { files: FileStore; index: IndexService },
  call: IndexCall,
): Promise<CheckReport> {
  const history = await readHistory(files, call);
  const taken: ReadEntry[] = [];
  for (const entry of entries.slice(0, ENTRIES_PROCESSED[detail])) {
    if (taken.length % ENTRIES_PER_TURN === 0) await setImmediate();
    taken.push(readEntry(entry));
  }

  const outcomes = new Map<string, Outcome>();
  const cases = new Map<string, Case>();
  for (const { id, question } of taken) {
    if (cases.has(id) || outcomes.has(id)) continue;
    // Most listed journals are found by title only through the journal file.
    if (!history.snapshot && question.issns.length === 0 && question.givenTitle !== undefined) {
      outcomes.set(id, { deferred: 'title_index_unavailable' });
    } else {
      cases.set(id, openCase(question, history));
    }
  }

  const wanted = [...cases.values()].flatMap(({ issns, titleIssns }) => [...issns, ...titleIssns]);
  const listed = readListed(await index.findJournalsByIssn(wanted, call));
  const pending: {
    evidence: UndecidedEvidence;
    id: string;
    predecessors: readonly string[];
    shorterKeys: readonly string[];
  }[] = [];
  for (const [id, opened] of cases) {
    const evidence = gather(opened, listed, history);
    if (evidence) {
      const { shorterKeys } = opened;
      pending.push({ evidence, id, predecessors: predecessorIssns(evidence), shorterKeys });
    } else outcomes.set(id, { deferred: 'deadline' });
  }

  const asked = pending.flatMap(({ predecessors }) => predecessors);
  const successors = await index.findSuccessors(asked, call);
  const unreadPredecessors = new Set(successors.unread);
  for (const [position, { evidence, id, predecessors, shorterKeys }] of pending.entries()) {
    // Titles nobody lists are searched for by word, and a thousand of common words take seconds.
    if (position % ENTRIES_PER_TURN === 0) await setImmediate();
    const complete: Evidence = {
      ...evidence,
      successors: distinctJournals(recordsHolding(predecessors, successors)),
      unread: predecessors.some((issn) => unreadPredecessors.has(issn))
        ? ['predecessors', ...evidence.unread]
        : evidence.unread,
    };
    outcomes.set(id, { answer: answer(complete, shorterKeys, history, detail) });
  }

  const results: CheckResult[] = [];
  const deferred: DeferredEntry[] = [];
  entries.forEach(({ issns, title }, input_index) => {
    const input = { ...(issns && { issns }), ...(title && { title }) };
    const processed = taken[input_index];
    const outcome = processed && outcomes.get(processed.id);
    if (!outcome) {
      deferred.push({ input_index, input, reason: 'over_cap' });
    } else if ('deferred' in outcome) {
      deferred.push({ input_index, input, reason: outcome.deferred });
    } else {
      const { invalidIssns } = processed;
      results.push({
        input_index,
        input,
        ...outcome.answer,
        ...(invalidIssns.length > 0 && { invalid_issns: invalidIssns }),
      });
    }
  });

  const today = call.ctx.timestamp.slice(0, 10);
  return {
    deferred,
    results,
    sources: [
      {
        name: 'live_index',
        checked: listed.lookup.unread.length === 0,
        ...(wanted.length > 0 && { as_of: today }),
        url: JOURNAL_SEARCH_URL,
      },
      {
        name: 'predecessors',
        checked: successors.unread.length === 0,
        ...(asked.length > 0 && { as_of: today }),
        url: JOURNAL_SEARCH_URL,
      },
      ...history.sources,
    ],
    unread: [
      ...(successors.unread.length > 0 ? (['predecessors'] as const) : []),
      ...history.unread,
    ],
  };
}

/** The files, as far as they could be read. */
interface History {
  added: ChangeLog | undefined;
  claims: FalseClaimsList | undefined;
  snapshot: JournalSnapshot | undefined;
  sources: readonly SourceCheck[];
  unread: readonly HistorySource[];
  withdrawn: ChangeLog | undefined;
}

async function readHistory(files: FileStore, { ctx, deadline }: IndexCall): Promise<History> {
  const waitMs = deadline.remainingMs();
  const [withdrawn, added, claims, snapshot] = await Promise.all([
    files.withdrawalLog(ctx.signal, waitMs),
    files.addedLog(ctx.signal, waitMs),
    files.falseClaims(ctx.signal, waitMs),
    files.journals(ctx.signal, waitMs),
  ]);
  return {
    added: loadedData(added),
    claims: loadedData(claims),
    snapshot: loadedData(snapshot),
    withdrawn: loadedData(withdrawn),
    sources: [
      { name: 'withdrawal_log', ...stateOf(withdrawn), ...currentSheet('withdrawn') },
      { name: 'added_log', ...stateOf(added), ...currentSheet('added') },
      { name: 'false_claims_list', ...stateOf(claims), url: FALSE_CLAIMS_SHEET.url },
      { name: 'journal_snapshot', ...stateOf(snapshot), url: JOURNAL_CSV_URL },
    ],
    unread: [
      ...(withdrawn.loaded ? [] : (['withdrawal_log'] as const)),
      ...(added.loaded ? [] : (['added_log'] as const)),
      ...(snapshot.loaded ? [] : (['journal_snapshot'] as const)),
    ],
  };
}

function loadedData<T>(read: SourceRead<T>): T | undefined {
  return read.loaded ? read.data : undefined;
}

function stateOf(read: SourceRead<unknown>): Pick<SourceCheck, 'as_of' | 'checked'> {
  return { checked: read.loaded, ...(read.loaded && read.asOf && { as_of: read.asOf }) };
}

/** The sheet of a log that still grows. A withdrawal from an older one links that sheet itself. */
function currentSheet(change: ChangeKind): Pick<SourceCheck, 'url'> {
  const [sheet] = LOG_SHEETS[change];
  return sheet ? { url: sheet.url } : {};
}

interface ReadEntry {
  /** The same for entries that ask the same. */
  id: string;
  invalidIssns: string[];
  question: Question;
}

function readEntry({ issns = [], title = '' }: CheckEntry): ReadEntry {
  const valid = new Set<string>();
  const invalidIssns: string[] = [];
  for (const given of issns) {
    const issn = normalizeIssn(given);
    if (issn) valid.add(issn);
    else invalidIssns.push(given);
  }
  const givenTitle = titleKey(title);
  const shorterKeys = valid.size > 0 ? [] : shorterTitleKeys(title);
  // Each shorter key begins the key of the title, so its length tells which one it is.
  const id = [[...valid].join(' '), givenTitle, ...shorterKeys.map((key) => key.length)].join('\n');
  const question = { issns: [...valid], shorterKeys, ...(givenTitle && { givenTitle }) };
  return { id, invalidIssns, question };
}

interface KeyedRows<T> {
  get(key: string): readonly T[] | undefined;
}

/** Rows under any of the keys, each once. */
function rowsUnder<T>(rows: KeyedRows<T> | undefined, keys: Iterable<string>): T[] {
  return rows ? [...new Set(Array.from(keys, (key) => rows.get(key) ?? []).flat())] : [];
}

function recorded(
  { added, snapshot, withdrawn }: History,
  by: 'issns' | 'titles',
  keys: Iterable<string>,
): RecordedRows {
  const wanted = [...keys];
  return {
    added: rowsUnder(added?.[by], wanted),
    snapshot: rowsUnder(snapshot?.[by], wanted),
    withdrawn: newestFirst(rowsUnder(withdrawn?.[by], wanted)),
  };
}

function openCase(question: Question, history: History): Case {
  const { givenTitle, issns } = question;
  const forIssns = recorded(history, 'issns', issns);
  const recordedTitles = new Set(
    [
      ...[...forIssns.added, ...forIssns.withdrawn].map((entry) => entry.title),
      ...forIssns.snapshot.flatMap((row) => [row.title, row.alternativeTitle]),
    ].flatMap((title) => (title && titleKey(title)) || []),
  );
  const underTitles = recorded(history, 'titles', titlesOf({ ...question, recordedTitles }));
  return {
    ...question,
    addedUnderTitles: underTitles.added,
    forIssns,
    forTitle: recorded(history, 'titles', givenTitle === undefined ? [] : [givenTitle]),
    recordedTitles,
    titleIssns: issnsOf(underTitles),
    withdrawnUnderTitles: underTitles.withdrawn,
  };
}

/** Keys of the title given and of every title recorded for the ISSNs. */
function titlesOf({
  givenTitle,
  recordedTitles,
}: Pick<Evidence, 'givenTitle' | 'recordedTitles'>): ReadonlySet<string> {
  return new Set([...(givenTitle === undefined ? [] : [givenTitle]), ...recordedTitles]);
}

/** ISSNs the rows hold, without the few that a log misspells: no journal can be looked up by those. */
function issnsOf({ added, snapshot, withdrawn }: RecordedRows): string[] {
  const issns = [...snapshot, ...added, ...withdrawn].flatMap((row) => row.issns);
  return [...new Set(issns.flatMap((issn) => normalizeIssn(issn) ?? []))];
}

function readListed(lookup: KeyLookup<JournalRecord>): Listed {
  const titles = new TitleIndex<JournalRecord>();
  for (const record of eachOnce([...lookup.found.values()].flat())) {
    titles.add(record.bibjson.title, record);
    if (record.bibjson.alternative_title) titles.add(record.bibjson.alternative_title, record);
  }
  return { lookup, titles, unread: new Set(lookup.unread) };
}

/** `undefined` when one of the entry's lookups was not answered. */
function gather(
  opened: Case,
  live: Listed,
  { snapshot, unread, withdrawn }: History,
): UndecidedEvidence | undefined {
  const { forIssns, forTitle, givenTitle, issns, recordedTitles, titleIssns } = opened;
  if ([...issns, ...titleIssns].some((issn) => live.unread.has(issn))) return;

  const listed = recordsHolding(issns, live.lookup);
  const listedIds = new Set(listed.map((record) => record.id));
  const sameTitle = eachOnce([
    ...recordsHolding(titleIssns, live.lookup),
    ...rowsUnder(live.titles, titlesOf(opened)),
  ]).filter((record) => !listedIds.has(record.id));
  const connected = new Set([...issns, ...[...listed, ...sameTitle].flatMap(recordIssns)]);
  const isApart = (entry: ChangeEntry) => !entry.issns.some((issn) => connected.has(issn));
  const answering = issns.length > 0 ? listed : sameTitle;
  return {
    forIssns,
    forTitle,
    ...(givenTitle !== undefined && { givenTitle }),
    issns,
    journalWithdrawals: newestFirst(rowsUnder(withdrawn?.issns, answering.flatMap(recordIssns))),
    listed: distinctJournals(listed),
    recordedTitles,
    sameTitle: distinctJournals(sameTitle),
    ...(snapshot && { snapshotDate: snapshot.date }),
    titleAdditions: opened.addedUnderTitles.filter(isApart),
    titleWithdrawals: opened.withdrawnUnderTitles.filter(isApart),
    unread,
  };
}

/** The ISSNs a successor would name, or none when no successor could change the answer. */
function predecessorIssns(evidence: UndecidedEvidence): readonly string[] {
  if (!needsPredecessors(evidence)) return [];
  return evidence.issns.length > 0 ? evidence.issns : issnsOf(evidence.forTitle);
}

function recordsHolding(
  issns: readonly string[],
  { found }: KeyLookup<JournalRecord>,
): JournalRecord[] {
  return eachOnce(rowsUnder(found, issns));
}

/** By ID, because a journal whose two ISSNs fell into different requests was read twice. */
function eachOnce(records: readonly JournalRecord[]): JournalRecord[] {
  return [...new Map(records.map((record) => [record.id, record])).values()];
}

/**
 * DOAJ can hold one journal as two records with the same ISSNs, as its journal
 * file does for two of them. Counted apart, they would make it look ambiguous.
 */
function distinctJournals(records: readonly JournalRecord[]): JournalRecord[] {
  const byIssns = new Map<string, JournalRecord>();
  for (const record of records) {
    const key = recordIssns(record).sort().join(' ') || record.id;
    if (!byIssns.has(key)) byIssns.set(key, record);
  }
  return [...byIssns.values()];
}

function answer(
  evidence: Evidence,
  shorterKeys: readonly string[],
  history: History,
  detail: JournalDetail,
): Answer {
  const verdict = decide(evidence);
  const { givenTitle } = evidence;
  const { addedOn, journal, matchedBy, titleMatches, unmatchedIssns } = verdict;
  const { falseClaim, otherClaimIssns } = findFalseClaim(history.claims, evidence, verdict);
  const similar =
    verdict.finding === 'title_unknown' && givenTitle !== undefined
      ? findSimilarTitles(givenTitle, shorterKeys, history)
      : undefined;
  const guidance = guidanceFor(verdict, {
    byShorterTitle: similar?.byShorterTitle,
    falseClaimBy: falseClaim?.matched_by,
    otherClaimIssns,
    titleGiven: givenTitle !== undefined,
  });
  const candidates = similar?.candidates ?? verdict.candidates;
  // A listed verdict stands without the journal file, but part of the full detail comes from it.
  const lacksFileFacts = detail === 'full' && verdict.status === 'listed' && !history.snapshot;
  const unchecked = new Set<HistorySource>([
    ...verdict.unchecked,
    ...(lacksFileFacts ? (['journal_snapshot'] as const) : []),
  ]);
  return {
    status: verdict.status,
    ...(matchedBy && { matched_by: matchedBy }),
    ...(journal && { journal: describeJournal(journal, history.snapshot, detail) }),
    ...(unmatchedIssns.length > 0 && { unmatched_issns: [...unmatchedIssns] }),
    ...(titleMatches !== undefined && { title_matches: titleMatches }),
    ...(candidates.length > 0 && { candidates: [...candidates] }),
    ...(similar && { candidates_total: similar.total }),
    ...(verdict.withdrawals.length > 0 && {
      withdrawals: verdict.withdrawals.map(describeWithdrawal),
    }),
    ...(addedOn && { added_on: addedOn }),
    ...(falseClaim && { false_claim: falseClaim }),
    ...(unchecked.size > 0 && { unchecked: [...unchecked] }),
    ...(guidance && { guidance }),
  };
}

/**
 * By ISSN when both sides have one. A title alone connects them only when the
 * list gives no ISSN or the journal's own are not known, because different
 * journals share titles. A claim by such a namesake is no claim by this journal,
 * but a caller who found the journal by its title may have meant the other one.
 */
function findFalseClaim(
  claims: FalseClaimsList | undefined,
  evidence: Evidence,
  verdict: Verdict,
): { falseClaim?: CheckedFalseClaim; otherClaimIssns?: readonly string[] } {
  if (!claims) return {};
  const held = identifiedIssns(evidence, verdict);
  const underTitle = rowsUnder(claims.titles, titlesOf(evidence));
  const [byIssn] = rowsUnder(claims.issns, held);
  const claim = byIssn ?? underTitle.find(({ issns }) => held.length === 0 || issns.length === 0);
  if (!claim) {
    const isSettled = evidence.issns.length > 0 && verdict.matchedBy !== undefined;
    return isSettled
      ? {}
      : { otherClaimIssns: [...new Set(underTitle.flatMap(({ issns }) => issns))] };
  }
  return {
    falseClaim: {
      ...(claim.title && { title: claim.title }),
      issns: [...claim.issns],
      matched_by: byIssn ? 'issn' : 'title',
      ...(claims.updatedOn && { list_updated: claims.updatedOn }),
      source_name: claims.sheet.name,
      source_url: claims.sheet.url,
    },
  };
}

/** The ISSNs known to be the journal's. A successor's own say nothing about the one asked about. */
function identifiedIssns(
  { forTitle, issns }: Evidence,
  { journal, matchedBy, status }: Verdict,
): readonly string[] {
  if (status === 'listed' && journal) return [...issns, ...recordIssns(journal)];
  if (issns.length > 0 || matchedBy === undefined) return issns;
  return issnsOf(forTitle);
}

/** Journals of the titles that hold every word given or, when none does, of a title it could stand for. */
function findSimilarTitles(key: string, shorterKeys: readonly string[], history: History) {
  const indexes = [
    history.snapshot?.titles,
    history.added?.titles,
    history.withdrawn?.titles,
  ].filter((titles) => titles !== undefined);
  const holding = findTitlesContaining(key, indexes, SIMILAR_TITLES);
  const { keys, total } =
    holding.total > 0 ? holding : findReducedTitles({ key, shorterKeys }, indexes, SIMILAR_TITLES);
  return {
    byShorterTitle: holding.total === 0 && total > 0,
    candidates: keys.flatMap((key) => titleCandidates(recorded(history, 'titles', [key]))),
    total,
  };
}

function describeWithdrawal(entry: ChangeEntry): CheckedWithdrawal {
  const { date, dateText, issns, reason, sheet, title } = entry;
  return {
    ...(date && { date }),
    ...(dateText && { date_text: dateText }),
    ...(reason && { reason }),
    ...(title && { title }),
    issns: [...issns],
    source_name: sheet.name,
    source_url: sheet.url,
  };
}
