/**
 * @fileoverview Deposited article text as plain text: what is a tag and what is
 * a `<` that means less than, where lines break, which numbers must not run
 * together, what references decode to, and what the longest hostile text costs.
 * @module tests/services/index-api/markup.test
 */

import { describe, expect, it } from 'vitest';
import { plainText } from '@/services/index-api/markup.js';
import { expectLinear } from '../../helpers/cpu-time.js';

/** As in a title, a keyword, or a name. */
const line = (text: string) => plainText(text, ' ');
/** As in an abstract. */
const block = (text: string) => plainText(text, '\n');

const TAGS_NAMED = 'Etiquetas como <title>, <meta>, <h1>, <img alt> y <span>';

describe('a tag', () => {
  it.each([
    ['is one half of a pair', 'Prawn <i>Penaeus</i>', 'Prawn Penaeus'],
    ['is one half of a pair in the other order', '</keyword>reef<keyword>', 'reef'],
    ['is one half of a pair in another case', '<I>Penaeus</i>', 'Penaeus'],
    ['has a name nobody lists', '<named-content>Penaeus</named-content>', 'Penaeus'],
    ['was encoded', 'Bear (&lt;i&gt;Melursus&lt;/i&gt;)', 'Bear (Melursus)'],
    ['was encoded twice', '&amp;lt;i&amp;gt;Melursus&amp;lt;/i&amp;gt;', 'Melursus'],
    ['has an attribute, though nothing closes it', 'a <span lang="en">b', 'a b'],
    ['has an unquoted attribute', '<font size=2>a</font>', 'a'],
    ['has a sign for a tag in a quoted attribute', '<math alttext="$P<.05>$">P</math>', 'P'],
    ['has an attribute with no value beside one', '<iframe src="x" async></iframe>a', 'a'],
    [
      'has quotes that are out of step',
      '<span style="font-family:"Century Schoolbook",serif">a</span>',
      'a',
    ],
    ['has no space between attributes', '<img width="1"height="2">a', 'a'],
    ['has a prefix', 'a<o:p> b', 'a b'],
    ['ends in a slash', 'a<graphic/> b', 'a b'],
    ['stands alone as p', 'one<p>two', 'one two'],
    ['stands alone as br', 'one<br>two', 'one two'],
    ['stands alone as hr', 'one<HR>two', 'one two'],
  ])('is removed when it %s', (_, deposited, expected) => {
    expect(line(deposited)).toBe(expected);
  });

  it.each([
    'p <0.05',
    'p < 0.05 and q > 3',
    '<10 years',
    'a<b and c>d',
    'for 1<p and q>2',
    '<正>',
    TAGS_NAMED,
    'the elements <article> and <note>',
    'write to <ilse@example.org> or see <https://example.org/a>',
    'see <urn:isbn:0451450523> and <doi:10.5555>',
    'a stray </i> and a last <',
    'low energy J<d, and <X2> = 4',
    'a <!-- comment that never ends',
    'a <?xml instruction that never ends',
    'x <? 5 and y > 3',
    'a balance of $<![CDATA[ $ \\dot{B} > 0$',
  ])('is not what is in %j', (text) => {
    expect(block(text)).toBe(text);
    expect(line(text)).toBe(text);
  });

  it('is told from words between signs in the same text', () => {
    expect(line('<b>Results</b>: 1<b and c>2, 1<p and q>2 <p>End</p>')).toBe(
      'Results: 1<b and c>2, 1<p and q>2 End',
    );
    expect(line('<i>κ</i><88 and <i>P</i> <0.05')).toBe('κ<88 and P <0.05');
  });

  it('leaves the space around it as it was', () => {
    expect(line('of<i> C. jejuni </i>in mice')).toBe('of C. jejuni in mice');
    expect(line('x</i>y<i>z')).toBe('xyz');
  });
});

describe('a block tag', () => {
  it('is one line break in an abstract and one space elsewhere', () => {
    const text = '<h4>Background</h4>Sustaining';
    expect(block(text)).toBe('Background\nSustaining');
    expect(line(text)).toBe('Background Sustaining');
  });

  it.each([
    ['paragraphs', '<p>One </p>\r\n\r\n <p> Two</p>', 'One\nTwo'],
    ['several in a row', 'One<br/><br/><p></p><div>Two</div>', 'One\nTwo'],
    ['a list', '<ul><li>One</li><li>Two</li></ul>', 'One\nTwo'],
    ['a table', '<table><tr><td>1</td><td>2</td></tr></table>', '1\n2'],
    ['sections', '<jats:sec><jats:title>Aim</jats:title><jats:p>To</jats:p></jats:sec>', 'Aim\nTo'],
    ['text inside other tags', '<p><b>One</b></p><p><i> </i><i>Two</i></p>', 'One\nTwo'],
    ['a mark of Word, which is no paragraph', 'One<o:p></o:p>, two', 'One, two'],
  ])('breaks the line once for %s', (_, deposited, expected) => {
    expect(block(deposited)).toBe(expected);
  });

  it('leaves the lines of the text itself alone', () => {
    const plain = 'Background: a survey.\r\n\r\nResults:  341 corals.';
    expect(block(plain)).toBe(plain);
    expect(block(`${plain}<br/>The <i>end</i>`)).toBe(`${plain}\nThe end`);
  });
});

describe('a number', () => {
  it.each([
    ['10<sup>5</sup> cells', '10^5 cells'],
    ['10<sup>−3</sup>, 10<sup>&#8722;3</sup>, 10<sup>-3</sup>', '10^−3, 10^−3, 10^-3'],
    ['10<sup> 5 </sup>m', '10^5 m'],
    ['10<sup><i>5</i></sup>', '10^5'],
    ['<b>10</b><sup class="a">5</sup>', '10^5'],
    ['10<sup>.5</sup>', '10^.5'],
    ['5<sup>1</sup>00 mm', '5^1 00 mm'],
    ['10<sup>3<sup>2</sup></sup>', '10^3^2'],
    ['۱۰<sup>۵</sup>', '۱۰^۵'],
    ['2<sup>−ΔΔCt</sup>, 2<sup>-∆∆Ct</sup>', '2^−ΔΔCt, 2^-∆∆Ct'],
    ['10<sup>−</sup><sup>3</sup>, 10<sup>-</sup> <sup>12</sup>', '10^−3, 10^-12'],
    ['GF(2<sup><i>n</i></sup>) and 2<sup>k−1</sup>', 'GF(2^n) and 2^k−1'],
    ['log<sub>10</sub>5', 'log10 5'],
    ['Ank<sup>A3</sup>2D3', 'AnkA3 2D3'],
    ['10<br/><sup>5</sup>', '10 5'],
  ])('stays apart from a script beside it in %j', (deposited, expected) => {
    expect(line(deposited)).toBe(expected);
  });

  it.each([
    ['cm<sup>2</sup>', 'cm2'],
    ['the 19<sup>th</sup> century', 'the 19th century'],
    ['30<sup>o</sup>', '30o'],
    ['CD4<sup>+</sup> T cells', 'CD4+ T cells'],
    ['CD4<sup>−</sup>CD8<sup>−</sup> and ob3<sup>−/−</sup> mice', 'CD4−CD8− and ob3−/− mice'],
    ['the 2<sup>nd</sup>, DSM 22220<sup>T</sup>, 5.6<sup>a</sup>', 'the 2nd, DSM 22220T, 5.6a'],
    ['H<sub>2</sub>O and P2<sub>1</sub>/c', 'H2O and P21/c'],
    ['<sup>18</sup>F', '18F'],
    ['10<sup/>5', '105'],
    ['10<sup></sup>5', '105'],
  ])('has no caret in %j', (deposited, expected) => {
    expect(line(deposited)).toBe(expected);
  });
});

describe('a character reference', () => {
  it.each([
    ['named', 'Zo&euml; &amp; R&eacute;gulation', 'Zoë & Régulation'],
    ['with a digit in its name', '&frac12; &blk14;', '½ ░'],
    ['with a long name', '&CounterClockwiseContourIntegral;', '∳'],
    ['decimal', '&#8722;&#946;', '−β'],
    ['with leading zeros', '&#0945;&#00000945;&#x0003B1;', 'ααα'],
    ['hexadecimal', '&#x3b2;&#X3B2;', 'ββ'],
    ['in the old Windows range', '&#146;', '’'],
    ['encoded twice', '&amp;#956;m', 'μm'],
    ['encoded five times', '&amp;amp;amp;amp;nbsp;x&amp;amp;amp;amp;lt;5', 'x<5'],
    ['to an ampersand', 'Texas A&amp;amp;M', 'Texas A&M'],
    ['to a sign, which opens no tag', '&lt;0.05 &lt;b and c&gt;', '<0.05 <b and c>'],
    ['after a word', 'a&nbsp;b', 'a\u00a0b'],
  ])('is decoded when it is %s', (_, deposited, expected) => {
    expect(line(deposited)).toBe(expected);
  });

  it.each([
    'R&D at A&M & co.',
    '&foo; &epsilon &#946 &#x3b2',
    'a&b;',
    '&#0; &#xD800; &#x110000; &#99999999999999999999;',
    '&#xyz; &#; &;',
  ])('stays when it names no character, as in %j', (text) => {
    expect(line(text)).toBe(text);
  });

  it('that is unknown loses only the encoding of its ampersand', () => {
    expect(line('&amp;foo; &amp;#0;')).toBe('&foo; &#0;');
  });

  it('is decoded once, so what it spells is not read again', () => {
    expect(line('&amp;lt;b&amp;gt; or &#38;lt;')).toBe('<b> or &lt;');
  });
});

describe('what is no text', () => {
  it.each([
    ['a comment', 'a<!-- <p>b</p> > --> c', 'a c'],
    ['an empty comment', 'a<!--> b', 'a b'],
    ['a processing instruction', 'a<?fx-imagestate width="1.6" height="2"?> b', 'a b'],
    [
      'an instruction that closes like a tag',
      'Abstract<?xml:namespace prefix = o ns = "urn:x" /><o:p></o:p> text <?x?>',
      'Abstract text',
    ],
    ['the end of a conditional comment', 'a<![endif]--> b', 'a b'],
    ['a script', 'a<script type="text/javascript">if (a<b) { x("<p>"); }</script> b', 'a b'],
    ['a style', 'a<STYLE>p { color: red }</STYLE > b', 'a b'],
    ["Word's xml", 'a<xml> <w:View>Normal</w:View> </xml> b', 'a b'],
    [
      "Word's comment",
      '<!--[if gte mso 9]><xml><w:View>Normal</w:View></xml><![endif]-->Aim',
      'Aim',
    ],
  ])('is dropped: %s', (_, deposited, expected) => {
    expect(block(deposited)).toBe(expected);
  });

  it('is only the content of an element that is closed', () => {
    expect(block('a <script src="x">b <i>c</i>')).toBe('a b c');
    expect(block('the tags <body>, <script>, <h1>')).toBe('the tags <body>, <script>, <h1>');
    expect(block('a <!-- b <i>c</i>')).toBe('a <!-- b c');
  });

  it('can be everything there is', () => {
    expect(block('<p></p>')).toBe('');
    expect(line('&nbsp;')).toBe('');
    expect(line('<!-- a -->')).toBe('');
  });
});

describe('the time it takes', () => {
  /** What is repeated, and what follows once. */
  const HOSTILE: Record<string, readonly [unit: string, end?: string]> = {
    'signs alone': ['<'],
    'openers without an end': ['<a '],
    'pairs of nothing': ['<i>'],
    'one opener and spaces': [' ', ''],
    'quotes that never close': ['<a b="'],
    'quotes of both kinds': [`<a b="<a b='`],
    'attributes of one tag': [' b="<a"'],
    'attributes in and out of quotes': [`<a x='<a x="' x='`],
    'unquoted attributes': ['<a b=c '],
    'misquoted attributes': ['<a b="c"d '],
    comments: ['<!--'],
    'comments but one': ['<!--', '-->'],
    instructions: ['<?a '],
    conditions: ['<![if '],
    ampersands: ['&'],
    'encoded ampersands': ['&amp;'],
    'an ampersand encoded over and over': ['amp;'],
    'digits of one reference': ['0'],
    'scripts that never close': ['<script a=1>'],
    'closed scripts': ['<script>a</script>'],
    'styles closed once': ['<style>', '</style>'],
    paragraphs: ['<p> '],
    'blank lines between tags': ['<p>\n\n</p>'],
    superscripts: ['10<sup>5</sup>'],
    'minus signs in tags of their own': ['10<sup>−</sup> '],
    'superscripts that hold only spaces': [' ', '</sup>'],
  };
  const START: Record<string, string> = {
    'an ampersand encoded over and over': '&',
    'attributes of one tag': '<a',
    'digits of one reference': '&#',
    'one opener and spaces': '<i',
    'superscripts that hold only spaces': '10<sup>',
  };

  it.each(Object.entries(HOSTILE))(
    'grows with the text for %s',
    (name, [unit, end = '']) => {
      expectLinear((chars) => {
        const text = `${START[name] ?? ''}${unit.repeat(Math.ceil(chars / unit.length))}${end}`;
        return () => block(text);
      });
    },
    0,
  );
});
