/**
 * @fileoverview The `notice` field of every tool, joined from the fragments that
 * apply to one answer.
 * @module mcp-server/tools/definitions/_notices
 */

/**
 * Writes the fragments that apply, in order, as the answer's one notice. A
 * condition that doesn't hold leaves `false` or `undefined` in the list. When
 * none holds, the answer has no notice.
 */
export function writeNotice(
  { enrich }: { enrich: { notice(text: string): void } },
  fragments: readonly (string | false | undefined)[],
): void {
  const notice = fragments.filter(Boolean).join(' ');
  if (notice) enrich.notice(notice);
}
