/**
 * @fileoverview Reads deposited text as pieces of text and tags. Publishers
 * deposit HTML, JATS, and MathML, plain or encoded, in texts that also hold real
 * `<` signs. So a tag is told by its form, not by a list of names, and whatever
 * is in doubt stays text.
 * @module services/index-api/markup-tokens
 */

import { decodeHTMLStrict } from 'entities/decode';

export interface TextToken {
  kind: 'text';
  text: string;
}

export interface TagToken {
  /** What stands between the name and the end, as written. */
  attributes: string;
  /** `</b>` */
  closes: boolean;
  /** `<br/>` */
  isEmpty: boolean;
  kind: 'tag';
  /** Lowercase, without a prefix that stands for HTML, JATS, or MathML. */
  name: string;
}

export type Token = TagToken | TextToken;

/** With its semicolon, and with the `&` it starts with encoded any number of times. */
const REFERENCE = /&(?:amp;)*(#x[\da-f]+|#\d+|[a-z][a-z\d]+);/gi;

/** What the decoder gives for a number that stands for no character. */
const NO_CHARACTER = '\ufffd';

/**
 * Decodes named, decimal, and hexadecimal references in one pass, so what one
 * spells is not read again. A name or number that stands for no character stays.
 */
export function decodeReferences(text: string): string {
  return text.replace(REFERENCE, (_, body: string) => {
    const reference = `&${body};`;
    const character = decodeHTMLStrict(reference);
    return character === NO_CHARACTER ? reference : character;
  });
}

/**
 * Splits text whose references are decoded. Comments and instructions are left
 * out.
 */
export function readTokens(text: string): Token[] {
  const read: (Candidate | Token)[] = [];
  const endOf = endFinder(text);
  let from = 0;
  for (let at = text.indexOf('<'); at >= 0; at = text.indexOf('<', Math.max(at + 1, from))) {
    const candidate = readCandidate(text, at);
    const end = candidate ? at + candidate.source.length : asideEnd(text, at, endOf);
    if (end === undefined) continue;
    if (at > from) read.push({ kind: 'text', text: text.slice(from, at) });
    if (candidate) read.push(candidate);
    from = end;
  }
  if (from < text.length) read.push({ kind: 'text', text: text.slice(from) });

  const paired = pairedNames(read);
  return read.map((token) => {
    if (token.kind !== 'candidate') return token;
    return isTag(token, paired) ? token.tag : { kind: 'text', text: token.source };
  });
}

/** By the index of each opening tag that is closed, the index of the tag that closes it. */
export function elementEnds(tokens: readonly Token[]): Map<number, number> {
  const ends = new Map<number, number>();
  const open = new Map<string, number[]>();
  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'text' || token.isEmpty) continue;
    const waiting = open.get(token.name) ?? [];
    if (!token.closes) {
      open.set(token.name, waiting);
      waiting.push(index);
      continue;
    }
    const start = waiting.pop();
    if (start !== undefined) ends.set(start, index);
  }
  return ends;
}

type EndFinder = (mark: string, start: number) => number | undefined;

/** Finds the index after the next `mark`. One that is missing is searched for once, not at every opener. */
function endFinder(text: string): EndFinder {
  const missing = new Set<string>();
  return (mark, start) => {
    if (missing.has(mark)) return;
    const found = text.indexOf(mark, start);
    if (found >= 0) return found + mark.length;
    missing.add(mark);
    return;
  };
}

/** Processing instructions, and Word's conditions outside of a comment. */
const INSTRUCTION = /<(?:\?[a-z]|!\[(?:end)?if\b)/iy;

/** The end of markup that is no element. Without its end it is text. */
function asideEnd(text: string, at: number, endOf: EndFinder): number | undefined {
  if (text.startsWith('<!--', at)) {
    // From the third character on, because `<!-->` is a whole comment.
    return endOf('-->', at + 2);
  }
  INSTRUCTION.lastIndex = at;
  // Not at `?>`: Word closes one as `/>`, and a later `?>` would take the text between with it.
  return INSTRUCTION.test(text) ? endOf('>', at) : undefined;
}

/** What has the shape of a tag. The rest of the text says whether it is one. */
interface Candidate {
  kind: 'candidate';
  source: string;
  tag: TagToken;
  /** Lowercase, as written. */
  writtenName: string;
}

/** The number of attributes is bounded, so that no text is read again from many openers. */
const TAG =
  /<(\/?)([a-z][\w:.-]*)((?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=]+))?){0,30})\s*(\/?)>/iy;

/** A tag whose quotes are out of step, such as `<i style="font-family:"Arial"">`. It ends at the first `>`. */
const MISQUOTED_TAG = /<(\/?)([a-z][\w:.-]*)(\s+[\w:.-]+\s*=\s*["'][^<>]*)>/iy;

/** The prefixes under which the names read here are deposited. Word's `o:p` is no paragraph. */
const KNOWN_PREFIX = /^(?:jats|m|mml):/;

function readCandidate(text: string, at: number): Candidate | undefined {
  TAG.lastIndex = at;
  MISQUOTED_TAG.lastIndex = at;
  const match = TAG.exec(text) ?? MISQUOTED_TAG.exec(text);
  if (!match) return;
  const [source, slash, name = '', attributes = '', lastSlash] = match;
  const writtenName = name.toLowerCase();
  const tag: TagToken = {
    attributes,
    closes: slash === '/',
    isEmpty: lastSlash === '/' || attributes.endsWith('/'),
    kind: 'tag',
    name: writtenName.replace(KNOWN_PREFIX, ''),
  };
  return { kind: 'candidate', source, tag, writtenName };
}

/** `p` too, because old abstracts put a lone one between paragraphs. */
const STANDS_ALONE: ReadonlySet<string> = new Set(['br', 'hr', 'p']);

/** A name with a prefix, such as `o:p`. An address such as `urn:isbn:045` has a second colon or a number. */
const PREFIXED_NAME = /^[a-z][\w.-]*:[a-z_][\w.-]*$/;

function isTag({ tag, writtenName }: Candidate, paired: ReadonlySet<string>): boolean {
  if (tag.isEmpty || tag.attributes.includes('=') || PREFIXED_NAME.test(writtenName)) return true;
  // Words after the name are no attributes: `1<p and q>2`.
  return tag.attributes === '' && (STANDS_ALONE.has(tag.name) || paired.has(writtenName));
}

/** Names that are both opened and closed somewhere in the text, in either order. */
function pairedNames(read: readonly (Candidate | Token)[]): ReadonlySet<string> {
  const opened = new Set<string>();
  const closed = new Set<string>();
  for (const token of read) {
    if (token.kind !== 'candidate') continue;
    const { attributes, closes } = token.tag;
    if (closes) closed.add(token.writtenName);
    else if (attributes === '' || attributes.includes('=')) opened.add(token.writtenName);
  }
  return opened.intersection(closed);
}
