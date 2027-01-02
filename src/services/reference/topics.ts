/**
 * @fileoverview What `oajournals_list_reference` lists: the values the filters
 * accept with their journal counts, the reasons in the withdrawal log, what each
 * status means, and how current each source is.
 * @module services/reference/topics
 */

import type { ChangeLog } from '@/services/files/change-log.js';
import type {
  FileStore,
  SourceFailure,
  SourceName,
  SourceRead,
  SourceStatus,
} from '@/services/files/file-store.js';
import type { JournalSnapshot } from '@/services/files/journal-snapshot.js';
import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import { JOURNAL_STATUSES, type JournalStatus } from '@/services/journals/check-decision.js';
import { containsWords } from '@/services/journals/title-key.js';
import {
  countryCode,
  countryName,
  findLicense,
  findReviewType,
  languageCode,
  languageName,
  STATIC_ENTRIES,
} from '@/services/journals/vocabulary.js';

export const REFERENCE_TOPICS = [
  'subjects',
  'countries',
  'languages',
  'licenses',
  'review_types',
  'statuses',
  'withdrawal_reasons',
  'coverage',
] as const;

export type ReferenceTopic = (typeof REFERENCE_TOPICS)[number];

export interface ReferenceEntry {
  code?: string;
  description?: string;
  /** Journals with this value, or log entries for a withdrawal reason. */
  journals?: number;
  /** Full path of the subject one level up. */
  parent?: string;
  value: string;
}

export interface ReferenceList {
  /** Date of the file the counts come from, {@link NOT_LOADED}, or {@link NO_COUNTS}. */
  countsAsOf: string;
  /** Differs whenever the entries, or their order, can differ. */
  edition: string;
  entries: readonly ReferenceEntry[];
  notes: readonly string[];
}

export type TopicRead =
  | { loaded: true; list: ReferenceList }
  /** The topic is made from this file and has nothing to show without it. */
  | { loaded: false; failure?: SourceFailure; file: string; reason: 'loading' | 'failed' };

export const NOT_LOADED = 'not loaded';
export const NO_COUNTS = 'no counts';

type VocabularyTopic = keyof typeof STATIC_ENTRIES;

const NOTES: Readonly<Record<ReferenceTopic, readonly string[]>> = {
  subjects: [
    'journals counts everything filed under a subject or a narrower one, so counts of different subjects overlap.',
    'The subject input takes a value, a code, or a full path: the parent, a colon and a space, then the value. Narrower subjects are always included.',
    'General Works (A) and General works (R5-130.5) are two subjects whose names differ only in case, so pass the code for those.',
    "A subject shown without a code has none in DOAJ's file. Pass its value.",
  ],
  countries: [
    "The country is the publisher's. The country input takes a value, a two- or three-letter ISO 3166-1 code, a dotted initialism such as U.S.A. or U.K., or another common English name.",
    'These are the countries with listed journals. The other ISO 3166-1 codes and names are accepted too.',
  ],
  languages: [
    'These are languages journals accept manuscripts in. One journal can accept several, so counts overlap.',
    'The language input takes a value, a two- or three-letter code, a regional or script tag such as pt-BR or zh-Hans, or another common English name. A regional tag matches the language, not the publisher country. The other ISO 639-1 codes and names are accepted too.',
  ],
  licenses: [
    'One journal can offer several licenses, so counts overlap.',
    'The license input also takes other spellings, such as cc-by-nc, CC BY-NC 4.0, and the address of the license.',
  ],
  review_types: [
    'One journal can use several types, so counts overlap.',
    'The review_process input also takes short and older names, such as double-blind for Double anonymous peer review.',
  ],
  statuses: [
    'oajournals_check_journals gives not_listed, title_unmatched, and removed_no_reason only after reading every source. When one could not be read, the status is undetermined.',
    "A match on DOAJ's list of false claims is reported beside the status and doesn't change it.",
  ],
  withdrawal_reasons: [
    'journals counts entries in the withdrawal log, which starts on 19 March 2014. A journal withdrawn twice counts twice.',
    "The wording is DOAJ's. Spellings that differ only in case, outer spaces, or a closing semicolon are one entry, shown in the most frequent spelling.",
    'To list the journals behind a reason, pass words from it to oajournals_list_changes in reason_contains.',
  ],
  coverage: [
    'DOAJ lists only fully open-access journals that applied and were accepted. Subscription and hybrid journals are never listed, so absence says nothing about quality.',
    'Conference proceedings series can record no author fees while papers reach them through paid conferences. No field marks them.',
    'Abbreviated journal titles are suggested as candidates, not treated as exact matches. Pass the full title or an ISSN to match directly.',
    'DOAJ has asked its users whether to retire the change log. If it stops, later withdrawals have no recorded reason, and the dates of the two logs show how far they reach.',
  ],
};

const STATUS_MEANINGS: Readonly<Record<JournalStatus, string>> = {
  listed: 'In DOAJ now, found by ISSN or by exact title.',
  continued: 'Not listed itself, but a listed journal records it as a predecessor.',
  withdrawn:
    "Listed once, then withdrawn. The result carries the date and DOAJ's stated reason, which ranges from publishing practice to a closed journal or a dead website.",
  removed_no_reason:
    'Listed once and not now, with no logged withdrawal that explains the removal.',
  not_listed:
    "DOAJ's index, and its logs since March 2014, hold no record of the ISSN. DOAJ lists only fully open-access journals that applied and were accepted, so this is not evidence of a predatory or low-quality journal.",
  title_unmatched:
    "Given without a valid ISSN, and no journal in DOAJ's records has exactly this title. Abbreviated titles are suggested as candidates, not treated as exact matches.",
  ambiguous:
    'What was given fits more than one journal, or its title belongs to journals recorded under other ISSNs. The result names the candidates.',
  undetermined:
    'Not found as listed, but a source could not be read, so an earlier listing or a withdrawal is not ruled out. Check it again in a minute.',
  invalid_input: 'Neither a title nor an ISSN with a valid check digit was given.',
};

interface Vocabulary {
  /** For the lists that carry codes, which are also the ones in name order. */
  codeOf?: (value: string) => string | undefined;
  /** The value the filter reads a text as. */
  find(text: string): string | undefined;
  valuesOf(row: SnapshotRow): readonly string[];
}

const VOCABULARIES: Readonly<Record<VocabularyTopic, Vocabulary>> = {
  countries: {
    codeOf: countryCode,
    find: (text) => named(countryCode(text), countryName),
    valuesOf: ({ country }) => (country ? [country] : []),
  },
  languages: {
    codeOf: languageCode,
    find: (text) => named(languageCode(text), languageName),
    valuesOf: ({ languages }) => languages,
  },
  licenses: { find: findLicense, valuesOf: ({ licenses }) => licenses },
  review_types: { find: findReviewType, valuesOf: ({ reviewProcess }) => reviewProcess },
};

function named(code: string | undefined, nameOf: (code: string) => string): string | undefined {
  return code === undefined ? undefined : nameOf(code);
}

function isVocabularyTopic(topic: ReferenceTopic): topic is VocabularyTopic {
  return Object.hasOwn(VOCABULARIES, topic);
}

/**
 * Reads what a topic lists, waiting at most `waitMs` for the files behind it.
 * Only `subjects` and `withdrawal_reasons` depend on their file. Rejects only
 * when `signal` aborts.
 */
export async function readTopic(
  topic: ReferenceTopic,
  files: FileStore,
  signal: AbortSignal,
  waitMs: number,
): Promise<TopicRead> {
  switch (topic) {
    case 'subjects': {
      const read = await files.journals(signal, waitMs);
      if (!read.loaded) return { ...read, file: 'journal file' };
      return found(topic, read.data.date, read.rows, subjectEntries(read.data));
    }
    case 'countries':
    case 'languages':
    case 'licenses':
    case 'review_types': {
      const read = await files.journals(signal, waitMs);
      if (!read.loaded) return fixed(topic, NOT_LOADED, STATIC_ENTRIES[topic]);
      const { entries, unlisted } = vocabularyEntries(topic, read.data);
      return found(
        topic,
        read.data.date,
        read.rows,
        entries,
        unlisted > 0
          ? [
              `Journals that use other wording, which the filter can't select: ${counted(unlisted)}.`,
            ]
          : [],
      );
    }
    case 'withdrawal_reasons': {
      const read = await files.withdrawalLog(signal, waitMs);
      if (!read.loaded) return { ...read, file: 'withdrawal log' };
      const unstated = read.data.entries.filter((entry) => entry.reason === undefined).length;
      return found(topic, read.data.through, read.rows, reasonEntries(read.data), [
        ...(unstated > 0
          ? [`Log entries that state no reason, left out here: ${counted(unstated)}.`]
          : []),
        `Sources: ${read.data.sheets.map(({ name, url }) => `${name}: ${url}`).join('; ')}.`,
      ]);
    }
    case 'statuses':
      return fixed(
        topic,
        NO_COUNTS,
        JOURNAL_STATUSES.map((value) => ({ value, description: STATUS_MEANINGS[value] })),
      );
    case 'coverage': {
      const reads: readonly Promise<SourceRead<unknown>>[] = [
        files.journals(signal, waitMs),
        files.addedLog(signal, waitMs),
        files.withdrawalLog(signal, waitMs),
        files.falseClaims(signal, waitMs),
      ];
      // Only for the wait: status() also tells a stale copy from a fresh one.
      const [archive] = await Promise.all([files.historicalJournals(signal), ...reads]);
      return fixed(topic, NO_COUNTS, coverageEntries(files.status(), archive.asOf));
    }
    default:
      return topic satisfies never;
  }
}

/**
 * Entries that hold every word of `contains`, in the value, code, parent, or
 * description, and the one the topic's filter reads the whole text as: `Turkey`
 * is in no entry, but names one. Part of a word counts. Text without a letter or
 * digit finds none.
 */
export function entriesContaining(
  topic: ReferenceTopic,
  entries: readonly ReferenceEntry[],
  contains: string,
): readonly ReferenceEntry[] {
  const fits = containsWords(contains);
  const meant = isVocabularyTopic(topic) ? VOCABULARIES[topic].find(contains) : undefined;
  return entries.filter(
    ({ code = '', description = '', parent = '', value }) =>
      value === meant || fits(`${value} ${code} ${parent} ${description}`),
  );
}

function found(
  topic: ReferenceTopic,
  asOf: string,
  rows: number,
  entries: readonly ReferenceEntry[],
  ownNotes: readonly string[] = [],
): TopicRead {
  // The log can gain entries within a day, which its date alone wouldn't show.
  const edition = `${asOf} ${rows}`;
  return {
    loaded: true,
    list: { countsAsOf: asOf, edition, entries, notes: [...NOTES[topic], ...ownNotes] },
  };
}

function fixed(
  topic: ReferenceTopic,
  countsAsOf: string,
  entries: readonly ReferenceEntry[],
): TopicRead {
  return {
    loaded: true,
    list: { countsAsOf, edition: countsAsOf, entries, notes: NOTES[topic] },
  };
}

function subjectEntries({ subjects }: JournalSnapshot): ReferenceEntry[] {
  return subjects.entries.map(({ code, journals, parentPath, term }) => ({
    value: term,
    ...(code && { code }),
    ...(parentPath && { parent: parentPath }),
    journals,
  }));
}

/**
 * The values the topic's filter accepts, with those a newer file adds to them. A
 * value no journal has any more counts 0. `unlisted` is the number of journals
 * with a value the filter doesn't take: a few word their review type themselves.
 */
function vocabularyEntries(
  topic: VocabularyTopic,
  { rows }: JournalSnapshot,
): { entries: ReferenceEntry[]; unlisted: number } {
  const { codeOf, valuesOf } = VOCABULARIES[topic];
  const counts = new Map(STATIC_ENTRIES[topic].map(({ value }) => [value as string, 0]));
  let unlisted = 0;
  for (const row of rows) {
    let listed = true;
    for (const value of new Set(valuesOf(row))) {
      const count = counts.get(value);
      if (count === undefined && !codeOf?.(value)) listed = false;
      else counts.set(value, (count ?? 0) + 1);
    }
    if (!listed) unlisted++;
  }
  const entries = [...counts].map(([value, journals]) => {
    const code = codeOf?.(value);
    return { value, ...(code && { code }), journals };
  });
  if (codeOf) entries.sort((a, b) => a.value.localeCompare(b.value, 'en'));
  return { entries, unlisted };
}

/** Most frequent first, then by wording. */
function reasonEntries({ entries }: ChangeLog): ReferenceEntry[] {
  const groups = new Map<string, Map<string, number>>();
  for (const { reason } of entries) {
    if (reason === undefined) continue;
    const spelling = reason.trim();
    const key = spelling.replace(/\s*;$/, '').toLowerCase();
    const spellings = groups.get(key) ?? new Map<string, number>();
    spellings.set(spelling, (spellings.get(spelling) ?? 0) + 1);
    groups.set(key, spellings);
  }
  return [...groups.values()]
    .map((spellings) => {
      const byCount = [...spellings].sort(([, a], [, b]) => b - a);
      const [value] = byCount[0] as [string, number];
      return { value, journals: byCount.reduce((sum, [, count]) => sum + count, 0) };
    })
    .sort((a, b) => b.journals - a.journals || (a.value < b.value ? -1 : 1));
}

function coverageEntries(
  statuses: Readonly<Record<SourceName, SourceStatus>>,
  historicalAsOf: string,
): ReferenceEntry[] {
  return [
    {
      value: 'live_index',
      description:
        "Read live by every tool that searches or checks, so it is current and has no date or row count here. A withdrawn journal leaves no record in it, and its article records go too. About one listed journal in six has no article records. Article records carry no license, so the journal's applies. Article records do not mark retractions, so check a DOI with Crossref before relying on an article. Author names are as deposited, so one person can appear under several forms. Some articles carry a publication date in the future.",
    },
    {
      value: 'journal_snapshot',
      description: `${stateOf(statuses.journal_snapshot, 'journals', 'made on')} DOAJ's file of every listed journal, which subjects, counts, and medians come from. It can be a month old, so it lags the live index.`,
    },
    {
      value: 'added_log',
      description: `${stateOf(statuses.added_log, 'entries', 'the newest from')} Journals added since 19 March 2014, with title, ISSN, and date. A journal added before that has no date once it is gone.`,
    },
    {
      value: 'withdrawal_log',
      description: `${stateOf(statuses.withdrawal_log, 'entries', 'the newest from')} Journals withdrawn since 19 March 2014, with title, ISSN, date, and reason. An earlier withdrawal leaves no record. Nine in ten entries hold only one ISSN, and country, subject, and publisher are not logged directly; oajournals_list_changes and oajournals_check_journals match entries on ISSN and title against DOAJ's bundled historical journal file (through ${historicalAsOf}) and the live journal file when loaded.`,
    },
    {
      value: 'false_claims_list',
      description: `${stateOf(statuses.false_claims_list, 'rows', 'last updated')} Journals and publishers that claim to be listed, or once did, when they were not. No claim has a date, and about a fifth of the rows have no ISSN.`,
    },
  ];
}

/** One sentence on what is held, and another on a renewal that failed. */
function stateOf(
  { asOf, lastFailure, rows, state }: SourceStatus,
  noun: string,
  dated: string,
): string {
  if (rows === undefined) {
    return state === 'loading'
      ? 'Still loading. Ask again in a minute.'
      : `Not loaded. ${lastFailure ? `${lastFailure.message} ` : ''}Ask again in a minute.`;
  }
  const held = `Loaded: ${counted(rows)} ${noun}, ${asOf ? `${dated} ${asOf}` : 'with no date stated'}.`;
  return state === 'refresh_failed' && lastFailure
    ? `${held} The last attempt to renew it failed, so there may be a newer version. ${lastFailure.message}`
    : held;
}

function counted(count: number): string {
  return count.toLocaleString('en-US');
}
