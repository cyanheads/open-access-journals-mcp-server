/**
 * @fileoverview The form of a subject path, such as
 * `Social Sciences: Commerce: Business`, and how two of them relate.
 * @module services/files/subject-path
 */

/** Stands between the levels of a path. A few terms hold it themselves. */
export const LEVEL_SEPARATOR = ': ';

/** Whether `path` is `ancestor` or a subject below it. */
export function isWithin(path: string, ancestor: string): boolean {
  return path === ancestor || path.startsWith(ancestor + LEVEL_SEPARATOR);
}

/** The path one level up, or `undefined` at the top level. */
export function parentOf(path: string): string | undefined {
  const lastLevel = path.lastIndexOf(LEVEL_SEPARATOR);
  return lastLevel < 0 ? undefined : path.slice(0, lastLevel);
}
