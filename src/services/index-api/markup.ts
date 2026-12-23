/**
 * @fileoverview Deposited article text as plain text: references decoded, tags
 * removed, and what a tag said about lines and numbers kept in characters.
 * @module services/index-api/markup
 */

import { decodeReferences, elementEnds, readTokens } from './markup-tokens.js';
import { joinsNumbers, linearFormula } from './mathml.js';

/** Tags that start or end a line. */
const BLOCKS: ReadonlySet<string> = new Set(
  'abstract address article blockquote br caption center dd div dl dt h1 h2 h3 h4 h5 h6 hr li list list-item ol p pre sec section table tbody td tfoot th thead title tr ul'.split(
    ' ',
  ),
);

/** Elements whose content is no text. `xml` is where Word keeps its settings. */
const DROPPED: ReadonlySet<string> = new Set(['script', 'style', 'xml']);

/** A negative power in two tags, as in `10<sup>−</sup><sup>3</sup>`, up to its number. */
const CUT_POWER = /(<sup>\s*[-−–‒])\s*<\/sup>\s*<sup>/gi;

/**
 * The text without its markup. A block tag becomes `lineBreak`, a superscript
 * number after a digit gets a `^`, and a formula is written on one line. Text
 * without markup comes back as it is, its own line breaks included. Empty when
 * markup was all there was.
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
    } else if (BLOCKS.has(token.name)) {
      written.breakLine();
    } else if ((token.name === 'sup' || token.name === 'sub') && !token.isEmpty) {
      if (token.closes) written.endScript();
      else written.startScript(token.name);
    }
  }
  return written.toString();
}

/**
 * What makes another number of the one it is written after: a number, as in 10 to
 * the 5th, a minus sign before a letter, as in `2<sup>−ΔΔCt</sup>`, and the
 * letters a power is most often written with. `19<sup>th</sup>`, a footnote, or
 * a charge is none.
 */
const POWER = /^(?:[+\-−–‒]\s*)?[.,]?\p{Nd}|^[-−–‒][\p{L}∆△]|^[knN](?!\p{L})/u;

class PlainText {
  readonly #lineBreak: string;
  readonly #pieces: string[] = [];
  #breakIsDue = false;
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
    const last = this.#pieces.at(-1) ?? '';
    const start = text.trimStart();
    if (this.#breakIsDue) {
      if (start === '') return;
      this.#startLine();
      this.#pieces.push(start);
    } else if (this.#isRaised && POWER.test(start) && /\p{Nd}$/u.test(last.slice(-2))) {
      this.#pieces.push('^', start);
    } else {
      if (this.#numberEnded && joinsNumbers(last, text)) this.#pieces.push(' ');
      this.#pieces.push(text);
    }
    this.#isRaised = false;
    this.#numberEnded = false;
  }

  /** A formula's numbers are its own, so none runs into the text around it. */
  addFormula(formula: string): void {
    if (formula === '') return;
    this.#numberEnded = true;
    this.add(formula);
    this.#numberEnded = true;
  }

  /** Several breaks in a row are one, and none comes before the first text or after the last. */
  breakLine(): void {
    this.#breakIsDue = true;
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

  #startLine(): void {
    this.#breakIsDue = false;
    let last = this.#pieces.pop();
    while (last !== undefined && last.trim() === '') last = this.#pieces.pop();
    if (last !== undefined) this.#pieces.push(last.trimEnd(), this.#lineBreak);
  }
}
