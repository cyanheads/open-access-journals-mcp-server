/**
 * @fileoverview Deposited article text as plain text: references decoded, tags
 * removed, and what a tag said about lines and numbers kept in characters.
 * @module services/index-api/markup
 */

import { decodeReferences, elementEnds, readTokens, type Token } from './markup-tokens.js';
import { joinsNumbers, linearFormula } from './mathml.js';

/** Tags that start or end a line. */
const BLOCKS: ReadonlySet<string> = new Set(
  'abstract address article blockquote br caption center dd div dl dt h1 h2 h3 h4 h5 h6 hr li list list-item ol p pre sec section table tbody td tfoot th thead title tr ul'.split(
    ' ',
  ),
);

/** Elements whose content is no text. `xml` is where Word keeps its settings. */
const DROPPED: ReadonlySet<string> = new Set(['script', 'style', 'xml']);

/** Elements whose opening tag stands for a deposited formula image anywhere in the text. */
const GRAPHICS: ReadonlySet<string> = new Set(['graphic', 'inline-graphic']);

/** Formula containers whose images are fallbacks when the container yields no text. */
const IMAGE_CONTAINERS: ReadonlySet<string> = new Set([
  'alternatives',
  'disp-formula',
  'inline-formula',
]);

const IMAGE_PLACEHOLDER = '[image]';

/** A negative power in two tags, as in `10<sup>−</sup><sup>3</sup>`, up to its number. */
const CUT_POWER = /(<sup>\s*[-−–‒‐‑﹣－])\s*<\/sup>\s*<sup>/gi;

/**
 * The text without its markup. A block tag becomes `lineBreak`, a superscript
 * number after a digit gets a `^`, a formula is written on one line, and a
 * formula deposited as an image becomes `[image]`. Text without markup comes
 * back as it is, its own line breaks included. Empty when markup was all there
 * was.
 *
 * The time it takes grows with the length of the text, whatever the text holds.
 */
export function plainText(deposited: string, lineBreak: '\n' | ' '): string {
  if (!/[<&]/.test(deposited)) return deposited;
  const tokens = readTokens(decodeReferences(deposited).replace(CUT_POWER, '$1'));
  const ends = elementEnds(tokens);
  const written = new PlainText(lineBreak);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) break;
    if (token.kind === 'text') {
      written.add(token.text);
      continue;
    }
    const end = ends.get(index);
    if (end !== undefined && DROPPED.has(token.name)) {
      index = end;
    } else if (end !== undefined && token.name === 'math') {
      written.addFormula(linearFormula(tokens.slice(index + 1, end)));
      index = end;
    } else if (end !== undefined && IMAGE_CONTAINERS.has(token.name)) {
      const { hasFormulaText, hasImage, hasLabel, ops } = readContainer(tokens, index, end, ends);
      if (!hasFormulaText && !hasLabel && hasImage) written.addGraphic();
      else applyContainerOps(written, ops, !hasFormulaText);
      index = end;
    } else if (!token.closes && GRAPHICS.has(token.name)) {
      written.addGraphic();
    } else if (!token.closes && token.name === 'img') {
      written.addHtmlImg();
    } else if (BLOCKS.has(token.name)) {
      written.breakLine();
    } else if ((token.name === 'sup' || token.name === 'sub') && !token.isEmpty) {
      if (token.closes) written.endScript();
      else written.startScript(token.name);
    }
  }
  return written.toString();
}

type ContainerOp =
  | { kind: 'break' }
  | { kind: 'endLabel' }
  | { kind: 'endScript' }
  | { kind: 'formula'; formula: string }
  | { kind: 'graphic' }
  | { kind: 'startLabel' }
  | { kind: 'startScript'; name: 'sub' | 'sup' }
  | { kind: 'text'; text: string };

/**
 * Scans a closed formula container in one flat pass without recursing into
 * nested containers or `<label>` elements, keeping deeply nested markup O(n).
 * Text inside a closed `<label>...</label>` is preserved as an equation label
 * and does not count as formula text that suppresses fallback graphics.
 */
function readContainer(
  tokens: readonly Token[],
  start: number,
  end: number,
  ends: ReadonlyMap<number, number>,
): { hasFormulaText: boolean; hasImage: boolean; hasLabel: boolean; ops: ContainerOp[] } {
  const ops: ContainerOp[] = [];
  let hasFormulaText = false;
  let hasImage = false;
  let hasLabel = false;
  let labelEnd = -1;
  let labelHasContent = false;
  let labelStartOp = -1;

  for (let i = start + 1; i < end; i++) {
    const token = tokens[i];
    if (!token) break;

    if (i === labelEnd) {
      if (labelHasContent) {
        trimTrailingLabelSpace(ops, labelStartOp);
        hasLabel = true;
        ops.push({ kind: 'endLabel' });
      } else if (labelStartOp >= 0) {
        ops.length = labelStartOp;
      }
      labelEnd = -1;
      labelHasContent = false;
      labelStartOp = -1;
      continue;
    }

    const inLabel = labelEnd >= 0;

    if (token.kind === 'text') {
      if (inLabel) {
        if (!labelHasContent) {
          const trimmed = token.text.trimStart();
          if (trimmed === '') continue;
          labelHasContent = true;
          ops.push({ kind: 'text', text: trimmed });
        } else {
          ops.push({ kind: 'text', text: token.text });
        }
      } else {
        if (token.text.trim() !== '') hasFormulaText = true;
        ops.push({ kind: 'text', text: token.text });
      }
      continue;
    }

    const innerEnd = ends.get(i);
    if (innerEnd !== undefined && innerEnd < end && DROPPED.has(token.name)) {
      i = innerEnd;
    } else if (innerEnd !== undefined && innerEnd < end && token.name === 'math') {
      const formula = linearFormula(tokens.slice(i + 1, innerEnd));
      if (formula !== '') {
        if (inLabel) labelHasContent = true;
        else hasFormulaText = true;
        ops.push({ kind: 'formula', formula });
      }
      i = innerEnd;
    } else if (!inLabel && innerEnd !== undefined && innerEnd < end && token.name === 'label') {
      labelEnd = innerEnd;
      labelHasContent = false;
      labelStartOp = ops.length;
      ops.push({ kind: 'startLabel' });
    } else if (!token.closes && (GRAPHICS.has(token.name) || token.name === 'img')) {
      hasImage = true;
      ops.push({ kind: 'graphic' });
    } else if (BLOCKS.has(token.name)) {
      ops.push({ kind: 'break' });
    } else if ((token.name === 'sup' || token.name === 'sub') && !token.isEmpty) {
      ops.push(token.closes ? { kind: 'endScript' } : { kind: 'startScript', name: token.name });
    }
  }
  return { hasFormulaText, hasImage, hasLabel, ops };
}

function trimTrailingLabelSpace(ops: ContainerOp[], labelStartOp: number): void {
  while (ops.length > labelStartOp + 1) {
    const last = ops.at(-1);
    if (last?.kind !== 'text') return;
    const trimmed = last.text.trimEnd();
    if (trimmed === '') {
      ops.pop();
    } else {
      ops[ops.length - 1] = { kind: 'text', text: trimmed };
      return;
    }
  }
}

function applyContainerOps(
  written: PlainText,
  ops: readonly ContainerOp[],
  emitImages: boolean,
): void {
  let inLabel = false;
  let emitted = false;
  let endedWithSpace = false;
  let afterLabel = false;

  const separateFromLabel = (startsWithSpace: boolean) => {
    if (!afterLabel) return;
    if (!startsWithSpace && !endedWithSpace) written.add(' ');
    afterLabel = false;
  };

  for (const op of ops) {
    switch (op.kind) {
      case 'startLabel':
        inLabel = true;
        if (emitted && !endedWithSpace) {
          written.add(' ');
          endedWithSpace = true;
        }
        afterLabel = false;
        break;
      case 'endLabel':
        inLabel = false;
        afterLabel = emitted;
        break;
      case 'text': {
        if (emitImages && !inLabel) break;
        const startsWithSpace = op.text.trimStart() !== op.text;
        separateFromLabel(startsWithSpace);
        written.add(op.text);
        if (op.text.trim() !== '') {
          emitted = true;
          endedWithSpace = op.text.trimEnd() !== op.text;
        } else if (emitted) {
          endedWithSpace = true;
        }
        break;
      }
      case 'formula':
        separateFromLabel(false);
        written.addFormula(op.formula);
        emitted = true;
        endedWithSpace = false;
        break;
      case 'graphic':
        if (!emitImages) break;
        separateFromLabel(false);
        written.addGraphic();
        emitted = true;
        endedWithSpace = false;
        break;
      case 'break':
        written.breakLine();
        afterLabel = false;
        if (emitted) endedWithSpace = true;
        break;
      case 'startScript':
        separateFromLabel(false);
        written.startScript(op.name);
        break;
      case 'endScript':
        written.endScript();
        break;
      default:
        op satisfies never;
    }
  }
}

/**
 * What makes another number of the one it is written after: a number, as in 10 to
 * the 5th, a minus sign before a letter, as in `2<sup>−ΔΔCt</sup>`, and the
 * letters a power is most often written with. `19<sup>th</sup>`, a footnote, or
 * a charge is none.
 */
const POWER = /^(?:[+＋﹢\-−–‒‐‑﹣－]\s*)?[.,]?\p{Nd}|^[-−–‒‐‑﹣－][\p{L}∆△]|^[knN](?!\p{L})/u;

/** Any Unicode horizontal space separator or tab (never `\n` or `\r`). */
const HSPACE = /[\p{Zs}\t]/u;
/** Horizontal space before `<sup>` still takes `^` only after a multiplication sign and `10`. */
const SPACED_TEN = /(?:[×·⋅*][\p{Zs}\t]*|\p{Nd}[\p{Zs}\t]*[xX][\p{Zs}\t]*)10[\p{Zs}\t]+$/u;
const TAIL_CHARS = 32;
const TAIL_PIECES = 16;

class PlainText {
  readonly #lineBreak: string;
  readonly #pieces: string[] = [];
  #breakIsDue = false;
  /** Whether any non-whitespace content has been emitted. */
  #hasOutput = false;
  /** Whether the immediately preceding emitted item was `[image]` with nothing after it. */
  #justEmittedImage = false;
  /** Pure whitespace following `[image]`, discarded if another image arrives next. */
  readonly #spaceAfterImage: string[] = [];
  /** A mid-text candidate `<img>` waiting to see whether non-whitespace follows. */
  #pendingImg = false;
  #pendingBreakBeforeImg = false;
  #pendingBreakAfterImg = false;
  readonly #pendingAfterImg: string[] = [];
  /** In a superscript that has written nothing yet. */
  #isRaised = false;
  /** The next digit starts another number. */
  #numberEnded = false;
  /** How many pieces were written before the script being read. */
  #piecesBefore = 0;

  constructor(lineBreak: string) {
    this.#lineBreak = lineBreak;
  }

  add(text: string): void {
    const start = text.trimStart();
    if (this.#pendingImg) {
      if (start === '') {
        if (!this.#pendingBreakAfterImg) this.#pendingAfterImg.push(text);
        return;
      }
      this.#flushPendingImg();
    }
    if (this.#justEmittedImage) {
      if (start === '') {
        if (!this.#breakIsDue) this.#spaceAfterImage.push(text);
        return;
      }
      if (this.#spaceAfterImage.length > 0) {
        if (!this.#breakIsDue) {
          for (const space of this.#spaceAfterImage) this.#pieces.push(space);
        }
        this.#spaceAfterImage.length = 0;
      }
    }
    const last = this.#pieces.at(-1) ?? '';
    if (this.#breakIsDue) {
      if (start === '') return;
      this.#startLine();
      this.#pieces.push(start);
    } else if (this.#isRaised && POWER.test(start) && this.#canRaise(last)) {
      this.#pieces.push('^', start);
    } else {
      if (this.#numberEnded && joinsNumbers(last, text)) this.#pieces.push(' ');
      this.#pieces.push(text);
    }
    if (start !== '') this.#hasOutput = true;
    this.#justEmittedImage = false;
    this.#isRaised = false;
    this.#numberEnded = false;
  }

  /** A formula's numbers are its own, so none runs into the text around it. */
  addFormula(formula: string): void {
    if (formula === '') return;
    if (this.#pendingImg) this.#flushPendingImg();
    this.#numberEnded = true;
    this.add(formula);
    this.#numberEnded = true;
  }

  /** A deposited formula image (`<graphic>`, `<inline-graphic>`, or image-only container). */
  addGraphic(): void {
    if (this.#pendingImg) {
      if (!this.#pendingBreakAfterImg) {
        this.#breakIsDue ||= this.#pendingBreakBeforeImg;
        this.#clearPendingImg();
      } else {
        this.#flushPendingImg();
      }
    }
    if (this.#justEmittedImage) {
      this.#spaceAfterImage.length = 0;
      return;
    }
    if (this.#breakIsDue) this.#startLine();
    this.#pieces.push(IMAGE_PLACEHOLDER);
    this.#hasOutput = true;
    this.#justEmittedImage = true;
    this.#isRaised = false;
    this.#numberEnded = false;
  }

  /** An HTML `<img>`, kept only when non-whitespace output stands both before and after it. */
  addHtmlImg(): void {
    if (!this.#hasOutput) return;
    if (this.#justEmittedImage) {
      this.#spaceAfterImage.length = 0;
      return;
    }
    if (this.#pendingImg) {
      this.#pendingBreakAfterImg = false;
      this.#pendingAfterImg.length = 0;
      return;
    }
    this.#pendingImg = true;
    this.#pendingBreakBeforeImg = this.#breakIsDue;
    this.#pendingBreakAfterImg = false;
    this.#pendingAfterImg.length = 0;
    this.#breakIsDue = false;
  }

  /** Several breaks in a row are one, and none comes before the first text or after the last. */
  breakLine(): void {
    if (this.#pendingImg) {
      this.#pendingBreakAfterImg = true;
      this.#pendingAfterImg.length = 0;
      return;
    }
    this.#breakIsDue = true;
    this.#justEmittedImage = false;
    this.#spaceAfterImage.length = 0;
  }

  startScript(name: 'sub' | 'sup'): void {
    this.#isRaised = name === 'sup';
    this.#piecesBefore = this.#pieces.length;
  }

  /** A digit after a script that wrote something is no part of its number. */
  endScript(): void {
    this.#isRaised = false;
    this.#numberEnded ||= this.#pieces.length > this.#piecesBefore;
  }

  toString(): string {
    return this.#pieces.join('').trim();
  }

  #clearPendingImg(): void {
    this.#pendingImg = false;
    this.#pendingBreakBeforeImg = false;
    this.#pendingBreakAfterImg = false;
    this.#pendingAfterImg.length = 0;
  }

  #flushPendingImg(): void {
    const breakBefore = this.#pendingBreakBeforeImg;
    const breakAfter = this.#pendingBreakAfterImg;
    const after = this.#pendingAfterImg.splice(0);
    this.#clearPendingImg();
    if (breakBefore) this.#startLine();
    this.#pieces.push(IMAGE_PLACEHOLDER);
    this.#hasOutput = true;
    this.#justEmittedImage = true;
    this.#isRaised = false;
    this.#numberEnded = false;
    if (breakAfter) {
      this.#breakIsDue = true;
      this.#justEmittedImage = false;
    } else if (after.length > 0) {
      for (const piece of after) this.#pieces.push(piece);
      this.#justEmittedImage = false;
    }
  }

  #canRaise(last: string): boolean {
    if (/\p{Nd}$/u.test(last.slice(-2))) return true;
    if (!HSPACE.test(last.slice(-1))) return false;
    if (!SPACED_TEN.test(this.#tail(TAIL_CHARS, TAIL_PIECES))) return false;
    this.#trimHorizontalSpace();
    return true;
  }

  #tail(maxChars: number, maxPieces: number): string {
    let out = '';
    const first = Math.max(0, this.#pieces.length - maxPieces);
    for (let i = this.#pieces.length - 1; i >= first && out.length < maxChars; i--) {
      const piece = this.#pieces[i] as string;
      const need = maxChars - out.length;
      out = (piece.length > need ? piece.slice(-need) : piece) + out;
    }
    return out;
  }

  #trimHorizontalSpace(): void {
    while (this.#pieces.length > 0) {
      const last = this.#pieces.at(-1) as string;
      let end = last.length;
      while (end > 0 && HSPACE.test(last[end - 1] as string)) end--;
      const trimmed = end === last.length ? last : last.slice(0, end);
      if (trimmed !== '') {
        this.#pieces[this.#pieces.length - 1] = trimmed;
        return;
      }
      this.#pieces.pop();
    }
  }

  #startLine(): void {
    this.#breakIsDue = false;
    let last = this.#pieces.pop();
    while (last !== undefined && last.trim() === '') last = this.#pieces.pop();
    if (last !== undefined) this.#pieces.push(last.trimEnd(), this.#lineBreak);
  }
}
