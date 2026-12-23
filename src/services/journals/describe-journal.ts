/**
 * @fileoverview A listed journal as every tool with a `detail` input returns it:
 * its row and, in full, its policies with what only the journal file records.
 * @module services/journals/describe-journal
 */

import type { JournalSnapshot } from '@/services/files/journal-snapshot.js';
import {
  type JournalPolicy,
  type JournalRow,
  recordIssns,
  toJournalPolicy,
  toJournalRow,
} from '@/services/index-api/mappers.js';
import type { JournalRecord } from '@/services/index-api/records.js';

export const JOURNAL_DETAILS = ['summary', 'full'] as const;

export type JournalDetail = (typeof JOURNAL_DETAILS)[number];

/** What the journal file holds about a record and the live index doesn't return. */
interface FileFacts {
  article_records?: { count: number; latest_added?: string; snapshot_date: string };
  record_updated?: { date: string; snapshot_date: string };
}

export type FullPolicy = JournalPolicy & FileFacts;

export interface DescribedJournal extends JournalRow {
  /** Set with the detail `full`. */
  policy?: FullPolicy;
}

/** Without a `snapshot`, the policy lacks what comes from the journal file. */
export function describeJournal(
  record: JournalRecord,
  snapshot: JournalSnapshot | undefined,
  detail: JournalDetail,
): DescribedJournal {
  const row = toJournalRow(record);
  if (detail === 'summary') return row;
  return {
    ...row,
    policy: { ...toJournalPolicy(record), ...(snapshot && fileFacts(record, snapshot)) },
  };
}

/** Matched by record ID, because another journal can hold one of the ISSNs. */
function fileFacts(
  record: JournalRecord,
  { date: snapshot_date, issns }: JournalSnapshot,
): FileFacts {
  const row = recordIssns(record)
    .flatMap((issn) => issns.get(issn))
    .find(({ recordId }) => recordId === record.id);
  if (!row) return {};
  const { articleRecords: articles, updatedOn } = row;
  return {
    ...(articles && {
      article_records: {
        count: articles.count,
        ...(articles.latestAdded && { latest_added: articles.latestAdded.slice(0, 10) }),
        snapshot_date,
      },
    }),
    ...(updatedOn && { record_updated: { date: updatedOn, snapshot_date } }),
  };
}
