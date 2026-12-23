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
   * Withdrawals under one of the entry's titles that share no ISSN with the
   * entry, `listed`, or `sameTitle`. Newest first.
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
  withdrawn_under_title: { status: 'withdrawn', matchedBy: 'title' },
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

/** A journal the entry might mean. Field names are the ones callers see. */
export interface Candidate {
  added_on?: string;
  alternative_title?: string;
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
  /** The listed journal that answers. For a continued one, its successor. */
  journal?: JournalRecord;
  matchedBy?: MatchedBy;
  status: JournalStatus;
  /** Whether a listed `journal` goes by the title given. Absent when none was. */
  titleMatches?: boolean;
  /** Unread sources that could have added to this result. */
  unchecked: readonly HistorySource[];
  /** ISSNs given that the listed `journal` doesn't hold. */
  unmatchedIssns: readonly string[];
  /** Newest first. */
  withdrawals: readonly ChangeEntry[];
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
  if (newest && !isSuperseded(newest, lastListed)) {
    return {
      finding: 'issn_withdrawn',
      ...known,
      candidates: sameTitle.map(listedCandidate),
    };
  }
  if (sameTitle.length > 0) {
    return {
      finding: 'title_listed_elsewhere',
      ...known,
      candidates: sameTitle.map(listedCandidate),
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
  if (unread.length > 0) return { finding: 'source_unread', ...known };
  if (wasListed) return { finding: 'issn_removed', ...known };
  const elsewhere = groupByIssn(titledRows(forTitle));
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
  const withdrawn = groupByIssn(logRows(titleWithdrawals));
  if (sameTitle.length + withdrawn.length > 1) {
    const additions = titledRows({ ...forTitle, withdrawn: [] });
    return {
      finding: 'title_of_several',
      candidates: [
        ...sameTitle.map(listedCandidate),
        ...withdrawn.map((rows) => {
          const added = additions.filter((row) => rows.some((other) => sharesIssn(row, other)));
          return unlistedCandidate([...rows, ...added]);
        }),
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

  const known = { ...addedOn(forTitle), unchecked: unread, withdrawals: titleWithdrawals };
  if (successors.length > 0) {
    return { finding: 'title_continued', ...known, ...journalOrCandidates(successors) };
  }
  const [newest] = titleWithdrawals;
  if (newest && !isSuperseded(newest, lastKnownListed(forTitle, evidence.snapshotDate))) {
    return { finding: 'title_withdrawn', ...known };
  }
  if (unread.length > 0) return { finding: 'source_unread', ...known };
  if (newest || forTitle.added.length > 0 || forTitle.snapshot.length > 0) {
    return { finding: 'title_removed', ...known };
  }
  return { finding: 'title_unknown' };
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
function lastKnownListed({ added, snapshot }: RecordedRows, snapshotDate: string | undefined) {
  const days = added.flatMap((entry) => entry.date ?? []);
  if (snapshot.length > 0 && snapshotDate) days.push(snapshotDate);
  return newestDay(days) ?? '';
}

/** A journal listed again after a withdrawal left for some later reason. The same day is not later. */
function isSuperseded(withdrawal: ChangeEntry, lastListed: string): boolean {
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

function listedCandidate(record: JournalRecord): Candidate {
  const { alternative_title, publisher, title } = record.bibjson;
  return {
    title,
    ...(alternative_title && { alternative_title }),
    issns: recordIssns(record),
    ...(publisher?.name && { publisher: publisher.name }),
    listed_now: true,
    added_on: record.created_date.slice(0, 10),
  };
}

/** What one row of a log or of the journal file says about a journal. */
type HistoryRow = Omit<Candidate, 'issns' | 'listed_now'> & { issns: readonly string[] };

/** For entries found by their title. One without a title can't name a candidate. */
function logRows(entries: readonly ChangeEntry[]): HistoryRow[] {
  return entries.flatMap(({ change, date, issns, title }) =>
    title
      ? {
          issns,
          title,
          ...(date && (change === 'added' ? { added_on: date } : { withdrawn_on: date })),
        }
      : [],
  );
}

function snapshotRow({
  addedAt,
  alternativeTitle,
  issns,
  publisher,
  title,
}: SnapshotRow): HistoryRow {
  return {
    added_on: addedAt.slice(0, 10),
    issns,
    title,
    ...(alternativeTitle && { alternative_title: alternativeTitle }),
    ...(publisher && { publisher }),
  };
}

/** Journal-file rows first, because they say the most about a journal. */
function titledRows({ added, snapshot, withdrawn }: RecordedRows): HistoryRow[] {
  return [...snapshot.map(snapshotRow), ...logRows(withdrawn), ...logRows(added)];
}

/** The journals recorded under a title, one candidate for each. */
export function titleCandidates(rows: RecordedRows): Candidate[] {
  return groupByIssn(titledRows(rows)).map(mergedCandidate);
}

/** A journal the live index was asked about and doesn't hold. Without an ISSN there was nothing to ask. */
function unlistedCandidate(rows: readonly [HistoryRow, ...HistoryRow[]]): Candidate {
  const candidate = mergedCandidate(rows);
  return candidate.issns.length > 0 ? { ...candidate, listed_now: false } : candidate;
}

function mergedCandidate(rows: readonly [HistoryRow, ...HistoryRow[]]): Candidate {
  const alternative = rows.find((row) => row.alternative_title)?.alternative_title;
  const added = newestDay(rows.flatMap((row) => row.added_on ?? []));
  const withdrawn = newestDay(rows.flatMap((row) => row.withdrawn_on ?? []));
  // Rows that name different publishers leave open which of them is right.
  const [publisher, ...others] = new Set(rows.flatMap((row) => row.publisher ?? []));
  return {
    title: rows[0].title,
    ...(alternative && { alternative_title: alternative }),
    issns: [...new Set(rows.flatMap((row) => row.issns))],
    ...(publisher && others.length === 0 && { publisher }),
    ...(added && { added_on: added }),
    ...(withdrawn && { withdrawn_on: withdrawn }),
  };
}

function sharesIssn(a: HistoryRow, b: HistoryRow): boolean {
  return a.issns.some((issn) => b.issns.includes(issn));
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
    byShorterTitle = false,
    falseClaimBy,
    otherClaimIssns = [],
    titleGiven,
  }: {
    /** Whether the candidates shown were found by less than the words of the title given. */
    byShorterTitle?: boolean | undefined;
    falseClaimBy?: MatchedBy | undefined;
    /** ISSNs of a false claim under the same title that is not this journal's. */
    otherClaimIssns?: readonly string[] | undefined;
    titleGiven: boolean;
  },
): string {
  // A false claim found by the title given is itself on record, under every word of that title.
  const titlesRead = falseClaimBy === 'title' ? "in DOAJ's journal file or logs" : 'on record';
  const { addedBy, candidates, finding, journal, status, titleMatches, unchecked, withdrawals } =
    verdict;
  const isListed = status === 'listed';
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
    [addedBy === 'title', 'The date in added_on is logged under the same title and another ISSN.'],
    [
      status === 'withdrawn' && candidates.length > 0,
      'A journal with the same title is listed now under other ISSNs. Compare publisher and ISSNs in candidates before reporting this one as withdrawn.',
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
      status === 'title_unmatched',
      "No journal in DOAJ's records has exactly this title, and abbreviations are not expanded. Call oajournals_check_journals with the ISSN or the full title.",
    ],
    [
      byShorterTitle,
      `No title ${titlesRead} holds every word given, so candidates come from a shorter form of the title, or one that differs only in small words such as "of" and "in". Compare publisher and ISSNs before taking one for the journal you mean: unrelated journals share short titles.`,
    ],
    [
      finding === 'issns_of_several',
      'The ISSNs given belong to different listed journals, shown in candidates. Call oajournals_check_journals with one journal per entry.',
    ],
    [
      finding === 'title_listed_elsewhere',
      'No ISSN given is listed, but candidates holds listed journals with the same title. Compare publisher and ISSNs: it may be the same journal under a new ISSN, or another journal with that name.',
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
