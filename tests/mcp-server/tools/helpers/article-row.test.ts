/**
 * @fileoverview An article row whose every value means something in Markdown:
 * read by a CommonMark parser, each still says what was deposited, in its own
 * item. What a row holds and leaves out is tested through the tool.
 * @module tests/mcp-server/tools/helpers/article-row.test
 */

import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { articleRowLines } from '@/mcp-server/tools/definitions/_article-row.js';

/** What a CommonMark parser makes of the text. Bun has one built in, and the tests run on Node. */
function toHtml(markdown: string): string {
  const script = 'console.log(Bun.markdown.html(await Bun.stdin.text()))';
  return execFileSync('bun', ['-e', script], { encoding: 'utf8', input: markdown });
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&gt;': '>',
  '&lt;': '<',
  '&quot;': '"',
};
const textOf = (html: string) =>
  html
    .replaceAll('<br />\n', '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|gt|lt|quot);/g, (name) => ENTITIES[name] ?? name);

const HOSTILE = '- **A** | <b>B</b> & `c`\n# D [e](https://example.org/x) \\';
const ABSTRACT = `${HOSTILE}\n\n> quoted\n\n1. ${HOSTILE}`;
const PAPER = 'https://example.org/a (1)/b_*c*.pdf?x=1&y=2';
const RECORD = 'https://doaj.org/article/0123456789abcdef0123456789abcdef';

const html = toHtml(
  articleRowLines({
    abstract: ABSTRACT,
    author_count: 2,
    author_details: [
      { affiliations: [HOSTILE, 'Skerry Marine Station'], name: HOSTILE, orcid: '1*2*3' },
      {},
    ],
    authors: [HOSTILE, 'Ilse Varnholt'],
    doi: '10.5555/(sici)1<2::aid-a_b_c>3.0.co;2-#',
    full_text: [
      { content_type: HOSTILE, url: PAPER },
      { url: 'javascript:alert(1)' },
      { url: 'https://example.org/one\nline' },
    ],
    journal: {
      issns: ['0000-0019'],
      issue: HOSTILE,
      pages: '1*-*2',
      publisher: HOSTILE,
      title: HOSTILE,
      volume: '_7_',
    },
    keywords: [HOSTILE, 'reef'],
    matched_authors: [HOSTILE],
    month: 6,
    record_url: RECORD,
    title: HOSTILE,
    year: 2026,
  }).join('\n'),
);

describe('values that mean something in Markdown', () => {
  it('read back unchanged, each in its own item', () => {
    expect(textOf(/^<ul>\n<li><strong>(.*?)<\/strong>\n<ul>/s.exec(html)?.[1] ?? '')).toBe(HOSTILE);
    const items = [...html.matchAll(/<li><strong>([^<]*?):<\/strong> (.*?)<\/li>/gs)];
    const { 'Full text': links, ...read } = Object.fromEntries(
      items.map(([, label = '', text = '']) => [label, textOf(text)]),
    );
    expect(links).toContain(`${PAPER} (${HOSTILE})`);
    expect(links).toContain('javascript:alert(1)');
    expect(links).toContain('https://example.org/one\nline');
    expect(read).toEqual({
      'Authors, 2 in all': `${HOSTILE} | Ilse Varnholt`,
      'DOAJ record': RECORD,
      DOI: '10.5555/(sici)1<2::aid-a_b_c>3.0.co;2-#',
      Journal: `${HOSTILE} · ISSN 0000-0019 · publisher ${HOSTILE} · volume _7_ · issue ${HOSTILE} · pages 1*-*2`,
      Keywords: `${HOSTILE} | reef`,
      'Matched authors': HOSTILE,
      Published: 'year 2026, month 6',
    });
  });

  it('keep each author on a line of their own', () => {
    const [, list = ''] = /<strong>Author details:<\/strong>\n<ul>\n(.*?)<\/ul>/s.exec(html) ?? [];
    expect([...list.matchAll(/<li>(.*?)<\/li>/gs)].map(([, text = '']) => textOf(text))).toEqual([
      `${HOSTILE} · ORCID iD 1*2*3 · affiliations: ${HOSTILE} | Skerry Marine Station`,
      'not recorded · ORCID iD not recorded · affiliations: not recorded',
    ]);
  });

  it('keep the abstract in one quotation, every line break included', () => {
    const [, quote = ''] = /<blockquote>\n(.*?)<\/blockquote>/s.exec(html) ?? [];
    expect(textOf(quote).trim()).toBe(ABSTRACT);
    expect(quote).not.toMatch(/<(?:blockquote|h1|li|ol|ul)>/);
  });

  it('become no link but the addresses of the record itself', () => {
    const targets = [...html.matchAll(/<a href="([^"]*)"/g)].map(([, href = '']) =>
      decodeURI(href).replaceAll('&amp;', '&'),
    );
    expect(targets).toEqual([PAPER, RECORD]);
    expect(html).not.toMatch(/<(?!\/?(?:a|blockquote|br|li|p|strong|ul)\b)/);
  });
});
