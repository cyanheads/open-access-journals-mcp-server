/**
 * @fileoverview Formulas on one line: scripts, fractions, and roots, when an
 * operand gets parentheses, which numbers must not run together, what a reader
 * of the page wouldn't see, and what deep nesting costs.
 * @module tests/services/index-api/mathml.test
 */

import { describe, expect, it } from 'vitest';
import { plainText } from '@/services/index-api/markup.js';
import { expectLinear } from '../../helpers/cpu-time.js';

const text = (deposited: string) => plainText(deposited, ' ');
const formula = (inner: string) => text(`<math>${inner}</math>`);

const mi = (name: string) => `<mi>${name}</mi>`;
const mn = (number: number | string) => `<mn>${number}</mn>`;
const mo = (sign: string) => `<mo>${sign}</mo>`;
const row = (...parts: string[]) => `<mrow>${parts.join('')}</mrow>`;
const [X, A, B, N] = ['x', 'a', 'b', 'n'].map(mi) as [string, string, string, string];
const NONE = '<none></none>';
const BEFORE = '<mprescripts></mprescripts>';

describe('an element', () => {
  it.each([
    ['a superscript', `<msup>${X}${mn(2)}</msup>`, 'x^2'],
    ['a subscript', `<msub>${X}${mn(2)}</msub>`, 'x_2'],
    ['both', `<msubsup>${X}${mn(1)}${mn(2)}</msubsup>`, 'x_1^2'],
    ['a fraction', `<mfrac>${mn(1)}${mn(4)}</mfrac>`, '1/4'],
    ['a square root', `<msqrt>${mn(2)}</msqrt>`, '√2'],
    ['a root of several parts', `<msqrt>${A}${mo('+')}${B}</msqrt>`, '√(a+b)'],
    ['a cube root', `<mroot>${mn(12)}${mn(3)}</mroot>`, '√[3]12'],
    ['a root whose degree is empty', `<mroot><mrow>${mi('k')}</mrow><mrow/></mroot>`, '√k'],
    [
      'limits',
      `<munderover>${mo('∑')}${row(mi('i'), mo('='), mn(1))}${mi('∞')}</munderover>`,
      '∑_(i=1)^∞',
    ],
    ['a limit below', `<munder>${mo('lim')}${row(N, mo('→'), mo('∞'))}</munder>`, 'lim_(n→∞)'],
    ['a letter above', `<mover>${mo('→')}${mi('k')}</mover>`, '→^k'],
    ['an accent above', `<mover accent="true">${mi('g')}${mo('ˇ')}</mover>`, 'gˇ'],
    ['a line below', `<munder>${A}${mo('̲')}</munder>`, 'a̲'],
    ['brackets of its own', `<mfenced open="[" close=")">${A}${B}</mfenced>`, '[a,b)'],
    ['the usual brackets', `<mfenced>${A}${B}</mfenced>`, '(a,b)'],
    ['no separators', `<mfenced separators="">${A}${B}</mfenced>`, '(ab)'],
    ['several separators', `<mfenced separators=";,">${A}${B}${X}${N}</mfenced>`, '(a;b,x,n)'],
    [
      'a matrix',
      `<mtable><mtr><mtd>${mn(1)}</mtd><mtd>${mn(0)}</mtd></mtr><mtr><mtd>${mn(0)}</mtd><mtd>${mn(1)}</mtd></mtr></mtable>`,
      '1 0; 0 1',
    ],
    ['an element without a meaning here', `<mstyle><mpadded>${X}</mpadded></mstyle>`, 'x'],
    ['the text of the element itself', ' x + 1 ', 'x + 1'],
  ])('%s', (_, inner, expected) => {
    expect(formula(inner)).toBe(expected);
  });

  it('is read under each prefix, encoded or not, and inside a text', () => {
    expect(
      text('of <mml:math><mml:mfrac><mml:mn>1</mml:mn><mml:mn>4</mml:mn></mml:mfrac></mml:math> h'),
    ).toBe('of 1/4 h');
    expect(text('&lt;m:math&gt;&lt;m:mi&gt;x&lt;/m:mi&gt;&lt;/m:math&gt;')).toBe('x');
    expect(
      text(
        'a <inline-formula><math display="inline"><semantics><mrow>\n  <mi>x</mi>\n  <mo><</mo>\n  <mn>1</mn>\n</mrow></semantics></math></inline-formula> b',
      ),
    ).toBe('a x<1 b');
  });

  it('outside of a closed formula loses its tag and nothing else', () => {
    expect(text('<math display="inline"><mi>x</mi> and then <i>y</i> too')).toBe(
      'x and then y too',
    );
    expect(text('</mml:mi> a <mml:mi>x')).toBe('a x');
    expect(text('<math/>a')).toBe('a');
  });
});

describe('scripts on both sides of a letter', () => {
  it.each([
    ['an isotope', mi('Au') + NONE + NONE + BEFORE + mn(79) + mn(197), '_79^197Au'],
    [
      'a term symbol',
      mi('S') + row(mn(1), mo('/'), mn(2)) + NONE + BEFORE + NONE + mn(2),
      '^2S_(1/2)',
    ],
    ['a series', mi('F') + mn(1) + NONE + BEFORE + mn(2) + NONE, '_2F_1'],
    ['two pairs behind it', X + mn(1) + mn(2) + mn(3) + mn(4), 'x_1^2_3^4'],
    ['nothing around it', X + NONE + NONE, 'x'],
  ])('write %s', (_, inner, expected) => {
    expect(formula(`<mmultiscripts>${inner}</mmultiscripts>`)).toBe(expected);
  });

  it('stay apart from what is before them', () => {
    const term = `<mmultiscripts>${mi('S')}${NONE}${NONE}${BEFORE}${NONE}${mn(2)}</mmultiscripts>`;
    expect(formula(mn(4) + mi('s') + term)).toBe('4s ^2S');
    expect(formula(mo('=') + term)).toBe('=^2S');
    expect(formula(`<mfrac>${mn(1)}${row(A, B)}</mfrac>${term}`)).toBe('1/(ab) ^2S');
  });
});

describe('an operand', () => {
  const sum = row(A, mo('+'), B);
  const negative = row(mo('−'), mn(5));
  it.each([
    ['has several parts', `<msub>${mi('F')}<msup>${mn(2)}${N}</msup></msub>`, 'F_(2^n)'],
    ['has several parts, above and below', `<mfrac>${sum}${row(mn(2), N)}</mfrac>`, '(a+b)/(2n)'],
    ['is a fraction', `<msup>${X}<mfrac>${mn(1)}${mn(2)}</mfrac></msup>`, 'x^(1/2)'],
    [
      'is a text of several words',
      `<msub>${mi('V')}<mtext>dead space</mtext></msub>`,
      'V_(dead space)',
    ],
    ['is a base with a script', `<msup><msub>${X}${mn(1)}</msub>${mn(2)}</msup>`, '(x_1)^2'],
    ['is a base with a sign', `<msup>${negative}${mn(2)}</msup>`, '(−5)^2'],
    ['is a base with a fullwidth minus', `<msup>${row(mo('－'), mn(5))}${mn(2)}</msup>`, '(－5)^2'],
    ['is a base under a root', `<msup><msqrt>${mn(2)}</msqrt>${mn(3)}</msup>`, '(√2)^3'],
    [
      'has brackets that belong to a part of it',
      `<msup>${row(mo('('), A, mo(')'), mo('('), B, mo(')'))}${mn(2)}</msup>`,
      '((a)(b))^2',
    ],
  ])('gets parentheses when it %s', (_, inner, expected) => {
    expect(formula(inner)).toBe(expected);
  });

  it.each([
    ['is one part in rows', `<msup>${row(row(X))}${row(mn(2))}</msup>`, 'x^2'],
    ['is a number with a sign', `<msup>${mn(10)}${negative}</msup>`, '10^−5'],
    [
      'is a number with a fullwidth minus',
      `<msup>${mn(10)}${row(mo('－'), mn(3))}</msup>`,
      '10^－3',
    ],
    ['is a number with a figure dash', `<msup>${mn(10)}${row(mo('‒'), mn(3))}</msup>`, '10^‒3'],
    ['is a number with a Unicode hyphen', `<msup>${mn(10)}${row(mo('‐'), mn(3))}</msup>`, '10^‐3'],
    [
      'is a number with a non-breaking hyphen',
      `<msup>${mn(10)}${row(mo('‑'), mn(3))}</msup>`,
      '10^‑3',
    ],
    [
      'is a number with a small hyphen-minus',
      `<msup>${mn(10)}${row(mo('﹣'), mn(3))}</msup>`,
      '10^﹣3',
    ],
    [
      'is a number with a fullwidth plus',
      `<msup>${mn(10)}${row(mo('＋'), mn(3))}</msup>`,
      '10^＋3',
    ],
    ['is a number with a small plus', `<msup>${mn(10)}${row(mo('﹢'), mn(3))}</msup>`, '10^﹢3'],
    ['is a root', `<mfrac>${mn(1)}<msqrt>${mn(2)}</msqrt></mfrac>`, '1/√2'],
    ['has its own', `<msup>${row(mo('('), sum, mo(')'))}${mn(2)}</msup>`, '(a+b)^2'],
    ['has square ones', `<msub>${row(mo('['), sum, mo(']'))}${mi('p')}</msub>`, '[a+b]_p'],
    ['has them from its element', `<msup><mfenced>${sum}</mfenced>${mn(2)}</msup>`, '(a+b)^2'],
  ])('gets none when it %s', (_, inner, expected) => {
    expect(formula(inner)).toBe(expected);
  });

  it('that is empty leaves no sign behind', () => {
    expect(formula(`<msup>${X}<mrow></mrow></msup>`)).toBe('x');
    expect(formula(`<msubsup>${X}<mi/>${mn(2)}</msubsup>`)).toBe('x^2');
    expect(formula(`<msub><mrow/>${mn(1)}</msub>`)).toBe('_1');
    expect(formula(`<msup>${X}</msup>`)).toBe('x');
  });
});

describe('numbers', () => {
  const half = `<mfrac>${mn(1)}${mn(2)}</mfrac>`;
  it.each([
    ['before a fraction', mn(2) + half, '2 1/2'],
    ['after a fraction', half + mn(3), '1/2 3'],
    ['after a script', `<msub>${mi('t')}${mn(1)}</msub>${mn(0)}`, 't_1 0'],
    [
      'after a script that has another base',
      `<msup>${mn(2)}${mn(3)}</msup><msup>${mn(3)}${mn(2)}</msup>`,
      '2^3 3^2',
    ],
    ['after a root', `<msqrt>${mn(2)}</msqrt>${mn(3)}`, '√2 3'],
    [
      'before the margins of an error, one above the other',
      `${mn(1.5)}<mtable><mtr><mtd>${mn(1.9)}</mtd></mtr><mtr><mtd>${mn(1.2)}</mtd></mtr></mtable>`,
      '1.5 1.9; 1.2',
    ],
  ])('stay apart %s', (_, inner, expected) => {
    expect(formula(inner)).toBe(expected);
  });

  it('stay apart from those of the text around the formula', () => {
    expect(text(`2<math>${half}</math> h, 10<math><msup><mi/>${mn(5)}</msup></math>3`)).toBe(
      '2 1/2 h, 10^5 3',
    );
    expect(text(`10<sup><math>${mn(5)}</math></sup> and IL-1<math>${mi('β')}</math>`)).toBe(
      '10^5 and IL-1β',
    );
    expect(text(`<math>${mn(10)}</math><sup>5</sup>`)).toBe('10^5');
  });

  it('and letters stay apart from a script of their own kind', () => {
    expect(formula(`<msub>${X}${mi('i')}</msub>${mi('y')}`)).toBe('x_i y');
    expect(
      formula(`<mmultiscripts>${mi('M')}${NONE}${NONE}${BEFORE}${mi('R')}${NONE}</mmultiscripts>`),
    ).toBe('_R M');
  });

  it('that one element spells in pieces stay together', () => {
    expect(formula(`${mn(1)}${mn(2)}`)).toBe('12');
    expect(formula(`<msub>${mi('H')}${mn(2)}</msub>${mi('O')}`)).toBe('H_2O');
  });
});

describe('space', () => {
  it.each([
    ['between elements is ignored', ` ${A} \n ${mo('+')}\t${B} `, 'a+b'],
    ['inside a text is kept', `<mtext> if  so </mtext>`, 'if so'],
    [
      'that an element asks for is one space',
      `${A}${mo(',')}<mspace width="1em"/><mspace width="1em"/>${B}`,
      'a, b',
    ],
    ['that pulls together is none', `${mo('∼')}<mspace width="-0.2em"/>${X}`, '∼x'],
    ['written as a no-break space is one space', `${mn(2)}<mo>&nbsp;</mo>${mi('m')}`, '2 m'],
    [
      'at an end or after a sign is none',
      `<msub>${X}<mrow><mspace width="1em"/>${mn(1)}<mspace width="1em"/></mrow></msub>`,
      'x_1',
    ],
    [
      'keeps a mathematical letter or digit from a fraction',
      `${mi('𝑥')}<mfrac>${mi('𝑎')}${mi('𝑏')}</mfrac>${mn('𝟐')}<mfrac>${mn(1)}${mn(4)}</mfrac>`,
      '𝑥 𝑎/𝑏 𝟐 1/4',
    ],
  ])('%s', (_, inner, expected) => {
    expect(formula(inner)).toBe(expected);
  });
});

describe('what a page does not show', () => {
  it('is left out', () => {
    expect(
      formula(
        `<semantics>${X}<annotation encoding="TeX">x</annotation><annotation-xml encoding="C"><ci>x</ci></annotation-xml></semantics>`,
      ),
    ).toBe('x');
    expect(formula(`<msubsup>${X}${A}<mphantom>${mn(0)}</mphantom></msubsup>`)).toBe('x_a');
    expect(formula(`${mi('ln⁡')}${mo('&#8290;')}${X}`)).toBe('lnx');
    expect(formula(`<msup>${row(mn(2), mo('&InvisibleTimes;'))}${N}</msup>`)).toBe('2^n');
  });

  it('is only what an element that is closed holds', () => {
    expect(formula(`${X}<annotation encoding="TeX">${mo('+')}${mn(1)}`)).toBe('x+1');
  });
});

describe('the time it takes', () => {
  const nested =
    (open: string, close: string, core = '<mn>1</mn>') =>
    (chars: number) => {
      const deep = Math.ceil(chars / (open.length + close.length));
      return `<math>${open.repeat(deep)}${core}${close.repeat(deep)}</math>`;
    };
  const repeated = (unit: string) => (chars: number) =>
    `<math>${unit.repeat(Math.ceil(chars / unit.length))}</math>`;

  it.each<[name: string, build: (chars: number) => string]>([
    ['rows in rows', nested('<mrow>', '</mrow>')],
    ['scripts in scripts', nested('<msup><mi>a</mi><mrow><mi>b</mi>', '</mrow></msup>')],
    ['bases in bases', nested('<msup>', '<mn>2</mn></msup>')],
    ['roots in degrees', nested('<mroot><mn>2</mn>', '</mroot>')],
    ['brackets in brackets', nested('<mfenced open="[">', '</mfenced>')],
    ['formulas in formulas', nested('<math>', '</math>')],
    ['fractions side by side', repeated('<mfrac><mn>1</mn><mn>2</mn></mfrac>')],
    ['rows that never close', repeated('<mrow><mi>a</mi>')],
    ['closing tags alone', repeated('</mrow><mi>a</mi>')],
    ['brackets that never close', repeated('<mo>(</mo><mi>a</mi>')],
    ['cells of one row', (chars) => `<math><mtr>${repeated('<mtd>1</mtd>')(chars)}</mtr></math>`],
    ['formulas that never close', (chars) => '<math a="">'.repeat(Math.ceil(chars / 11))],
  ])(
    'grows with the formula for %s',
    (_, build) => {
      expectLinear((chars) => {
        const deposited = build(chars);
        return () => text(deposited);
      });
    },
    0,
  );
});
