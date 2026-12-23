/**
 * @fileoverview Finds the rows that are about one journal, whose two ISSNs often
 * stand in different rows.
 * @module services/journals/issn-groups
 */

/**
 * Splits items into those linked by shared ISSNs, directly or through other
 * items. Groups and their members keep the order of `items`. An item without an
 * ISSN is a group of its own, because nothing links it.
 */
export function groupByIssn<T extends { issns: readonly string[] }>(
  items: readonly T[],
): [T, ...T[]][] {
  /** Every linked ISSN leads to one that stands for its journal. */
  const parents = new Map<string, string>();
  const rootOf = (issn: string) => {
    let at = issn;
    for (let up = parents.get(at); up !== undefined && up !== at; up = parents.get(at)) at = up;
    return at;
  };
  for (const { issns } of items) {
    const [first, ...others] = issns;
    if (first === undefined) continue;
    for (const issn of others) parents.set(rootOf(issn), rootOf(first));
  }

  const groups: [T, ...T[]][] = [];
  const byRoot = new Map<string, [T, ...T[]]>();
  for (const item of items) {
    const [first] = item.issns;
    const root = first === undefined ? undefined : rootOf(first);
    const group = root === undefined ? undefined : byRoot.get(root);
    if (group) {
      group.push(item);
      continue;
    }
    const started: [T, ...T[]] = [item];
    groups.push(started);
    if (root !== undefined) byRoot.set(root, started);
  }
  return groups;
}
