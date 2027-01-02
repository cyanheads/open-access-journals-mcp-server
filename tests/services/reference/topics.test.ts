/**
 * @fileoverview The reference topics over the file store: what each one lists,
 * which files it asks for, and what it says while a file is missing.
 * @module tests/services/reference/topics.test
 */

import { Buffer } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileStore, type FileStore } from '@/services/files/file-store.js';
import { createHistoricalJournalsArchive } from '@/services/files/historical-journals.js';
import { JOURNAL_STATUSES } from '@/services/journals/check-decision.js';
import {
  entriesContaining,
  REFERENCE_TOPICS,
  type ReferenceEntry,
  type ReferenceList,
  type ReferenceTopic,
  readTopic,
} from '@/services/reference/topics.js';
import { CALL_BUDGET_MS, patient } from '../../helpers/call-context.js';
import { HOUR_MS, useFakeClock } from '../../helpers/fake-clock.js';
import {
  csv,
  csvFileAnswer,
  type Endpoint,
  fakeUpstream,
  heldAnswer,
  htmlAnswer,
  type JournalCells,
  journalCsv,
  reasonsSheet,
  sample,
  sheetAnswer,
  type Upstream,
} from '../files/support.js';

const clock = useFakeClock();

const WITHDRAWN_SHEETS: Endpoint[] = ['removed-2016', 'withdrawn-archived', 'withdrawn-current'];

let upstream: Upstream;
let files: FileStore;

beforeEach(() => {
  upstream = fakeUpstream();
  files = createFileStore({ fetch: upstream.fetch, leastJournals: 1, now: clock.now });
});
afterEach(() => files.dispose());

const read = (topic: ReferenceTopic, waitMs = CALL_BUDGET_MS) =>
  clock.settle(readTopic(topic, files, patient, waitMs));

/** Reads a topic that has to load. */
async function list(topic: ReferenceTopic, waitMs?: number): Promise<ReferenceList> {
  const result = await read(topic, waitMs);
  if (!result.loaded) throw new Error(`${topic} did not load: ${result.reason}`);
  return result.list;
}

/** Entries that at least one journal counts for, as `[value, journals]`. */
const counted = ({ entries }: ReferenceList) =>
  entries.flatMap(({ journals, value }) => (journals ? [[value, journals]] : []));

const serveJournals = (rows: readonly JournalCells[]) => {
  upstream.answers['csv-file'] = csvFileAnswer(journalCsv(rows));
};

describe('the files a topic asks for', () => {
  const JOURNAL_FILE: Endpoint[] = ['csv-file', 'csv-link'];

  it.each<[topic: ReferenceTopic, endpoints: Endpoint[]]>([
    ['subjects', JOURNAL_FILE],
    ['countries', JOURNAL_FILE],
    ['languages', JOURNAL_FILE],
    ['licenses', JOURNAL_FILE],
    ['review_types', JOURNAL_FILE],
    ['statuses', []],
    ['withdrawal_reasons', WITHDRAWN_SHEETS],
    [
      'coverage',
      ['added-archived', 'added-current', ...JOURNAL_FILE, 'false-claims', ...WITHDRAWN_SHEETS],
    ],
  ])('%s: %j, once', async (topic, endpoints) => {
    await list(topic);
    await list(topic);
    // The live index has another address, which would read "unexpected" here.
    expect(upstream.requested().toSorted()).toEqual(endpoints);
  });

  it('are listed above for every topic', () => {
    expect(REFERENCE_TOPICS).toHaveLength(8);
  });
});

describe('subjects', () => {
  it('are every level of every path, in path order, with narrower subjects counted in', async () => {
    const { countsAsOf, entries } = await list('subjects');
    expect(countsAsOf).toBe('2026-11-21');
    const library = 'Bibliography. Library science. Information resources';
    expect(entries).toEqual([
      { code: 'Z', journals: 2, value: library },
      { journals: 1, parent: library, value: 'Bibliography' },
      { journals: 1, value: 'Fine Arts' },
      { code: 'A', journals: 1, value: 'General Works' },
      { code: 'R', journals: 6, value: 'Medicine' },
      { journals: 2, parent: 'Medicine', value: 'Medicine (General)' },
      {
        code: 'R5-130.5',
        journals: 2,
        parent: 'Medicine: Medicine (General)',
        value: 'General works',
      },
      { code: 'RT1-120', journals: 1, parent: 'Medicine', value: 'Nursing' },
      { code: 'Q', journals: 7, value: 'Science' },
      { code: 'QA1-939', journals: 2, parent: 'Science', value: 'Mathematics' },
      { journals: 1, parent: 'Science: Mathematics', value: 'Instruments and machines' },
      {
        journals: 1,
        parent: 'Science: Mathematics: Instruments and machines',
        value: 'Electronic computers. Computer science',
      },
      { journals: 1, parent: 'Science', value: 'Science (General)' },
      { code: 'H', journals: 6, value: 'Social Sciences' },
      { code: 'HF1-6182', journals: 1, parent: 'Social Sciences', value: 'Commerce' },
      { journals: 1, parent: 'Social Sciences', value: 'Social sciences (General)' },
      { journals: 1, parent: 'Social Sciences', value: 'Societies' },
      {
        code: 'HS1-3371',
        journals: 1,
        parent: 'Social Sciences: Societies',
        value: 'secret, benevolent, etc.',
      },
      { journals: 1, value: 'Technology' },
      { code: 'TP1-1185', journals: 1, parent: 'Technology', value: 'Chemical technology' },
    ]);
  });
});

describe('the values of a filter', () => {
  it.each<[topic: ReferenceTopic, size: number, counts: [string, number][]]>([
    [
      'countries',
      142,
      [
        ['Australia', 1],
        ['Belgium', 1],
        ['Brazil', 2],
        ['Egypt', 1],
        ['Germany', 1],
        ['Hong Kong', 1],
        ['Iran, Islamic Republic of', 2],
        ['Malaysia', 1],
        ['Mexico', 1],
        ['South Africa', 1],
        ['Sweden', 1],
        ['Switzerland', 1],
        ['Ukraine', 1],
        ['United States', 3],
      ],
    ],
    [
      'languages',
      92,
      [
        ['English', 18],
        ['Portuguese', 3],
        ['Russian', 1],
        ['Spanish', 3],
        ['Ukrainian', 1],
      ],
    ],
    [
      'licenses',
      9,
      [
        ['CC BY', 13],
        ['CC BY-NC', 1],
        ['CC BY-NC-SA', 1],
        ['CC BY-NC-ND', 4],
      ],
    ],
    [
      'review_types',
      6,
      [
        ['Double anonymous peer review', 11],
        ['Single anonymous peer review', 5],
        ['Open peer review', 1],
        ['Unspecified peer review', 3],
      ],
    ],
  ])('%s are all %d of them, each with its journals', async (topic, size, counts) => {
    const loaded = await list(topic);
    expect(loaded.entries).toHaveLength(size);
    expect(counted(loaded)).toEqual(counts);
    // One no journal has any more counts 0, which is known, and is not left out.
    expect(loaded.entries.every(({ journals }) => journals !== undefined)).toBe(true);
    expect(loaded.countsAsOf).toBe('2026-11-21');
  });

  it.each<[topic: ReferenceTopic, value: string, code: string | undefined]>([
    ['countries', 'Iran, Islamic Republic of', 'IR'],
    ['countries', 'Türkiye', 'TR'],
    ['languages', 'Portuguese', 'PT'],
    ['licenses', 'CC BY', undefined],
    ['review_types', 'Open peer review', undefined],
  ])('%s give %s the code %s', async (topic, value, code) => {
    const { entries } = await list(topic);
    const entry = entries.find((candidate) => candidate.value === value);
    expect(entry).toBeDefined();
    expect(entry?.code).toBe(code);
  });

  it.each([
    ['countries', 142, 'BR'],
    ['languages', 92, 'PT'],
    ['licenses', 9, undefined],
    ['review_types', 6, undefined],
  ] as const)(
    '%s are listed without counts while the file is missing',
    async (topic, size, code) => {
      upstream.answers['csv-link'] = htmlAnswer;
      const { countsAsOf, entries } = await list(topic);
      expect(countsAsOf).toBe('not loaded');
      expect(entries).toHaveLength(size);
      expect(entries.some((entry) => 'journals' in entry)).toBe(false);
      if (code) expect(entries.map((entry) => entry.code)).toContain(code);
    },
  );

  it('gain a country the file has and the fixed list lacks, in its place by name', async () => {
    serveJournals([
      { 'Country of publisher': 'Fiji' },
      { 'Country of publisher': 'Fiji' },
      { 'Country of publisher': 'Peru' },
    ]);
    const { entries, notes } = await list('countries');
    expect(entries).toHaveLength(143);
    const at = entries.findIndex(({ value }) => value === 'Fiji');
    expect(entries[at]).toEqual({ code: 'FJ', journals: 2, value: 'Fiji' });
    expect(entries.slice(at - 1, at + 2).map(({ value }) => value)).toEqual([
      'Ethiopia',
      'Fiji',
      'Finland',
    ]);
    expect(notes.join(' ')).not.toContain('other wording');
    expect(notes[0]).toContain('a dotted initialism such as U.S.A. or U.K.');
  });

  it('leave out wording the filter does not take, and count its journals in a note', async () => {
    serveJournals([
      { 'Review process': 'Editorial review, Committee decides' },
      { 'Review process': 'Committee decides, Another wording' },
      { 'Review process': 'Editorial review' },
      {},
    ]);
    const loaded = await list('review_types');
    expect(loaded.entries).toHaveLength(6);
    expect(counted(loaded)).toEqual([['Editorial review', 2]]);
    expect(loaded.notes.at(-1)).toBe(
      "Journals that use other wording, which the filter can't select: 2.",
    );
  });
});

describe('withdrawal reasons', () => {
  it('join the spellings of all three sheets, the most frequent first', async () => {
    const loaded = await list('withdrawal_reasons');
    expect(loaded.countsAsOf).toBe('2026-12-21');
    expect(counted(loaded)).toEqual([
      ['Journal not adhering to Best practice', 13],
      ['Ceased publishing', 6],
      ['the publisher failed to submit a valid reapplication within the given time frame', 6],
      ['Website URL no longer works', 3],
      [
        'Journal has transferred to a new publisher that has not registered with us earlier and/or does not have journals indexed in DOAJ',
        2,
      ],
      ['journal not open access', 2],
      ['Has not published enough articles this calendar year', 1],
      ['Inactive (has not published in the last calendar year)', 1],
      ['Inactive (has not published in the last calender year)', 1],
    ]);
    expect(loaded.notes.join(' ')).not.toContain('no reason');
  });

  it('show the most frequent spelling, and count the entries without a reason in a note', async () => {
    upstream.answers['withdrawn-current'] = reasonsSheet([
      'Ceased Publishing;',
      ' ceased publishing ',
      'Zeta',
      '',
      'ceased publishing',
      'CEASED PUBLISHING ;',
      'Alpha; beta',
      '  ',
    ]);
    upstream.answers['withdrawn-archived'] = reasonsSheet(['Zeta'], '1-June-2020');
    const loaded = await list('withdrawal_reasons');
    expect(counted(loaded)).toEqual([
      ['the publisher failed to submit a valid reapplication within the given time frame', 6],
      ['ceased publishing', 4],
      ['Zeta', 2],
      ['Alpha; beta', 1],
    ]);
    expect(loaded.notes).toContain('Log entries that state no reason, left out here: 2.');
  });

  it('credit DOAJ and link every sheet the reasons are quoted from', async () => {
    const { notes } = await list('withdrawal_reasons');
    expect(notes.at(-1)).toBe(
      'Sources: DOAJ change log, Withdrawn: https://docs.google.com/spreadsheets/d/1Kv3MbgFSgtSDnEGkA2JacrSjunRu0umHeZCtcMeqO5E/edit#gid=2104690845; DOAJ archived change log, Withdrawn: https://docs.google.com/spreadsheets/d/183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/edit#gid=1650882189; DOAJ archived change log, 2016 removals: https://docs.google.com/spreadsheets/d/183mRBRqs2jOyP0qZWXN8dUd02D4vL0Mov_kgYF8HORM/edit#gid=1678073646.',
    );
  });
});

describe('a topic that is nothing without its file', () => {
  it.each<[topic: ReferenceTopic, endpoint: Endpoint, file: string]>([
    ['subjects', 'csv-link', 'journal file'],
    ['withdrawal_reasons', 'withdrawn-archived', 'withdrawal log'],
  ])('says so for %s, while it loads and once it has failed', async (topic, endpoint, file) => {
    const answer = upstream.answers[endpoint];
    const held = heldAnswer(htmlAnswer);
    upstream.answers[endpoint] = held.respond;
    expect(await read(topic, 2_000)).toEqual({ file, loaded: false, reason: 'loading' });
    held.release();
    expect(await read(topic)).toEqual({
      failure: { at: expect.any(String), message: expect.any(String), reason: expect.any(String) },
      file,
      loaded: false,
      reason: 'failed',
    });
    upstream.answers[endpoint] = answer;
    await clock.advance(30_000);
    expect(await read(topic)).toMatchObject({ loaded: true });
  });
});

describe('statuses', () => {
  it('are the nine a check gives, each with a meaning of its own', async () => {
    const { countsAsOf, entries } = await list('statuses');
    expect(entries.map(({ value }) => value)).toEqual([
      'listed',
      'continued',
      'withdrawn',
      'removed_no_reason',
      'not_listed',
      'title_unmatched',
      'ambiguous',
      'undetermined',
      'invalid_input',
    ]);
    expect(JOURNAL_STATUSES).toHaveLength(9);
    const meanings = entries.map(({ description = '' }) => description);
    expect(new Set(meanings).size).toBe(9);
    expect(Math.min(...meanings.map((text) => text.length))).toBeGreaterThan(30);
    expect(countsAsOf).toBe('no counts');
    const unmatched = entries.find(({ value }) => value === 'title_unmatched')?.description ?? '';
    expect(unmatched).not.toMatch(/not expanded/i);
    expect(unmatched).toMatch(/abbreviated titles are suggested as candidates/i);
  });
});

describe('coverage', () => {
  const describedBy = ({ entries }: ReferenceList) =>
    Object.fromEntries(entries.map(({ description, value }) => [value, description]));

  it('gives the state, size, and date of each source', async () => {
    const loaded = await list('coverage');
    expect(loaded.countsAsOf).toBe('no counts');
    expect(loaded.entries.map(({ value }) => value)).toEqual([
      'live_index',
      'journal_snapshot',
      'added_log',
      'withdrawal_log',
      'false_claims_list',
    ]);
    expect(describedBy(loaded)).toEqual({
      added_log: expect.stringMatching(/^Loaded: 31 entries, .*2026-12-21\. /),
      false_claims_list: expect.stringMatching(/^Loaded: 11 rows, .*2026-12-18\. /),
      journal_snapshot: expect.stringMatching(/^Loaded: 18 journals, .*2026-11-21\. /),
      live_index: expect.stringMatching(
        /has no date or row count[\s\S]*do not mark retractions[\s\S]*Crossref/i,
      ),
      withdrawal_log: expect.stringMatching(/^Loaded: 35 entries, .*2026-12-21\. /),
    });
    const withdrawalDescription = describedBy(loaded).withdrawal_log ?? '';
    expect(withdrawalDescription).not.toMatch(/can't be split by them|cannot be split/i);
    expect(withdrawalDescription).toMatch(/historical journal file/i);
    expect(withdrawalDescription).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(loaded.notes.join(' ')).not.toMatch(/not expanded/i);
    expect(loaded.notes.join(' ')).toMatch(
      /abbreviated journal titles are suggested as candidates/i,
    );
  });

  it('tells a source that is still loading from one that failed', async () => {
    const held = heldAnswer(upstream.answers['csv-file']);
    upstream.answers['csv-file'] = held.respond;
    upstream.answers['added-archived'] = htmlAnswer;
    const described = describedBy(await list('coverage', 2_000));
    expect(described.journal_snapshot).toMatch(/^Still loading\. Ask again in a minute\. /);
    expect(described.added_log).toMatch(
      /^Not loaded\. The sheet export answered with something other than CSV\. Ask again in a minute\. /,
    );
    expect(described.withdrawal_log).toMatch(/^Loaded: 35 entries/);
  });

  it('says when the newest attempt to renew a source failed', async () => {
    await list('coverage');
    upstream.answers['false-claims'] = htmlAnswer;
    await clock.advance(6 * HOUR_MS);
    const described = describedBy(await list('coverage'));
    expect(described.false_claims_list).toMatch(
      /^Loaded: 11 rows, .*2026-12-18\. The last attempt to renew it failed.* The sheet export answered with something other than CSV\. /,
    );
    expect(described.added_log).not.toContain('failed');
  });

  it('says when a false-claims list states no date', async () => {
    upstream.answers['false-claims'] = sheetAnswer(
      csv([
        ['Journal Title', 'ISSN'],
        ['Abjad', '3030-9522'],
      ]),
    );
    expect(describedBy(await list('coverage')).false_claims_list).toMatch(
      /^Loaded: 1 rows, with no date stated\. /,
    );
  });

  it('reports the injected historical journal archive date in withdrawal_log coverage', async () => {
    files.dispose();
    files = createFileStore({
      fetch: upstream.fetch,
      historicalJournals: createHistoricalJournalsArchive([], { asOf: '2026-09-15' }),
      leastJournals: 1,
      now: clock.now,
    });
    expect(describedBy(await list('coverage')).withdrawal_log).toContain(
      "DOAJ's bundled historical journal file (through 2026-09-15)",
    );
  });
});

describe('the edition of a list', () => {
  /** The sample of the current withdrawals with one more row on top, of the same day. */
  const withNewRow = () => {
    const [head, rest] = sample('withdrawn-current').toString().split('Psychocentrum');
    return sheetAnswer(
      Buffer.from(
        `${head}Newest,2090-3677,21-December-2026,Ceased publishing\r\nPsychocentrum${rest}`,
      ),
    );
  };

  it('changes when the log gains an entry of a day it already reached', async () => {
    const before = await list('withdrawal_reasons');
    upstream.answers['withdrawn-current'] = withNewRow();
    await clock.advance(6 * HOUR_MS);
    const after = await list('withdrawal_reasons');
    expect(after.countsAsOf).toBe(before.countsAsOf);
    expect(after.edition).not.toBe(before.edition);
  });

  it('stays the same while the file does', async () => {
    const before = await list('withdrawal_reasons');
    await clock.advance(6 * HOUR_MS);
    expect((await list('withdrawal_reasons')).edition).toBe(before.edition);
    expect(upstream.requested()).toHaveLength(4);
  });

  it('changes when the counts of a fixed list arrive', async () => {
    const answer = upstream.answers['csv-link'];
    upstream.answers['csv-link'] = htmlAnswer;
    const before = await list('countries');
    upstream.answers['csv-link'] = answer;
    await clock.advance(30_000);
    expect((await list('countries')).edition).not.toBe(before.edition);
  });
});

describe('a caller that aborts', () => {
  it.each(REFERENCE_TOPICS.filter((topic) => topic !== 'statuses'))(
    'ends the wait for %s with its own reason',
    async (topic) => {
      for (const endpoint of Object.keys(upstream.answers) as Endpoint[]) {
        upstream.answers[endpoint] = heldAnswer(upstream.answers[endpoint]).respond;
      }
      const caller = new AbortController();
      const waiting = readTopic(topic, files, caller.signal, CALL_BUDGET_MS);
      const outcome = expect(waiting).rejects.toThrow('gone');
      await clock.advance(0);
      caller.abort(new Error('gone'));
      await outcome;
    },
  );
});

describe('entries that contain words', () => {
  const ENTRIES: readonly ReferenceEntry[] = [
    { code: 'RT1-120', journals: 3, parent: 'Medicine', value: 'Nursing' },
    { code: 'CI', value: "Côte d'Ivoire" },
    { description: 'Listed once, then withdrawn.', value: 'withdrawn' },
    { value: 'Education (General)' },
  ];
  const values = (contains: string) =>
    entriesContaining('subjects', ENTRIES, contains).map(({ value }) => value);

  it.each<[contains: string, found: string[]]>([
    ['nurs', ['Nursing']],
    ['rt1-120', ['Nursing']],
    ['MEDICINE', ['Nursing']],
    // One word in the parent and one in the value.
    ['medicine nursing', ['Nursing']],
    ['nursing law', []],
    ["COTE d'ivoire", ["Côte d'Ivoire"]],
    ['listed, once!', ['withdrawn']],
    ['general', ['Education (General)']],
    ['***', []],
    ['—', []],
  ])('%j finds %j', (contains, found) => {
    expect(values(contains)).toEqual(found);
  });

  it.each<[topic: ReferenceTopic, contains: string, value: string]>([
    ['countries', 'turkey', 'Türkiye'],
    ['countries', 'USA', 'United States'],
    ['countries', 'South Korea', 'Korea, Republic of'],
    ['countries', 'Ivory Coast', "Côte d'Ivoire"],
    ['countries', 'Holland', 'Netherlands'],
    ['countries', 'GBR', 'United Kingdom'],
    ['countries', 'UAE', 'United Arab Emirates'],
    ['countries', 'U.S.A.', 'United States'],
    ['countries', 'U.K.', 'United Kingdom'],
    ['countries', 'DRC', 'Congo, The Democratic Republic of the'],
    ['countries', 'Macedonia', 'North Macedonia'],
    ['countries', 'East Timor', 'Timor-Leste'],
    ['languages', 'farsi', 'Persian'],
    ['languages', 'ger', 'German'],
    ['languages', 'pt-BR', 'Portuguese'],
    ['languages', 'zh-Hans', 'Chinese'],
    ['languages', 'Castilian', 'Spanish'],
    ['languages', 'Slovene', 'Slovenian'],
    ['languages', 'Flemish', 'Dutch'],
    ['languages', 'Bokmål', 'Norwegian Bokmål'],
    ['licenses', 'cc-by-nc 4.0', 'CC BY-NC'],
    ['review_types', 'double-blind', 'Double anonymous peer review'],
  ])('in %s, %j finds %j, as the filter reads it', async (topic, contains, value) => {
    const { entries } = await list(topic);
    expect(entriesContaining(topic, entries, contains).map((entry) => entry.value)).toContain(
      value,
    );
  });

  it('keep their order and come once each', async () => {
    const { entries } = await list('countries');
    const found = entriesContaining('countries', entries, 'IN').map(({ value }) => value);
    expect(found).toContain('India');
    expect(found).toEqual(
      entries.map(({ value }) => value).filter((value) => found.includes(value)),
    );
  });
});
