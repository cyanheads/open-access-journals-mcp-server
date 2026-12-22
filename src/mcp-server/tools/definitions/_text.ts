/**
 * @fileoverview Markdown for `format()`. Text from outside this server is
 * encoded so that it reads back as `structuredContent` has it, and a value the
 * source leaves out is said to be missing instead of being skipped.
 *
 * Put these values in paragraphs and list items. A value can hold a line break,
 * which a list item keeps and a heading or a table row would end at.
 * @module mcp-server/tools/definitions/_text
 */

import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';

/** Stands for an absent value where a reader would expect one. */
export const NOT_RECORDED = 'not recorded';

/** Numbers print ungrouped, as `structuredContent` has them. */
export function recorded(value: boolean | number | string | undefined): string {
  switch (typeof value) {
    case 'undefined':
      return NOT_RECORDED;
    case 'boolean':
      return value ? 'yes' : 'no';
    default:
      return escapeMarkdownInline(String(value));
  }
}

/** Joined with bars. Values hold commas and semicolons, and a bar inside one is escaped. */
export function recordedList(values: readonly string[] | undefined): string {
  return values?.length ? values.map(escapeMarkdownInline).join(' | ') : NOT_RECORDED;
}

/** `**label:** text`, for text that is already Markdown. */
export function labeled(label: string, text: string): string {
  return `**${label}:** ${text}`;
}

/** A field of a row, as an item nested under the row's own. */
export function nestedField(label: string, text: string): string {
  return `  - ${labeled(label, text)}`;
}

/** A link that shows the address itself, so that a reader can copy it. */
export function addressLink(url: string): string {
  return markdownLink(url, url);
}

/** Text that can run to several lines, such as an abstract. */
export function blockquote(text: string): string {
  return escapeMarkdownInline(text)
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** The closing line of a page that has another one after it. */
export function nextPage(cursor: string | undefined): string[] {
  return cursor === undefined ? [] : [labeled('Next page', `cursor \`${cursor}\``)];
}
