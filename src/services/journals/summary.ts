/**
 * @fileoverview Counts and medians over the journal CSV, for journals grouped by
 * one or two of their fields.
 * @module services/journals/summary
 */

import type { SnapshotRow } from '@/services/files/snapshot-types.js';
import { isWithin, LEVEL_SEPARATOR } from '@/services/files/subject-path.js';

export const DIMENSIONS = [
  'country',
  'subject',
  'license',
  'review_process',
  'language',
  'publisher',
  'fees',
  'currency',
  'year_added',
] as const;

export type Dimension = (typeof DIMENSIONS)[number];

/** Dimensions in which one journal can hold several values. */
export const MULTI_VALUED: ReadonlySet<Dimension> = new Set([
  'subject',
  'license',
  'review_process',
  'language',
  'currency',
]);

export const GROUP_ORDERS = ['journals', 'no_fee_share'] as const;

export type GroupOrder = (typeof GROUP_ORDERS)[number];

/** The group of journals that lack the grouped value. */
export const NO_VALUE = 'not recorded';

export interface GroupFigures {
  apc: number;
  /** Journals whose APC is quoted in the currency of `median_apc`. */
  apc_journals: number;
  /** Journals the file gives no fee answer for. Left out at 0. */
  fees_not_recorded?: number;
  journals: number;
  median_apc?: number;
  median_weeks?: number;
  /** From 0 to 1, out of the journals whose fees are recorded. */
  no_fee_share?: number;
  no_fees: number;
  other_fees_only: number;
}

export interface JournalGroup extends GroupFigures {
  values: { [Name in Dimension]?: string };
}

export interface SummaryOptions {
  /** Currency of `median_apc`, except in groups that have a currency of their own. */
  currency: string;
  groupBy: readonly Dimension[];
  order: GroupOrder;
  /** Paths of the subjects filtered by. Subject groups are then their direct children. */
  subjectPaths?: readonly string[] | undefined;
}

type FeeClass = 'apc' | 'none' | 'other_fees_only' | typeof NO_VALUE;

/** An absent answer is not a "no": such a journal is counted apart. */
function feeClass({ hasApc, hasOtherCharges }: SnapshotRow): FeeClass {
  if (hasApc) return 'apc';
  if (hasApc === undefined || hasOtherCharges === undefined) return NO_VALUE;
  return hasOtherCharges ? 'other_fees_only' : 'none';
}

/** Collects one group's journals and works out its figures. */
class Tally {
  readonly #currency: string;
  readonly #fees = new Map<FeeClass, number>();
  readonly #prices: number[] = [];
  readonly #weeks: number[] = [];
  #journals = 0;

  constructor(currency: string) {
    this.#currency = currency;
  }

  add(row: SnapshotRow): void {
    this.#journals++;
    const fees = feeClass(row);
    this.#fees.set(fees, (this.#fees.get(fees) ?? 0) + 1);
    if (row.weeksToPublication !== undefined) this.#weeks.push(row.weeksToPublication);
    const price = row.prices.find(({ currency }) => currency === this.#currency);
    if (price) this.#prices.push(price.amount);
  }

  figures(): GroupFigures {
    const count = (fees: FeeClass) => this.#fees.get(fees) ?? 0;
    const unknown = count(NO_VALUE);
    const known = this.#journals - unknown;
    const medianApc = median(this.#prices);
    const medianWeeks = median(this.#weeks);
    return {
      journals: this.#journals,
      no_fees: count('none'),
      apc: count('apc'),
      other_fees_only: count('other_fees_only'),
      ...(unknown > 0 && { fees_not_recorded: unknown }),
      ...(known > 0 && { no_fee_share: rounded(count('none') / known, 3) }),
      ...(medianWeeks !== undefined && { median_weeks: medianWeeks }),
      ...(medianApc !== undefined && { median_apc: medianApc }),
      apc_journals: this.#prices.length,
    };
  }
}

function median(values: readonly number[]): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  const upper = sorted[sorted.length >> 1];
  if (upper === undefined) return;
  const lower = sorted[(sorted.length - 1) >> 1] as number;
  return rounded((lower + upper) / 2, 2);
}

function rounded(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

/**
 * Subject values of a journal: the top-level areas it is filed in, or, for the
 * subjects at `parents`, their direct children. A journal filed on a parent
 * itself is grouped under that parent.
 */
function subjectValues(paths: readonly string[], parents: readonly string[] | undefined): string[] {
  if (!parents) return paths.map((path) => path.split(LEVEL_SEPARATOR, 1)[0] as string);
  return parents.flatMap((parent) =>
    paths.flatMap((path) => {
      if (!isWithin(path, parent)) return [];
      const end = path.indexOf(LEVEL_SEPARATOR, parent.length + LEVEL_SEPARATOR.length);
      return end < 0 ? path : path.slice(0, end);
    }),
  );
}

/** Every value a journal has in one dimension, each once. Empty puts it in no group. */
function valuesIn(
  dimension: Dimension,
  row: SnapshotRow,
  subjectPaths: readonly string[] | undefined,
): readonly string[] {
  const all = (values: readonly string[]) =>
    values.length > 0 ? [...new Set(values)] : [NO_VALUE];
  switch (dimension) {
    case 'country':
      return [row.country ?? NO_VALUE];
    case 'currency':
      return row.prices.map(({ currency }) => currency);
    case 'fees':
      return [feeClass(row)];
    case 'language':
      return all(row.languages);
    case 'license':
      return all(row.licenses);
    case 'publisher':
      return [row.publisher ?? NO_VALUE];
    case 'review_process':
      return all(row.reviewProcess);
    case 'subject':
      return all(subjectValues(row.subjectPaths, subjectPaths));
    case 'year_added':
      return [row.addedAt.slice(0, 4)];
    default:
      return dimension satisfies never;
  }
}

/** Every combination of one value from each list. */
function combinations(lists: readonly (readonly string[])[]): readonly (readonly string[])[] {
  return lists.reduce<readonly (readonly string[])[]>(
    (rows, values) => rows.flatMap((row) => values.map((value) => [...row, value])),
    [[]],
  );
}

/** Groups `rows`, which the caller has already filtered, and orders the groups. */
export function summarizeJournals(
  rows: readonly SnapshotRow[],
  { currency, groupBy, order, subjectPaths }: SummaryOptions,
): { groups: JournalGroup[]; overall: GroupFigures } {
  const overall = new Tally(currency);
  const tallies = new Map<string, { keys: readonly string[]; tally: Tally }>();
  const currencyAt = groupBy.indexOf('currency');
  for (const row of rows) {
    overall.add(row);
    for (const keys of combinations(groupBy.map((name) => valuesIn(name, row, subjectPaths)))) {
      const id = JSON.stringify(keys);
      let group = tallies.get(id);
      if (!group) {
        group = { keys, tally: new Tally(keys[currencyAt] ?? currency) };
        tallies.set(id, group);
      }
      group.tally.add(row);
    }
  }

  const groups = Array.from(tallies.values(), ({ keys, tally }) => ({
    figures: tally.figures(),
    keys,
  }));
  groups.sort(
    (a, b) =>
      (order === 'no_fee_share'
        ? (b.figures.no_fee_share ?? -1) - (a.figures.no_fee_share ?? -1)
        : 0) ||
      b.figures.journals - a.figures.journals ||
      compareKeys(a.keys, b.keys),
  );
  return {
    groups: groups.map(({ figures, keys }) => ({
      values: Object.fromEntries(groupBy.map((name, i) => [name, keys[i]])),
      ...figures,
    })),
    overall: overall.figures(),
  };
}

function compareKeys(a: readonly string[], b: readonly string[]): number {
  for (const [i, key] of a.entries()) {
    const other = b[i] as string;
    if (key !== other) return key < other ? -1 : 1;
  }
  return 0;
}
