/**
 * @fileoverview An article row whose every value means something in Markdown:
 * read by a CommonMark parser, each still says what was deposited, in its own
 * item. What a row holds and leaves out is tested through the tool.
 * @module tests/mcp-server/tools/helpers/article-row.test
 */

import { describe, expect, it } from 'vitest';
import { articleRowLines } from '@/mcp-server/tools/definitions/_article-row.js';
import { textOfHtml as textOf, toHtml } from '../../../helpers/markdown.js';

const HOSTILE = '- **A** | <b>B</b> & `c`\n# D [e](https://example.org/x) \\';
const ABSTRACT = `${HOSTILE}\n\n> quoted\n\n1. ${HOSTILE}`;
const PAPER = 'https://example.org/a (1)/b_*c*.pdf?x=1&y=2';
const RECORD = 'https://doaj.org/article/0123456789abcdef0123456789abcdef';

const [html = ''] = toHtml([
  articleRowLines({
    abstract: ABSTRACT,
    added_on: '2026-06-30',
    affiliations: [HOSTILE, 'Skerry Marine Station'],
    author_count: 2,
    author_details: [{ affiliation_numbers: [1, 2], name: HOSTILE, orcid: '1*2*3' }, {}],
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
]);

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
      'Added on': '2026-06-30',
      'Authors, 2 in all': `${HOSTILE} | Ilse Varnholt`,
      'DOAJ record': RECORD,
      DOI: '10.5555/(sici)1<2::aid-a_b_c>3.0.co;2-#',
      Journal: `${HOSTILE} · ISSN 0000-0019 · publisher ${HOSTILE} · volume _7_ · issue ${HOSTILE} · pages 1*-*2`,
      Keywords: `${HOSTILE} | reef`,
      'Matched authors': HOSTILE,
      Published: 'year 2026, month 6',
    });
  });

  it('keep each affiliation in a numbered list and each author on a line of their own', () => {
    const [, affiliationsList = ''] =
      /<strong>Affiliations:<\/strong>\n<ol>\n(.*?)<\/ol>/s.exec(html) ?? [];
    expect(
      [...affiliationsList.matchAll(/<li>(.*?)<\/li>/gs)].map(([, text = '']) => textOf(text)),
    ).toEqual([HOSTILE, 'Skerry Marine Station']);

    const [, list = ''] = /<strong>Author details:<\/strong>\n<ul>\n(.*?)<\/ul>/s.exec(html) ?? [];
    expect([...list.matchAll(/<li>(.*?)<\/li>/gs)].map(([, text = '']) => textOf(text))).toEqual([
      `${HOSTILE} · ORCID iD 1*2*3 · affiliations: 1, 2`,
      'not recorded · ORCID iD not recorded · affiliations: not recorded',
    ]);
  });

  it('omits Affiliations when no author has an affiliation', () => {
    const [withoutAffiliations = ''] = toHtml([
      articleRowLines({
        added_on: '2026-06-30',
        author_count: 1,
        author_details: [{ name: 'Ilse Varnholt' }],
        authors: ['Ilse Varnholt'],
        full_text: [],
        journal: { issns: [] },
        record_url: RECORD,
      }).join('\n'),
    ]);
    expect(withoutAffiliations).not.toContain('Affiliations:');
    expect(withoutAffiliations).toContain('affiliations: not recorded');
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
    expect(html).not.toMatch(/<(?!\/?(?:a|blockquote|br|li|ol|p|strong|ul)\b)/);
  });
});
