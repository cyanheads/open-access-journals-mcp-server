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
    ['ends in a slash', 'a<xref/> b', 'a b'],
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
    'tags <graphic> and <inline-graphic> in prose',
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
    // Live DOAJ records (#26): spaced powers of ten and fullwidth minus.
    [
      '1.3 × 10 <sup>1</sup>~1.3 × 10<sup>6</sup> CFU·mL<sup>−1</sup>',
      '1.3 × 10^1~1.3 × 10^6 CFU·mL−1',
    ],
    ['0.501&times;10<sup>－3</sup>', '0.501×10^－3'],
    ['0.657×10 <sup>-3</sup> mm <sup>2</sup> /s', '0.657×10^-3 mm 2 /s'],
    // Unicode hyphen/minus and plus variants in single and split tags.
    [
      '10<sup>‐3</sup>, 10<sup>‑3</sup>, 10<sup>﹣3</sup>, 10<sup>－3</sup>',
      '10^‐3, 10^‑3, 10^﹣3, 10^－3',
    ],
    ['10<sup>＋3</sup>, 10<sup>﹢3</sup>', '10^＋3, 10^﹢3'],
    [
      '10<sup>‐</sup><sup>3</sup>, 10<sup>‑</sup><sup>3</sup>, 10<sup>﹣</sup><sup>3</sup>, 10<sup>－</sup><sup>3</sup>',
      '10^‐3, 10^‑3, 10^﹣3, 10^－3',
    ],
    ['1.3 × 10 <sup>－</sup><sup>3</sup>', '1.3 × 10^－3'],
    // Spaced <sup> after multiplication sign + 10, including NBSP, tab, and inline tags.
    [
      '1.3 · 10 <sup>4</sup>, 1.3 ⋅ 10 <sup>4</sup>, 1.3 * 10 <sup>4</sup>',
      '1.3 · 10^4, 1.3 ⋅ 10^4, 1.3 * 10^4',
    ],
    ['1.5 x 10 <sup>-4</sup> and 1.5X10 <sup>-4</sup>', '1.5 x 10^-4 and 1.5X10^-4'],
    ['1.2 × 10\u00a0<sup>5</sup> and 1.2 × 10\t<sup>5</sup>', '1.2 × 10^5 and 1.2 × 10^5'],
    ['1.5 × 10&thinsp;<sup>5</sup>', '1.5 × 10^5'],
    ['1.5 × 10\u2009<sup>5</sup>', '1.5 × 10^5'],
    ['1.5 × 10\u202f<sup>5</sup>', '1.5 × 10^5'],
    ['1.5 × 10\u2002<sup>5</sup>', '1.5 × 10^5'],
    ['1.5\u2009×\u200910\u202f<sup>−3</sup>', '1.5\u2009×\u200910^−3'],
    ['1.3 × <b>10</b> <sup>1</sup>', '1.3 × 10^1'],
    ['1.3 <i>×</i> <b>10</b> <sup><i>1</i></sup>', '1.3 × 10^1'],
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
    ['CD4<sup>＋</sup> and CD4<sup>－</sup>', 'CD4＋ and CD4－'],
    ['100 <sup>13</sup>C', '100 13C'],
    ['Table 10 <sup>1</sup> shows', 'Table 10 1 shows'],
    ['Appendix 10 <sup>1</sup>', 'Appendix 10 1'],
    ['10 <sup>1</sup> footnote', '10 1 footnote'],
    ['2020 <sup>1,2</sup>', '2020 1,2'],
    ['1.3 × 10 <sup>a</sup>', '1.3 × 10 a'],
    ['1.3 × 100 <sup>1</sup>', '1.3 × 100 1'],
    ['1.3 × 10\n<sup>1</sup>', '1.3 × 10\n1'],
    ['1.5 × 10<br/><sup>5</sup>', '1.5 × 10 5'],
    ['100\u2009<sup>13</sup>C', '100\u200913C'],
    ['Table 10\u2009<sup>1</sup>', 'Table 10\u20091'],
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

describe('an image formula', () => {
  it.each([
    [
      'a self-closing graphic in the middle (DOAJ 0078d29b)',
      'Eigenvalues of the <inline-formula><graphic file="1029-242X-2006-37191-i1.gif"/></inline-formula>-Laplacian and disconjugacy criteria',
      'Eigenvalues of the [image]-Laplacian and disconjugacy criteria',
    ],
    [
      'a graphic at the start',
      '<graphic file="a.gif"/>-Laplacian criteria',
      '[image]-Laplacian criteria',
    ],
    [
      'a graphic at the end',
      'Two polynomial division inequalities in <inline-formula><graphic file="1029-242X-2006-37191-i1.gif"/></inline-formula>',
      'Two polynomial division inequalities in [image]',
    ],
    ['a standalone graphic', '<graphic file="a.gif"/>', '[image]'],
    [
      'a paired graphic with a closing tag',
      'Value of <graphic xlink:href="a.jpg"></graphic> here',
      'Value of [image] here',
    ],
    [
      'a paired inline-graphic with a closing tag',
      'Value of <inline-graphic xlink:href="a.jpg"></inline-graphic> here',
      'Value of [image] here',
    ],
    [
      'a prefixed jats/m/mml graphic or inline-graphic',
      '<jats:graphic xlink:href="a.jpg"/>, <m:inline-graphic xlink:href="b.jpg"/>, <mml:graphic xlink:href="c.jpg"></mml:graphic>',
      '[image], [image], [image]',
    ],
    [
      'adjacent standalone inline-graphic triplets with processing instructions (DOAJ 0113315a)',
      '磺胺甲<inline-graphic specific-use="print" xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="media/F502.jpg" id="InlineGraphic1"><?fx-imagestate width="5.5" height="6.5"?></inline-graphic><inline-graphic specific-use="big" xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="alternativeImage/F502.jpg"><?fx-imagestate width="5.5" height="6.5"?></inline-graphic><inline-graphic specific-use="small" xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="alternativeImage/F502c.jpg"><?fx-imagestate width="5.5" height="6.5"?></inline-graphic>唑与砷复合污染',
      '磺胺甲[image]唑与砷复合污染',
    ],
    [
      'tags separated by punctuation emit one each',
      'Let <graphic file="a.gif"/>, <graphic file="b.gif"/> and <inline-graphic file="c.gif"/>.',
      'Let [image], [image] and [image].',
    ],
    [
      'adjacent graphics separated by whitespace collapse to one [image]',
      'a <graphic file="1.gif"/> <graphic file="2.gif"/> b',
      'a [image] b',
    ],
    [
      'img and graphic separated by whitespace collapse to one [image]',
      'a <img src="1.png"/> <graphic file="2.gif"/> b',
      'a [image] b',
    ],
    [
      'graphic and img separated by whitespace collapse to one [image]',
      'a <graphic file="1.gif"/> <img src="2.png"/> b',
      'a [image] b',
    ],
    [
      'a single graphic keeps space before following text or inline-tagged text',
      'a <graphic file="1.gif"/> <i>b</i>',
      'a [image] b',
    ],
    [
      'an image-only inline-formula with inner whitespace (DOAJ 00ea681d)',
      'Second-Order <inline-formula> <graphic file="1687-2770-2010-254928-i1.gif"/></inline-formula>-Point',
      'Second-Order [image]-Point',
    ],
    [
      'an image-only inline-formula between hyphens without leaking inner space',
      'Quasi-<inline-formula> <graphic file="1.gif"/></inline-formula>-Asymptotically',
      'Quasi-[image]-Asymptotically',
    ],
    [
      'an image-only inline-formula with inner whitespace on both sides',
      'a<inline-formula>  <graphic file="a.gif"/>  </inline-formula>b',
      'a[image]b',
    ],
    [
      'a disp-formula with label and graphic keeps both with clean spacing',
      'Eq: <disp-formula><label>(1)</label><graphic file="eq1.gif"/></disp-formula>',
      'Eq: (1) [image]',
    ],
    [
      'a disp-formula with label and alternatives graphic keeps both',
      '<disp-formula><label>(1)</label><alternatives><graphic file="eq1.gif"/></alternatives></disp-formula>',
      '(1) [image]',
    ],
    [
      'a disp-formula with graphic before label keeps document order and spacing',
      '<disp-formula><graphic file="eq1.gif"/><label>(1)</label></disp-formula>',
      '[image] (1)',
    ],
    [
      'a disp-formula with label and tex-math suppresses fallback graphic and separates label',
      '<disp-formula><label>(1)</label><tex-math>x = 1</tex-math><graphic file="eq1.gif"/></disp-formula>',
      '(1) x = 1',
    ],
    [
      'a disp-formula with label, space, and tex-math avoids doubling spaces',
      '<disp-formula><label>(1)</label> <tex-math>x = 1</tex-math><graphic file="eq1.gif"/></disp-formula>',
      '(1) x = 1',
    ],
    [
      'a disp-formula with label and MathML suppresses fallback graphic',
      '<disp-formula><label>(1)</label><math><mi>x</mi><mo>=</mo><mn>1</mn></math><graphic file="eq1.gif"/></disp-formula>',
      '(1) x=1',
    ],
    [
      'a disp-formula with whitespace-only label emits only [image]',
      '<disp-formula><label>  </label><graphic file="eq1.gif"/></disp-formula>',
      '[image]',
    ],
    [
      'a disp-formula with nested labels and adjacent graphics',
      '<disp-formula><label><label>(1)</label></label><graphic file="1.gif"/> <graphic file="2.gif"/></disp-formula>',
      '(1) [image]',
    ],
    [
      'a three-size alternatives container inside inline-formula (DOAJ 3a2f281a)',
      '伴错<inline-formula><alternatives><inline-graphic specific-use="print" xlink:href="media/E001.jpg"/><inline-graphic specific-use="big" xlink:href="alternativeImage/E001.jpg"/><inline-graphic specific-use="small" xlink:href="alternativeImage/E001c.jpg"/></alternatives></inline-formula>畸形',
      '伴错[image]畸形',
    ],
    [
      'a disp-formula image-only container',
      'Equation: <disp-formula> <graphic file="eq1.gif"/> </disp-formula> holds.',
      'Equation: [image] holds.',
    ],
    [
      'a container with tex-math suppresses sibling/nested graphics (DOAJ 00b44658)',
      '0.0251 mm, <inline-formula><tex-math id="Z-20220701134244">$\\phi $</tex-math><alternatives><graphic xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="a.jpg"/><graphic xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="a.png"/></alternatives></inline-formula>0.057 3 mm',
      '0.0251 mm, $\\phi $0.057 3 mm',
    ],
    [
      'a container with MathML suppresses sibling graphics',
      'modulo <inline-formula><alternatives><math xmlns:mml="http://www.w3.org/1998/Math/MathML"><msup><mrow><mi>p</mi></mrow><mrow><mn>2</mn></mrow></msup></math><graphic xlink:href="a.jpg"><?fx-imagestate width="4" height="5"?></graphic><graphic xlink:href="b.jpg"/></alternatives></inline-formula>',
      'modulo p^2',
    ],
    [
      'a container with a graphic before MathML still suppresses the graphic',
      'value <alternatives><graphic xlink:href="a.jpg"/><math><mfrac><mn>1</mn><mn>2</mn></mfrac></math></alternatives> here',
      'value 1/2 here',
    ],
    [
      'a disp-formula with MathML suppresses its fallback graphic',
      'See <disp-formula><alternatives><math><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></math><graphic file="e.gif"/></alternatives></disp-formula>.',
      'See E=mc^2.',
    ],
    [
      'a container whose math yields empty output falls back to [image]',
      'Let <inline-formula><alternatives><math><mphantom><mi>x</mi></mphantom></math><graphic file="x.gif"/></alternatives></inline-formula> be real',
      'Let [image] be real',
    ],
    [
      'a container with an empty math element falls back to [image]',
      'Let <alternatives><math></math><graphic file="x.gif"/></alternatives> be real',
      'Let [image] be real',
    ],
    [
      'an unclosed inline-formula does not swallow following text',
      'A <inline-formula id="f1"><graphic file="x.gif"/> and following text',
      'A [image] and following text',
    ],
    [
      'an unclosed outer inline-formula around a closed one does not swallow following text',
      'A <inline-formula><inline-formula><graphic file="x.gif"/></inline-formula> and following text',
      'A [image] and following text',
    ],
    [
      'an unclosed alternatives does not swallow following text',
      'A <alternatives id="a1">x + 1',
      'A x + 1',
    ],
    [
      'an unclosed disp-formula does not swallow following text',
      'A <disp-formula id="d1">x + 1',
      'A x + 1',
    ],
    [
      'a closing graphic or inline-graphic tag emits nothing',
      'a</jats:graphic>b</jats:inline-graphic>c<graphic/>d</graphic>e',
      'abc[image]de',
    ],
    [
      'a mid-text img becomes [image] and ignores alt',
      'The expression <img src="sym.gif" alt="ignored text"/> as the key',
      'The expression [image] as the key',
    ],
    [
      'a mid-text img with no space between attributes (DOAJ 09e754fb)',
      'Henrique Leonel Lenzi (<img src="/img/a34est.jpg" width="21" height="22"align="texttop">1943 †2011)',
      'Henrique Leonel Lenzi ([image]1943 †2011)',
    ],
    [
      'adjacent mid-text imgs collapse to one [image] (DOAJ 02082c64)',
      'T : D(T) <img src="art06-03.jpg" alt="Descripción: x"><img src="art06-05.jpg" alt="Descripción: y">a maximal monotone map',
      'T : D(T) [image]a maximal monotone map',
    ],
    [
      'mid-text imgs separated by punctuation emit one each',
      'ratios <img SRC="s2.gif"/>/<img SRC="s1.gif"/>>0.5',
      'ratios [image]/[image]>0.5',
    ],
  ])('renders %s', (_, deposited, expected) => {
    expect(line(deposited)).toBe(expected);
  });

  it('drops leading, trailing, and standalone img runs cleanly in abstracts and titles', () => {
    // Leading CEU logo in title (DOAJ 059c91bf)
    expect(
      line(
        '<img src="http://openjournals.net/files/pics/CEU.gif"/>  Exploring organisational culture',
      ),
    ).toBe('Exploring organisational culture');
    // Leading graphical abstract wrapped in <p><a><strong> (DOAJ 07238a19)
    expect(
      block(
        '<p><a href="/ga.jpg"><strong><img src="/small.jpg" alt="" /></strong></a></p><p>Body text.</p>',
      ),
    ).toBe('Body text.');
    // Leading graphical abstract followed by newlines (DOAJ 011925cc)
    expect(block('<img src="https://example.org/ga.jpg">\n\nExtracellular vesicles.')).toBe(
      'Extracellular vesicles.',
    );
    // Trailing OA + PR badges separated by space (DOAJ 011749eb)
    expect(
      block(
        '<p>My Bright Idea.</p><img src="oa.jpg" alt="Open Access" /> <img src="pr.jpg" alt="Peer Reviewed" />',
      ),
    ).toBe('My Bright Idea.');
    // Trailing badges wrapped in <p><a> and <br/> (DOAJ 046dd850)
    expect(
      block(
        '<p>Summary text.</p><p><a href="/x"><img src="a.png" alt="" /></a></p><br /> <img src="oa.jpg" alt="Open Access" />',
      ),
    ).toBe('Summary text.');
    // Trailing adjacent CC badges
    expect(block('Licensed under CC BY 4.0<img src="cc.svg"/><img src="by.svg"/>')).toBe(
      'Licensed under CC BY 4.0',
    );
    // Standalone img-only abstract empties to "" (DOAJ 01ab8a8b)
    expect(block('<img src="/public/site/images/marta/348.JPG" alt="" />')).toBe('');
    expect(block('<p><a href="/x"><img src="a.jpg"/></a><br/><img src="b.jpg"/></p>')).toBe('');
    // Mid-text img in its own paragraph keeps paragraph breaks around [image]
    expect(block('<p>First.</p><p><img src="fig.png"/></p><p>Second.</p>')).toBe(
      'First.\n[image]\nSecond.',
    );
  });

  it('keeps paragraph breaks around image-only formulas in abstracts (DOAJ 0078d29b)', () => {
    expect(
      block(
        '<p/> <p>We derive criteria for the <inline-formula><graphic file="i2.gif"/></inline-formula>-Laplacian.</p>',
      ),
    ).toBe('We derive criteria for the [image]-Laplacian.');
    expect(block('a <graphic file="1.gif"/>\n<graphic file="2.gif"/> b')).toBe('a [image] b');
    expect(block('<p><graphic file="1.gif"/></p><p><graphic file="2.gif"/></p>')).toBe(
      '[image]\n[image]',
    );
    expect(block('<p><graphic file="1.gif"/> <graphic file="2.gif"/></p>')).toBe('[image]');
    expect(
      block(
        '<disp-formula>\n  <label>(1)</label>\n  <alternatives>\n    <graphic file="eq1.gif"/>\n  </alternatives>\n</disp-formula>',
      ),
    ).toBe('(1) [image]');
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
    'spaced powers of ten': ['1.3 × 10 <sup>1</sup> '],
    'inline spaces before a superscript': ['<i> </i>', '<sup>1</sup>'],
    'inline thin spaces before a superscript': ['<i>\u2009</i>', '<sup>1</sup>'],
    'long prefix before thin-spaced superscript': ['a', '1.5 × 10\u2009<sup>5</sup>'],
    'long line ending in a break': ['§1 x', '\ny'],
    'line breaks throughout': ['  \r\n'],
    'repeated graphics': ['<graphic file="a.gif"/>'],
    'repeated spaced graphics': ['<graphic file="a.gif"/> '],
    'repeated inline-graphics': ['<inline-graphic xlink:href="a.jpg"></inline-graphic>'],
    'repeated separated graphics': ['<graphic/>, '],
    'repeated labeled disp-formulas': [
      '<disp-formula><label>(1)</label><graphic file="a.gif"/></disp-formula> ',
    ],
    'repeated imgs': ['<img src="a.png"/>'],
    'repeated spaced mid-text imgs': ['<img src="a.png"/> ', 'b'],
    'repeated separated mid-text imgs': ['<img src="a.png"/>, ', 'b'],
    'unclosed inline-formulas': ['<inline-formula>'],
    'unclosed disp-formulas': ['<disp-formula>'],
    'unclosed alternatives': ['<alternatives>'],
  };
  const START: Record<string, string> = {
    'an ampersand encoded over and over': '&',
    'attributes of one tag': '<a',
    'digits of one reference': '&#',
    'inline spaces before a superscript': '1.3 × 10',
    'inline thin spaces before a superscript': '1.3 × 10',
    'long line ending in a break': '<i>',
    'line breaks throughout': '<p>',
    'one opener and spaces': '<i',
    'repeated separated mid-text imgs': 'a ',
    'repeated spaced mid-text imgs': 'a ',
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

  const nestedContainer = (open: string, close: string, core: string) => (chars: number) => {
    const deep = Math.ceil(chars / (open.length + close.length));
    return `${open.repeat(deep)}${core}${close.repeat(deep)}`;
  };

  it.each<[string, (chars: number) => string]>([
    [
      'deeply nested inline-formula around graphic',
      nestedContainer('<inline-formula>', '</inline-formula>', '<graphic file="a.gif"/>'),
    ],
    [
      'deeply nested alternatives around text and graphic',
      nestedContainer('<alternatives>', '</alternatives>', 'x<graphic file="a.gif"/>'),
    ],
    [
      'deeply nested disp-formula around graphic',
      nestedContainer('<disp-formula>', '</disp-formula>', '<graphic file="a.gif"/>'),
    ],
    [
      'deeply nested mixed formula containers',
      nestedContainer(
        '<inline-formula><alternatives>',
        '</alternatives></inline-formula>',
        '<graphic file="a.gif"/>',
      ),
    ],
    [
      'deeply nested labels inside disp-formula',
      (chars) => {
        const inner = nestedContainer('<label>', '</label>', '(1)')(chars);
        return `<disp-formula>${inner}<graphic file="a.gif"/></disp-formula>`;
      },
    ],
  ])(
    'grows with the text for %s',
    (_, build) => {
      expectLinear((chars) => {
        const text = build(chars);
        return () => block(text);
      });
    },
    0,
  );
});
