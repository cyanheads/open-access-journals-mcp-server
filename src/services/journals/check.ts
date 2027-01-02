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
import {
  type HistoricalJournalRecord,
  type HistoricalJournalsArchive,
  recordMatchesTitle,
} from '@/services/files/historical-journals.js';
import type { JournalSnapshot } from '@/services/files/journal-snapshot.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import {
  findAbbreviatedTitles,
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
  isSuperseded,
  type JournalStatus,
  lastKnownListed,
  listedCandidate,
  type MatchedBy,
  needsPredecessors,
  type PairedIssnEvidence,
  type RecordedRows,
  type SimilarMatchKind,
  titleCandidates,
  type Verdict,
} from '@/services/journals/check-decision.js';
import {
  type DescribedJournal,
  describeJournal,
  type JournalDetail,
} from '@/services/journals/describe-journal.js';
import { extractIssnsFromTitle, normalizeIssn } from '@/services/journals/identifiers.js';
import { shorterTitleKeys, titleKey, unbracketedTitleKey } from '@/services/journals/title-key.js';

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
/** Most distinct new candidate ISSNs looked up live in Stage 5 per call. */
const CANDIDATE_LIVE_ISSNS_CAP = 500;
/** Entries read, and later answered, before other calls get a turn. */
const ENTRIES_PER_TURN = 20;

/** Most distinct valid ISSNs read from a title when `issns` is omitted. */
const MAX_EXTRACTED_ISSNS = 4;

const JOURNAL_SEARCH_URL = 'https://doaj.org/search/journals';
const issnConjunction = new Intl.ListFormat('en', { type: 'conjunction' });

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
  /** `titleKey` with trailing bracketed parts dropped, for abbreviation matching. */
  abbreviatedKey: string;
  /** `titleKey` of the title. Absent when there is none, or nothing in it to compare. */
  givenTitle?: string;
  issns: readonly string[];
  /** `shorterTitleKeys` of a given title. */
  shorterKeys: readonly string[];
}

/** One historical-archive pairing for an unlisted input ISSN. */
interface HistoricalPairing {
  inputIssn: string;
  record: HistoricalJournalRecord;
  siblings: readonly string[];
}

/** A question with what the files hold about it. */
interface Case extends Question {
  addedUnderTitles: readonly ChangeEntry[];
  forIssns: RecordedRows;
  forTitle: RecordedRows;
  /** Historical-archive pairings for unlisted input ISSNs (not in the live snapshot). */
  historicalPairings: readonly HistoricalPairing[];
  /** Distinct archived sibling ISSNs to check live in Stage 3 for unlisted input ISSNs. */
  historicalSiblingIssns: readonly string[];
  /** Unsuperseded withdrawals under cross-title re-addition titles for title-only entries. */
  readdedTitleWithdrawals: readonly ChangeEntry[];
  /** Valid ISSNs of `readdedTitleWithdrawals`, checked live in Stage 3 without joining `sameTitle`. */
  readdedWithdrawalIssns: readonly string[];
  recordedTitles: ReadonlySet<string>;
  /** ISSNs recorded under any title of {@link titlesOf}, plus unsuperseded cross-title withdrawals for title-only entries. */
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
    taken.push(readEntry(entry, history));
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

  const openedCases = [...cases.values()];
  const hasUnlistedIssn = openedCases.some(({ issns }) =>
    issns.some((issn) => !history.snapshot?.issns.has(issn)),
  );
  const historicalArchive = hasUnlistedIssn
    ? await files.historicalJournals(call.ctx.signal)
    : undefined;
  if (historicalArchive) {
    for (const opened of openedCases) {
      attachHistoricalPairings(opened, history, historicalArchive);
    }
  }

  const wanted = [
    ...openedCases.flatMap(({ issns, readdedWithdrawalIssns, titleIssns }) => [
      ...issns,
      ...titleIssns,
      ...readdedWithdrawalIssns,
    ]),
    ...openedCases.flatMap(({ historicalSiblingIssns }) => historicalSiblingIssns),
  ];
  const listed = readListed(await index.findJournalsByIssn(wanted, call));
  const pending: {
    abbreviatedKey: string;
    evidence: UndecidedEvidence;
    id: string;
    predecessors: readonly string[];
    shorterKeys: readonly string[];
  }[] = [];
  for (const [id, opened] of cases) {
    const evidence = gather(opened, listed, history);
    if (evidence) {
      const { abbreviatedKey, shorterKeys } = opened;
      pending.push({
        abbreviatedKey,
        evidence,
        id,
        predecessors: predecessorIssns(evidence),
        shorterKeys,
      });
    } else outcomes.set(id, { deferred: 'deadline' });
  }

  const asked = pending.flatMap(({ predecessors }) => predecessors);
  const successors = await index.findSuccessors(asked, call);
  const unreadPredecessors = new Set(successors.unread);
  const decided: DecidedItem[] = [];
  for (const [
    position,
    { abbreviatedKey, evidence, id, predecessors, shorterKeys },
  ] of pending.entries()) {
    // Titles nobody lists are searched for by word, and a thousand of common words take seconds.
    if (position % ENTRIES_PER_TURN === 0) await setImmediate();
    const complete: Evidence = {
      ...evidence,
      successors: distinctJournals(recordsHolding(predecessors, successors)),
      unread: predecessors.some((issn) => unreadPredecessors.has(issn))
        ? ['predecessors', ...evidence.unread]
        : evidence.unread,
    };
    decided.push(prepareDecision(id, complete, shorterKeys, abbreviatedKey, history));
  }

  // Stage 5: optional live lookup for candidate ISSNs, strictly after primary & predecessor lookups.
  const stage3ByIssn = indexRecordsByIssn(listed.lookup.found);
  const stage3Resolved = new Set(wanted.filter((issn) => !listed.unread.has(issn)));
  const isResolvedInStage3 = (issn: string) => stage3Resolved.has(issn) || stage3ByIssn.has(issn);

  const candidateWanted: string[] = [];
  const candidateWantedSet = new Set<string>();
  let capReached = false;
  for (const item of decided) {
    if (capReached) break;
    const targets = candidatesNeedingLiveCheck(item, stage3Resolved);
    for (const candidate of targets) {
      const validIssns = candidate.issns.flatMap((issn) => normalizeIssn(issn) ?? []);
      const needed = validIssns.filter(
        (issn) => !isResolvedInStage3(issn) && !candidateWantedSet.has(issn),
      );
      if (needed.length === 0) continue;
      if (candidateWanted.length + needed.length > CANDIDATE_LIVE_ISSNS_CAP) {
        capReached = true;
        break;
      }
      for (const issn of needed) {
        candidateWanted.push(issn);
        candidateWantedSet.add(issn);
      }
    }
  }

  const candidateLookup: KeyLookup<JournalRecord> =
    candidateWanted.length > 0
      ? await index.findJournalsByIssn(candidateWanted, call, { sideRead: true })
      : { found: new Map(), unread: [] };

  const liveByIssn = indexRecordsByIssn(listed.lookup.found, candidateLookup.found);
  const candidateUnread = new Set(candidateLookup.unread);
  const resolvedIssns = new Set([
    ...stage3Resolved,
    ...candidateWanted.filter((issn) => !candidateUnread.has(issn)),
  ]);

  for (const item of decided) {
    outcomes.set(item.id, {
      answer: buildAnswer(item, { history, detail, liveByIssn, resolvedIssns, stage3Resolved }),
    });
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
      const { extractedIssns, invalidIssns } = processed;
      const guidance = prependExtractedGuidance(extractedIssns, outcome.answer.guidance);
      results.push({
        input_index,
        input,
        ...outcome.answer,
        ...(guidance !== undefined && { guidance }),
        ...(invalidIssns.length > 0 && { invalid_issns: invalidIssns }),
      });
    }
  });

  const today = call.ctx.timestamp.slice(0, 10);
  const readAnyPredecessor = asked.some((issn) => !unreadPredecessors.has(issn));
  return {
    deferred,
    results,
    sources: [
      {
        name: 'live_index',
        checked:
          listed.lookup.unread.length === 0 && candidateLookup.unread.length === 0 && !capReached,
        ...(resolvedIssns.size > 0 && { as_of: today }),
        url: JOURNAL_SEARCH_URL,
      },
      {
        name: 'predecessors',
        checked: successors.unread.length === 0,
        ...(readAnyPredecessor && { as_of: today }),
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
  /** Valid ISSNs read out of `title` when `issns` was omitted and no exact title matched. */
  extractedIssns: readonly string[];
  /** The same for entries that ask the same. */
  id: string;
  invalidIssns: string[];
  question: Question;
}

function hasExactTitleMatch(key: string, history: History): boolean {
  return Boolean(
    history.snapshot?.titles.has(key) ||
      history.added?.titles.has(key) ||
      history.withdrawn?.titles.has(key) ||
      history.claims?.titles.has(key),
  );
}

function prependExtractedGuidance(
  extractedIssns: readonly string[],
  guidance: string | undefined,
): string | undefined {
  if (extractedIssns.length === 0) return guidance;
  const label = extractedIssns.length === 1 ? 'ISSN' : 'ISSNs';
  const note = `Read ${label} ${issnConjunction.format(extractedIssns)} from the title.`;
  return guidance ? `${note} ${guidance}` : note;
}

function readEntry({ issns, title = '' }: CheckEntry, history: History): ReadEntry {
  const valid = new Set<string>();
  const invalidIssns: string[] = [];
  for (const given of issns ?? []) {
    const issn = normalizeIssn(given);
    if (issn) valid.add(issn);
    else invalidIssns.push(given);
  }
  let extractedIssns: readonly string[] = [];
  let effectiveTitle = title;
  const rawTitleKey = titleKey(title);
  if (
    issns === undefined &&
    history.snapshot !== undefined &&
    rawTitleKey !== '' &&
    !hasExactTitleMatch(rawTitleKey, history)
  ) {
    const extracted = extractIssnsFromTitle(title, MAX_EXTRACTED_ISSNS);
    if (extracted) {
      extractedIssns = extracted.issns;
      for (const issn of extracted.issns) valid.add(issn);
      effectiveTitle = extracted.title ?? '';
    }
  }
  const givenTitle = effectiveTitle === title ? rawTitleKey : titleKey(effectiveTitle);
  const shorterKeys = givenTitle ? shorterTitleKeys(effectiveTitle) : [];
  const abbreviatedKey = givenTitle ? unbracketedTitleKey(effectiveTitle) : '';
  // Each shorter key begins the key of the title, so its length tells which one it is;
  // abbreviatedKey separates trailing brackets from other separators with the same words.
  const id = [
    [...valid].join(' '),
    givenTitle,
    abbreviatedKey,
    ...shorterKeys.map((key) => key.length),
  ].join('\n');
  const question: Question = {
    abbreviatedKey,
    issns: [...valid],
    shorterKeys,
    ...(givenTitle && { givenTitle }),
  };
  return { extractedIssns, id, invalidIssns, question };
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
  const forTitle = recorded(history, 'titles', givenTitle === undefined ? [] : [givenTitle]);
  const baseTitleIssns = issnsOf(underTitles);
  const withdrawnUnderTitles =
    issns.length === 0 && !hasUnsupersededOwnWithdrawal(forTitle, underTitles.withdrawn, history)
      ? withCrossTitleWithdrawals(underTitles.withdrawn, baseTitleIssns, history)
      : underTitles.withdrawn;
  const readdedTitleWithdrawals =
    issns.length === 0 && givenTitle !== undefined
      ? findReaddedTitleWithdrawals(forTitle, withdrawnUnderTitles, givenTitle, history)
      : [];
  return {
    ...question,
    addedUnderTitles: underTitles.added,
    forIssns,
    forTitle,
    historicalPairings: [],
    historicalSiblingIssns: [],
    readdedTitleWithdrawals,
    readdedWithdrawalIssns: issnsOf({
      added: [],
      snapshot: [],
      withdrawn: readdedTitleWithdrawals,
    }),
    recordedTitles,
    titleIssns:
      withdrawnUnderTitles === underTitles.withdrawn
        ? baseTitleIssns
        : issnsOf({ ...underTitles, withdrawn: withdrawnUnderTitles }),
    withdrawnUnderTitles,
  };
}

/**
 * Finds unsuperseded withdrawals under titles that a title-only entry's ISSNs
 * were later re-added under (bridging print/electronic ISSN splits across
 * title changes). Filtered by the cross-title addition date and each entry's
 * own transitive history so older or re-added journals are excluded upfront.
 */
function findReaddedTitleWithdrawals(
  forTitle: RecordedRows,
  withdrawnUnderTitles: readonly ChangeEntry[],
  givenTitle: string,
  history: History,
): readonly ChangeEntry[] {
  if (!history.withdrawn) return [];
  const seed: RecordedRows = {
    added: forTitle.added,
    snapshot: forTitle.snapshot,
    withdrawn: withdrawnUnderTitles,
  };
  if (issnsOf(seed).length === 0) return [];
  const expanded = expandHistoryByIssns(seed, history);
  const readdedTitleMinDate = new Map<string, string>();
  const noteTitle = (title: string | undefined, date: string | undefined) => {
    if (!date) return;
    const key = titleKey(title ?? '');
    if (!key || key === givenTitle) return;
    const current = readdedTitleMinDate.get(key);
    if (current === undefined || date < current) readdedTitleMinDate.set(key, date);
  };
  for (const row of expanded.added) noteTitle(row.title, row.date);
  if (history.snapshot?.date) {
    for (const row of expanded.snapshot) {
      noteTitle(row.title, history.snapshot.date);
      noteTitle(row.alternativeTitle, history.snapshot.date);
    }
  }
  if (readdedTitleMinDate.size === 0) return [];
  const seen = new Set(withdrawnUnderTitles);
  const matched = rowsUnder(history.withdrawn.titles, readdedTitleMinDate.keys()).filter(
    (entry) => {
      if (seen.has(entry)) return false;
      const minDate = readdedTitleMinDate.get(titleKey(entry.title ?? ''));
      if (minDate === undefined || entry.orderDate < minDate) return false;
      const ownHistory = expandHistoryByIssns(
        { added: [], snapshot: [], withdrawn: [entry] },
        history,
      );
      return !isSuperseded(entry, lastKnownListed(ownHistory, history.snapshot?.date));
    },
  );
  return matched.length > 0 ? newestFirst(matched) : [];
}

/**
 * Whether any withdrawal under the queried title is unsuperseded under both
 * `forTitle` and its own ISSN-expanded history. When true, cross-title
 * withdrawals sharing an ISSN are not unioned into `withdrawnUnderTitles`, so
 * mistyped ISSNs cannot precede an own withdrawal or split it into `ambiguous`.
 */
function hasUnsupersededOwnWithdrawal(
  forTitle: RecordedRows,
  ownWithdrawals: readonly ChangeEntry[],
  history: History,
): boolean {
  if (ownWithdrawals.length === 0) return false;
  const snapshotDate = history.snapshot?.date;
  const forTitleLastListed = lastKnownListed(forTitle, snapshotDate);
  return ownWithdrawals.some((entry) => {
    if (isSuperseded(entry, forTitleLastListed)) return false;
    const ownHistory = expandHistoryByIssns(
      { added: [], snapshot: [], withdrawn: [entry] },
      history,
    );
    return !isSuperseded(entry, lastKnownListed(ownHistory, snapshotDate));
  });
}

/**
 * Unions unsuperseded withdrawals logged under another title for any ISSN tied
 * to a title-only entry. Superseded cross-title entries are excluded so an older
 * removal before a re-addition cannot split one journal into ambiguous.
 */
function withCrossTitleWithdrawals(
  sameTitle: readonly ChangeEntry[],
  titleIssns: readonly string[],
  history: History,
): readonly ChangeEntry[] {
  if (titleIssns.length === 0 || !history.withdrawn) return sameTitle;
  const seen = new Set(sameTitle);
  const extra = rowsUnder(history.withdrawn.issns, titleIssns).filter((entry) => {
    if (seen.has(entry)) return false;
    const entryIssns = entry.issns.flatMap((issn) => normalizeIssn(issn) ?? []);
    if (entryIssns.length === 0) return false;
    const connectedHistory = expandHistoryByIssns(
      { added: [], snapshot: [], withdrawn: [entry] },
      history,
    );
    return !isSuperseded(entry, lastKnownListed(connectedHistory, history.snapshot?.date));
  });
  return extra.length > 0 ? newestFirst([...sameTitle, ...extra]) : sameTitle;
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

/** Expands `seed` transitively across all rows in `history` sharing any normalized ISSN. */
function expandHistoryByIssns(seed: RecordedRows, history: History): RecordedRows {
  const seen = new Set(issnsOf(seed));
  let frontier = [...seen];
  const snapshot = new Set<NonNullable<History['snapshot']>['rows'][number]>();
  const added = new Set<ChangeEntry>();
  const withdrawn = new Set<ChangeEntry>();
  while (frontier.length > 0) {
    const batch = recorded(history, 'issns', frontier);
    frontier = [];
    for (const row of batch.snapshot) snapshot.add(row);
    for (const row of batch.added) added.add(row);
    for (const row of batch.withdrawn) withdrawn.add(row);
    for (const issn of issnsOf(batch)) {
      if (!seen.has(issn)) {
        seen.add(issn);
        frontier.push(issn);
      }
    }
  }
  return {
    added: [...added],
    snapshot: [...snapshot],
    withdrawn: newestFirst([...withdrawn]),
  };
}

/**
 * Looks up historical-archive sibling ISSNs for input ISSNs absent from the
 * live journal snapshot. Journals already present in `history.snapshot` add
 * zero extra Stage 3 ISSNs.
 */
function attachHistoricalPairings(
  opened: Case,
  history: History,
  archive: HistoricalJournalsArchive,
): void {
  if (opened.issns.length === 0) return;
  const inputSet = new Set(opened.issns);
  const pairings: HistoricalPairing[] = [];
  const siblingIssns = new Set<string>();
  for (const inputIssn of opened.issns) {
    if (history.snapshot?.issns.has(inputIssn)) continue;
    for (const record of archive.pairedIssnsFor(inputIssn)) {
      const siblings = record.issns.filter((issn) => !inputSet.has(issn));
      if (siblings.length === 0) continue;
      pairings.push({ inputIssn, record, siblings });
      for (const sibling of siblings) siblingIssns.add(sibling);
    }
  }
  if (pairings.length === 0) return;
  opened.historicalPairings = pairings;
  opened.historicalSiblingIssns = [...siblingIssns];
}

/** `undefined` when one of the entry's lookups was not answered. */
function gather(opened: Case, live: Listed, history: History): UndecidedEvidence | undefined {
  const { snapshot, unread, withdrawn } = history;
  const {
    forIssns,
    forTitle,
    givenTitle,
    historicalPairings,
    historicalSiblingIssns,
    issns,
    readdedWithdrawalIssns,
    recordedTitles,
    titleIssns,
  } = opened;
  if (
    [...issns, ...titleIssns, ...readdedWithdrawalIssns, ...historicalSiblingIssns].some((issn) =>
      live.unread.has(issn),
    )
  ) {
    return;
  }

  const listed = recordsHolding(issns, live.lookup);
  const listedIds = new Set(listed.map((record) => record.id));
  const sameTitle = eachOnce([
    ...recordsHolding(titleIssns, live.lookup),
    ...rowsUnder(live.titles, titlesOf(opened)),
  ]).filter((record) => !listedIds.has(record.id));
  const paired = gatherPairedEvidence(historicalPairings, listedIds, live, history);
  const connected = new Set([...issns, ...[...listed, ...sameTitle].flatMap(recordIssns)]);
  const isApart = (entry: ChangeEntry) => !entry.issns.some((issn) => connected.has(issn));
  const answering = issns.length > 0 ? listed : sameTitle;
  const titleWithdrawals = opened.withdrawnUnderTitles.filter(isApart);
  const readdedTitleWithdrawals = opened.readdedTitleWithdrawals.filter(
    (entry) =>
      isApart(entry) &&
      !entry.issns.some((issn) => {
        const normalized = normalizeIssn(issn);
        return normalized !== undefined && (live.lookup.found.get(normalized)?.length ?? 0) > 0;
      }),
  );
  const candidateSeed = titleRows({ forTitle, titleWithdrawals });
  const titleCandidateHistory =
    issnsOf(candidateSeed).length > 0 ? expandHistoryByIssns(candidateSeed, history) : undefined;
  return {
    forIssns,
    forTitle,
    ...(givenTitle !== undefined && { givenTitle }),
    issns,
    journalWithdrawals: newestFirst(rowsUnder(withdrawn?.issns, answering.flatMap(recordIssns))),
    listed: distinctJournals(listed),
    ...(paired && { paired }),
    ...(readdedTitleWithdrawals.length > 0 && { readdedTitleWithdrawals }),
    recordedTitles,
    sameTitle: distinctJournals(sameTitle),
    ...(snapshot && { snapshotDate: snapshot.date }),
    titleAdditions: opened.addedUnderTitles.filter(isApart),
    ...(titleCandidateHistory && { titleCandidateHistory }),
    titleWithdrawals,
    unread,
  };
}

function gatherPairedEvidence(
  pairings: readonly HistoricalPairing[],
  listedIds: ReadonlySet<string>,
  live: Listed,
  history: History,
): PairedIssnEvidence | undefined {
  if (pairings.length === 0) return;
  const liveRecords: JournalRecord[] = [];
  const liveInputIssns = new Set<string>();
  const liveSiblingIssns = new Set<string>();
  const liveLinks: { inputIssn: string; siblingIssn: string }[] = [];
  const liveLinkSeen = new Set<string>();
  const added: ChangeEntry[] = [];
  const addedSeen = new Set<ChangeEntry>();
  const snapshot: SnapshotRow[] = [];
  const snapshotSeen = new Set<SnapshotRow>();
  const withdrawn: { entry: ChangeEntry; inputIssn: string }[] = [];
  const withdrawnInputsByEntry = new Map<ChangeEntry, Set<string>>();

  for (const { inputIssn, record, siblings } of pairings) {
    for (const sibling of siblings) {
      const liveHits = (live.lookup.found.get(sibling) ?? []).filter(
        (candidate) => !listedIds.has(candidate.id),
      );
      if (liveHits.length > 0) {
        liveRecords.push(...liveHits);
        liveInputIssns.add(inputIssn);
        liveSiblingIssns.add(sibling);
        const linkKey = `${inputIssn}\t${sibling}`;
        if (!liveLinkSeen.has(linkKey)) {
          liveLinkSeen.add(linkKey);
          liveLinks.push({ inputIssn, siblingIssn: sibling });
        }
      }
    }
    for (const entry of rowsUnder(history.added?.issns, siblings)) {
      if (!addedSeen.has(entry) && recordMatchesTitle(record, entry.title)) {
        addedSeen.add(entry);
        added.push(entry);
      }
    }
    for (const row of rowsUnder(history.snapshot?.issns, siblings)) {
      if (
        !snapshotSeen.has(row) &&
        (recordMatchesTitle(record, row.title) || recordMatchesTitle(record, row.alternativeTitle))
      ) {
        snapshotSeen.add(row);
        snapshot.push(row);
      }
    }
    for (const entry of rowsUnder(history.withdrawn?.issns, siblings)) {
      if (!recordMatchesTitle(record, entry.title)) continue;
      let seenInputs = withdrawnInputsByEntry.get(entry);
      if (!seenInputs) {
        seenInputs = new Set();
        withdrawnInputsByEntry.set(entry, seenInputs);
      }
      if (!seenInputs.has(inputIssn)) {
        seenInputs.add(inputIssn);
        withdrawn.push({ entry, inputIssn });
      }
    }
  }

  const liveDistinct = distinctJournals(eachOnce(liveRecords));
  if (liveDistinct.length === 0 && withdrawn.length === 0) return;
  const sortedWithdrawals = newestFirst([...withdrawnInputsByEntry.keys()]);
  const orderIndex = new Map(sortedWithdrawals.map((entry, idx) => [entry, idx]));
  withdrawn.sort((a, b) => (orderIndex.get(a.entry) ?? 0) - (orderIndex.get(b.entry) ?? 0));
  return {
    added,
    live: liveDistinct,
    liveInputIssns: [...liveInputIssns],
    liveLinks,
    liveSiblingIssns: [...liveSiblingIssns],
    snapshot,
    withdrawn,
  };
}

/** All history rows tied to a title-only entry, including cross-title withdrawals. */
function titleRows({
  forTitle,
  titleWithdrawals,
}: Pick<UndecidedEvidence, 'forTitle' | 'titleWithdrawals'>): RecordedRows {
  return {
    added: forTitle.added,
    snapshot: forTitle.snapshot,
    withdrawn: [...forTitle.withdrawn, ...titleWithdrawals],
  };
}

/** The ISSNs a successor would name, or none when no successor could change the answer. */
function predecessorIssns(evidence: UndecidedEvidence): readonly string[] {
  if (!needsPredecessors(evidence)) return [];
  return evidence.issns.length > 0 ? evidence.issns : issnsOf(titleRows(evidence));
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
function distinctJournalKey(record: JournalRecord): string {
  return recordIssns(record).sort().join(' ') || record.id;
}

function distinctJournals(records: readonly JournalRecord[]): JournalRecord[] {
  const byIssns = new Map<string, JournalRecord>();
  for (const record of records) {
    const key = distinctJournalKey(record);
    if (!byIssns.has(key)) byIssns.set(key, record);
  }
  return [...byIssns.values()];
}

/** Indexes every live record returned by lookup under all of its own normalized ISSNs. */
function indexRecordsByIssn(
  ...foundMaps: readonly ReadonlyMap<string, readonly JournalRecord[]>[]
): ReadonlyMap<string, readonly JournalRecord[]> {
  const byIssn = new Map<string, JournalRecord[]>();
  const allRecords = eachOnce(foundMaps.flatMap((found) => [...found.values()].flat()));
  for (const record of allRecords) {
    for (const issn of recordIssns(record)) {
      const held = byIssn.get(issn);
      if (held) held.push(record);
      else byIssn.set(issn, [record]);
    }
  }
  return byIssn;
}

interface SimilarResult {
  candidates: Candidate[];
  matchKind?: SimilarMatchKind;
  total: number;
}

interface DecidedItem {
  falseClaim?: CheckedFalseClaim;
  givenTitle?: string;
  id: string;
  otherClaimIssns?: readonly string[];
  similar?: SimilarResult;
  verdict: Verdict;
}

function prepareDecision(
  id: string,
  evidence: Evidence,
  shorterKeys: readonly string[],
  abbreviatedKey: string,
  history: History,
): DecidedItem {
  const verdict = decide(evidence);
  const { givenTitle } = evidence;
  const { falseClaim, otherClaimIssns } = findFalseClaim(history.claims, evidence, verdict);
  const similar =
    givenTitle !== undefined &&
    (verdict.finding === 'title_unknown' || verdict.finding === 'issn_unknown')
      ? findSimilarTitles(
          givenTitle,
          shorterKeys,
          abbreviatedKey,
          history,
          verdict.finding === 'title_unknown' ? 'full' : 'narrow',
        )
      : undefined;
  return {
    ...(falseClaim && { falseClaim }),
    ...(givenTitle !== undefined && { givenTitle }),
    id,
    ...(otherClaimIssns && { otherClaimIssns }),
    ...(similar && { similar }),
    verdict,
  };
}

/** Candidates whose valid ISSNs were not yet resolved in Stage 3. */
function candidatesNeedingLiveCheck(
  item: DecidedItem,
  stage3Resolved: ReadonlySet<string>,
): readonly Candidate[] {
  if (item.similar) return item.similar.candidates;
  if (
    item.verdict.finding === 'title_recorded_elsewhere' ||
    item.verdict.finding === 'title_of_several'
  ) {
    return item.verdict.candidates.filter(
      (candidate) =>
        candidate.listed_now !== true &&
        candidate.issns.some((issn) => {
          const valid = normalizeIssn(issn);
          return valid !== undefined && !stage3Resolved.has(valid);
        }),
    );
  }
  return [];
}

/** Upgrades history candidates with live listing info from Stage 3 and Stage 5. */
function resolveCandidates(
  candidates: readonly Candidate[],
  liveByIssn: ReadonlyMap<string, readonly JournalRecord[]>,
  resolvedIssns: ReadonlySet<string>,
): Candidate[] {
  const seenLive = new Set<string>();
  const resolved: Candidate[] = [];
  for (const candidate of candidates) {
    if (candidate.listed_now === true) {
      const key = candidate.issns
        .flatMap((issn) => normalizeIssn(issn) ?? [])
        .sort()
        .join(' ');
      if (key) {
        if (seenLive.has(key)) continue;
        seenLive.add(key);
      }
      resolved.push(candidate);
      continue;
    }
    const validIssns = candidate.issns.flatMap((issn) => normalizeIssn(issn) ?? []);
    const liveRecords = distinctJournals(
      eachOnce(validIssns.flatMap((issn) => liveByIssn.get(issn) ?? [])),
    );
    if (liveRecords.length > 0) {
      for (const record of liveRecords) {
        const key = distinctJournalKey(record);
        if (seenLive.has(key)) continue;
        seenLive.add(key);
        resolved.push(listedCandidate(record));
      }
      continue;
    }
    if (validIssns.length > 0 && validIssns.every((issn) => resolvedIssns.has(issn))) {
      resolved.push({ ...candidate, listed_now: false });
      continue;
    }
    const { listed_now: _, ...unchecked } = candidate;
    resolved.push(unchecked);
  }
  return resolved;
}

function buildAnswer(
  item: DecidedItem,
  {
    detail,
    history,
    liveByIssn,
    resolvedIssns,
    stage3Resolved,
  }: {
    detail: JournalDetail;
    history: History;
    liveByIssn: ReadonlyMap<string, readonly JournalRecord[]>;
    resolvedIssns: ReadonlySet<string>;
    stage3Resolved: ReadonlySet<string>;
  },
): Answer {
  const { falseClaim, givenTitle, otherClaimIssns, similar, verdict } = item;
  const { addedOn, journal, matchedBy, titleMatches, unmatchedIssns } = verdict;
  const needsStage5Resolution =
    similar !== undefined || candidatesNeedingLiveCheck(item, stage3Resolved).length > 0;
  const candidates = needsStage5Resolution
    ? resolveCandidates(similar?.candidates ?? verdict.candidates, liveByIssn, resolvedIssns)
    : [...verdict.candidates];
  const uncheckedCandidateIssns = candidates.some(
    (candidate) =>
      candidate.listed_now === undefined &&
      candidate.issns.some((issn) => normalizeIssn(issn) !== undefined),
  );
  const guidance = guidanceFor(verdict, {
    falseClaimBy: falseClaim?.matched_by,
    otherClaimIssns,
    similarMatch: similar?.matchKind,
    titleGiven: givenTitle !== undefined,
    uncheckedCandidateIssns,
  });
  const emitCandidatesTotal =
    similar !== undefined && (verdict.finding === 'title_unknown' || similar.total > 0);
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
    ...(candidates.length > 0 && { candidates }),
    ...(emitCandidatesTotal && { candidates_total: similar.total }),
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
  evidence: Evidence,
  { journal, matchedBy, status }: Verdict,
): readonly string[] {
  if (status === 'listed' && journal) return [...evidence.issns, ...recordIssns(journal)];
  if (evidence.issns.length > 0 || matchedBy === undefined) return evidence.issns;
  return issnsOf(titleRows(evidence));
}

/**
 * Journals of similar titles on record. In `full` mode (`title_unmatched`),
 * tries word containment, then small-word / shorter-form cuts, then
 * abbreviation matching. In `narrow` mode (`not_listed`), skips word
 * containment so broad subscription titles stay free of noise.
 */
function findSimilarTitles(
  key: string,
  shorterKeys: readonly string[],
  abbreviatedKey: string,
  history: History,
  mode: 'full' | 'narrow',
): SimilarResult {
  const indexes = [
    history.snapshot?.titles,
    history.added?.titles,
    history.withdrawn?.titles,
  ].filter((titles) => titles !== undefined);

  let matchKind: SimilarMatchKind | undefined;
  let keys: readonly string[] = [];
  let total = 0;

  if (mode === 'full') {
    const holding = findTitlesContaining(key, indexes, SIMILAR_TITLES);
    if (holding.total > 0) {
      ({ keys, total } = holding);
      matchKind = 'containing';
    }
  }
  if (total === 0) {
    const reduced = findReducedTitles({ key, shorterKeys }, indexes, SIMILAR_TITLES);
    if (reduced.total > 0) {
      ({ keys, total } = reduced);
      matchKind = 'shorter';
    }
  }
  if (total === 0) {
    const abbreviated = findAbbreviatedTitles(abbreviatedKey, indexes, SIMILAR_TITLES);
    if (abbreviated.total > 0) {
      ({ keys, total } = abbreviated);
      matchKind = 'abbreviation';
    }
  }

  return {
    candidates: keys.flatMap((matchedKey) => {
      const matched = recorded(history, 'titles', [matchedKey]);
      return titleCandidates(matched, expandHistoryByIssns(matched, history));
    }),
    ...(matchKind && { matchKind }),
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
