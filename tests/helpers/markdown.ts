/**
 * @fileoverview Reading back the Markdown a tool writes: its escapes undone, and
 * what a CommonMark parser makes of it.
 * @module tests/helpers/markdown
 */

import { execFileSync } from 'node:child_process';

/** Markdown without its escapes, which is what the values were before they were written. */
export function readBack(markdown: string): string {
  const entities: Record<string, string> = { amp: '&', gt: '>', lt: '<' };
  // A code span comes first, because nothing in it is an escape.
  return markdown.replace(
    /`([^`\n]+)`|\\([!-/:-@[-`{-~\n])|&(?:#(\d+)|(amp|gt|lt));/g,
    (_match, span?: string, escaped?: string, code?: string, name = '') =>
      span ?? escaped ?? (code ? String.fromCodePoint(Number(code)) : (entities[name] ?? '')),
  );
}

/** Whether the text holds this number, and not only as a part of a longer number or a date. */
export function statesNumber(text: string, value: number): boolean {
  return new RegExp(`(?<![\\d.-])${String(value).replace('.', '\\.')}(?![\\d-])`).test(text);
}

/** What a CommonMark parser makes of each document. Bun has one built in, and the tests run on Node. */
export function toHtml(documents: readonly string[]): string[] {
  const script =
    'console.log(JSON.stringify((await Bun.stdin.json()).map((text) => Bun.markdown.html(text))))';
  const input = JSON.stringify(documents);
  return JSON.parse(execFileSync('bun', ['-e', script], { encoding: 'utf8', input })) as string[];
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&gt;': '>',
  '&lt;': '<',
  '&quot;': '"',
};

/** The parser's HTML with the entities it writes decoded. */
export function decodeEntities(html: string): string {
  return html.replace(/&(?:amp|gt|lt|quot);/g, (name) => ENTITIES[name] ?? name);
}

/** The text a reader sees. A tag the text ends inside of is dropped too. */
export function textOfHtml(html: string): string {
  return decodeEntities(html.replaceAll('<br />\n', '\n').replace(/<[^>]*(?:>|$)/g, ''));
}
