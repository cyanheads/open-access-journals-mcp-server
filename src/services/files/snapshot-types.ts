/**
 * @fileoverview Shapes read from the journal CSV: one row per listed journal,
 * and the subject tree the rows spell out. A value the file leaves blank is absent.
 * @module services/files/snapshot-types
 */

import type { Price } from '@/services/journals/prices.js';

export interface SnapshotRow {
  /** ISO instant the journal was added to the index. */
  addedAt: string;
  alternativeTitle?: string;
  articleRecords?: { count: number; latestAdded?: string };
  authorKeepsCopyright?: boolean;
  /** Country name as the source prints it. */
  country?: string;
  hasApc?: boolean;
  hasOtherCharges?: boolean;
  hasWaiver?: boolean;
  /** Journal homepage URL (`Journal URL`). */
  homepage?: string;
  /** Society or institution named on the record (`Other organisation`). */
  institution?: string;
  /** Valid ISSNs, print first. */
  issns: readonly string[];
  /** Language names as the source prints them. */
  languages: readonly string[];
  licenses: readonly string[];
  preserved: boolean;
  /** The highest APC quoted per currency. Empty unless `hasApc` is true. */
  prices: readonly Price[];
  publisher?: string;
  /** Record ID, the last segment of the journal's page URL. */
  recordId: string;
  reviewProcess: readonly string[];
  /** Full subject paths, such as `Social Sciences: Commerce: Business`. */
  subjectPaths: readonly string[];
  title: string;
  /** Day of the last manual edit, `YYYY-MM-DD`. The live index's `last_updated` also moves in jobs that rewrite every record. */
  updatedOn?: string;
  weeksToPublication?: number;
}

export interface SubjectEntry {
  /** LCC code without the `LCC:` prefix. Absent for the few terms no row gives a code for. */
  code?: string;
  /** Listed journals filed here or on any narrower subject. */
  journals: number;
  /** Path of the subject one level up. Absent at the top level. */
  parentPath?: string;
  /** Path from the top level, levels joined with `: `. Unique. */
  path: string;
  /** The last level of `path`. */
  term: string;
}

export interface SubjectIndex {
  /** Keyed by uppercase code without `LCC:`. */
  byCode: ReadonlyMap<string, SubjectEntry>;
  /** Keyed by `foldText(path)` and by `foldText(term)`. */
  byKey: ReadonlyMap<string, SubjectEntry>;
  byPath: ReadonlyMap<string, SubjectEntry>;
  /** In path order. */
  entries: readonly SubjectEntry[];
}
