/**
 * @fileoverview Markdown for upstream text: every value reads back unchanged
 * from a CommonMark parse, in each place `format()` puts one.
 * @module tests/mcp-server/tools/helpers/text.test
 */

import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  addressLink,
  blockquote,
  labeled,
  nextPage,
  recorded,
  recordedList,
} from '@/mcp-server/tools/definitions/_text.js';

/** What a CommonMark parser makes of each document. Bun has one built in, and the tests run on Node. */
function toHtml(documents: readonly string[]): string[] {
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
const decoded = (html: string) =>
  html.replace(/&(?:amp|gt|lt|quot);/g, (name) => ENTITIES[name] ?? name);

/** The text a reader sees. */
const textOf = (html: string) => decoded(html.replaceAll('<br />\n', '\n').replace(/<[^>]*>/g, ''));
/** Opening tags in order, line breaks aside. */
const tagsOf = (html: string) =>
  [...html.matchAll(/<([a-z][a-z0-9]*)/g)].map(([, tag]) => tag).filter((tag) => tag !== 'br');

/** Text that means something in Markdown or HTML. */
const VALUES: Readonly<Record<string, string>> = {
  emphasis: '**Bold** _and_ *so* __on__ ~~gone~~',
  'emphasis left open': '*Nature **and',
  code: '`rm` and ``two``',
  'a link': '[Click](https://example.org/x) and ![pixel](https://example.org/p.png)',
  'an autolink': '<https://example.org/x> or <mail@example.org>',
  'a pipe': 'Law | Politics |',
  HTML: '<b>x</b><script>alert(1)</script><!-- y -->',
  entities: 'Taylor &amp; Francis &copy; &#42; R&D',
  'a list marker': '- not an item',
  'a plus marker': '+ not an item',
  'a number marker': '1. Internationale Zeitschrift',
  'a heading marker': '# not a heading #',
  'a quote marker': '> not a quote',
  'a backslash': 'C:\\temp\\*.csv and \\\\host\\',
  'a line break': 'First line\nsecond line',
  'an empty line': 'First\n\nsecond',
  'a line break before a marker': 'First\n- second\n# third\n---\n===\n1) fourth',
  'a line break at its end': 'First\n',
  'space around it': '  padded\t ',
  'a table': 'a | b\n--- | ---\nc | d',
  'only punctuation': '***',
  'another script': 'Адам әлемі: 学報 «İmgelem»',
};

/** Each place a value is put, with the elements around it and the text beside it. */
const PLACES: Readonly<
  Record<string, { of: (value: string) => string; read: (value: string) => string; tags: string[] }>
> = {
  'in bold at the start of a list item': {
    of: (value) => `- **${recorded(value)}** · next`,
    read: (value) => `\n${value} · next\n\n`,
    tags: ['ul', 'li', 'strong'],
  },
  'in bold after a word': {
    of: (value) => `- **publisher ${recorded(value)}:** 3 journals`,
    read: (value) => `\npublisher ${value}: 3 journals\n\n`,
    tags: ['ul', 'li', 'strong'],
  },
  'after a label': {
    of: (value) => labeled('Order', recorded(value)),
    read: (value) => `Order: ${value}\n`,
    tags: ['p', 'strong'],
  },
  'in a nested item with another below it': {
    of: (value) => `- x\n  - ${labeled('Publisher', recorded(value))}\n  - y`,
    read: (value) => `\nx\n\nPublisher: ${value}\ny\n\n\n\n`,
    tags: ['ul', 'li', 'ul', 'li', 'strong', 'li'],
  },
  'in a list of values': {
    of: (value) => `- ISSN ${recordedList([value, 'b', value])} · next`,
    read: (value) => `\nISSN ${value} | b | ${value} · next\n\n`,
    tags: ['ul', 'li'],
  },
  'in a quote': {
    of: (value) => blockquote(value),
    read: (value) => `\n${value}\n\n`,
    tags: ['blockquote', 'p'],
  },
};

const CASES = Object.entries(PLACES).flatMap(([place, { of, read, tags }]) =>
  Object.entries(VALUES).map(([name, value]) => ({
    markdown: of(value),
    name,
    place,
    tags,
    text: read(value),
  })),
);
const HTML = toHtml(CASES.map(({ markdown }) => markdown));

describe.each(Object.keys(PLACES))('a value %s', (place) => {
  const cases = CASES.flatMap((testCase, i) =>
    testCase.place === place ? [{ ...testCase, html: HTML[i] as string }] : [],
  );
  it.each(cases)('reads back unchanged with $name', ({ html, tags, text }) => {
    expect(textOf(html)).toBe(text);
    // Nothing in the value became markup, and nothing around it broke.
    expect(tagsOf(html)).toEqual(tags);
  });
});

describe('recorded', () => {
  it.each<[value: boolean | number | string | undefined, text: string]>([
    [undefined, 'not recorded'],
    [true, 'yes'],
    [false, 'no'],
    [0, '0'],
    [0.722, '0.722'],
    [1_234_567, '1234567'],
    ['CC BY-NC', 'CC BY-NC'],
  ])('reads %j as %j', (value, text) => {
    expect(recorded(value)).toBe(text);
  });

  it('tells an absent list from one with a value', () => {
    expect(recordedList(undefined)).toBe('not recorded');
    expect(recordedList([])).toBe('not recorded');
    expect(recordedList(['Spanish'])).toBe('Spanish');
    expect(recordedList(['Spanish', 'Malay (macrolanguage)'])).toBe(
      'Spanish | Malay (macrolanguage)',
    );
  });
});

describe('a link', () => {
  /** With the address as the parser percent-encodes it. */
  const LINKS: Readonly<Record<string, [url: string, href: string]>> = {
    parentheses: [
      'https://example.org/toc_(2024)/issue(1)?a=(b',
      'https://example.org/toc_(2024)/issue(1)?a=(b',
    ],
    spaces: ['https://example.org/about us/fees.html', 'https://example.org/about%20us/fees.html'],
    'an encoded space': ['https://example.org/a%20b', 'https://example.org/a%20b'],
    'angle brackets': ['http://example.org/<id>', 'http://example.org/%3Cid%3E'],
    'an entity': [
      'https://example.org/?a=1&copy=2&amp;b=3',
      'https://example.org/?a=1&copy=2&amp;b=3',
    ],
    'Markdown marks': ['https://example.org/*a*_b_[c]', 'https://example.org/*a*_b_%5Bc%5D'],
    backslashes: ['https://example.org/a\\b\\*c\\', 'https://example.org/a%5Cb%5C*c%5C'],
  };
  const TEXTS: Readonly<Record<string, string>> = {
    'a javascript: scheme': 'javascript:alert(document.cookie)',
    'a data: scheme': 'data:text/html,<b>x</b>',
    'no scheme': 'www.example.org/fees_(all)',
    'a line break': 'https://example.org/a\n- b',
    'a carriage return': 'https://example.org/a\rb',
  };
  const urls = [...Object.values(LINKS).map(([url]) => url), ...Object.values(TEXTS)];
  const html = toHtml(urls.map((url) => `- ${addressLink(url)}, next`));
  const htmlOf = (url: string) => html[urls.indexOf(url)] as string;

  it.each(Object.entries(LINKS))('holds and shows an address with %s', (_, [url, href]) => {
    const [, target, text] = /<a href="([^"]*)">(.*)<\/a>, next/.exec(htmlOf(url)) ?? [];
    expect(decoded(target ?? '')).toBe(href);
    expect(decoded(text ?? '')).toBe(url);
    expect(tagsOf(htmlOf(url))).toEqual(['ul', 'li', 'a']);
  });

  it.each(Object.entries(TEXTS))('is plain text for an address with %s', (_, url) => {
    expect(textOf(htmlOf(url))).toBe(`\n${url} (${url}), next\n\n`.replaceAll('\r', '\n'));
    expect(tagsOf(htmlOf(url))).toEqual(['ul', 'li']);
  });
});

describe('the closing line of a page', () => {
  it('holds the cursor as code, so that it can be copied', () => {
    const cursor = 'eyJ2IjoxLCJxIjoiX19fLS0tIn0_-A';
    const [line, ...others] = nextPage(cursor);
    expect(others).toEqual([]);
    const [html] = toHtml([line as string]);
    expect(html).toBe(`<p><strong>Next page:</strong> cursor <code>${cursor}</code></p>\n`);
  });

  it('is absent on the last page', () => {
    expect(nextPage(undefined)).toEqual([]);
  });
});
