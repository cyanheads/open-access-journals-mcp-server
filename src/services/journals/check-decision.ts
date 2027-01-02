/**
 * @fileoverview Turns what the sources hold about one journal into its status,
 * the journals and log entries to show with it, and advice on reading it. Pure:
 * a status depends on nothing but the evidence passed in.
 * @module services/journals/check-decision
 */

import { type ChangeEntry, newestFirst } from '@/services/files/change-log.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import { recordIssns } from '@/services/index-api/mappers.js';
import type { JournalRecord } from '@/services/index-api/records.js';
import { normalizeIssn } from '@/services/journals/identifiers.js';
import { groupByIssn } from '@/services/journals/issn-groups.js';
import { titleKey } from '@/services/journals/title-key.js';

/** Every status an entry can get, in the order they are counted and listed. */
export const JOURNAL_STATUSES = [
  'listed',
  'continued',
  'withdrawn',
  'removed_no_reason',
  'not_listed',
  'title_unmatched',
  'ambiguous',
  'undetermined',
  'invalid_input',
] as const;

export type JournalStatus = (typeof JOURNAL_STATUSES)[number];

/** The sources that must all be read before a journal can be called absent. */
export const HISTORY_SOURCES = [
  'predecessors',
  'withdrawal_log',
  'added_log',
  'journal_snapshot',
] as const;

export type HistorySource = (typeof HISTORY_SOURCES)[number];

/** Rows of the logs and the journal file that share an ISSN, or a title, with an entry. */
export interface RecordedRows {
  added: readonly ChangeEntry[];
  snapshot: readonly SnapshotRow[];
  /** Newest first. */
  withdrawn: readonly ChangeEntry[];
}

/** Evidence from DOAJ's historical journal file pairing unlisted input ISSNs with sibling ISSNs. */
export interface PairedIssnEvidence {
  /** Additions on sibling ISSNs whose title matches the archived record. */
  added: readonly ChangeEntry[];
  /** Live listed records holding a paired sibling ISSN (outside `listed`). */
  live: readonly JournalRecord[];
  /** Input ISSNs paired with a live sibling record. */
  liveInputIssns: readonly string[];
  /** Per-pair `(inputIssn, siblingIssn)` links that produced `live`, for multi-input filtering. */
  liveLinks?: readonly { inputIssn: string; siblingIssn: string }[];
  /** Sibling ISSNs on `live` that matched the historical pairing. */
  liveSiblingIssns: readonly string[];
  /** Snapshot rows on sibling ISSNs whose title matches the archived record. */
  snapshot: readonly SnapshotRow[];
  /** Withdrawals on sibling ISSNs whose title matches the archived record, newest first. */
  withdrawn: readonly { entry: ChangeEntry; inputIssn: string }[];
}

/** What the sources hold about one entry. A list is empty when its source has nothing or was not read. */
export interface Evidence {
  /** Rows holding one of `issns`. */
  forIssns: RecordedRows;
  /** Rows under `givenTitle`. */
  forTitle: RecordedRows;
  /** `titleKey` of the title given. Absent when there is none, or nothing in it to compare. */
  givenTitle?: string;
  /** The valid ISSNs given, as `NNNN-NNNC`, each once. */
  issns: readonly string[];
  /** Withdrawals under the ISSNs of the one listed journal that answers, newest first. */
  journalWithdrawals: readonly ChangeEntry[];
  /** Listed journals holding one of `issns`. */
  listed: readonly JournalRecord[];
  /** Historical-archive sibling-ISSN evidence for unlisted input ISSNs. */
  paired?: PairedIssnEvidence;
  /**
   * Unsuperseded withdrawals under a title that a title-only entry's matched
   * journal was later re-added under (sharing another ISSN), excluding entries
   * whose ISSN is listed live.
   */
  readdedTitleWithdrawals?: readonly ChangeEntry[];
  /** Keys of the titles that `forIssns` records. */
  recordedTitles: ReadonlySet<string>;
  /** Listed journals outside `listed` that go, or went, by one of the entry's titles, given or recorded. */
  sameTitle: readonly JournalRecord[];
  /** Day of the journal file, `YYYY-MM-DD`. */
  snapshotDate?: string;
  /** Listed journals that record one of the entry's ISSNs as a predecessor's. */
  successors: readonly JournalRecord[];
  /** Additions under a title of the entry and only ISSNs that nothing else connects with it. */
  titleAdditions: readonly ChangeEntry[];
  /**
   * Extra rows from the logs and journal file sharing a normalized ISSN with
   * `forTitle` or `titleWithdrawals` under other titles, for candidate merging
   * and title-only addition and superseding lookups.
   */
  titleCandidateHistory?: RecordedRows;
  /**
   * Withdrawals under one of the entry's titles (plus unsuperseded cross-title
   * withdrawals sharing an ISSN for title-only entries) that share no ISSN with
   * the entry, `listed`, or `sameTitle`. Newest first.
   */
  titleWithdrawals: readonly ChangeEntry[];
  unread: readonly HistorySource[];
}

export type MatchedBy = 'issn' | 'predecessor_issn' | 'title';

/** Every way an entry can turn out. The first group had a valid ISSN, the second only a title. */
const FINDINGS = {
  nothing_usable: { status: 'invalid_input' },

  issns_of_several: { status: 'ambiguous' },
  issn_listed: { status: 'listed', matchedBy: 'issn' },
  issn_continued: { status: 'continued', matchedBy: 'predecessor_issn' },
  issn_withdrawn: { status: 'withdrawn', matchedBy: 'issn' },
  title_listed_elsewhere: { status: 'ambiguous' },
  paired_issn_listed: { status: 'ambiguous' },
  withdrawn_under_title: { status: 'withdrawn', matchedBy: 'title' },
  withdrawn_under_paired_issn: { status: 'withdrawn', matchedBy: 'issn' },
  issn_removed: { status: 'removed_no_reason', matchedBy: 'issn' },
  title_recorded_elsewhere: { status: 'ambiguous' },
  issn_unknown: { status: 'not_listed' },

  title_of_several: { status: 'ambiguous' },
  title_listed: { status: 'listed', matchedBy: 'title' },
  title_continued: { status: 'continued', matchedBy: 'predecessor_issn' },
  title_withdrawn: { status: 'withdrawn', matchedBy: 'title' },
  title_removed: { status: 'removed_no_reason', matchedBy: 'title' },
  title_unknown: { status: 'title_unmatched' },

  source_unread: { status: 'undetermined' },
} as const satisfies Record<string, { matchedBy?: MatchedBy; status: JournalStatus }>;

export type Finding = keyof typeof FINDINGS;

export type SimilarMatchKind = 'abbreviation' | 'containing' | 'shorter';

/** A journal the entry might mean. Field names are the ones callers see. */
export interface Candidate {
  added_on?: string;
  alternative_title?: string;
  homepage?: string;
  issns: string[];
  listed_now?: boolean;
  publisher?: string;
  title: string;
  withdrawn_on?: string;
}

export interface Verdict {
  /** Set when only a title connects `addedOn` with the ISSNs given. */
  addedBy?: 'title';
  /** Newest day the journal given is known to have been added, unless `journal` or `candidates` has it. */
  addedOn?: string;
  candidates: readonly Candidate[];
  finding: Finding;
  /** Set when `issn_withdrawn` has candidates from both `sameTitle` and `paired.live`. */
  hasSameTitleCandidates?: boolean;
  /** The listed journal that answers. For a continued one, its successor. */
  journal?: JournalRecord;
  matchedBy?: MatchedBy;
  /** Input ISSNs linked via DOAJ's historical journal file for paired findings. */
  pairedInputIssns?: readonly string[];
  /** Sibling ISSNs linked via DOAJ's historical journal file for paired findings. */
  pairedSiblingIssns?: readonly string[];
  status: JournalStatus;
  /** Whether a listed `journal` goes by the title given. Absent when none was. */
  titleMatches?: boolean;
  /** Unread sources that could have added to this result. */
  unchecked: readonly HistorySource[];
  /** ISSNs given that the listed `journal` doesn't hold. */
  unmatchedIssns: readonly string[];
  /** Newest first. */
  withdrawals: readonly ChangeEntry[];
  /** Set when `title_withdrawn` rests on a withdrawal logged under a different non-empty title. */
  withdrawnUnderOtherTitle?: boolean;
}

type Decision = { finding: Finding } & Partial<Omit<Verdict, 'finding' | 'matchedBy' | 'status'>>;

/** The status of one entry. The order of the checks is what decides between conflicting evidence. */
export function decide(evidence: Evidence): Verdict {
  const decision = decideFinding(evidence);
  return {
    candidates: [],
    unchecked: [],
    unmatchedIssns: [],
    withdrawals: [],
    ...FINDINGS[decision.finding],
    ...decision,
  };
}

function decideFinding(evidence: Evidence): Decision {
  if (evidence.issns.length > 0) return decideByIssn(evidence);
  return evidence.givenTitle === undefined
    ? { finding: 'nothing_usable' }
    : decideByTitle(evidence, evidence.givenTitle);
}

function decideByIssn(evidence: Evidence): Decision {
  const { forIssns, forTitle, givenTitle, issns, listed, sameTitle, successors, unread } = evidence;
  const [journal, ...others] = listed;
  if (others.length > 0) {
    return { finding: 'issns_of_several', candidates: listed.map(listedCandidate) };
  }
  if (journal) {
    const held = recordIssns(journal);
    const titleMatches = givenTitle === undefined ? undefined : goesBy(journal, givenTitle);
    return {
      finding: 'issn_listed',
      journal,
      unmatchedIssns: issns.filter((issn) => !held.includes(issn)),
      withdrawals: newestFirst([...forIssns.withdrawn, ...evidence.journalWithdrawals]),
      ...(titleMatches !== undefined && { titleMatches }),
      ...(titleMatches === false
        ? { candidates: sameTitle.map(listedCandidate), unchecked: unread }
        : // Only the withdrawal log adds anything to a journal that is plainly the one meant.
          { unchecked: unread.filter((source) => source === 'withdrawal_log') }),
    };
  }

  const [newest] = forIssns.withdrawn;
  const known = {
    ...(newest && addedUnderTitle(evidence, newest)),
    ...addedOn(forIssns),
    unchecked: unread,
    withdrawals: forIssns.withdrawn,
  };
  if (successors.length > 0) {
    return { finding: 'issn_continued', ...known, ...journalOrCandidates(successors) };
  }
  const lastListed = lastKnownListed(forIssns, evidence.snapshotDate);
  const { paired } = evidence;
  if (newest && !isSuperseded(newest, lastListed)) {
    const { candidates, extraPaired, pairedInputIssns, pairedSiblingIssns } = mergePairedCandidates(
      sameTitle,
      paired,
    );
    return {
      finding: 'issn_withdrawn',
      ...known,
      candidates,
      ...(pairedInputIssns && { pairedInputIssns }),
      ...(pairedSiblingIssns && { pairedSiblingIssns }),
      ...(sameTitle.length > 0 && extraPaired.length > 0 && { hasSameTitleCandidates: true }),
    };
  }
  if (sameTitle.length > 0) {
    const { candidates, pairedInputIssns, pairedSiblingIssns } = mergePairedCandidates(
      sameTitle,
      paired,
    );
    return {
      finding: 'title_listed_elsewhere',
      ...known,
      candidates,
      ...(pairedInputIssns && { pairedInputIssns }),
      ...(pairedSiblingIssns && { pairedSiblingIssns }),
    };
  }
  if (paired && paired.live.length > 0) {
    return {
      finding: 'paired_issn_listed',
      ...known,
      candidates: paired.live.map(listedCandidate),
      pairedInputIssns: paired.liveInputIssns,
      pairedSiblingIssns: paired.liveSiblingIssns,
    };
  }
  const wasListed = forIssns.added.length > 0 || forIssns.snapshot.length > 0;
  // A log entry often names only the other ISSN of a pair, which leaves the title to connect the two.
  const underTitle = evidence.titleWithdrawals.filter(
    (entry) =>
      evidence.recordedTitles.has(titleKey(entry.title ?? '')) && !isSuperseded(entry, lastListed),
  );
  if (wasListed && underTitle.length > 0) {
    return {
      finding: 'withdrawn_under_title',
      ...known,
      withdrawals: newestFirst([...forIssns.withdrawn, ...underTitle]),
    };
  }
  if (paired && paired.withdrawn.length > 0) {
    const pairedHistory: RecordedRows = {
      added: [...forIssns.added, ...paired.added],
      snapshot: [...forIssns.snapshot, ...paired.snapshot],
      withdrawn: [],
    };
    const pairedLastListed = lastKnownListed(pairedHistory, evidence.snapshotDate);
    const activePairs = paired.withdrawn.filter(
      ({ entry }) => !isSuperseded(entry, pairedLastListed),
    );
    if (activePairs.length > 0) {
      const pairedWithdrawals = newestFirst([...new Set(activePairs.map(({ entry }) => entry))]);
      const pairedInputIssns = [...new Set(activePairs.map(({ inputIssn }) => inputIssn))];
      const pairedSiblingIssns = [
        ...new Set(
          pairedWithdrawals.flatMap((entry) =>
            entry.issns
              .flatMap((issn) => normalizeIssn(issn) ?? [])
              .filter((issn) => !issns.includes(issn)),
          ),
        ),
      ];
      const pairedAdded = known.addedOn !== undefined ? {} : addedOn(pairedHistory);
      return {
        finding: 'withdrawn_under_paired_issn',
        ...known,
        ...pairedAdded,
        pairedInputIssns,
        pairedSiblingIssns,
        withdrawals: newestFirst([...forIssns.withdrawn, ...pairedWithdrawals]),
      };
    }
  }
  if (unread.length > 0) return { finding: 'source_unread', ...known };
  if (wasListed) return { finding: 'issn_removed', ...known };
  const elsewhere = groupByIssn(expandCandidateRows(forTitle, evidence.titleCandidateHistory));
  if (elsewhere.length > 0) {
    return {
      finding: 'title_recorded_elsewhere',
      candidates: elsewhere.map(unlistedCandidate),
    };
  }
  return { finding: 'issn_unknown' };
}

function decideByTitle(evidence: Evidence, givenTitle: string): Decision {
  const { forTitle, sameTitle, successors, titleWithdrawals, unread } = evidence;
  const withdrawn = groupByIssn(titleWithdrawals.map(toHistoryRow));
  if (sameTitle.length + withdrawn.length > 1) {
    const additions: RecordedRows = {
      added: forTitle.added,
      snapshot: forTitle.snapshot,
      withdrawn: [],
    };
    return {
      finding: 'title_of_several',
      candidates: [
        ...sameTitle.map(listedCandidate),
        ...withdrawn.map((rows) =>
          unlistedCandidate(
            expandGroupRows(rows, additions, evidence.titleCandidateHistory, givenTitle),
          ),
        ),
      ],
      unchecked: unread,
    };
  }
  const [journal] = sameTitle;
  if (journal) {
    return {
      finding: 'title_listed',
      journal,
      titleMatches: goesBy(journal, givenTitle),
      unchecked: unread,
      withdrawals: evidence.journalWithdrawals,
    };
  }

  const history = matchedTitleHistory(forTitle, titleWithdrawals, evidence.titleCandidateHistory);
  const known = { ...addedOn(history), unchecked: unread, withdrawals: titleWithdrawals };
  if (successors.length > 0) {
    return { finding: 'title_continued', ...known, ...journalOrCandidates(successors) };
  }
  const lastListed = lastKnownListed(history, evidence.snapshotDate);
  const [newest] = titleWithdrawals;
  if (newest && !isSuperseded(newest, lastListed)) {
    const isSameTitleWithdrawal =
      newest.title !== undefined && titleKey(newest.title) === givenTitle;
    const ownAdded = isSameTitleWithdrawal ? addedOn(forTitle) : {};
    const withdrawnUnderOtherTitle =
      newest.title !== undefined && newest.title !== '' && !isSameTitleWithdrawal;
    return {
      finding: 'title_withdrawn',
      ...known,
      ...(ownAdded.addedOn !== undefined && ownAdded),
      ...(withdrawnUnderOtherTitle && { withdrawnUnderOtherTitle: true }),
    };
  }
  const underReadded = postReadditionWithdrawals(
    forTitle,
    titleWithdrawals,
    history,
    evidence.readdedTitleWithdrawals,
    lastListed,
    evidence.snapshotDate,
    givenTitle,
  );
  if (underReadded.length > 0) {
    const withdrawals = newestFirst([...titleWithdrawals, ...underReadded]);
    const [operative] = withdrawals;
    const withdrawnUnderOtherTitle =
      operative?.title !== undefined &&
      operative.title !== '' &&
      titleKey(operative.title) !== givenTitle;
    return {
      finding: 'title_withdrawn',
      ...known,
      withdrawals,
      ...(withdrawnUnderOtherTitle && { withdrawnUnderOtherTitle: true }),
    };
  }
  if (unread.length > 0) return { finding: 'source_unread', ...known };
  if (newest || forTitle.added.length > 0 || forTitle.snapshot.length > 0) {
    return { finding: 'title_removed', ...known };
  }
  return { finding: 'title_unknown' };
}

/**
 * Unsuperseded withdrawals under a title that the single matched journal was
 * later re-added under (e.g. re-added on its print ISSN under a new title and
 * later withdrawn on its electronic ISSN). Requires a single journal match on
 * both the queried title and the re-added title's withdrawals.
 */
function postReadditionWithdrawals(
  forTitle: RecordedRows,
  titleWithdrawals: readonly ChangeEntry[],
  history: RecordedRows,
  candidates: readonly ChangeEntry[] | undefined,
  lastListed: string,
  snapshotDate: string | undefined,
  givenTitle: string,
): readonly ChangeEntry[] {
  if (!candidates || candidates.length === 0 || !lastListed) return [];
  const [newest] = titleWithdrawals;
  if (!newest && groupByIssn([...forTitle.added, ...forTitle.snapshot]).length !== 1) return [];
  const readdedTitles = new Set<string>();
  for (const row of history.added) {
    if (!row.date || (newest && row.date <= newest.orderDate)) continue;
    const key = titleKey(row.title ?? '');
    if (key && key !== givenTitle) readdedTitles.add(key);
  }
  if (snapshotDate && (!newest || snapshotDate > newest.orderDate)) {
    for (const row of history.snapshot) {
      for (const title of [row.title, row.alternativeTitle ?? '']) {
        const key = titleKey(title);
        if (key && key !== givenTitle) readdedTitles.add(key);
      }
    }
  }
  if (readdedTitles.size === 0) return [];
  const matched = candidates.filter(
    (entry) => readdedTitles.has(titleKey(entry.title ?? '')) && !isSuperseded(entry, lastListed),
  );
  return matched.length > 0 && groupByIssn(matched).length === 1 ? matched : [];
}

/**
 * Combines `forTitle` with cross-title `added` and `snapshot` rows in `extra`
 * reachable by normalized ISSN from the single matched journal. Scoped strictly
 * to that journal's ISSNs so unrelated journals in `extra` cannot bleed dates.
 */
function matchedTitleHistory(
  forTitle: RecordedRows,
  titleWithdrawals: readonly ChangeEntry[],
  extra: RecordedRows | undefined,
): RecordedRows {
  if (!extra) return forTitle;
  let seedRows: readonly { issns: readonly string[] }[];
  if (titleWithdrawals.length > 0) {
    seedRows = titleWithdrawals;
  } else {
    const listedRows = [...forTitle.added, ...forTitle.snapshot];
    if (groupByIssn(listedRows).length !== 1) return forTitle;
    seedRows = listedRows;
  }
  const seedIssns = new Set(seedRows.flatMap((row) => validIssnsOf(row.issns)));
  if (seedIssns.size === 0) return forTitle;
  // Absorb bridging ISSNs from `forTitle` first (e.g. a `[P, E]` addition bridging a `[P]` withdrawal to an `[E]` cross-title re-addition).
  if (titleWithdrawals.length > 0) {
    collectReachable(seedIssns, {
      added: forTitle.added,
      snapshot: forTitle.snapshot,
      withdrawn: [],
    });
  }
  const matched = collectReachable(seedIssns, extra, {
    added: new Set(forTitle.added),
    snapshot: new Set(forTitle.snapshot),
  });
  if (matched.added.length === 0 && matched.snapshot.length === 0) return forTitle;
  return {
    added: [...forTitle.added, ...matched.added],
    snapshot: [...forTitle.snapshot, ...matched.snapshot],
    withdrawn: forTitle.withdrawn,
  };
}

/** Whether a successor could still change the answer, which one listed journal, or several candidates, would settle. */
export function needsPredecessors(evidence: Omit<Evidence, 'successors'>): boolean {
  if (evidence.issns.length > 0) return evidence.listed.length === 0;
  return (
    evidence.givenTitle !== undefined &&
    evidence.sameTitle.length === 0 &&
    groupByIssn(evidence.titleWithdrawals).length < 2
  );
}

/** Several successors are candidates, because none of them is the answer on its own. */
function journalOrCandidates(
  journals: readonly JournalRecord[],
): Pick<Decision, 'candidates' | 'journal'> {
  const [journal, ...others] = journals;
  return journal && others.length === 0
    ? { journal }
    : { candidates: journals.map(listedCandidate) };
}

/**
 * Newest day the journal is known to have been listed: a dated addition, or the
 * day of a journal file that holds it. Empty when there is none. An addition
 * whose date can't be read is too weak to overrule a dated withdrawal.
 */
export function lastKnownListed(
  { added, snapshot }: RecordedRows,
  snapshotDate: string | undefined,
): string {
  const days = added.flatMap((entry) => entry.date ?? []);
  if (snapshot.length > 0 && snapshotDate) days.push(snapshotDate);
  return newestDay(days) ?? '';
}

/** A journal listed again after a withdrawal left for some later reason. The same day is not later. */
export function isSuperseded(withdrawal: ChangeEntry, lastListed: string): boolean {
  return lastListed > withdrawal.orderDate;
}

function addedOn({ added, snapshot }: RecordedRows): Pick<Verdict, 'addedOn'> {
  const day = newestDay([
    ...added.flatMap((entry) => entry.date ?? []),
    ...snapshot.map((row) => row.addedAt.slice(0, 10)),
  ]);
  return day ? { addedOn: day } : {};
}

/**
 * The day a withdrawn journal was added, when that is logged only under its
 * title and another ISSN, as happens for several hundred. Several journals with
 * the title would leave open which of them was added.
 */
function addedUnderTitle(
  { forIssns, recordedTitles, titleAdditions }: Evidence,
  withdrawal: ChangeEntry,
): Pick<Verdict, 'addedBy' | 'addedOn'> {
  if (addedOn(forIssns).addedOn !== undefined) return {};
  const earlier = titleAdditions.filter(
    ({ date, title }) =>
      date !== undefined &&
      date <= withdrawal.orderDate &&
      recordedTitles.has(titleKey(title ?? '')),
  );
  return groupByIssn(earlier).length === 1
    ? { addedBy: 'title', ...addedOn({ added: earlier, snapshot: [], withdrawn: [] }) }
    : {};
}

function newestDay(days: readonly string[]): string | undefined {
  return days.reduce<string | undefined>(
    (newest, day) => (newest === undefined || day > newest ? day : newest),
    undefined,
  );
}

function goesBy({ bibjson }: JournalRecord, key: string): boolean {
  return [bibjson.title, bibjson.alternative_title ?? ''].some((title) => titleKey(title) === key);
}

export function listedCandidate(record: JournalRecord): Candidate {
  const { alternative_title, publisher, ref, title } = record.bibjson;
  return {
    title,
    ...(alternative_title && { alternative_title }),
    issns: recordIssns(record),
    ...(publisher?.name && { publisher: publisher.name }),
    ...(ref?.journal && { homepage: ref.journal }),
    listed_now: true,
    added_on: record.created_date.slice(0, 10),
  };
}

function mergePairedCandidates(
  sameTitle: readonly JournalRecord[],
  paired: PairedIssnEvidence | undefined,
): {
  candidates: Candidate[];
  extraPaired: JournalRecord[];
  pairedInputIssns?: readonly string[];
  pairedSiblingIssns?: readonly string[];
} {
  const sameTitleIds = new Set(sameTitle.map((record) => record.id));
  const seenExtra = new Set<string>();
  const extraPaired: JournalRecord[] = [];
  for (const record of paired?.live ?? []) {
    if (sameTitleIds.has(record.id) || seenExtra.has(record.id)) continue;
    seenExtra.add(record.id);
    extraPaired.push(record);
  }
  const candidates = [...sameTitle, ...extraPaired].map(listedCandidate);
  if (!paired || extraPaired.length === 0) return { candidates, extraPaired };
  const extraIssns = new Set(extraPaired.flatMap(recordIssns));
  const pairedSiblingIssns = paired.liveSiblingIssns.filter((issn) => extraIssns.has(issn));
  const pairedSiblingSet = new Set(pairedSiblingIssns);
  const pairedInputIssns = paired.liveLinks
    ? [
        ...new Set(
          paired.liveLinks
            .filter(({ siblingIssn }) => pairedSiblingSet.has(siblingIssn))
            .map(({ inputIssn }) => inputIssn),
        ),
      ]
    : [...paired.liveInputIssns];
  return {
    candidates,
    extraPaired,
    ...(pairedInputIssns.length > 0 &&
      pairedSiblingIssns.length > 0 && { pairedInputIssns, pairedSiblingIssns }),
  };
}

/** What one row of a log or of the journal file says about a journal. */
type HistoryRow = Omit<Candidate, 'issns' | 'listed_now'> & { issns: readonly string[] };

function toHistoryRow({ change, date, issns, title }: ChangeEntry): HistoryRow {
  return {
    issns,
    title: title ?? '',
    ...(date && (change === 'added' ? { added_on: date } : { withdrawn_on: date })),
  };
}

/** For entries found by their title. One without a title can't name a candidate. */
function logRows(entries: readonly ChangeEntry[]): HistoryRow[] {
  return entries.filter((entry) => entry.title).map(toHistoryRow);
}

function snapshotRow({
  addedAt,
  alternativeTitle,
  homepage,
  issns,
  publisher,
  title,
}: SnapshotRow): HistoryRow {
  return {
    added_on: addedAt.slice(0, 10),
    issns,
    title,
    ...(alternativeTitle && { alternative_title: alternativeTitle }),
    ...(homepage && { homepage }),
    ...(publisher && { publisher }),
  };
}

function validIssnsOf(issns: readonly string[]): string[] {
  return issns.flatMap((issn) => normalizeIssn(issn) ?? []);
}

/** Collects rows from `pool` reachable by normalized ISSN from `seedIssns`, updating `seedIssns` in place. */
function collectReachable(
  seedIssns: Set<string>,
  pool: RecordedRows | undefined,
  exclude?: {
    added?: ReadonlySet<ChangeEntry>;
    snapshot?: ReadonlySet<SnapshotRow>;
    withdrawn?: ReadonlySet<ChangeEntry>;
  },
): { added: ChangeEntry[]; snapshot: SnapshotRow[]; withdrawn: ChangeEntry[] } {
  if (!pool || seedIssns.size === 0) return { added: [], snapshot: [], withdrawn: [] };
  const snapTaken = new Set<SnapshotRow>();
  const addedTaken = new Set<ChangeEntry>();
  const withdrawnTaken = new Set<ChangeEntry>();
  const snapshot: SnapshotRow[] = [];
  const added: ChangeEntry[] = [];
  const withdrawn: ChangeEntry[] = [];
  let grew = true;
  const absorb = (rowIssns: readonly string[]): boolean => {
    const normalized = validIssnsOf(rowIssns);
    if (!normalized.some((issn) => seedIssns.has(issn))) return false;
    for (const issn of normalized) {
      if (!seedIssns.has(issn)) {
        seedIssns.add(issn);
        grew = true;
      }
    }
    return true;
  };
  const collect = <T extends { issns: readonly string[] }>(
    rows: readonly T[],
    taken: Set<T>,
    excluded: ReadonlySet<T> | undefined,
    out: T[],
  ) => {
    for (const row of rows) {
      if (taken.has(row) || excluded?.has(row)) continue;
      if (absorb(row.issns)) {
        taken.add(row);
        out.push(row);
      }
    }
  };
  while (grew) {
    grew = false;
    collect(pool.snapshot, snapTaken, exclude?.snapshot, snapshot);
    collect(pool.withdrawn, withdrawnTaken, exclude?.withdrawn, withdrawn);
    collect(pool.added, addedTaken, exclude?.added, added);
  }
  return { added, snapshot, withdrawn };
}

/**
 * Journal-file rows first (canonical title and publisher), then matched-title
 * log rows (preserving the matched title over cross-title typos), then
 * cross-title log rows reachable by normalized ISSN.
 */
function expandCandidateRows(seed: RecordedRows, extra: RecordedRows | undefined): HistoryRow[] {
  const seedIssns = new Set(
    [...seed.snapshot, ...seed.withdrawn, ...seed.added].flatMap((row) => validIssnsOf(row.issns)),
  );
  const matchedExtra = collectReachable(seedIssns, extra, {
    added: new Set(seed.added),
    snapshot: new Set(seed.snapshot),
    withdrawn: new Set(seed.withdrawn),
  });
  return [
    ...seed.snapshot.map(snapshotRow),
    ...matchedExtra.snapshot.map(snapshotRow),
    ...logRows(seed.withdrawn),
    ...logRows(seed.added),
    ...matchedExtra.withdrawn.map(toHistoryRow),
    ...matchedExtra.added.map(toHistoryRow),
  ];
}

/** Expands one withdrawn-under-title group across `forTitle` additions/snapshot and cross-title `extra` rows. */
function expandGroupRows(
  group: readonly [HistoryRow, ...HistoryRow[]],
  additions: RecordedRows,
  extra: RecordedRows | undefined,
  givenTitle: string,
): [HistoryRow, ...HistoryRow[]] {
  const matchedGroup: HistoryRow[] = [];
  const otherGroup: HistoryRow[] = [];
  for (const row of group) {
    if (row.title && titleKey(row.title) === givenTitle) matchedGroup.push(row);
    else otherGroup.push(row);
  }
  const seedIssns = new Set(group.flatMap((row) => validIssnsOf(row.issns)));
  if (seedIssns.size === 0) {
    return [...matchedGroup, ...otherGroup] as [HistoryRow, ...HistoryRow[]];
  }
  const matchedAdditions = collectReachable(seedIssns, additions);
  const excludeMatched = {
    added: new Set(matchedAdditions.added),
    snapshot: new Set(matchedAdditions.snapshot),
  };
  const matchedExtra = collectReachable(seedIssns, extra, excludeMatched);
  // Re-check additions in case extra rows bridged a second ISSN back to additions.
  const moreAdditions = collectReachable(seedIssns, additions, excludeMatched);
  const combined: HistoryRow[] = [
    ...matchedAdditions.snapshot.map(snapshotRow),
    ...moreAdditions.snapshot.map(snapshotRow),
    ...matchedExtra.snapshot.map(snapshotRow),
    ...matchedGroup,
    ...otherGroup,
    ...logRows(matchedAdditions.added),
    ...logRows(moreAdditions.added),
    ...matchedExtra.withdrawn.map(toHistoryRow),
    ...matchedExtra.added.map(toHistoryRow),
  ];
  return combined as [HistoryRow, ...HistoryRow[]];
}

/** The journals recorded under a title, one candidate for each, enriched across all history rows for their ISSNs. */
export function titleCandidates(rows: RecordedRows, extra?: RecordedRows): Candidate[] {
  return groupByIssn(expandCandidateRows(rows, extra)).map(mergedCandidate);
}

/** A journal the live index was asked about and doesn't hold. Without a valid ISSN there was nothing to ask. */
function unlistedCandidate(rows: readonly [HistoryRow, ...HistoryRow[]]): Candidate {
  const candidate = mergedCandidate(rows);
  const hasValidIssn = candidate.issns.some((issn) => normalizeIssn(issn) !== undefined);
  return hasValidIssn ? { ...candidate, listed_now: false } : candidate;
}

function mergedCandidate(rows: readonly [HistoryRow, ...HistoryRow[]]): Candidate {
  const alternative = rows.find((row) => row.alternative_title)?.alternative_title;
  const added = newestDay(rows.flatMap((row) => row.added_on ?? []));
  const withdrawn = newestDay(rows.flatMap((row) => row.withdrawn_on ?? []));
  // Rows that name different publishers or homepages leave open which of them is right.
  const [publisher, ...others] = new Set(rows.flatMap((row) => row.publisher ?? []));
  const [homepage, ...otherHomepages] = new Set(rows.flatMap((row) => row.homepage ?? []));
  return {
    title: rows.find((row) => row.title)?.title ?? '',
    ...(alternative && { alternative_title: alternative }),
    issns: [...new Set(rows.flatMap((row) => row.issns))],
    ...(publisher && others.length === 0 && { publisher }),
    ...(homepage && otherHomepages.length === 0 && { homepage }),
    ...(added && { added_on: added }),
    ...(withdrawn && { withdrawn_on: withdrawn }),
  };
}

const conjunction = new Intl.ListFormat('en', { type: 'conjunction' });

/** Source names as they stand in a sentence: `a`, `a and b`, or `a, b, and c`. */
export function sourceNames(sources: readonly HistorySource[]): string {
  return conjunction.format(sources);
}

/** How to read a result and what to do next. Empty for a listed journal with nothing to add. */
export function guidanceFor(
  verdict: Verdict,
  {
    falseClaimBy,
    otherClaimIssns = [],
    similarMatch,
    titleGiven,
    uncheckedCandidateIssns = false,
  }: {
    falseClaimBy?: MatchedBy | undefined;
    /** ISSNs of a false claim under the same title that is not this journal's. */
    otherClaimIssns?: readonly string[] | undefined;
    /** How similar-title candidates were found, when any were. */
    similarMatch?: SimilarMatchKind | undefined;
    titleGiven: boolean;
    /** Whether any candidate with a valid ISSN could not be checked live. */
    uncheckedCandidateIssns?: boolean | undefined;
  },
): string {
  // A false claim found by the title given is itself on record, under every word of that title.
  const titlesRead = falseClaimBy === 'title' ? "in DOAJ's journal file or logs" : 'on record';
  const {
    addedBy,
    candidates,
    finding,
    hasSameTitleCandidates,
    journal,
    pairedInputIssns = [],
    pairedSiblingIssns = [],
    status,
    titleMatches,
    unchecked,
    withdrawals,
    withdrawnUnderOtherTitle,
  } = verdict;
  const isListed = status === 'listed';
  const hasPairedIssns = pairedSiblingIssns.length > 0 && pairedInputIssns.length > 0;
  const pairedVerb = pairedSiblingIssns.length === 1 ? 'is' : 'are';
  const held = journal ? recordIssns(journal) : [];
  const withdrawnUnderHeldIssn = withdrawals.some((entry) =>
    entry.issns.some((issn) => held.includes(issn)),
  );
  const lines: readonly (readonly [applies: boolean, text: string])[] = [
    [
      finding === 'title_listed',
      'Matched by title only. Pass an ISSN to confirm this is the journal you mean.',
    ],
    [
      isListed && withdrawnUnderHeldIssn,
      "Listed now. DOAJ's log also records a past withdrawal, kept in withdrawals with its date and reason.",
    ],
    [
      isListed && withdrawals.length > 0 && !withdrawnUnderHeldIssn,
      "The withdrawal is for an ISSN that is not on this journal's record. Compare its title before treating the two as one journal.",
    ],
    [
      titleMatches === false,
      'DOAJ lists this journal under a different title from the one given. Check that it is the journal you mean.',
    ],
    [
      status === 'continued',
      'The journal given is not listed itself. A listed journal records it as a predecessor: journal holds that successor, or candidates when there are several.',
    ],
    [
      status === 'withdrawn',
      'Read the reason before drawing a conclusion: some concern publishing practice, others a closed journal, a dead website, or a missed reapplication deadline.',
    ],
    [
      finding === 'withdrawn_under_title',
      'The withdrawal is logged under the same title and another ISSN, shown in withdrawals.',
    ],
    [
      finding === 'withdrawn_under_paired_issn' && hasPairedIssns,
      `DOAJ's withdrawal log records this journal under ${pairedSiblingIssns.length === 1 ? 'ISSN' : 'ISSNs'} ${conjunction.format(pairedSiblingIssns)}, paired with ${conjunction.format(pairedInputIssns)} in DOAJ's historical journal file.`,
    ],
    [
      finding === 'title_withdrawn' && withdrawnUnderOtherTitle === true,
      'The withdrawal is logged under another title for a shared ISSN, shown in withdrawals. Compare the two titles before treating them as one journal.',
    ],
    [addedBy === 'title', 'The date in added_on is logged under the same title and another ISSN.'],
    [
      status === 'withdrawn' && candidates.length > 0 && !hasPairedIssns,
      'A journal with the same title is listed now under other ISSNs. Compare publisher and ISSNs in candidates before reporting this one as withdrawn.',
    ],
    [
      status === 'withdrawn' && candidates.length > 0 && hasPairedIssns && !hasSameTitleCandidates,
      `DOAJ's historical journal file pairs ${conjunction.format(pairedInputIssns)} with ${conjunction.format(pairedSiblingIssns)}, which ${pairedVerb} listed now in candidates. Compare title, publisher, and ISSNs before reporting this one as withdrawn.`,
    ],
    [
      status === 'withdrawn' &&
        candidates.length > 0 &&
        hasPairedIssns &&
        hasSameTitleCandidates === true,
      `A journal with the same title is listed now under other ISSNs, and DOAJ's historical journal file also pairs ${conjunction.format(pairedInputIssns)} with ${conjunction.format(pairedSiblingIssns)}, which ${pairedVerb} listed now in candidates. Compare title, publisher, and ISSNs before reporting this one as withdrawn.`,
    ],
    [
      status === 'removed_no_reason',
      'DOAJ listed this journal once and does not now, and no logged withdrawal explains the removal. Report it as no longer listed, with no reason recorded.',
    ],
    [
      status === 'undetermined',
      `Not found as listed, but ${sourceNames(unchecked)} could not be read, so an earlier listing or a withdrawal is not ruled out. Call oajournals_check_journals again in a minute.`,
    ],
    [
      status === 'not_listed',
      "DOAJ's index, and its logs since March 2014, hold no record of any ISSN given. DOAJ lists only fully open-access journals that applied and were accepted, so this is not evidence of a predatory or low-quality journal.",
    ],
    [
      status === 'not_listed' && !titleGiven,
      "Most log entries hold only one of a journal's ISSNs. To rule out the other, call oajournals_check_journals with the title.",
    ],
    [
      status === 'not_listed' && similarMatch === 'shorter',
      'DOAJ has no record of the ISSN given, but candidates holds journals with a similar title. Compare publisher, ISSNs, and homepage before treating one as the same journal.',
    ],
    [
      status === 'not_listed' && similarMatch === 'abbreviation',
      'DOAJ has no record of the ISSN given, but candidates holds journals found by reading the title as an abbreviation. Compare publisher, ISSNs, and homepage before treating one as the same journal.',
    ],
    [
      status === 'title_unmatched',
      "No journal in DOAJ's records has exactly this title; abbreviated titles are only suggested as candidates, not treated as exact matches. Call oajournals_check_journals with the ISSN or the full title.",
    ],
    [
      status === 'title_unmatched' && similarMatch === 'shorter',
      `No title ${titlesRead} holds every word given, so candidates come from a shorter form of the title, or one that differs only in small words such as "of" and "in". Compare publisher, ISSNs, and homepage before taking one for the journal you mean: unrelated journals share short titles.`,
    ],
    [
      status === 'title_unmatched' && similarMatch === 'abbreviation',
      `No title ${titlesRead} matches the full wording, so candidates come from reading the title as an abbreviation. Compare publisher, ISSNs, and homepage before taking one for the journal you mean.`,
    ],
    [
      uncheckedCandidateIssns,
      "Live listing could not be checked for every candidate with an ISSN; call oajournals_check_journals with a candidate's ISSNs to check whether it is listed now.",
    ],
    [
      finding === 'issns_of_several',
      'The ISSNs given belong to different listed journals, shown in candidates. Call oajournals_check_journals with one journal per entry.',
    ],
    [
      finding === 'title_listed_elsewhere' && !hasPairedIssns,
      'No ISSN given is listed, but candidates holds listed journals with the same title. Compare publisher and ISSNs: it may be the same journal under a new ISSN, or another journal with that name.',
    ],
    [
      finding === 'title_listed_elsewhere' && hasPairedIssns,
      `No ISSN given is listed, but candidates holds listed journals with the same title, and DOAJ's historical journal file also pairs ${conjunction.format(pairedInputIssns)} with ${conjunction.format(pairedSiblingIssns)}, which ${pairedVerb} listed now in candidates. Compare title, publisher, and ISSNs: it may be the same journal under a new ISSN or title, or another journal.`,
    ],
    [
      finding === 'paired_issn_listed' && hasPairedIssns,
      `No ISSN given is listed, but DOAJ's historical journal file pairs ${conjunction.format(pairedInputIssns)} with ${conjunction.format(pairedSiblingIssns)}, which ${pairedVerb} listed now in candidates. Compare title, publisher, and ISSNs before treating them as one journal.`,
    ],
    [
      finding === 'title_recorded_elsewhere',
      'DOAJ has no record of any ISSN given, but holds the title under the ISSNs in candidates. If it is the same journal, call oajournals_check_journals with one of those.',
    ],
    [
      finding === 'title_of_several',
      'More than one journal has this title. Compare publisher and ISSNs in candidates, then call oajournals_check_journals with one ISSN.',
    ],
    [
      status === 'invalid_input',
      'Give a title, or an ISSN of eight characters whose last is a valid check digit.',
    ],
    [
      falseClaimBy !== undefined && isListed,
      "DOAJ's false-claims list includes past claims. This journal is listed now.",
    ],
    [
      falseClaimBy !== undefined && !isListed,
      "DOAJ's false-claims list names this journal as claiming, now or in the past, to be listed when it was not. The list gives no date for the claim.",
    ],
    [
      falseClaimBy === 'title',
      'The false-claims entry matches by title only, so confirm that it is the same journal.',
    ],
    [
      otherClaimIssns.length > 0,
      `DOAJ's false-claims list has this title under another ISSN: ${conjunction.format(otherClaimIssns)}. That may be a different journal, so compare ISSNs before connecting the two.`,
    ],
  ];
  return lines.flatMap(([applies, text]) => (applies ? text : [])).join(' ');
}
