/**
 * @fileoverview Writes a MathML formula on one line of plain text: `x^2`,
 * `F_(2^n)`, `1/4`, `√(a+b)`. It keeps what the layout says about numbers, since
 * a quarter that only lost its tags would read 14.
 *
 * Nothing here recurses, so a deep formula can't overflow the stack, and no text
 * is read twice, so the time grows with the length of the formula.
 * @module services/index-api/mathml
 */

import { elementEnds, type Token } from './markup-tokens.js';

/** An element, or a run of text, which has no parts. */
interface Part {
  attributes: string;
  /** Index after its last leaf. */
  end: number;
  name: string;
  parts: Part[];
  /** Index of its first leaf. */
  start: number;
  text?: string;
}

interface Formula {
  /** By the index of the leaf that opens a bracket, the index of the one that closes it. */
  brackets: ReadonlyMap<number, number>;
  /** The words, numbers, and signs in order. An element with more than one has several parts. */
  leaves: readonly string[];
  root: Part;
}

/** @param tokens what stands between the tags of the `math` element */
export function linearFormula(tokens: readonly Token[]): string {
  return write(readFormula(tokens));
}

/** Whether a digit ends `left` and another starts `right`, so that they would read as one number. */
export function joinsNumbers(left: string, right: string): boolean {
  return /\p{Nd}$/u.test(left.slice(-2)) && /^\p{Nd}/u.test(right);
}

/** What a reader of the page doesn't see: the formula in another notation, and room left empty. */
const NOT_SHOWN: ReadonlySet<string> = new Set(['annotation', 'annotation-xml', 'mphantom']);

/** Signs an element stands for. Each counts as a leaf, so that the element has several parts. */
const IMPLIED: ReadonlyMap<string, { after?: string; before: string }> = new Map([
  ['mfenced', { after: ')', before: '(' }],
  ['mroot', { before: '√' }],
  ['msqrt', { before: '√' }],
]);

function readFormula(tokens: readonly Token[]): Formula {
  const ends = elementEnds(tokens);
  const leaves = new Leaves();
  const partOf = (name: string, attributes = ''): Part => ({
    attributes,
    end: leaves.count,
    name,
    parts: [],
    start: leaves.count,
  });
  const endPart = (part: Part) => {
    const after = IMPLIED.get(part.name)?.after;
    if (after) leaves.add(after);
    part.end = leaves.count;
  };

  const root = partOf('math');
  let parent = root;
  /** The elements around the token being read, innermost last, with the index each one ends at. */
  const around: { last: number; part: Part }[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] as Token;
    for (let inner = around.at(-1); inner && inner.last <= index; inner = around.at(-1)) {
      endPart(inner.part);
      around.pop();
      parent = around.at(-1)?.part ?? root;
    }
    if (token.kind === 'text') {
      const words = visibleWords(token.text);
      const text = words.join(' ');
      if (text === '') continue;
      const part = partOf(text.trim() === '' ? 'mspace' : '');
      parent.parts.push(part);
      if (part.name === 'mspace') continue;
      for (const word of words) leaves.add(word);
      endPart(part);
      part.text = text;
    } else if (!token.closes) {
      const part = partOf(token.name, token.attributes);
      parent.parts.push(part);
      const last = ends.get(index);
      if (last === undefined) continue;
      if (NOT_SHOWN.has(token.name)) {
        index = last;
        continue;
      }
      const before = IMPLIED.get(token.name)?.before;
      if (before) leaves.add(before);
      around.push({ last, part });
      parent = part;
    }
  }
  for (const { part } of around.toReversed()) endPart(part);
  endPart(root);
  return { brackets: leaves.brackets, leaves: leaves.all, root };
}

/**
 * The words of a text, without the operators that show nothing. MathML ignores
 * these spaces and no others: a no-break space was put there to be seen.
 */
function visibleWords(text: string): string[] {
  return text
    .replace(/[\u2061-\u2064]/g, '')
    .split(/[ \t\r\n]+/)
    .filter((word) => word !== '');
}

class Leaves {
  readonly all: string[] = [];
  readonly brackets = new Map<number, number>();
  readonly #open: number[] = [];

  get count(): number {
    return this.all.length;
  }

  add(leaf: string): void {
    if (/^[([{]$/.test(leaf)) {
      this.#open.push(this.count);
    } else if (/^[)\]}]$/.test(leaf)) {
      // Any kind closes any other, as in the half-open interval [0,1).
      const opening = this.#open.pop();
      if (opening !== undefined) this.brackets.set(opening, this.count);
    }
    this.all.push(leaf);
  }
}

/**
 * What is needed between two pieces, settled once the second is known. After a
 * script, `alike` keeps two numbers or two letters apart, and leaves `H_2O`
 * whole. `words` keeps any two of these apart, and `space` anything.
 */
type Gap = 'alike' | 'space' | 'words';

/** What an element is laid out as: marks, its parts, and the gaps between them. */
type Piece = Part | string | { gap: Gap };

const ALIKE_APART: Piece = { gap: 'alike' };
const WORDS_APART: Piece = { gap: 'words' };
const SPACE: Piece = { gap: 'space' };

/** By lookbehind, because `[\p{L}\p{N}]$` misses a mathematical letter, of two units, on Node. */
const endsWord = (text: string) => /(?<=[\p{L}\p{N}])$/u.test(text.slice(-2));
const startsWord = (text: string) => /^[\p{L}\p{N}√]/u.test(text);

/** Whether a gap puts a space between two pieces. From the weakest gap to the strongest. */
const NEEDS_SPACE: Readonly<Record<Gap, (left: string, right: string) => boolean>> = {
  alike: (left, right) =>
    joinsNumbers(left, right) || (/\p{L}$/u.test(left.slice(-2)) && /^\p{L}/u.test(right)),
  words: (left, right) =>
    // A script written before its base would seem to belong to what stands before it.
    /^[_^]/.test(right)
      ? endsWord(left) || /[)\]}]/.test(left.slice(-1))
      : endsWord(left) && startsWord(right),
  space: (left, right) => /[^\s_^(/[√]/.test(left.slice(-1)) && !/^[\s)\],;]/.test(right),
};
const WEAKEST_FIRST = Object.keys(NEEDS_SPACE) as Gap[];

function write(formula: Formula): string {
  const line: string[] = [];
  let last = '';
  let gap: Gap | undefined;
  const waiting: Piece[] = [formula.root];
  for (let piece = waiting.pop(); piece !== undefined; piece = waiting.pop()) {
    if (typeof piece === 'object' && 'gap' in piece) {
      const next = piece.gap;
      gap = WEAKEST_FIRST.findLast((known) => known === gap || known === next);
      continue;
    }
    const text = typeof piece === 'string' ? piece : piece.text;
    if (typeof piece === 'object' && text === undefined) {
      const laidOut = layOut(piece, formula);
      for (let at = laidOut.length - 1; at >= 0; at--) waiting.push(laidOut[at] as Piece);
    } else if (text) {
      if (gap && NEEDS_SPACE[gap](last, text)) line.push(' ');
      line.push(text);
      last = text;
      gap = undefined;
    }
  }
  return line.join('');
}

function layOut(part: Part, formula: Formula): readonly Piece[] {
  const { name, parts } = part;
  const [first, second, third] = parts;
  const operand = (of: Part | undefined) => grouped(of, formula);
  const base = () => grouped(first, formula, { isBase: true });
  const scripts = (...marked: (readonly [mark: string, script: Part | undefined])[]) =>
    marked.flatMap(([mark, script]) => (isEmpty(script) ? [] : [mark, ...operand(script)]));

  switch (name) {
    case 'msub':
      return [...base(), ...scripts(['_', second]), ALIKE_APART];
    case 'msup':
      return [...base(), ...scripts(['^', second]), ALIKE_APART];
    case 'msubsup':
    case 'munderover':
      return [...base(), ...scripts(['_', second], ['^', third]), ALIKE_APART];
    case 'munder':
    case 'mover':
      return second && isAccent(second, formula)
        ? [...base(), second]
        : [...base(), ...scripts([name === 'munder' ? '_' : '^', second]), ALIKE_APART];
    case 'mmultiscripts': {
      const divider = parts.findIndex((child) => child.name === 'mprescripts');
      const inPairs = (list: readonly Part[]) =>
        scripts(...list.map((script, at) => [at % 2 === 0 ? '_' : '^', script] as const));
      const before = divider < 0 ? [] : inPairs(parts.slice(divider + 1));
      return [
        ...(before.length > 0 ? [WORDS_APART, ...before, ALIKE_APART] : []),
        ...base(),
        ...inPairs(parts.slice(1, divider < 0 ? parts.length : divider)),
        ALIKE_APART,
      ];
    }
    case 'mfrac':
      return [WORDS_APART, ...operand(first), '/', ...operand(second), WORDS_APART];
    case 'msqrt':
      // All it holds is under the root, as in a row.
      return ['√', ...operand({ ...part, name: 'mrow', start: part.start + 1 }), WORDS_APART];
    case 'mroot':
      return [
        '√',
        ...(second && !isEmpty(second) ? ['[', second, ']'] : []),
        ...operand(first),
        WORDS_APART,
      ];
    case 'mfenced': {
      const marks = [...(attribute(part, 'separators') ?? ',')].filter((mark) => mark.trim());
      const separated = parts.flatMap((child, at) =>
        at === 0 ? [child] : [marks[Math.min(at, marks.length) - 1] ?? '', child],
      );
      return [attribute(part, 'open') ?? '(', ...separated, attribute(part, 'close') ?? ')'];
    }
    case 'mtable':
      return [
        WORDS_APART,
        ...parts.filter((row) => !isEmpty(row)).flatMap((row, at) => (at ? ['; ', row] : [row])),
        WORDS_APART,
      ];
    case 'mtr':
    case 'mlabeledtr':
      return parts.flatMap((cell) => [cell, SPACE]);
    case 'mspace':
      return attribute(part, 'width')?.trim().startsWith('-') ? [] : [SPACE];
    default:
      return parts;
  }
}

function isEmpty(part: Part | undefined): boolean {
  return part === undefined || part.end === part.start;
}

/** A line, an arrow, or a dot above or below a letter, which is written right after it. */
function isAccent({ end, start }: Part, { leaves }: Formula): boolean {
  return end - start === 1 && !/[\p{Ll}\p{Lo}\p{Lu}\p{N}∞]/u.test(leaves[start] ?? '');
}

/**
 * An operand, in parentheses when it has several parts. A sign or a root before
 * one part needs none, as in `10^−5`, except in a base, where a script would
 * then seem to belong to that part alone.
 */
function grouped(
  part: Part | undefined,
  { brackets, leaves }: Formula,
  { isBase = false } = {},
): Piece[] {
  if (part === undefined || isEmpty(part)) return [];
  const { end, start } = part;
  const isOne = (from: number) => end - from === 1 || brackets.get(from) === end - 1;
  const isPrefixed =
    !isBase && /^[+＋﹢\-−–‒‐‑﹣－±√]$/.test(leaves[start] ?? '') && isOne(start + 1);
  return isOne(start) || isPrefixed ? [part] : ['(', part, ')'];
}

/** An attribute in quotes. Absent when the element doesn't have it. */
function attribute({ attributes }: Part, name: string): string | undefined {
  const [, double, single] =
    new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attributes) ?? [];
  return double ?? single;
}
