/**
 * @fileoverview CSV reader over raw bytes. It decodes only the fields a caller
 * asks for and never builds the file's full text, so a kept string can't hold
 * the whole file in memory.
 * @module services/files/csv-bytes
 */

import { Buffer } from 'node:buffer';

export type SourceFileProblem =
  /** The request failed before a complete answer arrived. */
  | 'network'
  /** The load ran past its time limit. */
  | 'timeout'
  /** The answer's status wasn't the expected one. */
  | 'http_status'
  /** The journal CSV's address led somewhere it shouldn't. */
  | 'bad_redirect'
  /** The file went past the most the server reads. */
  | 'too_large'
  /** The answer wasn't CSV. */
  | 'not_csv'
  /** The header row, or a column the server reads, wasn't found. */
  | 'columns_missing'
  /** A record broke CSV syntax, or a field didn't hold what its column promises. */
  | 'malformed'
  /** Far fewer rows than the copy already held. */
  | 'too_few_rows'
  /** A defect in this server. */
  | 'internal';

/** Why a source file was turned down. The message is safe to show a caller. */
export class SourceFileError extends Error {
  override readonly name = 'SourceFileError';
  readonly reason: SourceFileProblem;

  constructor(reason: SourceFileProblem, message: string, options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
  }
}

/** One record. The same object is reused for the next record, so read it before returning. */
export interface CsvRow {
  /** Zero-based position among the file's records. */
  readonly index: number;
  readonly length: number;
  /** The decoded field, or an empty string past the end of a short record. */
  text(column: number): string;
}

const QUOTE = 0x22;
const COMMA = 0x2c;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const BYTE_ORDER_MARK = Buffer.from([0xef, 0xbb, 0xbf]);

class RecordScanner implements CsvRow {
  index = -1;
  length = 0;
  readonly #bytes: Buffer;
  readonly #starts: number[] = [];
  readonly #ends: number[] = [];
  readonly #escaped: boolean[] = [];

  constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  text(column: number): string {
    if (column >= this.length) return '';
    const text = this.#bytes.toString('utf8', this.#starts[column], this.#ends[column]);
    return this.#escaped[column] ? text.replaceAll('""', '"') : text;
  }

  /** Reads the record that begins at `from`, and returns where the next one begins. */
  advance(from: number): number {
    const bytes = this.#bytes;
    const size = bytes.length;
    let at = from;
    this.index++;
    this.length = 0;
    for (;;) {
      const quoted = bytes[at] === QUOTE;
      at = quoted ? this.#quotedField(at + 1) : this.#plainField(at);
      if (at < size && bytes[at] === COMMA) {
        at++;
        continue;
      }
      if (quoted && bytes[at] === CARRIAGE_RETURN) at++;
      if (at >= size) return size;
      if (bytes[at] === LINE_FEED) return at + 1;
      throw new SourceFileError(
        'malformed',
        `Record ${this.index + 1} has text after a closing quote.`,
      );
    }
  }

  #plainField(start: number): number {
    const bytes = this.#bytes;
    const size = bytes.length;
    let at = start;
    while (at < size && bytes[at] !== COMMA && bytes[at] !== LINE_FEED) at++;
    const endsRecord = at >= size || bytes[at] === LINE_FEED;
    const trailingReturn = endsRecord && at > start && bytes[at - 1] === CARRIAGE_RETURN;
    this.#keep(start, trailingReturn ? at - 1 : at, false);
    return at;
  }

  #quotedField(start: number): number {
    const bytes = this.#bytes;
    let escaped = false;
    let at = start;
    for (;;) {
      const quote = bytes.indexOf(QUOTE, at);
      if (quote < 0) {
        throw new SourceFileError(
          'malformed',
          `Record ${this.index + 1} opens a quote that never closes.`,
        );
      }
      if (bytes[quote + 1] !== QUOTE) {
        this.#keep(start, quote, escaped);
        return quote + 1;
      }
      escaped = true;
      at = quote + 2;
    }
  }

  #keep(start: number, end: number, escaped: boolean): void {
    this.#starts[this.length] = start;
    this.#ends[this.length] = end;
    this.#escaped[this.length] = escaped;
    this.length++;
  }
}

/**
 * Calls `onRow` for each record in order, blank lines included. Throws a
 * `malformed` {@link SourceFileError} on a syntax error, such as a file cut off
 * inside quotes.
 */
export function readCsv(bytes: Uint8Array, onRow: (row: CsvRow) => void): void {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const row = new RecordScanner(buffer);
  let at = buffer.subarray(0, BYTE_ORDER_MARK.length).equals(BYTE_ORDER_MARK)
    ? BYTE_ORDER_MARK.length
    : 0;
  while (at < buffer.length) {
    at = row.advance(at);
    onRow(row);
  }
}

/** A copy that shares no memory with `text`. A substring can otherwise keep its whole parent alive. */
export function detach(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}

/** Keeps one detached copy of each distinct string. */
export class TextPool {
  readonly #texts = new Map<string, string>();

  keep(text: string): string {
    const held = this.#texts.get(text);
    if (held !== undefined) return held;
    const copy = detach(text);
    this.#texts.set(copy, copy);
    return copy;
  }
}
