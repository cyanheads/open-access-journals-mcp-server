/**
 * @fileoverview English month names, as the change logs and article records
 * write them.
 * @module services/journals/month-name
 */

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** 1–12 for a month's name in any case, whole or cut short to three letters or more. */
export function monthNumber(name: string): number | undefined {
  if (name.length < 3) return;
  const index = MONTHS.findIndex((month) => month.startsWith(name.toLowerCase()));
  return index < 0 ? undefined : index + 1;
}
