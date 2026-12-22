/**
 * @fileoverview A strict reader for the part of Lucene the server writes. It
 * refuses what the upstream refuses or quietly misreads: an unescaped wildcard,
 * a bare `NOT`, two conditions with no operator between them, and `AND` mixed
 * with `OR` at one level.
 * @module tests/helpers/lucene
 */

export type LuceneQuery =
  | { all: LuceneQuery[] }
  | { any: LuceneQuery[] }
  | { field: string; phrase: string }
  | { field: string; from: string; inclusive: boolean; to: string }
  | { not: LuceneQuery };

type Token =
  | { field: string; kind: 'field' }
  | { from: string; inclusive: boolean; kind: 'range'; to: string }
  | { kind: '(' | ')' | 'AND' | 'NOT' | 'OR' }
  | { kind: 'term'; text: string };

const PATTERNS = {
  field: /([A-Za-z_][\w.]*):/y,
  punctuation: /[()]/y,
  quoted: /"((?:\\.|[^"\\])*)"/y,
  range: /([[{])(\S+) TO ([^\s\]}]+)([\]}])/y,
  space: /\s+/y,
  word: /[\w.-]+/y,
} as const;

function tokenize(query: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(query);
    if (match) at = pattern.lastIndex;
    return match;
  };
  while (at < query.length) {
    if (take(PATTERNS.space)) continue;
    let match = take(PATTERNS.punctuation);
    if (match) {
      tokens.push({ kind: match[0] as '(' | ')' });
      continue;
    }
    match = take(PATTERNS.quoted);
    if (match) {
      tokens.push({ kind: 'term', text: unescapePhrase(match[1] ?? '') });
      continue;
    }
    match = take(PATTERNS.range);
    if (match) {
      const [, open, from = '', to = '', close] = match;
      if ((open === '[') !== (close === ']')) throw new Error(`Uneven range in: ${query}`);
      const inclusive = open === '[';
      tokens.push({ from: unquoted(from), inclusive, kind: 'range', to: unquoted(to) });
      continue;
    }
    match = take(PATTERNS.field);
    if (match) {
      tokens.push({ field: match[1] ?? '', kind: 'field' });
      continue;
    }
    match = take(PATTERNS.word);
    if (!match) throw new Error(`Unreadable at ${at}: ${query.slice(at, at + 40)}`);
    const [word] = match;
    tokens.push(
      word === 'AND' || word === 'OR' || word === 'NOT'
        ? { kind: word }
        : { kind: 'term', text: word },
    );
  }
  return tokens;
}

function unquoted(bound: string): string {
  return bound.replace(/^"(.*)"$/, '$1');
}

function unescapePhrase(text: string): string {
  if (/[*?~:]/.test(text.replace(/\\./g, ''))) {
    throw new Error(`Query contains disallowed Lucene features: ${text}`);
  }
  return text.replace(/\\(.)/gs, '$1');
}

/** Throws when the text is not one well-formed query. */
export function readLucene(query: string): LuceneQuery {
  const tokens = tokenize(query);
  let at = 0;

  const list = (one: () => LuceneQuery): LuceneQuery => {
    const items = [one()];
    let operator: 'AND' | 'OR' | undefined;
    for (;;) {
      const kind = tokens[at]?.kind;
      if (kind !== 'AND' && kind !== 'OR') break;
      if (operator && kind !== operator) throw new Error(`AND beside OR in: ${query}`);
      operator = kind;
      at++;
      const negated = operator === 'AND' && tokens[at]?.kind === 'NOT';
      if (negated) at++;
      const item = one();
      items.push(negated ? { not: item } : item);
    }
    const [only] = items;
    if (items.length === 1 && only) return only;
    return operator === 'OR' ? { any: items } : { all: items };
  };

  const inParentheses = (one: () => LuceneQuery): LuceneQuery => {
    const inner = list(one);
    if (tokens[at++]?.kind !== ')') throw new Error(`Unclosed parenthesis in: ${query}`);
    return inner;
  };

  const condition = (): LuceneQuery => {
    const token = tokens[at++];
    if (token?.kind === '(') return inParentheses(condition);
    if (token?.kind !== 'field') throw new Error(`A condition without a field in: ${query}`);
    const { field } = token;
    const value = tokens[at++];
    if (value?.kind === 'range') {
      return { field, from: value.from, inclusive: value.inclusive, to: value.to };
    }
    if (value?.kind === 'term') return { field, phrase: value.text };
    if (value?.kind !== '(') throw new Error(`The field ${field} has no value in: ${query}`);
    return inParentheses(() => {
      const term = tokens[at++];
      if (term?.kind !== 'term') throw new Error(`The field ${field} holds no term in: ${query}`);
      return { field, phrase: term.text };
    });
  };

  const parsed = list(condition);
  if (at !== tokens.length) throw new Error(`Nothing joins the conditions in: ${query}`);
  return parsed;
}

/**
 * Whether a record meets a query. `valuesOf` gives a field's values, none for a
 * field the index doesn't have, which is how the upstream treats a wrong name.
 */
export function meets(query: LuceneQuery, valuesOf: (field: string) => string[]): boolean {
  if ('all' in query) return query.all.every((part) => meets(part, valuesOf));
  if ('any' in query) return query.any.some((part) => meets(part, valuesOf));
  if ('not' in query) return !meets(query.not, valuesOf);
  const { field } = query;
  const isExact = field.endsWith('.exact');
  if ('phrase' in query) {
    const words = ` ${wordsOf(query.phrase)} `;
    return valuesOf(field).some((value) =>
      isExact ? value === query.phrase : ` ${wordsOf(value)} `.includes(words),
    );
  }
  const order = (text: string) => (isExact ? text : measure(text));
  const [from, to] = [order(query.from), order(query.to)];
  return valuesOf(field).some((text) => {
    const value = order(text);
    return query.inclusive ? value >= from && value <= to : value > from && value < to;
  });
}

/** Kept, because a long walk asks about the same values on every page. */
const splitBefore = new Map<string, string>();

/** Lowercase words without accents, as the index splits text. */
function wordsOf(text: string): string {
  let words = splitBefore.get(text);
  if (words === undefined) {
    words = text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}\p{M}]+/u)
      .filter(Boolean)
      .join(' ');
    splitBefore.set(text, words);
  }
  return words;
}

function measure(text: string): number {
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? Date.parse(text) : Number(text);
}
