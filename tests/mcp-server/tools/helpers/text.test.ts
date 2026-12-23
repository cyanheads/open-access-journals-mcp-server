/**
 * @fileoverview Markdown for upstream text: every value reads back unchanged
 * from a CommonMark parse, in each place `format()` puts one.
 * @module tests/mcp-server/tools/helpers/text.test
 */

import { describe, expect, it } from 'vitest';
import {
  addressLink,
  blockquote,
  labeled,
  nextPage,
  recorded,
  recordedList,
} from '@/mcp-server/tools/definitions/_text.js';
import { decodeEntities, textOfHtml, toHtml } from '../../../helpers/markdown.js';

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
    expect(textOfHtml(html)).toBe(text);
    // Nothing in the value became markup, and nothing around it broke.
    expect(tagsOf(html)).toEqual(tags);
  });
});

describe('a character no reader can see', () => {
  const HIDDEN = {
    'a right-to-left override': '\u{202e}',
    'a zero-width space': '\u{200b}',
    'a soft hyphen': '\u{ad}',
    'a tag letter': '\u{e0061}',
    'a byte order mark': '\u{feff}',
  };
  const MARKDOWN = Object.values(HIDDEN).map((hidden) =>
    [
      `- **${recorded(`${hidden}Soil${hidden}`)}** · next`,
      recordedList([`Soil${hidden}`, hidden]),
      blockquote(`Soil ${hidden}\n${hidden}`),
      addressLink(`https://example.org/${hidden}soil`),
    ].join('\n\n'),
  );
  const PARSED = toHtml(MARKDOWN);

  it.each(Object.entries(HIDDEN).map(([name, hidden], i) => ({ hidden, i, name })))(
    'is written out for $name, and reads back as itself',
    ({ hidden, i }) => {
      expect(MARKDOWN[i]).not.toContain(hidden);
      expect(MARKDOWN[i]).toContain(`&#${hidden.codePointAt(0)};`);
      const text = textOfHtml(PARSED[i] as string);
      expect(text).toContain(`${hidden}Soil${hidden} · next`);
      expect(text).toContain(`Soil${hidden} | ${hidden}`);
      expect(text).toContain(`Soil ${hidden}\n${hidden}`);
      expect(text).toContain(`https://example.org/${hidden}soil`);
    },
  );

  it('is kept where a script or an emoji needs it', () => {
    const persian = 'می\u{200c}خواهم';
    const emoji = '👩\u{200d}🔬 ❤\u{fe0f}';
    expect(recorded(persian)).toBe(persian);
    expect(recorded(emoji)).toBe(emoji);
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
    expect(decodeEntities(target ?? '')).toBe(href);
    expect(decodeEntities(text ?? '')).toBe(url);
    expect(tagsOf(htmlOf(url))).toEqual(['ul', 'li', 'a']);
  });

  it.each(Object.entries(TEXTS))('is plain text for an address with %s', (_, url) => {
    expect(textOfHtml(htmlOf(url))).toBe(`\n${url} (${url}), next\n\n`.replaceAll('\r', '\n'));
    expect(tagsOf(htmlOf(url))).toEqual(['ul', 'li']);
  });
});

describe('the end of a page', () => {
  it('holds the cursor as code, in a paragraph of its own, so that it can be copied', () => {
    const cursor = 'eyJ2IjoxLCJxIjoiX19fLS0tIn0_-A';
    const [html] = toHtml([['- The last row.', ...nextPage(cursor)].join('\n')]);
    expect(html).toBe(
      `<ul>\n<li>The last row.</li>\n</ul>\n<p><strong>Next page:</strong> cursor <code>${cursor}</code></p>\n`,
    );
  });

  it('is absent on the last page', () => {
    expect(nextPage(undefined)).toEqual([]);
  });
});
