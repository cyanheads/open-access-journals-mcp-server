/**
 * @fileoverview Everything a check reads, faked at the network: the live index
 * in memory, and each file as its real sample with a test's own rows below. The
 * journals a test adds are made up, under ISSNs that no journal has.
 * @module tests/fixtures/check/sources
 */

import { Buffer } from 'node:buffer';
import type { FetchMockHarness } from '@cyanheads/mcp-ts-core/testing';
import { fixtureRecord, type RawRecord } from '../../helpers/fixtures.js';
import { type SimulatedIndex, simulateIndex, sparseRecord } from '../../helpers/simulated-index.js';
import {
  type Answer,
  CSV_NAME,
  csv,
  csvFileAnswer,
  type Endpoint,
  fakeUpstream,
  type JournalCells,
  journalCsv,
  type Sample,
  sample,
  sheetAnswer,
  storageUrl,
} from '../../services/files/support.js';

/** A listed journal every ISSN lookup also asks for. */
export const PLOS_ONE = fixtureRecord('index-api/journal-search-one-issn.json');

/** Names a predecessor every successor lookup also asks for. */
const CONTROL_SUCCESSOR = sparseRecord('successor-control', { replaces: ['1304-9399'] });

const ALWAYS_ASKED: readonly string[] = ['1932-6203', '2045-2322', '1304-9399', '2333-7931'];

/** What a test adds to the samples. Log rows stand in the order given, below the sample's own. */
export interface OwnRows {
  /** Title, ISSN cell, date. */
  added?: readonly (readonly [title: string, issn: string, date: string])[];
  /** Title, ISSN cell. */
  claims?: readonly (readonly [title: string, issn: string])[];
  /** Rows of the journal file, which is dated 2026-11-21. */
  journalFile?: readonly JournalCells[];
  /** Records of the live index. */
  listed?: readonly RawRecord[];
  /** Title, ISSN cell, date, reason. */
  withdrawn?: readonly (readonly [title: string, issn: string, date: string, reason: string])[];
}

export type LiveLookup = 'issns' | 'predecessors';

export interface ServedSources {
  /** What the live index was asked for, one list per request, without the ISSNs every lookup asks for. */
  asked: (lookup: LiveLookup) => string[][];
  /** Replace an entry to change what that file answers. */
  files: Record<Endpoint, Answer>;
  index: SimulatedIndex;
  /** Replace an entry to change what that lookup answers. */
  live: Record<LiveLookup, Answer>;
}

/** Routes every request a check makes. */
export function serveSources(
  upstream: FetchMockHarness,
  { added = [], claims = [], journalFile = [], listed = [], withdrawn = [] }: OwnRows = {},
): ServedSources {
  const store = fakeUpstream();
  const files = store.answers;
  files['added-current'] = sheetAnswer(below('added-current', csv(added)));
  files['withdrawn-current'] = sheetAnswer(below('withdrawn-current', csv(withdrawn)));
  files['false-claims'] = sheetAnswer(below('false-claims', csv(claims)));
  files['csv-file'] = csvFileAnswer(below('journals', withoutHeader(journalCsv(journalFile))));

  const index = simulateIndex([PLOS_ONE, CONTROL_SUCCESSOR, ...listed]);
  const live: Record<LiveLookup, Answer> = {
    issns: index.respond,
    predecessors: index.respond,
  };
  const fileHosts = ['docs.google.com', new URL(storageUrl(CSV_NAME)).host];
  upstream.route(
    {
      match: isLiveRequest,
      respond: (request) => live[readLookup(request).lookup](request),
    },
    {
      match: ({ url }) => url === 'https://doaj.org/csv' || fileHosts.includes(new URL(url).host),
      respond: (request) => store.fetch(request),
    },
  );
  return {
    asked: (wanted) =>
      upstream.calls
        .filter(({ request }) => isLiveRequest(request))
        .map(({ request }) => readLookup(request))
        .filter(({ lookup }) => lookup === wanted)
        .map(({ issns }) => issns.filter((issn) => !ALWAYS_ASKED.includes(issn))),
    files,
    index,
    live,
  };
}

function isLiveRequest({ url }: Request): boolean {
  const { origin, pathname } = new URL(url);
  return origin === 'https://doaj.org' && pathname.startsWith('/api/');
}

/** The ISSNs a lookup asks for, the ones every lookup asks for included. */
export function readLookup({ url }: Request): { issns: string[]; lookup: LiveLookup } {
  const query = decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? '');
  const [, field, terms = ''] = /^([\w.]+):\(([^()]+)\)$/.exec(query) ?? [];
  if (field !== 'index.issn.exact' && field !== 'bibjson.replaces.exact') {
    throw new Error(`Not a lookup by ISSN: ${query}`);
  }
  return {
    issns: terms.split(' OR '),
    lookup: field === 'index.issn.exact' ? 'issns' : 'predecessors',
  };
}

/** A record of the live index, with the least the upstream can send besides `bibjson`. */
export function listedJournal(
  title: string,
  bibjson: Record<string, unknown>,
  createdDate?: string,
): RawRecord {
  return sparseRecord(title, { title, ...bibjson }, createdDate);
}

/** Refuses a request in the way that is not worth another attempt. */
export const refused: Answer = () => new Response('', { status: 403 });

/** The valid ISSN that begins with `number`, out of the range of assigned ones while it is small. */
export function issnOf(number: number): string {
  const digits = String(number).padStart(7, '0');
  const sum = [...digits].reduce((total, digit, i) => total + Number(digit) * (8 - i), 0);
  const check = (11 - (sum % 11)) % 11;
  return `${digits.slice(0, 4)}-${digits.slice(4)}${check === 10 ? 'X' : check}`;
}

/** The samples end without a line break. */
function below(name: Sample, rows: Uint8Array): Buffer {
  return Buffer.concat([sample(name), Buffer.from('\r\n'), rows]);
}

function withoutHeader(bytes: Buffer): Buffer {
  return bytes.subarray(bytes.indexOf('\r\n') + 2);
}
